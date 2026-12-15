import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { useFocusTrap } from "@/lib/useFocusTrap";

/** Startup unlock prompt (#18). Shown instead of boards while the
 * encrypted database is locked; there is deliberately no dismiss. */
export default function UnlockModal({ onUnlocked }: { onUnlocked: () => void }) {
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const trapRef = useRef<HTMLFormElement>(null);
  useFocusTrap(trapRef, true);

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
        ref={trapRef}
        className="wb-modal"
        onSubmit={(e) => {
          e.preventDefault();
          void unlock();
        }}
      >
        <div className="font-bold mb-1">🔒 Database encrypted</div>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">
          Enter your passphrase to open your boards. While the app runs, your database is held only in memory —
          no readable copy is written to disk. If you have lost or forgotten the passphrase, the encrypted
          database cannot be recovered; restore from an exported backup instead.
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
