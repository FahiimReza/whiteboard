(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const title = dlg && dlg.querySelector('input[placeholder="Quick note"]');
  if (!title) return "NO TITLE INPUT";
  title.focus();
  return { focused: document.activeElement === title };
})()
