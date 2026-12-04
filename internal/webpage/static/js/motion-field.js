// Procedural reactive glyph field for the Minos working screens.
//
// Renders a calm, ultra-low-contrast drafting lattice in the open canvas
// backdrop behind the opaque cards and sidebar. A slow organic wave keeps
// idle screens gently alive without restlessness, and nearby glyphs respond
// to the cursor with damped spring displacement before settling back into
// alignment. Batches idle glyphs by alpha bucket for minimal laptop CPU,
// steps down to 12 fps when idle, stops completely when hidden, and draws
// a single static frame on touch-only phones or under reduced motion.
(function () {
  "use strict";

  var canvas = document.querySelector("[data-ambient-field]");
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext("2d");
  if (!ctx) return;

  var reducedMQ = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var coarseMQ = window.matchMedia ? window.matchMedia("(hover: none) and (pointer: coarse)") : null;
  var darkMQ = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function isReduced() { return !!(reducedMQ && reducedMQ.matches); }
  function isCoarse() { return !!(coarseMQ && coarseMQ.matches); }
  function isDark() {
    var attr = document.documentElement.getAttribute("data-theme");
    if (attr === "dark") return true;
    if (attr === "light") return false;
    return !!(darkMQ && darkMQ.matches);
  }

  var BUCKETS = 6;
  var idleStyles = new Array(BUCKETS);
  var wakeStyles = new Array(BUCKETS);

  function rebuildStyles() {
    var dark = isDark();
    var base = dark ? [148, 166, 198] : [96, 112, 142];
    var wake = dark ? [125, 166, 255] : [30, 66, 184];
    var idleMin = 0.055;
    var idleSpan = dark ? 0.075 : 0.068;
    var wakeBoost = dark ? 0.24 : 0.20;

    for (var b = 0; b < BUCKETS; b++) {
      var t = b / (BUCKETS - 1);
      idleStyles[b] = "rgba(" + base[0] + "," + base[1] + "," + base[2] + "," + (idleMin + t * idleSpan).toFixed(3) + ")";
      var r = Math.round(base[0] + (wake[0] - base[0]) * t);
      var g = Math.round(base[1] + (wake[1] - base[1]) * t);
      var bl = Math.round(base[2] + (wake[2] - base[2]) * t);
      var a = idleMin + idleSpan * 0.4 + t * wakeBoost;
      wakeStyles[b] = "rgba(" + r + "," + g + "," + bl + "," + a.toFixed(3) + ")";
    }
  }

  rebuildStyles();

  var SPACING = 52;
  var WAKE_RADIUS = 138;
  var WAKE_R2 = WAKE_RADIUS * WAKE_RADIUS;

  var width = 0;
  var height = 0;
  var dpr = 1;
  var cols = 0;
  var rows = 0;

  var cellCount = 0;
  var baseX, baseY, offX, offY, velX, velY, energy, kind, phase, cellBucket;

  function buildGrid() {
    width = window.innerWidth || 1280;
    height = window.innerHeight || 800;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    cols = Math.ceil(width / SPACING) + 1;
    rows = Math.ceil(height / SPACING) + 1;
    cellCount = cols * rows;

    baseX = new Float32Array(cellCount);
    baseY = new Float32Array(cellCount);
    offX = new Float32Array(cellCount);
    offY = new Float32Array(cellCount);
    velX = new Float32Array(cellCount);
    velY = new Float32Array(cellCount);
    energy = new Float32Array(cellCount);
    kind = new Uint8Array(cellCount);
    phase = new Float32Array(cellCount);
    cellBucket = new Uint8Array(cellCount);

    var padX = (width - (cols - 1) * SPACING) * 0.5;
    var padY = (height - (rows - 1) * SPACING) * 0.5;
    var idx = 0;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        baseX[idx] = padX + c * SPACING;
        baseY[idx] = padY + r * SPACING;
        var h = ((c * 73856093) ^ (r * 19349663)) >>> 0;
        var mod = h % 11;
        // 0 = dot, 1 = hairline plus, 2 = horizontal tick, 3 = vertical tick, 4 = corner tick
        kind[idx] = mod < 6 ? 0 : mod < 8 ? 1 : mod === 8 ? 2 : mod === 9 ? 3 : 4;
        phase[idx] = (c * 0.36 + r * 0.28) + (h % 17) * 0.06;
        idx++;
      }
    }
  }

  buildGrid();

  var pointer = {
    x: -9999,
    y: -9999,
    prevX: -9999,
    prevY: -9999,
    active: false,
    lastMoveTs: 0
  };

  if (!isCoarse()) {
    window.addEventListener("pointermove", function (e) {
      if (isReduced()) return;
      var now = performance.now();
      pointer.prevX = pointer.active ? pointer.x : e.clientX;
      pointer.prevY = pointer.active ? pointer.y : e.clientY;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
      pointer.lastMoveTs = now;
      injectImpulse(pointer.x, pointer.y, pointer.x - pointer.prevX, pointer.y - pointer.prevY);
    }, { passive: true });

    window.addEventListener("pointerleave", function () {
      pointer.active = false;
    }, { passive: true });
  }

  function injectImpulse(px, py, dx, dy) {
    if (!cellCount) return;
    var speed = Math.min(28, Math.hypot(dx, dy));
    var dirX = speed > 0.5 ? dx / speed : 0;
    var dirY = speed > 0.5 ? dy / speed : 0;

    var minC = Math.max(0, Math.floor((px - WAKE_RADIUS) / SPACING) - 1);
    var maxC = Math.min(cols - 1, Math.ceil((px + WAKE_RADIUS) / SPACING) + 1);
    var minR = Math.max(0, Math.floor((py - WAKE_RADIUS) / SPACING) - 1);
    var maxR = Math.min(rows - 1, Math.ceil((py + WAKE_RADIUS) / SPACING) + 1);

    for (var r = minR; r <= maxR; r++) {
      var rowOff = r * cols;
      for (var c = minC; c <= maxC; c++) {
        var i = rowOff + c;
        var vx = baseX[i] - px;
        var vy = baseY[i] - py;
        var d2 = vx * vx + vy * vy;
        if (d2 >= WAKE_R2 || d2 < 0.01) continue;
        var dist = Math.sqrt(d2);
        var fall = 1 - dist / WAKE_RADIUS;
        var w = fall * fall;
        var radial = 28 * w;
        var drag = speed * 2.2 * w;
        velX[i] += ((vx / dist) * radial + dirX * drag) * 0.22;
        velY[i] += ((vy / dist) * radial + dirY * drag) * 0.22;
        if (w > energy[i]) energy[i] = w;
      }
    }
  }

  function appendGlyphStroke(x, y, gKind, s) {
    if (gKind === 0 || gKind === 1) {
      ctx.moveTo(x - s, y);
      ctx.lineTo(x + s, y);
      ctx.moveTo(x, y - s);
      ctx.lineTo(x, y + s);
    } else if (gKind === 2) {
      ctx.moveTo(x - s * 1.15, y);
      ctx.lineTo(x + s * 1.15, y);
    } else if (gKind === 3) {
      ctx.moveTo(x, y - s * 1.15);
      ctx.lineTo(x, y + s * 1.15);
    } else {
      ctx.moveTo(x - s, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y - s);
    }
  }

  function renderFrame(timeSec, dt, staticOnly) {
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1;
    ctx.lineCap = "round";

    var maxEnergy = 0;
    var stiffness = 36;
    var damping = 8.2;
    var waveT = staticOnly ? 0.6 : timeSec * 0.39;
    var wakeIndices = [];

    // 1. Update springs and assign every idle cell to one of 6 opacity buckets
    for (var i = 0; i < cellCount; i++) {
      var e = energy[i];
      var disturbed = !staticOnly && (e > 0.004 || Math.abs(offX[i]) > 0.04 || Math.abs(offY[i]) > 0.04 || Math.abs(velX[i]) > 0.04 || Math.abs(velY[i]) > 0.04);
      if (disturbed) {
        var ax = -offX[i] * stiffness - velX[i] * damping;
        var ay = -offY[i] * stiffness - velY[i] * damping;
        velX[i] += ax * dt;
        velY[i] += ay * dt;
        offX[i] += velX[i] * dt;
        offY[i] += velY[i] * dt;
        var disp = Math.hypot(offX[i], offY[i]);
        if (disp > 11) {
          offX[i] = (offX[i] / disp) * 11;
          offY[i] = (offY[i] / disp) * 11;
        }
        e *= Math.exp(-dt * 2.4);
        if (e < 0.002) e = 0;
        energy[i] = e;
        var cellAct = e + disp * 0.04;
        if (cellAct > maxEnergy) maxEnergy = cellAct;
        cellBucket[i] = 255; // handled in wake pass
        wakeIndices.push(i);
        continue;
      }
      if (!staticOnly) {
        offX[i] = 0;
        offY[i] = 0;
        velX[i] = 0;
        velY[i] = 0;
        energy[i] = 0;
      }
      var wave = 0.5 + 0.5 * Math.sin(phase[i] - waveT);
      var crest = wave * wave * wave;
      var b = Math.min(BUCKETS - 1, (crest * BUCKETS) | 0);
      cellBucket[i] = b;
    }

    // 2. Batched idle pass: at most 6 fill + 6 stroke calls for the whole screen
    for (var bk = 0; bk < BUCKETS; bk++) {
      var sSize = 2.6 + (bk / (BUCKETS - 1)) * 0.7;
      var dotR = 1.05 + (bk / (BUCKETS - 1)) * 0.35;
      var hasDots = false;
      var hasLines = false;

      ctx.beginPath();
      for (var d = 0; d < cellCount; d++) {
        if (cellBucket[d] !== bk || kind[d] !== 0) continue;
        var dx = baseX[d];
        var dy = baseY[d];
        ctx.moveTo(dx + dotR, dy);
        ctx.arc(dx, dy, dotR, 0, Math.PI * 2);
        hasDots = true;
      }
      if (hasDots) {
        ctx.fillStyle = idleStyles[bk];
        ctx.fill();
      }

      ctx.beginPath();
      for (var l = 0; l < cellCount; l++) {
        if (cellBucket[l] !== bk || kind[l] === 0) continue;
        appendGlyphStroke(baseX[l], baseY[l], kind[l], sSize);
        hasLines = true;
      }
      if (hasLines) {
        ctx.strokeStyle = idleStyles[bk];
        ctx.stroke();
      }
    }

    // 3. Localised cursor wake pass (only the handful of cells near the cursor)
    for (var wi = 0; wi < wakeIndices.length; wi++) {
      var idx = wakeIndices[wi];
      var wAmt = Math.min(1, energy[idx]);
      var wb = Math.min(BUCKETS - 1, Math.round(wAmt * (BUCKETS - 1)));
      var gx = baseX[idx] + offX[idx];
      var gy = baseY[idx] + offY[idx];
      var rot = offX[idx] * 0.032 - offY[idx] * 0.024;
      var ws = 2.6 + wAmt * 1.9;
      ctx.strokeStyle = wakeStyles[wb];
      ctx.fillStyle = wakeStyles[wb];

      if (kind[idx] === 0 && wAmt < 0.25) {
        ctx.beginPath();
        ctx.arc(gx, gy, 1.05 + wAmt * 0.9, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.save();
        ctx.translate(gx, gy);
        if (Math.abs(rot) > 0.005) ctx.rotate(rot);
        ctx.beginPath();
        appendGlyphStroke(0, 0, kind[idx], ws);
        ctx.stroke();
        ctx.restore();
      }
    }

    return maxEnergy;
  }

  var rafId = 0;
  var startTs = 0;
  var lastTs = 0;
  var lastDrawTs = 0;
  var hadSpringActivity = false;

  function step(ts) {
    rafId = 0;
    if (document.hidden || isReduced() || isCoarse()) return;
    if (!startTs) {
      startTs = ts;
      lastTs = ts;
    }

    // 60fps during cursor wake & spring settle; quiet 12fps when completely idle
    var recentlyMoved = (ts - pointer.lastMoveTs) < 1200;
    var minInterval = (recentlyMoved || hadSpringActivity) ? 0 : 83;
    if (minInterval && lastDrawTs && (ts - lastDrawTs) < minInterval) {
      rafId = requestAnimationFrame(step);
      return;
    }

    var dt = Math.min(0.06, Math.max(0.008, (ts - lastTs) / 1000));
    lastTs = ts;
    lastDrawTs = ts;

    var maxEnergy = renderFrame((ts - startTs) / 1000, dt, false);
    hadSpringActivity = maxEnergy > 0.006;
    rafId = requestAnimationFrame(step);
  }

  function startOrDrawStatic() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    rebuildStyles();
    if (isReduced() || isCoarse()) {
      renderFrame(0, 0, true);
      return;
    }
    if (!document.hidden) {
      lastTs = 0;
      lastDrawTs = 0;
      rafId = requestAnimationFrame(step);
    }
  }

  window.addEventListener("resize", function () {
    buildGrid();
    if (isReduced() || isCoarse()) renderFrame(0, 0, true);
  }, { passive: true });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    } else {
      startOrDrawStatic();
    }
  });

  if (reducedMQ && reducedMQ.addEventListener) {
    reducedMQ.addEventListener("change", startOrDrawStatic);
  }
  if (coarseMQ && coarseMQ.addEventListener) {
    coarseMQ.addEventListener("change", startOrDrawStatic);
  }
  if (darkMQ && darkMQ.addEventListener) {
    darkMQ.addEventListener("change", function () {
      rebuildStyles();
      if (isReduced() || isCoarse()) renderFrame(0, 0, true);
    });
  }

  if (typeof MutationObserver === "function") {
    new MutationObserver(function () {
      rebuildStyles();
      if (isReduced() || isCoarse()) renderFrame(0, 0, true);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }

  startOrDrawStatic();
})();
