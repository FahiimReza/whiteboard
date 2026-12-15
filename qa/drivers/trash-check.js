(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const trash = await inv("list_trash", {});
  return { trash: trash.map((b) => b.name + "#" + b.id) };
})()
