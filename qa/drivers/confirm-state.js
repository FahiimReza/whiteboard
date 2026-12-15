(() => {
  const dlg = document.querySelector('[role="alertdialog"]');
  const a = document.activeElement;
  return {
    dialogPresent: !!dlg,
    dialogText: dlg ? dlg.innerText.slice(0, 200) : null,
    focusText: a ? (a.innerText || a.getAttribute("aria-label") || a.tagName) : null,
    boardListed: document.body.innerText.includes("Confirm Test"),
  };
})()
