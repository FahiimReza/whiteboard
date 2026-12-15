(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const input = dlg && dlg.querySelector('input[aria-label="New encryption passphrase"]');
  if (!input) return "NO PASSPHRASE INPUT";
  input.focus();
  return { focused: document.activeElement === input };
})()
