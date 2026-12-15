(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const board = await inv("create_board", { name: "Confirm Test" });
  return { boardId: board.id, name: board.name };
})()
