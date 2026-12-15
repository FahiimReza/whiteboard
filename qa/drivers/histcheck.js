(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const boards = await inv("list_boards", {});
  const b = boards.find((x) => x.name === "History Verify");
  const note = await inv("get_note", { boardId: b.id });
  const hist = await inv("list_history", { boardId: b.id });
  return { note, historyLabels: hist.map((h) => h.label) };
})()
