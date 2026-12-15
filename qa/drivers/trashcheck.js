(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const boards = await inv("list_boards", {});
  const trash = await inv("list_trash", {});
  return {
    boards: boards.map((b) => b.name),
    trash: trash.map((b) => b.name),
  };
})()
