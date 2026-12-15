(() => {
  const scope = document.querySelector(".wb-md");
  const box = scope && scope.querySelector('input[type="checkbox"]');
  if (!box) return "NO BOX";
  const before = box.checked;
  box.click();
  return { before, afterClick: box.checked };
})()
