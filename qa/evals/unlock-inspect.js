(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const scope = dlg || document;
  const inputs = [...scope.querySelectorAll("input")].map((i) => ({
    ph: i.getAttribute("placeholder"), aria: i.getAttribute("aria-label"), type: i.type,
  }));
  const btns = [...scope.querySelectorAll("button")].map((b) => (b.innerText || "").trim()).filter(Boolean);
  return { dialogLabel: dlg && dlg.getAttribute("aria-label"), inputs, buttons: btns };
})()
