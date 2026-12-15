(() => {
  const scope = document.querySelector(".wb-md");
  const box = scope && scope.querySelector('input[type="checkbox"]');
  if (!box) return "NO BOX";
  box.focus();
  return { focused: document.activeElement === box, checkedBefore: box.checked };
})()
