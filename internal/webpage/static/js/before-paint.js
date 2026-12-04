// Runs before first paint. Marks the document as scripted, so the narrow
// layout folds the navigation into a drawer only where a script can open
// it, and applies the saved theme so the page does not flash the other one.
(function () {
  document.documentElement.classList.add("scripted");
  try {
    var saved = localStorage.getItem("minos-theme");
    if (saved === "light" || saved === "dark") {
      document.documentElement.setAttribute("data-theme", saved);
    }
  } catch (_) {}
})();
