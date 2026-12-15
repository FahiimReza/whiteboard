(() => {
  window.confirm = () => true;
  const dlg = document.querySelector('[role="dialog"]');
  if (!dlg) return "no dialog";
  const rows = [...dlg.querySelectorAll("button")].map((b) => b.innerText.trim());
  const restoreBtns = [...dlg.querySelectorAll("button")].filter((b) => b.innerText.trim() === "Restore");
  return { dialogButtons: rows, restoreCount: restoreBtns.length, text: dlg.innerText.slice(0, 300) };
})()
