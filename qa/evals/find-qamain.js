(() => {
  const dlgOpen = !!document.querySelector('[role="dialog"]');
  const hits = [...document.querySelectorAll("*")]
    .filter((e) => e.children.length === 0 && (e.innerText || "").includes("QA Main"))
    .map((e) => ({ tag: e.tagName, text: (e.innerText || "").trim().slice(0, 60) }));
  return { dlgOpen, hits: hits.slice(0, 6) };
})()
