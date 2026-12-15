(() => {
  window.confirm = () => true;
  const dlg = document.querySelector('[role="dialog"]');
  const btns = [...dlg.querySelectorAll("button")].map((b) => b.innerText.trim());
  const restore = [...dlg.querySelectorAll("button")].find((b) => b.innerText.trim() === "Restore");
  if (restore) restore.click();
  return { buttons: btns, clickedRestore: !!restore, dialogText: dlg.innerText.slice(0, 500) };
})()
