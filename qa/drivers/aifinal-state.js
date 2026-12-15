(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const boards = await inv("list_boards", {});
  const b = boards.find((x) => x.name === "AI Final");
  if (!b) return { error: "not found", boards: boards.map((x) => x.name) };
  const canvas = await inv("get_canvas", { boardId: b.id });
  const note = await inv("get_note", { boardId: b.id });
  let els = [];
  try { els = JSON.parse(canvas || "{}").elements || []; } catch {}
  const live = els.filter((e) => !e.isDeleted);
  return {
    boardId: b.id,
    canvasCount: live.length,
    canvasTypes: live.map((e) => e.type),
    textSamples: live.filter((e) => e.type === "text").map((e) => e.text).slice(0, 14),
    noteLen: (note || "").length,
    noteStart: (note || "").slice(0, 220),
    noteEnd: (note || "").slice(-220),
  };
})()
