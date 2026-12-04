// Self-drawing network-propagation flow diagrams and bidirectional
// cross-highlighting for Minos Walkthroughs and Repository Descriptions.
//
// Progressively enhances the already-complete server-rendered prose, file
// lists and numbered step lists:
// - Computes a deterministic, topology-driven organic network layout upfront
//   (cycles, hubs, branches and pipelines placed from the graph's own edges
//   and relaxed offscreen so the diagram stays spatially fixed on screen).
// - Routes links as flowing cubic Bezier curves with distributed perimeter
//   ports, collision-free step badges and explicit arrowheads that wait until
//   their drawing line arrives.
// - Animates outward from the origin node like a signal propagating through a
//   network, lighting each node and step in turn, with a Replay control.
// - Cross-highlights parts, files, diagram nodes, edges and text steps on
//   cursor hover, keyboard focus, or tap (for touch/phone screens).
// - Renders complete and at rest immediately under prefers-reduced-motion.
(function () {
  "use strict";

  var SVG_NS = "http://www.w3.org/2000/svg";
  var reducedMQ = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var coarseMQ = window.matchMedia ? window.matchMedia("(hover: none) and (pointer: coarse)") : null;

  function isReduced() { return !!(reducedMQ && reducedMQ.matches); }
  function isCoarse() { return !!(coarseMQ && coarseMQ.matches); }

  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) {
          el.setAttribute(k, String(attrs[k]));
        }
      }
    }
    return el;
  }

  // ---- Lexical stemmer for semantic linking between prose, files & flows --
  var STOP_WORDS = Object.create(null);
  ("a an the and or for from with that this into onto over under when where which while " +
   "of to in on at by as is are be was were been has have had its their our your " +
   "not no all any each every one two new old same other more most also only just " +
   "keep keeps kept return returns returned read reads send sends sent pass passes passed " +
   "get set use uses used make makes made file files code test tests spec go js mjs ts " +
   "html css json toml md txt sh py rs").split(" ").forEach(function (w) {
    STOP_WORDS[w] = true;
  });

  function stemWord(w) {
    var s = w.toLowerCase();
    if (s.length <= 2) return "";
    if (STOP_WORDS[s]) return "";
    if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3);
    else if (s.length > 5 && s.endsWith("tion")) s = s.slice(0, -4);
    else if (s.length > 5 && s.endsWith("ment")) s = s.slice(0, -4);
    else if (s.length > 4 && s.endsWith("er")) s = s.slice(0, -2);
    else if (s.length > 4 && s.endsWith("or")) s = s.slice(0, -2);
    else if (s.length > 4 && s.endsWith("ed")) s = s.slice(0, -2);
    else if (s.length > 4 && s.endsWith("es")) s = s.slice(0, -2);
    else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
    if (s.length > 6 && s.startsWith("re") && !s.startsWith("read") && !s.startsWith("rec") && !s.startsWith("reg") && !s.startsWith("req") && !s.startsWith("res") && !s.startsWith("ret")) {
      s = s.slice(2);
    }
    if (s.length > 4 && s.endsWith("e")) s = s.slice(0, -1);
    return s.length >= 3 && !STOP_WORDS[s] ? s : "";
  }

  function extractStems(text) {
    var set = Object.create(null);
    if (!text) return set;
    var expanded = String(text)
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[^a-zA-Z0-9]+/g, " ");
    var parts = expanded.split(/\s+/);
    for (var i = 0; i < parts.length; i++) {
      var st = stemWord(parts[i]);
      if (st) set[st] = true;
    }
    return set;
  }

  function overlapScore(setA, setB) {
    var hits = 0;
    for (var k in setA) {
      if (setB[k]) {
        hits += 2;
        continue;
      }
      if (k.length >= 4) {
        for (var j in setB) {
          if (j.length >= 4 && (j.indexOf(k) === 0 || k.indexOf(j) === 0)) {
            hits += 1;
            break;
          }
        }
      }
    }
    return hits;
  }

  function truncateLabel(text, maxChars) {
    if (!text || text.length <= maxChars) return text || "";
    return text.slice(0, maxChars - 1) + "…";
  }

  // ---- Topology-driven organic network layout (synchronous, deterministic) -
  function findLongestDirectedCycle(nodes, edges) {
    var out = Object.create(null);
    var idSet = Object.create(null);
    for (var i = 0; i < nodes.length; i++) {
      idSet[nodes[i].id] = i;
      out[nodes[i].id] = [];
    }
    for (var e = 0; e < edges.length; e++) {
      var ed = edges[e];
      if (ed.fromId !== ed.toId && out[ed.fromId] && out[ed.fromId].indexOf(ed.toId) === -1) {
        out[ed.fromId].push(ed.toId);
      }
    }
    var best = [];
    // Keep search bounded for large graphs (always fast for typical 2-12 node flows)
    var maxStart = Math.min(nodes.length, 10);
    for (var s = 0; s < maxStart; s++) {
      var startId = nodes[s].id;
      var visited = Object.create(null);
      var path = [startId];
      visited[startId] = true;
      (function dfs(curr, depth) {
        if (depth > 8) return;
        var nexts = out[curr] || [];
        for (var j = 0; j < nexts.length; j++) {
          var nxt = nexts[j];
          if (nxt === startId && path.length >= 3) {
            if (path.length > best.length) best = path.slice();
          } else if (!visited[nxt] && idSet[nxt] > s) {
            visited[nxt] = true;
            path.push(nxt);
            dfs(nxt, depth + 1);
            path.pop();
            visited[nxt] = false;
          }
        }
      })(startId, 1);
    }
    return best;
  }

  function computeNetworkLayout(nodes, edges, containerWidth) {
    var n = nodes.length;
    var narrow = containerWidth < 540;
    var W = Math.max(300, Math.min(containerWidth || 720, 920));
    var nodeH = narrow ? 36 : 38;

    function measureWidth(label) {
      var shown = truncateLabel(label, narrow ? 18 : 22);
      var minW = narrow ? 96 : 110;
      var maxW = narrow ? Math.min(182, W * 0.54) : 196;
      return Math.max(minW, Math.min(maxW, shown.length * 7.5 + 38));
    }

    // Build adjacency, multiplicity and first-seen traversal order
    var byId = Object.create(null);
    var placed = [];
    for (var i = 0; i < n; i++) {
      var nw = measureWidth(nodes[i].label);
      var obj = {
        id: nodes[i].id,
        label: nodes[i].label,
        index: i,
        cx: W * 0.5,
        cy: 150,
        w: nw,
        h: nodeH,
        depth: -1,
        firstStep: 999,
        deg: 0,
        uniqueNeighbors: [],
        pairCounts: Object.create(null)
      };
      placed.push(obj);
      byId[obj.id] = obj;
    }

    var undirEdges = [];
    var pairKeyMap = Object.create(null);
    for (var ei = 0; ei < edges.length; ei++) {
      var ed = edges[ei];
      var a = byId[ed.fromId];
      var b = byId[ed.toId];
      if (!a || !b) continue;
      if (a.firstStep > ei) a.firstStep = ei;
      if (b.firstStep > ei) b.firstStep = ei;
      if (a === b) continue;
      a.deg++;
      b.deg++;
      if (a.uniqueNeighbors.indexOf(b.id) === -1) a.uniqueNeighbors.push(b.id);
      if (b.uniqueNeighbors.indexOf(a.id) === -1) b.uniqueNeighbors.push(a.id);
      a.pairCounts[b.id] = (a.pairCounts[b.id] || 0) + 1;
      b.pairCounts[a.id] = (b.pairCounts[a.id] || 0) + 1;
      var pk = a.index < b.index ? (a.index + ":" + b.index) : (b.index + ":" + a.index);
      if (!pairKeyMap[pk]) {
        pairKeyMap[pk] = { u: a, v: b, count: 1 };
        undirEdges.push(pairKeyMap[pk]);
      } else {
        pairKeyMap[pk].count++;
      }
    }

    var originId = (edges.length && byId[edges[0].fromId]) ? edges[0].fromId : nodes[0].id;
    var origin = byId[originId];

    // BFS propagation depth from origin (directed first, then undirected)
    var outDir = Object.create(null);
    for (var di = 0; di < n; di++) outDir[placed[di].id] = [];
    for (var ej = 0; ej < edges.length; ej++) {
      var ed2 = edges[ej];
      if (outDir[ed2.fromId] && ed2.fromId !== ed2.toId && outDir[ed2.fromId].indexOf(ed2.toId) === -1) {
        outDir[ed2.fromId].push(ed2.toId);
      }
    }
    origin.depth = 0;
    var queue = [origin.id];
    while (queue.length) {
      var cid = queue.shift();
      var cd = byId[cid].depth;
      var outs = outDir[cid] || [];
      for (var oi = 0; oi < outs.length; oi++) {
        var tn = byId[outs[oi]];
        if (tn && tn.depth === -1) {
          tn.depth = cd + 1;
          queue.push(tn.id);
        }
      }
    }
    // Catch any reverse-only or disconnected nodes
    var changed = true;
    while (changed) {
      changed = false;
      for (var ui = 0; ui < undirEdges.length; ui++) {
        var ue = undirEdges[ui];
        if (ue.u.depth !== -1 && ue.v.depth === -1) {
          ue.v.depth = ue.u.depth + 1;
          changed = true;
        } else if (ue.v.depth !== -1 && ue.u.depth === -1) {
          ue.u.depth = ue.v.depth + 1;
          changed = true;
        }
      }
    }
    var maxDepth = 0;
    for (var fi = 0; fi < n; fi++) {
      if (placed[fi].depth === -1) placed[fi].depth = maxDepth + 1;
      if (placed[fi].depth > maxDepth) maxDepth = placed[fi].depth;
    }

    // Generous canvas height so curves have real sweep and breathing room
    var H;
    if (narrow) {
      H = Math.max(280, 74 + n * 96);
    } else if (n === 2) {
      H = 200;
    } else if (n === 3) {
      H = 268;
    } else if (n === 4) {
      H = 316;
    } else if (n === 5) {
      H = 348;
    } else {
      H = Math.min(440, 326 + (n - 5) * 34);
    }

    // ---- Stage 1: Topology-aware initial seeding --------------------------
    var cycle = findLongestDirectedCycle(nodes, edges);
    var hub = null;
    if (n >= 4) {
      var bestDeg = 0;
      for (var hi = 0; hi < n; hi++) {
        if (placed[hi].uniqueNeighbors.length >= 3 && placed[hi].deg > bestDeg) {
          bestDeg = placed[hi].deg;
          hub = placed[hi];
        }
      }
      if (hub && hub.deg < Math.max(4, edges.length * 0.55)) {
        hub = null;
      }
    }

    if (narrow) {
      // Portrait organic serpentine spine following propagation depth & order
      var sortedN = placed.slice().sort(function (x, y) {
        if (x.depth !== y.depth) return x.depth - y.depth;
        return x.firstStep - y.firstStep;
      });
      var padT = 46;
      var padB = 46;
      var spanY = Math.max(120, H - padT - padB);
      for (var ni = 0; ni < sortedN.length; ni++) {
        var fracY = sortedN.length === 1 ? 0.5 : ni / (sortedN.length - 1);
        // Gentle organic S-curve horizontally (avoid rigid grid columns)
        var waveX = n === 2 ? 0.5 : (ni % 2 === 0 ? 0.30 : 0.70) + Math.sin(ni * 1.15) * 0.05;
        sortedN[ni].cx = W * waveX;
        sortedN[ni].cy = padT + fracY * spanY;
      }
    } else if (cycle.length >= 3) {
      // Ring / cycle with optional entry feeder(s) and side probe branches
      var cycleSet = Object.create(null);
      for (var ci = 0; ci < cycle.length; ci++) cycleSet[cycle[ci]] = ci;

      // Rotate cycle so the earliest-reached node sits at the left/upper-left entry
      var entryPos = 0;
      var minD = 999;
      for (var cj = 0; cj < cycle.length; cj++) {
        var cn = byId[cycle[cj]];
        if (cn.depth < minD || (cn.depth === minD && cn.firstStep < byId[cycle[entryPos]].firstStep)) {
          minD = cn.depth;
          entryPos = cj;
        }
      }
      var orderedCycle = [];
      for (var ck = 0; ck < cycle.length; ck++) {
        orderedCycle.push(byId[cycle[(entryPos + ck) % cycle.length]]);
      }

      var hasFeeder = false;
      var branchNodes = [];
      for (var bi = 0; bi < n; bi++) {
        if (cycleSet[placed[bi].id] === undefined) {
          if (placed[bi].depth < orderedCycle[0].depth) hasFeeder = true;
          branchNodes.push(placed[bi]);
        }
      }

      var ringCx = hasFeeder ? W * 0.60 : W * 0.48;
      var ringCy = H * 0.53;
      var ringRx = hasFeeder ? W * 0.23 : W * 0.31;
      var ringRy = H * 0.28;
      // Place cycle nodes clockwise starting at ~205° (upper-left) with subtle organic tilt
      var startAng = orderedCycle.length === 3 ? Math.PI * 0.92 : Math.PI * 1.14;
      for (var cm = 0; cm < orderedCycle.length; cm++) {
        var ang = startAng - (cm / orderedCycle.length) * Math.PI * 2;
        var radialJitter = 1 + (cm % 2 === 0 ? 0.04 : -0.05);
        orderedCycle[cm].cx = ringCx + Math.cos(ang) * ringRx * radialJitter;
        orderedCycle[cm].cy = ringCy + Math.sin(ang) * ringRy * radialJitter;
      }

      // Place non-cycle feeders on the west and off-cycle branches radially outward
      for (var bk = 0; bk < branchNodes.length; bk++) {
        var bn = branchNodes[bk];
        if (bn.depth < orderedCycle[0].depth) {
          bn.cx = W * 0.14;
          bn.cy = orderedCycle[0].cy + (bk === 0 ? 18 : -24);
        } else {
          // Attach radially outward from its primary neighbour on the cycle
          var anchor = orderedCycle[0];
          for (var an = 0; an < bn.uniqueNeighbors.length; an++) {
            var cand = byId[bn.uniqueNeighbors[an]];
            if (cand && cycleSet[cand.id] !== undefined) {
              anchor = cand;
              break;
            }
          }
          var outDx = anchor.cx - ringCx;
          var outDy = anchor.cy - ringCy;
          var outLen = Math.hypot(outDx, outDy) || 1;
          // Bias toward open right/upper-right space so branches breathe naturally
          var dirX = (outDx / outLen) * 0.55 + 0.72;
          var dirY = (outDy / outLen) * 0.75 - 0.35;
          var dLen = Math.hypot(dirX, dirY) || 1;
          bn.cx = anchor.cx + (dirX / dLen) * (W * 0.26);
          bn.cy = anchor.cy + (dirY / dLen) * (H * 0.28);
        }
      }
    } else if (hub) {
      // Hub-and-spoke / fan-out topology (e.g. central dispatcher/router)
      var hubX = W * 0.43;
      var hubY = H * 0.45;
      hub.cx = hubX;
      hub.cy = hubY;

      // Put the origin feeder (if distinct from hub) cleanly on the west
      var spokes = [];
      for (var si = 0; si < n; si++) {
        var sp = placed[si];
        if (sp === hub) continue;
        if (sp === origin) {
          sp.cx = W * 0.13;
          sp.cy = H * 0.43;
        } else {
          spokes.push(sp);
        }
      }
      // Sort spokes: high-multiplicity links get the spacious lower/south-east arc,
      // then order others by first traversal step around the east fan
      spokes.sort(function (a, b) {
        var ma = hub.pairCounts[a.id] || 0;
        var mb = hub.pairCounts[b.id] || 0;
        if (ma !== mb) return mb - ma;
        return a.firstStep - b.firstStep;
      });
      var spokeAngles;
      if (spokes.length === 3) {
        // Spacious asymmetric organic fan: south-center (multi-edge), upper-east, lower-east
        spokeAngles = [Math.PI * 0.44, -Math.PI * 0.22, Math.PI * 0.13];
      } else if (spokes.length === 2) {
        spokeAngles = [-Math.PI * 0.24, Math.PI * 0.28];
      } else {
        spokeAngles = [];
        for (var sa = 0; sa < spokes.length; sa++) {
          var fracA = spokes.length === 1 ? 0 : (sa / (spokes.length - 1)) - 0.5;
          spokeAngles.push(fracA * Math.PI * 1.15);
        }
      }
      for (var sk = 0; sk < spokes.length; sk++) {
        var angS = spokeAngles[sk];
        var mult = hub.pairCounts[spokes[sk].id] || 1;
        var rxS = W * (mult >= 2 ? 0.30 : 0.34) * (sk % 2 === 0 ? 1.0 : 0.95);
        var ryS = H * (mult >= 2 ? 0.38 : 0.32);
        spokes[sk].cx = hubX + Math.cos(angS) * rxS;
        spokes[sk].cy = hubY + Math.sin(angS) * ryS;
      }
    } else {
      // General DAG / pipeline: flow organically left-to-right along a gentle
      // undulating curve, branching multi-edge or side probes cleanly above/below
      var layers = [];
      for (var li = 0; li <= maxDepth; li++) layers.push([]);
      for (var lj = 0; lj < n; lj++) layers[placed[lj].depth].push(placed[lj]);

      var activeLayers = layers.filter(function (arr) { return arr.length > 0; });
      var L = activeLayers.length;
      for (var lIdx = 0; lIdx < L; lIdx++) {
        var bucket = activeLayers[lIdx];
        bucket.sort(function (a, b) { return a.firstStep - b.firstStep; });
        var fx = L === 1 ? 0.5 : 0.13 + (lIdx / (L - 1)) * 0.74;
        for (var bIdx = 0; bIdx < bucket.length; bIdx++) {
          var nd = bucket[bIdx];
          if (bucket.length === 1) {
            // Natural organic vertical wave rather than a flat horizontal line
            var wave = n === 2 ? (lIdx === 0 ? 0.46 : 0.54) : (0.50 + Math.sin(lIdx * 1.65 + 0.5) * 0.24);
            nd.cx = W * fx;
            nd.cy = H * wave;
          } else {
            // Fan siblings vertically with slight horizontal stagger so edges have length
            var vFrac = (bIdx + 0.5) / bucket.length;
            var spreadY = 0.18 + vFrac * 0.64;
            var xStagger = (bIdx % 2 === 0 ? -0.05 : 0.06);
            nd.cx = W * Math.max(0.12, Math.min(0.88, fx + xStagger));
            nd.cy = H * spreadY;
          }
        }
      }
    }

    // ---- Stage 2: Deterministic offscreen force-directed organic polish ----
    // Gently balances link lengths, repels nodes away from non-incident edges
    // and guarantees comfortable breathing room with zero live drift.
    var idealBase = narrow ? 105 : Math.min(W * 0.29, 215);
    var padX = narrow ? 16 : 24;
    var padY = narrow ? 28 : 30;
    var iters = 130;

    for (var it = 0; it < iters; it++) {
      var temp = 1 - (it / iters);
      var stepScale = 0.26 * (0.25 + 0.75 * temp);
      var fxArr = new Array(n);
      var fyArr = new Array(n);
      for (var z = 0; z < n; z++) { fxArr[z] = 0; fyArr[z] = 0; }

      // 1. Box-aware pairwise repulsion (keeps nodes spaciously separated)
      for (var p1 = 0; p1 < n; p1++) {
        for (var p2 = p1 + 1; p2 < n; p2++) {
          var n1 = placed[p1];
          var n2 = placed[p2];
          var dx = n2.cx - n1.cx;
          var dy = n2.cy - n1.cy;
          if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
            dx = (p1 % 2 === 0 ? 1 : -1) * 2;
            dy = 1.5;
          }
          var minDx = (n1.w + n2.w) * 0.5 + (narrow ? 28 : 54);
          var minDy = (n1.h + n2.h) * 0.5 + (narrow ? 46 : 58);
          var nx = dx / minDx;
          var ny = dy / minDy;
          var ellDist = Math.hypot(nx, ny) || 0.01;
          if (ellDist < 1.65) {
            var rep = (1.65 - ellDist) / (ellDist * ellDist + 0.18);
            var rx = (dx / Math.max(8, Math.hypot(dx, dy))) * rep * 22;
            var ry = (dy / Math.max(8, Math.hypot(dx, dy))) * rep * 22;
            fxArr[p1] -= rx; fyArr[p1] -= ry;
            fxArr[p2] += rx; fyArr[p2] += ry;
          }
        }
      }

      // 2. Edge springs (longer rest span where parallel edges need wide curves)
      for (var ueIdx = 0; ueIdx < undirEdges.length; ueIdx++) {
        var uEdge = undirEdges[ueIdx];
        var aN = uEdge.u;
        var bN = uEdge.v;
        var edx = bN.cx - aN.cx;
        var edy = bN.cy - aN.cy;
        var dist = Math.hypot(edx, edy) || 1;
        var targetLen = idealBase + (uEdge.count - 1) * (narrow ? 20 : 34);
        var diff = dist - targetLen;
        var pull = diff * 0.048;
        var ux = edx / dist;
        var uy = edy / dist;
        fxArr[aN.index] += ux * pull;
        fyArr[aN.index] += uy * pull;
        fxArr[bN.index] -= ux * pull;
        fyArr[bN.index] -= uy * pull;

        // 3. Repel non-incident nodes away from this edge's corridor
        for (var ck2 = 0; ck2 < n; ck2++) {
          var other = placed[ck2];
          if (other === aN || other === bN) continue;
          var tProj = ((other.cx - aN.cx) * edx + (other.cy - aN.cy) * edy) / (dist * dist);
          if (tProj > 0.08 && tProj < 0.92) {
            var projX = aN.cx + tProj * edx;
            var projY = aN.cy + tProj * edy;
            var ox = other.cx - projX;
            var oy = other.cy - projY;
            var oDist = Math.hypot(ox, oy) || 1;
            var clearR = Math.max(other.w * 0.45, other.h) + 34;
            if (oDist < clearR) {
              var pushE = (clearR - oDist) * 0.22;
              fxArr[ck2] += (ox / oDist) * pushE;
              fyArr[ck2] += (oy / oDist) * pushE;
            }
          }
        }
      }

      // 4. Gentle reading-direction anchor (origin leans left on desktop, top on portrait)
      if (!narrow) {
        var desiredOx = W * 0.14;
        if (origin.cx > desiredOx) {
          fxArr[origin.index] -= (origin.cx - desiredOx) * 0.035;
        }
      } else {
        var desiredOy = 52;
        if (origin.cy > desiredOy) {
          fyArr[origin.index] -= (origin.cy - desiredOy) * 0.05;
        }
      }

      // 5. Soft wall containment + gentle centering
      for (var wi = 0; wi < n; wi++) {
        var ndW = placed[wi];
        var minX = ndW.w * 0.5 + padX;
        var maxX = W - ndW.w * 0.5 - padX;
        var minY = ndW.h * 0.5 + padY;
        var maxY = H - ndW.h * 0.5 - padY;
        if (ndW.cx < minX) fxArr[wi] += (minX - ndW.cx) * 0.45;
        if (ndW.cx > maxX) fxArr[wi] -= (ndW.cx - maxX) * 0.45;
        if (ndW.cy < minY) fyArr[wi] += (minY - ndW.cy) * 0.45;
        if (ndW.cy > maxY) fyArr[wi] -= (ndW.cy - maxY) * 0.45;

        // Clamp step displacement so motion stays smooth and well-behaved
        var mag = Math.hypot(fxArr[wi], fyArr[wi]);
        var maxStep = 14 * stepScale;
        if (mag > maxStep) {
          fxArr[wi] = (fxArr[wi] / mag) * maxStep;
          fyArr[wi] = (fyArr[wi] / mag) * maxStep;
        } else {
          fxArr[wi] *= stepScale;
          fyArr[wi] *= stepScale;
        }
        ndW.cx += fxArr[wi];
        ndW.cy += fyArr[wi];
      }
    }

    // ---- Stage 3: Fit cleanly inside viewBox + hard non-overlap pass -------
    var minBx = Infinity, maxBx = -Infinity, minBy = Infinity, maxBy = -Infinity;
    for (var fi2 = 0; fi2 < n; fi2++) {
      var pf = placed[fi2];
      minBx = Math.min(minBx, pf.cx - pf.w * 0.5);
      maxBx = Math.max(maxBx, pf.cx + pf.w * 0.5);
      minBy = Math.min(minBy, pf.cy - pf.h * 0.5);
      maxBy = Math.max(maxBy, pf.cy + pf.h * 0.5);
    }
    var availW = W - padX * 2;
    var availH = H - padY * 2;
    var curW = Math.max(1, maxBx - minBx);
    var curH = Math.max(1, maxBy - minBy);
    var scaleX = curW > availW ? (availW / curW) : Math.min(1.18, availW / Math.max(availW * 0.72, curW));
    var scaleY = curH > availH ? (availH / curH) : Math.min(1.15, availH / Math.max(availH * 0.68, curH));
    var midBx = (minBx + maxBx) * 0.5;
    var midBy = (minBy + maxBy) * 0.5;

    for (var fi3 = 0; fi3 < n; fi3++) {
      var pf2 = placed[fi3];
      pf2.cx = W * 0.5 + (pf2.cx - midBx) * scaleX;
      pf2.cy = H * 0.5 + (pf2.cy - midBy) * scaleY;
      pf2.cx = Math.max(pf2.w * 0.5 + padX, Math.min(W - pf2.w * 0.5 - padX, pf2.cx));
      pf2.cy = Math.max(pf2.h * 0.5 + padY, Math.min(H - pf2.h * 0.5 - padY, pf2.cy));
    }

    // Final exact non-overlap resolution
    for (var pass = 0; pass < 16; pass++) {
      var anyHit = false;
      for (var a1 = 0; a1 < n; a1++) {
        for (var b1 = a1 + 1; b1 < n; b1++) {
          var na = placed[a1];
          var nb = placed[b1];
          var needX = (na.w + nb.w) * 0.5 + 24;
          var needY = (na.h + nb.h) * 0.5 + 26;
          var ddx = nb.cx - na.cx;
          var ddy = nb.cy - na.cy;
          if (Math.abs(ddx) < needX && Math.abs(ddy) < needY) {
            anyHit = true;
            var ovX = needX - Math.abs(ddx);
            var ovY = needY - Math.abs(ddy);
            if (ovY <= ovX) {
              var sy = (ddy >= 0 ? 1 : -1) * (ovY * 0.52);
              na.cy -= sy; nb.cy += sy;
            } else {
              var sx = (ddx >= 0 ? 1 : -1) * (ovX * 0.52);
              na.cx -= sx; nb.cx += sx;
            }
          }
        }
      }
      if (!anyHit) break;
      for (var c1 = 0; c1 < n; c1++) {
        var pc = placed[c1];
        pc.cx = Math.max(pc.w * 0.5 + padX, Math.min(W - pc.w * 0.5 - padX, pc.cx));
        pc.cy = Math.max(pc.h * 0.5 + padY, Math.min(H - pc.h * 0.5 - padY, pc.cy));
      }
    }

    return { width: W, height: H, nodes: placed, narrow: narrow, originId: originId };
  }

  // Read the shared pill/node corner radius from CSS (--radius-pill in tokens.css),
  // clamped to half the node height so setting --radius-pill: 999px draws full capsules.
  function readNodeCornerRadius(nodeH) {
    var maxR = nodeH * 0.5;
    try {
      var cs = window.getComputedStyle(document.documentElement);
      var raw = cs.getPropertyValue("--radius-pill").trim();
      if (raw) {
        var val = parseFloat(raw);
        if (isFinite(val) && val >= 0) {
          if (raw.endsWith("rem")) {
            val *= parseFloat(cs.fontSize) || 16;
          }
          return Math.min(maxR, val);
        }
      }
    } catch (_) {}
    return Math.min(maxR, 6);
  }

  // Exact exit point on a rounded-rectangle node perimeter (offset outward by pad)
  // along the ray from node centre toward (tx, ty). Works for any corner radius
  // from 0 up to h / 2 (full capsule) without ever hitting an interior circle arc.
  function roundedRectEdgePoint(node, tx, ty, pad, cornerR) {
    var dx = tx - node.cx;
    var dy = ty - node.cy;
    var p = pad || 0;
    var hw = node.w * 0.5 + p;
    var hh = node.h * 0.5 + p;
    if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) {
      return { x: node.cx + hw, y: node.cy };
    }
    var baseR = Math.max(0, Math.min(cornerR, node.w * 0.5, node.h * 0.5));
    var r = Math.min(baseR + p, hw, hh);
    var ix = Math.max(0, hw - r);
    var iy = Math.max(0, hh - r);
    var ax = Math.abs(dx);
    var ay = Math.abs(dy);
    var t = Infinity;

    if (ay > 1e-6) {
      var tyHit = hh / ay;
      if (ax * tyHit <= ix + 1e-6) {
        t = tyHit;
      }
    }
    if (!isFinite(t) && ax > 1e-6) {
      var txHit = hw / ax;
      if (ay * txHit <= iy + 1e-6) {
        t = txHit;
      }
    }
    if (!isFinite(t) && r > 1e-6) {
      var a = ax * ax + ay * ay;
      var dot = ax * ix + ay * iy;
      var c = ix * ix + iy * iy - r * r;
      var disc = Math.max(0, dot * dot - a * c);
      t = (dot + Math.sqrt(disc)) / a;
    }
    if (!isFinite(t)) {
      var sx = ax > 1e-6 ? hw / ax : 1e9;
      var sy = ay > 1e-6 ? hh / ay : 1e9;
      t = Math.min(sx, sy);
    }
    return { x: node.cx + dx * t, y: node.cy + dy * t };
  }

  // Exact De Casteljau prefix of a cubic Bezier stopping trimPx before p3 so the
  // stroke terminates cleanly inside the arrowhead body without blunting its tip.
  function trimCubicEnd(p0, p1, p2, p3, trimPx) {
    var chord = Math.hypot(p3.x - p0.x, p3.y - p0.y);
    if (chord <= trimPx * 2) {
      return { p0: p0, p1: p1, p2: p2, p3: p3 };
    }
    var lo = 0.5;
    var hi = 1.0;
    for (var k = 0; k < 10; k++) {
      var mid = (lo + hi) * 0.5;
      var pt = cubicPoint(p0, p1, p2, p3, mid);
      if (Math.hypot(p3.x - pt.x, p3.y - pt.y) > trimPx) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    var t = (lo + hi) * 0.5;
    function lerp(a, b, u) {
      return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    }
    var q0 = lerp(p0, p1, t);
    var q1 = lerp(p1, p2, t);
    var q2 = lerp(p2, p3, t);
    var r0 = lerp(q0, q1, t);
    var r1 = lerp(q1, q2, t);
    var s0 = lerp(r0, r1, t);
    return { p0: p0, p1: q0, p2: r0, p3: s0 };
  }

  function cubicPoint(p0, p1, p2, p3, t) {
    var mt = 1 - t;
    var mt2 = mt * mt;
    var t2 = t * t;
    return {
      x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
      y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y
    };
  }

  function pointToRectDist(px, py, node) {
    var dx = Math.max(Math.abs(px - node.cx) - node.w * 0.5, 0);
    var dy = Math.max(Math.abs(py - node.cy) - node.h * 0.5, 0);
    return Math.hypot(dx, dy);
  }

  function buildArrowPath(tipX, tipY, angleRad) {
    // Crisp, sculpted directional arrowhead oriented to the curve arrival tangent
    var len = 10.5;
    var halfW = 4.8;
    var cos = Math.cos(angleRad);
    var sin = Math.sin(angleRad);
    var bx = tipX - cos * len;
    var by = tipY - sin * len;
    var notchX = tipX - cos * (len * 0.78);
    var notchY = tipY - sin * (len * 0.78);
    var lx = bx - sin * halfW;
    var ly = by + cos * halfW;
    var rx = bx + sin * halfW;
    var ry = by - cos * halfW;
    return "M " + tipX.toFixed(1) + " " + tipY.toFixed(1) +
           " L " + lx.toFixed(1) + " " + ly.toFixed(1) +
           " L " + notchX.toFixed(1) + " " + notchY.toFixed(1) +
           " L " + rx.toFixed(1) + " " + ry.toFixed(1) + " Z";
  }

  function createFlowDiagram(opts) {
    // opts: { host, title, nodes: [{id, label}], edges: [{index, fromId, toId, message, reply}],
    //         showBadges (default true), onSelect, onHover, onLeave, onStepPropagate, showReplay }
    var host = opts.host;
    var nodes = opts.nodes;
    var edges = opts.edges;
    var showBadges = opts.showBadges !== false;
    if (!host || !nodes.length) return null;

    var state = {
      drawn: false,
      playing: false,
      timers: [],
      pulseRafs: [],
      nodeEls: Object.create(null),
      edgeEls: [],
      layout: null
    };

    var headBar = document.createElement("div");
    headBar.className = "flow-diagram-bar";
    var caption = document.createElement("span");
    caption.className = "flow-diagram-caption";
    caption.textContent = opts.caption || "Signal flow — hover or focus any node, step, or part to trace links";
    headBar.appendChild(caption);

    var replayBtn = null;
    if (opts.showReplay !== false) {
      replayBtn = document.createElement("button");
      replayBtn.type = "button";
      replayBtn.className = "btn btn--ghost btn--sm flow-replay-btn";
      replayBtn.textContent = "Replay flow";
      replayBtn.setAttribute("aria-label", "Replay signal propagation for " + (opts.title || "diagram"));
      headBar.appendChild(replayBtn);
    }

    var svgWrap = document.createElement("div");
    svgWrap.className = "flow-diagram-svg-wrap";

    host.innerHTML = "";
    host.appendChild(headBar);
    host.appendChild(svgWrap);

    function clearTimers() {
      for (var i = 0; i < state.timers.length; i++) clearTimeout(state.timers[i]);
      state.timers = [];
      for (var j = 0; j < state.pulseRafs.length; j++) cancelAnimationFrame(state.pulseRafs[j]);
      state.pulseRafs = [];
    }

    // Travel a standalone signal packet along an already-drawn edge (for hover/click)
    function sendSignalPacket(edgeObj, durationMs) {
      if (isReduced() || !edgeObj || !edgeObj.path || !edgeObj.pulse) return;
      var len = edgeObj.length || edgeObj.path.getTotalLength();
      var pulse = edgeObj.pulse;
      pulse.setAttribute("opacity", "1");
      var start = 0;
      function frame(ts) {
        if (document.hidden || isReduced()) {
          pulse.setAttribute("opacity", "0");
          return;
        }
        if (!start) start = ts;
        var raw = Math.min(1, (ts - start) / durationMs);
        var t = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
        var pt = edgeObj.path.getPointAtLength(len * t);
        pulse.setAttribute("cx", pt.x.toFixed(1));
        pulse.setAttribute("cy", pt.y.toFixed(1));
        if (raw < 1) {
          state.pulseRafs.push(requestAnimationFrame(frame));
        } else {
          pulse.setAttribute("opacity", "0");
        }
      }
      state.pulseRafs.push(requestAnimationFrame(frame));
    }

    // Unified self-drawing edge + signal pulse + arriving arrowhead timeline:
    // stroke, pulse dot, step badge (at midpoint) and arrowhead (at arrival) stay
    // locked to the same frame so an arrowhead never shows ahead of its line.
    function animateEdgeDraw(edgeObj, durationMs, onArrive) {
      var len = edgeObj.length || edgeObj.path.getTotalLength() || 120;
      var pulse = edgeObj.pulse;
      edgeObj.el.classList.add("is-drawn", "is-igniting");
      edgeObj.path.setAttribute("stroke-dasharray", len.toFixed(1));
      edgeObj.path.setAttribute("stroke-dashoffset", len.toFixed(1));
      pulse.setAttribute("opacity", "1");
      var midShown = false;
      var arrowShown = false;
      var start = 0;

      function frame(ts) {
        if (document.hidden || isReduced()) {
          edgeObj.el.classList.remove("is-waiting-badge", "is-waiting-arrow", "is-igniting");
          edgeObj.el.classList.add("is-mid", "is-arrived");
          if (edgeObj.reply) {
            edgeObj.path.setAttribute("stroke-dasharray", "5.5 4.5");
          } else {
            edgeObj.path.removeAttribute("stroke-dasharray");
          }
          edgeObj.path.removeAttribute("stroke-dashoffset");
          pulse.setAttribute("opacity", "0");
          if (onArrive) onArrive();
          return;
        }
        if (!start) start = ts;
        var raw = Math.min(1, (ts - start) / durationMs);
        // Smooth organic cubic ease-out-in
        var eased = raw < 0.5
          ? 2.2 * raw * raw
          : 1 - Math.pow(-2 * raw + 2, 2.2) / 2;
        if (eased > 1) eased = 1;

        var drawnLen = len * eased;
        edgeObj.path.setAttribute("stroke-dashoffset", (len - drawnLen).toFixed(1));

        var pt = edgeObj.path.getPointAtLength(drawnLen);
        pulse.setAttribute("cx", pt.x.toFixed(1));
        pulse.setAttribute("cy", pt.y.toFixed(1));

        if (!midShown && eased >= 0.48) {
          midShown = true;
          edgeObj.el.classList.remove("is-waiting-badge");
          edgeObj.el.classList.add("is-mid");
        }
        if (!arrowShown && eased >= 0.90) {
          arrowShown = true;
          edgeObj.el.classList.remove("is-waiting-arrow");
          edgeObj.el.classList.add("is-arrived");
        }

        if (raw < 1) {
          state.pulseRafs.push(requestAnimationFrame(frame));
        } else {
          edgeObj.el.classList.remove("is-waiting-badge", "is-waiting-arrow");
          edgeObj.el.classList.add("is-mid", "is-arrived");
          if (edgeObj.reply) {
            edgeObj.path.setAttribute("stroke-dasharray", "5.5 4.5");
          } else {
            edgeObj.path.removeAttribute("stroke-dasharray");
          }
          edgeObj.path.removeAttribute("stroke-dashoffset");
          pulse.setAttribute("opacity", "0");
          if (onArrive) onArrive();
        }
      }
      state.pulseRafs.push(requestAnimationFrame(frame));
    }

    function renderSvg(animateNow) {
      clearTimers();
      state.nodeEls = Object.create(null);
      state.edgeEls = [];

      var containerW = svgWrap.clientWidth || host.clientWidth || 680;
      var layout = computeNetworkLayout(nodes, edges, containerW);
      state.layout = layout;
      var nodeRadius = readNodeCornerRadius(layout.nodes.length ? layout.nodes[0].h : 38);

      var nodeById = Object.create(null);
      var graphCx = 0, graphCy = 0;
      for (var ni = 0; ni < layout.nodes.length; ni++) {
        nodeById[layout.nodes[ni].id] = layout.nodes[ni];
        graphCx += layout.nodes[ni].cx;
        graphCy += layout.nodes[ni].cy;
      }
      graphCx /= Math.max(1, layout.nodes.length);
      graphCy /= Math.max(1, layout.nodes.length);

      var svg = svgEl("svg", {
        class: "flow-svg",
        viewBox: "0 0 " + layout.width + " " + layout.height,
        role: "img",
        "aria-label": opts.title ? opts.title + " flow diagram" : "Flow diagram"
      });

      // Subtle architectural backdrop dots inside the fixed canvas
      var bgGroup = svgEl("g", { class: "flow-bg-dots", "aria-hidden": "true" });
      for (var gx = 20; gx < layout.width - 10; gx += 30) {
        for (var gy = 18; gy < layout.height - 10; gy += 30) {
          bgGroup.appendChild(svgEl("circle", { cx: gx, cy: gy, r: "0.85" }));
        }
      }
      svg.appendChild(bgGroup);

      var edgeLayer = svgEl("g", { class: "flow-edges" });
      var nodeLayer = svgEl("g", { class: "flow-nodes" });
      var badgeLayer = svgEl("g", { class: "flow-badges" });
      var pulseLayer = svgEl("g", { class: "flow-pulses", "aria-hidden": "true" });
      svg.appendChild(edgeLayer);
      svg.appendChild(nodeLayer);
      svg.appendChild(badgeLayer);
      svg.appendChild(pulseLayer);

      // Group edges by unordered node pair so parallel messages fan smoothly apart
      var pairBuckets = Object.create(null);
      for (var ei = 0; ei < edges.length; ei++) {
        var ed = edges[ei];
        var key = ed.fromId < ed.toId ? (ed.fromId + "||" + ed.toId) : (ed.toId + "||" + ed.fromId);
        if (!pairBuckets[key]) pairBuckets[key] = [];
        pairBuckets[key].push(ei);
      }

      // Compute all cubic Bezier geometries first so badges can avoid both
      // nodes and every other edge's trajectory
      var routedEdges = [];
      for (var ej = 0; ej < edges.length; ej++) {
        var edge = edges[ej];
        var fromNode = nodeById[edge.fromId];
        var toNode = nodeById[edge.toId];
        if (!fromNode || !toNode) continue;

        var pKey = edge.fromId < edge.toId ? (edge.fromId + "||" + edge.toId) : (edge.toId + "||" + edge.fromId);
        var bucket = pairBuckets[pKey];
        var slot = bucket.indexOf(ej);
        var spread = slot - (bucket.length - 1) * 0.5;

        var p0, p1, p2, p3, dStr, hitStr;
        if (fromNode === toNode) {
          p0 = { x: fromNode.cx + fromNode.w * 0.30, y: fromNode.cy - fromNode.h * 0.5 - 0.5 };
          p3 = { x: fromNode.cx + fromNode.w * 0.5 + 0.8, y: fromNode.cy + fromNode.h * 0.14 };
          p1 = { x: p0.x + 42, y: p0.y - 44 };
          p2 = { x: p3.x + 54, y: p3.y - 10 };
          var trimmedSelf = trimCubicEnd(p0, p1, p2, p3, 6.0);
          hitStr = "M " + p0.x.toFixed(1) + " " + p0.y.toFixed(1) +
                   " C " + p1.x.toFixed(1) + " " + p1.y.toFixed(1) + ", " +
                   p2.x.toFixed(1) + " " + p2.y.toFixed(1) + ", " +
                   p3.x.toFixed(1) + " " + p3.y.toFixed(1);
          dStr = "M " + trimmedSelf.p0.x.toFixed(1) + " " + trimmedSelf.p0.y.toFixed(1) +
                 " C " + trimmedSelf.p1.x.toFixed(1) + " " + trimmedSelf.p1.y.toFixed(1) + ", " +
                 trimmedSelf.p2.x.toFixed(1) + " " + trimmedSelf.p2.y.toFixed(1) + ", " +
                 trimmedSelf.p3.x.toFixed(1) + " " + trimmedSelf.p3.y.toFixed(1);
        } else {
          var dx = toNode.cx - fromNode.cx;
          var dy = toNode.cy - fromNode.cy;
          var dist = Math.hypot(dx, dy) || 1;
          var ux = dx / dist;
          var uy = dy / dist;

          // Consistent pair normal so parallel edges fan cleanly on opposite sides
          var signFlip = edge.fromId < edge.toId ? 1 : -1;
          var px = -uy * signFlip;
          var py =  ux * signFlip;

          var bow;
          if (bucket.length === 1) {
            // Single edge bows gently outward away from graph centre so loops
            // and networks open naturally with generous flow
            var midRawX = (fromNode.cx + toNode.cx) * 0.5;
            var midRawY = (fromNode.cy + toNode.cy) * 0.5;
            var outDot = (midRawX - graphCx) * px + (midRawY - graphCy) * py;
            var outSign = outDot >= 0 ? 1 : -1;
            bow = outSign * Math.max(20, Math.min(48, dist * 0.16));
          } else {
            // Parallel edges fan widely into graceful nested arcs
            var spacing = Math.max(36, Math.min(54, dist * 0.23));
            bow = spread * spacing;
            if (Math.abs(bow) < 10) {
              // Middle edge of a 3-edge bundle takes a subtle curve rather than a stiff ruler line
              bow = (edge.reply ? -14 : 14) * signFlip;
            }
          }

          // Helper to build cubic geometry for a candidate perpendicular bow
          function buildCubicForBow(candBow) {
            var h1x = fromNode.cx + dx * 0.28 + px * (candBow * 1.18);
            var h1y = fromNode.cy + dy * 0.28 + py * (candBow * 1.18);
            var h2x = fromNode.cx + dx * 0.72 + px * (candBow * 1.08);
            var h2y = fromNode.cy + dy * 0.72 + py * (candBow * 1.08);
            h1x = Math.max(16, Math.min(layout.width - 16, h1x));
            h2x = Math.max(16, Math.min(layout.width - 16, h2x));
            h1y = Math.max(18, Math.min(layout.height - 18, h1y));
            h2y = Math.max(18, Math.min(layout.height - 18, h2y));
            var sp0 = roundedRectEdgePoint(fromNode, h1x, h1y, 0.5, nodeRadius);
            var sp3 = roundedRectEdgePoint(toNode, h2x, h2y, 0.8, nodeRadius);
            return { p0: sp0, p1: { x: h1x, y: h1y }, p2: { x: h2x, y: h2y }, p3: sp3 };
          }

          function minObstacleClearance(cub) {
            var minD = Infinity;
            var ts = [0.22, 0.36, 0.50, 0.64, 0.78];
            for (var oi = 0; oi < layout.nodes.length; oi++) {
              var other = layout.nodes[oi];
              if (other === fromNode || other === toNode) continue;
              for (var ti = 0; ti < ts.length; ti++) {
                var pt = cubicPoint(cub.p0, cub.p1, cub.p2, cub.p3, ts[ti]);
                var d = pointToRectDist(pt.x, pt.y, other);
                if (d < minD) minD = d;
              }
            }
            return minD;
          }

          var chosen = buildCubicForBow(bow);
          var bestClear = minObstacleClearance(chosen);
          if (bestClear < 22) {
            var baseMag = Math.max(Math.abs(bow), 34);
            var candidates = bucket.length === 1
              ? [bow, -bow, baseMag * 1.8, -baseMag * 1.8, baseMag * 2.8, -baseMag * 2.8]
              : [bow, bow + 48, bow - 48, bow + 88, bow - 88];
            for (var ci = 0; ci < candidates.length; ci++) {
              var tryCub = buildCubicForBow(candidates[ci]);
              var clr = minObstacleClearance(tryCub);
              if (clr > bestClear) {
                bestClear = clr;
                chosen = tryCub;
                if (clr >= 26) break;
              }
            }
          }

          p0 = chosen.p0;
          p1 = chosen.p1;
          p2 = chosen.p2;
          p3 = chosen.p3;

          var trimmed = trimCubicEnd(p0, p1, p2, p3, 6.0);
          hitStr = "M " + p0.x.toFixed(1) + " " + p0.y.toFixed(1) +
                   " C " + p1.x.toFixed(1) + " " + p1.y.toFixed(1) + ", " +
                   p2.x.toFixed(1) + " " + p2.y.toFixed(1) + ", " +
                   p3.x.toFixed(1) + " " + p3.y.toFixed(1);
          dStr = "M " + trimmed.p0.x.toFixed(1) + " " + trimmed.p0.y.toFixed(1) +
                 " C " + trimmed.p1.x.toFixed(1) + " " + trimmed.p1.y.toFixed(1) + ", " +
                 trimmed.p2.x.toFixed(1) + " " + trimmed.p2.y.toFixed(1) + ", " +
                 trimmed.p3.x.toFixed(1) + " " + trimmed.p3.y.toFixed(1);
        }

        // Pre-sample points along the curve for collision-free badge placement
        var samples = [];
        for (var sm = 1; sm <= 9; sm++) {
          samples.push(cubicPoint(p0, p1, p2, p3, sm / 10));
        }

        routedEdges.push({
          edge: edge,
          fromNode: fromNode,
          toNode: toNode,
          p0: p0, p1: p1, p2: p2, p3: p3,
          dStr: dStr,
          hitStr: hitStr,
          samples: samples,
          arrowAngle: Math.atan2(p3.y - p2.y, p3.x - p2.x)
        });
      }

      // Place numbered step badges at the highest-clearance point along each curve
      var placedBadges = [];
      for (var rb = 0; rb < routedEdges.length; rb++) {
        var re = routedEdges[rb];
        var bestPt = cubicPoint(re.p0, re.p1, re.p2, re.p3, 0.5);
        if (showBadges) {
          var bestScore = -Infinity;
          var tCands = [0.50, 0.44, 0.56, 0.38, 0.62, 0.33, 0.67];
          for (var tc = 0; tc < tCands.length; tc++) {
            var cand = cubicPoint(re.p0, re.p1, re.p2, re.p3, tCands[tc]);
            var minNodeD = Infinity;
            for (var nn = 0; nn < layout.nodes.length; nn++) {
              minNodeD = Math.min(minNodeD, pointToRectDist(cand.x, cand.y, layout.nodes[nn]));
            }
            var minBadgeD = Infinity;
            for (var pb = 0; pb < placedBadges.length; pb++) {
              minBadgeD = Math.min(minBadgeD, Math.hypot(cand.x - placedBadges[pb].x, cand.y - placedBadges[pb].y));
            }
            var minEdgeD = Infinity;
            for (var oe = 0; oe < routedEdges.length; oe++) {
              if (oe === rb) continue;
              var oSamps = routedEdges[oe].samples;
              for (var os = 0; os < oSamps.length; os++) {
                minEdgeD = Math.min(minEdgeD, Math.hypot(cand.x - oSamps[os].x, cand.y - oSamps[os].y));
              }
            }
            // Prefer central placement when clearances are healthy, penalise crowding heavily
            var centerBias = -Math.abs(tCands[tc] - 0.5) * 14;
            var score = Math.min(minNodeD, 36) * 2.2 + Math.min(minBadgeD, 40) * 3.0 + Math.min(minEdgeD, 28) * 1.4 + centerBias;
            if (score > bestScore) {
              bestScore = score;
              bestPt = cand;
            }
          }
          placedBadges.push(bestPt);
        }
        re.badgePt = bestPt;
      }

      // Build SVG edge elements (with explicit waiting arrowheads)
      for (var ek = 0; ek < routedEdges.length; ek++) {
        var rEdge = routedEdges[ek];
        var eData = rEdge.edge;
        var gEdge = svgEl("g", {
          class: "flow-edge" + (eData.reply ? " flow-edge--reply" : ""),
          tabindex: "0",
          role: "button",
          "data-flow-edge": String(eData.index),
          "aria-label": (eData.index + 1) + ". " + rEdge.fromNode.label + " to " + rEdge.toNode.label + ": " + (eData.message || "")
        });

        var hitPath = svgEl("path", { d: rEdge.hitStr, class: "flow-edge-hit" });
        var visPath = svgEl("path", { d: rEdge.dStr, class: "flow-edge-path" });
        var arrowPath = svgEl("path", {
          d: buildArrowPath(rEdge.p3.x, rEdge.p3.y, rEdge.arrowAngle),
          class: "flow-arrowhead",
          "aria-hidden": "true"
        });

        var titleEl = svgEl("title");
        titleEl.textContent = (eData.index + 1) + ". " + rEdge.fromNode.label + " → " + rEdge.toNode.label + (eData.message ? ": " + eData.message : "");
        gEdge.appendChild(titleEl);
        gEdge.appendChild(hitPath);
        gEdge.appendChild(visPath);
        gEdge.appendChild(arrowPath);

        var badgeG = null;
        if (showBadges) {
          badgeG = svgEl("g", {
            class: "flow-badge",
            transform: "translate(" + rEdge.badgePt.x.toFixed(1) + "," + rEdge.badgePt.y.toFixed(1) + ")"
          });
          badgeG.appendChild(svgEl("circle", { r: "10.5", class: "flow-badge-bg" }));
          var badgeTxt = svgEl("text", {
            class: "flow-badge-num",
            "text-anchor": "middle",
            "dominant-baseline": "central"
          });
          badgeTxt.textContent = String(eData.index + 1);
          badgeG.appendChild(badgeTxt);
          gEdge.appendChild(badgeG);
        }

        edgeLayer.appendChild(gEdge);

        var pulseDot = svgEl("circle", { r: "4", class: "flow-pulse", opacity: "0" });
        pulseLayer.appendChild(pulseDot);

        var edgeObj = {
          index: eData.index,
          fromId: eData.fromId,
          toId: eData.toId,
          el: gEdge,
          path: visPath,
          arrow: arrowPath,
          badge: badgeG,
          pulse: pulseDot,
          reply: !!eData.reply,
          length: 0
        };
        state.edgeEls.push(edgeObj);

        (function (eObj) {
          gEdge.addEventListener("pointerenter", function (ev) {
            if (ev.pointerType === "touch") return;
            if (opts.onHover) opts.onHover({ type: "edge", index: eObj.index });
            sendSignalPacket(eObj, 420);
          });
          gEdge.addEventListener("pointerleave", function (ev) {
            if (ev.pointerType === "touch") return;
            if (opts.onLeave) opts.onLeave();
          });
          gEdge.addEventListener("focus", function () {
            if (opts.onHover) opts.onHover({ type: "edge", index: eObj.index });
          });
          gEdge.addEventListener("blur", function () {
            if (opts.onLeave) opts.onLeave();
          });
          gEdge.addEventListener("click", function (ev) {
            ev.stopPropagation();
            if (opts.onSelect) opts.onSelect({ type: "edge", index: eObj.index });
            sendSignalPacket(eObj, 420);
          });
          gEdge.addEventListener("keydown", function (ev) {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              if (opts.onSelect) opts.onSelect({ type: "edge", index: eObj.index });
              sendSignalPacket(eObj, 420);
            }
          });
        })(edgeObj);
      }

      // Render participant / component nodes using the shared pill/node corner radius
      for (var nk = 0; nk < layout.nodes.length; nk++) {
        var nd = layout.nodes[nk];
        var isOrigin = nd.id === layout.originId;
        var rEff = Math.min(nodeRadius, nd.w * 0.5, nd.h * 0.5);
        var radius = rEff.toFixed(1);
        var gNode = svgEl("g", {
          class: "flow-node" + (isOrigin ? " flow-node--origin" : ""),
          tabindex: "0",
          role: "button",
          "data-flow-node": nd.id,
          "aria-label": nd.label + (isOrigin ? " (starting point)" : ""),
          transform: "translate(" + (nd.cx - nd.w * 0.5).toFixed(1) + "," + (nd.cy - nd.h * 0.5).toFixed(1) + ")"
        });

        var box = svgEl("rect", {
          x: "0", y: "0",
          width: nd.w.toFixed(1),
          height: nd.h.toFixed(1),
          rx: radius, ry: radius,
          class: "flow-node-box"
        });
        var trace = svgEl("rect", {
          x: "0", y: "0",
          width: nd.w.toFixed(1),
          height: nd.h.toFixed(1),
          rx: radius, ry: radius,
          class: "flow-node-trace"
        });
        if (isOrigin) {
          gNode.appendChild(svgEl("circle", {
            cx: "16",
            cy: (nd.h * 0.5).toFixed(1),
            r: "6.5",
            class: "flow-node-origin-halo"
          }));
        }
        var anchorDot = svgEl("circle", {
          cx: "16",
          cy: (nd.h * 0.5).toFixed(1),
          r: "3.1",
          class: "flow-node-dot"
        });
        var labelTxt = svgEl("text", {
          x: "27",
          y: (nd.h * 0.5).toFixed(1),
          class: "flow-node-label",
          "dominant-baseline": "central"
        });
        labelTxt.textContent = truncateLabel(nd.label, layout.narrow ? 18 : 22);

        var nTitle = svgEl("title");
        nTitle.textContent = nd.label;
        gNode.appendChild(nTitle);
        gNode.appendChild(box);
        gNode.appendChild(trace);
        gNode.appendChild(anchorDot);
        gNode.appendChild(labelTxt);
        nodeLayer.appendChild(gNode);

        var perimeter = 2 * ((nd.w - 2 * rEff) + (nd.h - 2 * rEff)) + 2 * Math.PI * rEff;
        state.nodeEls[nd.id] = { id: nd.id, el: gNode, trace: trace, perimeter: perimeter };

        (function (nodeId) {
          gNode.addEventListener("pointerenter", function (ev) {
            if (ev.pointerType === "touch") return;
            if (opts.onHover) opts.onHover({ type: "node", id: nodeId });
          });
          gNode.addEventListener("pointerleave", function (ev) {
            if (ev.pointerType === "touch") return;
            if (opts.onLeave) opts.onLeave();
          });
          gNode.addEventListener("focus", function () {
            if (opts.onHover) opts.onHover({ type: "node", id: nodeId });
          });
          gNode.addEventListener("blur", function () {
            if (opts.onLeave) opts.onLeave();
          });
          gNode.addEventListener("click", function (ev) {
            ev.stopPropagation();
            if (opts.onSelect) opts.onSelect({ type: "node", id: nodeId });
          });
          gNode.addEventListener("keydown", function (ev) {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              if (opts.onSelect) opts.onSelect({ type: "node", id: nodeId });
            }
          });
        })(nd.id);
      }

      svgWrap.innerHTML = "";
      svgWrap.appendChild(svg);

      for (var em = 0; em < state.edgeEls.length; em++) {
        var eo = state.edgeEls[em];
        try {
          eo.length = eo.path.getTotalLength() || 140;
        } catch (_) {
          eo.length = 140;
        }
      }

      if (isReduced() || !animateNow) {
        markCompleteImmediate();
      } else {
        propagate();
      }
    }

    function markCompleteImmediate() {
      clearTimers();
      state.playing = false;
      state.drawn = true;
      for (var id in state.nodeEls) {
        var nObj = state.nodeEls[id];
        nObj.el.classList.add("is-drawn");
        nObj.el.classList.remove("is-igniting");
        nObj.trace.removeAttribute("stroke-dasharray");
        nObj.trace.removeAttribute("stroke-dashoffset");
      }
      for (var i = 0; i < state.edgeEls.length; i++) {
        var eo = state.edgeEls[i];
        eo.el.classList.remove("is-waiting-badge", "is-waiting-arrow", "is-igniting");
        eo.el.classList.add("is-drawn", "is-mid", "is-arrived");
        if (eo.reply) {
          eo.path.setAttribute("stroke-dasharray", "5.5 4.5");
        } else {
          eo.path.removeAttribute("stroke-dasharray");
        }
        eo.path.removeAttribute("stroke-dashoffset");
        eo.pulse.setAttribute("opacity", "0");
      }
    }

    function propagate() {
      if (isReduced()) {
        markCompleteImmediate();
        return;
      }
      clearTimers();
      state.playing = true;
      state.drawn = true;

      for (var id in state.nodeEls) {
        var nObj = state.nodeEls[id];
        nObj.el.classList.remove("is-drawn", "is-igniting");
        nObj.trace.setAttribute("stroke-dasharray", nObj.perimeter.toFixed(1));
        nObj.trace.setAttribute("stroke-dashoffset", nObj.perimeter.toFixed(1));
      }
      for (var i = 0; i < state.edgeEls.length; i++) {
        var eo = state.edgeEls[i];
        eo.el.classList.remove("is-drawn", "is-mid", "is-arrived", "is-igniting");
        eo.el.classList.add("is-waiting-badge", "is-waiting-arrow");
        eo.path.setAttribute("stroke-dasharray", eo.length.toFixed(1));
        eo.path.setAttribute("stroke-dashoffset", eo.length.toFixed(1));
        eo.pulse.setAttribute("opacity", "0");
      }

      var ignitedNodes = Object.create(null);

      function igniteNode(nodeId) {
        var nObj = state.nodeEls[nodeId];
        if (!nObj) return;
        if (!ignitedNodes[nodeId]) {
          ignitedNodes[nodeId] = true;
          nObj.el.classList.add("is-drawn");
          nObj.trace.setAttribute("stroke-dashoffset", "0");
        }
        nObj.el.classList.remove("is-igniting");
        void nObj.el.getBoundingClientRect();
        nObj.el.classList.add("is-igniting");
        state.timers.push(setTimeout(function () {
          nObj.el.classList.remove("is-igniting");
        }, 520));
      }

      if (!state.edgeEls.length) {
        for (var nk = 0; nk < nodes.length; nk++) {
          (function (nid, delay) {
            state.timers.push(setTimeout(function () { igniteNode(nid); }, delay));
          })(nodes[nk].id, nk * 180);
        }
        state.playing = false;
        return;
      }

      var firstFrom = state.edgeEls[0].fromId;
      igniteNode(firstFrom);

      var stepSpacing = Math.max(290, Math.min(410, Math.round(2150 / Math.max(2, state.edgeEls.length))));
      var edgeDrawMs = 420;

      for (var s = 0; s < state.edgeEls.length; s++) {
        (function (eo, stepIdx) {
          var startAt = 140 + stepIdx * stepSpacing;
          state.timers.push(setTimeout(function () {
            igniteNode(eo.fromId);
            if (opts.onStepPropagate) opts.onStepPropagate(eo.index, true);

            animateEdgeDraw(eo, edgeDrawMs, function () {
              igniteNode(eo.toId);
              state.timers.push(setTimeout(function () {
                eo.el.classList.remove("is-igniting");
                if (opts.onStepPropagate) opts.onStepPropagate(eo.index, false);
              }, 260));
            });
          }, startAt));
        })(state.edgeEls[s], s);
      }

      var totalMs = 140 + state.edgeEls.length * stepSpacing + edgeDrawMs + 160;
      state.timers.push(setTimeout(function () {
        for (var uId in state.nodeEls) {
          if (!ignitedNodes[uId]) igniteNode(uId);
        }
        state.playing = false;
      }, totalMs));
    }

    if (replayBtn) {
      replayBtn.addEventListener("click", function () {
        propagate();
      });
    }

    var started = false;
    function startOnce() {
      if (started) return;
      started = true;
      renderSvg(true);
    }

    if (typeof IntersectionObserver === "function" && !isReduced()) {
      // Render fixed layout immediately so page height never changes
      renderSvg(false);
      var io = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) {
            io.disconnect();
            if (!started) {
              started = true;
              propagate();
            }
            break;
          }
        }
      }, { threshold: 0.2 });
      io.observe(host);
    } else {
      startOnce();
    }

    var resizeTimer = 0;
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        renderSvg(false);
      }, 160);
    }, { passive: true });

    return {
      setHighlights: function (activeNodes, activeEdges, pulsingEdges) {
        var any = activeNodes.size > 0 || activeEdges.size > 0;
        host.classList.toggle("is-highlighting", any);
        for (var id in state.nodeEls) {
          state.nodeEls[id].el.classList.toggle("is-linked", activeNodes.has(id));
        }
        for (var i = 0; i < state.edgeEls.length; i++) {
          var eo = state.edgeEls[i];
          var linked = activeEdges.has(eo.index);
          eo.el.classList.toggle("is-linked", linked);
          if (pulsingEdges && pulsingEdges.has(eo.index)) {
            sendSignalPacket(eo, 420);
          }
        }
      },
      replay: propagate,
      completeNow: markCompleteImmediate
    };
  }

  // ---- 1. Enhance Walkthrough detail screen -------------------------------
  function initWalkthrough() {
    var root = document.querySelector("[data-wt-root]");
    if (!root) return;

    var partEls = Array.prototype.slice.call(root.querySelectorAll("[data-wt-part]"));
    var diagramRoots = Array.prototype.slice.call(root.querySelectorAll("[data-wt-diagram]"));

    var parts = partEls.map(function (el, idx) {
      var title = el.getAttribute("data-wt-part-title") || "";
      var summary = el.getAttribute("data-wt-part-summary") || "";
      var files = Array.prototype.slice.call(el.querySelectorAll("[data-wt-file]")).map(function (fEl) {
        return {
          el: fEl,
          path: fEl.getAttribute("data-wt-file") || fEl.textContent || "",
          stems: extractStems(fEl.getAttribute("data-wt-file") || fEl.textContent || "")
        };
      });
      var allText = title + " " + summary + " " + files.map(function (f) { return f.path; }).join(" ");
      return {
        index: idx,
        el: el,
        files: files,
        stems: extractStems(allText)
      };
    });

    var diagrams = [];
    var pinnedSelection = null;

    function clearHighlight() {
      root.removeAttribute("data-wt-highlighting");
      for (var i = 0; i < parts.length; i++) {
        parts[i].el.classList.remove("is-linked");
        for (var f = 0; f < parts[i].files.length; f++) {
          parts[i].files[f].el.classList.remove("is-linked");
        }
      }
      for (var d = 0; d < diagrams.length; d++) {
        for (var s = 0; s < diagrams[d].steps.length; s++) {
          diagrams[d].steps[s].el.classList.remove("is-linked");
        }
        if (diagrams[d].controller) {
          diagrams[d].controller.setHighlights(new Set(), new Set());
        }
      }
    }

    function applyHighlight(source, pulseOnEdges) {
      clearHighlight();
      if (!source) return;

      var activeParts = new Set();
      var activeFiles = new Set();
      var activeByDiagram = diagrams.map(function () {
        return { nodes: new Set(), edges: new Set(), pulses: new Set() };
      });

      if (source.type === "part") {
        var part = parts[source.partIdx];
        if (!part) return;
        activeParts.add(part.index);
        part.files.forEach(function (f) { activeFiles.add(f.el); });

        diagrams.forEach(function (diag, dIdx) {
          diag.steps.forEach(function (step) {
            if (step.linkedParts.has(part.index)) {
              activeByDiagram[dIdx].edges.add(step.index);
              activeByDiagram[dIdx].nodes.add(step.from);
              activeByDiagram[dIdx].nodes.add(step.to);
              if (pulseOnEdges) activeByDiagram[dIdx].pulses.add(step.index);
            }
          });
          diag.participants.forEach(function (pName) {
            if (overlapScore(part.stems, extractStems(pName)) > 0) {
              activeByDiagram[dIdx].nodes.add(pName);
            }
          });
        });
      } else if (source.type === "file") {
        var fPart = parts[source.partIdx];
        var fObj = fPart ? fPart.files[source.fileIdx] : null;
        if (!fPart || !fObj) return;
        activeParts.add(fPart.index);
        activeFiles.add(fObj.el);

        diagrams.forEach(function (diag, dIdx) {
          var matchedAny = false;
          diag.steps.forEach(function (step) {
            if (overlapScore(fObj.stems, step.stems) > 0) {
              matchedAny = true;
              activeByDiagram[dIdx].edges.add(step.index);
              activeByDiagram[dIdx].nodes.add(step.from);
              activeByDiagram[dIdx].nodes.add(step.to);
              if (pulseOnEdges) activeByDiagram[dIdx].pulses.add(step.index);
            }
          });
          if (!matchedAny) {
            diag.steps.forEach(function (step) {
              if (step.linkedParts.has(fPart.index)) {
                activeByDiagram[dIdx].edges.add(step.index);
                activeByDiagram[dIdx].nodes.add(step.from);
                activeByDiagram[dIdx].nodes.add(step.to);
              }
            });
          }
        });
      } else if (source.type === "node") {
        var d0 = diagrams[source.diagIdx];
        if (!d0) return;
        activeByDiagram[source.diagIdx].nodes.add(source.id);
        var nodeStems = extractStems(source.id);

        d0.steps.forEach(function (step) {
          if (step.from === source.id || step.to === source.id) {
            activeByDiagram[source.diagIdx].edges.add(step.index);
            activeByDiagram[source.diagIdx].nodes.add(step.from);
            activeByDiagram[source.diagIdx].nodes.add(step.to);
            step.linkedParts.forEach(function (pi) { activeParts.add(pi); });
          }
        });
        parts.forEach(function (pt) {
          if (overlapScore(nodeStems, pt.stems) > 0) activeParts.add(pt.index);
          pt.files.forEach(function (f) {
            if (activeParts.has(pt.index) || overlapScore(nodeStems, f.stems) > 0) {
              activeFiles.add(f.el);
            }
          });
        });
      } else if (source.type === "edge" || source.type === "step") {
        var d1 = diagrams[source.diagIdx];
        var st = d1 ? d1.steps[source.index] : null;
        if (!d1 || !st) return;
        activeByDiagram[source.diagIdx].edges.add(st.index);
        activeByDiagram[source.diagIdx].nodes.add(st.from);
        activeByDiagram[source.diagIdx].nodes.add(st.to);
        if (pulseOnEdges) activeByDiagram[source.diagIdx].pulses.add(st.index);
        st.linkedParts.forEach(function (pi) {
          activeParts.add(pi);
          var pt = parts[pi];
          if (!pt) return;
          var anyFileDirect = false;
          pt.files.forEach(function (f) {
            if (overlapScore(st.stems, f.stems) > 0) {
              activeFiles.add(f.el);
              anyFileDirect = true;
            }
          });
          if (!anyFileDirect) {
            pt.files.forEach(function (f) { activeFiles.add(f.el); });
          }
        });
      }

      root.setAttribute("data-wt-highlighting", "true");
      parts.forEach(function (pt) {
        pt.el.classList.toggle("is-linked", activeParts.has(pt.index));
        pt.files.forEach(function (f) {
          f.el.classList.toggle("is-linked", activeFiles.has(f.el));
        });
      });
      diagrams.forEach(function (diag, dIdx) {
        var set = activeByDiagram[dIdx];
        diag.steps.forEach(function (step) {
          step.el.classList.toggle("is-linked", set.edges.has(step.index));
        });
        if (diag.controller) {
          diag.controller.setHighlights(set.nodes, set.edges, set.pulses);
        }
      });
    }

    function togglePin(source) {
      var key = JSON.stringify(source);
      if (pinnedSelection && JSON.stringify(pinnedSelection) === key) {
        pinnedSelection = null;
        clearHighlight();
      } else {
        pinnedSelection = source;
        applyHighlight(source, true);
      }
    }

    diagramRoots.forEach(function (dRoot, diagIdx) {
      var stage = dRoot.querySelector("[data-flow-stage]");
      var title = dRoot.getAttribute("data-wt-diagram-title") || "Flow";
      var rawParticipants = (dRoot.getAttribute("data-wt-participants") || "").split("||").filter(Boolean);
      var stepEls = Array.prototype.slice.call(dRoot.querySelectorAll("[data-step-index]"));

      var participantOrder = [];
      function ensureParticipant(name) {
        if (name && participantOrder.indexOf(name) === -1) participantOrder.push(name);
      }
      rawParticipants.forEach(ensureParticipant);

      var steps = stepEls.map(function (el, sIdx) {
        var from = el.getAttribute("data-step-from") || "";
        var to = el.getAttribute("data-step-to") || "";
        var msg = el.getAttribute("data-step-message") || el.textContent || "";
        var reply = el.getAttribute("data-step-reply") === "true";
        ensureParticipant(from);
        ensureParticipant(to);
        var stems = extractStems(from + " " + to + " " + msg);
        var linkedParts = new Set();

        var bestScore = 0;
        var scores = parts.map(function (pt) {
          var sc = overlapScore(stems, pt.stems);
          if (sc > bestScore) bestScore = sc;
          return sc;
        });
        if (bestScore > 0) {
          var threshold = bestScore >= 4 ? Math.max(2, bestScore - 2) : 1;
          for (var pi = 0; pi < scores.length; pi++) {
            if (scores[pi] >= threshold) linkedParts.add(pi);
          }
        } else if (parts.length === 1) {
          linkedParts.add(0);
        }

        return {
          index: sIdx,
          el: el,
          from: from,
          to: to,
          message: msg,
          reply: reply,
          stems: stems,
          linkedParts: linkedParts
        };
      });

      var diagRecord = {
        index: diagIdx,
        participants: participantOrder,
        steps: steps,
        controller: null
      };
      diagrams.push(diagRecord);

      if (stage && participantOrder.length >= 2) {
        var graphNodes = participantOrder.map(function (name) { return { id: name, label: name }; });
        var graphEdges = steps.map(function (st) {
          return {
            index: st.index,
            fromId: st.from,
            toId: st.to,
            message: st.message,
            reply: st.reply
          };
        });
        diagRecord.controller = createFlowDiagram({
          host: stage,
          title: title,
          caption: isCoarse()
            ? "Signal flow — tap any node, step, or part to trace links"
            : "Signal flow — hover or focus any node, step, or part to trace links",
          nodes: graphNodes,
          edges: graphEdges,
          showBadges: true,
          onHover: function (ev) {
            if (pinnedSelection) return;
            applyHighlight({ type: ev.type, diagIdx: diagIdx, id: ev.id, index: ev.index }, false);
          },
          onLeave: function () {
            if (!pinnedSelection) clearHighlight();
          },
          onSelect: function (ev) {
            togglePin({ type: ev.type, diagIdx: diagIdx, id: ev.id, index: ev.index });
          },
          onStepPropagate: function (stepIdx, active) {
            var s = steps[stepIdx];
            if (s) s.el.classList.toggle("is-propagating", active);
          }
        });
      }

      steps.forEach(function (st) {
        st.el.setAttribute("tabindex", "0");
        st.el.addEventListener("pointerenter", function (ev) {
          if (ev.pointerType === "touch" || pinnedSelection) return;
          applyHighlight({ type: "step", diagIdx: diagIdx, index: st.index }, true);
        });
        st.el.addEventListener("pointerleave", function (ev) {
          if (ev.pointerType === "touch" || pinnedSelection) return;
          clearHighlight();
        });
        st.el.addEventListener("focus", function () {
          if (!pinnedSelection) applyHighlight({ type: "step", diagIdx: diagIdx, index: st.index }, false);
        });
        st.el.addEventListener("blur", function () {
          if (!pinnedSelection) clearHighlight();
        });
        st.el.addEventListener("click", function (ev) {
          ev.stopPropagation();
          togglePin({ type: "step", diagIdx: diagIdx, index: st.index });
        });
      });
    });

    parts.forEach(function (pt) {
      pt.el.setAttribute("tabindex", "0");
      pt.el.addEventListener("pointerenter", function (ev) {
        if (ev.pointerType === "touch" || pinnedSelection) return;
        applyHighlight({ type: "part", partIdx: pt.index }, true);
      });
      pt.el.addEventListener("pointerleave", function (ev) {
        if (ev.pointerType === "touch" || pinnedSelection) return;
        clearHighlight();
      });
      pt.el.addEventListener("focus", function (ev) {
        if (ev.target === pt.el && !pinnedSelection) {
          applyHighlight({ type: "part", partIdx: pt.index }, false);
        }
      });
      pt.el.addEventListener("blur", function (ev) {
        if (ev.target === pt.el && !pinnedSelection) clearHighlight();
      });
      pt.el.addEventListener("click", function (ev) {
        if (ev.target.closest("summary, a, button, [data-wt-file]")) return;
        ev.stopPropagation();
        togglePin({ type: "part", partIdx: pt.index });
      });

      pt.files.forEach(function (f, fIdx) {
        f.el.setAttribute("tabindex", "0");
        f.el.addEventListener("pointerenter", function (ev) {
          if (ev.pointerType === "touch" || pinnedSelection) return;
          ev.stopPropagation();
          applyHighlight({ type: "file", partIdx: pt.index, fileIdx: fIdx }, true);
        });
        f.el.addEventListener("pointerleave", function (ev) {
          if (ev.pointerType === "touch" || pinnedSelection) return;
          if (!pinnedSelection) applyHighlight({ type: "part", partIdx: pt.index }, false);
        });
        f.el.addEventListener("focus", function () {
          if (!pinnedSelection) applyHighlight({ type: "file", partIdx: pt.index, fileIdx: fIdx }, false);
        });
        f.el.addEventListener("blur", function () {
          if (!pinnedSelection) clearHighlight();
        });
        f.el.addEventListener("click", function (ev) {
          ev.stopPropagation();
          togglePin({ type: "file", partIdx: pt.index, fileIdx: fIdx });
        });
      });
    });

    document.addEventListener("click", function () {
      if (pinnedSelection) {
        pinnedSelection = null;
        clearHighlight();
      }
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && pinnedSelection) {
        pinnedSelection = null;
        clearHighlight();
      }
    });
  }

  // ---- 2. Enhance Repository Description component connection map ---------
  function initRepositoryDescription() {
    var root = document.querySelector("[data-desc-map-root]");
    if (!root) return;
    var doc = root.querySelector(".description-doc");
    var stage = root.querySelector("[data-desc-map-stage]");
    if (!doc || !stage) return;

    var codeEls = Array.prototype.slice.call(doc.querySelectorAll("code"));
    var counts = Object.create(null);
    var firstOrder = [];

    function normaliseComponentToken(raw) {
      var t = String(raw || "").trim();
      if (!t || t.length > 36 || /\s/.test(t)) return "";
      if (t.indexOf("/") !== -1) return t;
      if (/^[a-zA-Z][a-zA-Z0-9._-]{2,26}$/.test(t)) return t;
      return "";
    }

    codeEls.forEach(function (cEl) {
      if (cEl.closest("pre")) return;
      var tok = normaliseComponentToken(cEl.textContent);
      if (!tok) return;
      if (!counts[tok]) {
        counts[tok] = { token: tok, count: 0, isDir: tok.endsWith("/") || tok.indexOf("/") !== -1, els: [] };
        firstOrder.push(tok);
      }
      counts[tok].count++;
      counts[tok].els.push(cEl);
    });

    var candidates = firstOrder
      .map(function (k) { return counts[k]; })
      .filter(function (c) { return c.isDir || c.count >= 2; })
      .slice(0, 7);

    if (candidates.length < 2) {
      stage.hidden = true;
      return;
    }

    var compSet = Object.create(null);
    candidates.forEach(function (c) { compSet[c.token] = c; });

    var blocks = Array.prototype.slice.call(doc.querySelectorAll("p, li"));
    var blockLinks = [];
    var edges = [];
    var edgeKeys = Object.create(null);
    var inConnectSection = false;

    var children = Array.prototype.slice.call(doc.children);
    var connectElements = new Set();
    children.forEach(function (child) {
      if (/^H[34]$/.test(child.tagName)) {
        inConnectSection = /connect|flow|interact|pipeline|architecture/i.test(child.textContent || "");
      } else if (inConnectSection) {
        if (child.tagName === "UL" || child.tagName === "OL") {
          child.querySelectorAll("li").forEach(function (li) { connectElements.add(li); });
        } else {
          connectElements.add(child);
        }
      }
    });

    blocks.forEach(function (block, bIdx) {
      var mentioned = [];
      block.querySelectorAll("code").forEach(function (cEl) {
        var tok = normaliseComponentToken(cEl.textContent);
        if (tok && compSet[tok] && mentioned.indexOf(tok) === -1) {
          mentioned.push(tok);
        }
      });
      if (!mentioned.length) return;
      block.classList.add("desc-linked-block");
      blockLinks.push({ index: bIdx, el: block, components: mentioned });

      if (mentioned.length >= 2) {
        var priority = connectElements.has(block);
        for (var i = 0; i < mentioned.length - 1; i++) {
          var from = mentioned[i];
          var to = mentioned[i + 1];
          var key = from + "->" + to;
          if (!edgeKeys[key] && (priority || edges.length < 10)) {
            edgeKeys[key] = true;
            edges.push({
              index: edges.length,
              fromId: from,
              toId: to,
              message: (block.textContent || "").trim().slice(0, 120),
              reply: false,
              blockEl: block
            });
          }
        }
      }
    });

    if (edges.length < 1) {
      stage.hidden = true;
      return;
    }

    var graphNodes = candidates.map(function (c) { return { id: c.token, label: c.token }; });
    var pinned = null;
    var controller = null;

    function clearDescHighlight() {
      root.removeAttribute("data-desc-highlighting");
      blockLinks.forEach(function (bl) { bl.el.classList.remove("is-linked"); });
      candidates.forEach(function (c) {
        c.els.forEach(function (el) { el.classList.remove("is-linked"); });
      });
      if (controller) controller.setHighlights(new Set(), new Set());
    }

    function applyDescHighlight(source, pulse) {
      clearDescHighlight();
      if (!source) return;
      var activeNodes = new Set();
      var activeEdges = new Set();
      var activeBlocks = new Set();
      var pulsing = new Set();

      if (source.type === "node") {
        activeNodes.add(source.id);
        edges.forEach(function (e) {
          if (e.fromId === source.id || e.toId === source.id) {
            activeEdges.add(e.index);
            activeNodes.add(e.fromId);
            activeNodes.add(e.toId);
            if (pulse) pulsing.add(e.index);
          }
        });
        blockLinks.forEach(function (bl) {
          if (bl.components.indexOf(source.id) !== -1) activeBlocks.add(bl.el);
        });
      } else if (source.type === "edge") {
        var ed = edges[source.index];
        if (!ed) return;
        activeEdges.add(ed.index);
        activeNodes.add(ed.fromId);
        activeNodes.add(ed.toId);
        if (ed.blockEl) activeBlocks.add(ed.blockEl);
        if (pulse) pulsing.add(ed.index);
      } else if (source.type === "block") {
        var bl = blockLinks[source.blockIdx];
        if (!bl) return;
        activeBlocks.add(bl.el);
        bl.components.forEach(function (id) { activeNodes.add(id); });
        edges.forEach(function (e) {
          if (e.blockEl === bl.el || (activeNodes.has(e.fromId) && activeNodes.has(e.toId))) {
            activeEdges.add(e.index);
            if (pulse) pulsing.add(e.index);
          }
        });
      }

      root.setAttribute("data-desc-highlighting", "true");
      blockLinks.forEach(function (bl) {
        bl.el.classList.toggle("is-linked", activeBlocks.has(bl.el));
      });
      candidates.forEach(function (c) {
        var on = activeNodes.has(c.token);
        c.els.forEach(function (el) { el.classList.toggle("is-linked", on); });
      });
      if (controller) controller.setHighlights(activeNodes, activeEdges, pulsing);
    }

    function toggleDescPin(source) {
      var key = JSON.stringify(source);
      if (pinned && JSON.stringify(pinned) === key) {
        pinned = null;
        clearDescHighlight();
      } else {
        pinned = source;
        applyDescHighlight(source, true);
      }
    }

    stage.hidden = false;
    controller = createFlowDiagram({
      host: stage,
      title: "Component connections",
      caption: isCoarse()
        ? "Component connections — tap any component or paragraph to cross-highlight"
        : "Component connections — hover any component or paragraph to cross-highlight",
      nodes: graphNodes,
      edges: edges,
      showBadges: false,
      onHover: function (ev) {
        if (!pinned) applyDescHighlight(ev, false);
      },
      onLeave: function () {
        if (!pinned) clearDescHighlight();
      },
      onSelect: function (ev) {
        toggleDescPin(ev);
      },
      onStepPropagate: function (edgeIdx, active) {
        var e = edges[edgeIdx];
        if (e && e.blockEl) e.blockEl.classList.toggle("is-propagating", active);
      }
    });

    blockLinks.forEach(function (bl, idx) {
      bl.el.addEventListener("pointerenter", function (ev) {
        if (ev.pointerType === "touch" || pinned) return;
        applyDescHighlight({ type: "block", blockIdx: idx }, true);
      });
      bl.el.addEventListener("pointerleave", function (ev) {
        if (ev.pointerType === "touch" || pinned) return;
        clearDescHighlight();
      });
      bl.el.addEventListener("click", function (ev) {
        if (ev.target.closest("a, button")) return;
        ev.stopPropagation();
        toggleDescPin({ type: "block", blockIdx: idx });
      });
    });

    document.addEventListener("click", function () {
      if (pinned) {
        pinned = null;
        clearDescHighlight();
      }
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && pinned) {
        pinned = null;
        clearDescHighlight();
      }
    });
  }

  initWalkthrough();
  initRepositoryDescription();
})();
