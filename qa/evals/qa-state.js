(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const boards = await inv("list_boards", {});
  const b = boards.find((x) => x.name === "QA Main");
  if (!b) return { error: "QA Main not found", boards: boards.map((x) => x.name) };
  const canvas = await inv("get_canvas", { boardId: b.id });
  const note = await inv("get_note", { boardId: b.id });
  let parsed = {};
  try { parsed = JSON.parse(canvas || "{}"); } catch {}
  const els = (parsed.elements || []).filter((e) => !e.isDeleted);
  return {
    boardId: b.id,
    tags: b.tags,
    canvasCount: els.length,
    canvasTypes: els.map((e) => e.type),
    hasImageFile: !!(parsed.files && Object.keys(parsed.files).length),
    textSamples: els.filter((e) => e.type === "text").map((e) => e.text).slice(0, 16),
    noteLen: (note || "").length,
    note: (note || "").slice(0, 400),
  };
})()
