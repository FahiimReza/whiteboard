(() => {
  const inp = document.querySelector('input[placeholder*="earch" i], input[aria-label*="earch" i]');
  if (!inp) return "SEARCH INPUT NOT FOUND";
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(inp, "zebra");
  inp.dispatchEvent(new Event("input", { bubbles: true }));
  inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  return "search submitted: zebra";
})()
