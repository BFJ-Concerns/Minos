// Progressive enhancement for the Minos operator web page.
// Every screen remains functional without script; this module adds accessible
// mobile drawer management, calm live updates with DOM reconciliation and
// persistent failure reporting, instant client-side filtering, theme
// switching, password reveal, HTTP-safe commit-id copy and live durations.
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

  // ---- Accessible mobile navigation drawer ---------------------------------
  var sidebar = document.querySelector(".sidebar");
  var appMain = document.querySelector(".app-main");
  var skipLink = document.querySelector(".skip-link");
  var openTrigger = document.querySelector("[data-drawer-open]");
  var closeTrigger = document.querySelector("[data-drawer-close]");
  var narrowMQ = window.matchMedia ? window.matchMedia("(max-width: 60rem)") : null;
  var FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function drawerFocusables() {
    if (!sidebar) return [];
    return Array.prototype.filter.call(sidebar.querySelectorAll(FOCUSABLE), function (el) {
      return !el.hidden && el.offsetParent !== null;
    });
  }

  function syncDrawer(open, moveFocus) {
    if (!sidebar) return;
    var narrow = narrowMQ ? narrowMQ.matches : false;
    var isOpen = narrow && open;

    document.body.classList.toggle("drawer-open", isOpen);
    document.querySelectorAll("[data-drawer-open]").forEach(function (btn) {
      btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    });

    if (!narrow) {
      sidebar.inert = false;
      sidebar.removeAttribute("aria-hidden");
      sidebar.removeAttribute("role");
      sidebar.removeAttribute("aria-modal");
      if (appMain) {
        appMain.inert = false;
        appMain.removeAttribute("aria-hidden");
      }
      if (skipLink) skipLink.inert = false;
      return;
    }

    if (isOpen) {
      sidebar.inert = false;
      sidebar.removeAttribute("aria-hidden");
      sidebar.setAttribute("role", "dialog");
      sidebar.setAttribute("aria-modal", "true");
      if (appMain) {
        appMain.inert = true;
        appMain.setAttribute("aria-hidden", "true");
      }
      if (skipLink) skipLink.inert = true;
      if (moveFocus) {
        var target = closeTrigger || drawerFocusables()[0];
        if (target) target.focus();
      }
    } else {
      sidebar.inert = true;
      sidebar.setAttribute("aria-hidden", "true");
      sidebar.removeAttribute("role");
      sidebar.removeAttribute("aria-modal");
      if (appMain) {
        appMain.inert = false;
        appMain.removeAttribute("aria-hidden");
      }
      if (skipLink) skipLink.inert = false;
      if (moveFocus && openTrigger) {
        openTrigger.focus();
      }
    }
  }

  syncDrawer(false, false);
  if (narrowMQ) {
    var onBreakpointChange = function () { syncDrawer(false, false); };
    if (narrowMQ.addEventListener) {
      narrowMQ.addEventListener("change", onBreakpointChange);
    } else if (narrowMQ.addListener) {
      narrowMQ.addListener(onBreakpointChange);
    }
  }

  document.addEventListener("click", function (event) {
    if (event.target.closest("[data-drawer-open]")) {
      syncDrawer(true, true);
    } else if (event.target.closest("[data-drawer-close]") || event.target.classList.contains("drawer-scrim")) {
      syncDrawer(false, true);
    }
  });

  document.addEventListener("keydown", function (event) {
    if (!document.body.classList.contains("drawer-open")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      syncDrawer(false, true);
      return;
    }
    if (event.key === "Tab") {
      var list = drawerFocusables();
      if (!list.length) return;
      var first = list[0];
      var last = list[list.length - 1];
      if (event.shiftKey && (document.activeElement === first || !sidebar.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !sidebar.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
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
    var label = reveal ? "Hide credential" : "Show credential";
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("title", label);
    toggle.querySelectorAll("[data-password-icon]").forEach(function (icon) {
      icon.hidden = (icon.getAttribute("data-password-icon") === "hide") !== reveal;
    });
  });

  // ---- Copy commit IDs (HTTPS Clipboard API + plain-HTTP fallback) ---------
  var copyDisabled = false;

  function canAttemptCopy() {
    if (copyDisabled) return false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function" && window.isSecureContext) {
      return true;
    }
    try {
      return typeof document.queryCommandSupported === "function" && document.queryCommandSupported("copy");
    } catch (_) {
      return false;
    }
  }

  function revealFullShas(scope) {
    (scope || document).querySelectorAll("[data-full-sha]").forEach(function (el) {
      var full = el.getAttribute("data-full-sha");
      if (full) el.textContent = full;
    });
  }

  function initCopyButtons(scope) {
    var root = scope || document;
    var allowed = canAttemptCopy();
    root.querySelectorAll("[data-copy]").forEach(function (btn) {
      btn.hidden = !allowed;
    });
    if (!allowed) {
      revealFullShas(root);
    }
  }

  function execCommandCopy(value) {
    var prev = document.activeElement;
    var area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-9999px";
    area.style.left = "-9999px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    var ok = false;
    try {
      area.focus();
      area.select();
      area.setSelectionRange(0, value.length);
      ok = document.execCommand("copy");
    } catch (_) {
      ok = false;
    }
    document.body.removeChild(area);
    if (prev && typeof prev.focus === "function") {
      try { prev.focus({ preventScroll: true }); } catch (_) {}
    }
    return ok;
  }

  function showCopiedFeedback(btn) {
    btn.setAttribute("data-copied", "true");
    btn.setAttribute("aria-label", "Copied commit ID");
    var idle = btn.querySelector('[data-copy-icon="idle"]');
    var done = btn.querySelector('[data-copy-icon="done"]');
    if (idle) idle.hidden = true;
    if (done) done.hidden = false;
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(function () {
      btn.removeAttribute("data-copied");
      btn.setAttribute("aria-label", "Copy full commit ID");
      if (idle) idle.hidden = false;
      if (done) done.hidden = true;
    }, 1500);
  }

  function degradeCopyButtons(btn) {
    copyDisabled = true;
    initCopyButtons(document);
    var wrap = btn.closest(".commit-id");
    var code = wrap ? wrap.querySelector(".commit-sha") : null;
    if (code && window.getSelection && document.createRange) {
      var range = document.createRange();
      range.selectNodeContents(code);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  initCopyButtons(document);

  document.addEventListener("click", function (event) {
    var btn = event.target.closest("[data-copy]");
    if (!btn) return;
    var value = btn.getAttribute("data-copy");
    if (!value) return;

    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function" && window.isSecureContext) {
      navigator.clipboard.writeText(value).then(function () {
        showCopiedFeedback(btn);
      }).catch(function () {
        if (execCommandCopy(value)) {
          showCopiedFeedback(btn);
        } else {
          degradeCopyButtons(btn);
        }
      });
      return;
    }

    if (execCommandCopy(value)) {
      showCopiedFeedback(btn);
    } else {
      degradeCopyButtons(btn);
    }
  });

  // ---- Declarative search & filter pills -----------------------------------
  function applyFilters(root) {
    var input = root.querySelector("[data-filter-input]");
    var query = input ? input.value.trim().toLowerCase() : "";
    var activePill = root.querySelector('[data-filter-pill][aria-pressed="true"]');
    // Tags are compared in lower case on both sides, so a stage spelled
    // inspectPush matches its own pill.
    var category = activePill ? activePill.getAttribute("data-filter-pill").toLowerCase() : "all";
    var filtering = !!query || category !== "all";

    var items = root.querySelectorAll("[data-filter-item]");
    var visible = 0;
    items.forEach(function (item) {
      var text = (item.getAttribute("data-filter-text") || item.textContent || "").toLowerCase();
      var tags = (item.getAttribute("data-filter-tags") || "").toLowerCase().split(/\s+/).filter(Boolean);
      var matchesQuery = !query || text.indexOf(query) !== -1;
      var matchesCategory = category === "all" || tags.indexOf(category) !== -1;
      var show = matchesQuery && matchesCategory;
      item.hidden = !show;
      if (show) visible++;
    });

    // A group with nothing to show keeps its own explanation until a search
    // or filter is in use; then only groups holding a match stay.
    root.querySelectorAll("[data-filter-group]").forEach(function (group) {
      group.hidden = filtering && !group.querySelector("[data-filter-item]:not([hidden])");
    });

    // Hide empty scopes and section jump links whose targets are hidden.
    root.querySelectorAll("[data-filter-scope]").forEach(function (scope) {
      scope.hidden = filtering && !scope.querySelector("[data-filter-group]:not([hidden])");
    });

    root.querySelectorAll("[data-filter-jump]").forEach(function (link) {
      var targetId = link.getAttribute("data-filter-jump");
      var target = targetId ? document.getElementById(targetId) : null;
      link.hidden = !!(target && target.hidden);
    });

    root.querySelectorAll("[data-filter-jump-row]").forEach(function (row) {
      row.hidden = !row.querySelector("[data-filter-jump]:not([hidden])");
    });

    var empty = root.querySelector("[data-filter-empty]");
    if (empty) {
      empty.hidden = visible > 0 || items.length === 0;
    }

    var status = root.querySelector("[data-filter-status]");
    if (status) {
      status.textContent = filtering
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

  // ---- Settings progressive enhancements -----------------------------------
  function openTargetedSetting() {
    var hash = window.location && window.location.hash;
    if (!hash || hash.length < 2) return;
    var id;
    try {
      id = decodeURIComponent(hash.slice(1));
    } catch (_) {
      id = hash.slice(1);
    }
    var target = document.getElementById(id);
    if (target && target.tagName === "DETAILS" && target.classList.contains("setting-card")) {
      target.open = true;
      target.setAttribute("open", "");
    }
  }

  function syncFilingForm(form) {
    var kind = "pull-request-comment";
    form.querySelectorAll("[data-filing-kind]").forEach(function (radio) {
      if (radio.checked || (typeof radio.checked === "undefined" && radio.hasAttribute("checked"))) {
        kind = radio.value;
      }
    });
    var repoField = form.querySelector('[data-filing-field="repository"]');
    var pathField = form.querySelector('[data-filing-field="path"]');
    var repoNote = form.querySelector("[data-filing-repo-note]");
    if (repoField) repoField.hidden = kind !== "file" && kind !== "directory" && kind !== "issue";
    if (pathField) pathField.hidden = kind !== "file" && kind !== "directory";
    if (repoNote) {
      repoNote.textContent = kind === "issue" ? "(required)" : "(optional)";
    }
  }

  function syncMarkerRow(row) {
    var kindSelect = row.querySelector("[data-marker-kind]");
    var valInput = row.querySelector("[data-marker-value]");
    if (!kindSelect || !valInput) return;
    var kind = kindSelect.value;
    valInput.disabled = kind === "";
    if (kind === "reaction") {
      valInput.placeholder = "e.g. eyes or +1";
    } else if (kind === "label") {
      valInput.placeholder = "e.g. needs-review";
    } else {
      valInput.placeholder = "Default";
    }
  }

  function syncRoutingForm(form) {
    var engine = form.querySelector("[data-routing-engine]");
    var model = form.querySelector("[data-routing-model]");
    if (!engine || !model) return;
    var hasEngine = engine.value !== "";
    model.disabled = !hasEngine && model.value.trim() === "";
    model.placeholder = hasEngine ? "Default for chosen engine" : "Select an engine first";
  }

  function initSettingsForms(scope) {
    var root = scope || document;
    root.querySelectorAll("[data-filing-form]").forEach(syncFilingForm);
    root.querySelectorAll("[data-marker-row]").forEach(syncMarkerRow);
    root.querySelectorAll("[data-routing-form]").forEach(syncRoutingForm);
  }

  openTargetedSetting();
  initSettingsForms(document);
  if (typeof window.addEventListener === "function") {
    window.addEventListener("hashchange", openTargetedSetting);
  }

  document.addEventListener("change", function (event) {
    var filing = event.target.closest("[data-filing-form]");
    if (filing && event.target.matches("[data-filing-kind]")) {
      syncFilingForm(filing);
      return;
    }
    var markerRow = event.target.closest("[data-marker-row]");
    if (markerRow && event.target.matches("[data-marker-kind]")) {
      syncMarkerRow(markerRow);
      var valInput = markerRow.querySelector("[data-marker-value]");
      if (valInput && !valInput.disabled) valInput.focus();
      return;
    }
    var routing = event.target.closest("[data-routing-form]");
    if (routing && event.target.matches("[data-routing-engine]")) {
      syncRoutingForm(routing);
    }
  });

  // A row of a list editor (guidance documents, filing path rules) cleared
  // to its blank state: text emptied and each select on its first option.
  function clearListRow(row) {
    row.querySelectorAll("input, textarea").forEach(function (input) { input.value = ""; });
    row.querySelectorAll("select").forEach(function (select) { select.selectedIndex = 0; });
  }

  var addedListRows = 0;
  document.addEventListener("click", function (event) {
    var addBtn = event.target.closest("[data-list-add]");
    if (addBtn) {
      var form = addBtn.closest("[data-list-form]");
      var rowsHost = form ? form.querySelector("[data-list-rows]") : null;
      if (!rowsHost) return;
      var template = rowsHost.querySelector("[data-list-template]");
      var templateRow = template ? template.content.querySelector("[data-list-row]") : rowsHost.querySelector("[data-list-row]");
      if (!templateRow) return;
      event.preventDefault();
      var clone = templateRow.cloneNode(true);
      var suffix = String(++addedListRows);
      clearListRow(clone);
      clone.querySelectorAll("input, textarea, select").forEach(function (input, idx) {
        var nextId = "list-added-" + suffix + "-" + idx;
        var prevId = input.id;
        input.id = nextId;
        if (prevId) {
          var lbl = clone.querySelector('label[for="' + prevId + '"]');
          if (lbl) lbl.setAttribute("for", nextId);
        }
      });
      rowsHost.appendChild(clone);
      var firstInput = clone.querySelector("input, textarea");
      if (firstInput) firstInput.focus();
      return;
    }
    var removeBtn = event.target.closest("[data-list-remove]");
    if (removeBtn) {
      var row = removeBtn.closest("[data-list-row]");
      var host = removeBtn.closest("[data-list-rows]");
      if (!row || !host) return;
      event.preventDefault();
      if (!host.querySelector("[data-list-template]") && host.querySelectorAll("[data-list-row]").length <= 1) {
        clearListRow(row);
      } else {
        row.parentNode.removeChild(row);
      }
    }
  });

  // ---- Relative <time datetime="..."> and elapsed duration ticker ----------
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

  function formatDurationSec(totalSec) {
    if (totalSec < 0) totalSec = 0;
    var hours = Math.floor(totalSec / 3600);
    var mins = Math.floor((totalSec % 3600) / 60);
    var secs = totalSec % 60;
    if (hours > 0) return hours + "h " + (mins < 10 ? "0" : "") + mins + "m";
    if (mins > 0) return mins + "m " + (secs < 10 ? "0" : "") + secs + "s";
    return secs + "s";
  }

  function formatStaleAge(ts) {
    if (!ts) return "";
    var diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 60) return diffSec + "s old";
    if (diffSec < 3600) return Math.floor(diffSec / 60) + "m old";
    return Math.floor(diffSec / 3600) + "h old";
  }

  function tickTimes(scope) {
    var root = scope || document;
    root.querySelectorAll("time[datetime]").forEach(function (el) {
      var parsed = new Date(el.getAttribute("datetime"));
      if (!isNaN(parsed.getTime())) {
        el.textContent = formatRelative(parsed);
      }
    });
    root.querySelectorAll("[data-elapsed-since]").forEach(function (el) {
      var parsed = new Date(el.getAttribute("data-elapsed-since"));
      if (!isNaN(parsed.getTime())) {
        var secs = Math.max(0, Math.round((Date.now() - parsed.getTime()) / 1000));
        var suffix = el.textContent.indexOf("so far") !== -1 ? " so far" : "";
        el.textContent = formatDurationSec(secs) + suffix;
      }
    });
  }

  setInterval(function () { tickTimes(document); }, 15000);

  // ---- One-shot CSS animation trigger --------------------------------------
  function triggerAnim(el, cls) {
    if (!el || !el.classList) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    el.addEventListener("animationend", function cleanup() {
      el.classList.remove(cls);
      el.removeEventListener("animationend", cleanup);
    });
  }

  // ---- Live background refresh with DOM morphing & focus preservation ------
  var liveRoot = document.querySelector("[data-live-root]");
  var liveIntervalSec = liveRoot ? parseInt(liveRoot.getAttribute("data-refresh"), 10) : 0;

  // A pending reading is shown as slow at the screen's interval and
  // abandoned at the deadline. A reading that returns an error fails at once.
  var READING_DEADLINE_SEC = 120;

  if (liveRoot && liveIntervalSec > 0) {
    var paused = false;
    var inFlight = false;
    var slow = false;
    var failed = liveRoot.getAttribute("data-live-failed") === "true";
    var lastSuccessAt = failed ? 0 : Date.now();
    var remaining = liveIntervalSec;
    var control = document.querySelector("[data-live-control]");
    var labelEl = control ? control.querySelector("[data-live-label]") : null;
    var pauseBtn = control ? control.querySelector("[data-live-pause]") : null;
    var refreshBtn = control ? control.querySelector("[data-live-refresh]") : null;

    function editingLiveField() {
      return liveRoot.contains(document.activeElement) &&
        /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    }

    function renderControl() {
      if (!control || !labelEl) return;
      control.setAttribute("data-state", failed ? "error" : paused ? "paused" : "active");
      var status = paused ? "Auto-refresh paused." : "Refreshes every " + liveIntervalSec + "s.";
      var lastReading;
      var age = failed ? formatStaleAge(lastSuccessAt) : "";
      if (failed) {
        lastReading = age ? "Last update failed. Shown data is " + age + "." : "Last update failed.";
        if (!paused && !inFlight) {
          if (document.hidden) status = "Will retry when this tab is visible.";
          else if (editingLiveField()) status = "Will retry once you finish editing.";
          else status = "Will retry automatically.";
        }
      } else {
        lastReading = "Last updated " + formatRelative(new Date(lastSuccessAt));
      }

      if (inFlight) {
        var activity = failed ? "Retrying…" : "Updating…";
        if (slow) activity = failed ? "Still retrying…" : "Still updating…";
        labelEl.textContent = failed && age ? activity + " · " + age : activity;
        control.title = (slow ? "Taking longer than the " + liveIntervalSec + "s interval. " : "") +
          lastReading + " · " + status;
      } else if (failed) {
        var failure = paused ? "Paused · update failed" : "Update failed";
        labelEl.textContent = age ? failure + " · " + age : failure;
        control.title = lastReading + " " + status;
      } else {
        labelEl.textContent = paused ? "Paused" : "Auto-refresh";
        control.title = status + " · " + lastReading;
      }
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

    function captureFocus(container) {
      var el = document.activeElement;
      if (!el || el === document.body || !container.contains(el)) return null;
      var snap = {
        tag: el.tagName,
        id: el.id || "",
        liveKey: el.getAttribute("data-live-key") || "",
        copy: el.getAttribute("data-copy") || "",
        filterInput: el.hasAttribute("data-filter-input"),
        filterPill: el.getAttribute("data-filter-pill") || "",
        href: el.tagName === "A" ? el.getAttribute("href") || "" : "",
        text: (el.textContent || "").trim(),
        selStart: typeof el.selectionStart === "number" ? el.selectionStart : null,
        selEnd: typeof el.selectionEnd === "number" ? el.selectionEnd : null
      };
      if (snap.href) {
        var same = container.querySelectorAll('a[href="' + CSS.escape(snap.href) + '"]');
        snap.hrefIdx = Array.prototype.indexOf.call(same, el);
      }
      return snap;
    }

    function restoreFocus(container, snap) {
      if (!snap) return;
      if (document.activeElement && container.contains(document.activeElement)) return;
      var found = null;
      if (snap.id) found = container.querySelector("#" + CSS.escape(snap.id));
      if (!found && snap.liveKey) found = container.querySelector('[data-live-key="' + CSS.escape(snap.liveKey) + '"]');
      if (!found && snap.filterInput) found = container.querySelector("[data-filter-input]");
      if (!found && snap.filterPill) found = container.querySelector('[data-filter-pill="' + CSS.escape(snap.filterPill) + '"]');
      if (!found && snap.copy) found = container.querySelector('[data-copy="' + CSS.escape(snap.copy) + '"]');
      if (!found && snap.href) {
        var links = container.querySelectorAll('a[href="' + CSS.escape(snap.href) + '"]');
        found = links[snap.hrefIdx >= 0 ? snap.hrefIdx : 0] || links[0] || null;
      }
      if (found && typeof found.focus === "function") {
        try { found.focus({ preventScroll: true }); } catch (_) { found.focus(); }
        if (snap.selStart !== null && typeof found.setSelectionRange === "function") {
          try { found.setSelectionRange(snap.selStart, snap.selEnd); } catch (_) {}
        }
      }
    }

    function nodeKey(node) {
      if (!node || node.nodeType !== 1) return "";
      return node.getAttribute("data-live-key") || node.id || "";
    }

    function syncAttributes(target, source) {
      var prevState = target.getAttribute("data-live-state");
      var nextState = source.getAttribute("data-live-state");
      var stateChanged = nextState !== null && prevState !== null && prevState !== nextState;

      // Remove attributes absent from source (keep JS-managed state attributes).
      for (var i = target.attributes.length - 1; i >= 0; i--) {
        var name = target.attributes[i].name;
        if (name === "open" && target.tagName === "DETAILS") continue;
        if (name === "hidden" && (target.hasAttribute("data-filter-item") || target.hasAttribute("data-filter-group") || target.hasAttribute("data-filter-empty") || target.hasAttribute("data-copy"))) continue;
        if (name === "data-copied") continue;
        if (!source.hasAttribute(name)) {
          target.removeAttribute(name);
        }
      }

      // Copy attributes from source.
      for (var j = 0; j < source.attributes.length; j++) {
        var attr = source.attributes[j];
        if (attr.name === "open" && target.tagName === "DETAILS") continue;
        if (attr.name === "hidden" && (target.hasAttribute("data-filter-item") || target.hasAttribute("data-filter-group") || target.hasAttribute("data-filter-empty") || target.hasAttribute("data-copy"))) continue;
        if (target.getAttribute(attr.name) !== attr.value) {
          target.setAttribute(attr.name, attr.value);
        }
      }

      if (stateChanged) {
        triggerAnim(target, "is-changed");
      }
    }

    function morphChildren(target, source, animateNew) {
      var keyed = Object.create(null);
      for (var k = 0; k < target.childNodes.length; k++) {
        var key = nodeKey(target.childNodes[k]);
        if (key) keyed[key] = target.childNodes[k];
      }

      var srcNodes = Array.prototype.slice.call(source.childNodes);
      for (var i = 0; i < srcNodes.length; i++) {
        var src = srcNodes[i];
        var sKey = nodeKey(src);
        var cur = target.childNodes[i];

        if (sKey) {
          var existing = keyed[sKey];
          if (existing) {
            delete keyed[sKey];
            if (existing !== cur) {
              target.insertBefore(existing, cur || null);
            }
            syncAttributes(existing, src);
            morphChildren(existing, src, animateNew);
          } else {
            var imported = document.importNode(src, true);
            target.insertBefore(imported, cur || null);
            if (animateNew) triggerAnim(imported, "is-entered");
          }
          continue;
        }

        if (cur && !nodeKey(cur) && cur.nodeType === src.nodeType) {
          if (src.nodeType === 3 || src.nodeType === 8) {
            if (cur.nodeValue !== src.nodeValue) cur.nodeValue = src.nodeValue;
            continue;
          }
          if (src.nodeType === 1 && cur.tagName === src.tagName) {
            if (cur.tagName === "INPUT" || cur.tagName === "TEXTAREA" || cur.tagName === "SELECT") {
              if (cur !== document.activeElement && !cur.hasAttribute("data-filter-input")) {
                syncAttributes(cur, src);
              }
              continue;
            }
            syncAttributes(cur, src);
            morphChildren(cur, src, animateNew);
            continue;
          }
        }

        var fresh = document.importNode(src, true);
        if (cur && !nodeKey(cur)) {
          target.replaceChild(fresh, cur);
        } else {
          target.insertBefore(fresh, cur || null);
        }
      }

      while (target.childNodes.length > srcNodes.length) {
        target.removeChild(target.lastChild);
      }
    }

    function refreshLive(manual) {
      if (inFlight) return;
      if (!manual && (paused || document.hidden)) return;
      if (!manual && editingLiveField()) return;
      inFlight = true;
      if (refreshBtn) refreshBtn.classList.add("is-spinning");
      renderControl();

      // A hung reading never holds the screen: past the deadline it counts as
      // failed, and polling and "Refresh now" carry on.
      var slowNotice = setTimeout(function () {
        slow = true;
        renderControl();
      }, liveIntervalSec * 1000);
      var abort = typeof AbortController === "function" ? new AbortController() : null;
      var deadline = abort ? setTimeout(function () { abort.abort(); }, READING_DEADLINE_SEC * 1000) : null;
      fetch(window.location.href, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { "X-Requested-With": "minos-live-refresh" },
        signal: abort ? abort.signal : undefined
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
        if (!incoming) throw new Error("Missing live root");
        if (incoming.getAttribute("data-live-failed") === "true") {
          throw new Error("Server returned failure view");
        }

        var wasFailed = failed;
        var focusSnap = captureFocus(liveRoot);
        var filterState = snapshotFilters(liveRoot);

        if (wasFailed) {
          liveRoot.removeAttribute("data-live-failed");
          liveRoot.innerHTML = incoming.innerHTML;
          if (doc.title) document.title = doc.title;
        } else {
          morphChildren(liveRoot, incoming, true);
        }

        restoreFilters(liveRoot, filterState);
        initCopyButtons(liveRoot);
        tickTimes(liveRoot);
        restoreFocus(liveRoot, focusSnap);

        failed = false;
        lastSuccessAt = Date.now();
        remaining = liveIntervalSec;
        if (control) triggerAnim(control, "is-arrived");
      }).catch(function () {
        failed = true;
        remaining = liveIntervalSec;
      }).finally(function () {
        clearTimeout(slowNotice);
        clearTimeout(deadline);
        inFlight = false;
        slow = false;
        if (refreshBtn) refreshBtn.classList.remove("is-spinning");
        renderControl();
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
        renderControl();
      });
    }

    if (refreshBtn) {
      refreshBtn.addEventListener("click", function () {
        refreshLive(true);
      });
    }

    renderControl();

    setInterval(function () {
      if (paused || document.hidden || inFlight) {
        if (paused || failed) renderControl();
        return;
      }
      remaining--;
      if (remaining <= 0) {
        refreshLive(false);
      }
      // Keep stale-data age current even when editing holds a due retry.
      if (failed && !inFlight) renderControl();
    }, 1000);
  }
})();
