(() => {
  return (async () => {
    const inv = window.__TAURI_INTERNALS__.invoke;
    const url = "data:image/png;base64,bGl2ZS1taWdyYXRpb24taW1hZ2U="; // live-migration-image
    const board = await inv("create_board", { name: "ImgDedupeQA" });
    const mk = (fid, u) =>
      JSON.stringify({
        elements: [{ id: "e1", type: "image", x: 0, y: 0, width: 10, height: 10, fileId: fid }],
        files: { [fid]: { id: fid, mimeType: "image/png", created: 1, dataURL: u } },
      });
    await inv("save_canvas", { boardId: board.id, json: mk("fa", url) });
    await inv("save_canvas", { boardId: board.id, json: mk("fb", url) });
    const reread = await inv("get_canvas", { boardId: board.id });
    const hasUrl = typeof reread === "string" && reread.includes(url);
    await inv("delete_board", { id: board.id });
    return { boardId: board.id, hasUrlAfterReread: hasUrl };
  })();
})()
