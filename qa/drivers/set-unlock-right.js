(() => {
  const inp = document.querySelector('input[aria-label="Database passphrase"]');
  if (!inp) return "INPUT NOT FOUND";
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(inp, "test-pass-1234");
  inp.dispatchEvent(new Event("input", { bubbles: true }));
  return "set right, len=" + inp.value.length;
})()
