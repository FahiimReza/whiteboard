(() => {
  window.confirm = () => true;
  const nameBtn = [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Trash Verify");
  if (!nameBtn) return "board button not found";
  const row = nameBtn.parentElement;
  const del = [...row.querySelectorAll("button")].find((b) => b.innerText.trim() === "✕");
  if (!del) return "delete button not found in row: " + row.innerText;
  del.click();
  return "clicked delete for Trash Verify";
})()
