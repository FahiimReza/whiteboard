(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const boards = await inv("list_boards", {});
  const names = boards.map((b) => b.name);
  const t = boards.find((b) => /brainstorm/i.test(b.name));
  if (!t) return { found: false, names };
  const canvas = await inv("get_canvas", { boardId: t.id });
  let els = [];
  try { els = JSON.parse(canvas || "{}").elements || []; } catch {}
  const live = els.filter((e) => !e.isDeleted);
  return {
    found: true,
    name: t.name,
    count: live.length,
    types: [...new Set(live.map((e) => e.type))],
    frames: live.filter((e) => e.type === "frame").length,
    arrows: live.filter((e) => e.type === "arrow").length,
  };
})()
