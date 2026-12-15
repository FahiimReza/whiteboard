(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const btn = dlg && [...dlg.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === "Enable");
  if (!btn) return "NO ENABLE BUTTON";
  btn.click();
  return "clicked Enable";
})()
