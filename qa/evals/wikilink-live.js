(() => {
  return (async () => {
    const inv = window.__TAURI_INTERNALS__.invoke;
    const src = await inv("create_board", { name: "LinkSrc" });
    const dst = await inv("create_board", { name: "LinkDst" });
    await inv("save_note", { boardId: src.id, content: "go to [[LinkDst]] and [[Missing QA]]" });
    const before = await inv("resolve_wikilink", { sourceId: src.id, rawName: "LinkDst" });
    await inv("rename_board", { id: dst.id, name: "LinkDst Renamed" });
    const after = await inv("resolve_wikilink", { sourceId: src.id, rawName: "LinkDst" });
    const links = await inv("board_links", { boardId: src.id });
    return { srcId: src.id, dstId: dst.id, before, after, out: links.out, incomingOfSrc: links.incoming };
  })();
})()
