(() => {
  const osDark = matchMedia("(prefers-color-scheme: dark)").matches;
  const dlg = document.querySelector('[role="dialog"]');
  const scope = dlg || document;
  const els = [...scope.querySelectorAll("*")].filter(
    (e) => e.children.length === 0 && ["Dark", "System", "Light"].includes((e.innerText || "").trim())
  );
  return {
    osDark,
    htmlClass: document.documentElement.className,
    candidates: els.map((e) => e.tagName + ":" + (e.innerText || "").trim()),
  };
})()
