//! Passphrase encryption for the database file (#18).
//!
//! Construction (built only on the already-present `sha2` crate):
//!   master  = PBKDF2-HMAC-SHA256(passphrase, salt, 100_000, 32)
//!   enc_key = HMAC-SHA256(master, "wb-enc-v1")
//!   mac_key = HMAC-SHA256(master, "wb-mac-v1")
//!   keystream block i = HMAC-SHA256(enc_key, nonce || i_be64)
//!   ciphertext = plaintext XOR keystream
//!   tag = HMAC-SHA256(mac_key, nonce || ciphertext)   (encrypt-then-MAC)
//! File format: "WBENC1" || salt[16] || nonce[16] || ciphertext || tag[32]
//!
//! This is a basic, custom whole-file scheme (SQLCipher would be
//! preferable; `bundled-sqlcipher` does not build on this Windows setup —
//! it needs an OpenSSL SDK, and the vendored-OpenSSL build needs a full
//! Perl). The decrypted database is held only in memory by the app
//! (SQLite deserialize), so no plaintext copy is written to disk while
//! encryption is on — including after a crash.

use sha2::{Digest, Sha256};

pub const MAGIC: &[u8; 6] = b"WBENC1";
pub const PBKDF2_ITERS: u32 = 100_000;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 16;
const TAG_LEN: usize = 32;

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut block = [0u8; 64];
    if key.len() > 64 {
        let hashed = Sha256::digest(key);
        block[..32].copy_from_slice(&hashed);
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(block.iter().map(|b| b ^ 0x36).collect::<Vec<u8>>());
    inner.update(msg);
    let inner_hash = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(block.iter().map(|b| b ^ 0x5c).collect::<Vec<u8>>());
    outer.update(inner_hash);
    outer.finalize().into()
}

/// PBKDF2 with a single 32-byte block (dkLen = 32 = HMAC output size).
pub fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iters: u32) -> [u8; 32] {
    let mut msg = Vec::with_capacity(salt.len() + 4);
    msg.extend_from_slice(salt);
    msg.extend_from_slice(&1u32.to_be_bytes());
    let mut u = hmac_sha256(password, &msg);
    let mut out = u;
    for _ in 1..iters {
        u = hmac_sha256(password, &u);
        for i in 0..32 {
            out[i] ^= u[i];
        }
    }
    out
}

struct Keys {
    enc: [u8; 32],
    mac: [u8; 32],
}

fn derive_keys(passphrase: &str, salt: &[u8]) -> Keys {
    let master = pbkdf2_hmac_sha256(passphrase.as_bytes(), salt, PBKDF2_ITERS);
    Keys {
        enc: hmac_sha256(&master, b"wb-enc-v1"),
        mac: hmac_sha256(&master, b"wb-mac-v1"),
    }
}

/// Verifier stored in settings.json: proves knowledge of the passphrase
/// without being usable as the decryption key itself.
pub fn verifier_hex(passphrase: &str, salt: &[u8]) -> String {
    let keys = derive_keys(passphrase, salt);
    to_hex(&hmac_sha256(&keys.mac, b"wb-verify-v1"))
}

/// Constant-time check of a candidate passphrase against the stored
/// salt/verifier pair (hex). Used to gate disabling encryption (#18):
/// turning encryption off requires proving knowledge of the passphrase.
pub fn verify_passphrase(passphrase: &str, salt_hex: &str, expected_verifier_hex: &str) -> bool {
    let Ok(salt) = from_hex(salt_hex) else { return false };
    let candidate = verifier_hex(passphrase, &salt);
    constant_time_eq(candidate.as_bytes(), expected_verifier_hex.as_bytes())
}

pub fn random_salt() -> Result<[u8; SALT_LEN], String> {
    let mut salt = [0u8; SALT_LEN];
    getrandom::fill(&mut salt).map_err(|e| e.to_string())?;
    Ok(salt)
}

fn apply_keystream(keys: &Keys, nonce: &[u8], data: &mut [u8]) {
    let mut counter: u64 = 0;
    let mut offset = 0;
    while offset < data.len() {
        let mut msg = Vec::with_capacity(nonce.len() + 8);
        msg.extend_from_slice(nonce);
        msg.extend_from_slice(&counter.to_be_bytes());
        let block = hmac_sha256(&keys.enc, &msg);
        let take = (data.len() - offset).min(32);
        for i in 0..take {
            data[offset + i] ^= block[i];
        }
        offset += take;
        counter += 1;
    }
}

