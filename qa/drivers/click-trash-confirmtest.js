(() => {
  const btn = document.querySelector('button[aria-label="Delete Confirm Test (moves to trash)"]');
  if (!btn) return "NOT FOUND";
  btn.click();
  return "clicked delete";
})()
