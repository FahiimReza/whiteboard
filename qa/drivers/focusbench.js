(() => {
  const dlg = document.querySelector('[role="dialog"]');
  const b = [...dlg.querySelectorAll("button")].find((x) => x.innerText.includes("Benchmark"));
  b?.focus();
  return b ? "focused Benchmark" : "not found";
})()
