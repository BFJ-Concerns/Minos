// What the operator page's script (`static/js/app.js`) does to a page the
// service rendered: keeping a live screen current through readings that
// succeed, run slow, fail and recover, and filtering a screen's rows.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { formFields, openPage, startPreview } from "./script-harness.mjs";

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
    ["settings", "Sample", "/settings"],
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
    assert.match(liveTooltip(page), /Refreshes every 30s/);
    assert.match(page.document.querySelector("[data-live-root]").textContent, /Could not read live run status/);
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
      assert.deepEqual(liveControl(page), {state: "active", label: "Still updating…"});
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
      assert.equal(liveControl(page).label, "Still updating…");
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
      assert.equal(liveControl(page).label, "Still retrying… · " + retryAge);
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
    assert.match(liveTooltip(page), /Will retry when this tab is visible/);
    const waiting = rowFor(page, "#51");
    assert.ok(waiting, "the last reading still contains the waiting pull request");
    assert.ok(shown(waiting), "the last reading stays on screen");
    await page.advance(QUEUE_INTERVAL * 2);
    assert.equal(page.requests.length, 1, "a hidden tab does not retry");
    assert.match(liveTooltip(page), /Will retry when this tab is visible/);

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
    assert.match(liveTooltip(page), /Last updated just now/);
    await page.advance(60_000);
    assert.equal(page.requests.length, 0);
    assert.match(liveTooltip(page), /Auto-refresh paused.*Last updated 1 minute ago/);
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
    assert.match(liveTooltip(page), /Auto-refresh paused/);
    await page.advance(QUEUE_INTERVAL - 1);
    assert.equal(liveControl(page).label, "Updating…");
    await page.advance(1);
    assert.deepEqual(liveControl(page), {state: "paused", label: "Still updating…"});
    await page.respond(pages.queueNothingWaiting.html);
    assert.deepEqual(liveControl(page), {state: "paused", label: "Paused"});
    assert.equal(rowFor(page, "#51"), null);

    page.click(refresh);
    await page.respond(pages.queueUnreadable.html, pages.queueUnreadable.status);
    assert.equal(liveControl(page).state, "error", "an error fails on arrival");
    assert.match(liveControl(page).label, /^Paused · update failed/);
    assert.match(liveTooltip(page), /Auto-refresh paused/);
    assert.doesNotMatch(liveTooltip(page), /Will retry automatically/);
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 2, "paused failures do not retry on their own");

    page.click(refresh);
    assert.match(liveControl(page).label, /^Retrying…/);
    await page.advance(QUEUE_INTERVAL);
    assert.match(liveControl(page).label, /^Still retrying…/);
    assert.match(liveTooltip(page), /Taking longer.*Auto-refresh paused/);
    await page.respond(pages.queueUnreadable.html, pages.queueUnreadable.status);
    assert.match(liveControl(page).label, /^Paused · update failed/);

    page.click(refresh);
    await page.respond(pages.queueNothingWaiting.html);
    assert.deepEqual(liveControl(page), {state: "paused", label: "Paused"});
    assert.match(liveTooltip(page), /Auto-refresh paused/);
    assert.doesNotMatch(liveTooltip(page), /failed|old/);
    assert.equal(pause.getAttribute("aria-pressed"), "true");
    assert.equal(rowFor(page, "#51"), null);

    page.click(refresh);
    await page.respond(pages.queueUnreadable.html, pages.queueUnreadable.status);
    page.click(pause);
    assert.match(liveTooltip(page), /Will retry automatically/);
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
    assert.match(liveTooltip(page), /Will retry once you finish editing/);
    await page.advance(QUEUE_INTERVAL);
    assert.equal(page.requests.length, 2, "editing holds back the due retry");
    assert.equal(liveControl(page).label, "Update failed · 30s old");
    await page.advance(1_000);
    assert.equal(liveControl(page).label, "Update failed · 31s old");
    assert.match(liveTooltip(page), /Shown data is 31s old.*Will retry once you finish editing/);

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

