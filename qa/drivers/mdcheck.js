(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const hits = await inv("search", { query: "md-import-marker" });
  const boards = await inv("list_boards", {});
  return {
    hits: hits.map((h) => ({ name: h.name, snippet: h.snippet })),
    boardCount: boards.length,
    lastBoards: boards.slice(-3).map((b) => b.name),
  };
})()
