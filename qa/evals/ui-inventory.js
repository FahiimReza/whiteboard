(() => {
  const inputs = [...document.querySelectorAll("input")].map((i) => ({
    ph: i.getAttribute("placeholder"), aria: i.getAttribute("aria-label"), type: i.type,
    visible: !!(i.offsetWidth || i.offsetHeight),
  }));
  const btns = [...document.querySelectorAll("button")].map((b) => (b.innerText || "").trim()).filter(Boolean);
  return { inputs: inputs.filter((i) => i.visible), buttons: btns.slice(0, 60) };
})()