describe("settings progressive controls", () => {
  test("auto-opens a deep-linked setting card and hides empty sections while searching", () => {
    const page = openPage(pages.settings.html, "http://minos.test/settings#setting-walkthrough.enabled");
    const target = page.document.getElementById("setting-walkthrough.enabled");
    assert.ok(target, "walkthrough.enabled setting card exists");
    assert.equal(target.open, true, "deep-linked setting card opens automatically");

    const input = page.document.querySelector("[data-filter-input]");
    page.type(input, "walkthrough");
    const serviceScope = page.document.getElementById("scope-service");
    const repoScope = page.document.getElementById("scope-repositories");
    assert.ok(!shown(serviceScope), "service scope hides when no service settings match");
    assert.ok(shown(repoScope), "repository defaults scope stays visible");
    const identityJump = page.document.querySelector('[data-filter-jump="group-identity"]');
    const contextJump = page.document.querySelector('[data-filter-jump="group-context"]');
    assert.ok(!shown(identityJump), "jump link for hidden group hides");
    assert.ok(shown(contextJump), "jump link for matching group stays visible");
  });

  test("toggles filing destination fields based on the selected kind", () => {
    const page = openPage(pages.settings.html, "http://minos.test/settings");
    const form = page.document.querySelector("[data-filing-form]");
    const repoField = form.querySelector('[data-filing-field="repository"]');
    const pathField = form.querySelector('[data-filing-field="path"]');

    // Default kind is pull-request-comment: both target repository and file path are hidden.
    assert.equal(repoField.hidden, true);
    assert.equal(pathField.hidden, true);

    // Switch to file: both show.
    const fileRadio = form.querySelector('[data-filing-kind][value="file"]');
    page.change(fileRadio);
    assert.equal(repoField.hidden, false);
    assert.equal(pathField.hidden, false);

    // Switch to issue: repository shows, file path hides.
    const issueRadio = form.querySelector('[data-filing-kind][value="issue"]');
    page.change(issueRadio);
    assert.equal(repoField.hidden, false);
    assert.equal(pathField.hidden, true);

    // Switch to directory: like a file, both show.
    const directoryRadio = form.querySelector('[data-filing-kind][value="directory"]');
    page.change(directoryRadio);
    assert.equal(repoField.hidden, false);
    assert.equal(pathField.hidden, false);
  });

  test("saves the guidance list as its add and remove buttons leave it, and reopens on it", async () => {
    await preview.scenario("Sample");
    const page = openPage((await preview.page("/settings")).html, "http://minos.test/settings");
    const card = page.document.getElementById("setting-guidance-sources");
    const rows = () => card.querySelectorAll("[data-guidance-row]");
    const fill = (row, path, repository) => {
      page.type(row.querySelector('[name="guidance_path"]'), path);
      page.type(row.querySelector('[name="guidance_repo"]'), repository);
    };

    assert.equal(rows().length, 1, "an unset list opens on one empty row");
    fill(rows()[0], "AGENTS.md", "");
    page.click(card.querySelector("[data-guidance-add]"));
    fill(rows()[1], "STYLE.md", "harbour-works/handbook");
    page.click(card.querySelector("[data-guidance-add]"));
    assert.equal(rows()[2].querySelector('[name="guidance_path"]').value, "", "an added row opens empty");
    fill(rows()[2], "docs/standards.md", "");
    page.click(rows()[1].querySelector("[data-guidance-remove]"));
    assert.equal(rows().length, 2, "remove takes its own row away");

    const form = card.querySelector("form");
    const saved = await preview.submit("/settings", formFields(form, form.querySelector('button[value="set"]')));
    assert.equal(saved.status, 303, "the service refused the list:\n" + saved.html);

    const reopened = openPage((await preview.page(saved.location)).html, "http://minos.test" + saved.location);
    const kept = reopened.document.getElementById("setting-guidance-sources");
    assert.deepEqual(
      kept.querySelectorAll('[name="guidance_path"]').map((input) => input.value),
      ["AGENTS.md", "docs/standards.md", ""],
      "the reopened list holds the two documents left, then a row to add another",
    );
    assert.equal(kept.querySelector(".setting-current").textContent, "AGENTS.md, docs/standards.md");
  });
});
