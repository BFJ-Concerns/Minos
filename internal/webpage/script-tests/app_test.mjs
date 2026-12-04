// What the operator page's script (`static/js/app.js`) does to a page the
// service rendered: keeping a live screen current through readings that
// succeed, run slow, fail and recover, and filtering a screen's rows.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { openPage, startPreview } from "./script-harness.mjs";

const QUEUE_INTERVAL = 30_000;
const READING_DEADLINE = 120_000;

let pages;
let preview;

before(async () => {
  preview = await startPreview();
  pages = {};
  for (const [name, scenario, path] of [
    ["queue", "Sample", "/queue"],
    ["queueNothingWaiting", "Progressed", "/queue"],
    ["queueUnreadable", "Unavailable", "/queue"],
    ["failures", "Sample", "/failures"],
  ]) {
    await preview.scenario(scenario);
    pages[name] = await preview.page(path);
  }
  assert.equal(pages.queueUnreadable.status, 500, "the Unavailable queue should be the page's failure screen");
});

after(async () => {
  await preview?.stop();
});

function liveControl(page) {
  const control = page.document.querySelector("[data-live-control]");
  return { state: control.getAttribute("data-state"), label: control.querySelector("[data-live-label]").textContent };
}

function filterInput(page) {
  return page.document.querySelector("[data-live-root] [data-filter-input]");
}

function rowFor(page, pullRequest) {
  return page.document
    .querySelectorAll("[data-filter-item]")
    .find((row) => row.getAttribute("data-filter-text").includes(pullRequest + " ")) || null;
}

function shown(element) {
  for (let at = element; at && at.nodeType === 1; at = at.parentNode) {
    if (at.hidden) return false;
  }
  return true;
}

describe("live refresh", () => {
  test("keeps the reading, the filter and the focus through a success, a reading held past its deadline and a recovery", async () => {
    const page = openPage(pages.queue.html, "http://minos.test/queue");
    const root = page.document.querySelector("[data-live-root]");
    assert.deepEqual(liveControl(page), { state: "active", label: "Live" });

    page.type(filterInput(page), "#50");
    assert.ok(shown(rowFor(page, "#50")), "the filter shows the deferred pull request");
    assert.ok(!shown(rowFor(page, "#51")), "the filter hides the waiting pull request");
    const link = root.querySelector('a[href="/live"]');
    link.focus();

    // A reading that succeeds brings the screen up to date in place.
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 1);
    assert.equal(page.requests[0].url, "http://minos.test/queue");
    assert.equal(liveControl(page).label, "Updating…");
    await page.respond(pages.queueNothingWaiting.html);
    assert.deepEqual(liveControl(page), { state: "active", label: "Live" });
    assert.equal(rowFor(page, "#51"), null, "the claimed pull request has left the queue");
    assert.ok(shown(rowFor(page, "#50")));
    assert.equal(filterInput(page).value, "#50");
    assert.equal(page.document.activeElement, link, "focus stays on the link it was on");

    // A reading slower than the interval is slow, not failed.
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 2);
    await page.advance(QUEUE_INTERVAL);
    assert.deepEqual(liveControl(page), { state: "active", label: "Slow reading…" });
    assert.ok(!page.requests[1].aborted);

    // Held past its deadline, it fails and says so, keeping what it showed.
    await page.advance(READING_DEADLINE - QUEUE_INTERVAL);
    assert.ok(page.requests[1].aborted, "the deadline abandons the reading");
    const failed = liveControl(page);
    assert.equal(failed.state, "error");
    assert.match(failed.label, /^Update failed/);
    assert.notEqual(failed.label, "Live");
    assert.ok(shown(rowFor(page, "#50")), "the last reading stays on screen");
    assert.equal(filterInput(page).value, "#50");
    assert.equal(page.document.activeElement, link);

    // The next reading succeeds on the same document.
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 3);
    await page.respond(pages.queue.html);
    assert.deepEqual(liveControl(page), { state: "active", label: "Live" });
    assert.equal(page.document.querySelector("[data-live-root]"), root);
    assert.equal(filterInput(page).value, "#50", "the operator's filter survives the recovery");
    assert.ok(rowFor(page, "#51"), "the recovered reading is on screen");
    assert.ok(!shown(rowFor(page, "#51")), "and the filter still applies to it");
    assert.ok(shown(rowFor(page, "#50")));
    const focused = page.document.activeElement;
    assert.equal(focused.getAttribute("href"), "/live", "focus returns to the same link");
    assert.ok(root.contains(focused));
  });

  test("a refresh by hand keeps the operator's text, selection and focus in the filter, through a failure and a recovery", async () => {
    const page = openPage(pages.queue.html, "http://minos.test/queue");
    const refresh = page.document.querySelector("[data-live-refresh]");
    const input = filterInput(page);
    page.type(input, "draft");
    input.setSelectionRange(1, 3);

    page.click(refresh);
    await page.respond(pages.queueNothingWaiting.html);
    assert.deepEqual(liveControl(page), { state: "active", label: "Live" });
    assert.equal(page.document.activeElement, input);
    assert.equal(input.value, "draft");

    page.click(refresh);
    await page.respond(pages.queueUnreadable.html, pages.queueUnreadable.status);
    assert.equal(liveControl(page).state, "error");
    assert.equal(page.document.activeElement, input);
    assert.ok(shown(rowFor(page, "#50")), "a failed reading leaves the last one on screen");

    page.click(refresh);
    await page.respond(pages.queue.html);
    assert.deepEqual(liveControl(page), { state: "active", label: "Live" });
    const restored = page.document.activeElement;
    assert.ok(restored.hasAttribute("data-filter-input"), "focus returns to the filter");
    assert.equal(restored.value, "draft");
    assert.deepEqual([restored.selectionStart, restored.selectionEnd], [1, 3]);
    assert.ok(!shown(rowFor(page, "#51")));
  });

  test("a screen that opened on a failed reading says so until a reading succeeds", async () => {
    const page = openPage(pages.queueUnreadable.html, "http://minos.test/queue");
    assert.equal(liveControl(page).state, "error");
    assert.match(liveControl(page).label, /^Update failed/);

    await page.advance(QUEUE_INTERVAL);
    await page.respond(pages.queue.html);
    assert.deepEqual(liveControl(page), { state: "active", label: "Live" });
    assert.ok(shown(rowFor(page, "#51")));
    assert.equal(page.document.querySelector("[data-live-root]").getAttribute("data-live-failed"), null);
  });
});

