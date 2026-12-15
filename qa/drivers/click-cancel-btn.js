(() => {
  const dlg = document.querySelector('[role="alertdialog"]');
  if (!dlg) return "NO DIALOG";
  const btns = [...dlg.querySelectorAll("button")];
  const cancel = btns.find((b) => b.innerText.trim() === "Cancel");
  if (!cancel) return "NO CANCEL BTN";
  cancel.click();
  return "clicked Cancel";
})()
