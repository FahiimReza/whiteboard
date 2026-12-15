(() => {
  const b = [...document.querySelectorAll("button")].find((x) => x.innerText.includes("Trash (") || x.innerText.trim() === "🗑 Trash");
  if (b) { b.click(); return "opened trash via: " + b.innerText.trim(); }
  return "trash button not found: " + [...document.querySelectorAll("button")].map((x) => x.innerText.trim()).join(" | ").slice(0, 300);
})()
