// What the operator page's script (`static/js/app.js`) does to a page the
// service rendered: keeping a live screen current through readings that
// succeed, run slow, fail and recover, and filtering a screen's rows.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { openPage, startPreview } from "./script-harness.mjs";

const QUEUE_INTERVAL = 30_000;
const LIVE_INTERVAL = 15_000;
const READING_DEADLINE = 120_000;

let pages;
let preview;

before(async () => {
  preview = await startPreview();
  pages = {};
  for (const [name, scenario, path] of [
    ["queue", "Sample", "/queue"],
    ["overviewUnavailable", "Unavailable", "/"],
    ["queueNothingWaiting", "Progressed", "/queue"],
    ["queueUnreadable", "Unavailable", "/queue"],
    ["live", "Sample", "/live"],
    ["liveProgressed", "Progressed", "/live"],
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

function liveTooltip(page) {
  return page.document.querySelector("[data-live-control]").title;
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
  test("the overview describes automatic refresh while its readings show problems", () => {
    const page = openPage(pages.overviewUnavailable.html);
    assert.deepEqual(liveControl(page), { state: "active", label: "Auto-refresh" });
    assert.match(liveTooltip(page), /Page refreshes every 30s/);
    assert.match(page.document.querySelector("[data-live-root]").textContent, /Live status could not be read/);
  });

  test("keeps the reading, the filter and the focus through a success, a reading held past its deadline and a recovery", async () => {
    const page = openPage(pages.queue.html, "http://minos.test/queue");
    const root = page.document.querySelector("[data-live-root]");
    assert.deepEqual(liveControl(page), { state: "active", label: "Auto-refresh" });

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
    assert.deepEqual(liveControl(page), { state: "active", label: "Auto-refresh" });
    assert.equal(rowFor(page, "#51"), null, "the claimed pull request has left the queue");
    assert.ok(shown(rowFor(page, "#50")));
    assert.equal(filterInput(page).value, "#50");
    assert.equal(page.document.activeElement, link, "focus stays on the link it was on");

    // A reading held past its deadline fails, keeping what it showed.
    await page.advance(QUEUE_INTERVAL + READING_DEADLINE);
    const failed = liveControl(page);
    assert.equal(failed.state, "error");
    assert.match(failed.label, /^Update failed/);

    assert.ok(shown(rowFor(page, "#50")), "the last reading stays on screen");
    assert.equal(filterInput(page).value, "#50");
    assert.equal(page.document.activeElement, link);

    // The next reading succeeds on the same document.
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 3);
    await page.respond(pages.queue.html);
    assert.deepEqual(liveControl(page), { state: "active", label: "Auto-refresh" });
    assert.equal(page.document.querySelector("[data-live-root]"), root);
    assert.equal(filterInput(page).value, "#50", "the operator's filter survives the recovery");
    assert.ok(rowFor(page, "#51"), "the recovered reading is on screen");
    assert.ok(!shown(rowFor(page, "#51")), "and the filter still applies to it");
    assert.ok(shown(rowFor(page, "#50")));
    const focused = page.document.activeElement;
    assert.equal(focused.getAttribute("href"), "/live", "focus returns to the same link");
    assert.ok(root.contains(focused));
  });

  for (const screen of [
    {
      name: "Queue", path: "/queue", initial: "queue", next: "queueNothingWaiting",
      interval: QUEUE_INTERVAL, changed: "No pull requests were waiting for a slot.",
    },
    {
      name: "Live runs", path: "/live", initial: "live", next: "liveProgressed",
      interval: LIVE_INTERVAL, changed: "Classify the verdict",
    },
  ]) {
    test("shows slow and failed at their boundaries and accepts a slow success on " + screen.name, async () => {
      const page = openPage(pages[screen.initial].html, "http://minos.test" + screen.path);
      const root = page.document.querySelector("[data-live-root]");
      assert.ok(!root.textContent.includes(screen.changed));
      await page.advance(screen.interval);
      assert.equal(page.requests.length, 1);

      await page.advance(screen.interval - 1);
      assert.deepEqual(liveControl(page), {state: "active", label: "Updating…"});
      await page.advance(1);
      assert.deepEqual(liveControl(page), {state: "active", label: "Slow reading…"});
      assert.match(liveTooltip(page), new RegExp(screen.interval / 1_000 + "s interval"));

      await page.advance(screen.interval);
      assert.equal(page.requests.length, 1, "slow readings never overlap another poll");
      assert.equal(page.requests[0].aborted, false);
      await page.respond(pages[screen.next].html);
      assert.deepEqual(liveControl(page), {state: "active", label: "Auto-refresh"});
      assert.ok(root.textContent.includes(screen.changed), "the slow reading updated the page in place");

      await page.advance(screen.interval);
      assert.equal(page.requests.length, 2);
      await page.advance(READING_DEADLINE - 1);
      assert.equal(page.requests[1].aborted, false);
      assert.equal(liveControl(page).label, "Slow reading…");
      await page.advance(1);
      assert.equal(page.requests[1].aborted, true);
      assert.equal(liveControl(page).state, "error");
      assert.equal(liveControl(page).label, "Update failed · 2m old");
      assert.ok(root.textContent.includes(screen.changed), "the last good reading stays visible");

      await page.advance(screen.interval - 1);
      assert.equal(page.requests.length, 2);
      await page.advance(1);
      assert.equal(page.requests.length, 3);
      const retryAge = screen.interval === QUEUE_INTERVAL ? "3m old" : "2m old";
      assert.deepEqual(liveControl(page), {state: "error", label: "Retrying… · " + retryAge});
      await page.advance(screen.interval - 1);
      assert.equal(liveControl(page).label, "Retrying… · " + retryAge);
      await page.advance(1);
      assert.equal(liveControl(page).label, "Slow retry… · " + retryAge);
      await page.respond(pages[screen.initial].html);
      assert.deepEqual(liveControl(page), {state: "active", label: "Auto-refresh"});
      assert.ok(!root.textContent.includes(screen.changed));
    });
  }

  test("a failed reading waits while the tab is hidden and retries when visible", async () => {
    const page = openPage(pages.queue.html, "http://minos.test/queue");
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 1);

    page.document.hidden = true;
    await page.respond(pages.queueUnreadable.html, pages.queueUnreadable.status);
    assert.match(liveTooltip(page), /Automatic retry waits for this tab to be visible/);
    const waiting = rowFor(page, "#51");
    assert.ok(waiting, "the last reading still contains the waiting pull request");
    assert.ok(shown(waiting), "the last reading stays on screen");
    await page.advance(QUEUE_INTERVAL * 2);
    assert.equal(page.requests.length, 1, "a hidden tab does not retry");
    assert.match(liveTooltip(page), /Automatic retry waits for this tab to be visible/);

    page.document.hidden = false;
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 2, "polling resumes when the tab shows again");
    await page.respond(pages.queueNothingWaiting.html);
    assert.deepEqual(liveControl(page), {state: "active", label: "Auto-refresh"});
    assert.equal(rowFor(page, "#51"), null, "the recovered reading is on screen");
  });

  test("the last refresh keeps ageing while automatic refresh is paused", async () => {
    const page = openPage(pages.queue.html, "http://minos.test/queue");
    page.click(page.document.querySelector("[data-live-pause]"));
    assert.match(liveTooltip(page), /Page refreshed just now/);
    await page.advance(60_000);
    assert.equal(page.requests.length, 0);
    assert.match(liveTooltip(page), /Live updates paused.*Page refreshed 1 minute ago/);
  });

  test("manual readings show progress while paused, and errors retry only once resumed", async () => {
    const page = openPage(pages.queue.html, "http://minos.test/queue");
    const pause = page.document.querySelector("[data-live-pause]");
    const refresh = page.document.querySelector("[data-live-refresh]");
    page.click(pause);
    assert.deepEqual(liveControl(page), {state: "paused", label: "Paused"});
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 0);

    page.click(refresh);
    assert.deepEqual(liveControl(page), {state: "paused", label: "Updating…"});
    assert.match(liveTooltip(page), /Live updates paused/);
    await page.advance(QUEUE_INTERVAL - 1);
    assert.equal(liveControl(page).label, "Updating…");
    await page.advance(1);
    assert.deepEqual(liveControl(page), {state: "paused", label: "Slow reading…"});
    await page.respond(pages.queueNothingWaiting.html);
    assert.deepEqual(liveControl(page), {state: "paused", label: "Paused"});
    assert.equal(rowFor(page, "#51"), null);

    page.click(refresh);
    await page.respond(pages.queueUnreadable.html, pages.queueUnreadable.status);
    assert.equal(liveControl(page).state, "error", "an error fails on arrival");
    assert.match(liveControl(page).label, /^Paused · failed/);
    assert.match(liveTooltip(page), /Live updates paused/);
    assert.doesNotMatch(liveTooltip(page), /Retries automatically/);
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 2, "paused failures do not retry on their own");

    page.click(refresh);
    assert.match(liveControl(page).label, /^Retrying…/);
    await page.advance(QUEUE_INTERVAL);
    assert.match(liveControl(page).label, /^Slow retry…/);
    assert.match(liveTooltip(page), /taking longer.*Live updates paused/);
    await page.respond(pages.queueUnreadable.html, pages.queueUnreadable.status);
    assert.match(liveControl(page).label, /^Paused · failed/);

    page.click(refresh);
    await page.respond(pages.queueNothingWaiting.html);
    assert.deepEqual(liveControl(page), {state: "paused", label: "Paused"});
    assert.match(liveTooltip(page), /Live updates paused/);
    assert.doesNotMatch(liveTooltip(page), /failed|old/);
    assert.equal(pause.getAttribute("aria-pressed"), "true");
    assert.equal(rowFor(page, "#51"), null);

    page.click(refresh);
    await page.respond(pages.queueUnreadable.html, pages.queueUnreadable.status);
    page.click(pause);
    assert.match(liveTooltip(page), /Retries automatically/);
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 6);
    await page.respond(pages.queue.html);
    assert.deepEqual(liveControl(page), {state: "active", label: "Auto-refresh"});
    assert.ok(shown(rowFor(page, "#51")));
  });

  test("a refresh by hand keeps the operator's text, selection and focus in the filter, through a failure and a recovery", async () => {
    const page = openPage(pages.queue.html, "http://minos.test/queue");
    const refresh = page.document.querySelector("[data-live-refresh]");
    const input = filterInput(page);
    page.type(input, "draft");
    input.setSelectionRange(1, 3);

    page.click(refresh);
    await page.respond(pages.queueNothingWaiting.html);
    assert.deepEqual(liveControl(page), { state: "active", label: "Auto-refresh" });
    assert.equal(page.document.activeElement, input);
    assert.equal(input.value, "draft");

    page.click(refresh);
    await page.respond(pages.queueUnreadable.html, pages.queueUnreadable.status);
    assert.equal(liveControl(page).state, "error");
    assert.equal(page.document.activeElement, input);
    assert.ok(shown(rowFor(page, "#50")), "a failed reading leaves the last one on screen");
    assert.equal(liveControl(page).label, "Update failed · 0s old");
    assert.match(liveTooltip(page), /Automatic retry waits while you edit a field/);
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 2, "editing holds back the due retry");
    assert.equal(liveControl(page).label, "Update failed · 30s old");
    await page.advance(1_000);
    assert.equal(liveControl(page).label, "Update failed · 31s old");
    assert.match(liveTooltip(page), /Shown data is 31s old.*Automatic retry waits while you edit a field/);

    page.click(refresh);
    assert.equal(liveControl(page).label, "Retrying… · 31s old");
    await page.advance(1_000);
    assert.equal(liveControl(page).label, "Retrying… · 32s old");
    await page.respond(pages.queue.html);
    assert.deepEqual(liveControl(page), { state: "active", label: "Auto-refresh" });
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
    assert.deepEqual(liveControl(page), { state: "active", label: "Auto-refresh" });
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
