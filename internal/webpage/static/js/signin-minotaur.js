// Procedural 3D faceted Minotaur sculpture & Ghost-Fibers 3D point-cloud field
// for the Minos sign-in screen.
//
// Architecture (zero external dependencies, strict same-origin CSP):
// - Ghost Fibers: 4 huge, sweeping 3D twisted ribbon sheets rendered as a
//   structured ~28,000-point lattice (gl.POINTS) strictly separated behind
//   (z < -2.1) and in front (z > +2.2) of the Minotaur so fibers never cut
//   through the bust. Additive blending in dark mode creates natural luminous
//   fold caustics wherever a twisted sheet turns edge-on to the camera, while
//   broad face-on sweeps open into airy granular dot lattices.
// - Shared optical Depth of Field: every individual fiber particle computes
//   continuous circle-of-confusion from its exact Z distance to a shared live
//   focal plane (expanding from crisp pinpoint grains into energy-conserved
//   soft bokeh discs). The faceted Minotaur renders into a depth-buffered
//   MRT framebuffer (color + CoC) using the exact same focal plane, then
//   composites with a 16-tap Vogel-spiral optical bokeh gather.
// - Falls back cleanly to a depth-sorted Canvas 2D projection when WebGL2 is
//   unavailable, pauses when hidden, and renders a calm still under
//   prefers-reduced-motion: reduce.
(function () {
  "use strict";

  var canvas = document.querySelector("[data-minotaur-canvas]");
  if (!canvas) return;

  // ---- Figure placement (fractions of viewport width/height) --------------
  // The sign-in card's own offset lives in static/css/motion.css under
  // --signin-card-offset-x / --signin-card-offset-y.
  var FIGURE_POSITION = {
    desktop:  { x: 0.255, y: 0.375 },
    portrait: { x: 0.50,  y: 0.21 }
  };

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

  // ---- Theme palettes -----------------------------------------------------
  function readPalette() {
    if (isDark()) {
      return {
        dark: 1.0,
        bgColor:        [0.039, 0.043, 0.059], // #0a0b0f obsidian
        facetShadow:    [0.055, 0.072, 0.120],
        facetMid:       [0.145, 0.195, 0.305],
        facetLit:       [0.375, 0.510, 0.770],
        rimAccent:      [0.360, 0.590, 1.000],
        edgeBase:       [0.470, 0.570, 0.750],
        edgeAccent:     [0.540, 0.740, 1.000],
        fiberDeep:      [0.150, 0.310, 0.780], // deep royal cobalt
        fiberMid:       [0.360, 0.580, 1.000], // luminous Minos blue
        fiberHot:       [0.780, 0.890, 1.000], // bright ice-blue fold highlights
        auraColor:      [0.100, 0.185, 0.420],
        facetOpacity:   0.96,
        edgeOpacity:    0.50,
        fiberIntensity: 0.44
      };
    }
    return {
      dark: 0.0,
      bgColor:        [0.969, 0.973, 0.980], // #f7f8fa cool paper
      facetShadow:    [0.395, 0.450, 0.570],
      facetMid:       [0.705, 0.752, 0.838],
      facetLit:       [0.955, 0.965, 0.988],
      rimAccent:      [0.125, 0.275, 0.765],
      edgeBase:       [0.245, 0.300, 0.420],
      edgeAccent:     [0.130, 0.285, 0.780],
      fiberDeep:      [0.220, 0.310, 0.520],
      fiberMid:       [0.145, 0.300, 0.780],
      fiberHot:       [0.095, 0.215, 0.660],
      auraColor:      [0.790, 0.840, 0.935],
      facetOpacity:   0.94,
      edgeOpacity:    0.42,
      fiberIntensity: 0.52
    };
  }

  // ---- Deterministic PRNG -------------------------------------------------
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var rand = mulberry32(0x4D494E35);

  function vSub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
  function vCross(a, b) {
    return {
      x: a.y * b.z - a.z * b.y,
      y: a.z * b.x - a.x * b.z,
      z: a.x * b.y - a.y * b.x
    };
  }
  function vDot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function vNorm(v) {
    var l = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / l, y: v.y / l, z: v.z / l };
  }

  // ---- Sculptural faceted Minotaur + 3D Ghost-Fibers point-cloud sheets ---
  function buildSceneGeometry() {
    var vertices = [];
    var faces = [];

    function addV(x, y, z, accent, ao, fade, looseness) {
      var idx = vertices.length;
      vertices.push({
        x: x, y: y, z: z,
        accent: accent || 0,
        ao: ao !== undefined ? ao : 1.0,
        fade: fade !== undefined ? fade : 1.0,
        looseness: looseness !== undefined ? looseness : 0.35
      });
      return idx;
    }

    function addOutwardTri(a, b, c, refPoint, accent, extraLooseness) {
      var va = vertices[a], vb = vertices[b], vc = vertices[c];
      var n = vCross(vSub(vb, va), vSub(vc, va));
      var cent = {
        x: (va.x + vb.x + vc.x) / 3,
        y: (va.y + vb.y + vc.y) / 3,
        z: (va.z + vb.z + vc.z) / 3
      };
      var outDir = vSub(cent, refPoint);
      if (vDot(n, outDir) < 0) {
        var tmp = b; b = c; c = tmp;
        n = { x: -n.x, y: -n.y, z: -n.z };
      }
      var nUnit = vNorm(n);
      var loose = ((va.looseness + vb.looseness + vc.looseness) / 3) + (extraLooseness || 0);
      faces.push({
        a: a, b: b, c: c,
        normal: nUnit,
        centroid: cent,
        accent: accent || 0,
        looseness: Math.min(1.0, loose),
        phase: rand() * Math.PI * 2,
        tiltAngle: rand() * Math.PI * 2
      });
    }

    // Centerline spine — clean sculptural brow, bridge & projecting muzzle
    var C = {
      occiput:    addV(0,  0.60, -1.04, 0.14, 0.64, 0.80, 0.45),
      crownTop:   addV(0,  1.26, -0.02, 0.62, 0.98, 1.00, 0.30),
      forehead:   addV(0,  0.94,  0.80, 0.74, 1.00, 1.00, 0.22),
      browMid:    addV(0,  0.56,  1.24, 0.92, 1.00, 1.00, 0.16),
      noseBridge: addV(0,  0.08,  1.20, 0.80, 1.00, 1.00, 0.16),
      snoutTop:   addV(0, -0.34,  1.46, 0.84, 1.00, 1.00, 0.18),
      snoutFront: addV(0, -0.74,  1.30, 0.56, 0.88, 1.00, 0.22),
      chin:       addV(0, -1.06,  0.92, 0.38, 0.72, 1.00, 0.28),
      throat:     addV(0, -1.44,  0.34, 0.20, 0.58, 0.88, 0.48),
      chestBase:  addV(0, -2.14,  0.22, 0.10, 0.52, 0.12, 0.82)
    };

    var headCenter = { x: 0, y: 0.15, z: 0.0 };
    var neckCenter = { x: 0, y: -1.45, z: -0.25 };

    function buildHalf(sign) {
      // 5-vertex pentagonal horn socket built directly into the cranium
      var hTop     = addV(sign * 0.54,  1.18,  0.04, 0.70, 0.96, 1.00, 0.32);
      var hFront   = addV(sign * 0.76,  0.86,  0.54, 0.84, 0.96, 1.00, 0.28);
      var hLow     = addV(sign * 0.84,  0.56,  0.10, 0.64, 0.88, 1.00, 0.32);
      var hRearLow = addV(sign * 0.72,  0.64, -0.48, 0.36, 0.74, 0.92, 0.40);
      var hRearTop = addV(sign * 0.58,  1.00, -0.46, 0.44, 0.82, 0.94, 0.38);

      var S = {
        hTop:        hTop,
        hFront:      hFront,
        hLow:        hLow,
        hRearLow:    hRearLow,
        hRearTop:    hRearTop,
        browOuter:   addV(sign * 0.82,  0.54,  0.88, 0.92, 0.98, 1.00, 0.22),
        cheekHigh:   addV(sign * 0.86,  0.12,  0.66, 0.76, 0.95, 1.00, 0.25),
        cheekBack:   addV(sign * 0.88, -0.22, -0.08, 0.44, 0.78, 0.96, 0.38),
        jawCorner:   addV(sign * 0.66, -0.68,  0.22, 0.40, 0.72, 0.94, 0.40),
        snoutSide:   addV(sign * 0.48, -0.32,  1.18, 0.72, 0.95, 1.00, 0.22),
        muzzleLow:   addV(sign * 0.42, -0.78,  0.96, 0.44, 0.78, 1.00, 0.26),
        chinSide:    addV(sign * 0.34, -1.02,  0.74, 0.34, 0.68, 1.00, 0.32),
        earTip:      addV(sign * 1.42,  0.34, -0.34, 0.66, 0.90, 0.94, 0.56),
        earUnder:    addV(sign * 1.08,  0.14, -0.22, 0.38, 0.70, 0.94, 0.48),
        neckFront:   addV(sign * 0.54, -1.28,  0.14, 0.24, 0.64, 0.86, 0.52),
        neckBack:    addV(sign * 0.74, -0.84, -0.62, 0.20, 0.56, 0.74, 0.55),
        trapCrest:   addV(sign * 1.16, -1.32, -0.30, 0.44, 0.82, 0.76, 0.68),
        collar:      addV(sign * 0.86, -1.72,  0.32, 0.26, 0.74, 0.52, 0.74),
        shoulderTip: addV(sign * 1.76, -1.76, -0.18, 0.52, 0.84, 0.40, 0.88),
        chestEdge:   addV(sign * 1.44, -2.14,  0.08, 0.16, 0.58, 0.12, 0.92)
      };

      function skullTri(a, b, c, accent) { addOutwardTri(a, b, c, headCenter, accent, 0); }
      function neckTri(a, b, c, accent) { addOutwardTri(a, b, c, neckCenter, accent, 0); }

      skullTri(C.crownTop, C.forehead, S.hTop, 0.62);
      skullTri(C.forehead, S.hFront, S.hTop, 0.76);
      skullTri(C.forehead, C.browMid, S.browOuter, 0.88);
      skullTri(C.forehead, S.browOuter, S.hFront, 0.84);
      skullTri(C.crownTop, S.hTop, S.hRearTop, 0.44);
      skullTri(C.occiput, C.crownTop, S.hRearTop, 0.26);
      skullTri(C.occiput, S.hRearTop, S.hRearLow, 0.20);
      skullTri(C.occiput, S.hRearLow, S.neckBack, 0.18);

      // Clean uninterrupted upper-face & cheek planes (zero eye divots)
      skullTri(C.browMid, C.noseBridge, S.browOuter, 0.76);
      skullTri(C.noseBridge, S.cheekHigh, S.browOuter, 0.70);
      skullTri(S.browOuter, S.cheekHigh, S.hLow, 0.70);
      skullTri(S.browOuter, S.hLow, S.hFront, 0.82);

      skullTri(C.noseBridge, C.snoutTop, S.snoutSide, 0.78);
      skullTri(C.noseBridge, S.snoutSide, S.cheekHigh, 0.64);
      skullTri(S.cheekHigh, S.snoutSide, S.muzzleLow, 0.56);
      skullTri(S.cheekHigh, S.muzzleLow, S.jawCorner, 0.48);
      skullTri(S.cheekHigh, S.jawCorner, S.cheekBack, 0.46);
      skullTri(S.cheekHigh, S.cheekBack, S.hLow, 0.44);
      skullTri(S.hLow, S.cheekBack, S.hRearLow, 0.32);
      skullTri(S.hRearLow, S.cheekBack, S.neckBack, 0.26);
      skullTri(S.cheekBack, S.jawCorner, S.neckBack, 0.28);

      skullTri(C.snoutTop, C.snoutFront, S.snoutSide, 0.72);
      skullTri(C.snoutFront, S.muzzleLow, S.snoutSide, 0.54);
      skullTri(C.snoutFront, C.chin, S.muzzleLow, 0.42);
      skullTri(C.chin, S.chinSide, S.muzzleLow, 0.38);
      skullTri(S.muzzleLow, S.chinSide, S.jawCorner, 0.40);

      var earRef = { x: sign * 0.96, y: 0.34, z: -0.14 };
      addOutwardTri(S.hLow, S.earUnder, S.earTip, earRef, 0.60, 0.08);
      addOutwardTri(S.hLow, S.cheekBack, S.earUnder, earRef, 0.40, 0.06);
      addOutwardTri(S.hLow, S.earTip, S.hRearLow, earRef, 0.56, 0.08);
      addOutwardTri(S.hRearLow, S.earTip, S.earUnder, earRef, 0.34, 0.06);

      neckTri(C.chin, C.throat, S.chinSide, 0.24);
      neckTri(C.throat, S.neckFront, S.chinSide, 0.24);
      neckTri(S.chinSide, S.neckFront, S.jawCorner, 0.28);
      neckTri(S.jawCorner, S.neckFront, S.trapCrest, 0.38);
      neckTri(S.jawCorner, S.trapCrest, S.neckBack, 0.28);
      neckTri(C.throat, S.collar, S.neckFront, 0.26);
      neckTri(C.throat, C.chestBase, S.collar, 0.18);
      neckTri(S.neckFront, S.collar, S.shoulderTip, 0.42);
      neckTri(S.neckFront, S.shoulderTip, S.trapCrest, 0.48);
      neckTri(S.collar, C.chestBase, S.chestEdge, 0.16);
      neckTri(S.collar, S.chestEdge, S.shoulderTip, 0.30);

      // Seamlessly stitched 5-sided faceted horn via parallel transport
      var ring0 = [S.hTop, S.hFront, S.hLow, S.hRearLow, S.hRearTop];
      var sides = 5;
      var c0 = { x: 0, y: 0, z: 0 };
      for (var k0 = 0; k0 < sides; k0++) {
        c0.x += vertices[ring0[k0]].x;
        c0.y += vertices[ring0[k0]].y;
        c0.z += vertices[ring0[k0]].z;
      }
      c0.x /= sides; c0.y /= sides; c0.z /= sides;

      var spine = [
        { x: c0.x,        y: c0.y,  z: c0.z,  r: 0.36 },
        { x: sign * 1.18, y: 0.92,  z: 0.18,  r: 0.30 },
        { x: sign * 1.68, y: 1.08,  z: 0.44,  r: 0.24 },
        { x: sign * 2.06, y: 1.40,  z: 0.74,  r: 0.18 },
        { x: sign * 2.16, y: 1.78,  z: 0.98,  r: 0.125 },
        { x: sign * 1.94, y: 2.12,  z: 1.12,  r: 0.068 }
      ];
      var apexPt = { x: sign * 1.56, y: 2.34, z: 1.14 };
      var apexIdx = addV(apexPt.x, apexPt.y, apexPt.z, 1.0, 1.0, 1.0, 0.82);

      var prevT = vNorm(vSub(spine[1], spine[0]));
      var radials = [];
      for (var j0 = 0; j0 < sides; j0++) {
        var rel = vSub(vertices[ring0[j0]], c0);
        var proj = vDot(rel, prevT);
        radials.push(vNorm({
          x: rel.x - prevT.x * proj,
          y: rel.y - prevT.y * proj,
          z: rel.z - prevT.z * proj
        }));
      }

      var rings = [ring0];
      for (var si = 1; si < spine.length; si++) {
        var curr = spine[si];
        var next = si < spine.length - 1 ? spine[si + 1] : apexPt;
        var prev = spine[si - 1];
        var curT = vNorm(vSub(next, prev));

        var axis = vCross(prevT, curT);
        var sinA = Math.hypot(axis.x, axis.y, axis.z);
        var cosA = Math.max(-1, Math.min(1, vDot(prevT, curT)));
        if (sinA > 1e-5) {
          var ax = { x: axis.x / sinA, y: axis.y / sinA, z: axis.z / sinA };
          var ang = Math.atan2(sinA, cosA);
          var ca = Math.cos(ang), sa = Math.sin(ang);
          for (var jr = 0; jr < sides; jr++) {
            var rv = radials[jr];
            var axr = vCross(ax, rv);
            var adotr = vDot(ax, rv);
            radials[jr] = vNorm({
              x: rv.x * ca + axr.x * sa + ax.x * adotr * (1 - ca),
              y: rv.y * ca + axr.y * sa + ax.y * adotr * (1 - ca),
              z: rv.z * ca + axr.z * sa + ax.z * adotr * (1 - ca)
            });
          }
        }
        prevT = curT;

        var ring = [];
        var frac = si / spine.length;
        var accent = 0.64 + frac * 0.36;
        var ao = 0.88 + frac * 0.12;
        var loose = 0.36 + frac * 0.44;
        for (var j = 0; j < sides; j++) {
          var rMod = curr.r * (j === 0 || j === 1 ? 1.08 : 0.95);
          ring.push(addV(
            curr.x + radials[j].x * rMod,
            curr.y + radials[j].y * rMod,
            curr.z + radials[j].z * rMod,
            accent, ao, 1.0, loose
          ));
        }
        rings.push(ring);
      }

      for (var ri = 0; ri < rings.length - 1; ri++) {
        var rA = rings[ri], rB = rings[ri + 1];
        var segCenter = {
          x: (spine[ri].x + spine[ri + 1].x) * 0.5,
          y: (spine[ri].y + spine[ri + 1].y) * 0.5,
          z: (spine[ri].z + spine[ri + 1].z) * 0.5
        };
        var segAcc = 0.66 + (ri / (rings.length - 1)) * 0.34;
        for (var s = 0; s < sides; s++) {
          var sn = (s + 1) % sides;
          addOutwardTri(rA[s], rB[s], rB[sn], segCenter, segAcc, 0.04);
          addOutwardTri(rA[s], rB[sn], rA[sn], segCenter, segAcc * 0.94, 0.04);
        }
      }
      var lastRing = rings[rings.length - 1];
      var tipCenter = {
        x: (spine[spine.length - 1].x + apexPt.x) * 0.5,
        y: (spine[spine.length - 1].y + apexPt.y) * 0.5,
        z: (spine[spine.length - 1].z + apexPt.z) * 0.5
      };
      for (var kt = 0; kt < sides; kt++) {
        var ktn = (kt + 1) % sides;
        addOutwardTri(lastRing[kt], apexIdx, lastRing[ktn], tipCenter, 1.0, 0.08);
      }
    }

    buildHalf(1);
    buildHalf(-1);

    // Structural dihedral crease weights per face edge
    var edgeAdj = Object.create(null);
    for (var fi = 0; fi < faces.length; fi++) {
      var fc = faces[fi];
      var pairs = [[fc.a, fc.b], [fc.b, fc.c], [fc.c, fc.a]];
      for (var pe = 0; pe < 3; pe++) {
        var lo = Math.min(pairs[pe][0], pairs[pe][1]);
        var hi = Math.max(pairs[pe][0], pairs[pe][1]);
        var ek = lo + ":" + hi;
        if (!edgeAdj[ek]) edgeAdj[ek] = [];
        edgeAdj[ek].push(fi);
      }
    }
    for (var fj = 0; fj < faces.length; fj++) {
      var f2 = faces[fj];
      var ePairs = [[f2.a, f2.b], [f2.b, f2.c], [f2.c, f2.a]];
      f2.edgeWeights = [0, 0, 0];
      for (var ep = 0; ep < 3; ep++) {
        var eLo = Math.min(ePairs[ep][0], ePairs[ep][1]);
        var eHi = Math.max(ePairs[ep][0], ePairs[ep][1]);
        var adj = edgeAdj[eLo + ":" + eHi];
        if (!adj || adj.length < 2) {
          f2.edgeWeights[ep] = 0.85;
        } else {
          var otherIdx = adj[0] === fj ? adj[1] : adj[0];
          var cosD = vDot(f2.normal, faces[otherIdx].normal);
          f2.edgeWeights[ep] = cosD < 0.94 ? Math.min(1.0, (0.97 - cosD) * 2.2) : 0.14;
        }
      }
    }

    // ---- Pure 3D Point-Cloud Ghost-Fibers Ribbon Sheets -------------------
    // 4 huge, wide, dramatically sweeping twisted dot-lattices:
    //  - 2 deep background sheets (strictly behind Minotaur: z in [-6.8, -2.2])
    //  - 2 close foreground sheets (strictly in front of Minotaur: z in [+2.3, +5.4])
    // Each sheet is a dense structured grid of (cols x rows) points whose
    // parametric 3D curl & helical twist runs in the vertex shader so folds
    // stack naturally into luminous additive caustics with true per-dot DoF.
    var sheets = [
      // Background Sheet 1: sweeping wide diagonal veil across upper-right to lower-left
      {
        layer: -1,
        cols: 260, rows: 30,
        x0: -10.5, x1: 14.5,
        y0: -3.2,  y1:  3.6,
        z0: -5.8,  z1: -2.5,
        width: 2.35,
        twistTurns: 1.55,
        waveY: 1.45, waveZ: 1.15,
        freq: 1.35,
        speed: 0.34,
        phase: 0.4,
        brightness: 1.05
      },
      // Background Sheet 2: counter-sweeping upper crest arching behind the horns & card
      {
        layer: -1,
        cols: 230, rows: 26,
        x0: -11.0, x1: 13.8,
        y0:  2.8,  y1: -2.4,
        z0: -3.4,  z1: -6.4,
        width: 1.95,
        twistTurns: 1.85,
        waveY: 1.20, waveZ: 0.95,
        freq: 1.60,
        speed: 0.28,
        phase: 2.7,
        brightness: 0.92
      },
      // Foreground Sheet 1: dramatic wide twisted silk sweeping diagonally across lower-left -> upper-right
      {
        layer: 1,
        cols: 240, rows: 28,
        x0: -7.8,  x1: 10.6,
        y0: -2.9,  y1:  2.5,
        z0:  2.6,  z1:  4.9,
        width: 1.55,
        twistTurns: 1.70,
        waveY: 1.05, waveZ: 0.65,
        freq: 1.45,
        speed: 0.38,
        phase: 4.1,
        brightness: 1.00
      },
      // Foreground Sheet 2: delicate lower-front counter-curl grazing the lens
      {
        layer: 1,
        cols: 190, rows: 22,
        x0: -7.2,  x1:  9.8,
        y0:  1.9,  y1: -2.8,
        z0:  4.6,  z1:  2.5,
        width: 1.25,
        twistTurns: 1.45,
        waveY: 0.85, waveZ: 0.55,
        freq: 1.25,
        speed: 0.31,
        phase: 1.5,
        brightness: 0.84
      }
    ];

    function buildSheetPoints(targetLayer) {
      // Packed per-point attributes (13 floats):
      // aUv (u, v, sheetId, jitter)
      // aSpan (x0, x1, y0, y1)
      // aDepth (z0, z1, halfWidth, twistTurns)
      // aMotion (waveY, waveZ, freq, speed)
      // aMeta (phase, brightness, randSeed)  -> total 19 floats per point
      var floats = [];
      for (var s = 0; s < sheets.length; s++) {
        var sh = sheets[s];
        if (sh.layer !== targetLayer) continue;
        for (var ci = 0; ci < sh.cols; ci++) {
          var uBase = ci / (sh.cols - 1);
          for (var ri = 0; ri < sh.rows; ri++) {
            var vBase = (ri / (sh.rows - 1)) * 2 - 1; // -1..+1 across ribbon width
            // Tiny organic sub-grid jitter keeps the structured fiber lattice
            // looking crystalline and organic rather than rigid moire
            var u = Math.min(1, Math.max(0, uBase + (rand() - 0.5) * (0.65 / sh.cols)));
            var v = vBase + (rand() - 0.5) * (0.55 / sh.rows);
            var rSeed = rand();
            var strandBias = 0.5 + 0.5 * Math.cos(ri * 1.15);
            floats.push(
              u, v, strandBias, rSeed,
              sh.x0, sh.x1, sh.y0, sh.y1,
              sh.z0, sh.z1, sh.width, sh.twistTurns,
              sh.waveY, sh.waveZ, sh.freq, sh.speed,
              sh.phase, sh.brightness
            );
          }
        }
      }
      return new Float32Array(floats);
    }

    var bgPoints = buildSheetPoints(-1);
    var fgPoints = buildSheetPoints(1);

    return {
      vertices: vertices,
      faces: faces,
      bgPoints: bgPoints,
      fgPoints: fgPoints,
      sheets: sheets
    };
  }

  var geo = buildSceneGeometry();

  // ---- Camera & continuous rack-focus lens state --------------------------
  var width = 0;
  var height = 0;
  var dpr = 1;

  function restingPose() {
    var portrait = width < 720;
    return {
      yaw:   portrait ? 0.16 : 0.24,
      pitch: portrait ? -0.02 : -0.03
    };
  }

  // focusPlane: -1 = deep background fibers sharp, 0 = Minotaur sharp, +1 = close foreground fibers sharp
  var cam = {
    yaw: 0.24, yawV: 0, targetYaw: 0.24,
    pitch: -0.03, pitchV: 0, targetPitch: -0.03,
    shiftX: 0, shiftXV: 0, targetShiftX: 0,
    shiftY: 0, shiftYV: 0, targetShiftY: 0,
    focus: 0, focusV: 0, targetFocus: 0,
    lastInputTs: 0
  };

  function resetCameraToRest() {
    var rest = restingPose();
    cam.targetYaw = rest.yaw;
    cam.targetPitch = rest.pitch;
    cam.targetShiftX = 0;
    cam.targetShiftY = 0;
    cam.targetFocus = 0;
  }

  function snapCameraToRest() {
    var rest = restingPose();
    cam.yaw = cam.targetYaw = rest.yaw;
    cam.pitch = cam.targetPitch = rest.pitch;
    cam.shiftX = cam.targetShiftX = 0;
    cam.shiftY = cam.targetShiftY = 0;
    cam.focus = cam.targetFocus = 0;
    cam.yawV = cam.pitchV = cam.shiftXV = cam.shiftYV = cam.focusV = 0;
  }

  function updatePointer(clientX, clientY, overCard) {
    if (!width || !height) return;
    var nx = (clientX / width) * 2 - 1;
    var ny = (clientY / height) * 2 - 1;
    var rest = restingPose();
    // Subtle, grounded head glance (~6 deg yaw, ~2.5 deg pitch)
    cam.targetYaw = rest.yaw + nx * 0.105;
    cam.targetPitch = rest.pitch - ny * 0.044;
    cam.targetShiftX = nx * 0.20;
    cam.targetShiftY = -ny * 0.11;

    // Continuous optical rack-focus across the 3D scene:
    // - Hovering the sign-in card holds crisp focus on the Minotaur (0).
    // - Moving across the upper/back canvas pulls focus back into the deep fiber sheets (-1).
    // - Moving across the lower/front canvas pulls focus forward onto the near fiber sheets (+1).
    if (overCard) {
      cam.targetFocus = 0;
    } else {
      var rawDepth = ny * 0.88 - nx * 0.28;
      if (Math.abs(rawDepth) < 0.14) {
        cam.targetFocus = 0;
      } else {
        var sgn = rawDepth > 0 ? 1 : -1;
        cam.targetFocus = sgn * Math.min(1.0, (Math.abs(rawDepth) - 0.14) / 0.72);
      }
    }
    cam.lastInputTs = performance.now();
  }

  if (!isCoarse()) {
    window.addEventListener("pointermove", function (e) {
      var overCard = !!(e.target && e.target.closest && e.target.closest(".auth-card"));
      updatePointer(e.clientX, e.clientY, overCard);
    }, { passive: true });
    window.addEventListener("pointerleave", resetCameraToRest, { passive: true });
  } else {
    window.addEventListener("touchmove", function (e) {
      if (e.touches && e.touches.length === 1 && !e.target.closest(".auth-card")) {
        updatePointer(e.touches[0].clientX, e.touches[0].clientY, false);
      }
    }, { passive: true });
    window.addEventListener("touchend", resetCameraToRest, { passive: true });
  }

  // ---- Minimal 4x4 matrix math --------------------------------------------
  function mat4Multiply(a, b) {
    var out = new Float32Array(16);
    for (var col = 0; col < 4; col++) {
      var b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3];
      out[col * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
      out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
      out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }

  function mat4Perspective(fovRad, aspect, near, far, ndcOffX, ndcOffY) {
    var f = 1.0 / Math.tan(fovRad * 0.5);
    var nf = 1.0 / (near - far);
    var m = new Float32Array(16);
    m[0] = f / aspect;
    m[5] = f;
    m[8] = -ndcOffX;
    m[9] = -ndcOffY;
    m[10] = (far + near) * nf;
    m[11] = -1;
    m[14] = (2 * far * near) * nf;
    return m;
  }

  function mat4LookAt(eye, target, up) {
    var zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    var zLen = Math.hypot(zx, zy, zz) || 1;
    zx /= zLen; zy /= zLen; zz /= zLen;

    var xx = up[1] * zz - up[2] * zy;
    var xy = up[2] * zx - up[0] * zz;
    var xz = up[0] * zy - up[1] * zx;
    var xLen = Math.hypot(xx, xy, xz) || 1;
    xx /= xLen; xy /= xLen; xz /= xLen;

    var yx = zy * xz - zz * xy;
    var yy = zz * xx - zx * xz;
    var yz = zx * xy - zy * xx;

    var m = new Float32Array(16);
    m[0] = xx; m[1] = yx; m[2] = zx; m[3] = 0;
    m[4] = xy; m[5] = yy; m[6] = zy; m[7] = 0;
    m[8] = xz; m[9] = yz; m[10] = zz; m[11] = 0;
    m[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    m[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    m[15] = 1;
    return m;
  }

  function computeCameraMatrices(yaw, pitch, shiftX, shiftY) {
    var portrait = width < 720;
    var anchor = portrait ? FIGURE_POSITION.portrait : FIGURE_POSITION.desktop;
    var ndcOffX = anchor.x * 2 - 1;
    var ndcOffY = 1 - anchor.y * 2;
    var aspect = width / Math.max(1, height);

    var fovRad = 37 * Math.PI / 180;
    var tanHalf = Math.tan(fovRad * 0.5);

    var camDist;
    if (portrait) {
      var horizFit = 2.85 / Math.max(0.08, tanHalf * aspect);
      camDist = Math.max(11.4, horizFit);
    } else {
      var laptopT = Math.max(0, Math.min(1, (1280 - width) / 280));
      var baseDist = 11.2 + laptopT * 2.0;
      var leftSpanNeed = 2.65 / Math.max(0.14, tanHalf * aspect * (anchor.x * 2));
      var topSpanNeed = 2.55 / Math.max(0.16, tanHalf * (anchor.y * 2));
      camDist = Math.max(baseDist, leftSpanNeed, topSpanNeed);
    }

    var proj = mat4Perspective(fovRad, aspect, 0.5, 48.0, ndcOffX, ndcOffY);

    var targetY = 0.24;
    var cp = Math.cos(pitch), sp = Math.sin(pitch);
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var eye = [
      camDist * sy * cp + shiftX,
      targetY + camDist * sp + shiftY,
      camDist * cy * cp
    ];
    var target = [
      shiftX * 0.22,
      targetY + shiftY * 0.22,
      0.16
    ];
    var view = mat4LookAt(eye, target, [0, 1, 0]);
    var viewProj = mat4Multiply(proj, view);
    return {
      proj: proj,
      view: view,
      viewProj: viewProj,
      eye: eye,
      aspect: aspect,
      camDist: camDist,
      ndcOffX: ndcOffX,
      ndcOffY: ndcOffY
    };
  }

  // ---- WebGL2 Renderer (Point-Cloud Ghost Fibers + Shared-DoF Minotaur) ---
  function createWebGL2Renderer() {
    var gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      depth: false,
      premultipliedAlpha: true,
      powerPreference: "low-power"
    });
    if (!gl) return null;

    function compile(type, src) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    }

    function makeProgram(vsSrc, fsSrc) {
      var vs = compile(gl.VERTEX_SHADER, vsSrc);
      var fs = compile(gl.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return null;
      var prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return null;
      }
      return prog;
    }

    var SHARD_TRANSFORM_GLSL =
      "void shardTransform(vec3 pos, vec3 cent, vec3 norm, vec4 shard, float time, float motion, out vec3 outPos, out vec3 outNorm) {\n" +
      "  float phase = shard.x;\n" +
      "  float loose = shard.y;\n" +
      "  float axisAng = shard.z;\n" +
      "  float w1 = sin(time * 0.72 + phase + cent.y * 1.15 - cent.x * 0.65);\n" +
      "  float w2 = cos(time * 0.46 + phase * 1.6 + cent.z * 1.35);\n" +
      "  float breath = sin(time * 0.52) * 0.016 * motion;\n" +
      "  float lift = ((0.008 + 0.028 * loose) * (0.5 + 0.5 * w1) + 0.010 * loose * w2) * motion;\n" +
      "  float shrink = 1.0 - (0.010 + 0.016 * loose * (0.4 + 0.6 * (0.5 + 0.5 * w1))) * motion;\n" +
      "  vec3 local = (pos - cent) * shrink;\n" +
      "  vec3 upRef = abs(norm.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);\n" +
      "  vec3 t1 = normalize(cross(upRef, norm));\n" +
      "  vec3 t2 = cross(norm, t1);\n" +
      "  vec3 tiltAxis = cos(axisAng) * t1 + sin(axisAng) * t2;\n" +
      "  float tilt = (0.014 + 0.036 * loose) * w2 * motion;\n" +
      "  float ct = cos(tilt), st = sin(tilt);\n" +
      "  vec3 rotLocal = local * ct + cross(tiltAxis, local) * st + tiltAxis * dot(tiltAxis, local) * (1.0 - ct);\n" +
      "  outNorm = normalize(norm * ct + cross(tiltAxis, norm) * st + tiltAxis * dot(tiltAxis, norm) * (1.0 - ct));\n" +
      "  outPos = cent + rotLocal + norm * lift;\n" +
      "  outPos.y += breath;\n" +
      "}\n";

    // 1. Subtle backdrop aura anchored behind the Minotaur
    var auraProg = makeProgram(
      "#version 300 es\n" +
      "layout(location=0) in vec2 aPos;\n" +
      "out vec2 vUv;\n" +
      "uniform vec2 uCenter;\n" +
      "uniform vec2 uRadius;\n" +
      "void main() {\n" +
      "  vUv = aPos;\n" +
      "  gl_Position = vec4(uCenter + aPos * uRadius, 0.995, 1.0);\n" +
      "}\n",
      "#version 300 es\n" +
      "precision highp float;\n" +
      "in vec2 vUv;\n" +
      "out vec4 outColor;\n" +
      "uniform vec3 uAuraColor;\n" +
      "uniform float uDark;\n" +
      "void main() {\n" +
      "  float d = length(vUv);\n" +
      "  float falloff = exp(-d * d * 2.4) * smoothstep(1.0, 0.06, d);\n" +
      "  float a = falloff * (uDark > 0.5 ? 0.24 : 0.30);\n" +
      "  outColor = vec4(uAuraColor * a, a);\n" +
      "}\n"
    );

    // 2. Pure 3D Point-Cloud Twisted Ghost-Fibers Sheets with True Per-Particle DoF
    var fiberProg = makeProgram(
      "#version 300 es\n" +
      "layout(location=0) in vec4 aUv;\n" +     // u, v(-1..1), strandBias, randSeed
      "layout(location=1) in vec4 aSpan;\n" +   // x0, x1, y0, y1
      "layout(location=2) in vec4 aDepth;\n" +  // z0, z1, halfWidth, twistTurns
      "layout(location=3) in vec4 aMotion;\n" + // waveY, waveZ, freq, speed
      "layout(location=4) in vec2 aMeta;\n" +   // phase, brightness
      "uniform mat4 uView;\n" +
      "uniform mat4 uViewProj;\n" +
      "uniform float uTime;\n" +
      "uniform float uDpr;\n" +
      "uniform float uFocalDist;\n" +
      "uniform float uCamDist;\n" +
      "uniform float uDark;\n" +
      "out float vAlpha;\n" +
      "out float vHeat;\n" +
      "out float vBlur;\n" +
      "void main() {\n" +
      "  float u = aUv.x;\n" +
      "  float v = aUv.y;\n" +
      "  float strandBias = aUv.z;\n" +
      "  float rSeed = aUv.w;\n" +
      "  float t = uTime * aMotion.w + aMeta.x;\n" +
      "  float freq = aMotion.z;\n" +
      "  // Smooth flowing 3D parametric spine\n" +
      "  float x = mix(aSpan.x, aSpan.y, u);\n" +
      "  float y = mix(aSpan.z, aSpan.w, u)\n" +
      "    + sin(u * 3.14159265 * freq + t * 0.85) * aMotion.x\n" +
      "    + cos(u * 3.14159265 * (freq * 1.7) - t * 0.52) * (aMotion.x * 0.34);\n" +
      "  float z = mix(aDepth.x, aDepth.y, u)\n" +
      "    + cos(u * 3.14159265 * (freq * 1.15) + t * 0.72) * aMotion.y\n" +
      "    + sin(u * 3.14159265 * (freq * 2.0) + t * 0.45) * (aMotion.y * 0.25);\n" +
      "  // Helical twist & organic cross-sheet curl create dramatic 3D folds!\n" +
      "  float twistAng = u * aDepth.w * 6.2831853 + t * 0.55 + sin(u * 5.0 - t * 0.4) * 0.85;\n" +
      "  float pinch = 0.42 + 0.58 * sin(u * 3.14159265);\n" +
      "  float widthOff = v * aDepth.z * pinch;\n" +
      "  // Cross-ribbon undulation makes the sheet billow like woven silk\n" +
      "  float billow = sin(v * 2.4 + u * 6.5 - t * 1.1) * 0.28 * pinch;\n" +
      "  vec3 p = vec3(\n" +
      "    x + sin(twistAng) * widthOff * 0.22,\n" +
      "    y + cos(twistAng) * widthOff + billow * 0.5,\n" +
      "    z + sin(twistAng) * widthOff * 0.92 + cos(v * 2.0 + t) * 0.18\n" +
      "  );\n" +
      "  vec4 viewPos = uView * vec4(p, 1.0);\n" +
      "  float dist = max(1.2, -viewPos.z);\n" +
      "  float persp = uCamDist / dist;\n" +
      "  // True per-particle continuous optical Depth of Field!\n" +
      "  // Crisp 1.8px pinpoints at uFocalDist -> wide 24px creamy bokeh discs far away.\n" +
      "  float dof = clamp(abs(dist - uFocalDist) / 3.2, 0.0, 1.0);\n" +
      "  float dof2 = dof * dof;\n" +
      "  float baseSize = mix(1.75, 2.75, rSeed);\n" +
      "  float ptPx = (baseSize + dof2 * 22.0) * persp * uDpr;\n" +
      "  gl_PointSize = clamp(ptPx, 1.35, 34.0);\n" +
      "  // Energy conservation: focused pinpoints shine sharply, blurred bokeh softens smoothly\n" +
      "  float energy = mix(1.0, 0.13, pow(dof, 0.85));\n" +
      "  // Edge-on fold boost + soft ribbon edges (v near +-1 fades smoothly)\n" +
      "  float edgeFade = (1.0 - smoothstep(0.68, 1.0, abs(v))) * sin(clamp(u, 0.0, 1.0) * 3.14159265);\n" +
      "  float travel = 0.55 + 0.45 * sin(u * 9.5 - uTime * 1.15 + aMeta.x + v * 1.2);\n" +
      "  float edgeOn = pow(abs(sin(twistAng)), 1.6);\n" +
      "  float sparkle = 0.65 + 0.35 * sin(uTime * 1.6 + rSeed * 25.0);\n" +
      "  vHeat = clamp(0.25 + edgeOn * 0.55 + travel * 0.35 + (1.0 - dof) * 0.22, 0.0, 1.0);\n" +
      "  vBlur = dof;\n" +
      "  vAlpha = aMeta.y * edgeFade * energy * travel * sparkle * mix(0.68, 1.0, strandBias);\n" +
      "  gl_Position = uViewProj * vec4(p, 1.0);\n" +
      "}\n",
      "#version 300 es\n" +
      "precision highp float;\n" +
      "in float vAlpha;\n" +
      "in float vHeat;\n" +
      "in float vBlur;\n" +
      "out vec4 outColor;\n" +
      "uniform vec3 uFiberDeep;\n" +
      "uniform vec3 uFiberMid;\n" +
      "uniform vec3 uFiberHot;\n" +
      "uniform float uFiberIntensity;\n" +
      "uniform float uDark;\n" +
      "void main() {\n" +
      "  vec2 c = gl_PointCoord - vec2(0.5);\n" +
      "  float r = length(c);\n" +
      "  if (r > 0.5) discard;\n" +
      "  // Crisp pinpoint star when in focus -> soft circular optical bokeh disc when defocused\n" +
      "  float sharpDot = exp(-r * r * 14.0) * (1.0 - smoothstep(0.32, 0.5, r));\n" +
      "  float bokehDisc = (1.0 - smoothstep(0.18, 0.5, r)) * (0.72 + 0.28 * smoothstep(0.10, 0.38, r));\n" +
      "  float mask = mix(sharpDot, bokehDisc, smoothstep(0.08, 0.55, vBlur));\n" +
      "  vec3 col = vHeat < 0.55\n" +
      "    ? mix(uFiberDeep, uFiberMid, vHeat / 0.55)\n" +
      "    : mix(uFiberMid, uFiberHot, (vHeat - 0.55) / 0.45);\n" +
      "  float a = mask * vAlpha * uFiberIntensity;\n" +
      "  if (a < 0.002) discard;\n" +
      "  if (uDark > 0.5) {\n" +
      "    // Additive RGB accumulation builds genuine luminous white-blue caustics at folds\n" +
      "    outColor = vec4(col * a, a);\n" +
      "  } else {\n" +
      "    outColor = vec4(col * a, a);\n" +
      "  }\n" +
      "}\n"
    );

    // 3. Faceted Minotaur shards (MRT: color + per-pixel CoC tied to uFocalDist!)
    var facetProg = makeProgram(
      "#version 300 es\n" +
      "layout(location=0) in vec3 aPos;\n" +
      "layout(location=1) in vec3 aCent;\n" +
      "layout(location=2) in vec3 aNormal;\n" +
      "layout(location=3) in vec4 aShard;\n" +
      "layout(location=4) in vec2 aShade;\n" +
      "uniform mat4 uView;\n" +
      "uniform mat4 uViewProj;\n" +
      "uniform float uTime;\n" +
      "uniform float uMotion;\n" +
      "out vec3 vWorldPos;\n" +
      "out vec3 vNormal;\n" +
      "out vec3 vMeta;\n" +
      "out float vViewZ;\n" +
      SHARD_TRANSFORM_GLSL +
      "void main() {\n" +
      "  vec3 p, n;\n" +
      "  shardTransform(aPos, aCent, aNormal, aShard, uTime, uMotion, p, n);\n" +
      "  vec4 viewPos = uView * vec4(p, 1.0);\n" +
      "  vWorldPos = p;\n" +
      "  vNormal = n;\n" +
      "  vMeta = vec3(aShard.w, aShade.x, aShade.y);\n" +
      "  vViewZ = -viewPos.z;\n" +
      "  gl_Position = uViewProj * vec4(p, 1.0);\n" +
      "}\n",
      "#version 300 es\n" +
      "precision highp float;\n" +
      "in vec3 vWorldPos;\n" +
      "in vec3 vNormal;\n" +
      "in vec3 vMeta;\n" +
      "in float vViewZ;\n" +
      "layout(location=0) out vec4 outColor;\n" +
      "layout(location=1) out vec4 outCoc;\n" +
      "uniform vec3 uEye;\n" +
      "uniform vec3 uKeyLight;\n" +
      "uniform vec3 uRimLight;\n" +
      "uniform vec3 uFillLight;\n" +
      "uniform vec3 uBgColor;\n" +
      "uniform vec3 uShadowColor;\n" +
      "uniform vec3 uMidColor;\n" +
      "uniform vec3 uLitColor;\n" +
      "uniform vec3 uRimColor;\n" +
      "uniform float uOpacity;\n" +
      "uniform float uFocalDist;\n" +
      "uniform float uCamDist;\n" +
      "uniform float uDark;\n" +
      "void main() {\n" +
      "  vec3 N = normalize(vNormal);\n" +
      "  if (!gl_FrontFacing) N = -N;\n" +
      "  vec3 V = normalize(uEye - vWorldPos);\n" +
      "  float accent = vMeta.x;\n" +
      "  float ao = vMeta.y;\n" +
      "  float fade = vMeta.z;\n" +
      "  float ndl = max(0.0, dot(N, uKeyLight));\n" +
      "  float fill = max(0.0, dot(N, uFillLight)) * 0.25;\n" +
      "  float backRim = max(0.0, dot(N, uRimLight));\n" +
      "  vec3 H = normalize(uKeyLight + V);\n" +
      "  float spec = pow(max(0.0, dot(N, H)), 28.0) * (0.28 + accent * 0.36);\n" +
      "  float fresnel = pow(1.0 - max(0.0, dot(N, V)), 2.3);\n" +
      "  float shade = clamp(ndl * 0.96 + fill, 0.0, 1.0) * mix(0.52, 1.0, ao);\n" +
      "  vec3 col = shade < 0.44\n" +
      "    ? mix(uShadowColor, uMidColor, shade / 0.44)\n" +
      "    : mix(uMidColor, uLitColor, (shade - 0.44) / 0.56);\n" +
      "  float rimAmt = clamp(fresnel * (0.42 + accent * 0.65) + backRim * fresnel * 0.58, 0.0, 1.0);\n" +
      "  col = mix(col, uRimColor, rimAmt * (uDark > 0.5 ? 0.66 : 0.44));\n" +
      "  col += (uDark > 0.5 ? vec3(0.78, 0.88, 1.0) : vec3(0.24, 0.38, 0.68)) * spec * (uDark > 0.5 ? 0.46 : 0.14);\n" +
      "  float depthFog = smoothstep(uCamDist + 3.2, uCamDist - 1.2, vViewZ);\n" +
      "  col = mix(uBgColor, col, mix(0.58, 1.0, depthFog));\n" +
      "  float alpha = uOpacity * smoothstep(0.04, 0.58, fade);\n" +
      "  outColor = vec4(col * alpha, alpha);\n" +
      "  // Shared focal plane CoC: sharp when lens is on Minotaur, softens smoothly when racked!\n" +
      "  float coc = clamp((abs(vViewZ - uFocalDist) - 0.55) / 3.4, 0.0, 1.0);\n" +
      "  outCoc = vec4(coc, 1.0, 0.0, 1.0);\n" +
      "}\n"
    );

    // 4. Structural crease ridges moving in lockstep with each shard
    var edgeProg = makeProgram(
      "#version 300 es\n" +
      "layout(location=0) in vec3 aPos;\n" +
      "layout(location=1) in vec3 aCent;\n" +
      "layout(location=2) in vec3 aNormal;\n" +
      "layout(location=3) in vec4 aShard;\n" +
      "layout(location=4) in vec2 aEdge;\n" +
      "uniform mat4 uView;\n" +
      "uniform mat4 uViewProj;\n" +
      "uniform float uTime;\n" +
      "uniform float uMotion;\n" +
      "out vec3 vMeta;\n" +
      "out float vViewZ;\n" +
      SHARD_TRANSFORM_GLSL +
      "void main() {\n" +
      "  vec3 p, n;\n" +
      "  shardTransform(aPos, aCent, aNormal, aShard, uTime, uMotion, p, n);\n" +
      "  vec4 viewPos = uView * vec4(p, 1.0);\n" +
      "  vMeta = vec3(aShard.w, aEdge.x, aEdge.y);\n" +
      "  vViewZ = -viewPos.z;\n" +
      "  vec4 clip = uViewProj * vec4(p, 1.0);\n" +
      "  clip.z -= 0.0026 * clip.w;\n" +
      "  gl_Position = clip;\n" +
      "}\n",
      "#version 300 es\n" +
      "precision highp float;\n" +
      "in vec3 vMeta;\n" +
      "in float vViewZ;\n" +
      "layout(location=0) out vec4 outColor;\n" +
      "layout(location=1) out vec4 outCoc;\n" +
      "uniform vec3 uEdgeBase;\n" +
      "uniform vec3 uEdgeAccent;\n" +
      "uniform float uEdgeOpacity;\n" +
      "uniform float uFocalDist;\n" +
      "uniform float uCamDist;\n" +
      "void main() {\n" +
      "  float depthK = smoothstep(uCamDist + 2.4, uCamDist - 1.2, vViewZ);\n" +
      "  vec3 col = mix(uEdgeBase, uEdgeAccent, clamp(vMeta.x * 0.85 + depthK * 0.25, 0.0, 1.0));\n" +
      "  float a = uEdgeOpacity * vMeta.y * (0.30 + 0.70 * depthK) * vMeta.z;\n" +
      "  if (a < 0.01) discard;\n" +
      "  outColor = vec4(col * a, a);\n" +
      "  float coc = clamp((abs(vViewZ - uFocalDist) - 0.55) / 3.4, 0.0, 1.0);\n" +
      "  outCoc = vec4(coc, 1.0, 0.0, a);\n" +
      "}\n"
    );

    // 5. Minotaur optical CoC bokeh composite pass (blended directly over BG fibers)
    var heroCompProg = makeProgram(
      "#version 300 es\n" +
      "layout(location=0) in vec2 aPos;\n" +
      "out vec2 vUv;\n" +
      "void main() {\n" +
      "  vUv = aPos * 0.5 + 0.5;\n" +
      "  gl_Position = vec4(aPos, 0.0, 1.0);\n" +
      "}\n",
      "#version 300 es\n" +
      "precision highp float;\n" +
      "in vec2 vUv;\n" +
      "out vec4 outColor;\n" +
      "uniform sampler2D uHeroTex;\n" +
      "uniform sampler2D uCocTex;\n" +
      "uniform vec2 uTexel;\n" +
      "uniform float uMaxBlur;\n" +
      "void main() {\n" +
      "  vec4 center = texture(uHeroTex, vUv);\n" +
      "  float cCoc = texture(uCocTex, vUv).r;\n" +
      "  // Early exit where neither center nor nearby radius has Minotaur pixels\n" +
      "  float radius = max(cCoc, 0.05) * uMaxBlur;\n" +
      "  if (cCoc < 0.03 && center.a > 0.99) {\n" +
      "    outColor = center;\n" +
      "    return;\n" +
      "  }\n" +
      "  vec4 acc = center * 1.15;\n" +
      "  float wSum = 1.15;\n" +
      "  float maxNeighborCoc = cCoc;\n" +
      "  for (int i = 0; i < 16; i++) {\n" +
      "    float fi = float(i) + 0.5;\n" +
      "    float r = sqrt(fi / 16.0) * radius;\n" +
      "    float ang = fi * 2.39996323;\n" +
      "    vec2 uv = vUv + vec2(cos(ang), sin(ang)) * r * uTexel;\n" +
      "    vec4 sCol = texture(uHeroTex, uv);\n" +
      "    float sCoc = texture(uCocTex, uv).r;\n" +
      "    if (sCoc > maxNeighborCoc) maxNeighborCoc = sCoc;\n" +
      "    float w = smoothstep(0.02, 0.25, max(cCoc, sCoc)) * (0.4 + 0.6 * sCoc);\n" +
      "    acc += sCol * w;\n" +
      "    wSum += w;\n" +
      "  }\n" +
      "  vec4 col = mix(center, acc / wSum, smoothstep(0.02, 0.20, maxNeighborCoc));\n" +
      "  if (col.a < 0.002) discard;\n" +
      "  outColor = col;\n" +
      "}\n"
    );

    if (!auraProg || !fiberProg || !facetProg || !edgeProg || !heroCompProg) {
      return null;
    }

    // ---- Static GPU geometry buffers --------------------------------------
    var quadVao = gl.createVertexArray();
    gl.bindVertexArray(quadVao);
    var quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    function makeFiberVAO(arr) {
      var vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      var buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
      var stride = 18 * 4;
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 16);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 32);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 48);
      gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, 64);
      return { vao: vao, count: arr.length / 18 };
    }

    var bgFiberBatch = makeFiberVAO(geo.bgPoints);
    var fgFiberBatch = makeFiberVAO(geo.fgPoints);

    // Minotaur shard triangles
    var facetData = new Float32Array(geo.faces.length * 3 * 15);
    var fOff = 0;
    for (var fi = 0; fi < geo.faces.length; fi++) {
      var fc = geo.faces[fi];
      var fn = fc.normal;
      var ct = fc.centroid;
      var verts3 = [geo.vertices[fc.a], geo.vertices[fc.b], geo.vertices[fc.c]];
      for (var k = 0; k < 3; k++) {
        var v = verts3[k];
        facetData[fOff++] = v.x; facetData[fOff++] = v.y; facetData[fOff++] = v.z;
        facetData[fOff++] = ct.x; facetData[fOff++] = ct.y; facetData[fOff++] = ct.z;
        facetData[fOff++] = fn.x; facetData[fOff++] = fn.y; facetData[fOff++] = fn.z;
        facetData[fOff++] = fc.phase; facetData[fOff++] = fc.looseness; facetData[fOff++] = fc.tiltAngle; facetData[fOff++] = fc.accent;
        facetData[fOff++] = v.ao; facetData[fOff++] = v.fade;
      }
    }
    var facetVao = gl.createVertexArray();
    gl.bindVertexArray(facetVao);
    var facetBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, facetBuf);
    gl.bufferData(gl.ARRAY_BUFFER, facetData, gl.STATIC_DRAW);
    var fStride = 15 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, fStride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, fStride, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, fStride, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, fStride, 36);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 2, gl.FLOAT, false, fStride, 52);
    var facetVertCount = geo.faces.length * 3;

    // Per-shard crease ridges
    var edgeFloats = [];
    for (var fe = 0; fe < geo.faces.length; fe++) {
      var ef = geo.faces[fe];
      var ePairs = [[ef.a, ef.b], [ef.b, ef.c], [ef.c, ef.a]];
      for (var ep = 0; ep < 3; ep++) {
        var ew = ef.edgeWeights[ep];
        if (ew < 0.20) continue;
        var va = geo.vertices[ePairs[ep][0]];
        var vb = geo.vertices[ePairs[ep][1]];
        var pairV = [va, vb];
        for (var pv = 0; pv < 2; pv++) {
          var vv = pairV[pv];
          edgeFloats.push(
            vv.x, vv.y, vv.z,
            ef.centroid.x, ef.centroid.y, ef.centroid.z,
            ef.normal.x, ef.normal.y, ef.normal.z,
            ef.phase, ef.looseness, ef.tiltAngle, ef.accent,
            ew, vv.fade
          );
        }
      }
    }
    var edgeArr = new Float32Array(edgeFloats);
    var edgeVao = gl.createVertexArray();
    gl.bindVertexArray(edgeVao);
    var edgeBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, edgeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, edgeArr, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, fStride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, fStride, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, fStride, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, fStride, 36);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 2, gl.FLOAT, false, fStride, 52);
    var edgeVertCount = edgeArr.length / 15;
    gl.bindVertexArray(null);

    // ---- Single Hero MRT FBO (only for Minotaur CoC bokeh!) ---------------
    function makeTexture(w, h) {
      var tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    }

    var heroFbo = null;
    function rebuildHeroFBO(w, h) {
      if (heroFbo) {
        gl.deleteTexture(heroFbo.colTex);
        gl.deleteTexture(heroFbo.cocTex);
        gl.deleteRenderbuffer(heroFbo.depthRb);
        gl.deleteFramebuffer(heroFbo.fbo);
      }
      var fw = Math.max(64, w);
      var fh = Math.max(64, h);
      var fbo = gl.createFramebuffer();
      var colTex = makeTexture(fw, fh);
      var cocTex = makeTexture(fw, fh);
      var depthRb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, fw, fh);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colTex, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, cocTex, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      var ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      heroFbo = { fbo: fbo, colTex: colTex, cocTex: cocTex, depthRb: depthRb, w: fw, h: fh, ok: ok };
    }

    rebuildHeroFBO(256, 256);
    if (!heroFbo || !heroFbo.ok) return null;

    function getUniforms(prog, names) {
      var out = Object.create(null);
      for (var i = 0; i < names.length; i++) {
        out[names[i]] = gl.getUniformLocation(prog, names[i]);
      }
      return out;
    }

    var uAura = getUniforms(auraProg, ["uCenter", "uRadius", "uAuraColor", "uDark"]);
    var uFiber = getUniforms(fiberProg, [
      "uView", "uViewProj", "uTime", "uDpr", "uFocalDist", "uCamDist", "uDark",
      "uFiberDeep", "uFiberMid", "uFiberHot", "uFiberIntensity"
    ]);
    var uFacet = getUniforms(facetProg, [
      "uView", "uViewProj", "uTime", "uMotion", "uEye",
      "uKeyLight", "uRimLight", "uFillLight",
      "uBgColor", "uShadowColor", "uMidColor", "uLitColor", "uRimColor",
      "uOpacity", "uFocalDist", "uCamDist", "uDark"
    ]);
    var uEdge = getUniforms(edgeProg, [
      "uView", "uViewProj", "uTime", "uMotion",
      "uEdgeBase", "uEdgeAccent", "uEdgeOpacity", "uFocalDist", "uCamDist"
    ]);
    var uHeroComp = getUniforms(heroCompProg, [
      "uHeroTex", "uCocTex", "uTexel", "uMaxBlur"
    ]);

    function drawFibers(batch, mats, tVal, focalDist, pal, scale) {
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      if (pal.dark > 0.5) {
        // Pure additive blending builds real luminous caustics where dots stack at folds!
        gl.blendFunc(gl.ONE, gl.ONE);
      } else {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }
      gl.useProgram(fiberProg);
      gl.bindVertexArray(batch.vao);
      gl.uniformMatrix4fv(uFiber.uView, false, mats.view);
      gl.uniformMatrix4fv(uFiber.uViewProj, false, mats.viewProj);
      gl.uniform1f(uFiber.uTime, tVal);
      gl.uniform1f(uFiber.uDpr, dpr);
      gl.uniform1f(uFiber.uFocalDist, focalDist);
      gl.uniform1f(uFiber.uCamDist, mats.camDist);
      gl.uniform1f(uFiber.uDark, pal.dark);
      gl.uniform3fv(uFiber.uFiberDeep, pal.fiberDeep);
      gl.uniform3fv(uFiber.uFiberMid, pal.fiberMid);
      gl.uniform3fv(uFiber.uFiberHot, pal.fiberHot);
      gl.uniform1f(uFiber.uFiberIntensity, pal.fiberIntensity * scale);
      gl.drawArrays(gl.POINTS, 0, batch.count);
    }

    return {
      mode: "webgl2",
      resize: function (w, h, ratio) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
        rebuildHeroFBO(canvas.width, canvas.height);
      },
      render: function (timeSec, yaw, pitch, shiftX, shiftY, focusPlane, pal, reduced) {
        if (!heroFbo || !heroFbo.ok) return;
        var mats = computeCameraMatrices(yaw, pitch, shiftX, shiftY);
        var tVal = reduced ? 0 : timeSec;
        var motion = reduced ? 0.0 : 1.0;

        // ONE shared physical focal plane across background fibers, Minotaur & foreground fibers!
        // focusPlane =  0 -> locked onto Minotaur's face (camDist - 0.55)
        // focusPlane = -1 -> racked deep into background fiber sheets (camDist + 3.85)
        // focusPlane = +1 -> racked close onto foreground fiber sheets (camDist - 4.05)
        var focalDist = (mats.camDist - 0.55) - focusPlane * 3.85;

        var kx = -0.62 + shiftX * 0.75;
        var ky =  0.76 - shiftY * 0.55;
        var kz =  0.64;
        var kLen = Math.hypot(kx, ky, kz) || 1;
        kx /= kLen; ky /= kLen; kz /= kLen;

        var rx =  0.80 - shiftX * 0.35;
        var ry =  0.34;
        var rz = -0.50;
        var rLen = Math.hypot(rx, ry, rz) || 1;
        rx /= rLen; ry /= rLen; rz /= rLen;

        var fx =  0.46;
        var fy = -0.56;
        var fz =  0.68;
        var fLen = Math.hypot(fx, fy, fz) || 1;
        fx /= fLen; fy /= fLen; fz /= fLen;

        // ---- PASS 1: Render Minotaur Shards + Per-Pixel CoC to Hero FBO ----
        gl.bindFramebuffer(gl.FRAMEBUFFER, heroFbo.fbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        gl.viewport(0, 0, heroFbo.w, heroFbo.h);
        gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
        gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
        gl.clearDepth(1.0);
        gl.depthMask(true);
        gl.clear(gl.DEPTH_BUFFER_BIT);

        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(facetProg);
        gl.bindVertexArray(facetVao);
        gl.uniformMatrix4fv(uFacet.uView, false, mats.view);
        gl.uniformMatrix4fv(uFacet.uViewProj, false, mats.viewProj);
        gl.uniform1f(uFacet.uTime, tVal);
        gl.uniform1f(uFacet.uMotion, motion);
        gl.uniform3fv(uFacet.uEye, mats.eye);
        gl.uniform3f(uFacet.uKeyLight, kx, ky, kz);
        gl.uniform3f(uFacet.uRimLight, rx, ry, rz);
        gl.uniform3f(uFacet.uFillLight, fx, fy, fz);
        gl.uniform3fv(uFacet.uBgColor, pal.bgColor);
        gl.uniform3fv(uFacet.uShadowColor, pal.facetShadow);
        gl.uniform3fv(uFacet.uMidColor, pal.facetMid);
        gl.uniform3fv(uFacet.uLitColor, pal.facetLit);
        gl.uniform3fv(uFacet.uRimColor, pal.rimAccent);
        gl.uniform1f(uFacet.uOpacity, pal.facetOpacity);
        gl.uniform1f(uFacet.uFocalDist, focalDist);
        gl.uniform1f(uFacet.uCamDist, mats.camDist);
        gl.uniform1f(uFacet.uDark, pal.dark);
        gl.drawArrays(gl.TRIANGLES, 0, facetVertCount);

        gl.disable(gl.CULL_FACE);
        gl.depthMask(false);
        gl.useProgram(edgeProg);
        gl.bindVertexArray(edgeVao);
        gl.uniformMatrix4fv(uEdge.uView, false, mats.view);
        gl.uniformMatrix4fv(uEdge.uViewProj, false, mats.viewProj);
        gl.uniform1f(uEdge.uTime, tVal);
        gl.uniform1f(uEdge.uMotion, motion);
        gl.uniform3fv(uEdge.uEdgeBase, pal.edgeBase);
        gl.uniform3fv(uEdge.uEdgeAccent, pal.edgeAccent);
        gl.uniform1f(uEdge.uEdgeOpacity, pal.edgeOpacity);
        gl.uniform1f(uEdge.uFocalDist, focalDist);
        gl.uniform1f(uEdge.uCamDist, mats.camDist);
        gl.drawArrays(gl.LINES, 0, edgeVertCount);

        // ---- PASS 2: Draw Directly to Screen (Aura -> BG Fibers -> DoF Minotaur -> FG Fibers)
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        // 2a. Subtle atmospheric glow behind the Minotaur
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(auraProg);
        gl.bindVertexArray(quadVao);
        gl.uniform2f(uAura.uCenter, mats.ndcOffX - shiftX * 0.02, mats.ndcOffY - shiftY * 0.02);
        gl.uniform2f(uAura.uRadius, 0.72 / Math.max(0.75, mats.aspect * 0.66), 0.88);
        gl.uniform3fv(uAura.uAuraColor, pal.auraColor);
        gl.uniform1f(uAura.uDark, pal.dark);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // 2b. Deep background point-cloud Ghost Fibers (strictly behind Minotaur)
        drawFibers(bgFiberBatch, mats, tVal, focalDist, pal, 1.0);

        // 2c. Composite Minotaur with shared-focal-plane optical CoC bokeh
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(heroCompProg);
        gl.bindVertexArray(quadVao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, heroFbo.colTex);
        gl.uniform1i(uHeroComp.uHeroTex, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, heroFbo.cocTex);
        gl.uniform1i(uHeroComp.uCocTex, 1);
        gl.uniform2f(uHeroComp.uTexel, 1.0 / canvas.width, 1.0 / canvas.height);
        gl.uniform1f(uHeroComp.uMaxBlur, 15.0 * dpr);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // 2d. Close foreground point-cloud Ghost Fibers (strictly in front of Minotaur)
        drawFibers(fgFiberBatch, mats, tVal, focalDist, pal, 0.92);

        gl.bindVertexArray(null);
      }
    };
  }

  // ---- Pure Canvas 2D fallback (if WebGL2 is unavailable) -----------------
  function createCanvas2DRenderer() {
    var ctx = canvas.getContext("2d");
    if (!ctx) return null;

    function to255(rgb) {
      return [Math.round(rgb[0] * 255), Math.round(rgb[1] * 255), Math.round(rgb[2] * 255)];
    }
    function mix(a, b, t) {
      var k = t < 0 ? 0 : t > 1 ? 1 : t;
      return Math.round(a[0] + (b[0] - a[0]) * k) + "," +
             Math.round(a[1] + (b[1] - a[1]) * k) + "," +
             Math.round(a[2] + (b[2] - a[2]) * k);
    }

    return {
      mode: "2d-fallback",
      resize: function (w, h, ratio) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      },
      render: function (timeSec, yaw, pitch, shiftX, shiftY, _focus, pal, reduced) {
        ctx.clearRect(0, 0, width, height);
        var mats = computeCameraMatrices(yaw, pitch, shiftX, shiftY);
        var m = mats.viewProj;
        var mv = mats.view;
        var breath = reduced ? 0 : Math.sin(timeSec * 0.52) * 0.016;

        function project(x, y, z) {
          var cx = m[0] * x + m[4] * y + m[8]  * z + m[12];
          var cy = m[1] * x + m[5] * y + m[9]  * z + m[13];
          var cw = m[3] * x + m[7] * y + m[11] * z + m[15];
          var vz = -(mv[2] * x + mv[6] * y + mv[10] * z + mv[14]);
          if (cw < 0.2) return null;
          return {
            sx: (cx / cw * 0.5 + 0.5) * width,
            sy: (0.5 - cy / cw * 0.5) * height,
            z: vz
          };
        }

        var shRgb = to255(pal.facetShadow);
        var midRgb = to255(pal.facetMid);
        var litRgb = to255(pal.facetLit);
        var edgeRgb = to255(pal.edgeAccent);

        var kx = -0.62 + shiftX * 0.75, ky = 0.76 - shiftY * 0.55, kz = 0.64;
        var kl = Math.hypot(kx, ky, kz) || 1;
        kx /= kl; ky /= kl; kz /= kl;

        var drawFaces = [];
        for (var fi = 0; fi < geo.faces.length; fi++) {
          var fc = geo.faces[fi];
          var lift = reduced ? 0 : (0.008 + 0.024 * fc.looseness) * (0.5 + 0.5 * Math.sin(timeSec * 0.72 + fc.phase));
          var va = geo.vertices[fc.a], vb = geo.vertices[fc.b], vc = geo.vertices[fc.c];
          var pa = project(va.x + fc.normal.x * lift, va.y + fc.normal.y * lift + breath, va.z + fc.normal.z * lift);
          var pb = project(vb.x + fc.normal.x * lift, vb.y + fc.normal.y * lift + breath, vb.z + fc.normal.z * lift);
          var pc = project(vc.x + fc.normal.x * lift, vc.y + fc.normal.y * lift + breath, vc.z + fc.normal.z * lift);
          if (!pa || !pb || !pc) continue;
          var area2 = (pb.sx - pa.sx) * (pc.sy - pa.sy) - (pb.sy - pa.sy) * (pc.sx - pa.sx);
          if (area2 >= 0) continue;
          var ndl = Math.max(0, fc.normal.x * kx + fc.normal.y * ky + fc.normal.z * kz);
          var ao = (va.ao + vb.ao + vc.ao) / 3;
          var fade = (va.fade + vb.fade + vc.fade) / 3;
          drawFaces.push({
            pa: pa, pb: pb, pc: pc,
            z: (pa.z + pb.z + pc.z) / 3,
            shade: Math.min(1, ndl * ao),
            fade: fade
          });
        }
        drawFaces.sort(function (a, b) { return b.z - a.z; });

        for (var df = 0; df < drawFaces.length; df++) {
          var item = drawFaces[df];
          var col = item.shade < 0.44
            ? mix(shRgb, midRgb, item.shade / 0.44)
            : mix(midRgb, litRgb, (item.shade - 0.44) / 0.56);
          ctx.beginPath();
          ctx.moveTo(item.pa.sx, item.pa.sy);
          ctx.lineTo(item.pb.sx, item.pb.sy);
          ctx.lineTo(item.pc.sx, item.pc.sy);
          ctx.closePath();
          ctx.fillStyle = "rgba(" + col + "," + (pal.facetOpacity * item.fade).toFixed(3) + ")";
          ctx.fill();
          ctx.strokeStyle = "rgba(" + edgeRgb.join(",") + "," + (pal.edgeOpacity * 0.35 * item.fade).toFixed(3) + ")";
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      }
    };
  }

  var renderer = createWebGL2Renderer() || createCanvas2DRenderer();
  if (!renderer) return;

  canvas.setAttribute("data-minotaur-renderer", renderer.mode);

  var palette = readPalette();

  function resize() {
    width = window.innerWidth || 1280;
    height = window.innerHeight || 800;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.resize(width, height, dpr);
  }

  resize();
  snapCameraToRest();

  var rafId = 0;
  var lastTs = 0;
  var lastDrawTs = 0;
  var startTs = 0;

  function drawAt(timeSec) {
    var reduced = isReduced();
    var idleYaw = reduced ? 0 : Math.sin(timeSec * 0.28) * 0.025;
    var idlePitch = reduced ? 0 : Math.cos(timeSec * 0.21) * 0.011;
    renderer.render(
      timeSec,
      cam.yaw + idleYaw,
      cam.pitch + idlePitch,
      cam.shiftX,
      cam.shiftY,
      reduced ? 0 : cam.focus,
      palette,
      reduced
    );
  }

  function step(ts) {
    rafId = 0;
    if (document.hidden || isReduced()) return;

    if (!startTs) {
      startTs = ts;
      lastTs = ts;
    }

    var activeWindow = cam.lastInputTs && (ts - cam.lastInputTs) < 1600;
    var springMoving =
      Math.abs(cam.yawV) > 0.001 ||
      Math.abs(cam.pitchV) > 0.001 ||
      Math.abs(cam.shiftXV) > 0.0015 ||
      Math.abs(cam.shiftYV) > 0.0015 ||
      Math.abs(cam.focusV) > 0.002;
    var minInterval = (activeWindow || springMoving) ? 0 : 25;
    if (minInterval && lastDrawTs && (ts - lastDrawTs) < minInterval) {
      rafId = requestAnimationFrame(step);
      return;
    }

    var dt = Math.min(0.05, Math.max(0.004, (ts - lastTs) / 1000));
    lastTs = ts;
    lastDrawTs = ts;

    var stiffness = 14;
    var damping = 7.4;
    cam.yawV += ((cam.targetYaw - cam.yaw) * stiffness - cam.yawV * damping) * dt;
    cam.yaw += cam.yawV * dt;
    cam.pitchV += ((cam.targetPitch - cam.pitch) * stiffness - cam.pitchV * damping) * dt;
    cam.pitch += cam.pitchV * dt;
    cam.shiftXV += ((cam.targetShiftX - cam.shiftX) * stiffness - cam.shiftXV * damping) * dt;
    cam.shiftX += cam.shiftXV * dt;
    cam.shiftYV += ((cam.targetShiftY - cam.shiftY) * stiffness - cam.shiftYV * damping) * dt;
    cam.shiftY += cam.shiftYV * dt;
    cam.focusV += ((cam.targetFocus - cam.focus) * 10 - cam.focusV * 6.4) * dt;
    cam.focus += cam.focusV * dt;

    drawAt((ts - startTs) / 1000);
    rafId = requestAnimationFrame(step);
  }

  function startOrDrawStatic() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    palette = readPalette();
    if (isReduced()) {
      snapCameraToRest();
      drawAt(0);
      return;
    }
    if (!document.hidden) {
      lastTs = 0;
      lastDrawTs = 0;
      rafId = requestAnimationFrame(step);
    }
  }

  window.addEventListener("resize", function () {
    resize();
    resetCameraToRest();
    if (isReduced()) {
      snapCameraToRest();
      drawAt(0);
    }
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
  if (darkMQ && darkMQ.addEventListener) {
    darkMQ.addEventListener("change", function () {
      palette = readPalette();
      if (isReduced()) drawAt(0);
    });
  }

  if (typeof MutationObserver === "function") {
    new MutationObserver(function () {
      palette = readPalette();
      if (isReduced()) drawAt(0);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }

  startOrDrawStatic();
})();
