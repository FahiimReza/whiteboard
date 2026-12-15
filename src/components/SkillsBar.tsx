/**
 * Skills bar: the skill chip ("Auto / General / <skill>") plus a small panel
 * for choosing a skill + mode and running it against the current board.
 * Every run produces a ProposedChange shown in the existing preview dialog —
 * nothing is applied until the user Accepts.
 */

import { useEffect } from "react";
import { ALL_MODES, modeLabel, type Mode } from "@/lib/agent/types";

export type SkillOption = { id: string; name: string };

type Props = {
  open: boolean;
  onClose: () => void;
  /** Current selection: null = Auto, "general" = General, else a skill id. */
  selected: string | null;
  onSelectedChange: (id: string | null) => void;
  mode: Mode;
  onModeChange: (m: Mode) => void;
  skills: SkillOption[];
  onRun: (message: string) => void;
  onContinue: () => void;
  busy: boolean;
};

export function SkillChip({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="border rounded px-2 py-1 text-xs hover:bg-gray-100 dark:hover:bg-neutral-700"
      onClick={onClick}
      title="AI skill (Auto = the model picks; General = no skill)"
      aria-label={`Active AI skill: ${label}. Change skill.`}
    >
      ✨ {label}
    </button>
  );
}

export function SkillsBar({
  open,
  onClose,
  selected,
  onSelectedChange,
  mode,
  onModeChange,
  skills,
  onRun,
  onContinue,
  busy,
}: Props) {
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onClose]);

  if (!open) return null;

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const msg = String(fd.get("skillMessage") ?? "").trim();
    if (msg) onRun(msg);
    else onRun(selected && selected !== "general" ? "Do it" : "Help me with this note");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-24"
      role="dialog"
      aria-modal="true"
      aria-label="AI skills"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[480px] max-w-[92vw] rounded border bg-white p-4 shadow-xl dark:bg-neutral-900">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">AI Skills</h2>
          <button type="button" className="rounded p-1 hover:bg-gray-100 dark:hover:bg-neutral-700" onClick={onClose} aria-label="Close skills">
            ✕
          </button>
        </div>

        <div className="mb-3 flex flex-wrap gap-1" role="radiogroup" aria-label="Skill">
          <SkillRadio label="Auto" value={null} selected={selected} onChange={onSelectedChange} />
          <SkillRadio label="General" value="general" selected={selected} onChange={onSelectedChange} />
          {skills.map((s) => (
            <SkillRadio key={s.id} label={s.name} value={s.id} selected={selected} onChange={onSelectedChange} />
          ))}
        </div>

        <div className="mb-3 flex flex-wrap gap-1" role="radiogroup" aria-label="Mode">
          {ALL_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              className={`rounded border px-2 py-1 text-xs ${mode === m ? "bg-blue-600 text-white" : "hover:bg-gray-100 dark:hover:bg-neutral-700"}`}
              onClick={() => onModeChange(m)}
            >
              {modeLabel(m)}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="mb-3 w-full rounded border px-2 py-1.5 text-sm hover:bg-gray-100 dark:hover:bg-neutral-700"
          onClick={onContinue}
          disabled={busy}
        >
          Continue where I stopped
        </button>

        <form onSubmit={submit} className="flex gap-2">
          <input
            name="skillMessage"
            className="min-w-0 flex-1 rounded border px-2 py-1.5 dark:bg-neutral-800"
            placeholder="e.g. draw a flowchart · solve the rest · quiz me"
            aria-label="Skill request"
            autoFocus
          />
          <button
            type="submit"
            className="rounded bg-blue-600 px-3 py-1.5 text-sm text-white disabled:opacity-50"
            disabled={busy}
          >
            {busy ? "…" : "Run"}
          </button>
        </form>
        <p className="mt-2 text-xs opacity-60">
          Runs propose a preview — nothing changes until you Accept. Check the VERIFIED / UNVERIFIED badge before accepting.
        </p>
      </div>
    </div>
  );
}

function SkillRadio({
  label,
  value,
  selected,
  onChange,
}: {
  label: string;
  value: string | null;
  selected: string | null;
  onChange: (v: string | null) => void;
}) {
  const active = selected === value;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      className={`rounded border px-2 py-1 text-xs ${active ? "bg-blue-600 text-white" : "hover:bg-gray-100 dark:hover:bg-neutral-700"}`}
      onClick={() => onChange(value)}
    >
      {label}
    </button>
  );
}
