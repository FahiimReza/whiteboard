(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const boards = await inv("list_boards", {});
  const b = boards.find((x) => x.name === "AI Verify");
  const note = (await inv("get_note", { boardId: b.id })) || "";
  return {
    len: note.length,
    hasSummaryHeading: note.includes("## Summary"),
    headings: note.split("\n").filter((l) => l.startsWith("#")),
    tail: note.slice(-400),
  };
})()
