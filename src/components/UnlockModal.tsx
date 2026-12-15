import { useState } from "react";
import { api } from "@/lib/api";

/** Startup unlock prompt (#18). Shown instead of boards while the
 * encrypted database is locked; there is deliberately no dismiss. */
export default function UnlockModal({ onUnlocked }: { onUnlocked: () => void }) {
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const unlock = async () => {
    setBusy(true);
    setError("");
    try {
      await api.unlockDatabase(passphrase);
      onUnlocked();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60]" role="alertdialog" aria-modal="true" aria-label="Unlock database">
      <form
        className="wb-modal"
        onSubmit={(e) => {
          e.preventDefault();
          void unlock();
        }}
      >
        <div className="font-bold mb-1">🔒 Database encrypted</div>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">
          Enter your passphrase to decrypt and open your boards. The database stays encrypted on disk while the
          app is closed; it is plaintext in memory (and as a file) only while running.
        </p>
        <label className="block text-sm mb-2">
          Passphrase
          <input
            autoFocus
            type="password"
            className="border rounded w-full px-2 py-1"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            aria-label="Database passphrase"
          />
        </label>
        {error && <div className="text-sm text-red-600 mb-2 break-words">{error}</div>}
        <button type="submit" className="bg-black text-white rounded px-3 py-1 disabled:opacity-50 dark:bg-white dark:text-black" disabled={busy || !passphrase}>
          {busy ? "Unlocking…" : "Unlock database"}
        </button>
      </form>
    </div>
  );
}
