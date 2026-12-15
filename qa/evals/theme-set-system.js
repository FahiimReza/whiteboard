(() => {
  const target = document.querySelector('[role="dialog"]') || document;
  const sel = [...target.querySelectorAll("select")].find((s) =>
    [...s.options].map((o) => o.innerText.trim()).includes("Dark")
  );
  if (!sel) return "NO THEME SELECT";
  const want = window.__qaTheme || "system";
  const opt = [...sel.options].find((o) => o.innerText.trim().toLowerCase() === want);
  if (!opt) return "NO OPTION " + want;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set;
  setter.call(sel, opt.value);
  sel.dispatchEvent(new Event("input", { bubbles: true }));
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  return { setTo: opt.value, label: opt.innerText.trim(), now: sel.value };
})()

