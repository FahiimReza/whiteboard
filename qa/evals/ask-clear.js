(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const input = dlg && dlg.querySelector('input[aria-label="Question"]');
  if (!input) return "NO INPUT";
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  return { cleared: input.value === "", focused: document.activeElement === input };
})()
