(() => ({
  dataTheme: document.documentElement.getAttribute("data-theme"),
  className: document.documentElement.className,
  bodyClass: document.body.className.slice(0, 80),
  bg: getComputedStyle(document.body).backgroundColor,
}))()
