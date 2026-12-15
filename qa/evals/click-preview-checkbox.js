(() => {
  const scope = document.querySelector(".wb-md") || document.body;
  const boxes = [...scope.querySelectorAll('input[type="checkbox"]')];
  if (!boxes.length) return "NO CHECKBOXES IN PREVIEW";
  boxes[0].click();
  return "clicked preview checkbox 0 of " + boxes.length;
})()
