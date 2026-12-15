(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const scope = dlg || document;
  const inputs = [...scope.querySelectorAll("input, textarea")].map((i) => ({
    tag: i.tagName, ph: i.getAttribute("placeholder"), aria: i.getAttribute("aria-label"),
    visible: !!(i.offsetWidth || i.offsetHeight),
  }));
  const btns = [...scope.querySelectorAll("button")].map((b) => (b.innerText || "").trim()).filter(Boolean);
  return { dialogLabel: dlg && dlg.getAttribute("aria-label"), inputs: inputs.filter((i) => i.visible), buttons: btns };
})()
