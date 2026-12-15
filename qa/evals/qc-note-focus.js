(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const ta = dlg && dlg.querySelector('textarea[placeholder^="Capture the thought"]');
  if (!ta) return "NO TEXTAREA";
  ta.focus();
  return { focused: document.activeElement === ta };
})()
