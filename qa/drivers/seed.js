(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const board = await inv("create_board", { name: "AI Verify" });
  const texts = [
    "Fix login bug",
    "Login page crashes on submit",
    "Database migration needed",
    "Add indexes to users table",
    "Deploy to staging Friday",
    "Write release notes",
  ];
  const els = texts.map((t, i) => ({
    id: "t" + (i + 1), type: "text",
    x: 100 + i * 170, y: 100 + (i % 2) * 120, width: 150, height: 25,
    angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent",
    fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1,
    opacity: 100, groupIds: [], frameId: null, index: "a" + i, roundness: null,
    seed: i + 1, version: 1, versionNonce: i + 10, isDeleted: false,
    boundElements: null, updated: 1, link: null, locked: false,
    text: t, fontSize: 20, fontFamily: 1, textAlign: "left", verticalAlign: "top",
    containerId: null, originalText: t, lineHeight: 1.25, autoResize: true,
  }));
  await inv("save_canvas", { boardId: board.id, json: JSON.stringify({ elements: els, files: {} }) });
  const note = "Meeting notes: launch checklist. The login bug blocks release. We must fix the SSO timeout, write the migration script, and notify customers before the Friday deploy. Action: Anna to prep the rollback plan.";
  await inv("save_note", { boardId: board.id, content: note });
  return { boardId: board.id, name: board.name };
})()
