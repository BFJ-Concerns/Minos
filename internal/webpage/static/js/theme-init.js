// Apply saved theme preference before first paint to avoid theme flash.
(function () {
  try {
    var saved = localStorage.getItem("minos-theme");
    if (saved === "light" || saved === "dark") {
      document.documentElement.setAttribute("data-theme", saved);
    }
  } catch (_) {}
})();
