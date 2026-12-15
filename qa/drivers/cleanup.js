(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const boards = await inv("list_boards", {});
  const keep = boards.find((b) => b.name === "Board 1");
  const removed = [];
  for (const b of boards) {
    if (keep && b.id === keep.id) continue;
    await inv("delete_board", { id: b.id });
    removed.push(b.name);
  }
  const after = await inv("list_boards", {});
  return { removedCount: removed.length, remaining: after.map((b) => b.name) };
})()
