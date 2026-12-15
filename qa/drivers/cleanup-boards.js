(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const all = await inv("list_boards", {});
  const targets = all.filter((b) => ["Export Verify", "AI Final", "AI Verify"].includes(b.name));
  const removed = [];
  for (const b of targets) {
    try { await inv("trash_board", { id: b.id }); } catch {}
    await inv("delete_board", { id: b.id });
    removed.push(b.name + "#" + b.id);
  }
  const after = await inv("list_boards", {});
  return { removed, remaining: after.map((b) => b.name + "#" + b.id) };
})()
