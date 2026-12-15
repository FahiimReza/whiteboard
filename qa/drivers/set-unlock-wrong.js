(() => {
  const inp = document.querySelector('input[aria-label="Database passphrase"]');
  if (!inp) return "INPUT NOT FOUND";
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(inp, "wrong-pass-9999");
  inp.dispatchEvent(new Event("input", { bubbles: true }));
  return "set wrong, len=" + inp.value.length;
})()
