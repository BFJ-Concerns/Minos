import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { Event } from "./page-document.mjs";
import { openPage, startPreview } from "./script-harness.mjs";

let preview;
let walkthrough;
let description;
before(async () => {
  preview = await startPreview();
  await preview.scenario("Sample");
  walkthrough = await preview.page("/walkthroughs");
  description = await preview.page("/repositories/forgejo/harbour-works/parcel-router/description");
});
after(async () => { await preview?.stop(); });

function runDiagram({ html }, prepare) {
  assert.match(html, /<script src="\/static\/js\/walkthrough-flow.js" defer><\/script>/);
  return openPage(html, undefined, { script: "walkthrough-flow.js", prepare });
}

function press(el, key) {
  el.dispatchEvent(new Event("keydown", { key, bubbles: true }));
}

test("a kept walkthrough enhances its fallback list and preserves step selection at both ends", async () => {
  assert.equal(walkthrough.status, 200);
  const page = runDiagram(walkthrough, (document) => {
    const first = document.querySelector("[data-wt-diagram]");
    first.querySelector("[data-wt-participant]").textContent = "Operator||API";
    first.querySelector('[data-step-index="0"]').setAttribute("data-step-from", "Operator||API");
    first.querySelector('[data-step-index="0"]').setAttribute(
      "data-step-message", "Read dispatch/labels.go before sending the label",
    );
  });
  const diagram = page.document.querySelector("[data-wt-diagram]");
  const detail = diagram.querySelector(".seq-detail-bar");
  const status = diagram.querySelector(".seq-stepper-status");
  const drawing = diagram.querySelector("svg");
  assert.equal(drawing.getAttribute("role"), "group");
  const steps = drawing.querySelectorAll("[data-seq-step]");
  assert.equal(steps[0].getAttribute("role"), "button");
  assert.match(steps[0].getAttribute("aria-label"), /Read dispatch\/labels\.go/);
  const participants = diagram.querySelectorAll(".seq-participant-btn").map((el) => el.textContent);
  assert.ok(diagram.querySelector("[data-wt-fallback-steps]").hidden);
  assert.ok(participants.includes("Operator||API"));
  assert.ok(!participants.includes("Operator"));
  assert.ok(!participants.includes("API"));

  page.click(steps[0]);
  steps[0].focus();
  press(steps[0], "ArrowLeft");
  assert.equal(status.textContent, "1 / " + steps.length);
  assert.deepEqual(detail.querySelectorAll("code").map((el) => el.textContent), ["dispatch/labels.go"]);

  press(steps[0], "ArrowRight");
  assert.equal(page.document.activeElement, steps[1]);
  assert.equal(detail.querySelectorAll("code").length, 0);
  press(steps[1], "ArrowRight");
  assert.match(detail.querySelector(".seq-detail-ends").textContent, /ManifestStore → Dispatcher \(reply\)/);

  page.click(status);
  page.click(diagram.querySelector('[aria-label="Previous step"]'));
  press(steps.at(-1), "ArrowDown");
  assert.equal(status.textContent, steps.length + " / " + steps.length);
  assert.equal(detail.hidden, false);

  diagram.querySelector("[data-flow-stage]").clientWidth = 360;
  page.window.dispatchEvent(new Event("resize"));
  await page.advance(150);
  assert.equal(diagram.querySelector(".seq-compact-row.is-active").getAttribute("data-seq-step"), String(steps.length - 1));
  assert.equal(diagram.querySelector(".seq-detail-bar").hidden, false);

  const fallback = runDiagram(walkthrough, (document) => {
    document.querySelector("[data-flow-stage]").removeAttribute("data-flow-stage");
  });
  assert.equal(fallback.document.querySelector("[data-wt-fallback-steps]").hidden, false);
});

