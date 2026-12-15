(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const input = dlg && dlg.querySelector('input[aria-label="Question"]');
  if (!input) return "NO QUESTION INPUT";
  input.focus();
  return { focused: document.activeElement === input, value: input.value };
})()
