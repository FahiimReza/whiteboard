(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const board = await inv("create_board", { name: "AI Final" });
  const mkText = (id, x, y, text) => ({ id, type: "text", x, y, width: 220, height: 25, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0", roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, text, fontSize: 20, fontFamily: 1, textAlign: "left", verticalAlign: "top", containerId: null, originalText: text, lineHeight: 1.25, autoResize: true });
  const els = [
    mkText("af1", 100, 100, "Login Issues"),
    mkText("af2", 100, 200, "Database Optimization"),
    mkText("af3", 100, 300, "Deployment and Release"),
    mkText("af4", 100, 400, "User Authentication Flow"),
  ];
  await inv("save_canvas", { boardId: board.id, json: JSON.stringify({ elements: els, files: {} }) });
  const note = [
    "# Release Checklist",
    "",
    "Before shipping, run the full test suite and confirm every check passes on a clean machine.",
    "The release notes must describe user-visible changes in plain language, not internal refactors.",
    "",
    "After shipping, watch error reports for the first hour and keep a rollback build ready.",
    "If a critical regression appears, revert immediately and communicate the rollback to users.",
    "",
    "Documentation updates are part of the release, not a follow-up task.",
  ].join("\n");
  await inv("save_note", { boardId: board.id, content: note });
  return { boardId: board.id, noteLen: note.length };
})()
