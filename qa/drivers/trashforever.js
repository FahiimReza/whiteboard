(() => {
  window.confirm = () => true;
  const nameBtn = [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Trash Forever");
  if (!nameBtn) return "not found";
  const del = [...nameBtn.parentElement.querySelectorAll("button")].find((b) => b.innerText.trim() === "✕");
  if (!del) return "no delete btn";
  del.click();
  return "trashed Trash Forever";
})()