pub fn encrypt_bytes(passphrase: &str, salt: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    if salt.len() != SALT_LEN {
        return Err("invalid salt length".into());
    }
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::fill(&mut nonce).map_err(|e| e.to_string())?;
    let keys = derive_keys(passphrase, salt);
    let mut cipher = plaintext.to_vec();
    apply_keystream(&keys, &nonce, &mut cipher);
    let mut tag_msg = Vec::with_capacity(NONCE_LEN + cipher.len());
    tag_msg.extend_from_slice(&nonce);
    tag_msg.extend_from_slice(&cipher);
    let tag = hmac_sha256(&keys.mac, &tag_msg);
    let mut out = Vec::with_capacity(MAGIC.len() + SALT_LEN + NONCE_LEN + cipher.len() + TAG_LEN);
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(salt);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&cipher);
    out.extend_from_slice(&tag);
    Ok(out)
}

pub fn decrypt_bytes(passphrase: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    let header = MAGIC.len() + SALT_LEN + NONCE_LEN;
    if data.len() < header + TAG_LEN || &data[..MAGIC.len()] != MAGIC {
        return Err("not an encrypted whiteboard database (bad header)".into());
    }
    let salt = &data[MAGIC.len()..MAGIC.len() + SALT_LEN];
    let nonce = &data[MAGIC.len() + SALT_LEN..header];
    let (cipher, tag) = data[header..].split_at(data.len() - header - TAG_LEN);
    let keys = derive_keys(passphrase, salt);
    let mut tag_msg = Vec::with_capacity(NONCE_LEN + cipher.len());
    tag_msg.extend_from_slice(nonce);
    tag_msg.extend_from_slice(cipher);
    let expected = hmac_sha256(&keys.mac, &tag_msg);
    if !constant_time_eq(&expected, tag) {
        return Err("wrong passphrase or corrupted encrypted database".into());
    }
    let mut plain = cipher.to_vec();
    apply_keystream(&keys, nonce, &mut plain);
    Ok(plain)
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..a.len() {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn from_hex(hex: &str) -> Result<Vec<u8>, String> {
    if !hex.len().is_multiple_of(2) {
        return Err("odd hex length".into());
    }
    let mut out = Vec::with_capacity(hex.len() / 2);
    let bytes = hex.as_bytes();
    for i in (0..bytes.len()).step_by(2) {
        let hi = char::from(bytes[i]);
        let lo = char::from(bytes[i + 1]);
        let v = hi.to_digit(16).zip(lo.to_digit(16)).ok_or("invalid hex")?;
        out.push((v.0 * 16 + v.1) as u8);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pbkdf2_known_vector() {
        // PBKDF2-HMAC-SHA256("password", "salt", 1, 32)
        let dk = pbkdf2_hmac_sha256(b"password", b"salt", 1);
        assert_eq!(
            to_hex(&dk),
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b"
        );
    }

    #[test]
    fn roundtrip_and_wrong_passphrase() {
        let salt = random_salt().unwrap();
        let plain = b"SQLite format 3\0 fake db bytes \xFF\x00".repeat(40);
        let enc = encrypt_bytes("correct horse battery staple", &salt, &plain).unwrap();
        assert!(enc.starts_with(MAGIC));
        assert_ne!(enc, plain.to_vec());
        assert_eq!(decrypt_bytes("correct horse battery staple", &enc).unwrap(), plain);
        assert!(decrypt_bytes("wrong", &enc).is_err());
    }

    #[test]
    fn tamper_is_detected() {
        let salt = random_salt().unwrap();
        let mut enc = encrypt_bytes("pw", &salt, b"hello world hello").unwrap();
        let mid = enc.len() / 2;
        enc[mid] ^= 0xFF;
        assert!(decrypt_bytes("pw", &enc).is_err());
        let mut bad_magic = encrypt_bytes("pw", &salt, b"x").unwrap();
        bad_magic[0] = b'Z';
        assert!(decrypt_bytes("pw", &bad_magic).is_err());
    }

    #[test]
    fn verifier_distinguishes_passphrase_and_encrypt_uses_random_nonce() {
        let salt = random_salt().unwrap();
        let v = verifier_hex("pw1", &salt);
        assert_eq!(v, verifier_hex("pw1", &salt));
        assert_ne!(v, verifier_hex("pw2", &salt));
        let a = encrypt_bytes("pw", &salt, b"same").unwrap();
        let b = encrypt_bytes("pw", &salt, b"same").unwrap();
        assert_ne!(a, b, "random nonce per encryption");
        assert_eq!(from_hex(&v).unwrap().len(), 32);
    }

    #[test]
    fn verify_passphrase_accepts_only_the_right_passphrase() {
        let salt = random_salt().unwrap();
        let salt_hex = to_hex(&salt);
        let stored = verifier_hex("correct-horse", &salt);
        assert!(verify_passphrase("correct-horse", &salt_hex, &stored));
        assert!(!verify_passphrase("wrong-horse", &salt_hex, &stored));
        assert!(!verify_passphrase("", &salt_hex, &stored));
        assert!(!verify_passphrase("correct-horse", "zz-not-hex", &stored));
        assert!(!verify_passphrase("correct-horse", &salt_hex, "00"));
    }
}
