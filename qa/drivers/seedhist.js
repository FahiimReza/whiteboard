(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const board = await inv("create_board", { name: "History Verify" });
  await inv("save_note", { boardId: board.id, content: "version-one-marker content" });
  const snapId = await inv("create_snapshot", { boardId: board.id, label: "manual step5" });
  await inv("save_note", { boardId: board.id, content: "version-two-marker content" });
  const hist = await inv("list_history", { boardId: board.id });
  return { boardId: board.id, snapId, history: hist.map((h) => ({ id: h.id, label: h.label, noteChars: h.note_chars })) };
})()
