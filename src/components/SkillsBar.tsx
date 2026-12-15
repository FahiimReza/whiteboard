/**
 * Skills bar: the skill chip ("Auto / General / <skill>") plus a small panel
 * for choosing a skill + mode and running it against the current board.
 * Every run produces a ProposedChange shown in the existing preview dialog —
 * nothing is applied until the user Accepts.
 */

import { useEffect } from "react";
import { Sparkles, X } from "lucide-react";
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
      className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-50 hover:bg-slate-100 dark:bg-[#181c22] dark:hover:bg-[#21262e] border border-slate-200/70 dark:border-[#262c36] transition-colors cursor-pointer"
      onClick={onClick}
      title="AI skill (Auto = the model picks; General = no skill)"
      aria-label={`Active AI skill: ${label}. Change skill.`}
    >
      <Sparkles className="w-3.5 h-3.5 text-blue-500 shrink-0" />
      {label}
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
      <div className="w-[480px] max-w-[92vw] max-h-[85vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-[#2a303b] bg-white dark:bg-[#181b21] dark:text-slate-100 p-5 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold tracking-tight">AI Skills</h2>
          <button type="button" className="inline-flex items-center justify-center p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-[#232933] transition-colors cursor-pointer" onClick={onClose} aria-label="Close skills">
            <X className="w-4 h-4" />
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
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${mode === m ? "bg-blue-600 text-white border-blue-600" : "border-slate-200/80 dark:border-[#2b313d] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232933]"}`}
              onClick={() => onModeChange(m)}
            >
              {modeLabel(m)}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="mb-3 w-full rounded-lg border border-slate-200/80 dark:border-[#2b313d] px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232933] transition-colors cursor-pointer disabled:opacity-50"
          onClick={onContinue}
          disabled={busy}
        >
          Continue where I stopped
        </button>

        <form onSubmit={submit} className="flex gap-2">
          <input
            name="skillMessage"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 dark:border-[#262c36] bg-slate-50 dark:bg-[#111419] px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
            placeholder="e.g. draw a flowchart · solve the rest · quiz me"
            aria-label="Skill request"
            autoFocus
          />
          <button
            type="submit"
            className="rounded-lg bg-blue-600 hover:bg-blue-700 px-3 py-1.5 text-sm font-medium text-white shadow-xs transition-all duration-150 active:scale-[0.98] cursor-pointer disabled:opacity-50"
            disabled={busy}
          >
            {busy ? "…" : "Run"}
          </button>
        </form>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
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
      className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${active ? "bg-blue-600 text-white border-blue-600" : "border-slate-200/80 dark:border-[#2b313d] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232933]"}`}
      onClick={() => onChange(value)}
    >
      {label}
    </button>
  );
}
