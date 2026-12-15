(() => {
  const before = localStorage.getItem("wb_onboarded");
  localStorage.removeItem("wb_onboarded");
  return { before, after: localStorage.getItem("wb_onboarded") };
})()
