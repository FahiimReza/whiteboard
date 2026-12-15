(async () => {
  window.confirm = () => true;
  const inv = window.__TAURI_INTERNALS__.invoke;
  const board = await inv("create_board", { name: "Trash Verify" });
  const forever = await inv("create_board", { name: "Trash Forever" });
  await inv("save_note", { boardId: board.id, content: "trash me and restore me" });
  return { trashVerifyId: board.id, trashForeverId: forever.id };
})()
