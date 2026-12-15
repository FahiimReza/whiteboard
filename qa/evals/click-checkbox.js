(() => {
  const boxes = [...document.querySelectorAll('input[type="checkbox"]')];
  if (!boxes.length) return "NO CHECKBOXES (is Preview mode on?)";
  boxes[0].click();
  return "clicked checkbox 0 of " + boxes.length;
})()
