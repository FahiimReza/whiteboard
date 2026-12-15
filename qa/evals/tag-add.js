(() => {
  return (async () => {
    const input = document.querySelector('input[aria-label="Add tags (comma separated)"]');
    if (!input) return "NO TAG INPUT";
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, "qatest, release");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    const panel = input.closest("div");
    const scope = panel ? panel.parentElement : document;
    const addBtn = [...scope.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === "Add");
    if (!addBtn) return "NO ADD BUTTON";
    addBtn.click();
    await new Promise((r) => setTimeout(r, 800));
    return "clicked Add, input now: " + JSON.stringify(input.value || "");
  })();
})()
