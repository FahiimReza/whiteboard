import { describe, expect, it } from "vitest";
import { buildWireMessages, samplingFromSettings, thinkingFields } from "../aiClient";
import { classifyChange, type BoardSnapshot, type ProposedChange } from "../aiChange";
import { chatReducer, messagesFromDb, parseMeta, stringifyMeta, type UiMessage } from "../chatState";
import { buildBackup, parseBackup, serializeBackup } from "../backup";
import type { ChatMessage } from "../api";

describe("buildWireMessages (Stage 2 vision gating)", () => {
  it("keeps image parts on vision models", () => {
    const turns = [
      { role: "user" as const, content: "look", images: ["data:image/png;base64,AA", "data:image/png;base64,BB"] },
      { role: "assistant" as const, content: "seen" },
    ];
    const wire = buildWireMessages(turns, true);
    expect(wire[0].content).toEqual([
      { type: "text", text: "look" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AA" } },
      { type: "image_url", image_url: { url: "data:image/png;base64,BB" } },
    ]);
    expect(wire[1]).toEqual({ role: "assistant", content: "seen" });
  });

  it("drops images (keeps text) on text-only models", () => {
    const wire = buildWireMessages([{ role: "user", content: "look", images: ["data:image/png;base64,AA"] }], false);
    expect(wire).toEqual([{ role: "user", content: "look" }]);
  });

  it("leaves plain text turns untouched", () => {
    expect(buildWireMessages([{ role: "system", content: "sys" }], true)).toEqual([{ role: "system", content: "sys" }]);
    expect(buildWireMessages([{ role: "user", content: "hi" }], true)).toEqual([{ role: "user", content: "hi" }]);
  });
});

describe("samplingFromSettings", () => {
  it("maps defined fields and ignores the rest", () => {
    expect(samplingFromSettings({ temperature: 0.2, top_p: 0.9, top_k: 40, min_p: 0.05, presence_penalty: 0.1, ctx: 8192 })).toEqual({
      temperature: 0.2,
      top_p: 0.9,
      top_k: 40,
      min_p: 0.05,
      presence_penalty: 0.1,
    });
    expect(samplingFromSettings(undefined)).toEqual({});
    expect(samplingFromSettings(null)).toEqual({});
    expect(samplingFromSettings({})).toEqual({});
  });

  it("Stage 5: thinking toggle + reasoning_budget token cap pass through", () => {
    expect(samplingFromSettings({ thinking: "off", reasoning_budget: 4096 })).toEqual({ thinking: "off", max_tokens: 4096 });
    expect(samplingFromSettings({ thinking: "on", reasoning_budget: 0 })).toEqual({ thinking: "on" });
    expect(samplingFromSettings({ thinking: "  " })).toEqual({});
  });
});

describe("thinkingFields (Stage 5)", () => {
  it("only 'off' sends enable_thinking=false", () => {
    expect(thinkingFields({ thinking: "off" })).toEqual({ chat_template_kwargs: { enable_thinking: false } });
    expect(thinkingFields({ thinking: "on" })).toEqual({});
    expect(thinkingFields({})).toEqual({});
  });
});

const el = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "text", text: id, ...extra });
const snap = (elements: unknown[], note = ""): BoardSnapshot => ({ elements, files: {}, note });

describe("classifyChange (additive vs destructive)", () => {
  const before = snap([el("a"), el("b")], "hello");

  it("appended elements only → additive", () => {
    const proposed: ProposedChange = { label: "x", summary: "s", elements: [el("a"), el("b"), el("c")] };
    expect(classifyChange(before, proposed)).toEqual({ additive: true, reasons: [] });
  });

  it("note append-only → additive", () => {
    const proposed: ProposedChange = { label: "x", summary: "s", note: "hello\n\nmore" };
    expect(classifyChange(before, proposed).additive).toBe(true);
  });

  it("modified existing element → destructive", () => {
    const proposed: ProposedChange = { label: "x", summary: "s", elements: [el("a", { text: "changed" }), el("b")] };
    const cls = classifyChange(before, proposed);
    expect(cls.additive).toBe(false);
    expect(cls.reasons.join(" ")).toContain("modifies");
  });

  it("removed element → destructive", () => {
    const proposed: ProposedChange = { label: "x", summary: "s", elements: [el("a")] };
    const cls = classifyChange(before, proposed);
    expect(cls.additive).toBe(false);
    expect(cls.reasons.join(" ")).toContain("removes");
  });

  it("note replacement → destructive", () => {
    const proposed: ProposedChange = { label: "x", summary: "s", note: "totally new note" };
    const cls = classifyChange(before, proposed);
    expect(cls.additive).toBe(false);
    expect(cls.reasons.join(" ")).toContain("replaces the note");
  });

  it("empty change → destructive", () => {
    expect(classifyChange(before, { label: "x", summary: "s" }).additive).toBe(false);
  });

  it("append + note-append combined → additive", () => {
    const proposed: ProposedChange = { label: "x", summary: "s", elements: [el("a"), el("b"), el("c")], note: "hello!" };
    expect(classifyChange(before, proposed).additive).toBe(true);
  });
});

