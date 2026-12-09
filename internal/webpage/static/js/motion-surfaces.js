// Physics-driven localised surface responses for the Minos operator interface.
//
// Gives cards, rows, navigation links and controls tactile weight in place
// with zero layout shift:
// - On fine-pointer devices, tracks a spring-damped surface catchlight
//   (--mx, --my, --mi) along the cursor so borders and surfaces answer with
//   inertia rather than snapping.
// - On buttons and interactive pills (desktop and phone alike), drives a
//   critically damped spring compression (--press-scale) on pointerdown and
//   release. Disabled controls remain completely inert.
// - Runs a requestAnimationFrame loop only while a spring is actively moving
//   or settling; 0% CPU when idle or when the tab is hidden.
(function () {
  "use strict";

  var reducedMQ = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var coarseMQ = window.matchMedia ? window.matchMedia("(hover: none) and (pointer: coarse)") : null;

  function isReduced() { return !!(reducedMQ && reducedMQ.matches); }
  function isCoarse() { return !!(coarseMQ && coarseMQ.matches); }

  var SURFACE_SELECTOR = [
    ".repo-card",
    ".summary-item",
    ".run-row",
    ".wt-switch-item",
    ".setting-summary",
    ".nav-link",
    ".btn:not([disabled]):not([aria-disabled='true'])",
    ".filter-pill:not([disabled])",
    ".repo-chip",
    ".group-jump-link"
  ].join(",");

  var PRESSABLE_SELECTOR = [
    ".btn:not([disabled]):not([aria-disabled='true'])",
    ".filter-pill:not([disabled])",
    ".repo-chip",
    ".group-jump-link",
    ".live-control-btn:not([disabled])",
    ".copy-btn:not([disabled])",
    ".password-toggle:not([disabled])"
  ].join(",");

  var states = new WeakMap();
  var activeSet = new Set();
  var pressed = new Map();
  var hoveredElements = [];
  var rafId = 0;
  var lastTs = 0;

  function getState(el) {
    var st = states.get(el);
    if (!st) {
      st = {
        x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0,
        i: 0, vi: 0, ti: 0,
        scale: 1, vs: 0, ts: 1,
        initialized: false
      };
      states.set(el, st);
    }
    return st;
  }

  function ensureRunning() {
    if (rafId || document.hidden || isReduced()) return;
    lastTs = 0;
    rafId = requestAnimationFrame(tick);
  }

  function tick(ts) {
    rafId = 0;
    if (document.hidden || isReduced()) {
      resetMotion();
      return;
    }

    var dt = lastTs ? Math.min(0.04, Math.max(0.004, (ts - lastTs) / 1000)) : 0.016;
    lastTs = ts;

    var posK = 190, posD = 24;
    var intK = 120, intD = 20;
    var sclK = 420, sclD = 30;

    var remaining = 0;
    activeSet.forEach(function (el) {
      if (!el.isConnected) {
        activeSet.delete(el);
        return;
      }
      var st = states.get(el);
      if (!st) {
        activeSet.delete(el);
        return;
      }

      // Position spring
      var ax = (st.tx - st.x) * posK - st.vx * posD;
      var ay = (st.ty - st.y) * posK - st.vy * posD;
      st.vx += ax * dt;
      st.vy += ay * dt;
      st.x += st.vx * dt;
      st.y += st.vy * dt;

      // Intensity spring
      var ai = (st.ti - st.i) * intK - st.vi * intD;
      st.vi += ai * dt;
      st.i += st.vi * dt;
      if (st.i < 0) { st.i = 0; st.vi = 0; }
      if (st.i > 1) { st.i = 1; }

      // Tactile press compression spring
      var as = (st.ts - st.scale) * sclK - st.vs * sclD;
      st.vs += as * dt;
      st.scale += st.vs * dt;

      var posSettled = Math.abs(st.tx - st.x) < 0.35 && Math.abs(st.ty - st.y) < 0.35 &&
                       Math.abs(st.vx) < 1.5 && Math.abs(st.vy) < 1.5;
      var intSettled = Math.abs(st.ti - st.i) < 0.004 && Math.abs(st.vi) < 0.02;
      var sclSettled = Math.abs(st.ts - st.scale) < 0.0006 && Math.abs(st.vs) < 0.005;

      if (posSettled) { st.x = st.tx; st.y = st.ty; st.vx = 0; st.vy = 0; }
      if (intSettled) { st.i = st.ti; st.vi = 0; }
      if (sclSettled) { st.scale = st.ts; st.vs = 0; }

      if (st.i > 0.002 || !intSettled) {
        el.style.setProperty("--mx", st.x.toFixed(1) + "px");
        el.style.setProperty("--my", st.y.toFixed(1) + "px");
        el.style.setProperty("--mi", st.i.toFixed(3));
      } else {
        el.style.removeProperty("--mi");
      }

      if (Math.abs(st.scale - 1) > 0.0005 || !sclSettled) {
        el.style.setProperty("--press-scale", st.scale.toFixed(4));
      } else {
        el.style.removeProperty("--press-scale");
      }

      if (posSettled && intSettled && sclSettled) {
        activeSet.delete(el);
      } else {
        remaining++;
      }
    });

    if (remaining > 0) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function collectAncestors(target) {
    var list = [];
    var node = target && target.nodeType === 1 ? target : null;
    while (node && node !== document.body && list.length < 3) {
      if (node.matches && node.matches(SURFACE_SELECTOR) && !node.closest("[data-preview-inert]")) {
        list.push(node);
      }
      node = node.parentElement;
    }
    return list;
  }

  // Track pointer over surfaces (fine pointer only)
  document.addEventListener("pointermove", function (e) {
    if (isReduced() || isCoarse() || e.pointerType === "touch") return;
    var next = collectAncestors(e.target);

    // Release surfaces we just left
    for (var i = 0; i < hoveredElements.length; i++) {
      var prev = hoveredElements[i];
      if (next.indexOf(prev) === -1) {
        var pst = getState(prev);
        pst.ti = 0;
        activeSet.add(prev);
      }
    }

    // Update target coordinates for active surfaces
    for (var j = 0; j < next.length; j++) {
      var el = next[j];
      var rect = el.getBoundingClientRect();
      var lx = e.clientX - rect.left;
      var ly = e.clientY - rect.top;
      var st = getState(el);
      if (!st.initialized || st.i < 0.01) {
        st.x = lx;
        st.y = ly;
        st.vx = 0;
        st.vy = 0;
        st.initialized = true;
      }
      st.tx = lx;
      st.ty = ly;
      st.ti = 1;
      activeSet.add(el);
    }

    hoveredElements = next;
    if (activeSet.size > 0) ensureRunning();
  }, { passive: true });

  document.addEventListener("pointerleave", function () {
    for (var i = 0; i < hoveredElements.length; i++) {
      var el = hoveredElements[i];
      var st = getState(el);
      st.ti = 0;
      activeSet.add(el);
    }
    hoveredElements = [];
    if (activeSet.size > 0) ensureRunning();
  }, { passive: true });

  // A touch can end while another contact is still holding the same control.
  function releasePointer(e) {
    var el = pressed.get(e.pointerId);
    if (!el) return;
    pressed.delete(e.pointerId);
    if (Array.from(pressed.values()).includes(el)) return;
    getState(el).ts = 1;
    activeSet.add(el);
    ensureRunning();
  }

  function resetMotion() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    var elements = new Set([...activeSet, ...hoveredElements, ...pressed.values()]);
    elements.forEach(function (el) {
      el.style.removeProperty("--press-scale");
      el.style.removeProperty("--mx");
      el.style.removeProperty("--my");
      el.style.removeProperty("--mi");
      states.delete(el);
    });
    activeSet.clear();
    hoveredElements = [];
    pressed.clear();
  }

  document.addEventListener("pointerdown", function (e) {
    if (isReduced() || document.hidden || e.button !== 0) return;
    var target = e.target && e.target.closest ? e.target.closest(PRESSABLE_SELECTOR) : null;
    if (!target || target.closest("[data-preview-inert]")) return;
    pressed.set(e.pointerId, target);
    getState(target).ts = 0.984;
    activeSet.add(target);
    ensureRunning();
  }, { passive: true });

  document.addEventListener("pointerout", function (e) {
    var el = pressed.get(e.pointerId);
    if (el && !el.contains(e.relatedTarget)) releasePointer(e);
  }, { passive: true });
  document.addEventListener("pointermove", function (e) {
    var el = pressed.get(e.pointerId);
    // Touch pointers can move outside the control while implicitly captured.
    if (el && !el.contains(document.elementFromPoint(e.clientX, e.clientY))) releasePointer(e);
  }, { passive: true });
  document.addEventListener("pointerup", releasePointer, { passive: true });
  document.addEventListener("pointercancel", releasePointer, { passive: true });
  document.addEventListener("lostpointercapture", releasePointer, { passive: true });
  window.addEventListener("blur", resetMotion);
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) resetMotion();
  });
  if (reducedMQ && reducedMQ.addEventListener) {
    reducedMQ.addEventListener("change", function () {
      if (isReduced()) resetMotion();
    });
  }
})();
