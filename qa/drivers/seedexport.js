(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const board = await inv("create_board", { name: "Export Verify" });
  const els = [
    { id: "ex1", type: "text", x: 100, y: 100, width: 200, height: 25, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0", roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, text: "export me", fontSize: 20, fontFamily: 1, textAlign: "left", verticalAlign: "top", containerId: null, originalText: "export me", lineHeight: 1.25, autoResize: true },
  ];
  await inv("save_canvas", { boardId: board.id, json: JSON.stringify({ elements: els, files: {} }) });
  await inv("save_note", { boardId: board.id, content: "export note body" });
  return { boardId: board.id };
})()
