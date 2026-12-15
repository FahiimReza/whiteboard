(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const exactBtn = (scope, text) =>
    [...scope.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === text);
  function rowBtn(fromEl, label) {
    let row = fromEl.parentElement;
    for (let i = 0; i < 6 && row; i++) {
      const b = [...row.querySelectorAll("button")].find((x) => (x.innerText || "").trim() === label);
      if (b) return b;
      row = row.parentElement;
    }
    return null;
  }
  return (async () => {
    const el = [...document.querySelectorAll("button")].find(
      (e) => (e.innerText || "").trim().startsWith("QA Main")
    );
    if (!el) return "QA Main button not found";
    const del = rowBtn(el, "✕");
    if (!del) return "no delete btn";
    del.click();
    await sleep(800);
    const confirm = exactBtn(document, "Confirm");
    if (!confirm) return "no confirm";
    confirm.click();
    await sleep(1200);
    const trashBtn = [...document.querySelectorAll("button")].find((b) => (b.innerText || "").includes("Trash"));
    if (!trashBtn) return "trashed; no trash btn";
    trashBtn.click();
    await sleep(1500);
    const dlg = document.querySelector('[role="dialog"]') || document;
    const tel = [...dlg.querySelectorAll("*")].find(
      (e) => e.children.length === 0 && (e.innerText || "").trim().startsWith("QA Main")
    );
    if (!tel) return "trashed; not found in trash dialog";
    const forever = rowBtn(tel, "Delete forever");
    if (!forever) return "trashed; no delete-forever btn";
    forever.click();
    await sleep(800);
    const confirm2 = exactBtn(document, "Confirm");
    if (!confirm2) return "trashed; no permanent confirm";
    confirm2.click();
    await sleep(1200);
    return "QA Main permanently deleted";
  })();
})()