test("the rendered repository description links its stated connections and retains a pin after resize", async () => {
  assert.equal(description.status, 200);
  const page = runDiagram(description);
  const map = page.document.querySelector("[data-desc-map-stage]");
  assert.equal(map.hidden, false);
  assert.equal(map.querySelector("svg").getAttribute("role"), "group");
  assert.equal(map.querySelector("[data-schematic-node]").getAttribute("role"), "button");
  assert.equal(map.querySelectorAll(".schematic-arrowhead").length, 5);
  const edge = map.querySelector('[data-schematic-edge="0"]');
  assert.equal(edge.getAttribute("role"), "button");
  assert.match(edge.getAttribute("aria-label"), /^intake\/ to routes\/:/);
  page.click(edge);
  const linked = page.document.querySelector(".desc-linked-block.is-linked");
  assert.match(linked.textContent, /calls routes\//);
  page.window.dispatchEvent(new Event("resize"));
  await page.advance(150);
  assert.notEqual(map.querySelector('[data-schematic-edge="0"]'), edge);
  assert.ok(map.querySelector('[data-schematic-edge="0"].is-linked'));
  assert.match(map.querySelector(".schematic-caption").textContent, /intake\/ → routes\//);
});

test("a passive call reverses mention order and a same-row arrow arrives on the facing side", () => {
  const page = runDiagram(description, (document) => {
    document.querySelector(".description-doc").innerHTML = `
      <h2>Components</h2>
      <p><code>beta/</code> and <code>gamma/</code> are siblings.</p>
      <h2>How the components connect</h2>
      <p><code>beta/</code> is called by <code>alpha/</code>.</p>
      <p><code>alpha/</code> calls <code>gamma/</code>.</p>
      <p><code>beta/</code> calls <code>gamma/</code>.</p>
      <p><code>gamma/</code> calls <code>beta/</code>.</p>
      <p><code>alpha/</code> and <code>beta/</code> share a setting with <code>settings/</code>.</p>
      <ul><li><p><code>settings/</code> and <code>beta/</code> share a setting.</p></li></ul>
      <h2>Layout</h2>
      <p><code>gamma/</code> and <code>settings/</code> are sibling directories.</p>`;
  });
  const edges = page.document.querySelectorAll("[data-schematic-edge]");
  assert.equal(edges.length, 5);
  assert.equal(page.document.querySelectorAll(".schematic-arrowhead").length, 4);
  assert.match(edges[4].getAttribute("aria-label"), /^beta\/ and settings\/:/);
  assert.ok(page.document.querySelector('[data-schematic-node="settings/"]'));
  assert.match(edges[0].getAttribute("aria-label"), /^alpha\/ to beta\//);

  const node = (name) => page.document.querySelector('[data-schematic-node="' + name + '/"]');
  const check = (edge, target, direction) => {
    const arrowhead = edge.querySelector(".schematic-arrowhead").getAttribute("d");
    const [wingX, wingY, tipX, tipY] = arrowhead.match(/-?\d+(?:\.\d+)?/g).map(Number);
    const [targetX, targetY] = target.getAttribute("transform").match(/-?\d+(?:\.\d+)?/g).map(Number);
    const box = target.querySelector("rect");
    const targetWidth = Number(box.getAttribute("width"));
    assert.equal(Math.sign(tipX - wingX), direction);
    assert.equal(tipX, direction > 0 ? targetX - 1.5 : targetX + targetWidth + 1.5);
    assert.equal(tipY, targetY + Number(box.getAttribute("height")) / 2);
    assert.notEqual(tipY, wingY);
  };
  check(edges[2], node("gamma"), 1);
  check(edges[3], node("beta"), -1);
});


test("the water-tank description connects the imported module and the functions declared in Layout", () => {
  const page = runDiagram(description, (document) => {
    document.querySelector(".description-doc").innerHTML = `
      <h3>Layout</h3>
      <ul>
        <li><code>inlet.py</code>: <code>refill</code>, which adds an inlet delivery to the tank.</li>
        <li><code>outlet.py</code>: <code>dispense</code>, which takes water out against a request.</li>
        <li><code>alarm.py</code>: <code>low_water</code>, the low-water alarm check.</li>
        <li><code>gauge.py</code>: <code>gauge</code>, the operator-facing status built on the alarm.</li>
      </ul>
      <h3>Components</h3>
      <p><code>inlet.py</code>, <code>outlet.py</code>, <code>alarm.py</code> and <code>gauge.py</code>.</p>
      <h3>How the components connect</h3>
      <p>The only import between modules is <code>gauge.py</code> importing <code>low_water</code> from <code>alarm</code>; the gauge has no threshold logic of its own, so any change to the alarm's comparison changes which status the gauge reports.</p>
      <ul><li><code>refill</code> and <code>dispense</code> return the new stored volume.</li></ul>`;
  });
  const map = page.document.querySelector("[data-desc-map-stage]");
  const edges = map.querySelectorAll("[data-schematic-edge]");
  const names = edges.map((el) => el.getAttribute("aria-label").split(": ")[0]);
  assert.deepEqual(names, [
    "gauge.py to alarm.py", "refill and dispense",
    "inlet.py and refill", "outlet.py and dispense", "alarm.py and low_water",
  ]);
  assert.equal(map.querySelectorAll(".schematic-arrowhead").length, 1);
  assert.ok(edges[0].querySelector(".schematic-arrowhead"));
  press(edges[0], "Enter");
  assert.equal(map.querySelector(".schematic-caption").textContent, "gauge.py → alarm.py");
  const linkedMentions = page.document.querySelectorAll(".desc-linked-block.is-linked code.is-linked");
  assert.deepEqual(linkedMentions.map((el) => el.textContent), ["gauge.py", "alarm"]);
});

test("the trail-totals import statement links to the local module without guessing an arrow", async () => {
  const page = runDiagram(description, (document) => {
    document.querySelector(".description-doc").innerHTML = `
      <h3>Layout</h3>
      <ul>
        <li><code>trail.py</code>: the distance calculation.</li>
        <li><code>trail_cli.py</code>: the command-line entry point.</li>
        <li><code>tests/test_trail.py</code>: <code>unittest</code> tests.</li>
      </ul>
      <h3>How the components connect</h3>
      <p><code>trail_cli.py</code> and <code>tests/test_trail.py</code> both import with <code>from trail import total_distance</code>.</p>
      <p><code>argparse</code> converts each argument to <code>float</code> before <code>trail.py</code> sees it.</p>`;
  });
  const map = page.document.querySelector("[data-desc-map-stage]");
  const edges = map.querySelectorAll("[data-schematic-edge]");
  assert.deepEqual(edges.map((el) => el.getAttribute("aria-label").split(": ")[0]), [
    "trail_cli.py and tests/test_trail.py", "tests/test_trail.py and trail.py",
  ]);
  assert.equal(map.querySelectorAll(".schematic-arrowhead").length, 0);
  press(edges[1], "Enter");
  assert.equal(map.querySelector(".schematic-caption").textContent, "tests/test_trail.py and trail.py");

  page.window.dispatchEvent(new Event("resize"));
  await page.advance(150);
  assert.ok(map.querySelector('[data-schematic-node="trail.py"].is-linked'));
  press(page.document.body, "Escape");
  assert.equal(map.querySelectorAll(".is-linked").length, 0);
});

test("a bare module name does not choose between files with the same basename", () => {
  const page = runDiagram(description, (document) => {
    document.querySelector(".description-doc").innerHTML = `
      <h3>Layout</h3>
      <p><code>gauge.py</code>, <code>alarm.py</code> and <code>other/alarm.py</code>.</p>
      <h3>How the components connect</h3>
      <p><code>gauge.py</code> imports <code>low_water</code> from <code>alarm</code>.</p>
      <p><code>alarm.py</code> calls <code>other/alarm.py</code>.</p>`;
  });
  const edges = page.document.querySelectorAll("[data-schematic-edge]");
  assert.equal(edges.length, 1);
  assert.match(edges[0].getAttribute("aria-label"), /^alarm\.py to other\/alarm\.py:/);
});

test("a description with fewer than two components keeps its prose without a map", () => {
  const page = runDiagram(description, (document) => {
    document.querySelector(".description-doc").innerHTML = "<p><code>trail.py</code> adds distances.</p>";
  });
  assert.equal(page.document.querySelector("[data-desc-map-stage]").hidden, true);
  assert.equal(page.document.querySelector(".description-doc").textContent, "trail.py adds distances.");
});
