import type { ChatMessage } from "./api";
import type { ProposedChange } from "./aiChange";

/**
 * Pure chat-panel state (AI Co-Pilot v2 Stage 2): DB-row → UI-message
 * mapping, the streaming/proposal reducer, and meta_json helpers. The
 * panel component owns I/O; everything here is deterministic and tested.
 */

export type ProposalStatus = "pending" | "accepted" | "rejected" | "auto-applied";

export type StoredProposal = {
  /** Raw skill change (canvas skeletons / note text) — materialized at apply time. */
  change: ProposedChange;
  label: string;
  summary: string;
  badge: string;
  status: ProposalStatus;
  /** Stage 4 edit-tool proposal: change is an already-converted full element list — apply directly, never append. */
  direct?: boolean;
};

export type AttachmentRef = { kind: "element" | "frame" | "board" | "note"; id?: string; label: string };

export type StoredFile = { name: string; text: string };

export type MessageMeta = {
  images?: string[];
  files?: StoredFile[];
  refs?: AttachmentRef[];
  proposals?: StoredProposal[];
  skillId?: string;
  skillName?: string;
  badgeEvidence?: string[];
  toolActivity?: string[];
  reasoning?: string;
  stopped?: boolean;
  selectionText?: string;
  /** Why auto-apply was refused for this turn's proposals (forced Ask). */
  additiveReasons?: string[];
};

export function parseMeta(metaJson: string | null | undefined): MessageMeta {
  if (!metaJson) return {};
  try {
    const v = JSON.parse(metaJson) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as MessageMeta) : {};
  } catch {
    return {};
  }
}

export function stringifyMeta(meta: MessageMeta): string {
  return JSON.stringify(meta);
}

export type UiMessage = {
  key: string;
  dbId?: number;
  role: string;
  content: string;
  meta: MessageMeta;
  badge: string | null;
};

export function messagesFromDb(rows: ChatMessage[]): UiMessage[] {
  return rows.map((r) => ({
    key: `db-${r.id}`,
    dbId: r.id,
    role: r.role,
    content: r.content,
    meta: parseMeta(r.meta_json),
    badge: r.badge,
  }));
}

export type ChatAction =
  | { type: "replace"; messages: UiMessage[] }
  | { type: "append"; message: UiMessage }
  | { type: "stream-token"; key: string; content: string }
  | { type: "proposal-status"; key: string; index: number; status: ProposalStatus; extra?: Partial<MessageMeta> };

export function chatReducer(state: UiMessage[], action: ChatAction): UiMessage[] {
  switch (action.type) {
    case "replace":
      return action.messages;
    case "append":
      return [...state, action.message];
    case "stream-token":
      return state.map((m) => (m.key === action.key ? { ...m, content: action.content } : m));
    case "proposal-status":
      return state.map((m) => {
        if (m.key !== action.key || !m.meta.proposals) return m;
        const proposals = m.meta.proposals.map((p, i) =>
          i === action.index ? { ...p, status: action.status } : p,
        );
        return { ...m, meta: { ...m.meta, ...action.extra, proposals } };
      });
  }
}

/** All proposal indexes in a message that are still awaiting a decision. */
export function pendingProposals(m: UiMessage): number[] {
  const out: number[] = [];
  (m.meta.proposals ?? []).forEach((p, i) => {
    if (p.status === "pending") out.push(i);
  });
  return out;
}
