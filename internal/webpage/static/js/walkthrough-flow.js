// Self-drawing network-propagation flow diagrams and bidirectional
// cross-highlighting for Minos Walkthroughs and Repository Descriptions.
//
// Progressively enhances the already-complete server-rendered prose, file
// lists and numbered step lists:
// - Draws a responsive SVG network topology for each walkthrough flow and
//   (where multiple components connect) for a repository description.
// - Animates outward from the starting node like a signal propagating through
//   a network, lighting each node and step in turn, with a Replay control.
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
    // Normalise common English / code morphology
    if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3);
    else if (s.length > 5 && s.endsWith("tion")) s = s.slice(0, -4);
    else if (s.length > 5 && s.endsWith("ment")) s = s.slice(0, -4);
    else if (s.length > 4 && s.endsWith("er")) s = s.slice(0, -2);
    else if (s.length > 4 && s.endsWith("or")) s = s.slice(0, -2);
    else if (s.length > 4 && s.endsWith("ed")) s = s.slice(0, -2);
    else if (s.length > 4 && s.endsWith("es")) s = s.slice(0, -2);
    else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
    // Prefix normalisation (reprint -> print, lookup -> lookup)
    if (s.length > 6 && s.startsWith("re") && !s.startsWith("read") && !s.startsWith("rec") && !s.startsWith("reg") && !s.startsWith("req") && !s.startsWith("res") && !s.startsWith("ret")) {
      s = s.slice(2);
    }
    if (s.length > 4 && s.endsWith("e")) s = s.slice(0, -1);
    return s.length >= 3 && !STOP_WORDS[s] ? s : "";
  }

  function extractStems(text) {
    var set = Object.create(null);
    if (!text) return set;
    // Split camelCase, paths, snake_case and punctuation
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
      // Partial stem prefix match for longer domain words (e.g. manifest/manifests, rout/route)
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

  // ---- Shared SVG network-flow graph renderer & propagator ----------------
  function computeNodeLayout(nodes, containerWidth) {
    var n = nodes.length;
    var narrow = containerWidth < 540;
    var W = Math.max(300, Math.min(containerWidth || 720, 920));
    var nodeH = narrow ? 36 : 40;
    var placed = [];

    function measureWidth(label) {
      var minW = narrow ? 96 : 112;
      var maxW = narrow ? Math.min(180, W * 0.56) : 186;
      return Math.max(minW, Math.min(maxW, label.length * 7.6 + 34));
    }

    if (narrow) {
      // Compact staggered two-column vertical layout for phones (zero horizontal scroll)
      var rowGap = n <= 3 ? 86 : 78;
      var padTop = 38;
      var leftX = W * 0.30;
      var rightX = W * 0.70;
      for (var i = 0; i < n; i++) {
        var nw = measureWidth(nodes[i].label);
        var cx = n === 2 ? W * 0.5 : (i % 2 === 0 ? leftX : rightX);
        cx = Math.max(nw * 0.5 + 10, Math.min(W - nw * 0.5 - 10, cx));
        placed.push({
          id: nodes[i].id,
          label: nodes[i].label,
          cx: cx,
          cy: padTop + i * rowGap,
          w: nw,
          h: nodeH
        });
      }
      var H = padTop + (n - 1) * rowGap + 48;
      return { width: W, height: H, nodes: placed, narrow: true };
    }

    // Desktop / tablet architectural network layout
    var H2;
    if (n === 2) {
      H2 = 166;
      var positions2 = [[0.24, 0.50], [0.76, 0.50]];
      for (var i2 = 0; i2 < n; i2++) {
        var w2 = measureWidth(nodes[i2].label);
        placed.push({ id: nodes[i2].id, label: nodes[i2].label, cx: W * positions2[i2][0], cy: H2 * positions2[i2][1], w: w2, h: nodeH });
      }
    } else if (n === 3) {
      H2 = 210;
      var positions3 = [[0.18, 0.62], [0.50, 0.25], [0.82, 0.62]];
      for (var i3 = 0; i3 < n; i3++) {
        var w3 = measureWidth(nodes[i3].label);
        placed.push({ id: nodes[i3].id, label: nodes[i3].label, cx: W * positions3[i3][0], cy: H2 * positions3[i3][1], w: w3, h: nodeH });
      }
    } else if (n === 4) {
      H2 = 224;
      var positions4 = [[0.14, 0.66], [0.37, 0.24], [0.66, 0.24], [0.86, 0.66]];
      for (var i4 = 0; i4 < n; i4++) {
        var w4 = measureWidth(nodes[i4].label);
        placed.push({ id: nodes[i4].id, label: nodes[i4].label, cx: W * positions4[i4][0], cy: H2 * positions4[i4][1], w: w4, h: nodeH });
      }
    } else if (n === 5) {
      H2 = 258;
      var positions5 = [[0.14, 0.52], [0.39, 0.20], [0.48, 0.78], [0.74, 0.22], [0.85, 0.68]];
      for (var i5 = 0; i5 < n; i5++) {
        var w5 = measureWidth(nodes[i5].label);
        placed.push({ id: nodes[i5].id, label: nodes[i5].label, cx: W * positions5[i5][0], cy: H2 * positions5[i5][1], w: w5, h: nodeH });
      }
    } else {
      // 6+ nodes: two balanced staggered rows
      H2 = 264;
      var topCount = Math.ceil(n / 2);
      var botCount = n - topCount;
      for (var i6 = 0; i6 < n; i6++) {
        var isTop = i6 < topCount;
        var rowIdx = isTop ? i6 : i6 - topCount;
        var rowLen = isTop ? topCount : botCount;
        var marginX = 0.13;
        var frac = rowLen === 1 ? 0.5 : marginX + (rowIdx / (rowLen - 1)) * (1 - 2 * marginX);
        if (!isTop && rowLen === topCount) frac = Math.min(0.89, frac + 0.04);
        var w6 = measureWidth(nodes[i6].label);
        placed.push({
          id: nodes[i6].id,
          label: nodes[i6].label,
          cx: W * frac,
          cy: isTop ? H2 * 0.24 : H2 * 0.76,
          w: w6,
          h: nodeH
        });
      }
    }

    // Clamp every node box cleanly inside horizontal margins
    for (var k = 0; k < placed.length; k++) {
      var p = placed[k];
      p.cx = Math.max(p.w * 0.5 + 14, Math.min(W - p.w * 0.5 - 14, p.cx));
    }
    return { width: W, height: H2, nodes: placed, narrow: false };
  }

  // Compute point where ray from node center toward (tx, ty) exits the node rect
  function rectEdgePoint(node, tx, ty, pad) {
    var dx = tx - node.cx;
    var dy = ty - node.cy;
    var hw = node.w * 0.5 + (pad || 0);
    var hh = node.h * 0.5 + (pad || 0);
    if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) {
      return { x: node.cx + hw, y: node.cy };
    }
    var scaleX = Math.abs(dx) > 0.001 ? hw / Math.abs(dx) : 1e9;
    var scaleY = Math.abs(dy) > 0.001 ? hh / Math.abs(dy) : 1e9;
    var t = Math.min(scaleX, scaleY);
    return { x: node.cx + dx * t, y: node.cy + dy * t };
  }

  function truncateLabel(text, maxChars) {
    if (!text || text.length <= maxChars) return text || "";
    return text.slice(0, maxChars - 1) + "…";
  }

  function createFlowDiagram(opts) {
    // opts: { host, title, nodes: [{id, label}], edges: [{index, fromId, toId, message, reply}],
    //         onSelect, onHover, onLeave, onStepPropagate, showReplay }
    var host = opts.host;
    var nodes = opts.nodes;
    var edges = opts.edges;
    if (!host || !nodes.length) return null;

    var uid = "minos-flow-" + Math.random().toString(36).slice(2, 8);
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

    function sendSignalPacket(edgeObj, durationMs, onArrive) {
      if (isReduced() || !edgeObj || !edgeObj.path || !edgeObj.pulse) {
        if (onArrive) onArrive();
        return;
      }
      var len = edgeObj.length || edgeObj.path.getTotalLength();
      var pulse = edgeObj.pulse;
      pulse.setAttribute("opacity", "1");
      var start = 0;
      function frame(ts) {
        if (document.hidden || isReduced()) {
          pulse.setAttribute("opacity", "0");
          if (onArrive) onArrive();
          return;
        }
        if (!start) start = ts;
        var raw = Math.min(1, (ts - start) / durationMs);
        // Smooth organic cubic ease-in-out
        var t = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
        var pt = edgeObj.path.getPointAtLength(len * t);
        pulse.setAttribute("cx", pt.x.toFixed(1));
        pulse.setAttribute("cy", pt.y.toFixed(1));
        if (raw < 1) {
          var id = requestAnimationFrame(frame);
          state.pulseRafs.push(id);
        } else {
          pulse.setAttribute("opacity", "0");
          if (onArrive) onArrive();
        }
      }
      var id0 = requestAnimationFrame(frame);
      state.pulseRafs.push(id0);
    }

    function renderSvg(animateNow) {
      clearTimers();
      state.nodeEls = Object.create(null);
      state.edgeEls = [];

      var containerW = svgWrap.clientWidth || host.clientWidth || 680;
      var layout = computeNodeLayout(nodes, containerW);
      state.layout = layout;

      var nodeById = Object.create(null);
      for (var ni = 0; ni < layout.nodes.length; ni++) {
        nodeById[layout.nodes[ni].id] = layout.nodes[ni];
      }

      var svg = svgEl("svg", {
        class: "flow-svg",
        viewBox: "0 0 " + layout.width + " " + layout.height,
        role: "img",
        "aria-label": opts.title ? opts.title + " flow diagram" : "Flow diagram"
      });

      // Marker definitions for directional arrowheads (resting & active)
      var defs = svgEl("defs");
      function addArrowMarker(id, cls) {
        var m = svgEl("marker", {
          id: id,
          viewBox: "0 0 10 10",
          refX: "8.2",
          refY: "5",
          markerWidth: "6.5",
          markerHeight: "6.5",
          orient: "auto-start-reverse"
        });
        m.appendChild(svgEl("path", { d: "M 1 1.6 L 8.6 5 L 1 8.4 z", class: cls }));
        defs.appendChild(m);
      }
      addArrowMarker(uid + "-arrow", "flow-arrow-fill");
      addArrowMarker(uid + "-arrow-active", "flow-arrow-fill flow-arrow-fill--active");
      svg.appendChild(defs);

      // Subtle architectural backdrop grid dots inside diagram canvas
      var bgGroup = svgEl("g", { class: "flow-bg-dots", "aria-hidden": "true" });
      for (var gx = 20; gx < layout.width - 10; gx += 28) {
        for (var gy = 18; gy < layout.height - 10; gy += 28) {
          bgGroup.appendChild(svgEl("circle", { cx: gx, cy: gy, r: "0.9" }));
        }
      }
      svg.appendChild(bgGroup);

      var edgeLayer = svgEl("g", { class: "flow-edges" });
      var nodeLayer = svgEl("g", { class: "flow-nodes" });
      var pulseLayer = svgEl("g", { class: "flow-pulses", "aria-hidden": "true" });
      svg.appendChild(edgeLayer);
      svg.appendChild(nodeLayer);
      svg.appendChild(pulseLayer);

      // Group edges by unordered node pair so parallel messages curve cleanly apart
      var pairBuckets = Object.create(null);
      for (var ei = 0; ei < edges.length; ei++) {
        var ed = edges[ei];
        var key = ed.fromId < ed.toId ? (ed.fromId + "||" + ed.toId) : (ed.toId + "||" + ed.fromId);
        if (!pairBuckets[key]) pairBuckets[key] = [];
        pairBuckets[key].push(ei);
      }

      for (var ej = 0; ej < edges.length; ej++) {
        var edge = edges[ej];
        var fromNode = nodeById[edge.fromId];
        var toNode = nodeById[edge.toId];
        if (!fromNode || !toNode) continue;

        var pKey = edge.fromId < edge.toId ? (edge.fromId + "||" + edge.toId) : (edge.toId + "||" + edge.fromId);
        var bucket = pairBuckets[pKey];
        var slot = bucket.indexOf(ej);
        var spread = (slot - (bucket.length - 1) * 0.5);

        var dStr = "";
        var badgeX = 0, badgeY = 0;

        if (fromNode === toNode) {
          // Self-loop arc
          var sx = fromNode.cx + fromNode.w * 0.35;
          var sy = fromNode.cy - fromNode.h * 0.5;
          var ex = fromNode.cx + fromNode.w * 0.5;
          var ey = fromNode.cy + fromNode.h * 0.15;
          var cx1 = sx + 38, cy1 = sy - 34;
          var cx2 = ex + 44, cy2 = ey - 4;
          dStr = "M " + sx.toFixed(1) + " " + sy.toFixed(1) +
                 " C " + cx1.toFixed(1) + " " + cy1.toFixed(1) + ", " +
                 cx2.toFixed(1) + " " + cy2.toFixed(1) + ", " +
                 ex.toFixed(1) + " " + ey.toFixed(1);
          badgeX = ex + 26;
          badgeY = fromNode.cy - 16;
        } else {
          var dx = toNode.cx - fromNode.cx;
          var dy = toNode.cy - fromNode.cy;
          var dist = Math.hypot(dx, dy) || 1;
          // Perpendicular unit vector (consistent orientation per pair so spread never collides)
          var signFlip = edge.fromId < edge.toId ? 1 : -1;
          var px = (-dy / dist) * signFlip;
          var py = (dx / dist) * signFlip;

          var curveMag = bucket.length === 1
            ? (edge.reply ? -26 : 20) * signFlip
            : spread * 38 + (edge.reply ? -8 : 8) * signFlip;

          // Slightly bend outward if straight line passes near another node or long horizontal bridge
          var midX = (fromNode.cx + toNode.cx) * 0.5 + px * curveMag;
          var midY = (fromNode.cy + toNode.cy) * 0.5 + py * curveMag;
          if (!layout.narrow && dist > layout.width * 0.55 && Math.abs(dy) < 40) {
            midY += (edge.reply ? 28 : -28);
          }
          for (var chk = 0; chk < layout.nodes.length; chk++) {
            var other = layout.nodes[chk];
            if (other === fromNode || other === toNode) continue;
            if (Math.abs(midX - other.cx) < other.w * 0.68 && Math.abs(midY - other.cy) < other.h * 1.05) {
              var pushDir = (midY <= other.cy) ? -1 : 1;
              midY = other.cy + pushDir * (other.h * 1.05 + 24);
            }
          }

          var startPt = rectEdgePoint(fromNode, midX, midY, 2);
          var endPt = rectEdgePoint(toNode, midX, midY, 6);
          dStr = "M " + startPt.x.toFixed(1) + " " + startPt.y.toFixed(1) +
                 " Q " + midX.toFixed(1) + " " + midY.toFixed(1) + " " +
                 endPt.x.toFixed(1) + " " + endPt.y.toFixed(1);
          // Quadratic Bezier point at t = 0.5
          badgeX = 0.25 * startPt.x + 0.5 * midX + 0.25 * endPt.x;
          badgeY = 0.25 * startPt.y + 0.5 * midY + 0.25 * endPt.y;
        }

        var gEdge = svgEl("g", {
          class: "flow-edge" + (edge.reply ? " flow-edge--reply" : ""),
          tabindex: "0",
          role: "button",
          "data-flow-edge": String(edge.index),
          "aria-label": (edge.index + 1) + ". " + fromNode.label + " to " + toNode.label + ": " + (edge.message || "")
        });

        // Wide invisible hit target so edges are easy to hover/tap
        var hitPath = svgEl("path", { d: dStr, class: "flow-edge-hit" });
        var visPath = svgEl("path", {
          d: dStr,
          class: "flow-edge-path",
          "marker-end": "url(#" + uid + "-arrow)"
        });

        var titleEl = svgEl("title");
        titleEl.textContent = (edge.index + 1) + ". " + fromNode.label + " → " + toNode.label + (edge.message ? ": " + edge.message : "");
        gEdge.appendChild(titleEl);
        gEdge.appendChild(hitPath);
        gEdge.appendChild(visPath);

        var badgeG = svgEl("g", {
          class: "flow-badge",
          transform: "translate(" + badgeX.toFixed(1) + "," + badgeY.toFixed(1) + ")"
        });
        badgeG.appendChild(svgEl("circle", { r: "10.5", class: "flow-badge-bg" }));
        var badgeTxt = svgEl("text", { class: "flow-badge-num", "text-anchor": "middle", "dominant-baseline": "central" });
        badgeTxt.textContent = String(edge.index + 1);
        badgeG.appendChild(badgeTxt);
        gEdge.appendChild(badgeG);

        edgeLayer.appendChild(gEdge);

        var pulseDot = svgEl("circle", { r: "4", class: "flow-pulse", opacity: "0" });
        pulseLayer.appendChild(pulseDot);

        var edgeObj = {
          index: edge.index,
          fromId: edge.fromId,
          toId: edge.toId,
          el: gEdge,
          path: visPath,
          badge: badgeG,
          pulse: pulseDot,
          reply: !!edge.reply,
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

      // Render participant / component nodes
      for (var nk = 0; nk < layout.nodes.length; nk++) {
        var nd = layout.nodes[nk];
        var gNode = svgEl("g", {
          class: "flow-node",
          tabindex: "0",
          role: "button",
          "data-flow-node": nd.id,
          "aria-label": nd.label,
          transform: "translate(" + (nd.cx - nd.w * 0.5).toFixed(1) + "," + (nd.cy - nd.h * 0.5).toFixed(1) + ")"
        });

        var box = svgEl("rect", {
          x: "0", y: "0",
          width: nd.w.toFixed(1),
          height: nd.h.toFixed(1),
          rx: "8", ry: "8",
          class: "flow-node-box"
        });
        var trace = svgEl("rect", {
          x: "0", y: "0",
          width: nd.w.toFixed(1),
          height: nd.h.toFixed(1),
          rx: "8", ry: "8",
          class: "flow-node-trace"
        });
        var anchorDot = svgEl("circle", {
          cx: "12",
          cy: (nd.h * 0.5).toFixed(1),
          r: "3",
          class: "flow-node-dot"
        });
        var labelTxt = svgEl("text", {
          x: "22",
          y: (nd.h * 0.5).toFixed(1),
          class: "flow-node-label",
          "dominant-baseline": "central"
        });
        labelTxt.textContent = truncateLabel(nd.label, layout.narrow ? 19 : 21);

        var nTitle = svgEl("title");
        nTitle.textContent = nd.label;
        gNode.appendChild(nTitle);
        gNode.appendChild(box);
        gNode.appendChild(trace);
        gNode.appendChild(anchorDot);
        gNode.appendChild(labelTxt);
        nodeLayer.appendChild(gNode);

        var perimeter = 2 * (nd.w + nd.h);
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

      // Measure path lengths now that SVG is attached to DOM
      for (var em = 0; em < state.edgeEls.length; em++) {
        var eo = state.edgeEls[em];
        try {
          eo.length = eo.path.getTotalLength() || 120;
        } catch (_) {
          eo.length = 120;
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
        nObj.trace.removeAttribute("stroke-dasharray");
        nObj.trace.removeAttribute("stroke-dashoffset");
      }
      for (var i = 0; i < state.edgeEls.length; i++) {
        var eo = state.edgeEls[i];
        eo.el.classList.add("is-drawn");
        eo.path.style.removeProperty("transition");
        if (eo.reply) {
          eo.path.setAttribute("stroke-dasharray", "5 4");
        } else {
          eo.path.removeAttribute("stroke-dasharray");
        }
        eo.path.removeAttribute("stroke-dashoffset");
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

      // Reset visual state for self-drawing propagation
      for (var id in state.nodeEls) {
        var nObj = state.nodeEls[id];
        nObj.el.classList.remove("is-drawn", "is-igniting");
        nObj.trace.setAttribute("stroke-dasharray", nObj.perimeter.toFixed(1));
        nObj.trace.setAttribute("stroke-dashoffset", nObj.perimeter.toFixed(1));
      }
      for (var i = 0; i < state.edgeEls.length; i++) {
        var eo = state.edgeEls[i];
        eo.el.classList.remove("is-drawn", "is-igniting");
        eo.path.style.setProperty("transition", "none");
        eo.path.setAttribute("stroke-dasharray", eo.length.toFixed(1));
        eo.path.setAttribute("stroke-dashoffset", eo.length.toFixed(1));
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
        // Standalone nodes with no edges: cascade cleanly across nodes
        for (var nk = 0; nk < nodes.length; nk++) {
          (function (nid, delay) {
            state.timers.push(setTimeout(function () { igniteNode(nid); }, delay));
          })(nodes[nk].id, nk * 180);
        }
        state.playing = false;
        return;
      }

      // Propagate step-by-step from the origin node outward
      var firstFrom = state.edgeEls[0].fromId;
      igniteNode(firstFrom);

      var stepSpacing = Math.max(240, Math.min(360, Math.round(1900 / Math.max(2, state.edgeEls.length))));
      var edgeDrawMs = 360;

      for (var s = 0; s < state.edgeEls.length; s++) {
        (function (eo, stepIdx) {
          var startAt = 130 + stepIdx * stepSpacing;
          state.timers.push(setTimeout(function () {
            igniteNode(eo.fromId);
            eo.el.classList.add("is-drawn", "is-igniting");
            eo.path.style.setProperty("transition", "stroke-dashoffset " + edgeDrawMs + "ms cubic-bezier(0.22, 1, 0.36, 1)");
            void eo.path.getBoundingClientRect();
            eo.path.setAttribute("stroke-dashoffset", "0");
            if (opts.onStepPropagate) opts.onStepPropagate(eo.index, true);

            sendSignalPacket(eo, edgeDrawMs, function () {
              igniteNode(eo.toId);
              if (eo.reply) {
                eo.path.style.setProperty("transition", "none");
                eo.path.setAttribute("stroke-dasharray", "5 4");
                eo.path.removeAttribute("stroke-dashoffset");
              }
              state.timers.push(setTimeout(function () {
                eo.el.classList.remove("is-igniting");
                if (opts.onStepPropagate) opts.onStepPropagate(eo.index, false);
              }, 260));
            });
          }, startAt));
        })(state.edgeEls[s], s);
      }

      // Ensure any unvisited participant node lights up cleanly at the end
      var totalMs = 130 + state.edgeEls.length * stepSpacing + edgeDrawMs + 120;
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

    // Defer propagation until the diagram enters the viewport
    var started = false;
    function startOnce() {
      if (started) return;
      started = true;
      renderSvg(true);
    }

    if (typeof IntersectionObserver === "function" && !isReduced()) {
      // Draw static skeleton geometry first so height is immediately stable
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
          eo.path.setAttribute("marker-end", "url(#" + uid + (linked ? "-arrow-active" : "-arrow") + ")");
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
    var fileEls = Array.prototype.slice.call(root.querySelectorAll("[data-wt-file]"));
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
            // Fall back to the owning part's linked steps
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

    // Build diagrams & link every step to its semantically related explanation parts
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

      // Wire interactive numbered step rows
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

    // Wire explanation Part blocks and File chips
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

    // Clicking outside clears any pinned selection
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

    // Collect backtick code spans that look like modules/directories/components
    var codeEls = Array.prototype.slice.call(doc.querySelectorAll("code"));
    var counts = Object.create(null);
    var firstOrder = [];

    function normaliseComponentToken(raw) {
      var t = String(raw || "").trim();
      if (!t || t.length > 36 || /\s/.test(t)) return "";
      // Prefer path/package/directory tokens (e.g. routes/, internal/shell/, dispatch/)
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

    // Pick components: directory/module paths first, or tokens referenced multiple times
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

    // Scan paragraphs & list items for component mentions & directional connections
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
