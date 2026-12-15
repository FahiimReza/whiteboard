(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const btn = dlg && [...dlg.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === "Ask");
  if (!btn) return "NO ASK BUTTON";
  btn.click();
  return "clicked Ask submit";
})()
