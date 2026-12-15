(() => {
  const input = document.querySelector('input[aria-label="Database passphrase"]');
  if (!input) return "NO PASSPHRASE INPUT";
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  return { focused: document.activeElement === input, cleared: input.value === "" };
})()
