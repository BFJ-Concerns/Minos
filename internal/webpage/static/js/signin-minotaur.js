// Procedural 3D faceted Minotaur in dots, facets and flowing ghost-fiber
// ribbons for the Minos sign-in screen.
//
// Renders via WebGL2 with hardware depth-buffer occlusion, directional
// three-point + royal-blue Fresnel rim lighting, depth-attenuated stipple
// particles and camera-aligned 3D ghost-fiber ribbons across foreground,
// midground and deep background planes. Falls back cleanly to a depth-sorted
// shaded Canvas 2D projection if WebGL2 is unavailable.
//
// Zero external dependencies, strict same-origin CSP compliant. Stops
// completely when the tab is hidden and renders one finished volumetric still
// under prefers-reduced-motion: reduce.
(function () {
  "use strict";

  var canvas = document.querySelector("[data-minotaur-canvas]");
  if (!canvas) return;

  // ---- Easy-to-find figure placement (fractions of viewport width/height) --
  // Adjust desktop { x, y } to move where the Minotaur stands on laptops and
  // wider screens; portrait { x, y } frames the head above the card on phones.
  // The sign-in card's own offset lives in static/css/motion.css under
  // --signin-card-offset-x / --signin-card-offset-y.
  var FIGURE_POSITION = {
    desktop:  { x: 0.245, y: 0.45 },
    portrait: { x: 0.50,  y: 0.22 }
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

  // ---- Theme palettes (royal blue strictly for rim light & crest accents) --
  function readPalette() {
    if (isDark()) {
      return {
        dark: 1.0,
        bgColor:      [0.043, 0.051, 0.071], // #0b0d12
        facetShadow:  [0.055, 0.075, 0.125],
        facetMid:     [0.145, 0.195, 0.305],
        facetLit:     [0.365, 0.495, 0.745],
        rimAccent:    [0.360, 0.575, 1.000], // royal blue rim (#5c93ff)
        edgeBase:     [0.520, 0.620, 0.800],
        edgeAccent:   [0.490, 0.675, 1.000],
        dotBase:      [0.740, 0.820, 0.950],
        dotAccent:    [0.510, 0.695, 1.000],
        ribbonBase:   [0.430, 0.535, 0.730],
        ribbonAccent: [0.365, 0.585, 1.000],
        auraColor:    [0.130, 0.215, 0.420],
        facetOpacity: 0.89,
        edgeOpacity:  0.58,
        dotOpacity:   0.94,
        ribbonOpacity: 0.58
      };
    }
    return {
      dark: 0.0,
      bgColor:      [0.969, 0.973, 0.984], // #f7f8fb
      facetShadow:  [0.410, 0.475, 0.615], // rich cool architectural slate shadow
      facetMid:     [0.715, 0.765, 0.855],
      facetLit:     [0.955, 0.968, 0.992], // crisp light-catching planes
      rimAccent:    [0.125, 0.275, 0.765], // royal blue (#2046c3)
      edgeBase:     [0.245, 0.310, 0.445],
      edgeAccent:   [0.120, 0.265, 0.750],
      dotBase:      [0.185, 0.245, 0.380],
      dotAccent:    [0.120, 0.265, 0.750],
      ribbonBase:   [0.340, 0.415, 0.565],
      ribbonAccent: [0.145, 0.310, 0.820],
      auraColor:    [0.790, 0.840, 0.935],
      facetOpacity: 0.86,
      edgeOpacity:  0.50,
      dotOpacity:   0.85,
      ribbonOpacity: 0.48
    };
  }

  // ---- Deterministic PRNG for reproducible stipples & ambient fibers -------
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var rand = mulberry32(0x4D494E53);

  // ---- High-relief 3D sculptural Minotaur geometry -------------------------
  function buildSceneGeometry() {
    var vertices = [];
    var faces = [];
    var edgesMap = Object.create(null);
    var edges = [];

    function addV(x, y, z, accent, ao, fade) {
      var idx = vertices.length;
      vertices.push({
        x: x, y: y, z: z,
        accent: accent || 0,
        ao: ao !== undefined ? ao : 1.0,
        fade: fade !== undefined ? fade : 1.0
      });
      return idx;
    }

    function addEdge(a, b, weight) {
      var lo = a < b ? a : b;
      var hi = a < b ? b : a;
      var key = lo + ":" + hi;
      if (!edgesMap[key]) {
        edgesMap[key] = true;
        edges.push({ a: lo, b: hi, weight: weight || 1 });
      }
    }

    function addTri(a, b, c, accent, edgeWeight) {
      faces.push({ a: a, b: b, c: c, accent: accent || 0 });
      addEdge(a, b, edgeWeight);
      addEdge(b, c, edgeWeight);
      addEdge(c, a, edgeWeight);
    }

    // Centerline spine with bold forward-projecting brow & muzzle relief
    var C = {
      occiput:      addV(0,  0.55, -1.08, 0.15, 0.55, 0.72),
      crownBack:    addV(0,  1.12, -0.78, 0.25, 0.72, 0.90),
      crownTop:     addV(0,  1.32,  0.02, 0.62, 0.98, 1.00),
      forehead:     addV(0,  1.00,  0.76, 0.72, 1.00, 1.00),
      browMid:      addV(0,  0.60,  1.12, 0.94, 1.00, 1.00), // fierce overhanging brow
      noseRoot:     addV(0,  0.34,  1.04, 0.68, 0.80, 1.00),
      noseBridge:   addV(0,  0.02,  1.26, 0.78, 0.96, 1.00),
      snoutTop:     addV(0, -0.34,  1.46, 0.82, 1.00, 1.00), // projecting angular muzzle
      snoutFront:   addV(0, -0.68,  1.40, 0.62, 0.90, 1.00),
      upperLip:     addV(0, -0.88,  1.14, 0.40, 0.65, 1.00),
      chin:         addV(0, -1.08,  0.94, 0.36, 0.62, 1.00),
      throat:       addV(0, -1.42,  0.36, 0.18, 0.45, 0.88),
      sternum:      addV(0, -1.96,  0.48, 0.14, 0.62, 0.52),
      chestBase:    addV(0, -2.28,  0.22, 0.08, 0.45, 0.14)
    };

    var hornSpinePoints = [[], []];
    var browRibbonSeeds = [[], []];
    var cheekRibbonSeeds = [[], []];
    var shoulderRibbonSeeds = [[], []];

    function buildHalf(sign, sideIdx) {
      var S = {
        crownSide:    addV(sign * 0.56,  1.22,  0.14, 0.68, 0.95, 1.00),
        crownRear:    addV(sign * 0.68,  0.86, -0.68, 0.25, 0.65, 0.88),
        skullBack:    addV(sign * 0.64,  0.18, -0.88, 0.18, 0.52, 0.72),
        templeHigh:   addV(sign * 0.88,  0.94,  0.34, 0.80, 0.94, 1.00),
        browInner:    addV(sign * 0.34,  0.68,  1.08, 0.92, 0.98, 1.00),
        browOuter:    addV(sign * 0.80,  0.64,  0.76, 0.95, 0.98, 1.00),
        // Deeply recessed orbital socket for strong light/shadow contrast at rest
        eyeInner:     addV(sign * 0.26,  0.40,  0.66, 0.22, 0.34, 1.00),
        eyeDeep:      addV(sign * 0.44,  0.44,  0.56, 0.32, 0.28, 1.00),
        eyeOuter:     addV(sign * 0.64,  0.42,  0.52, 0.35, 0.42, 1.00),
        cheekHigh:    addV(sign * 0.88,  0.20,  0.56, 0.74, 0.92, 1.00),
        cheekSide:    addV(sign * 0.94, -0.06,  0.10, 0.48, 0.76, 0.96),
        cheekLow:     addV(sign * 0.72, -0.22,  0.72, 0.56, 0.82, 1.00),
        jawCorner:    addV(sign * 0.70, -0.64,  0.14, 0.40, 0.64, 0.94),
        noseSide:     addV(sign * 0.36,  0.00,  1.08, 0.62, 0.88, 1.00),
        snoutFlare:   addV(sign * 0.50, -0.36,  1.18, 0.66, 0.92, 1.00),
        nostril:      addV(sign * 0.52, -0.68,  1.12, 0.52, 0.72, 1.00),
        muzzleSide:   addV(sign * 0.42, -0.88,  0.92, 0.38, 0.66, 1.00),
        chinSide:     addV(sign * 0.32, -1.04,  0.78, 0.34, 0.60, 1.00),
        neckFront:    addV(sign * 0.54, -1.32,  0.14, 0.22, 0.56, 0.85),
        neckBack:     addV(sign * 0.78, -0.96, -0.56, 0.20, 0.48, 0.70),
        trapCrest:    addV(sign * 1.12, -1.36, -0.34, 0.42, 0.78, 0.76),
        collar:       addV(sign * 0.88, -1.76,  0.34, 0.26, 0.70, 0.56),
        shoulderTip:  addV(sign * 1.72, -1.78, -0.22, 0.50, 0.82, 0.46),
        chestEdge:    addV(sign * 1.44, -2.22,  0.06, 0.16, 0.52, 0.14),
        // Swept angular ear projecting back & out below horn root
        earRootTop:   addV(sign * 0.86,  0.54,  0.02, 0.48, 0.78, 1.00),
        earRootBot:   addV(sign * 0.82,  0.28, -0.02, 0.38, 0.68, 1.00),
        earRidge:     addV(sign * 1.32,  0.46, -0.26, 0.62, 0.88, 0.96),
        earTip:       addV(sign * 1.66,  0.28, -0.50, 0.72, 0.92, 0.92),
        earLower:     addV(sign * 1.24,  0.20, -0.20, 0.38, 0.62, 0.94)
      };

      function tri(a, b, c, accent, w) {
        if (sign > 0) addTri(a, b, c, accent, w);
        else addTri(a, c, b, accent, w);
      }

      // Cranium, forehead & rear skull enclosure (so 3/4 view is solid from any side)
      tri(C.crownTop, C.forehead, S.crownSide, 0.58, 1.0);
      tri(C.crownBack, C.crownTop, S.crownSide, 0.34, 0.8);
      tri(C.crownBack, S.crownSide, S.crownRear, 0.24, 0.7);
      tri(C.occiput, C.crownBack, S.crownRear, 0.18, 0.6);
      tri(C.occiput, S.crownRear, S.skullBack, 0.16, 0.6);
      tri(C.forehead, S.browInner, S.crownSide, 0.70, 1.05);
      tri(S.crownSide, S.browInner, S.templeHigh, 0.76, 1.05);
      tri(S.crownSide, S.templeHigh, S.crownRear, 0.40, 0.8);
      tri(S.templeHigh, S.earRootTop, S.crownRear, 0.34, 0.75);
      tri(S.crownRear, S.earRootTop, S.skullBack, 0.24, 0.7);

      // Overhanging brow ridge & deeply recessed orbital planes
      tri(C.forehead, C.browMid, S.browInner, 0.86, 1.15);
      tri(S.browInner, S.browOuter, S.templeHigh, 0.90, 1.15);
      tri(C.browMid, S.eyeInner, S.browInner, 0.40, 0.95);
      tri(S.browInner, S.eyeInner, S.eyeDeep, 0.24, 0.85);
      tri(S.browInner, S.eyeDeep, S.browOuter, 0.36, 1.05);
      tri(S.browOuter, S.eyeDeep, S.eyeOuter, 0.28, 0.9);
      tri(S.browOuter, S.eyeOuter, S.cheekHigh, 0.62, 1.0);
      tri(S.browOuter, S.cheekHigh, S.templeHigh, 0.66, 0.95);

      // Sculpted nasal bridge, flared cheeks & angular muzzle
      tri(C.browMid, C.noseRoot, S.eyeInner, 0.66, 1.0);
      tri(C.noseRoot, C.noseBridge, S.eyeInner, 0.68, 0.95);
      tri(C.noseBridge, S.noseSide, S.eyeInner, 0.62, 0.9);
      tri(S.eyeInner, S.noseSide, S.eyeDeep, 0.30, 0.8);
      tri(S.eyeDeep, S.noseSide, S.eyeOuter, 0.34, 0.8);
      tri(S.eyeOuter, S.noseSide, S.cheekHigh, 0.56, 0.95);
      tri(S.noseSide, S.cheekLow, S.cheekHigh, 0.58, 0.95);
      tri(S.cheekHigh, S.cheekLow, S.cheekSide, 0.52, 0.9);
      tri(S.cheekHigh, S.cheekSide, S.earRootBot, 0.42, 0.8);
      tri(S.cheekHigh, S.earRootBot, S.earRootTop, 0.40, 0.8);
      tri(S.templeHigh, S.cheekHigh, S.earRootTop, 0.42, 0.8);

      tri(C.noseBridge, C.snoutTop, S.noseSide, 0.76, 1.05);
      tri(C.snoutTop, S.snoutFlare, S.noseSide, 0.72, 1.0);
      tri(S.noseSide, S.snoutFlare, S.cheekLow, 0.58, 0.9);
      tri(C.snoutTop, C.snoutFront, S.snoutFlare, 0.72, 1.05);
      tri(C.snoutFront, S.nostril, S.snoutFlare, 0.58, 1.0);
      tri(S.snoutFlare, S.nostril, S.cheekLow, 0.50, 0.9);

      // Lower muzzle, chin & carved jaw return
      tri(C.snoutFront, C.upperLip, S.nostril, 0.44, 0.9);
      tri(C.upperLip, S.muzzleSide, S.nostril, 0.40, 0.85);
      tri(S.nostril, S.muzzleSide, S.cheekLow, 0.44, 0.85);
      tri(C.upperLip, C.chin, S.muzzleSide, 0.38, 0.9);
      tri(C.chin, S.chinSide, S.muzzleSide, 0.38, 0.9);
      tri(S.muzzleSide, S.chinSide, S.jawCorner, 0.38, 0.85);
      tri(S.muzzleSide, S.jawCorner, S.cheekLow, 0.44, 0.85);
      tri(S.cheekLow, S.jawCorner, S.cheekSide, 0.46, 0.85);
      tri(S.cheekSide, S.jawCorner, S.earRootBot, 0.34, 0.75);

      // Swept sculpted ear (front & back faces so 3/4 view never leaks)
      tri(S.earRootTop, S.earRootBot, S.earRidge, 0.54, 0.95);
      tri(S.earRootTop, S.earRidge, S.earTip, 0.68, 1.05);
      tri(S.earRidge, S.earLower, S.earTip, 0.50, 0.95);
      tri(S.earRootBot, S.earLower, S.earRidge, 0.38, 0.85);
      // Back side of ear
      tri(S.earRootTop, S.earTip, S.earRidge, 0.32, 0.7);
      tri(S.earRootTop, S.earRidge, S.earRootBot, 0.26, 0.65);
      tri(S.earRidge, S.earTip, S.earLower, 0.28, 0.65);

      // Muscular bull neck, trapezius & broad architectural shoulders
      tri(C.chin, C.throat, S.chinSide, 0.24, 0.7);
      tri(C.throat, S.neckFront, S.chinSide, 0.22, 0.7);
      tri(S.chinSide, S.neckFront, S.jawCorner, 0.26, 0.75);
      tri(S.jawCorner, S.neckFront, S.trapCrest, 0.34, 0.8);
      tri(S.jawCorner, S.trapCrest, S.neckBack, 0.26, 0.7);
      tri(S.jawCorner, S.neckBack, S.earRootBot, 0.24, 0.65);
      tri(S.earRootBot, S.neckBack, S.skullBack, 0.20, 0.6);
      tri(C.throat, C.sternum, S.collar, 0.24, 0.75);
      tri(C.throat, S.collar, S.neckFront, 0.26, 0.75);
      tri(S.neckFront, S.collar, S.shoulderTip, 0.38, 0.85);
      tri(S.neckFront, S.shoulderTip, S.trapCrest, 0.44, 0.9);
      tri(C.sternum, S.chestEdge, S.collar, 0.16, 0.6);
      tri(C.sternum, C.chestBase, S.chestEdge, 0.12, 0.55);
      tri(S.collar, S.chestEdge, S.shoulderTip, 0.26, 0.7);

      browRibbonSeeds[sideIdx] = [
        vertices[C.browMid],
        vertices[S.browInner],
        vertices[S.browOuter],
        vertices[S.templeHigh]
      ];
      cheekRibbonSeeds[sideIdx] = [
        vertices[C.snoutTop],
        vertices[S.noseSide],
        vertices[S.cheekHigh],
        vertices[S.cheekSide]
      ];
      shoulderRibbonSeeds[sideIdx] = [
        vertices[S.neckFront],
        vertices[S.trapCrest],
        vertices[S.shoulderTip]
      ];

      // Monumental sweeping 3D faceted horn — curving bold & forward in Z!
      // Forward sweep (+Z from 0.12 to 1.24) creates dramatic foreshortening
      // and unmistakable depth separation between near and far horns.
      var spine = [
        { x: 0.64, y: 1.00, z: 0.12, r: 0.32 },
        { x: 1.02, y: 0.98, z: 0.22, r: 0.285 },
        { x: 1.46, y: 1.02, z: 0.38, r: 0.245 },
        { x: 1.88, y: 1.18, z: 0.58, r: 0.205 },
        { x: 2.20, y: 1.46, z: 0.80, r: 0.165 },
        { x: 2.34, y: 1.80, z: 1.00, r: 0.125 },
        { x: 2.24, y: 2.12, z: 1.14, r: 0.085 },
        { x: 1.98, y: 2.36, z: 1.22, r: 0.048 },
        { x: 1.72, y: 2.48, z: 1.24, r: 0.022 }
      ];
      var apex = addV(sign * 1.50, 2.54, 1.22, 1.0, 1.0, 1.0);
      var sides = 6;
      var rings = [];

      for (var i = 0; i < spine.length; i++) {
        var curr = spine[i];
        var prev = spine[Math.max(0, i - 1)];
        var next = spine[Math.min(spine.length - 1, i + 1)];
        var tx = (next.x - prev.x) * sign;
        var ty = next.y - prev.y;
        var tz = next.z - prev.z;
        var tLen = Math.hypot(tx, ty, tz) || 1;
        tx /= tLen; ty /= tLen; tz /= tLen;

        // Orthonormal frame around horn tangent
        var upX = 0, upY = 0, upZ = 1;
        var nx = ty * upZ - tz * upY;
        var ny = tz * upX - tx * upZ;
        var nz = tx * upY - ty * upX;
        var nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen; ny /= nLen; nz /= nLen;

        var bx = ty * nz - tz * ny;
        var by = tz * nx - tx * nz;
        var bz = tx * ny - ty * nx;

        var ring = [];
        var twist = i * 0.15 * sign;
        var accent = 0.60 + (i / spine.length) * 0.40;
        var ao = 0.86 + (i / spine.length) * 0.14;
        for (var j = 0; j < sides; j++) {
          var ang = (j / sides) * Math.PI * 2 + twist;
          var ca = Math.cos(ang);
          var sa = Math.sin(ang);
          // Carved angular ridge profile so light splits crisply across horn planes
          var rMod = curr.r * (j % 2 === 0 ? 1.12 : 0.90);
          var vx = sign * curr.x + (nx * ca + bx * sa) * rMod;
          var vy = curr.y + (ny * ca + by * sa) * rMod;
          var vz = curr.z + (nz * ca + bz * sa) * rMod;
          ring.push(addV(vx, vy, vz, accent, ao, 1.0));
        }
        rings.push(ring);
        hornSpinePoints[sideIdx].push({
          x: sign * curr.x,
          y: curr.y,
          z: curr.z,
          r: curr.r
        });
      }
      hornSpinePoints[sideIdx].push({
        x: sign * 1.50,
        y: 2.54,
        z: 1.22,
        r: 0.01
      });

      for (var ri = 0; ri < rings.length - 1; ri++) {
        var r0 = rings[ri];
        var r1 = rings[ri + 1];
        var segAccent = 0.64 + (ri / rings.length) * 0.36;
        for (var s = 0; s < sides; s++) {
          var sn = (s + 1) % sides;
          tri(r0[s], r1[s], r1[sn], segAccent, 1.05);
          tri(r0[s], r1[sn], r0[sn], segAccent * 0.94, 0.95);
        }
      }
      var lastRing = rings[rings.length - 1];
      for (var k = 0; k < sides; k++) {
        var kn = (k + 1) % sides;
        tri(lastRing[k], apex, lastRing[kn], 1.0, 1.1);
      }
    }

    buildHalf(1, 0);
    buildHalf(-1, 1);

    // Precompute outward face normals and sample surface stipples lifted slightly
    // along the normal so front stipples sit crisply on facets while rear ones
    // are naturally hidden by the depth buffer.
    var faceNormals = new Array(faces.length);
    var stipples = [];

    for (var fi = 0; fi < faces.length; fi++) {
      var f = faces[fi];
      var va = vertices[f.a];
      var vb = vertices[f.b];
      var vc = vertices[f.c];
      var abx = vb.x - va.x, aby = vb.y - va.y, abz = vb.z - va.z;
      var acx = vc.x - va.x, acy = vc.y - va.y, acz = vc.z - va.z;
      var nx = aby * acz - abz * acy;
      var ny = abz * acx - abx * acz;
      var nz = abx * acy - aby * acx;
      var area2 = Math.hypot(nx, ny, nz) || 1;
      nx /= area2; ny /= area2; nz /= area2;
      faceNormals[fi] = { x: nx, y: ny, z: nz };

      var area = 0.5 * area2;
      var count = Math.max(1, Math.min(6, Math.round(area * 13 + f.accent * 1.5)));
      for (var d = 0; d < count; d++) {
        var u = rand();
        var v = rand();
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        var w = 1 - u - v;
        var lift = 0.018 + rand() * 0.025;
        stipples.push({
          x: va.x * w + vb.x * u + vc.x * v + nx * lift,
          y: va.y * w + vb.y * u + vc.y * v + ny * lift,
          z: va.z * w + vb.z * u + vc.z * v + nz * lift,
          accent: f.accent,
          fade: va.fade * w + vb.fade * u + vc.fade * v,
          size: 1.5 + rand() * 2.1,
          phase: rand() * Math.PI * 2,
          layer: 0 // surface
        });
      }
    }

    // Structural vertex constellation dots (crisper highlights at facet junctions)
    for (var vi = 0; vi < vertices.length; vi++) {
      var vv = vertices[vi];
      stipples.push({
        x: vv.x * 1.006,
        y: vv.y * 1.006,
        z: vv.z + 0.014,
        accent: Math.min(1, vv.accent + 0.15),
        fade: vv.fade,
        size: 2.4 + vv.accent * 1.8,
        phase: rand() * Math.PI * 2,
        layer: 0
      });
    }

    // Deep background spatial particles (z in [-5.8, -1.8]) + foreground bokeh
    // motes (z in [+1.7, +3.4]) for unmistakable multi-plane parallax
    var fieldDots = [];
    for (var bd = 0; bd < 130; bd++) {
      fieldDots.push({
        x: (rand() - 0.5) * 14.5,
        y: (rand() - 0.5) * 8.4,
        z: -5.6 + rand() * 3.8,
        accent: rand() < 0.30 ? 0.85 : 0.18,
        fade: 0.45 + rand() * 0.45,
        size: 1.8 + rand() * 2.4,
        phase: rand() * Math.PI * 2,
        layer: -1 // deep background
      });
    }
    for (var fd = 0; fd < 42; fd++) {
      fieldDots.push({
        x: (rand() - 0.5) * 8.8,
        y: (rand() - 0.5) * 5.2,
        z: 1.75 + rand() * 1.65,
        accent: rand() < 0.38 ? 0.92 : 0.25,
        fade: 0.52 + rand() * 0.40,
        size: 2.2 + rand() * 3.2,
        phase: rand() * Math.PI * 2,
        layer: 1 // near foreground
      });
    }

    // ---- 3D Ghost-Fiber Ribbons (deep background, contour, foreground) -----
    var ribbons = [];

    function pushRibbon(pts, opts) {
      // Subdivide control polyline with Catmull-Rom so 3D ribbons are silky smooth
      var smooth = [];
      var segs = opts.subdiv || 3;
      for (var i = 0; i < pts.length - 1; i++) {
        var p0 = pts[Math.max(0, i - 1)];
        var p1 = pts[i];
        var p2 = pts[i + 1];
        var p3 = pts[Math.min(pts.length - 1, i + 2)];
        var steps = (i === pts.length - 2) ? segs : segs - 1;
        for (var s = 0; s <= steps; s++) {
          var t = s / segs;
          var t2 = t * t;
          var t3 = t2 * t;
          var x = 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
          var y = 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
          var z = 0.5 * ((2 * p1.z) + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
          smooth.push({ x: x, y: y, z: z });
        }
      }
      ribbons.push({
        pts: smooth,
        accent: opts.accent,
        width: opts.width,
        alpha: opts.alpha,
        phase: rand() * Math.PI * 2,
        speed: opts.speed,
        amp: opts.amp,
        swayPow: opts.swayPow !== undefined ? opts.swayPow : 1.0,
        kind: opts.kind
      });
    }

    // 1. Horn contour ribbons spiralling around the horns and peeling into space
    for (var side = 0; side < 2; side++) {
      var sign = side === 0 ? 1 : -1;
      var hs = hornSpinePoints[side];
      for (var strand = 0; strand < 5; strand++) {
        var pts = [];
        var radialAng = (strand / 5) * Math.PI * 2 + side * 0.5;
        var offsetScale = 1.08 + (strand % 3) * 0.24;
        for (var p = 0; p < hs.length; p++) {
          var hp = hs[p];
          var spread = hp.r * offsetScale + 0.04;
          pts.push({
            x: hp.x + Math.cos(radialAng + p * 0.34) * spread * 0.72,
            y: hp.y + Math.sin(radialAng + p * 0.34) * spread * 0.72,
            z: hp.z + Math.cos(radialAng + p * 0.24) * spread * 0.75
          });
        }
        var tip = pts[pts.length - 1];
        // Right-side horn tails reach calmly across the canvas behind the sign-in card
        var reachBoost = sign > 0 ? 1.45 : 1.0;
        var tailDirX = sign * (0.36 + strand * 0.14) * reachBoost;
        var tailDirY = 0.16 + (strand - 2) * 0.14;
        var tailDirZ = -0.34 - strand * 0.12;
        for (var t = 1; t <= 7; t++) {
          var frac = t / 7;
          pts.push({
            x: tip.x + tailDirX * t * 0.42 + sign * Math.sin(frac * Math.PI) * 0.32,
            y: tip.y + tailDirY * t * 0.28 - frac * frac * 0.45,
            z: tip.z + tailDirZ * t * 0.32
          });
        }
        pushRibbon(pts, {
          accent: strand < 3 ? 0.94 : 0.45,
          width: 0.022 + (strand % 3) * 0.011,
          alpha: 0.78,
          speed: 0.48 + rand() * 0.26,
          amp: 0.05 + rand() * 0.03,
          swayPow: 1.4,
          kind: "contour"
        });
      }

      // 2. Brow & cheekbone contour fibers sweeping outward in 3D depth
      var brow = browRibbonSeeds[side];
      for (var bIdx = 0; bIdx < 3; bIdx++) {
        var bPts = [];
        for (var k2 = 0; k2 < brow.length; k2++) {
          bPts.push({
            x: brow[k2].x,
            y: brow[k2].y - bIdx * 0.18,
            z: brow[k2].z + 0.07
          });
        }
        var lastB = bPts[bPts.length - 1];
        var bReach = sign > 0 ? 1.65 : 1.0;
        for (var bt = 1; bt <= 7; bt++) {
          var bf = bt / 7;
          bPts.push({
            x: lastB.x + sign * bt * 0.48 * bReach,
            y: lastB.y - bf * 0.48 + Math.sin(bf * Math.PI * 1.4 + bIdx) * 0.24,
            z: lastB.z - bt * 0.36
          });
        }
        pushRibbon(bPts, {
          accent: bIdx === 0 ? 0.80 : 0.36,
          width: 0.020 + (2 - bIdx) * 0.008,
          alpha: 0.66,
          speed: 0.38 + rand() * 0.22,
          amp: 0.055 + rand() * 0.03,
          swayPow: 1.35,
          kind: "contour"
        });
      }

      // 3. Cheek & shoulder ribbons grounding lower volume into surrounding space
      var ch = cheekRibbonSeeds[side];
      for (var cIdx = 0; cIdx < 2; cIdx++) {
        var cPts = [];
        for (var ck = 0; ck < ch.length; ck++) {
          cPts.push({ x: ch[ck].x, y: ch[ck].y - cIdx * 0.22, z: ch[ck].z + 0.06 });
        }
        var lastC = cPts[cPts.length - 1];
        var cReach = sign > 0 ? 1.55 : 1.0;
        for (var ct = 1; ct <= 6; ct++) {
          var cf = ct / 6;
          cPts.push({
            x: lastC.x + sign * ct * 0.44 * cReach,
            y: lastC.y - cf * 0.52 + Math.cos(cf * Math.PI + cIdx) * 0.18,
            z: lastC.z - ct * 0.32
          });
        }
        pushRibbon(cPts, {
          accent: cIdx === 0 ? 0.65 : 0.28,
          width: 0.018 + (1 - cIdx) * 0.007,
          alpha: 0.56,
          speed: 0.34 + rand() * 0.20,
          amp: 0.05 + rand() * 0.025,
          swayPow: 1.35,
          kind: "contour"
        });
      }

      var sh = shoulderRibbonSeeds[side];
      for (var sIdx = 0; sIdx < 3; sIdx++) {
        var sPts = [];
        for (var sk = 0; sk < sh.length; sk++) {
          sPts.push({
            x: sh[sk].x,
            y: sh[sk].y - sIdx * 0.18,
            z: sh[sk].z + 0.04 - sIdx * 0.12
          });
        }
        var lastS = sPts[sPts.length - 1];
        var sReach = sign > 0 ? 1.55 : 1.0;
        for (var st = 1; st <= 6; st++) {
          var sf = st / 6;
          sPts.push({
            x: lastS.x + sign * st * 0.46 * sReach,
            y: lastS.y - sf * 0.50 - sIdx * 0.08,
            z: lastS.z - st * 0.28
          });
        }
        pushRibbon(sPts, {
          accent: sIdx === 0 ? 0.56 : 0.22,
          width: 0.020 + (2 - sIdx) * 0.008,
          alpha: 0.52,
          speed: 0.32 + rand() * 0.20,
          amp: 0.055 + rand() * 0.025,
          swayPow: 1.3,
          kind: "contour"
        });
      }
    }

    // 4. Deep background ghost-fiber ribbons spanning the full viewport (z in [-5.2, -1.7])
    for (var ai = 0; ai < 20; ai++) {
      var aPts = [];
      var yBase = -3.4 + (ai / 19) * 6.8 + (rand() - 0.5) * 0.35;
      var zBase = -5.0 + (ai % 6) * 0.62;
      var arch = (rand() - 0.5) * 1.4;
      var xSpan = 7.2 + rand() * 2.4;
      for (var seg = 0; seg <= 9; seg++) {
        var uSeg = seg / 9;
        var xPos = (uSeg - 0.42) * 2 * xSpan;
        var curveY = yBase + Math.sin(uSeg * Math.PI * 1.5 + ai * 0.7) * 0.62 + arch * (uSeg - 0.5);
        var curveZ = zBase + Math.cos(uSeg * Math.PI * 1.15 + ai * 0.5) * 0.65;
        aPts.push({ x: xPos, y: curveY, z: curveZ });
      }
      pushRibbon(aPts, {
        accent: ai % 4 === 0 ? 0.72 : 0.20,
        width: 0.024 + (ai % 3) * 0.012,
        alpha: 0.42,
        speed: 0.24 + rand() * 0.18,
        amp: 0.09 + rand() * 0.05,
        swayPow: 0.45,
        kind: "background"
      });
    }

    // 5. Delicate near-foreground ghost-fiber threads (z in [+1.7, +3.0])
    // These sweep across the bust with strong motion parallax as the cursor moves.
    for (var fi2 = 0; fi2 < 6; fi2++) {
      var fPts = [];
      var fyBase = -2.2 + (fi2 / 5) * 4.4 + (rand() - 0.5) * 0.35;
      var fzBase = 1.75 + (fi2 % 3) * 0.45;
      var fArch = (rand() - 0.5) * 0.9;
      var fxSpan = 5.4 + rand() * 1.6;
      for (var fseg = 0; fseg <= 8; fseg++) {
        var fu = fseg / 8;
        fPts.push({
          x: (fu - 0.44) * 2 * fxSpan,
          y: fyBase + Math.sin(fu * Math.PI * 1.4 + fi2 * 1.1) * 0.48 + fArch * (fu - 0.5),
          z: fzBase + Math.cos(fu * Math.PI + fi2 * 0.7) * 0.32
        });
      }
      pushRibbon(fPts, {
        accent: fi2 % 2 === 0 ? 0.85 : 0.28,
        width: 0.022 + (fi2 % 2) * 0.014,
        alpha: 0.34,
        speed: 0.30 + rand() * 0.16,
        amp: 0.065 + rand() * 0.035,
        swayPow: 0.5,
        kind: "foreground"
      });
    }

    return {
      vertices: vertices,
      faces: faces,
      faceNormals: faceNormals,
      edges: edges,
      stipples: stipples,
      fieldDots: fieldDots,
      ribbons: ribbons
    };
  }

  var geo = buildSceneGeometry();

  // ---- Camera & spring state ----------------------------------------------
  var width = 0;
  var height = 0;
  var dpr = 1;

  function restingPose() {
    // Three-quarter sculptural resting stance reveals snout relief, overhanging
    // brow, recessed eye sockets and forward-sweeping horn foreshortening at rest.
    var portrait = width < 720;
    return {
      yaw:   portrait ? 0.19 : 0.28,
      pitch: portrait ? -0.04 : -0.05
    };
  }

  var cam = {
    yaw: 0.31, yawV: 0, targetYaw: 0.31,
    pitch: -0.055, pitchV: 0, targetPitch: -0.055,
    shiftX: 0, shiftXV: 0, targetShiftX: 0,
    shiftY: 0, shiftYV: 0, targetShiftY: 0,
    pointerActive: 0,
    targetActive: 0,
    lastInputTs: 0
  };

  function resetCameraToRest() {
    var rest = restingPose();
    cam.targetYaw = rest.yaw;
    cam.targetPitch = rest.pitch;
    cam.targetShiftX = 0;
    cam.targetShiftY = 0;
    cam.targetActive = 0;
  }

  function snapCameraToRest() {
    var rest = restingPose();
    cam.yaw = cam.targetYaw = rest.yaw;
    cam.pitch = cam.targetPitch = rest.pitch;
    cam.shiftX = cam.targetShiftX = 0;
    cam.shiftY = cam.targetShiftY = 0;
    cam.yawV = cam.pitchV = cam.shiftXV = cam.shiftYV = 0;
    cam.pointerActive = cam.targetActive = 0;
  }

  function updatePointer(clientX, clientY, active) {
    if (!width || !height) return;
    var nx = (clientX / width) * 2 - 1;
    var ny = (clientY / height) * 2 - 1;
    var rest = restingPose();
    // Genuine 3D camera orbit + lateral parallax translation around the sculpture
    cam.targetYaw = rest.yaw + nx * 0.44;     // ~25 deg smooth orbit swing
    cam.targetPitch = rest.pitch - ny * 0.25; // ~14 deg tilt
    cam.targetShiftX = nx * 0.72;             // true spatial camera translation
    cam.targetShiftY = -ny * 0.42;
    cam.targetActive = active ? 1 : 0;
    cam.lastInputTs = performance.now();
  }

  if (!isCoarse()) {
    window.addEventListener("pointermove", function (e) {
      updatePointer(e.clientX, e.clientY, true);
    }, { passive: true });
    window.addEventListener("pointerleave", resetCameraToRest, { passive: true });
  } else {
    window.addEventListener("touchmove", function (e) {
      if (e.touches && e.touches.length === 1 && !e.target.closest(".auth-card")) {
        updatePointer(e.touches[0].clientX, e.touches[0].clientY, true);
      }
    }, { passive: true });
    window.addEventListener("touchend", resetCameraToRest, { passive: true });
  }

  // ---- Minimal 4x4 matrix math (column-major for WebGL2) ------------------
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
    // Asymmetric frustum principal-point shift places the 3D sculpture at
    // FIGURE_POSITION without distorting perspective or tilting the horizon!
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

    var fovRad = 38 * Math.PI / 180;
    var tanHalf = Math.tan(fovRad * 0.5);

    // Distance fits both sweeping horns cleanly inside the viewport while
    // keeping the entire face clear of the centred sign-in card at 1280x800,
    // 1024x640 and 390x844 phone widths.
    var camDist;
    if (portrait) {
      var horizFit = 2.95 / Math.max(0.08, tanHalf * aspect);
      camDist = Math.max(11.2, horizFit);
    } else {
      // Smoothly step back on narrower laptops (1024px) where the centred card
      // leaves a narrower left margin, and fit the horn span on any aspect ratio.
      var laptopT = Math.max(0, Math.min(1, (1280 - width) / 280));
      var baseDist = 10.6 + laptopT * 2.2;
      var leftSpanNeed = 2.75 / Math.max(0.14, tanHalf * aspect * (anchor.x * 2));
      camDist = Math.max(baseDist, leftSpanNeed);
    }

    var proj = mat4Perspective(fovRad, aspect, 0.5, 48.0, ndcOffX, ndcOffY);

    // Orbit camera around sculpture origin (0, 0.20, 0) + lateral parallax shift
    var targetY = 0.20;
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
      0.12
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

  // ---- WebGL2 Renderer ----------------------------------------------------
  function createWebGL2Renderer() {
    var gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      depth: true,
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

    // 1. Spatial backdrop aura quad (static volumetric depth behind the bust)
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
      "precision mediump float;\n" +
      "in vec2 vUv;\n" +
      "out vec4 outColor;\n" +
      "uniform vec3 uAuraColor;\n" +
      "uniform float uDark;\n" +
      "void main() {\n" +
      "  float d = length(vUv);\n" +
      "  float falloff = exp(-d * d * 2.6) * smoothstep(1.0, 0.08, d);\n" +
      "  float a = falloff * (uDark > 0.5 ? 0.34 : 0.42);\n" +
      "  outColor = vec4(uAuraColor * a, a);\n" +
      "}\n"
    );

    // 2. Sculpted flat-faceted Minotaur bust (Z-buffered solid with 3-point + Fresnel rim)
    var facetProg = makeProgram(
      "#version 300 es\n" +
      "layout(location=0) in vec3 aPos;\n" +
      "layout(location=1) in vec3 aNormal;\n" +
      "layout(location=2) in vec3 aMeta;\n" + // accent, ao, fade
      "uniform mat4 uView;\n" +
      "uniform mat4 uViewProj;\n" +
      "uniform float uBreath;\n" +
      "out vec3 vWorldPos;\n" +
      "out vec3 vNormal;\n" +
      "out vec3 vMeta;\n" +
      "out float vViewZ;\n" +
      "void main() {\n" +
      "  vec3 p = vec3(aPos.x, aPos.y + uBreath, aPos.z);\n" +
      "  vec4 viewPos = uView * vec4(p, 1.0);\n" +
      "  vWorldPos = p;\n" +
      "  vNormal = aNormal;\n" +
      "  vMeta = aMeta;\n" +
      "  vViewZ = -viewPos.z;\n" +
      "  gl_Position = uViewProj * vec4(p, 1.0);\n" +
      "}\n",
      "#version 300 es\n" +
      "precision mediump float;\n" +
      "in vec3 vWorldPos;\n" +
      "in vec3 vNormal;\n" +
      "in vec3 vMeta;\n" +
      "in float vViewZ;\n" +
      "out vec4 outColor;\n" +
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
      "  float fill = max(0.0, dot(N, uFillLight)) * 0.28;\n" +
      "  float backRim = max(0.0, dot(N, uRimLight));\n" +
      "  vec3 H = normalize(uKeyLight + V);\n" +
      "  float spec = pow(max(0.0, dot(N, H)), 24.0) * (0.28 + accent * 0.34);\n" +
      "  float fresnel = pow(1.0 - max(0.0, dot(N, V)), 2.25);\n" +
      "  float shade = clamp(ndl * 0.92 + fill, 0.0, 1.0) * mix(0.42, 1.0, ao);\n" +
      "  vec3 col = shade < 0.45\n" +
      "    ? mix(uShadowColor, uMidColor, shade / 0.45)\n" +
      "    : mix(uMidColor, uLitColor, (shade - 0.45) / 0.55);\n" +
      "  float rimAmt = clamp(fresnel * (0.45 + accent * 0.65) + backRim * fresnel * 0.55, 0.0, 1.0);\n" +
      "  col = mix(col, uRimColor, rimAmt * (uDark > 0.5 ? 0.68 : 0.46));\n" +
      "  col += (uDark > 0.5 ? vec3(0.75, 0.86, 1.0) : vec3(0.25, 0.38, 0.68)) * spec * (uDark > 0.5 ? 0.45 : 0.12);\n" +
      "  float depthFog = smoothstep(uCamDist + 2.2, uCamDist - 1.4, vViewZ);\n" +
      "  col = mix(uBgColor, col, mix(0.50, 1.0, depthFog));\n" +
      "  float alpha = uOpacity * smoothstep(0.05, 0.65, fade);\n" +
      "  outColor = vec4(col * alpha, alpha);\n" +
      "}\n"
    );

    // 3. Depth-tested crisp facet ridge wireframe (front-side ridges only)
    var edgeProg = makeProgram(
      "#version 300 es\n" +
      "layout(location=0) in vec3 aPos;\n" +
      "layout(location=1) in vec2 aMeta;\n" + // accent, fade
      "uniform mat4 uView;\n" +
      "uniform mat4 uViewProj;\n" +
      "uniform float uBreath;\n" +
      "out vec2 vMeta;\n" +
      "out float vViewZ;\n" +
      "void main() {\n" +
      "  vec3 p = vec3(aPos.x, aPos.y + uBreath, aPos.z);\n" +
      "  vec4 viewPos = uView * vec4(p, 1.0);\n" +
      "  vMeta = aMeta;\n" +
      "  vViewZ = -viewPos.z;\n" +
      "  vec4 clip = uViewProj * vec4(p, 1.0);\n" +
      "  clip.z -= 0.0028 * clip.w;\n" + // gentle depth bias prevents z-fighting on lit crests
      "  gl_Position = clip;\n" +
      "}\n",
      "#version 300 es\n" +
      "precision mediump float;\n" +
      "in vec2 vMeta;\n" +
      "in float vViewZ;\n" +
      "out vec4 outColor;\n" +
      "uniform vec3 uEdgeBase;\n" +
      "uniform vec3 uEdgeAccent;\n" +
      "uniform float uEdgeOpacity;\n" +
      "uniform float uCamDist;\n" +
      "void main() {\n" +
      "  float depthK = smoothstep(uCamDist + 1.8, uCamDist - 1.5, vViewZ);\n" +
      "  vec3 col = mix(uEdgeBase, uEdgeAccent, clamp(vMeta.x * 0.85 + depthK * 0.25, 0.0, 1.0));\n" +
      "  float a = uEdgeOpacity * (0.28 + 0.72 * depthK) * (0.45 + 0.55 * vMeta.x) * vMeta.y;\n" +
      "  outColor = vec4(col * a, a);\n" +
      "}\n"
    );

    // 4. Perspective-scaled depth-of-field stipple & spatial bokeh dots
    var dotProg = makeProgram(
      "#version 300 es\n" +
      "layout(location=0) in vec3 aPos;\n" +
      "layout(location=1) in vec4 aMeta;\n" + // accent, fade, size, phase
      "layout(location=2) in float aLayer;\n" + // -1 bg, 0 surface, +1 fg
      "uniform mat4 uView;\n" +
      "uniform mat4 uViewProj;\n" +
      "uniform float uTime;\n" +
      "uniform float uBreath;\n" +
      "uniform float uDpr;\n" +
      "uniform float uCamDist;\n" +
      "out vec2 vTone;\n" + // accent, alpha
      "out float vSoft;\n" +
      "void main() {\n" +
      "  vec3 p = aPos;\n" +
      "  if (abs(aLayer) < 0.5) {\n" +
      "    p.y += uBreath;\n" +
      "  } else {\n" +
      "    float drift = aLayer > 0.5 ? 0.10 : 0.16;\n" +
      "    p.x += sin(uTime * 0.22 + aMeta.w) * drift;\n" +
      "    p.y += cos(uTime * 0.18 + aMeta.w) * drift * 0.75;\n" +
      "  }\n" +
      "  vec4 viewPos = uView * vec4(p, 1.0);\n" +
      "  float dist = max(1.2, -viewPos.z);\n" +
      "  float focalOffset = abs(dist - uCamDist);\n" +
      "  float dofBlur = clamp(focalOffset * 0.28, 0.0, 1.0);\n" +
      "  float persp = uCamDist / dist;\n" +
      "  float wave = 0.88 + 0.12 * sin(uTime * 0.85 + aMeta.w);\n" +
      "  gl_PointSize = clamp(aMeta.z * persp * (1.0 + dofBlur * 0.95) * uDpr, 1.5, 22.0);\n" +
      "  float depthFade = smoothstep(uCamDist + 6.5, uCamDist - 1.2, dist);\n" +
      "  float layerScale = abs(aLayer) < 0.5 ? 1.0 : (aLayer > 0.5 ? 0.58 : 0.44);\n" +
      "  vTone = vec2(aMeta.x, aMeta.y * depthFade * wave * layerScale * (1.0 - dofBlur * 0.35));\n" +
      "  vSoft = mix(0.24, 0.48, dofBlur);\n" +
      "  vec4 clip = uViewProj * vec4(p, 1.0);\n" +
      "  if (abs(aLayer) < 0.5) clip.z -= 0.0036 * clip.w;\n" +
      "  gl_Position = clip;\n" +
      "}\n",
      "#version 300 es\n" +
      "precision mediump float;\n" +
      "in vec2 vTone;\n" +
      "in float vSoft;\n" +
      "out vec4 outColor;\n" +
      "uniform vec3 uDotBase;\n" +
      "uniform vec3 uDotAccent;\n" +
      "uniform float uDotOpacity;\n" +
      "void main() {\n" +
      "  vec2 c = gl_PointCoord - vec2(0.5);\n" +
      "  float r = length(c);\n" +
      "  if (r > 0.5) discard;\n" +
      "  float mask = 1.0 - smoothstep(0.5 - vSoft, 0.5, r);\n" +
      "  vec3 col = mix(uDotBase, uDotAccent, vTone.x * 0.88);\n" +
      "  float a = mask * vTone.y * uDotOpacity;\n" +
      "  outColor = vec4(col * a, a);\n" +
      "}\n"
    );

    // 5. Camera-facing 3D silky ghost-fiber ribbons (GPU-animated, depth-tested!)
    var ribbonProg = makeProgram(
      "#version 300 es\n" +
      "layout(location=0) in vec3 aPos;\n" +
      "layout(location=1) in vec3 aTangent;\n" +
      "layout(location=2) in vec4 aRibbon;\n" + // u, side(-1/+1), halfWidth, swayMask
      "layout(location=3) in vec4 aStyle;\n" +  // accent, alpha, phase, speed
      "layout(location=4) in float aAmp;\n" +
      "uniform mat4 uView;\n" +
      "uniform mat4 uViewProj;\n" +
      "uniform vec3 uEye;\n" +
      "uniform float uTime;\n" +
      "uniform float uCamDist;\n" +
      "out vec2 vUv;\n" +      // u, side
      "out vec2 vStyle;\n" +   // accent, alpha
      "out float vSoft;\n" +
      "void main() {\n" +
      "  float u = aRibbon.x;\n" +
      "  float side = aRibbon.y;\n" +
      "  float halfW = aRibbon.z;\n" +
      "  float swayMask = aRibbon.w;\n" +
      "  float phase = aStyle.z;\n" +
      "  float speed = aStyle.w;\n" +
      "  vec3 p = aPos;\n" +
      "  p.y += sin(uTime * speed + phase + u * 4.2) * aAmp * swayMask;\n" +
      "  p.z += cos(uTime * speed * 0.78 + phase + u * 3.1) * aAmp * 0.85 * swayMask;\n" +
      "  vec3 viewDir = normalize(uEye - p);\n" +
      "  vec3 tang = normalize(aTangent);\n" +
      "  vec3 perp = normalize(cross(viewDir, tang));\n" +
      "  float taper = sin(clamp(u, 0.0, 1.0) * 3.14159265);\n" +
      "  vec4 viewPos = uView * vec4(p, 1.0);\n" +
      "  float dist = max(1.2, -viewPos.z);\n" +
      "  float dof = clamp(abs(dist - uCamDist) * 0.24, 0.0, 1.0);\n" +
      "  float widthScale = (0.35 + 0.65 * taper) * (1.0 + dof * 1.15);\n" +
      "  vec3 worldPos = p + perp * (side * halfW * widthScale);\n" +
      "  float depthFade = smoothstep(uCamDist + 6.8, uCamDist - 1.5, dist);\n" +
      "  vUv = vec2(u, side);\n" +
      "  vStyle = vec2(aStyle.x, aStyle.y * taper * depthFade * (1.0 - dof * 0.32));\n" +
      "  vSoft = mix(4.6, 2.2, dof);\n" +
      "  gl_Position = uViewProj * vec4(worldPos, 1.0);\n" +
      "}\n",
      "#version 300 es\n" +
      "precision mediump float;\n" +
      "in vec2 vUv;\n" +
      "in vec2 vStyle;\n" +
      "in float vSoft;\n" +
      "out vec4 outColor;\n" +
      "uniform vec3 uRibbonBase;\n" +
      "uniform vec3 uRibbonAccent;\n" +
      "uniform float uRibbonOpacity;\n" +
      "void main() {\n" +
      "  float crossProfile = exp(-vUv.y * vUv.y * vSoft) * (1.0 - smoothstep(0.75, 1.0, abs(vUv.y)));\n" +
      "  vec3 col = mix(uRibbonBase, uRibbonAccent, vStyle.x);\n" +
      "  float a = crossProfile * vStyle.y * uRibbonOpacity;\n" +
      "  if (a < 0.004) discard;\n" +
      "  outColor = vec4(col * a, a);\n" +
      "}\n"
    );

    if (!auraProg || !facetProg || !edgeProg || !dotProg || !ribbonProg) {
      return null;
    }

    // ---- Build static GPU buffers once ------------------------------------
    // Aura fullscreen quad
    var auraVao = gl.createVertexArray();
    gl.bindVertexArray(auraVao);
    var auraBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, auraBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Non-indexed flat-faceted bust triangles
    var facetData = new Float32Array(geo.faces.length * 3 * 9);
    var fOff = 0;
    for (var fi = 0; fi < geo.faces.length; fi++) {
      var fc = geo.faces[fi];
      var fn = geo.faceNormals[fi];
      var triVerts = [geo.vertices[fc.a], geo.vertices[fc.b], geo.vertices[fc.c]];
      for (var k = 0; k < 3; k++) {
        var v = triVerts[k];
        facetData[fOff++] = v.x;
        facetData[fOff++] = v.y;
        facetData[fOff++] = v.z;
        facetData[fOff++] = fn.x;
        facetData[fOff++] = fn.y;
        facetData[fOff++] = fn.z;
        facetData[fOff++] = fc.accent;
        facetData[fOff++] = v.ao;
        facetData[fOff++] = v.fade;
      }
    }
    var facetVao = gl.createVertexArray();
    gl.bindVertexArray(facetVao);
    var facetBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, facetBuf);
    gl.bufferData(gl.ARRAY_BUFFER, facetData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 36, 24);
    var facetVertCount = geo.faces.length * 3;

    // Edge ridge lines
    var edgeData = new Float32Array(geo.edges.length * 2 * 5);
    var eOff = 0;
    for (var ei = 0; ei < geo.edges.length; ei++) {
      var ed = geo.edges[ei];
      var ea = geo.vertices[ed.a];
      var eb = geo.vertices[ed.b];
      edgeData[eOff++] = ea.x; edgeData[eOff++] = ea.y; edgeData[eOff++] = ea.z;
      edgeData[eOff++] = ea.accent; edgeData[eOff++] = ea.fade;
      edgeData[eOff++] = eb.x; edgeData[eOff++] = eb.y; edgeData[eOff++] = eb.z;
      edgeData[eOff++] = eb.accent; edgeData[eOff++] = eb.fade;
    }
    var edgeVao = gl.createVertexArray();
    gl.bindVertexArray(edgeVao);
    var edgeBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, edgeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, edgeData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
    var edgeVertCount = geo.edges.length * 2;

    // Combined stipple + spatial field dots
    var allDots = geo.fieldDots.concat(geo.stipples);
    var dotData = new Float32Array(allDots.length * 8);
    var dOff = 0;
    for (var di = 0; di < allDots.length; di++) {
      var dt = allDots[di];
      dotData[dOff++] = dt.x;
      dotData[dOff++] = dt.y;
      dotData[dOff++] = dt.z;
      dotData[dOff++] = dt.accent;
      dotData[dOff++] = dt.fade;
      dotData[dOff++] = dt.size;
      dotData[dOff++] = dt.phase;
      dotData[dOff++] = dt.layer;
    }
    var dotVao = gl.createVertexArray();
    gl.bindVertexArray(dotVao);
    var dotBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, dotBuf);
    gl.bufferData(gl.ARRAY_BUFFER, dotData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 32, 28);
    var dotVertCount = allDots.length;

    // 3D Ghost-Fiber ribbon triangle list (all ribbons packed into one draw call!)
    var ribbonFloats = [];
    for (var ri = 0; ri < geo.ribbons.length; ri++) {
      var rb = geo.ribbons[ri];
      var pts = rb.pts;
      var n = pts.length;
      if (n < 2) continue;

      var verts = [];
      for (var pi = 0; pi < n; pi++) {
        var u = pi / (n - 1);
        var prev = pts[Math.max(0, pi - 1)];
        var next = pts[Math.min(n - 1, pi + 1)];
        var tx = next.x - prev.x;
        var ty = next.y - prev.y;
        var tz = next.z - prev.z;
        var tLen = Math.hypot(tx, ty, tz) || 1;
        tx /= tLen; ty /= tLen; tz /= tLen;
        var swayMask = rb.kind === "contour"
          ? Math.pow(u, rb.swayPow)
          : (0.45 + 0.55 * Math.sin(u * Math.PI));
        verts.push({
          x: pts[pi].x, y: pts[pi].y, z: pts[pi].z,
          tx: tx, ty: ty, tz: tz,
          u: u, sway: swayMask
        });
      }

      function pushRibbonVert(v, side) {
        ribbonFloats.push(
          v.x, v.y, v.z,
          v.tx, v.ty, v.tz,
          v.u, side, rb.width, v.sway,
          rb.accent, rb.alpha, rb.phase, rb.speed,
          rb.amp
        );
      }

      for (var si = 0; si < n - 1; si++) {
        var v0 = verts[si];
        var v1 = verts[si + 1];
        // Two triangles per ribbon quad segment
        pushRibbonVert(v0, -1);
        pushRibbonVert(v0,  1);
        pushRibbonVert(v1,  1);
        pushRibbonVert(v0, -1);
        pushRibbonVert(v1,  1);
        pushRibbonVert(v1, -1);
      }
    }
    var ribbonArr = new Float32Array(ribbonFloats);
    var ribbonVao = gl.createVertexArray();
    gl.bindVertexArray(ribbonVao);
    var ribbonBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, ribbonBuf);
    gl.bufferData(gl.ARRAY_BUFFER, ribbonArr, gl.STATIC_DRAW);
    var rStride = 15 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, rStride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, rStride, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, rStride, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, rStride, 40);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, rStride, 56);
    var ribbonVertCount = ribbonArr.length / 15;
    gl.bindVertexArray(null);

    // Cache uniform locations once
    function getUniforms(prog, names) {
      var out = Object.create(null);
      for (var i = 0; i < names.length; i++) {
        out[names[i]] = gl.getUniformLocation(prog, names[i]);
      }
      return out;
    }

    var uAura = getUniforms(auraProg, ["uCenter", "uRadius", "uAuraColor", "uDark"]);
    var uFacet = getUniforms(facetProg, [
      "uView", "uViewProj", "uBreath", "uEye",
      "uKeyLight", "uRimLight", "uFillLight",
      "uBgColor", "uShadowColor", "uMidColor", "uLitColor", "uRimColor",
      "uOpacity", "uCamDist", "uDark"
    ]);
    var uEdge = getUniforms(edgeProg, [
      "uView", "uViewProj", "uBreath", "uEdgeBase", "uEdgeAccent", "uEdgeOpacity", "uCamDist"
    ]);
    var uDot = getUniforms(dotProg, [
      "uView", "uViewProj", "uTime", "uBreath", "uDpr", "uCamDist",
      "uDotBase", "uDotAccent", "uDotOpacity"
    ]);
    var uRibbon = getUniforms(ribbonProg, [
      "uView", "uViewProj", "uEye", "uTime", "uCamDist",
      "uRibbonBase", "uRibbonAccent", "uRibbonOpacity"
    ]);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // premultiplied alpha

    return {
      mode: "webgl2",
      resize: function (w, h, ratio) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
        gl.viewport(0, 0, canvas.width, canvas.height);
      },
      render: function (timeSec, yaw, pitch, shiftX, shiftY, pal, reduced) {
        var mats = computeCameraMatrices(yaw, pitch, shiftX, shiftY);
        var breath = reduced ? 0 : Math.sin(timeSec * 0.62) * 0.022;

        // Three-point directional lighting shifts gently as the cursor orbits
        var kx = -0.64 + shiftX * 0.65;
        var ky =  0.74 - shiftY * 0.45;
        var kz =  0.66;
        var kLen = Math.hypot(kx, ky, kz) || 1;
        kx /= kLen; ky /= kLen; kz /= kLen;

        var rx =  0.78 - shiftX * 0.35;
        var ry =  0.34;
        var rz = -0.52;
        var rLen = Math.hypot(rx, ry, rz) || 1;
        rx /= rLen; ry /= rLen; rz /= rLen;

        var fx =  0.48;
        var fy = -0.58;
        var fz =  0.65;
        var fLen = Math.hypot(fx, fy, fz) || 1;
        fx /= fLen; fy /= fLen; fz /= fLen;

        gl.clearColor(0, 0, 0, 0);
        gl.clearDepth(1.0);
        gl.depthMask(true);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

        // Pass 1: Quiet spatial depth wash anchored behind the bust (static, no pulse)
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.useProgram(auraProg);
        gl.bindVertexArray(auraVao);
        gl.uniform2f(uAura.uCenter, mats.ndcOffX - shiftX * 0.03, mats.ndcOffY - shiftY * 0.03);
        gl.uniform2f(uAura.uRadius, 0.72 / Math.max(0.75, mats.aspect * 0.68), 0.88);
        gl.uniform3fv(uAura.uAuraColor, pal.auraColor);
        gl.uniform1f(uAura.uDark, pal.dark);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // Pass 2: Solid depth-writing sculptural Minotaur facets
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(true);
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
        gl.useProgram(facetProg);
        gl.bindVertexArray(facetVao);
        gl.uniformMatrix4fv(uFacet.uView, false, mats.view);
        gl.uniformMatrix4fv(uFacet.uViewProj, false, mats.viewProj);
        gl.uniform1f(uFacet.uBreath, breath);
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
        gl.uniform1f(uFacet.uCamDist, mats.camDist);
        gl.uniform1f(uFacet.uDark, pal.dark);
        gl.drawArrays(gl.TRIANGLES, 0, facetVertCount);

        // Pass 3: Depth-tested front ridge lines (occluded cleanly by solid facets)
        gl.disable(gl.CULL_FACE);
        gl.depthMask(false);
        gl.useProgram(edgeProg);
        gl.bindVertexArray(edgeVao);
        gl.uniformMatrix4fv(uEdge.uView, false, mats.view);
        gl.uniformMatrix4fv(uEdge.uViewProj, false, mats.viewProj);
        gl.uniform1f(uEdge.uBreath, breath);
        gl.uniform3fv(uEdge.uEdgeBase, pal.edgeBase);
        gl.uniform3fv(uEdge.uEdgeAccent, pal.edgeAccent);
        gl.uniform1f(uEdge.uEdgeOpacity, pal.edgeOpacity);
        gl.uniform1f(uEdge.uCamDist, mats.camDist);
        gl.drawArrays(gl.LINES, 0, edgeVertCount);

        // Pass 4: Silky 3D ghost-fiber ribbons (depth-tested so strands weave behind & in front!)
        gl.useProgram(ribbonProg);
        gl.bindVertexArray(ribbonVao);
        gl.uniformMatrix4fv(uRibbon.uView, false, mats.view);
        gl.uniformMatrix4fv(uRibbon.uViewProj, false, mats.viewProj);
        gl.uniform3fv(uRibbon.uEye, mats.eye);
        gl.uniform1f(uRibbon.uTime, reduced ? 0 : timeSec);
        gl.uniform1f(uRibbon.uCamDist, mats.camDist);
        gl.uniform3fv(uRibbon.uRibbonBase, pal.ribbonBase);
        gl.uniform3fv(uRibbon.uRibbonAccent, pal.ribbonAccent);
        gl.uniform1f(uRibbon.uRibbonOpacity, pal.ribbonOpacity);
        gl.drawArrays(gl.TRIANGLES, 0, ribbonVertCount);

        // Pass 5: Perspective-scaled stipple & spatial depth-of-field dots
        gl.useProgram(dotProg);
        gl.bindVertexArray(dotVao);
        gl.uniformMatrix4fv(uDot.uView, false, mats.view);
        gl.uniformMatrix4fv(uDot.uViewProj, false, mats.viewProj);
        gl.uniform1f(uDot.uTime, reduced ? 0 : timeSec);
        gl.uniform1f(uDot.uBreath, breath);
        gl.uniform1f(uDot.uDpr, dpr);
        gl.uniform1f(uDot.uCamDist, mats.camDist);
        gl.uniform3fv(uDot.uDotBase, pal.dotBase);
        gl.uniform3fv(uDot.uDotAccent, pal.dotAccent);
        gl.uniform1f(uDot.uDotOpacity, pal.dotOpacity);
        gl.drawArrays(gl.POINTS, 0, dotVertCount);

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
      render: function (timeSec, yaw, pitch, shiftX, shiftY, pal, reduced) {
        ctx.clearRect(0, 0, width, height);
        var mats = computeCameraMatrices(yaw, pitch, shiftX, shiftY);
        var m = mats.viewProj;
        var mv = mats.view;
        var breath = reduced ? 0 : Math.sin(timeSec * 0.62) * 0.022;

        function project(x, y, z) {
          var cx = m[0] * x + m[4] * y + m[8]  * z + m[12];
          var cy = m[1] * x + m[5] * y + m[9]  * z + m[13];
          var cw = m[3] * x + m[7] * y + m[11] * z + m[15];
          var vz = -(mv[2] * x + mv[6] * y + mv[10] * z + mv[14]);
          if (cw < 0.2) return null;
          return {
            sx: (cx / cw * 0.5 + 0.5) * width,
            sy: (0.5 - cy / cw * 0.5) * height,
            z: vz,
            p: mats.camDist / Math.max(1.2, vz)
          };
        }

        var shRgb = to255(pal.facetShadow);
        var midRgb = to255(pal.facetMid);
        var litRgb = to255(pal.facetLit);
        var rimRgb = to255(pal.rimAccent);
        var edgeRgb = to255(pal.edgeAccent);
        var ribRgb = to255(pal.ribbonBase);
        var ribAcc = to255(pal.ribbonAccent);

        // Background ribbons
        ctx.lineCap = "round";
        for (var ri = 0; ri < geo.ribbons.length; ri++) {
          var rb = geo.ribbons[ri];
          if (rb.kind !== "background") continue;
          ctx.strokeStyle = "rgba(" + mix(ribRgb, ribAcc, rb.accent) + "," + (rb.alpha * pal.ribbonOpacity * 0.7).toFixed(3) + ")";
          ctx.lineWidth = Math.max(0.7, rb.width * 38);
          ctx.beginPath();
          var started = false;
          for (var p = 0; p < rb.pts.length; p++) {
            var pr = project(rb.pts[p].x, rb.pts[p].y, rb.pts[p].z);
            if (!pr) continue;
            if (!started) { ctx.moveTo(pr.sx, pr.sy); started = true; }
            else ctx.lineTo(pr.sx, pr.sy);
          }
          ctx.stroke();
        }

        // Depth-sorted opaque shaded facets
        var projVerts = new Array(geo.vertices.length);
        for (var vi = 0; vi < geo.vertices.length; vi++) {
          var v = geo.vertices[vi];
          projVerts[vi] = project(v.x, v.y + breath, v.z);
        }

        var kx = -0.64 + shiftX * 0.65, ky = 0.74 - shiftY * 0.45, kz = 0.66;
        var kl = Math.hypot(kx, ky, kz) || 1;
        kx /= kl; ky /= kl; kz /= kl;

        var drawFaces = [];
        for (var fi = 0; fi < geo.faces.length; fi++) {
          var fc = geo.faces[fi];
          var pa = projVerts[fc.a], pb = projVerts[fc.b], pc = projVerts[fc.c];
          if (!pa || !pb || !pc) continue;
          // Screen-space backface cull
          var area2 = (pb.sx - pa.sx) * (pc.sy - pa.sy) - (pb.sy - pa.sy) * (pc.sx - pa.sx);
          if (area2 >= 0) continue;
          var fn = geo.faceNormals[fi];
          var ndl = Math.max(0, fn.x * kx + fn.y * ky + fn.z * kz);
          var ao = (geo.vertices[fc.a].ao + geo.vertices[fc.b].ao + geo.vertices[fc.c].ao) / 3;
          var fade = (geo.vertices[fc.a].fade + geo.vertices[fc.b].fade + geo.vertices[fc.c].fade) / 3;
          drawFaces.push({
            pa: pa, pb: pb, pc: pc,
            z: (pa.z + pb.z + pc.z) / 3,
            shade: Math.min(1, ndl * ao),
            accent: fc.accent,
            fade: fade
          });
        }
        drawFaces.sort(function (a, b) { return b.z - a.z; });

        for (var df = 0; df < drawFaces.length; df++) {
          var item = drawFaces[df];
          var col = item.shade < 0.45
            ? mix(shRgb, midRgb, item.shade / 0.45)
            : mix(midRgb, litRgb, (item.shade - 0.45) / 0.55);
          ctx.beginPath();
          ctx.moveTo(item.pa.sx, item.pa.sy);
          ctx.lineTo(item.pb.sx, item.pb.sy);
          ctx.lineTo(item.pc.sx, item.pc.sy);
          ctx.closePath();
          ctx.fillStyle = "rgba(" + col + "," + (pal.facetOpacity * item.fade).toFixed(3) + ")";
          ctx.fill();
          ctx.strokeStyle = "rgba(" + mix(edgeRgb, rimRgb, item.accent) + "," + (pal.edgeOpacity * 0.45 * item.fade).toFixed(3) + ")";
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      }
    };
  }

  var renderer = createWebGL2Renderer() || createCanvas2DRenderer();
  if (!renderer) return;

  // Expose minimal diagnostic hook for automated measurement without polluting UI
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

  // ---- Main animation loop (visibility-aware, low idle frame cadence) -----
  var rafId = 0;
  var lastTs = 0;
  var lastDrawTs = 0;
  var startTs = 0;

  function drawAt(timeSec) {
    var reduced = isReduced();
    var idleYaw = reduced ? 0 : Math.sin(timeSec * 0.34) * 0.055;
    var idlePitch = reduced ? 0 : Math.cos(timeSec * 0.25) * 0.026;
    renderer.render(
      timeSec,
      cam.yaw + idleYaw,
      cam.pitch + idlePitch,
      cam.shiftX,
      cam.shiftY,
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

    // Full 60fps while cursor is moving or spring is settling;
    // step down smoothly to 20fps at idle so resting laptop cost stays low.
    var activeWindow = cam.lastInputTs && (ts - cam.lastInputTs) < 1500;
    var springMoving =
      Math.abs(cam.yawV) > 0.0015 ||
      Math.abs(cam.pitchV) > 0.0015 ||
      Math.abs(cam.shiftXV) > 0.002 ||
      Math.abs(cam.shiftYV) > 0.002;
    var minInterval = (activeWindow || springMoving) ? 0 : 50;
    if (minInterval && lastDrawTs && (ts - lastDrawTs) < minInterval) {
      rafId = requestAnimationFrame(step);
      return;
    }

    var dt = Math.min(0.05, Math.max(0.004, (ts - lastTs) / 1000));
    lastTs = ts;
    lastDrawTs = ts;

    // Weighted damped-spring integration for camera orbit & lateral parallax
    var stiffness = 22;
    var damping = 8.2;
    cam.yawV += ((cam.targetYaw - cam.yaw) * stiffness - cam.yawV * damping) * dt;
    cam.yaw += cam.yawV * dt;
    cam.pitchV += ((cam.targetPitch - cam.pitch) * stiffness - cam.pitchV * damping) * dt;
    cam.pitch += cam.pitchV * dt;
    cam.shiftXV += ((cam.targetShiftX - cam.shiftX) * stiffness - cam.shiftXV * damping) * dt;
    cam.shiftX += cam.shiftXV * dt;
    cam.shiftYV += ((cam.targetShiftY - cam.shiftY) * stiffness - cam.shiftYV * damping) * dt;
    cam.shiftY += cam.shiftYV * dt;
    cam.pointerActive += (cam.targetActive - cam.pointerActive) * (1 - Math.exp(-dt * 5.0));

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