describe("filters", () => {
  test("a section with nothing to show keeps its explanation until a filter is in use", () => {
    const page = openPage(pages.queueNothingWaiting.html, "http://minos.test/queue");
    const waiting = page.document.getElementById("waiting");
    const deferrals = page.document.getElementById("deferrals");
    const noMatch = page.document.querySelector("[data-filter-empty]");
    assert.equal(waiting.querySelectorAll("[data-filter-item]").length, 0);
    assert.ok(shown(waiting));
    assert.match(waiting.textContent, /No pull requests were waiting for a slot\./);
    assert.ok(!shown(noMatch));

    page.type(filterInput(page), "#50");
    assert.ok(!shown(waiting), "an empty section steps aside for a filter");
    assert.ok(shown(deferrals));
    assert.ok(!shown(noMatch));

    page.type(filterInput(page), "no such pull request");
    assert.ok(!shown(deferrals));
    assert.ok(shown(noMatch), "nothing matching says so");

    page.type(filterInput(page), "");
    assert.ok(shown(waiting), "clearing the filter brings the explanation back");
    assert.ok(shown(deferrals));
    assert.ok(!shown(noMatch));
  });

  test("a stage whose name has a capital shows its own rows", () => {
    const page = openPage(pages.failures.html, "http://minos.test/failures");
    const rows = page.document.querySelectorAll("[data-filter-item]");
    const stageOf = (row) => row.getAttribute("data-filter-tags");
    const inspectPush = rows.filter((row) => stageOf(row) === "inspectPush");
    assert.ok(inspectPush.length > 0, "the sample ledger records an inspectPush failure");
    assert.ok(inspectPush.length < rows.length);

    const pill = page.document.querySelector('[data-filter-pill="inspectPush"]');
    page.click(pill);
    assert.equal(pill.getAttribute("aria-pressed"), "true");
    for (const row of rows) {
      assert.equal(shown(row), stageOf(row) === "inspectPush", stageOf(row) + " row");
    }
    assert.equal(
      page.document.querySelector("[data-filter-status]").textContent,
      "Showing " + inspectPush.length + " of " + rows.length,
    );

    page.click(page.document.querySelector('[data-filter-pill="all"]'));
    assert.ok(rows.every(shown));
    assert.equal(page.document.querySelector("[data-filter-status]").textContent, "");
  });
});
