# Updates (Tauri updater) — wiring, currently DISABLED in builds

The updater plugin is wired behind two independent flags and is **off by
default**. Nothing in a default build contacts any update server. Enable it
only when you have (a) a signing keypair and (b) a reachable feed URL.

## Status in this repo

- Rust: `tauri-plugin-updater` is an optional dependency behind the Cargo
  feature `updater` (`src-tauri/Cargo.toml`). Default builds do not compile
  the plugin.
- JS: `@tauri-apps/plugin-updater` is installed, but the "Check for updates"
  button in Settings renders only when `VITE_ENABLE_UPDATER=true` was set at
  frontend build time.
- No `plugins.updater` config and no `updater:default` capability are present
  yet — both are required before the feature can work (steps below).

## 1. Generate a signing keypair (once)

```powershell
npm run tauri signer generate -w "$env:USERPROFILE\.tauri\whiteboard.key"
```

- Prints the **public key** — this goes into `tauri.conf.json` (step 3). It is
  safe to commit.
- Writes the **private key** to the `-w` path, plus a `.pub` sibling. Keep the
  private key **out of git**, backed up somewhere safe: losing it means
  existing installs can never be updated again (they will reject bundles
  signed with any other key).
- You will be prompted for a key password (or set
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in the environment).

## 2. Host a feed (`latest.json`)

The updater polls a static JSON document, e.g. on GitHub Pages or any HTTPS
static host. For each release you publish:

- the signed installer asset(s) (`*-setup.exe`, `*.msi`, …),
- their `.sig` signature files produced by `tauri build` (step 4),
- and a `latest.json` in the format documented at
  <https://v2.tauri.app/plugin/updater/> (version, notes, per-platform
  `url` + `signature`).

`endpoints` in the config (step 3) must point at that `latest.json` URL(s).

## 3. Configure the app (only when feed + key exist)

In `src-tauri/tauri.conf.json`, add under `plugins`:

```jsonc
"updater": {
  "pubkey": "<public key from step 1>",
  "endpoints": ["https://your-host/latest.json"]
}
```

In `src-tauri/capabilities/default.json`, add `"updater:default"` to
`permissions`.

## 4. Build signed releases with the feature on

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content "$env:USERPROFILE\.tauri\whiteboard.key" -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<key password>"
$env:VITE_ENABLE_UPDATER = "true"
npm run tauri build -- --features updater
```

`tauri build` then emits `.sig` files next to the installers; upload those and
`latest.json` (step 2) for every release. Bump `version` in
`src-tauri/tauri.conf.json` (and `package.json`) per release — the updater
compares against it.

Notes:

- Without `TAURI_SIGNING_PRIVATE_KEY` set, `tauri build` produces unsigned
  artifacts and updater installs will fail signature verification — always
  build release installers with the key env vars set.
- The Settings flow checks, downloads, and installs via
  `update.downloadAndInstall()`, then asks the user to restart. For automatic
  relaunch, pair with `tauri-plugin-process` (`@tauri-apps/plugin-process`)
  in a future change.
- Rollback = publish a corrected `latest.json` pointing at the previous
  signed artifacts (users who already updated need a higher `version` with
  the fixed binaries, since the updater only moves forward).
