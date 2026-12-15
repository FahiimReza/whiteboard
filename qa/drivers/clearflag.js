(() => {
  const before = localStorage.getItem("wb_onboarded");
  localStorage.removeItem("wb_onboarded");
  location.reload();
  return "flag was: " + before;
})()
