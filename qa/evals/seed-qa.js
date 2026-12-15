(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const existing = await inv("list_boards", {});
  const old = existing.find((b) => b.name === "QA Main");
  if (old) {
    try { await inv("trash_board", { id: old.id }); } catch {}
    await inv("delete_board", { id: old.id });
  }
  const board = await inv("create_board", { name: "QA Main" });
  const mkText = (id, x, y, text) => ({ id, type: "text", x, y, width: 230, height: 25, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0", roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, text, fontSize: 20, fontFamily: 1, textAlign: "left", verticalAlign: "top", containerId: null, originalText: text, lineHeight: 1.25, autoResize: true });
  const els = [
    mkText("qa1", 100, 100, "Login Issues"),
    mkText("qa2", 100, 200, "Password Reset Flow"),
    mkText("qa3", 100, 300, "Database Optimization"),
    mkText("qa4", 100, 400, "Deployment Checklist"),
  ];
  // 1x1 transparent PNG image element with embedded dataURL file (#4)
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  els.push({ id: "qaimg1", type: "image", x: 420, y: 100, width: 60, height: 60, angle: 0, strokeColor: "transparent", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a1", roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, status: "saved", fileId: png, scale: [1, 1], crop: null });
  await inv("save_canvas", { boardId: board.id, json: JSON.stringify({ elements: els, files: { [png]: { mimeType: "image/png", id: png, dataURL: png, createdTimestamp: 1 } } }) });
  const note = [
    "# QA Main note",
    "",
    "The login service had error rate problems after the zebra deployment.",
    "Database optimization reduced query time for the reports dashboard.",
    "",
    "- [ ] verify zebra rollout",
    "- [ ] check quokka metrics",
    "",
    "See [[Board 1]] and [[Missing QA Link]]. #qatest #release",
  ].join("\n");
  await inv("save_note", { boardId: board.id, content: note });
  return { boardId: board.id, noteLen: note.length, canvasCount: els.length };
})()
