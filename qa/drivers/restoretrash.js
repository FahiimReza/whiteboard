(() => {
  window.confirm = () => true;
  const dlg = document.querySelector('[role="dialog"]');
  if (!dlg) return "no dialog";
  const spans = [...dlg.querySelectorAll("span")].filter((s) => s.innerText.trim() === "Trash Verify");
  const row = spans[0]?.parentElement;
  const btn = row ? [...row.querySelectorAll("button")].find((b) => b.innerText.trim() === "Restore") : null;
  if (btn) { btn.click(); return "clicked Restore for Trash Verify"; }
  return "restore button not found; row=" + (row?.innerText || "none");
})()
