(() => {
  const nameEl = [...document.querySelectorAll("*")].find(
    (e) => e.children.length === 0 && (e.innerText || "").trim() === "Import QA Note"
  );
  if (!nameEl) return "BOARD ROW NOT FOUND";
  let row = nameEl;
  for (let i = 0; i < 5 && row; i++) {
    const btns = [...row.querySelectorAll("button")];
    const del = btns.find((b) => (b.innerText || "").trim() === "✕");
    if (del) { del.click(); return "clicked delete for Import QA Note"; }
    row = row.parentElement;
  }
  return "NO DELETE BUTTON IN ROW";
})()