describe("chatReducer + meta", () => {
  const row = (id: number, role: string, content: string, meta_json: string | null = null, badge: string | null = null): ChatMessage => ({
    id,
    conversation_id: 7,
    role,
    content,
    meta_json,
    badge,
    created_at: 1,
  });

  it("maps DB rows and parses meta defensively", () => {
    const msgs = messagesFromDb([row(1, "user", "hi"), row(2, "assistant", "yo", "{bad json"), row(3, "assistant", "p", stringifyMeta({ proposals: [] }), "UNVERIFIED")]);
    expect(msgs[0]).toMatchObject({ key: "db-1", dbId: 1, role: "user", meta: {} });
    expect(msgs[1].meta).toEqual({});
    expect(msgs[2].badge).toBe("UNVERIFIED");
    expect(parseMeta(null)).toEqual({});
    expect(parseMeta("[1,2]")).toEqual({});
  });

  it("stream-token updates only the draft bubble", () => {
    const base: UiMessage[] = messagesFromDb([row(1, "user", "hi")]);
    const withDraft = chatReducer(base, { type: "append", message: { key: "draft-assistant", role: "assistant", content: "", meta: {}, badge: null } });
    const streamed = chatReducer(withDraft, { type: "stream-token", key: "draft-assistant", content: "partial…" });
    expect(streamed[0].content).toBe("hi");
    expect(streamed[1].content).toBe("partial…");
  });

  it("proposal-status flips one proposal and merges meta extras", () => {
    const meta = stringifyMeta({
      proposals: [
        { change: { label: "a", summary: "s" }, label: "A", summary: "", badge: "UNVERIFIED", status: "pending" },
        { change: { label: "b", summary: "s" }, label: "B", summary: "", badge: "UNVERIFIED", status: "pending" },
      ],
    });
    const base = messagesFromDb([row(9, "assistant", "here", meta)]);
    const next = chatReducer(base, { type: "proposal-status", key: "db-9", index: 0, status: "accepted", extra: { additiveReasons: undefined } });
    expect(next[0].meta.proposals?.[0].status).toBe("accepted");
    expect(next[0].meta.proposals?.[1].status).toBe("pending");
  });
});

describe("backup v2 chats", () => {
  const board = { name: "Alpha", tags: [], canvas: null, note: "n" };

  it("round-trips chats (conversation + messages + meta + badge)", () => {
    const backup = buildBackup([board], "2026-01-01T00:00:00Z", [], [
      {
        board_name: "Alpha",
        conversation: { title: "Fractions", mode: "explain", skill_id: "study", apply_mode: "auto", summary: "so far", summary_upto_msg_id: 5 },
        messages: [
          { role: "user", content: "explain this", meta_json: '{"refs":[{"kind":"element","id":"e1","label":"Title"}]}' },
          { role: "assistant", content: "sure", badge: "UNVERIFIED" },
        ],
      },
    ]);
    const parsed = parseBackup(serializeBackup(backup));
    expect(parsed.version).toBe(2);
    expect(parsed.chats).toHaveLength(1);
    expect(parsed.chats?.[0].board_name).toBe("Alpha");
    expect(parsed.chats?.[0].conversation.title).toBe("Fractions");
    expect(parsed.chats?.[0].conversation.skill_id).toBe("study");
    expect(parsed.chats?.[0].messages[1].badge).toBe("UNVERIFIED");
    expect(parsed.chats?.[0].messages[0].meta_json).toContain("refs");
  });

  it("still parses v1 backups (no chats field)", () => {
    const v1 = JSON.stringify({
      app: "whiteboard",
      version: 1,
      exported_at: "2026-01-01T00:00:00Z",
      boards: [{ name: "Old", tags: [], canvas: null, note: "legacy" }],
    });
    const parsed = parseBackup(v1);
    expect(parsed.version).toBe(1);
    expect(parsed.boards[0].name).toBe("Old");
    expect(parsed.chats).toEqual([]);
  });
});
