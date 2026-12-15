(() => {
  const scope = document.querySelector(".wb-md");
  const box = scope && scope.querySelector('input[type="checkbox"]');
  if (!box) return "NO BOX";
  return {
    checked: box.checked,
    disabled: box.disabled,
    readOnly: box.readOnly,
    outer: box.outerHTML.slice(0, 220),
    focusedAfterFocusCall: (() => { box.focus(); return document.activeElement === box; })(),
  };
})()
