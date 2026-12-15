(() => {
  const ta = document.querySelector('textarea[aria-label="Board note (markdown)"]');
  if (!ta) return "TEXTAREA NOT FOUND";
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
  setter.call(ta, ta.value + "\nQA appended line zebra2\n");
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  return "appended, len=" + ta.value.length;
})()
