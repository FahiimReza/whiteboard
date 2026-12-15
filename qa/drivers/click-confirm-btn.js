(() => {
  const dlg = document.querySelector('[role="alertdialog"]');
  if (!dlg) return "NO DIALOG";
  const btns = [...dlg.querySelectorAll("button")];
  const confirm = btns.find((b) => b.innerText.trim() === "Confirm");
  if (!confirm) return "NO CONFIRM BTN: " + btns.map((b) => b.innerText).join("|");
  confirm.click();
  return "clicked Confirm";
})()
