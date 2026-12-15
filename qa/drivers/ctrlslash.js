(() => {
  const b = [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === "+ New");
  b?.focus();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", ctrlKey: true, bubbles: true, cancelable: true }));
  return b ? "focused +New, ctrl+/ dispatched" : "button not found";
})()
