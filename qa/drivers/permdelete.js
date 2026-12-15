(() => {
  window.confirm = () => true;
  const dlg = document.querySelector('[role="dialog"]');
  if (!dlg) return "no dialog";
  const btn = [...dlg.querySelectorAll("button")].find((b) => b.innerText.trim() === "Delete forever");
  if (btn) { btn.click(); return "clicked Delete forever"; }
  return "not found: " + dlg.innerText.slice(0, 200);
})()
