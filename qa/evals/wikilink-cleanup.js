(() => {
  return (async () => {
    const inv = window.__TAURI_INTERNALS__.invoke;
    const boards = await inv("list_boards", {});
    const killed = [];
    for (const name of ["LinkSrc", "LinkDst", "LinkDst Renamed"]) {
      const b = boards.find((x) => x.name === name);
      if (b) {
        await inv("delete_board", { id: b.id });
        killed.push(b.id);
      }
    }
    return { deleted: killed };
  })();
})()
