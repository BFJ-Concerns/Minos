// Self-contained classic sequence diagrams for Minos Walkthroughs and a
// sticky vertical orthogonal component schematic for Repository Descriptions.
//
// Progressively enhances the already-complete server-rendered prose, changes
// table and numbered step lists:
// - Walkthrough diagrams render immediately complete (zero auto-play) as
//   full-width classic sequence charts with labels centred directly on crisp
//   straight horizontal arrows. Clicking any arrow or stepping with Prev/Next
//   spotlights that beat and shows its full message + touched files inside an
//   attached footer bar (nothing jumps off-screen). Clicking a participant
//   isolates its interactions.
// - Repository descriptions render a compact top-to-bottom orthogonal component
//   schematic pinned beside the prose so hovering a paragraph or component
//   always keeps both visible together.
(function () {
  "use strict";

  var SVG_NS = "http://www.w3.org/2000/svg";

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

  function padIndex(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function truncateLabel(text, maxChars) {
    if (!text || text.length <= maxChars) return text || "";
    return text.slice(0, maxChars - 1) + "…";
  }

  // Wrap text into at most 2 concise lines that fit within maxCharsPerLine
  function wrapTwoLines(text, maxCharsPerLine) {
    var clean = String(text || "").trim().replace(/\s+/g, " ");
    if (!clean) return [""];
    if (clean.length <= maxCharsPerLine) return [clean];
    var words = clean.split(" ");
    var line1 = "";
    var idx = 0;
    while (idx < words.length) {
      var cand = line1 ? line1 + " " + words[idx] : words[idx];
      if (cand.length <= maxCharsPerLine || !line1) {
        line1 = cand;
        idx++;
      } else {
        break;
      }
    }
    if (idx >= words.length) return [truncateLabel(line1, maxCharsPerLine)];
    var rest = words.slice(idx).join(" ");
    return [truncateLabel(line1, maxCharsPerLine), truncateLabel(rest, maxCharsPerLine)];
  }

  function chevronPath(tipX, tipY, dirX, dirY, size) {
    var len = Math.hypot(dirX, dirY) || 1;
    var ux = dirX / len;
    var uy = dirY / len;
    var px = -uy;
    var py = ux;
    var back = size || 5.4;
    var wing = (size || 5.4) * 0.72;
    var bx = tipX - ux * back;
    var by = tipY - uy * back;
    return "M " + (bx + px * wing).toFixed(1) + " " + (by + py * wing).toFixed(1) +
           " L " + tipX.toFixed(1) + " " + tipY.toFixed(1) +
           " L " + (bx - px * wing).toFixed(1) + " " + (by - py * wing).toFixed(1);
  }

  function orthogonalRoundedPath(points, radius) {
    if (!points.length) return "";
    if (points.length === 1) return "M " + points[0].x.toFixed(1) + " " + points[0].y.toFixed(1);
    var rMax = radius || 6;
    var parts = ["M " + points[0].x.toFixed(1) + " " + points[0].y.toFixed(1)];
    for (var i = 1; i < points.length - 1; i++) {
      var prev = points[i - 1], curr = points[i], next = points[i + 1];
      var d1x = curr.x - prev.x, d1y = curr.y - prev.y;
      var d2x = next.x - curr.x, d2y = next.y - curr.y;
      var l1 = Math.hypot(d1x, d1y), l2 = Math.hypot(d2x, d2y);
      if (l1 < 0.5 || l2 < 0.5) continue;
      var r = Math.min(rMax, l1 * 0.45, l2 * 0.45);
      var pA = { x: curr.x - (d1x / l1) * r, y: curr.y - (d1y / l1) * r };
      var pB = { x: curr.x + (d2x / l2) * r, y: curr.y + (d2y / l2) * r };
      parts.push("L " + pA.x.toFixed(1) + " " + pA.y.toFixed(1));
      parts.push("Q " + curr.x.toFixed(1) + " " + curr.y.toFixed(1) + " " + pB.x.toFixed(1) + " " + pB.y.toFixed(1));
    }
    var last = points[points.length - 1];
    parts.push("L " + last.x.toFixed(1) + " " + last.y.toFixed(1));
    return parts.join(" ");
  }

  // ---- 1. Classic Self-Contained Sequence Diagram (Walkthroughs) ----------
  function createClassicSequenceDiagram(opts) {
    var host = opts.host;
    var actionsHost = opts.actionsHost;
    var participants = opts.participants;
    var steps = opts.steps;
    if (!host || participants.length < 2 || !steps.length) return null;

    var pIndex = Object.create(null);
    for (var i = 0; i < participants.length; i++) pIndex[participants[i]] = i;

    // Selection state: either { type: "step", index } or { type: "participant", name } or null
    var active = null;
    var ui = {
      partBtns: Object.create(null),
      lifelines: Object.create(null),
      stepEls: [],
      detailBar: null,
      scrollArea: null,
      statusBtn: null
    };

    // Quiet opt-in stepper in diagram header:  ←  All  →  (or  ←  2 / 6  →)
    if (actionsHost) {
      var stepper = document.createElement("div");
      stepper.className = "seq-stepper";
      stepper.setAttribute("role", "group");
      stepper.setAttribute("aria-label", "Step through " + (opts.title || "diagram"));

      var prevBtn = document.createElement("button");
      prevBtn.type = "button";
      prevBtn.className = "seq-stepper-btn";
      prevBtn.textContent = "←";
      prevBtn.title = "Previous step";
      prevBtn.setAttribute("aria-label", "Previous step");

      var statusBtn = document.createElement("button");
      statusBtn.type = "button";
      statusBtn.className = "seq-stepper-status";
      statusBtn.textContent = "All (" + steps.length + ")";
      statusBtn.title = "Show all steps";

      var nextBtn = document.createElement("button");
      nextBtn.type = "button";
      nextBtn.className = "seq-stepper-btn";
      nextBtn.textContent = "→";
      nextBtn.title = "Next step";
      nextBtn.setAttribute("aria-label", "Next step");

      stepper.appendChild(prevBtn);
      stepper.appendChild(statusBtn);
      stepper.appendChild(nextBtn);
      actionsHost.innerHTML = "";
      actionsHost.appendChild(stepper);

      ui.statusBtn = statusBtn;

      prevBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        moveStep(-1);
      });

      nextBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        moveStep(1);
      });

      statusBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        select(null);
      });
    }

    function renderDetailBar() {
      var bar = ui.detailBar;
      if (!bar) return;
      if (!active) {
        bar.hidden = true;
        bar.innerHTML = "";
        return;
      }

      bar.innerHTML = "";
      bar.hidden = false;

      if (active.type === "step") {
        var st = steps[active.index];
        var left = document.createElement("div");
        left.className = "seq-detail-main";

        var badge = document.createElement("span");
        badge.className = "seq-detail-num";
        badge.textContent = padIndex(st.index + 1);

        var ends = document.createElement("span");
        ends.className = "seq-detail-ends";
        ends.textContent = st.from + " → " + st.to + (st.reply ? " (reply)" : "");

        var msg = document.createElement("span");
        msg.className = "seq-detail-msg";
        msg.textContent = st.message;

        left.appendChild(badge);
        left.appendChild(ends);
        left.appendChild(msg);
        bar.appendChild(left);

        if (st.files && st.files.length) {
          var filesWrap = document.createElement("div");
          filesWrap.className = "seq-detail-files";
          st.files.forEach(function (fp) {
            var c = document.createElement("code");
            c.textContent = fp;
            filesWrap.appendChild(c);
          });
          bar.appendChild(filesWrap);
        }
      } else if (active.type === "participant") {
        var pName = active.name;
        var count = steps.filter(function (s) { return s.from === pName || s.to === pName; }).length;
        var info = document.createElement("div");
        info.className = "seq-detail-main";
        var lbl = document.createElement("span");
        lbl.className = "seq-detail-ends";
        lbl.textContent = pName;
        var note = document.createElement("span");
        note.className = "seq-detail-msg";
        note.textContent = "Involved in " + count + " of " + steps.length + " steps";
        info.appendChild(lbl);
        info.appendChild(note);
        bar.appendChild(info);

        var clr = document.createElement("button");
        clr.type = "button";
        clr.className = "seq-detail-clear";
        clr.textContent = "Show all";
        clr.addEventListener("click", function (ev) {
          ev.stopPropagation();
          select(null);
        });
        bar.appendChild(clr);
      }
    }

    function applySelection() {
      var any = !!active;
      host.classList.toggle("is-focused", any);

      var litParticipants = new Set();
      var litSteps = new Set();
      if (active && active.type === "step") {
        var st = steps[active.index];
        litSteps.add(st.index);
        litParticipants.add(st.from);
        litParticipants.add(st.to);
      } else if (active && active.type === "participant") {
        litParticipants.add(active.name);
        steps.forEach(function (s) {
          if (s.from === active.name || s.to === active.name) {
            litSteps.add(s.index);
            litParticipants.add(s.from);
            litParticipants.add(s.to);
          }
        });
      }

      for (var name in ui.partBtns) {
        var pOn = litParticipants.has(name);
        var pDirect = active && active.type === "participant" && active.name === name;
        ui.partBtns[name].classList.toggle("is-active", pOn);
        ui.partBtns[name].setAttribute("aria-pressed", pDirect ? "true" : "false");
        if (ui.lifelines[name]) {
          ui.lifelines[name].classList.toggle("is-active", pOn);
        }
      }

      ui.stepEls.forEach(function (item) {
        item.el.classList.toggle("is-active", litSteps.has(item.index));
      });

      if (ui.statusBtn) {
        if (active && active.type === "step") {
          ui.statusBtn.textContent = (active.index + 1) + " / " + steps.length;
          ui.statusBtn.classList.add("is-stepping");
        } else if (active && active.type === "participant") {
          ui.statusBtn.textContent = truncateLabel(active.name, 14);
          ui.statusBtn.classList.add("is-stepping");
        } else {
          ui.statusBtn.textContent = "All (" + steps.length + ")";
          ui.statusBtn.classList.remove("is-stepping");
        }
      }

      renderDetailBar();
    }

    function select(next) {
      active = next;
      applySelection();
      if (active && active.type === "step") {
        revealStep();
        revealMessage();
      }
    }

    function toggleStep(index) {
      select(active && active.type === "step" && active.index === index ?
        null : { type: "step", index: index });
    }

    function moveStep(direction, focusedIndex) {
      var index = focusedIndex;
      if (index === undefined) {
        index = active && active.type === "step" ? active.index : (direction > 0 ? -1 : steps.length);
      }
      var next = Math.max(0, Math.min(steps.length - 1, index + direction));
      if (!active || active.type !== "step" || active.index !== next) {
        select({ type: "step", index: next });
      }
      if (focusedIndex !== undefined) ui.stepEls[next].el.focus({ preventScroll: true });
    }

    function bindStepKeys(el, index) {
      el.addEventListener("keydown", function (ev) {
        if (ev.key === "ArrowRight" || ev.key === "ArrowDown") {
          ev.preventDefault();
          moveStep(1, index);
        } else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") {
          ev.preventDefault();
          moveStep(-1, index);
        }
      });
    }

    function revealStep() {
      if (!active || active.type !== "step") return;
      var area = ui.scrollArea;
      var view = area.getBoundingClientRect();
      var item = ui.stepEls[active.index].el.getBoundingClientRect();
      if (item.top < view.top) area.scrollTop += item.top - view.top;
      else if (item.bottom > view.bottom) area.scrollTop += item.bottom - view.bottom;
    }

    function revealMessage() {
      ui.detailBar.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    function renderDiagram() {
      ui.partBtns = Object.create(null);
      ui.lifelines = Object.create(null);
      ui.stepEls = [];

      var hostW = host.clientWidth || 880;
      var narrow = hostW < Math.max(520, participants.length * 104);

      var focusedStep = ui.scrollArea && ui.scrollArea.contains(document.activeElement) ?
        document.activeElement.getAttribute("data-seq-step") : null;
      var bounds = host.getBoundingClientRect();
      var keepMessageVisible = active && active.type === "step" &&
        bounds.top < window.innerHeight && bounds.bottom > 0;
      host.innerHTML = "";
      var scrollArea = document.createElement("div");
      scrollArea.className = "seq-diagram-scroll";
      ui.scrollArea = scrollArea;

      if (narrow) {
        // Clean compact vertical list on phones / very narrow screens
        var list = document.createElement("div");
        list.className = "seq-compact-list";
        steps.forEach(function (st) {
          var row = document.createElement("button");
          row.type = "button";
          row.setAttribute("data-seq-step", String(st.index));
          row.className = "seq-compact-row" + (st.reply ? " seq-compact-row--reply" : "");
          var num = document.createElement("span");
          num.className = "seq-compact-num";
          num.textContent = padIndex(st.index + 1);
          var body = document.createElement("span");
          body.className = "seq-compact-body";
          var ends = document.createElement("span");
          ends.className = "seq-compact-ends";
          ends.textContent = st.from + " → " + st.to;
          if (st.reply) {
            var rTag = document.createElement("span");
            rTag.className = "seq-reply-tag";
            rTag.textContent = "reply";
            ends.appendChild(rTag);
          }
          var msg = document.createElement("span");
          msg.className = "seq-compact-msg";
          msg.textContent = st.message;
          body.appendChild(ends);
          body.appendChild(msg);
          row.appendChild(num);
          row.appendChild(body);
          list.appendChild(row);

          ui.stepEls.push({ index: st.index, el: row });
          row.addEventListener("click", function (ev) {
            ev.stopPropagation();
            toggleStep(st.index);
          });
          bindStepKeys(row, st.index);
        });
        scrollArea.appendChild(list);
      } else {
        // Classic full-width self-contained sequence diagram
        var headRow = document.createElement("div");
        headRow.className = "seq-participants-bar";
        headRow.style.gridTemplateColumns = "repeat(" + participants.length + ", minmax(0, 1fr))";

        participants.forEach(function (name) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "seq-participant-btn";
          btn.textContent = name;
          btn.title = "Focus interactions involving " + name;
          btn.setAttribute("aria-pressed", "false");
          headRow.appendChild(btn);
          ui.partBtns[name] = btn;

          btn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            select(active && active.type === "participant" && active.name === name ?
              null : { type: "participant", name: name });
          });
        });
        host.appendChild(headRow);

        var svgWrap = document.createElement("div");
        svgWrap.className = "seq-svg-wrap";

        var W = Math.max(520, hostW);
        var colW = W / participants.length;

        // Pre-compute wrapped label lines and per-step vertical lane heights
        var lanePlans = steps.map(function (st) {
          var fCol = pIndex[st.from];
          var tCol = pIndex[st.to];
          var x1 = (fCol + 0.5) * colW;
          var x2 = (tCol + 0.5) * colW;
          var spanW = Math.abs(x2 - x1);
          var labelBudgetPx = Math.max(195, Math.min(W - 36, spanW + colW * 0.55));
          var maxChars = Math.max(24, Math.floor(labelBudgetPx / 6.8));
          var lines = wrapTwoLines(st.message, maxChars);
          var laneH = lines.length > 1 ? 66 : 52;
          return {
            step: st,
            fCol: fCol,
            tCol: tCol,
            x1: x1,
            x2: x2,
            lines: lines,
            laneH: laneH
          };
        });

        var padTop = 14;
        var padBot = 16;
        var curY = padTop;
        lanePlans.forEach(function (lp) {
          lp.topY = curY;
          lp.arrowY = curY + (lp.lines.length > 1 ? 46 : 34);
          curY += lp.laneH;
        });
        var totalH = curY + padBot;

        var svg = svgEl("svg", {
          class: "seq-diagram-svg",
          viewBox: "0 0 " + W.toFixed(1) + " " + totalH.toFixed(1),
          role: "group",
          "aria-label": (opts.title || "Sequence") + " diagram"
        });

        // Vertical participant lifelines
        var lifelineGroup = svgEl("g", { class: "seq-lifeline-group", "aria-hidden": "true" });
        participants.forEach(function (name, idx) {
          var cx = (idx + 0.5) * colW;
          var line = svgEl("line", {
            x1: cx.toFixed(1), y1: "0",
            x2: cx.toFixed(1), y2: totalH.toFixed(1),
            class: "seq-lifeline"
          });
          lifelineGroup.appendChild(line);
          ui.lifelines[name] = line;
        });
        svg.appendChild(lifelineGroup);

        // Step arrows + labels directly on each arrow
        var stepsGroup = svgEl("g", { class: "seq-steps-group" });
        lanePlans.forEach(function (lp) {
          var st = lp.step;
          var gStep = svgEl("g", {
            class: "seq-step" + (st.reply ? " seq-step--reply" : ""),
            tabindex: "0",
            role: "button",
            "data-seq-step": String(st.index),
            "aria-label": (st.index + 1) + ". " + st.from + " to " + st.to +
              (st.reply ? " (reply)" : "") + ": " + st.message
          });

          var titleEl = svgEl("title");
          titleEl.textContent = (st.index + 1) + ". " + st.from + " → " + st.to +
            (st.reply ? " (reply)" : "") + ": " + st.message;
          gStep.appendChild(titleEl);

          // Full-row subtle hover/active band
          gStep.appendChild(svgEl("rect", {
            x: "0",
            y: lp.topY.toFixed(1),
            width: W.toFixed(1),
            height: lp.laneH.toFixed(1),
            class: "seq-step-band"
          }));

          // Straight horizontal vector (or tight square self-loop)
          var pathD, arrowD, labelAnchorX;
          if (lp.fCol === lp.tCol) {
            var loopW = Math.min(44, colW * 0.42);
            pathD = orthogonalRoundedPath([
              { x: lp.x1, y: lp.arrowY - 8 },
              { x: lp.x1 + loopW, y: lp.arrowY - 8 },
              { x: lp.x1 + loopW, y: lp.arrowY + 8 },
              { x: lp.x1 + 3, y: lp.arrowY + 8 }
            ], 4);
            arrowD = chevronPath(lp.x1 + 2.5, lp.arrowY + 8, -1, 0, 5.2);
            labelAnchorX = lp.x1 + loopW * 0.5;
          } else {
            var dir = lp.x2 > lp.x1 ? 1 : -1;
            var startX = lp.x1 + dir * 3.2;
            var endX = lp.x2 - dir * 1.5;
            pathD = "M " + startX.toFixed(1) + " " + lp.arrowY.toFixed(1) +
                    " L " + endX.toFixed(1) + " " + lp.arrowY.toFixed(1);
            arrowD = chevronPath(lp.x2 - dir * 1.0, lp.arrowY, dir, 0, 5.4);
            labelAnchorX = (lp.x1 + lp.x2) * 0.5;
          }

          var vecPath = svgEl("path", {
            d: pathD,
            class: "seq-arrow-line" + (st.reply ? " seq-arrow-line--reply" : "")
          });
          if (st.reply) vecPath.setAttribute("stroke-dasharray", "4.5 3.5");
          gStep.appendChild(vecPath);

          gStep.appendChild(svgEl("path", {
            d: arrowD,
            class: "seq-arrow-head",
            "aria-hidden": "true"
          }));

          gStep.appendChild(svgEl("circle", {
            cx: lp.x1.toFixed(1),
            cy: (lp.fCol === lp.tCol ? lp.arrowY - 8 : lp.arrowY).toFixed(1),
            r: "2.8",
            class: "seq-arrow-origin",
            "aria-hidden": "true"
          }));

          // Label sitting cleanly right above the arrow with a solid surface
          // backing so vertical lifelines never cut across the text
          var longestLine = lp.lines.reduce(function (m, l) { return Math.max(m, l.length); }, 0);
          var badgePrefix = (st.index + 1) + ". ";
          var estW = Math.min(W - 24, (longestLine + badgePrefix.length) * 6.9 + 18);
          var estH = lp.lines.length > 1 ? 32 : 19;
          var labelCx = Math.max(12 + estW * 0.5, Math.min(W - 12 - estW * 0.5, labelAnchorX));
          var boxTop = lp.arrowY - estH - 6;

          gStep.appendChild(svgEl("rect", {
            x: (labelCx - estW * 0.5).toFixed(1),
            y: boxTop.toFixed(1),
            width: estW.toFixed(1),
            height: estH.toFixed(1),
            rx: "3", ry: "3",
            class: "seq-label-bg"
          }));

          var textEl = svgEl("text", {
            x: labelCx.toFixed(1),
            y: (boxTop + 13).toFixed(1),
            class: "seq-label-text",
            "text-anchor": "middle"
          });

          var numSpan = svgEl("tspan", { class: "seq-label-num" });
          numSpan.textContent = badgePrefix;
          textEl.appendChild(numSpan);

          var line1Span = svgEl("tspan");
          line1Span.textContent = lp.lines[0];
          textEl.appendChild(line1Span);

          if (lp.lines.length > 1) {
            var line2Span = svgEl("tspan", {
              x: labelCx.toFixed(1),
              dy: "14.5"
            });
            line2Span.textContent = lp.lines[1];
            textEl.appendChild(line2Span);
          }

          gStep.appendChild(textEl);
          stepsGroup.appendChild(gStep);

          ui.stepEls.push({ index: st.index, el: gStep });

          gStep.addEventListener("click", function (ev) {
            ev.stopPropagation();
            toggleStep(st.index);
          });
          bindStepKeys(gStep, st.index);
          gStep.addEventListener("keydown", function (ev) {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              toggleStep(st.index);
            }
          });
        });

        svg.appendChild(stepsGroup);
        svgWrap.appendChild(svg);
        scrollArea.appendChild(svgWrap);
      }
      host.appendChild(scrollArea);

      // Slim inline detail bar attached directly to the bottom of the diagram
      // (appears only when a step or participant is spotlighted — zero clutter at rest)
      var detailBar = document.createElement("div");
      detailBar.className = "seq-detail-bar";
      detailBar.hidden = true;
      host.appendChild(detailBar);
      ui.detailBar = detailBar;

      applySelection();
      revealStep();
      if (focusedStep !== null) ui.stepEls[Number(focusedStep)].el.focus({ preventScroll: true });
      if (keepMessageVisible) revealMessage();
    }

    renderDiagram();

    var resizeTimer = 0;
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(renderDiagram, 150);
    }, { passive: true });

    document.addEventListener("click", function () {
      if (active) select(null);
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && active) select(null);
    });

    return {
      clear: function () { select(null); }
    };
  }

  // ---- 2. Sticky Vertical Orthogonal Component Schematic (Repo Desc) ------
  function createVerticalSchematic(opts) {
    var host = opts.host;
    var nodes = opts.nodes;
    var edges = opts.edges;
    if (!host || nodes.length < 2) return null;

    var state = {
      nodeEls: Object.create(null),
      edgeEls: [],
      highlight: null
    };

    var headBar = document.createElement("div");
    headBar.className = "schematic-bar";
    var titleSpan = document.createElement("span");
    titleSpan.className = "schematic-title";
    titleSpan.textContent = opts.title || "Component map";
    headBar.appendChild(titleSpan);

    var svgWrap = document.createElement("div");
    svgWrap.className = "schematic-svg-wrap";

    var footer = document.createElement("div");
    footer.className = "schematic-caption";
    footer.textContent = "Hover or click a component or paragraph";

    host.innerHTML = "";
    host.appendChild(headBar);
    host.appendChild(svgWrap);
    host.appendChild(footer);

    function computeVerticalLayout(containerW) {
      var W = Math.max(240, Math.min(containerW || 340, 440));
      var nodeH = 34;

      var byId = Object.create(null);
      var out = Object.create(null);
      var inDeg = Object.create(null);
      nodes.forEach(function (nd, idx) {
        byId[nd.id] = {
          id: nd.id,
          label: nd.label,
          index: idx,
          w: Math.max(98, Math.min(164, nd.label.length * 8.0 + 30)),
          h: nodeH,
          layer: -1,
          col: 0,
          cx: 0,
          cy: 0
        };
        out[nd.id] = [];
        inDeg[nd.id] = 0;
      });

      edges.forEach(function (e) {
        if (e.fromId !== e.toId && byId[e.fromId] && byId[e.toId]) {
          if (out[e.fromId].indexOf(e.toId) === -1) {
            out[e.fromId].push(e.toId);
            inDeg[e.toId]++;
          }
        }
      });

      // Use mention order to lay out undirected edges. Keep isolated
      // components selectable alongside the connected ones.
      var startId = null;
      var rows = [];
      if (edges.length) {
        startId = edges[0].fromId;
        for (var ni = 0; ni < nodes.length; ni++) {
          if (inDeg[nodes[ni].id] === 0 && out[nodes[ni].id].length) {
            startId = nodes[ni].id;
            break;
          }
        }

        byId[startId].layer = 0;
        var queue = [startId];
        while (queue.length) {
          var current = byId[queue.shift()];
          (rows[current.layer] ||= []).push(current);
          out[current.id].forEach(function (id) {
            if (byId[id].layer === -1) {
              byId[id].layer = current.layer + 1;
              queue.push(id);
            }
          });
        }
      }

      var unplaced = nodes.map(function (node) { return byId[node.id]; })
        .filter(function (node) { return node.layer === -1; });
      while (unplaced.length) rows.push(unplaced.splice(0, 2));

      rows.forEach(function (row, layer) {
        row.sort(function (a, b) { return a.index - b.index; });
        row.forEach(function (node) { node.layer = layer; });
      });

      var backCount = 0;
      var skipCount = 0;
      edges.forEach(function (e) {
        var a = byId[e.fromId], b = byId[e.toId];
        if (!a || !b || a === b) return;
        if (b.layer < a.layer) backCount++;
        else if (b.layer - a.layer > 1) skipCount++;
      });

      var leftRailSpace = skipCount > 0 ? 22 + Math.min(3, skipCount) * 14 : 14;
      var rightRailSpace = backCount > 0 ? 28 + Math.min(3, backCount) * 14 : 14;
      var usableW = Math.max(140, W - leftRailSpace - rightRailSpace);
      var spineX = leftRailSpace + usableW * 0.5;
      var padY = 18;
      var gapY = 36;

      var placed = [];
      rows.forEach(function (rowArr, rIdx) {
        var cy = padY + nodeH * 0.5 + rIdx * (nodeH + gapY);
        var count = rowArr.length;
        rowArr.forEach(function (nd, cIdx) {
          nd.layer = rIdx;
          nd.col = cIdx;
          if (count === 1) {
            nd.cx = spineX;
          } else {
            var span = usableW / count;
            nd.w = Math.min(nd.w, span - 14);
            nd.cx = leftRailSpace + (cIdx + 0.5) * span;
          }
          nd.cy = cy;
          placed.push(nd);
        });
      });

      var totalH = padY * 2 + rows.length * nodeH + Math.max(0, rows.length - 1) * gapY;
      return {
        width: W,
        height: totalH,
        nodes: placed,
        byId: byId,
        originId: startId,
        leftRailSpace: leftRailSpace,
        rightStart: leftRailSpace + usableW
      };
    }

    function renderSvg() {
      state.nodeEls = Object.create(null);
      state.edgeEls = [];

      var containerW = svgWrap.clientWidth || host.clientWidth || 320;
      var layout = computeVerticalLayout(containerW);

      var svg = svgEl("svg", {
        class: "schematic-svg",
        viewBox: "0 0 " + layout.width.toFixed(1) + " " + layout.height.toFixed(1),
        role: "group",
        "aria-label": (opts.title || "Component map") + " schematic"
      });

      var edgeLayer = svgEl("g", { class: "schematic-edges" });
      var nodeLayer = svgEl("g", { class: "schematic-nodes" });
      svg.appendChild(edgeLayer);
      svg.appendChild(nodeLayer);

      var backLane = 0;
      var skipLane = 0;

      edges.forEach(function (edge) {
        var a = layout.byId[edge.fromId];
        var b = layout.byId[edge.toId];
        if (!a || !b || a === b) return;

        var pts, arrTipX, arrTipY, arrDirX, arrDirY;
        var isReturn = edge.directed && b.layer < a.layer;

        if (b.layer === a.layer) {
          var direction = b.cx > a.cx ? 1 : -1;
          if (Math.abs(a.col - b.col) === 1) {
            pts = [
              { x: a.cx + direction * (a.w * 0.5 + 1), y: a.cy },
              { x: b.cx - direction * (b.w * 0.5 + 2), y: b.cy }
            ];
            arrTipX = b.cx - direction * (b.w * 0.5 + 1.5); arrTipY = b.cy;
            arrDirX = direction; arrDirY = 0;
          } else {
            var railY = a.cy - a.h * 0.5 - 10;
            pts = [
              { x: a.cx, y: a.cy - a.h * 0.5 - 1 },
              { x: a.cx, y: railY },
              { x: b.cx, y: railY },
              { x: b.cx, y: b.cy - b.h * 0.5 - 2 }
            ];
            arrTipX = b.cx; arrTipY = b.cy - b.h * 0.5 - 1.5;
            arrDirX = 0; arrDirY = 1;
          }
        } else if (b.layer === a.layer + 1 && Math.abs(b.cx - a.cx) < 1) {
          // Dead-straight vertical flow down the spine
          pts = [
            { x: a.cx, y: a.cy + a.h * 0.5 + 1 },
            { x: b.cx, y: b.cy - b.h * 0.5 - 2 }
          ];
          arrTipX = b.cx; arrTipY = b.cy - b.h * 0.5 - 1.5;
          arrDirX = 0; arrDirY = 1;
        } else if (b.layer === a.layer + 1) {
          var midY = ((a.cy + a.h * 0.5) + (b.cy - b.h * 0.5)) * 0.5;
          pts = [
            { x: a.cx, y: a.cy + a.h * 0.5 + 1 },
            { x: a.cx, y: midY },
            { x: b.cx, y: midY },
            { x: b.cx, y: b.cy - b.h * 0.5 - 2 }
          ];
          arrTipX = b.cx; arrTipY = b.cy - b.h * 0.5 - 1.5;
          arrDirX = 0; arrDirY = 1;
        } else if (b.layer > a.layer + 1) {
          // Forward skip rail cleanly down the left gutter
          var leftX = Math.max(10, layout.leftRailSpace - 10 - skipLane * 14);
          skipLane++;
          pts = [
            { x: a.cx - a.w * 0.5 - 1, y: a.cy },
            { x: leftX, y: a.cy },
            { x: leftX, y: b.cy },
            { x: b.cx - b.w * 0.5 - 2, y: b.cy }
          ];
          arrTipX = b.cx - b.w * 0.5 - 1.5; arrTipY = b.cy;
          arrDirX = 1; arrDirY = 0;
        } else {
          // Feedback / return rail cleanly up the right gutter
          var rightX = Math.min(layout.width - 10, Math.max(a.cx + a.w * 0.5, b.cx + b.w * 0.5) + 22 + backLane * 14);
          backLane++;
          pts = [
            { x: a.cx + a.w * 0.5 + 1, y: a.cy },
            { x: rightX, y: a.cy },
            { x: rightX, y: b.cy },
            { x: b.cx + b.w * 0.5 + 2, y: b.cy }
          ];
          arrTipX = b.cx + b.w * 0.5 + 1.5; arrTipY = b.cy;
          arrDirX = -1; arrDirY = 0;
        }

        var dStr = orthogonalRoundedPath(pts, 7);
        var message = edge.message ? ": " + edge.message : "";

        var gEdge = svgEl("g", {
          class: "schematic-edge" + (isReturn ? " schematic-edge--return" : ""),
          tabindex: "0",
          role: "button",
          "data-schematic-edge": String(edge.index),
          "aria-label": connectionLabel(edge, " to ") + message
        });

        var titleEl = svgEl("title");
        titleEl.textContent = connectionLabel(edge) + message;
        gEdge.appendChild(titleEl);
        gEdge.appendChild(svgEl("path", { d: dStr, class: "schematic-edge-hit" }));
        var visPath = svgEl("path", { d: dStr, class: "schematic-edge-path" });
        if (isReturn) visPath.setAttribute("stroke-dasharray", "4 3.5");
        gEdge.appendChild(visPath);
        if (edge.directed) {
          var arrStr = chevronPath(arrTipX, arrTipY, arrDirX, arrDirY, 5.2);
          gEdge.appendChild(svgEl("path", { d: arrStr, class: "schematic-arrowhead", "aria-hidden": "true" }));
        }
        edgeLayer.appendChild(gEdge);

        var edgeObj = {
          index: edge.index,
          fromId: edge.fromId,
          toId: edge.toId,
          message: edge.message,
          el: gEdge
        };
        state.edgeEls.push(edgeObj);

        gEdge.addEventListener("pointerenter", function (ev) {
          if (ev.pointerType === "touch") return;
          if (opts.onHover) opts.onHover({ type: "edge", index: edgeObj.index });
        });
        gEdge.addEventListener("pointerleave", function (ev) {
          if (ev.pointerType === "touch") return;
          if (opts.onLeave) opts.onLeave();
        });
        gEdge.addEventListener("focus", function () {
          if (opts.onHover) opts.onHover({ type: "edge", index: edgeObj.index });
        });
        gEdge.addEventListener("blur", function () {
          if (opts.onLeave) opts.onLeave();
        });
        gEdge.addEventListener("click", function (ev) {
          ev.stopPropagation();
          if (opts.onSelect) opts.onSelect({ type: "edge", index: edgeObj.index });
        });
        gEdge.addEventListener("keydown", function (ev) {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            if (opts.onSelect) opts.onSelect({ type: "edge", index: edgeObj.index });
          }
        });
      });

      layout.nodes.forEach(function (nd) {
        var isOrigin = nd.id === layout.originId;
        var gNode = svgEl("g", {
          class: "schematic-node" + (isOrigin ? " schematic-node--origin" : ""),
          tabindex: "0",
          role: "button",
          "data-schematic-node": nd.id,
          "aria-label": nd.label,
          transform: "translate(" + (nd.cx - nd.w * 0.5).toFixed(1) + "," + (nd.cy - nd.h * 0.5).toFixed(1) + ")"
        });

        var nTitle = svgEl("title");
        nTitle.textContent = nd.label;
        gNode.appendChild(nTitle);

        gNode.appendChild(svgEl("rect", {
          x: "0", y: "0",
          width: nd.w.toFixed(1),
          height: nd.h.toFixed(1),
          rx: "4", ry: "4",
          class: "schematic-node-box"
        }));

        var label = svgEl("text", {
          x: (nd.w * 0.5).toFixed(1),
          y: (nd.h * 0.5).toFixed(1),
          class: "schematic-node-label",
          "text-anchor": "middle",
          "dominant-baseline": "central"
        });
        label.textContent = truncateLabel(nd.label, 18);
        gNode.appendChild(label);
        nodeLayer.appendChild(gNode);

        state.nodeEls[nd.id] = { id: nd.id, el: gNode };

        gNode.addEventListener("pointerenter", function (ev) {
          if (ev.pointerType === "touch") return;
          if (opts.onHover) opts.onHover({ type: "node", id: nd.id });
        });
        gNode.addEventListener("pointerleave", function (ev) {
          if (ev.pointerType === "touch") return;
          if (opts.onLeave) opts.onLeave();
        });
        gNode.addEventListener("focus", function () {
          if (opts.onHover) opts.onHover({ type: "node", id: nd.id });
        });
        gNode.addEventListener("blur", function () {
          if (opts.onLeave) opts.onLeave();
        });
        gNode.addEventListener("click", function (ev) {
          ev.stopPropagation();
          if (opts.onSelect) opts.onSelect({ type: "node", id: nd.id });
        });
        gNode.addEventListener("keydown", function (ev) {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            if (opts.onSelect) opts.onSelect({ type: "node", id: nd.id });
          }
        });
      });

      svgWrap.innerHTML = "";
      svgWrap.appendChild(svg);
    }

    function setHighlights(activeNodes, activeEdges, captionText) {
      state.highlight = { nodes: activeNodes, edges: activeEdges, caption: captionText };
      host.classList.toggle("is-highlighting", activeNodes.size > 0 || activeEdges.size > 0);
      for (var id in state.nodeEls) {
        state.nodeEls[id].el.classList.toggle("is-linked", activeNodes.has(id));
      }
      state.edgeEls.forEach(function (eo) {
        eo.el.classList.toggle("is-linked", activeEdges.has(eo.index));
      });
      footer.textContent = captionText || "Hover or click a component or paragraph";
      footer.classList.toggle("is-active", !!captionText);
    }

    renderSvg();

    var resizeTimer = 0;
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        renderSvg();
        var highlight = state.highlight;
        if (highlight) setHighlights(highlight.nodes, highlight.edges, highlight.caption);
      }, 150);
    }, { passive: true });

    return { setHighlights: setHighlights };
  }

  // ---- 3. Wire up Walkthrough detail screen -------------------------------
  function initWalkthrough() {
    var root = document.querySelector("[data-wt-root]");
    if (!root) return;

    var changedFiles = new Set(Array.from(root.querySelectorAll("[data-wt-file]"), function (el) {
      return el.getAttribute("data-wt-file");
    }));

    var diagramRoots = Array.prototype.slice.call(root.querySelectorAll("[data-wt-diagram]"));
    diagramRoots.forEach(function (dRoot) {
      var stage = dRoot.querySelector("[data-flow-stage]");
      var actionsHost = dRoot.querySelector("[data-wt-diagram-actions]");
      var fallbackList = dRoot.querySelector("[data-wt-fallback-steps]");
      var title = dRoot.getAttribute("data-wt-diagram-title") || "Sequence";
      var rawParticipants = Array.from(dRoot.querySelectorAll("[data-wt-participant]"), function (el) {
        return el.textContent;
      });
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

        // A step has no file list of its own. Use only paths the message names.
        var names = new Set();
        for (var token of msg.matchAll(/`([^`]+)`|[\p{L}\p{N}_.@/+-]+/gu)) {
          var path = token[1] || token[0].replace(/[.]+$/, "");
          if (changedFiles.has(path)) names.add(path);
        }

        return {
          index: sIdx,
          from: from,
          to: to,
          message: msg,
          reply: reply,
          files: Array.from(names)
        };
      });

      if (stage && participantOrder.length >= 2 && steps.length) {
        var ctrl = createClassicSequenceDiagram({
          host: stage,
          actionsHost: actionsHost,
          title: title,
          participants: participantOrder,
          steps: steps
        });
        if (ctrl && fallbackList) {
          fallbackList.hidden = true;
        }
      }
    });
  }

  function connectionLabel(edge, arrow = " → ") {
    return edge.fromId + (edge.directed ? arrow : " and ") + edge.toId;
  }

  // An arrow needs wording whose direction can be read from both endpoints.
  function directedDescriptionConnection(block, componentFor) {
    var code = Array.from(block.querySelectorAll("code"));
    if (code.length < 2 || code.length > 3) return null;
    if (code.some(function (el) { return el.parentNode !== block; })) return null;

    var siblings = Array.from(block.childNodes);
    var positions = code.map(function (el) { return siblings.indexOf(el); });
    function textBetween(start, end) {
      return siblings.slice(start, end).map(function (node) { return node.textContent; }).join("").trim();
    }

    var first = componentFor(code[0].textContent);
    var last = componentFor(code.at(-1).textContent, code.length === 3);
    if (!first || !last || first === last) return null;

    var lead = textBetween(0, positions[0]);
    var relation = textBetween(positions[0] + 1, positions[1]);
    if (code.length === 3) {
      if ((!lead || /^(?:the )?(?:only )?import between modules is$/i.test(lead)) &&
          /^(?:imports|importing)$/i.test(relation) &&
          /^from$/i.test(textBetween(positions[1] + 1, positions[2]))) {
        return { fromId: first, toId: last, directed: true };
      }
      return null;
    }
    if (lead) return null;
    if (/^(?:←|(?:is|are) (?:called|invoked|started|used|read|written) by)$/i.test(relation)) {
      return { fromId: last, toId: first, directed: true };
    }
    if (/^(?:→|(?:calls|invokes|starts|uses|reads from|writes to))$/i.test(relation) ||
        /^(?:writes? [^.!?;]+ (?:into|to)|(?:passes|hands|sends|supplies) [^.!?;]+ to|(?:requests|reads|loads|fetches) [^.!?;]+ (?:from|defined in))$/i.test(relation) ||
        /^(?:validates|checks|verifies|normalises) [^.!?;,]+ and (?:calls|invokes|starts)$/i.test(relation)) {
      return { fromId: first, toId: last, directed: true };
    }
    return null;
  }

  // ---- 4. Wire up Repository Description sticky vertical schematic --------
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

    // A bare Python import name can identify a displayed module file. Check
    // every recorded path for ambiguity, including files outside the map.
    var pythonModules = new Map();
    firstOrder.forEach(function (token) {
      var module = /(?:^|\/)([a-zA-Z_][\w]*)\.py$/.exec(token);
      if (!module) return;
      var name = module[1];
      pythonModules.set(name, pythonModules.has(name) ? null : token);
    });

    function componentFor(raw, importTarget = false) {
      var token = raw.trim();
      var importName = /^from ([a-zA-Z_][\w]*) import [a-zA-Z_]/.exec(token);
      var moduleName = importName ? importName[1] : token;
      if ((!importTarget && !importName) || !pythonModules.has(moduleName)) {
        if (compSet[token]) return token;
      }
      var module = pythonModules.get(moduleName);
      return module && compSet[module] ? module : null;
    }

    var blocks = Array.prototype.slice.call(doc.querySelectorAll("p, li"));
    var blockLinks = [];
    var connections = new Map();
    var directedPairs = new Set();
    var section = "";

    var children = Array.prototype.slice.call(doc.children);
    var sections = new Map();
    children.forEach(function (child) {
      if (/^H[1-6]$/.test(child.tagName)) {
        section = child.textContent.trim().toLowerCase();
      } else if (section === "how the components connect" || section === "layout") {
        if (child.tagName === "UL" || child.tagName === "OL") {
          child.querySelectorAll("li").forEach(function (li) { sections.set(li, section); });
        } else {
          sections.set(child, section);
        }
      }
    });

    function pairKey(edge) {
      return JSON.stringify([edge.fromId, edge.toId].sort());
    }

    function addConnection(edge, block) {
      var pair = pairKey(edge);
      var key = edge.directed ? JSON.stringify([edge.fromId, edge.toId, true]) : pair;
      if (connections.has(key)) return;
      if (edge.directed) directedPairs.add(pair);
      edge.message = block.textContent.trim().slice(0, 140);
      edge.blockEl = block;
      connections.set(key, edge);
    }

    var declarations = [];
    blocks.forEach(function (block) {
      var mentioned = [];
      block.querySelectorAll("code").forEach(function (cEl) {
        if (cEl.closest("pre") || cEl.closest("p, li") !== block) return;
        var token = componentFor(cEl.textContent);
        if (!token) return;
        if (token !== cEl.textContent.trim()) compSet[token].els.push(cEl);
        if (mentioned.indexOf(token) === -1) mentioned.push(token);
      });
      if (mentioned.length) blockLinks.push({ el: block, components: mentioned });

      var blockSection = sections.get(block) || sections.get(block.closest("li"));
      if (blockSection === "layout") {
        var code = block.querySelectorAll("code");
        if (code.length < 2 || code[0].closest("p, li") !== block || code[1].closest("p, li") !== block) return;
        var from = code[0].textContent.trim();
        var to = code[1].textContent.trim();
        if (from !== to && compSet[from] && compSet[to] &&
            block.textContent.trim().startsWith(from + ": " + to)) {
          declarations.push({ edge: { fromId: from, toId: to, directed: false }, block: block });
        }
        return;
      }
      if (blockSection !== "how the components connect") return;
      var directed = directedDescriptionConnection(block, componentFor);
      if (directed) {
        addConnection(directed, block);
        return;
      }
      // Join successive mentions in the prose, keeping longer lists readable.
      for (var i = 1; i < mentioned.length; i++) {
        addConnection({ fromId: mentioned[i - 1], toId: mentioned[i], directed: false }, block);
      }
    });

    // Layout entries of the form `file`: `symbol` also identify ownership.
    declarations.forEach(function (entry) { addConnection(entry.edge, entry.block); });

    // An explicit arrow already represents the pair, wherever it is stated.
    var edges = Array.from(connections.values()).filter(function (edge) {
      return edge.directed || !directedPairs.has(pairKey(edge));
    });
    edges.forEach(function (edge, index) { edge.index = index; });

    var graphNodes = candidates.map(function (c) { return { id: c.token, label: c.token }; });
    var pinned = null;
    var controller = null;

    function clearDescHighlight() {
      root.removeAttribute("data-desc-highlighting");
      blockLinks.forEach(function (bl) { bl.el.classList.remove("is-linked"); });
      candidates.forEach(function (c) {
        c.els.forEach(function (el) { el.classList.remove("is-linked"); });
      });
      if (controller) controller.setHighlights(new Set(), new Set(), "");
    }

    function applyDescHighlight(source) {
      clearDescHighlight();
      if (!source) return;
      var activeNodes = new Set();
      var activeEdges = new Set();
      var activeBlocks = new Set();
      var captionText = "";

      if (source.type === "node") {
        activeNodes.add(source.id);
        var relNames = [];
        edges.forEach(function (e) {
          if (e.fromId === source.id || e.toId === source.id) {
            activeEdges.add(e.index);
            activeNodes.add(e.fromId);
            activeNodes.add(e.toId);
            relNames.push(connectionLabel(e));
          }
        });
        blockLinks.forEach(function (bl) {
          if (bl.components.indexOf(source.id) !== -1) activeBlocks.add(bl.el);
        });
        captionText = source.id + (relNames.length ? " · " + relNames.slice(0, 2).join(", ") : "");
      } else if (source.type === "edge") {
        var ed = edges[source.index];
        if (!ed) return;
        activeEdges.add(ed.index);
        activeNodes.add(ed.fromId);
        activeNodes.add(ed.toId);
        if (ed.blockEl) activeBlocks.add(ed.blockEl);
        captionText = connectionLabel(ed);
      } else if (source.type === "block") {
        var bl = blockLinks[source.blockIdx];
        if (!bl) return;
        activeBlocks.add(bl.el);
        bl.components.forEach(function (id) { activeNodes.add(id); });
        edges.forEach(function (e) {
          if (e.blockEl === bl.el || (activeNodes.has(e.fromId) && activeNodes.has(e.toId))) {
            activeEdges.add(e.index);
          }
        });
        captionText = bl.components.join(", ");
      }

      root.setAttribute("data-desc-highlighting", "true");
      blockLinks.forEach(function (bl) {
        bl.el.classList.toggle("is-linked", activeBlocks.has(bl.el));
      });
      candidates.forEach(function (c) {
        var on = activeNodes.has(c.token);
        c.els.forEach(function (el) { el.classList.toggle("is-linked", on); });
      });
      if (controller) controller.setHighlights(activeNodes, activeEdges, captionText);
    }

    function toggleDescPin(source) {
      var key = JSON.stringify(source);
      if (pinned && JSON.stringify(pinned) === key) {
        pinned = null;
        clearDescHighlight();
      } else {
        pinned = source;
        applyDescHighlight(source);
      }
    }

    stage.hidden = false;
    root.classList.add("desc-split--has-map");
    controller = createVerticalSchematic({
      host: stage,
      title: "Component map",
      nodes: graphNodes,
      edges: edges,
      onHover: function (ev) {
        if (!pinned) applyDescHighlight(ev);
      },
      onLeave: function () {
        if (!pinned) clearDescHighlight();
      },
      onSelect: function (ev) {
        toggleDescPin(ev);
      }
    });

    blockLinks.forEach(function (bl, idx) {
      bl.el.classList.add("desc-linked-block");
      bl.el.addEventListener("pointerenter", function (ev) {
        if (ev.pointerType === "touch" || pinned) return;
        applyDescHighlight({ type: "block", blockIdx: idx });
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
