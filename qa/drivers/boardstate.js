(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const boards = await inv("list_boards", {});
  const b = boards.find((x) => x.name === "AI Verify");
  if (!b) return { error: "board not found", boards: boards.map((x) => x.name) };
  const canvas = await inv("get_canvas", { boardId: b.id });
  const note = await inv("get_note", { boardId: b.id });
  let els = [];
  try { els = JSON.parse(canvas || "{}").elements || []; } catch {}
  return {
    boardId: b.id,
    canvasElementTypes: els.filter((e) => !e.isDeleted).map((e) => e.type),
    textSamples: els.filter((e) => e.type === "text" && !e.isDeleted).map((e) => e.text).slice(0, 12),
    noteStart: (note || "").slice(0, 300),
  };
})()
