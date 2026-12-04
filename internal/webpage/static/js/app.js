// Progressive enhancement for the Minos operator web page.
// Every screen remains functional without script; this module adds smooth
// background live updates, instant client-side filtering, mobile drawer
// control, theme switching, password reveal, copy chips and live timestamps.
(function () {
  "use strict";

  // ---- Theme switcher (system -> light -> dark) ----------------------------
  var THEME_KEY = "minos-theme";
  var themeOrder = ["system", "light", "dark"];

  function readTheme() {
    try {
      var saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch (_) {}
    return "system";
  }

  function applyTheme(mode) {
    if (mode === "light" || mode === "dark") {
      document.documentElement.setAttribute("data-theme", mode);
      try { localStorage.setItem(THEME_KEY, mode); } catch (_) {}
    } else {
      document.documentElement.removeAttribute("data-theme");
      try { localStorage.removeItem(THEME_KEY); } catch (_) {}
    }
    document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
      btn.setAttribute("data-mode", mode);
      var labels = {
        system: "Theme: System (click to switch to Light)",
        light: "Theme: Light (click to switch to Dark)",
        dark: "Theme: Dark (click to switch to System)"
      };
      btn.setAttribute("aria-label", labels[mode] || labels.system);
      btn.setAttribute("title", labels[mode] || labels.system);
      btn.querySelectorAll("[data-theme-icon]").forEach(function (icon) {
        icon.hidden = icon.getAttribute("data-theme-icon") !== mode;
      });
    });
  }

  applyTheme(readTheme());
  document.addEventListener("click", function (event) {
    var btn = event.target.closest("[data-theme-toggle]");
    if (!btn) return;
    var current = readTheme();
    var next = themeOrder[(themeOrder.indexOf(current) + 1) % themeOrder.length];
    applyTheme(next);
  });

  // ---- Mobile navigation drawer --------------------------------------------
  function setDrawer(open) {
    document.body.classList.toggle("drawer-open", open);
    document.querySelectorAll("[data-drawer-open]").forEach(function (btn) {
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  document.addEventListener("click", function (event) {
    if (event.target.closest("[data-drawer-open]")) {
      setDrawer(true);
    } else if (event.target.closest("[data-drawer-close]") || event.target.classList.contains("drawer-scrim")) {
      setDrawer(false);
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && document.body.classList.contains("drawer-open")) {
      setDrawer(false);
    }
  });

  // ---- Password visibility toggle (Sign in) --------------------------------
  document.addEventListener("click", function (event) {
    var toggle = event.target.closest("[data-password-toggle]");
    if (!toggle) return;
    var targetId = toggle.getAttribute("data-password-toggle");
    var input = document.getElementById(targetId);
    if (!input) return;
    var reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    toggle.setAttribute("aria-pressed", reveal ? "true" : "false");
    toggle.setAttribute("aria-label", reveal ? "Hide credential" : "Show credential");
  });

  // ---- Copy to clipboard chips ---------------------------------------------
  document.addEventListener("click", function (event) {
    var chip = event.target.closest("[data-copy]");
    if (!chip || !navigator.clipboard) return;
    var value = chip.getAttribute("data-copy");
    if (!value) return;
    navigator.clipboard.writeText(value).then(function () {
      var label = chip.querySelector("[data-copy-label]");
      if (!label) return;
      var original = label.textContent;
      label.textContent = "Copied";
      setTimeout(function () { label.textContent = original; }, 1400);
    }).catch(function () {});
  });

  // ---- Declarative search & filter pills -----------------------------------
  function applyFilters(root) {
    var input = root.querySelector("[data-filter-input]");
    var query = input ? input.value.trim().toLowerCase() : "";
    var activePill = root.querySelector('[data-filter-pill][aria-pressed="true"]');
    var category = activePill ? activePill.getAttribute("data-filter-pill") : "all";

    var items = root.querySelectorAll("[data-filter-item]");
    var visible = 0;
    items.forEach(function (item) {
      var text = (item.getAttribute("data-filter-text") || item.textContent || "").toLowerCase();
      var tags = (item.getAttribute("data-filter-tags") || "").toLowerCase().split(/\s+/).filter(Boolean);
      var matchesQuery = !query || text.indexOf(query) !== -1;
      var matchesCategory = !category || category === "all" || tags.indexOf(category) !== -1;
      var show = matchesQuery && matchesCategory;
      item.hidden = !show;
      if (show) visible++;
    });

    root.querySelectorAll("[data-filter-group]").forEach(function (group) {
      var hasVisible = !!group.querySelector("[data-filter-item]:not([hidden])");
      group.hidden = !hasVisible;
    });

    var empty = root.querySelector("[data-filter-empty]");
    if (empty) {
      empty.hidden = visible > 0 || items.length === 0;
    }

    var status = root.querySelector("[data-filter-status]");
    if (status) {
      status.textContent = query || (category && category !== "all")
        ? "Showing " + visible + " of " + items.length
        : "";
    }
  }

  function initFilters(scope) {
    (scope || document).querySelectorAll("[data-filter-root]").forEach(function (root) {
      applyFilters(root);
    });
  }

  document.addEventListener("input", function (event) {
    if (!event.target.matches("[data-filter-input]")) return;
    var root = event.target.closest("[data-filter-root]");
    if (root) applyFilters(root);
  });

  document.addEventListener("click", function (event) {
    var pill = event.target.closest("[data-filter-pill]");
    if (!pill) return;
    var root = pill.closest("[data-filter-root]");
    if (!root) return;
    root.querySelectorAll("[data-filter-pill]").forEach(function (other) {
      other.setAttribute("aria-pressed", other === pill ? "true" : "false");
    });
    applyFilters(root);
  });

  initFilters(document);

  // ---- Relative <time datetime="..."> ticker -------------------------------
  function formatRelative(date) {
    var diffSec = Math.round((Date.now() - date.getTime()) / 1000);
    if (Math.abs(diffSec) < 60) return "just now";
    var future = diffSec < 0;
    var abs = Math.abs(diffSec);
    var units = [
      { span: 86400, name: "day" },
      { span: 3600, name: "hour" },
      { span: 60, name: "minute" }
    ];
    for (var i = 0; i < units.length; i++) {
      var count = Math.floor(abs / units[i].span);
      if (count >= 1) {
        var phrase = count === 1 ? "1 " + units[i].name : count + " " + units[i].name + "s";
        return future ? "in " + phrase : phrase + " ago";
      }
    }
    return "just now";
  }

  function tickTimes(scope) {
    (scope || document).querySelectorAll("time[datetime]").forEach(function (el) {
      var parsed = new Date(el.getAttribute("datetime"));
      if (!isNaN(parsed.getTime())) {
        el.textContent = formatRelative(parsed);
      }
    });
  }

  setInterval(function () { tickTimes(document); }, 30000);

  // ---- Live background refresh without full-page flash ---------------------
  var liveRoot = document.querySelector("[data-live-root]");
  var liveIntervalSec = liveRoot ? parseInt(liveRoot.getAttribute("data-refresh"), 10) : 0;

  if (liveRoot && liveIntervalSec > 0) {
    var paused = false;
    var inFlight = false;
    var remaining = liveIntervalSec;
    var control = document.querySelector("[data-live-control]");
    var labelEl = control ? control.querySelector("[data-live-label]") : null;
    var pauseBtn = control ? control.querySelector("[data-live-pause]") : null;
    var refreshBtn = control ? control.querySelector("[data-live-refresh]") : null;

    function updateControlLabel(text, state) {
      if (control && state) control.setAttribute("data-state", state);
      if (labelEl) labelEl.textContent = text;
    }

    function snapshotOpenDetails(container) {
      var open = {};
      container.querySelectorAll("details[open]").forEach(function (el, idx) {
        var key = el.id || ("idx-" + idx);
        open[key] = true;
      });
      return open;
    }

    function restoreOpenDetails(container, open) {
      container.querySelectorAll("details").forEach(function (el, idx) {
        var key = el.id || ("idx-" + idx);
        if (open[key]) el.open = true;
      });
    }

    function snapshotFilters(container) {
      var state = [];
      container.querySelectorAll("[data-filter-root]").forEach(function (root) {
        var input = root.querySelector("[data-filter-input]");
        var pill = root.querySelector('[data-filter-pill][aria-pressed="true"]');
        state.push({
          query: input ? input.value : "",
          pill: pill ? pill.getAttribute("data-filter-pill") : ""
        });
      });
      return state;
    }

    function restoreFilters(container, saved) {
      container.querySelectorAll("[data-filter-root]").forEach(function (root, idx) {
        var entry = saved[idx];
        if (!entry) return;
        var input = root.querySelector("[data-filter-input]");
        if (input && entry.query) input.value = entry.query;
        if (entry.pill) {
          root.querySelectorAll("[data-filter-pill]").forEach(function (btn) {
            btn.setAttribute("aria-pressed", btn.getAttribute("data-filter-pill") === entry.pill ? "true" : "false");
          });
        }
        applyFilters(root);
      });
    }

    function refreshLive(manual) {
      if (inFlight) return;
      if (!manual && (paused || document.hidden)) return;
      if (!manual && liveRoot.contains(document.activeElement) &&
          /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
        return;
      }
      inFlight = true;
      if (refreshBtn) refreshBtn.classList.add("is-spinning");
      updateControlLabel("Updating…", "active");

      fetch(window.location.href, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { "X-Requested-With": "minos-live-refresh" }
      }).then(function (resp) {
        if (resp.redirected && resp.url && resp.url.indexOf("/sign-in") !== -1) {
          window.location.assign(resp.url);
          return null;
        }
        if (!resp.ok) throw new Error("HTTP " + resp.status);
        return resp.text();
      }).then(function (html) {
        if (!html) return;
        var doc = new DOMParser().parseFromString(html, "text/html");
        var incoming = doc.querySelector("[data-live-root]");
        if (!incoming) return;
        var openDetails = snapshotOpenDetails(liveRoot);
        var filterState = snapshotFilters(liveRoot);
        liveRoot.innerHTML = incoming.innerHTML;
        restoreOpenDetails(liveRoot, openDetails);
        restoreFilters(liveRoot, filterState);
        tickTimes(liveRoot);
        liveRoot.classList.remove("live-updated");
        void liveRoot.offsetWidth;
        liveRoot.classList.add("live-updated");
        remaining = liveIntervalSec;
        updateControlLabel(paused ? "Paused" : "Live · " + remaining + "s", paused ? "paused" : "active");
      }).catch(function () {
        updateControlLabel("Reconnecting…", "error");
        remaining = liveIntervalSec;
      }).finally(function () {
        inFlight = false;
        if (refreshBtn) refreshBtn.classList.remove("is-spinning");
      });
    }

    if (pauseBtn) {
      pauseBtn.addEventListener("click", function () {
        paused = !paused;
        pauseBtn.setAttribute("aria-pressed", paused ? "true" : "false");
        pauseBtn.setAttribute("title", paused ? "Resume live updates" : "Pause live updates");
        pauseBtn.setAttribute("aria-label", paused ? "Resume live updates" : "Pause live updates");
        pauseBtn.querySelectorAll("[data-pause-icon]").forEach(function (el) {
          el.hidden = (el.getAttribute("data-pause-icon") === "play") !== paused;
        });
        updateControlLabel(paused ? "Paused" : "Live · " + remaining + "s", paused ? "paused" : "active");
      });
    }

    if (refreshBtn) {
      refreshBtn.addEventListener("click", function () {
        refreshLive(true);
      });
    }

    setInterval(function () {
      if (paused || document.hidden || inFlight) return;
      remaining--;
      if (remaining <= 0) {
        refreshLive(false);
      } else {
        updateControlLabel("Live · " + remaining + "s", "active");
      }
    }, 1000);
  }
})();
