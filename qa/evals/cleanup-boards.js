(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const leaf = (scope, text) =>
    [...scope.querySelectorAll("*")].find((e) => e.children.length === 0 && (e.innerText || "").trim() === text);
  const exactBtn = (scope, text) =>
    [...scope.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === text);
  function rowBtn(nameEl, label) {
    let row = nameEl;
    for (let i = 0; i < 6 && row; i++) {
      const b = [...row.querySelectorAll("button")].find((x) => (x.innerText || "").trim() === label);
      if (b) return b;
      row = row.parentElement;
    }
    return null;
  }
  return (async () => {
    const log = [];
    const names = ["QuickCap QA", "Import QA Note", "Brainstorm template", "QA Main"];
    for (const name of names) {
      const el = leaf(document, name);
      if (!el) { log.push(name + ": row not found"); continue; }
      const del = rowBtn(el, "✕");
      if (!del) { log.push(name + ": no delete btn"); continue; }
      del.click();
      await sleep(800);
      const confirm = exactBtn(document, "Confirm");
      if (!confirm) { log.push(name + ": no confirm"); continue; }
      confirm.click();
      await sleep(1000);
      log.push(name + ": trashed");
    }
    const trashBtn = [...document.querySelectorAll("button")].find((b) => (b.innerText || "").includes("Trash"));
    if (!trashBtn) return log.concat("trash button not found");
    trashBtn.click();
    await sleep(1500);
    const dlg = document.querySelector('[role="dialog"]') || document;
    for (const name of names) {
      const el = leaf(dlg, name);
      if (!el) { log.push(name + ": not in trash"); continue; }
      const forever = rowBtn(el, "Delete forever");
      if (!forever) { log.push(name + ": no delete-forever btn"); continue; }
      forever.click();
      await sleep(800);
      const confirm = exactBtn(document, "Confirm");
      if (!confirm) { log.push(name + ": no permanent confirm"); continue; }
      confirm.click();
      await sleep(1100);
      log.push(name + ": permanently deleted");
    }
    return log;
  })();
})()
