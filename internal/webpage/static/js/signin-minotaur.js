// Procedural 3D faceted Minotaur in dots and flowing ghost-fiber ribbons
// for the Minos sign-in screen.
//
// Zero external dependencies, pure Canvas 2D perspective projection with
// damped spring cursor parallax, depth-sorted translucent facets, stippled
// vertex fields and tapered 3D contour/ambient ribbons. Stops completely
// when the tab is hidden and renders one finished still frame under
// prefers-reduced-motion: reduce.
(function () {
  "use strict";

  var canvas = document.querySelector("[data-minotaur-canvas]");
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

  // ---- Theme palette (royal blue accent strictly for rim light & crest) ---
  function readPalette() {
    if (isDark()) {
      return {
        facetFill: [28, 38, 60],
        facetLit: [74, 118, 224],
        edgeBase: [130, 152, 194],
        edgeAccent: [125, 166, 255],
        dotBase: [176, 194, 228],
        dotAccent: [140, 178, 255],
        ribbonBase: [118, 140, 184],
        ribbonAccent: [108, 154, 255],
        ambientDot: [136, 154, 188],
        facetAlphaScale: 0.24,
        edgeAlphaScale: 0.34,
        ribbonAlphaScale: 0.42,
        dotAlphaScale: 0.78
      };
    }
    return {
      facetFill: [184, 198, 224],
      facetLit: [44, 84, 206],
      edgeBase: [66, 82, 114],
      edgeAccent: [30, 66, 184],
      dotBase: [56, 72, 106],
      dotAccent: [30, 66, 184],
      ribbonBase: [86, 102, 136],
      ribbonAccent: [36, 78, 212],
      ambientDot: [92, 108, 138],
      facetAlphaScale: 0.16,
      edgeAlphaScale: 0.28,
      ribbonAlphaScale: 0.34,
      dotAlphaScale: 0.68
    };
  }

  var palette = readPalette();
  var edgeBucketStyles = [];
  var edgeBucketWidths = [0.65, 0.80, 0.95, 1.15];
  var dotBucketStyles = [];

  function rebuildBuckets() {
    palette = readPalette();
    edgeBucketStyles = [];
    for (var eb = 0; eb < 4; eb++) {
      var et = eb / 3;
      var eRgb = mixRgb(palette.edgeBase, palette.edgeAccent, et * 0.85);
      var eA = (0.20 + et * 0.65) * palette.edgeAlphaScale;
      edgeBucketStyles.push("rgba(" + eRgb + "," + eA.toFixed(3) + ")");
    }
    dotBucketStyles = [];
    for (var db = 0; db < 6; db++) {
      var dt = db / 5;
      var dRgb = mixRgb(palette.dotBase, palette.dotAccent, dt * 0.9);
      var dA = (0.18 + dt * 0.72) * palette.dotAlphaScale;
      dotBucketStyles.push("rgba(" + dRgb + "," + dA.toFixed(3) + ")");
    }
  }

  // ---- Deterministic PRNG for stable stippling & ambient fibers -----------
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var rand = mulberry32(0x4D494E4F);

  // ---- Build sculptural faceted 3D Minotaur geometry ----------------------
  function buildMinotaurGeometry() {
    var vertices = [];
    var faces = [];
    var edgesMap = Object.create(null);
    var edges = [];

    function addV(x, y, z, accent) {
      var idx = vertices.length;
      vertices.push({ x: x, y: y, z: z, accent: accent || 0 });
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

    // Centerline vertices (x = 0)
    var C = {
      crownBack:    addV(0,  1.08, -0.68, 0.2),
      crownTop:     addV(0,  1.26, -0.02, 0.55),
      forehead:     addV(0,  0.96,  0.58, 0.65),
      browMid:      addV(0,  0.58,  0.86, 0.85),
      noseBridge:   addV(0,  0.14,  0.96, 0.70),
      snoutTop:     addV(0, -0.32,  1.12, 0.60),
      snoutFront:   addV(0, -0.64,  1.06, 0.50),
      upperLip:     addV(0, -0.84,  0.86, 0.35),
      chin:         addV(0, -1.04,  0.72, 0.30),
      throat:       addV(0, -1.36,  0.34, 0.15),
      sternum:      addV(0, -1.94,  0.42, 0.10)
    };

    var hornSpinePoints = [[], []];
    var browRibbonSeeds = [[], []];
    var shoulderRibbonSeeds = [[], []];

    function buildHalf(sign, sideIdx) {
      var S = {
        crownSide:    addV(sign * 0.54,  1.18,  0.06, 0.65),
        crownRear:    addV(sign * 0.64,  0.86, -0.56, 0.25),
        templeHigh:   addV(sign * 0.84,  0.92,  0.22, 0.75),
        browInner:    addV(sign * 0.32,  0.66,  0.84, 0.85),
        browOuter:    addV(sign * 0.76,  0.62,  0.56, 0.90),
        eyeInner:     addV(sign * 0.25,  0.40,  0.64, 0.30),
        eyeOuter:     addV(sign * 0.60,  0.42,  0.46, 0.35),
        cheekHigh:    addV(sign * 0.84,  0.22,  0.40, 0.65),
        cheekLow:     addV(sign * 0.70, -0.18,  0.56, 0.50),
        jawBack:      addV(sign * 0.66, -0.58,  0.18, 0.35),
        noseSide:     addV(sign * 0.34,  0.04,  0.84, 0.55),
        snoutFlare:   addV(sign * 0.46, -0.36,  0.90, 0.55),
        nostril:      addV(sign * 0.48, -0.66,  0.86, 0.45),
        muzzleSide:   addV(sign * 0.38, -0.84,  0.74, 0.35),
        chinSide:     addV(sign * 0.30, -1.00,  0.64, 0.30),
        neckMid:      addV(sign * 0.56, -1.24,  0.12, 0.20),
        trapCrest:    addV(sign * 1.04, -1.30, -0.22, 0.35),
        collar:       addV(sign * 0.84, -1.72,  0.32, 0.20),
        shoulderTip:  addV(sign * 1.66, -1.72, -0.14, 0.45),
        chestEdge:    addV(sign * 1.42, -2.14,  0.08, 0.15),
        // Swept angular ear beneath horn root
        earRootTop:   addV(sign * 0.82,  0.54,  0.04, 0.45),
        earRootBot:   addV(sign * 0.78,  0.30,  0.02, 0.35),
        earRidge:     addV(sign * 1.24,  0.44, -0.18, 0.55),
        earTip:       addV(sign * 1.54,  0.28, -0.36, 0.65),
        earLower:     addV(sign * 1.16,  0.22, -0.14, 0.35)
      };

      function tri(a, b, c, accent, w) {
        if (sign > 0) addTri(a, b, c, accent, w);
        else addTri(a, c, b, accent, w);
      }

      // Cranium & forehead facets
      tri(C.crownTop, C.forehead, S.crownSide, 0.55, 1.0);
      tri(C.crownBack, C.crownTop, S.crownSide, 0.30, 0.7);
      tri(C.crownBack, S.crownSide, S.crownRear, 0.20, 0.6);
      tri(C.forehead, S.browInner, S.crownSide, 0.65, 1.0);
      tri(S.crownSide, S.browInner, S.templeHigh, 0.70, 1.0);
      tri(S.crownSide, S.templeHigh, S.crownRear, 0.35, 0.7);

      // Fierce overhanging brow & recessed orbital planes
      tri(C.forehead, C.browMid, S.browInner, 0.80, 1.1);
      tri(S.browInner, S.browOuter, S.templeHigh, 0.85, 1.15);
      tri(C.browMid, S.eyeInner, S.browInner, 0.45, 0.9);
      tri(S.browInner, S.eyeInner, S.eyeOuter, 0.25, 0.8);
      tri(S.browInner, S.eyeOuter, S.browOuter, 0.40, 1.0);
      tri(S.browOuter, S.eyeOuter, S.cheekHigh, 0.55, 0.95);
      tri(S.browOuter, S.cheekHigh, S.templeHigh, 0.60, 0.9);

      // Nasal bridge, cheeks & chiseled muzzle
      tri(C.browMid, C.noseBridge, S.eyeInner, 0.60, 0.95);
      tri(C.noseBridge, S.noseSide, S.eyeInner, 0.55, 0.85);
      tri(S.eyeInner, S.noseSide, S.eyeOuter, 0.35, 0.75);
      tri(S.eyeOuter, S.noseSide, S.cheekHigh, 0.50, 0.85);
      tri(S.noseSide, S.cheekLow, S.cheekHigh, 0.50, 0.9);
      tri(C.noseBridge, C.snoutTop, S.noseSide, 0.65, 1.0);
      tri(C.snoutTop, S.snoutFlare, S.noseSide, 0.60, 0.95);
      tri(S.noseSide, S.snoutFlare, S.cheekLow, 0.50, 0.85);
      tri(C.snoutTop, C.snoutFront, S.snoutFlare, 0.60, 1.0);
      tri(C.snoutFront, S.nostril, S.snoutFlare, 0.50, 0.95);
      tri(S.snoutFlare, S.nostril, S.cheekLow, 0.45, 0.85);

      // Lower muzzle, chin & angular jaw
      tri(C.snoutFront, C.upperLip, S.nostril, 0.40, 0.85);
      tri(C.upperLip, S.muzzleSide, S.nostril, 0.35, 0.8);
      tri(S.nostril, S.muzzleSide, S.cheekLow, 0.40, 0.8);
      tri(C.upperLip, C.chin, S.muzzleSide, 0.35, 0.85);
      tri(C.chin, S.chinSide, S.muzzleSide, 0.35, 0.85);
      tri(S.muzzleSide, S.chinSide, S.jawBack, 0.35, 0.8);
      tri(S.muzzleSide, S.jawBack, S.cheekLow, 0.40, 0.8);
      tri(S.cheekLow, S.jawBack, S.cheekHigh, 0.45, 0.85);

      // Ear facets
      tri(S.templeHigh, S.cheekHigh, S.earRootTop, 0.35, 0.75);
      tri(S.cheekHigh, S.earRootBot, S.earRootTop, 0.35, 0.75);
      tri(S.earRootTop, S.earRootBot, S.earRidge, 0.50, 0.95);
      tri(S.earRootTop, S.earRidge, S.earTip, 0.60, 1.0);
      tri(S.earRidge, S.earLower, S.earTip, 0.45, 0.9);
      tri(S.earRootBot, S.earLower, S.earRidge, 0.35, 0.85);

      // Muscular neck & broad architectural shoulders
      tri(C.chin, C.throat, S.chinSide, 0.25, 0.7);
      tri(C.throat, S.neckMid, S.chinSide, 0.20, 0.65);
      tri(S.chinSide, S.neckMid, S.jawBack, 0.25, 0.7);
      tri(S.jawBack, S.neckMid, S.trapCrest, 0.30, 0.75);
      tri(S.jawBack, S.trapCrest, S.earRootBot, 0.25, 0.65);
      tri(C.throat, C.sternum, S.collar, 0.20, 0.7);
      tri(C.throat, S.collar, S.neckMid, 0.22, 0.7);
      tri(S.neckMid, S.collar, S.shoulderTip, 0.35, 0.85);
      tri(S.neckMid, S.shoulderTip, S.trapCrest, 0.40, 0.9);
      tri(C.sternum, S.chestEdge, S.collar, 0.15, 0.6);
      tri(S.collar, S.chestEdge, S.shoulderTip, 0.25, 0.75);

      browRibbonSeeds[sideIdx] = [
        vertices[C.browMid],
        vertices[S.browInner],
        vertices[S.browOuter],
        vertices[S.templeHigh]
      ];
      shoulderRibbonSeeds[sideIdx] = [
        vertices[S.neckMid],
        vertices[S.trapCrest],
        vertices[S.shoulderTip]
      ];

      // Sweeping 3D curved faceted horn (8 tapered pentagonal rings + sharp apex)
      var spine = [
        { x: 0.66, y: 1.02, z: 0.12, r: 0.28 },
        { x: 1.02, y: 1.00, z: 0.18, r: 0.25 },
        { x: 1.44, y: 1.04, z: 0.28, r: 0.22 },
        { x: 1.84, y: 1.22, z: 0.42, r: 0.185 },
        { x: 2.14, y: 1.50, z: 0.56, r: 0.145 },
        { x: 2.26, y: 1.84, z: 0.68, r: 0.105 },
        { x: 2.14, y: 2.14, z: 0.74, r: 0.065 },
        { x: 1.86, y: 2.34, z: 0.76, r: 0.032 }
      ];
      var apex = addV(sign * 1.62, 2.42, 0.74, 1.0);
      var sides = 5;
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
        var twist = i * 0.14 * sign;
        var accent = 0.65 + (i / spine.length) * 0.35;
        for (var j = 0; j < sides; j++) {
          var ang = (j / sides) * Math.PI * 2 + twist;
          var ca = Math.cos(ang);
          var sa = Math.sin(ang);
          // Subtle ridge flatten so the horn feels carved and angular
          var rMod = curr.r * (j === 0 || j === 2 ? 1.12 : 0.94);
          var vx = sign * curr.x + (nx * ca + bx * sa) * rMod;
          var vy = curr.y + (ny * ca + by * sa) * rMod;
          var vz = curr.z + (nz * ca + bz * sa) * rMod;
          ring.push(addV(vx, vy, vz, accent));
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
        x: sign * 1.62,
        y: 2.42,
        z: 0.74,
        r: 0.01
      });

      for (var ri = 0; ri < rings.length - 1; ri++) {
        var r0 = rings[ri];
        var r1 = rings[ri + 1];
        var segAccent = 0.68 + (ri / rings.length) * 0.32;
        for (var s = 0; s < sides; s++) {
          var sn = (s + 1) % sides;
          tri(r0[s], r1[s], r1[sn], segAccent, 1.05);
          tri(r0[s], r1[sn], r0[sn], segAccent * 0.92, 0.95);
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

    // Deterministic stipple dots sampled across facets (denser on horns/brow)
    var stipples = [];
    for (var fi = 0; fi < faces.length; fi++) {
      var f = faces[fi];
      var va = vertices[f.a];
      var vb = vertices[f.b];
      var vc = vertices[f.c];
      // Triangle area for proportional stipple density
      var abx = vb.x - va.x, aby = vb.y - va.y, abz = vb.z - va.z;
      var acx = vc.x - va.x, acy = vc.y - va.y, acz = vc.z - va.z;
      var cx = aby * acz - abz * acy;
      var cy = abz * acx - abx * acz;
      var cz = abx * acy - aby * acx;
      var area = 0.5 * Math.hypot(cx, cy, cz);
      var count = Math.max(1, Math.min(5, Math.round(area * 12 + f.accent * 1.4)));
      for (var d = 0; d < count; d++) {
        var u = rand();
        var v = rand();
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        var w = 1 - u - v;
        stipples.push({
          x: va.x * w + vb.x * u + vc.x * v,
          y: va.y * w + vb.y * u + vc.y * v,
          z: va.z * w + vb.z * u + vc.z * v,
          accent: f.accent,
          size: 0.75 + rand() * 1.05,
          phase: rand() * Math.PI * 2
        });
      }
    }

    // Build flowing 3D ghost-fiber ribbons (contour-anchored + ambient depth)
    var ribbons = [];

    // 1. Horn contour ribbons peeling gracefully off the horn tips
    for (var side = 0; side < 2; side++) {
      var sign = side === 0 ? 1 : -1;
      var hs = hornSpinePoints[side];
      for (var strand = 0; strand < 5; strand++) {
        var pts = [];
        var radialAng = (strand / 5) * Math.PI * 2 + side * 0.4;
        var offsetScale = 0.72 + (strand % 3) * 0.24;
        for (var p = 0; p < hs.length; p++) {
          var hp = hs[p];
          var spread = hp.r * offsetScale;
          pts.push({
            x: hp.x + Math.cos(radialAng + p * 0.25) * spread * 0.65,
            y: hp.y + Math.sin(radialAng + p * 0.25) * spread * 0.65,
            z: hp.z + Math.cos(radialAng) * spread * 0.45
          });
        }
        // Flowing gossamer tail extending past the horn tip into open space
        var tip = pts[pts.length - 1];
        var tailDirX = sign * (0.28 + strand * 0.14);
        var tailDirY = 0.18 + (strand - 2) * 0.12;
        var tailDirZ = -0.18 - strand * 0.08;
        for (var t = 1; t <= 7; t++) {
          var frac = t / 7;
          pts.push({
            x: tip.x + tailDirX * t * 0.34 + sign * Math.sin(frac * Math.PI) * 0.26,
            y: tip.y + tailDirY * t * 0.26 - frac * frac * 0.35,
            z: tip.z + tailDirZ * t * 0.24
          });
        }
        ribbons.push({
          pts: pts,
          accent: strand < 3 ? 0.92 : 0.45,
          width: 0.75 + (strand % 3) * 0.38,
          phase: rand() * Math.PI * 2,
          speed: 0.55 + rand() * 0.35,
          amp: 0.045 + rand() * 0.035,
          kind: "contour"
        });
      }

      // 2. Brow & cheekbone flow ribbons sweeping outward into side space
      var brow = browRibbonSeeds[side];
      for (var bIdx = 0; bIdx < 3; bIdx++) {
        var bPts = [];
        for (var k2 = 0; k2 < brow.length; k2++) {
          bPts.push({
            x: brow[k2].x,
            y: brow[k2].y - bIdx * 0.18,
            z: brow[k2].z + 0.03
          });
        }
        var lastB = bPts[bPts.length - 1];
        for (var bt = 1; bt <= 8; bt++) {
          var bf = bt / 8;
          bPts.push({
            x: lastB.x + sign * bt * 0.34,
            y: lastB.y - bf * 0.42 + Math.sin(bf * Math.PI * 1.4 + bIdx) * 0.22,
            z: lastB.z - bt * 0.18
          });
        }
        ribbons.push({
          pts: bPts,
          accent: bIdx === 0 ? 0.75 : 0.35,
          width: 0.65 + (2 - bIdx) * 0.28,
          phase: rand() * Math.PI * 2,
          speed: 0.42 + rand() * 0.28,
          amp: 0.05 + rand() * 0.03,
          kind: "contour"
        });
      }

      // 3. Shoulder ribbons grounding the lower silhouette
      var sh = shoulderRibbonSeeds[side];
      for (var sIdx = 0; sIdx < 3; sIdx++) {
        var sPts = [];
        for (var sk = 0; sk < sh.length; sk++) {
          sPts.push({
            x: sh[sk].x,
            y: sh[sk].y - sIdx * 0.16,
            z: sh[sk].z - sIdx * 0.06
          });
        }
        var lastS = sPts[sPts.length - 1];
        for (var st = 1; st <= 7; st++) {
          var sf = st / 7;
          sPts.push({
            x: lastS.x + sign * st * 0.36,
            y: lastS.y - sf * 0.48 - sIdx * 0.08,
            z: lastS.z - st * 0.16
          });
        }
        ribbons.push({
          pts: sPts,
          accent: sIdx === 0 ? 0.55 : 0.22,
          width: 0.7 + (2 - sIdx) * 0.25,
          phase: rand() * Math.PI * 2,
          speed: 0.38 + rand() * 0.25,
          amp: 0.05 + rand() * 0.03,
          kind: "contour"
        });
      }
    }

    // 4. Ambient depth ghost-fiber ribbons drifting behind & across the field
    for (var ai = 0; ai < 18; ai++) {
      var aPts = [];
      var yBase = -2.2 + (ai / 17) * 4.5 + (rand() - 0.5) * 0.25;
      var zBase = -1.35 + (ai % 5) * 0.34;
      var arch = (rand() - 0.5) * 0.85;
      var xSpan = 4.6 + rand() * 1.4;
      for (var seg = 0; seg <= 12; seg++) {
        var uSeg = seg / 12;
        var xPos = (uSeg - 0.5) * 2 * xSpan;
        var curveY = yBase + Math.sin(uSeg * Math.PI * 1.6 + ai * 0.7) * 0.45 + arch * (uSeg - 0.5);
        var curveZ = zBase + Math.cos(uSeg * Math.PI * 1.2 + ai * 0.5) * 0.45;
        aPts.push({ x: xPos, y: curveY, z: curveZ });
      }
      ribbons.push({
        pts: aPts,
        accent: ai % 4 === 0 ? 0.65 : 0.18,
        width: 0.55 + (ai % 3) * 0.3,
        phase: rand() * Math.PI * 2,
        speed: 0.28 + rand() * 0.22,
        amp: 0.08 + rand() * 0.05,
        kind: "ambient"
      });
    }

    // Ambient floating depth dots
    var ambientDots = [];
    for (var ad = 0; ad < 84; ad++) {
      ambientDots.push({
        x: (rand() - 0.5) * 8.2,
        y: (rand() - 0.5) * 5.2,
        z: -1.6 + rand() * 2.4,
        size: 0.65 + rand() * 1.25,
        accent: rand() < 0.28 ? 0.7 : 0.15,
        phase: rand() * Math.PI * 2,
        drift: 0.18 + rand() * 0.22
      });
    }

    return {
      vertices: vertices,
      faces: faces,
      edges: edges,
      stipples: stipples,
      ribbons: ribbons,
      ambientDots: ambientDots
    };
  }

  var geo = buildMinotaurGeometry();

  // ---- Viewport, spring camera & pointer state ----------------------------
  var width = 0;
  var height = 0;
  var dpr = 1;

  var cam = {
    yaw: 0, yawV: 0, targetYaw: 0,
    pitch: 0.03, pitchV: 0, targetPitch: 0.03,
    cursorX: 0, cursorY: 0,
    smoothCX: 0, smoothCY: 0,
    pointerActive: 0,
    targetActive: 0,
    lastInputTs: 0
  };

  function resize() {
    width = window.innerWidth || 1280;
    height = window.innerHeight || 800;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  resize();

  function updatePointer(clientX, clientY, active) {
    if (!width || !height) return;
    var nx = (clientX / width) * 2 - 1;
    var ny = (clientY / height) * 2 - 1;
    cam.cursorX = clientX;
    cam.cursorY = clientY;
    cam.targetYaw = nx * 0.24;     // ~14 deg max
    cam.targetPitch = -ny * 0.15;  // ~9 deg max
    cam.targetActive = active ? 1 : 0;
    cam.lastInputTs = performance.now();
  }

  if (!isCoarse()) {
    window.addEventListener("pointermove", function (e) {
      updatePointer(e.clientX, e.clientY, true);
    }, { passive: true });
    window.addEventListener("pointerleave", function () {
      cam.targetYaw = 0;
      cam.targetPitch = 0.03;
      cam.targetActive = 0;
    }, { passive: true });
  } else {
    // Gentle touch drag on backdrop only (never steals form taps)
    window.addEventListener("touchmove", function (e) {
      if (e.touches && e.touches.length === 1 && !e.target.closest(".auth-card")) {
        updatePointer(e.touches[0].clientX, e.touches[0].clientY, true);
      }
    }, { passive: true });
    window.addEventListener("touchend", function () {
      cam.targetYaw = 0;
      cam.targetPitch = 0.03;
      cam.targetActive = 0;
    }, { passive: true });
  }

  // ---- 3D projection helper -----------------------------------------------
  function makeProjector(yaw, pitch) {
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var cp = Math.cos(pitch), sp = Math.sin(pitch);

    var portrait = width < 720;
    var scale = portrait
      ? Math.min(width * 0.155, height * 0.125)
      : Math.min(width * 0.130, height * 0.168);
    var centerX = width * 0.5;
    // Frame the full faceted head, horns and flowing tails cleanly inside the viewport
    var centerY = portrait ? height * 0.27 : height * 0.56;
    var fov = 6.2;

    return function project(x, y, z) {
      // Yaw around Y
      var x1 = x * cy + z * sy;
      var z1 = -x * sy + z * cy;
      // Pitch around X
      var y2 = y * cp - z1 * sp;
      var z2 = y * sp + z1 * cp;

      var dist = fov - z2;
      var persp = fov / Math.max(1.6, dist);
      return {
        sx: centerX + x1 * scale * persp,
        sy: centerY - y2 * scale * persp,
        x3: x1,
        y3: y2,
        z3: z2,
        p: persp
      };
    };
  }

  function mixRgb(a, b, t) {
    var k = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.round(a[0] + (b[0] - a[0]) * k) + "," +
           Math.round(a[1] + (b[1] - a[1]) * k) + "," +
           Math.round(a[2] + (b[2] - a[2]) * k);
  }

  // ---- Frame renderer -----------------------------------------------------
  var projectedVerts = new Array(geo.vertices.length);
  var sortedFaces = new Array(geo.faces.length);

  function renderFrame(timeSec) {
    ctx.clearRect(0, 0, width, height);

    var reduced = isReduced();
    var idleYaw = reduced ? 0.05 : Math.sin(timeSec * 0.36) * 0.065;
    var idlePitch = reduced ? 0.04 : Math.cos(timeSec * 0.27) * 0.032 + 0.03;
    var yaw = cam.yaw + idleYaw;
    var pitch = cam.pitch + idlePitch;

    var project = makeProjector(yaw, pitch);

    // Virtual key light shifts subtly with cursor so angular planes catch light
    var lx = 0.42 + cam.yaw * 1.4;
    var ly = 0.68 - cam.pitch * 1.1;
    var lz = 0.85;
    var lLen = Math.hypot(lx, ly, lz) || 1;
    lx /= lLen; ly /= lLen; lz /= lLen;

    var cursorActive = cam.pointerActive;
    var cx = cam.smoothCX;
    var cy = cam.smoothCY;
    var cursorR = 175;
    var cursorR2 = cursorR * cursorR;

    // 1. Ambient depth ghost-fiber ribbons (behind the Minotaur)
    drawRibbons("ambient", timeSec, project, cx, cy, cursorActive, cursorR2);

    // 2. Ambient depth particles
    for (var ad = 0; ad < geo.ambientDots.length; ad++) {
      var dot = geo.ambientDots[ad];
      var dx = reduced ? 0 : Math.sin(timeSec * dot.drift + dot.phase) * 0.14;
      var dy = reduced ? 0 : Math.cos(timeSec * dot.drift * 0.8 + dot.phase) * 0.10;
      var pd = project(dot.x + dx, dot.y + dy, dot.z);
      if (pd.sx < -20 || pd.sx > width + 20 || pd.sy < -20 || pd.sy > height + 20) continue;

      var sx = pd.sx;
      var sy = pd.sy;
      var lift = 0;
      if (cursorActive > 0.01) {
        var vx = sx - cx;
        var vy = sy - cy;
        var d2 = vx * vx + vy * vy;
        if (d2 < cursorR2 && d2 > 0.01) {
          var dist = Math.sqrt(d2);
          var falloff = (1 - dist / cursorR);
          var push = falloff * falloff * 16 * cursorActive;
          sx += (vx / dist) * push;
          sy += (vy / dist) * push;
          lift = falloff * cursorActive;
        }
      }
      var depthAlpha = Math.max(0.12, Math.min(1, (pd.z3 + 2.0) / 3.2));
      var alpha = (0.14 + 0.24 * depthAlpha + lift * 0.26) * palette.dotAlphaScale;
      var rgb = mixRgb(palette.ambientDot, palette.dotAccent, dot.accent * 0.65 + lift * 0.5);
      ctx.fillStyle = "rgba(" + rgb + "," + alpha.toFixed(3) + ")";
      ctx.beginPath();
      ctx.arc(sx, sy, dot.size * pd.p * (1 + lift * 0.25), 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. Project Minotaur vertices
    var breath = reduced ? 0 : Math.sin(timeSec * 0.65) * 0.018;
    for (var vi = 0; vi < geo.vertices.length; vi++) {
      var v = geo.vertices[vi];
      projectedVerts[vi] = project(v.x, v.y + breath, v.z);
    }

    // 4. Depth-sort & draw translucent shaded facets
    var fCount = 0;
    for (var fi = 0; fi < geo.faces.length; fi++) {
      var f = geo.faces[fi];
      var pa = projectedVerts[f.a];
      var pb = projectedVerts[f.b];
      var pc = projectedVerts[f.c];
      // 3D face normal in rotated space
      var ux = pb.x3 - pa.x3, uy = pb.y3 - pa.y3, uz = pb.z3 - pa.z3;
      var wx = pc.x3 - pa.x3, wy = pc.y3 - pa.y3, wz = pc.z3 - pa.z3;
      var nx = uy * wz - uz * wy;
      var ny = uz * wx - ux * wz;
      var nz = ux * wy - uy * wx;
      var nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;

      // Soft backface attenuation (keep faint silhouette volume without muddying front)
      var facing = nz;
      if (facing < -0.25) continue;

      var ndl = Math.max(0, nx * lx + ny * ly + nz * lz);
      var rim = Math.pow(1 - Math.max(0, facing), 2.1);
      sortedFaces[fCount++] = {
        a: pa, b: pb, c: pc,
        z: (pa.z3 + pb.z3 + pc.z3) / 3,
        ndl: ndl,
        rim: rim,
        accent: f.accent,
        facing: facing
      };
    }

    // Insertion sort is faster than Array.sort on nearly-sorted small lists
    for (var si = 1; si < fCount; si++) {
      var item = sortedFaces[si];
      var sj = si - 1;
      while (sj >= 0 && sortedFaces[sj].z > item.z) {
        sortedFaces[sj + 1] = sortedFaces[sj];
        sj--;
      }
      sortedFaces[sj + 1] = item;
    }

    for (var df = 0; df < fCount; df++) {
      var face = sortedFaces[df];
      var tone = Math.min(1, face.ndl * 0.55 + face.rim * face.accent * 0.72);
      var fAlpha = (0.18 + face.ndl * 0.44 + face.rim * 0.30) * palette.facetAlphaScale;
      if (face.facing < 0) fAlpha *= 0.35;
      var fRgb = mixRgb(palette.facetFill, palette.facetLit, tone);

      ctx.beginPath();
      ctx.moveTo(face.a.sx, face.a.sy);
      ctx.lineTo(face.b.sx, face.b.sy);
      ctx.lineTo(face.c.sx, face.c.sy);
      ctx.closePath();
      ctx.fillStyle = "rgba(" + fRgb + "," + fAlpha.toFixed(3) + ")";
      ctx.fill();
    }

    // 5. Fine architectural facet ridge edges (batched into 4 depth/accent buckets)
    ctx.lineCap = "round";
    var edgeBins = [[], [], [], []];
    for (var ei = 0; ei < geo.edges.length; ei++) {
      var e = geo.edges[ei];
      var ea = projectedVerts[e.a];
      var eb = projectedVerts[e.b];
      var avgZ = (ea.z3 + eb.z3) * 0.5;
      var depthVis = Math.max(0, Math.min(1, (avgZ + 1.15) / 2.2));
      var eAccent = (geo.vertices[e.a].accent + geo.vertices[e.b].accent) * 0.5;
      var score = depthVis * 0.55 + eAccent * 0.45;
      var bin = Math.min(3, (score * 4) | 0);
      edgeBins[bin].push(ea.sx, ea.sy, eb.sx, eb.sy);
    }
    for (var bIdx = 0; bIdx < 4; bIdx++) {
      var arr = edgeBins[bIdx];
      if (!arr.length) continue;
      ctx.strokeStyle = edgeBucketStyles[bIdx];
      ctx.lineWidth = edgeBucketWidths[bIdx];
      ctx.beginPath();
      for (var k = 0; k < arr.length; k += 4) {
        ctx.moveTo(arr[k], arr[k + 1]);
        ctx.lineTo(arr[k + 2], arr[k + 3]);
      }
      ctx.stroke();
    }

    // 6. Contour ghost-fiber ribbons flowing from horns, brow & shoulders
    drawRibbons("contour", timeSec, project, cx, cy, cursorActive, cursorR2);

    // 7. Stippled surface dots + crisp structural vertex points (batched into 6 buckets)
    var dotBins = [[], [], [], [], [], []];
    for (var st = 0; st < geo.stipples.length; st++) {
      var sp = geo.stipples[st];
      var ps = project(sp.x, sp.y + breath, sp.z);
      if (ps.z3 < -0.55) continue;
      var sdx = ps.sx;
      var sdy = ps.sy;
      var sLift = 0;
      if (cursorActive > 0.01) {
        var svx = sdx - cx;
        var svy = sdy - cy;
        var sd2 = svx * svx + svy * svy;
        if (sd2 < cursorR2 && sd2 > 0.01) {
          var sDist = Math.sqrt(sd2);
          var sFall = 1 - sDist / cursorR;
          var sPush = sFall * sFall * 11 * cursorActive;
          sdx += (svx / sDist) * sPush;
          sdy += (svy / sDist) * sPush;
          sLift = sFall * cursorActive;
        }
      }
      var wave = reduced ? 0.5 : (0.5 + 0.5 * Math.sin(timeSec * 0.9 + sp.phase));
      var depthK = Math.max(0, Math.min(1, (ps.z3 + 0.9) / 2.0));
      var sScore = Math.min(1, depthK * 0.45 + sp.accent * 0.35 + wave * 0.14 + sLift * 0.4);
      var sBin = Math.min(5, (sScore * 6) | 0);
      dotBins[sBin].push(sdx, sdy, sp.size * ps.p * (0.9 + sLift * 0.3));
    }

    for (var vj = 0; vj < geo.vertices.length; vj++) {
      var pv = projectedVerts[vj];
      if (pv.z3 < -0.45) continue;
      var vtx = geo.vertices[vj];
      var vDepth = Math.max(0, Math.min(1, (pv.z3 + 0.95) / 2.0));
      var vScore = Math.min(1, 0.30 + vDepth * 0.40 + vtx.accent * 0.35);
      var vBin = Math.min(5, (vScore * 6) | 0);
      dotBins[vBin].push(pv.sx, pv.sy, (1.2 + vtx.accent * 0.9) * pv.p);
    }

    for (var dbIdx = 0; dbIdx < 6; dbIdx++) {
      var dArr = dotBins[dbIdx];
      if (!dArr.length) continue;
      ctx.fillStyle = dotBucketStyles[dbIdx];
      ctx.beginPath();
      for (var dk = 0; dk < dArr.length; dk += 3) {
        var x0 = dArr[dk], y0 = dArr[dk + 1], r0 = dArr[dk + 2];
        ctx.moveTo(x0 + r0, y0);
        ctx.arc(x0, y0, r0, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  function drawRibbons(kind, timeSec, project, cx, cy, cursorActive, cursorR2) {
    var reduced = isReduced();
    var cursorR = Math.sqrt(cursorR2);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (var ri = 0; ri < geo.ribbons.length; ri++) {
      var r = geo.ribbons[ri];
      if (r.kind !== kind) continue;
      var pts = r.pts;
      var n = pts.length;
      if (n < 3) continue;

      var screenPts = new Array(n);
      for (var i = 0; i < n; i++) {
        var u = i / (n - 1);
        // Contour ribbons stay anchored near the head and sway progressively along the flowing tail
        var swayMask = kind === "contour" ? Math.pow(u, 1.35) : (0.55 + 0.45 * Math.sin(u * Math.PI));
        var waveY = reduced ? 0 : Math.sin(timeSec * r.speed + r.phase + u * 3.8) * r.amp * swayMask;
        var waveZ = reduced ? 0 : Math.cos(timeSec * r.speed * 0.78 + r.phase + u * 2.9) * r.amp * 0.8 * swayMask;
        var pr = project(pts[i].x, pts[i].y + waveY, pts[i].z + waveZ);

        var sx = pr.sx;
        var sy = pr.sy;
        if (cursorActive > 0.01) {
          var vx = sx - cx;
          var vy = sy - cy;
          var d2 = vx * vx + vy * vy;
          if (d2 < cursorR2 && d2 > 0.01) {
            var dist = Math.sqrt(d2);
            var fall = 1 - dist / cursorR;
            var push = fall * fall * (kind === "contour" ? 18 : 24) * swayMask * cursorActive;
            sx += (vx / dist) * push;
            sy += (vy / dist) * push;
          }
        }
        screenPts[i] = { x: sx, y: sy, p: pr.p, z: pr.z3 };
      }

      // Draw each ribbon in 3 smooth tapered bands (head fade, core, tail fade)
      var rgb = mixRgb(palette.ribbonBase, palette.ribbonAccent, r.accent);
      var midIdx = (n >> 1);
      var zFactor = Math.max(0.25, Math.min(1, (screenPts[midIdx].z + 1.8) / 3.0));
      var baseAlpha = zFactor * palette.ribbonAlphaScale * (kind === "contour" ? 1.0 : 0.62);
      var baseWidth = r.width * screenPts[midIdx].p;
      var c1 = Math.max(1, Math.floor(n * 0.25));
      var c2 = Math.min(n - 2, Math.floor(n * 0.72));
      var bands = [
        [0, c1, 0.42, 0.62],
        [c1, c2, 0.96, 1.05],
        [c2, n - 1, 0.36, 0.55]
      ];
      for (var bi = 0; bi < 3; bi++) {
        var bStart = bands[bi][0];
        var bEnd = bands[bi][1];
        if (bEnd <= bStart) continue;
        var bAlpha = baseAlpha * bands[bi][2];
        if (bAlpha < 0.014) continue;
        ctx.strokeStyle = "rgba(" + rgb + "," + bAlpha.toFixed(3) + ")";
        ctx.lineWidth = Math.max(0.45, baseWidth * bands[bi][3]);
        ctx.beginPath();
        ctx.moveTo(screenPts[bStart].x, screenPts[bStart].y);
        for (var s = bStart; s < bEnd; s++) {
          var p1 = screenPts[s + 1];
          if (s + 1 < bEnd) {
            var p2 = screenPts[s + 2];
            ctx.quadraticCurveTo(p1.x, p1.y, (p1.x + p2.x) * 0.5, (p1.y + p2.y) * 0.5);
          } else {
            ctx.lineTo(p1.x, p1.y);
          }
        }
        ctx.stroke();
      }
    }
  }

  // ---- Main animation loop (visibility-aware, capped on coarse devices) ---
  var rafId = 0;
  var lastTs = 0;
  var lastDrawTs = 0;
  var startTs = 0;

  function step(ts) {
    rafId = 0;
    if (document.hidden || isReduced()) return;

    if (!startTs) {
      startTs = ts;
      lastTs = ts;
    }

    // Full 60fps while cursor is active or camera spring is settling;
    // step down smoothly to 24fps at idle (20fps on coarse/phone) to keep laptop cost low.
    var activeWindow = cam.lastInputTs && (ts - cam.lastInputTs) < 1400;
    var springMoving = Math.abs(cam.yawV) > 0.002 || Math.abs(cam.pitchV) > 0.002;
    var minInterval = (activeWindow || springMoving) ? 0 : (isCoarse() ? 50 : 42);
    if (minInterval && lastDrawTs && (ts - lastDrawTs) < minInterval) {
      rafId = requestAnimationFrame(step);
      return;
    }

    var dt = Math.min(0.05, Math.max(0.004, (ts - lastTs) / 1000));
    lastTs = ts;
    lastDrawTs = ts;

    // Damped spring integration for camera orientation
    var stiffness = 26;
    var damping = 8.4;
    var ay = (cam.targetYaw - cam.yaw) * stiffness - cam.yawV * damping;
    var ap = (cam.targetPitch - cam.pitch) * stiffness - cam.pitchV * damping;
    cam.yawV += ay * dt;
    cam.yaw += cam.yawV * dt;
    cam.pitchV += ap * dt;
    cam.pitch += cam.pitchV * dt;

    var smooth = 1 - Math.exp(-dt * 9);
    cam.smoothCX += (cam.cursorX - cam.smoothCX) * smooth;
    cam.smoothCY += (cam.cursorY - cam.smoothCY) * smooth;
    cam.pointerActive += (cam.targetActive - cam.pointerActive) * (1 - Math.exp(-dt * 5.5));

    renderFrame((ts - startTs) / 1000);
    rafId = requestAnimationFrame(step);
  }

  function startOrDrawStatic() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    rebuildBuckets();
    if (isReduced()) {
      cam.yaw = 0;
      cam.pitch = 0.03;
      cam.pointerActive = 0;
      renderFrame(0);
      return;
    }
    if (!document.hidden) {
      lastTs = 0;
      rafId = requestAnimationFrame(step);
    }
  }

  window.addEventListener("resize", function () {
    resize();
    if (isReduced()) renderFrame(0);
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
      rebuildBuckets();
      if (isReduced()) renderFrame(0);
    });
  }

  // React immediately when the operator clicks the theme toggle on sign-in
  if (typeof MutationObserver === "function") {
    new MutationObserver(function () {
      rebuildBuckets();
      if (isReduced()) renderFrame(0);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }

  startOrDrawStatic();
})();
