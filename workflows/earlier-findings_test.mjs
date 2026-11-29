import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { earlierMinosFindings, foldedEntries, placeFacts, placeFactsProblem, recordedTarget, resolveNumbering } from "./earlier-minos-findings.mjs";
import { judgementArgs } from "./judgement-stage.mjs";
import { AUTHOR_REJECTED, DEFECT_GONE, STANDS, stage } from "./judgements/earlier-findings.mjs";
import { authorCommentsAfter, findingsToRead, settleEarlierFindings } from "./run-steps/settle-earlier-findings.mjs";
import { operationRoot } from "./temporary-directory-fixture.mjs";

const head = "2222222222222222222222222222222222222222";
const earlierHead = "3333333333333333333333333333333333333333";
const env = { MINOS_PROVISIONED_ENGINES: "claude" };

const foldedBody =
  "**Changes need attention.**\n\n---\n\nFindings that could not be anchored inline:\n\n" +
  "These have no thread to resolve. The pull request's author can reject one with a comment on the pull request that names it by its title or by its path and line.\n" +
  "\n#### `docs/a.md` line 3\n\n**Blocking · High: Stale claim**\n\nThe page says otherwise.\n" +
  "\n#### `src/b.go` lines 10-14\n\n**Advisory · Low: Long function**\n" +
  "\nReviewed by: `claude-opus-5-5`.\n\n" +
  `<!-- Minos: head=${earlierHead} target=${head} -->\n`;

test("a review body's folded entries are read with the path, line and text each heading gives", () => {
  assert.deepEqual(foldedEntries(foldedBody), [
    { path: "docs/a.md", line: 3, finding: "**Blocking · High: Stale claim**\n\nThe page says otherwise." },
    { path: "src/b.go", line: 10, finding: "**Advisory · Low: Long function**" },
  ]);
  assert.deepEqual(foldedEntries("**Minos: clean.**"), []);
});

test("a folded entry about removed code is read as a finding of its own", () => {
  const body = foldedBody.replace("\nReviewed by:",
    "\n#### `src/c.go` removed lines 19-21, numbered as at 333333333333\n\n**Blocking · High: Guard deleted**\n" +
    "\n#### `src/d.go` removed line 4, numbered as at the merge base of 444444444444 and the head\n\n**Blocking · High: Check deleted**\n\nReviewed by:");
  assert.deepEqual(foldedEntries(body).map(({ path, line, finding }) => [path, line, finding]), [
    ["docs/a.md", 3, "**Blocking · High: Stale claim**\n\nThe page says otherwise."],
    ["src/b.go", 10, "**Advisory · Low: Long function**"],
    ["src/c.go", 19, "**Blocking · High: Guard deleted**"],
    ["src/d.go", 4, "**Blocking · High: Check deleted**"],
  ]);
});

test("a folded entry about removed code keeps the mark and what its heading says numbers its line", () => {
  const body = foldedBody.replace("\nReviewed by:",
    "\n#### `src/c.go` removed lines 19-21, numbered as at 333333333333\n\n**Blocking · High: Guard deleted**\n" +
    "\n#### `src/d.go` removed line 4, numbered as at the merge base of 444444444444 and the head\n\n**Blocking · High: Check deleted**\n\nReviewed by:");
  const [stale, , guard, check] = foldedEntries(body);
  assert.equal(stale.removed, undefined);
  assert.deepEqual(guard, { path: "src/c.go", line: 19, removed: true, numberedAt: "333333333333", finding: "**Blocking · High: Guard deleted**" });
  assert.deepEqual(check, { path: "src/d.go", line: 4, removed: true, numberedAtMergeBaseOf: "444444444444", finding: "**Blocking · High: Check deleted**" });

  const found = earlierMinosFindings(snapshotWith([{ ...minosReview, body }]), []);
  assert.deepEqual(found.map(placeFacts), [
    { removed: false }, { removed: false },
    { removed: true, numberedAt: "333333333333" },
    { removed: true, numberedAtMergeBaseOf: "444444444444" },
  ]);
});

test("a thread on a removed line is numbered at the merge base of the target its review recorded and its head", () => {
  const removedThread = { path: "src/gone.go", line: 7, removed: true, resolved: false, comments: [
    { user: "minos", body: "**Blocking · High: Check deleted**", commit_id: earlierHead, review_id: 7 }] };
  const unrecorded = { ...removedThread, comments: [{ ...removedThread.comments[0], review_id: 99 }] };
  const [headLine, removed, unknown] = earlierMinosFindings(snapshotWith([minosReview]), [threads[0], removedThread, unrecorded]);

  assert.equal(recordedTarget(minosReview.body), head);
  assert.deepEqual(placeFacts(headLine), { removed: false });
  assert.deepEqual(placeFacts(removed), { removed: true, numberedAtMergeBaseOf: head });
  assert.deepEqual(placeFacts(unknown), { removed: true });
});

test("the clone resolves the commit that numbers a removed line, and one it cannot keeps the commit it was given", (t) => {
  const workspace = join(operationRoot(t, "minos-earlier-numbering-"), "clone");
  const git = (...args) => execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", workspace]);
  const commit = (file, message) => {
    writeFileSync(join(workspace, file), `${message}\n`);
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  const base = commit("a.txt", "base");
  const target = commit("b.txt", "target moves");
  git("checkout", "-q", "--detach", base);
  const raisedOn = commit("c.txt", "the author's head");

  const findings = [
    { removed: true, numberedAtMergeBaseOf: target, head: raisedOn },
    { removed: true, numberedAtMergeBaseOf: "5".repeat(40), head: raisedOn },
    { removed: true, numberedAt: "333333333333", head: raisedOn },
    { removed: false, head: raisedOn },
  ];
  assert.deepEqual(resolveNumbering(findings, workspace).map(placeFacts), [
    { removed: true, numberedAt: base },
    { removed: true, numberedAtMergeBaseOf: "5".repeat(40) },
    { removed: true, numberedAt: "333333333333" },
    { removed: false },
  ]);
  assert.deepEqual(resolveNumbering(findings, undefined), findings);
});

test("the stages refuse place facts that contradict each other", () => {
  assert.equal(placeFactsProblem({}, "f"), null);
  assert.equal(placeFactsProblem({ removed: false }, "f"), null);
  assert.equal(placeFactsProblem({ removed: true, numberedAt: "abc1234" }, "f"), null);
  assert.match(placeFactsProblem({ removed: "yes" }, "f"), /boolean/);
  assert.match(placeFactsProblem({ removed: false, numberedAt: "abc1234" }, "f"), /line of the head/);
  assert.match(placeFactsProblem({ removed: true, numberedAt: "abc1234", numberedAtMergeBaseOf: "def5678" }, "f"), /both/);
  const [shown] = findingsToRead({ snapshot: snapshotWith([]), threads: [{ ...threads[0], removed: true }], comments: [] });
  assert.equal(shown.removed, true);
  assert.equal(stage.inputProblem({ head, findings: [shown] }), null);
  assert.match(stage.inputProblem({ head, findings: [{ ...shown, removed: false, numberedAt: "abc1234" }] }), /line of the head/);
});

function snapshotWith(reviews) {
  return { head_sha: head, authenticated_user: "minos", author: "alice", reviews };
}

const minosReview = { id: 7, user: "minos", commit_id: earlierHead, submitted_at: "2026-11-20T10:00:00Z", body: foldedBody };
const threads = [
  { path: "src/parse.go", line: 9, resolved: false, comments: [
    { user: "minos", body: "**Blocking · High: Trailing input**", commit_id: earlierHead },
    { user: "bob", body: "This is intended." },
    { user: "alice", body: "Intended: the format allows it." },
  ] },
  { path: "src/parse.go", line: 30, resolved: true, comments: [{ user: "minos", body: "**Blocking · High: Resolved one**", commit_id: earlierHead }] },
  { path: "src/parse.go", line: 40, resolved: false, comments: [{ user: "minos", body: "**Advisory · Low: Naming**", commit_id: earlierHead }] },
];
// A blocking finding an earlier run raised on the head this run reviews.
const sameHeadThread = { path: "src/parse.go", line: 50, resolved: false, comments: [{ user: "minos", body: "**Blocking · High: Raised on this head**", commit_id: head }] };

test("only another reviewer's reviews are skipped, and every Minos finding is listed with a unique key", () => {
  const found = earlierMinosFindings(snapshotWith([minosReview, { ...minosReview, id: 8, user: "carol" }]), threads);

  assert.equal(found.length, 5);
  assert.equal(new Set(found.map((finding) => finding.key)).size, 5);
  assert.deepEqual(found.filter((finding) => finding.blocking).map((finding) => finding.line), [9, 30, 3]);
  assert.throws(() => earlierMinosFindings({ reviews: [] }, []), /no authenticated user/);
});

test("the author's comments answer a review-body finding only when written after that review, compared as instants", () => {
  const comments = [
    { user: "alice", body: "before", created_at: "2026-11-20T09:59:59Z" },
    { user: "alice", body: "after, in another offset", created_at: "2026-11-20T11:00:01+01:00" },
    { user: "bob", body: "not the author", created_at: "2026-11-21T00:00:00Z" },
    { user: "alice", body: "later", created_at: "2026-11-21T00:00:00Z" },
  ];
  assert.deepEqual(authorCommentsAfter(comments, "alice", "2026-11-20T10:00:00Z"), ["after, in another offset", "later"]);
  assert.throws(() => authorCommentsAfter(comments, "alice", ""), /not a time/);
});

test("what is settled mechanically is set aside: resolved threads and findings that do not block", () => {
  const comments = [{ user: "alice", body: "The Stale claim finding is wrong.", created_at: "2026-11-21T00:00:00Z" }];
  const findings = findingsToRead({ snapshot: snapshotWith([minosReview]), threads, comments });

  assert.deepEqual(findings, [
    {
      key: "thread-1", path: "src/parse.go", line: 9, removed: false, head: earlierHead, finding: "**Blocking · High: Trailing input**", where: "thread",
      replies: [{ byAuthor: false, body: "This is intended." }, { byAuthor: true, body: "Intended: the format allows it." }],
    },
    {
      key: "review-7-1", path: "docs/a.md", line: 3, removed: false, head: earlierHead, finding: "**Blocking · High: Stale claim**\n\nThe page says otherwise.", where: "review-body",
      comments: ["The Stale claim finding is wrong."],
    },
  ]);
  assert.equal(stage.inputProblem({ head, findings }), null);
});

test("a blocking finding raised on this head by an earlier run is read, not taken as this run's own", () => {
  const findings = findingsToRead({ snapshot: snapshotWith([]), threads: [sameHeadThread], comments: [] });

  assert.deepEqual(findings.map((finding) => [finding.key, finding.head]), [["thread-1", head]]);
});

test("the prompt carries the head and the findings, and the answer can name only findings shown", () => {
  const findings = findingsToRead({ snapshot: snapshotWith([minosReview]), threads, comments: [] });
  const { prompt, schema } = judgementArgs(stage, { head, findings }, { env });

  assert.ok(prompt.includes(`checked out at this head, \`${head}\``));
  assert.ok(prompt.includes(JSON.stringify(findings, null, 2)));
  assert.doesNotMatch(prompt, /\{\{[a-z-]+\}\}/);
  assert.deepEqual(schema.properties.findings.items.properties.key.enum, ["thread-1", "review-7-1"]);
});

test("an answer must settle every finding once, each with a reason", () => {
  const input = { head, findings: findingsToRead({ snapshot: snapshotWith([minosReview]), threads, comments: [] }) };
  const places = { "thread-1": ["src/parse.go:9"], "review-7-1": ["docs/a.md:3"] };
  const entry = (key, outcome = STANDS, reason = "The parser still stops early at src/parse.go:9.") =>
    ({ key, outcome, standsAt: outcome === STANDS ? places[key] : [], reason });

  assert.equal(stage.answerProblem({ findings: [entry("thread-1"), entry("review-7-1")] }, input), null);
  assert.match(stage.answerProblem({ findings: [entry("thread-1")] }, input), /no answer for review-7-1/);
  assert.match(stage.answerProblem({ findings: [entry("thread-1"), entry("thread-1"), entry("review-7-1")] }, input), /answered twice/);
  assert.match(stage.answerProblem({ findings: [entry("thread-1", STANDS, " "), entry("review-7-1")] }, input), /reason for thread-1 is blank/);
  assert.match(stage.inputProblem({ head, findings: [] }), /non-empty/);
  assert.match(stage.inputProblem({ head, findings: [{ ...input.findings[0], where: "email" }] }), /thread or a review body/);
});

test("a same-head finding can stand or be rejected by the author, but cannot have changed", () => {
  const input = { head, findings: findingsToRead({ snapshot: snapshotWith([]), threads: [sameHeadThread], comments: [] }) };
  const answer = (outcome) => ({ findings: [{ key: "thread-1", outcome, standsAt: outcome === STANDS ? ["src/parse.go:50"] : [], reason: "There has been no change since the review." }] });
  assert.equal(stage.answerProblem(answer(STANDS), input), null);
  assert.equal(stage.answerProblem(answer(AUTHOR_REJECTED), input), null);
  assert.match(stage.answerProblem(answer(DEFECT_GONE), input), /was raised on this head/);
});

function fixtureRun({ reviews = [minosReview], forgeThreads = threads, answer } = {}) {
  const asked = [];
  const read = [];
  const comments = [{ user: "alice", body: "The Stale claim finding is wrong.", created_at: "2026-11-21T00:00:00Z" }];
  return {
    asked,
    read,
    run: {
      head,
      forge: async (command) => {
        read.push(command);
        return { snapshot: snapshotWith(reviews), threads: forgeThreads, comments }[command];
      },
      judge: async (judged, given) => {
        asked.push({ judged, given });
        assert.equal(judged.inputProblem(given), null);
        assert.equal(judged.answerProblem(answer, given), null);
        return answer;
      },
    },
  };
}

test("the step keeps the original finding title and the stage's reason for keeping it", async () => {
  const { run, asked, read } = fixtureRun({
    answer: { findings: [
      { key: "thread-1", outcome: AUTHOR_REJECTED, standsAt: [], reason: "The author replied that the format allows it." },
      { key: "review-7-1", outcome: STANDS, standsAt: ["docs/a.md:3"], reason: "docs/a.md:3 still makes the claim." },
    ] },
  });

  const settled = await settleEarlierFindings(run, {});

  assert.equal(asked.length, 1);
  assert.equal(asked[0].judged, stage);
  assert.deepEqual(read, ["snapshot", "threads", "comments"]);
  assert.deepEqual(settled, {
    outstanding: [{
      key: "review-7-1",
      where: "review-body",
      path: "docs/a.md",
      line: 3,
      head: earlierHead,
      title: "Stale claim",
      reason: "docs/a.md:3 still makes the claim.",
    }],
  });
});

test("an earlier finding's title is read from its opening line whatever the template laid out below it", async () => {
  const restyled = "**Blocking · High: Stale claim**\n\n> The page says otherwise.\n\n_Proposed by `a`; verified by `b`._";
  const { run } = fixtureRun({
    reviews: [],
    forgeThreads: [{ path: "docs/a.md", line: 3, resolved: false, comments: [{ body: restyled, commit_id: earlierHead }] }],
    answer: { findings: [{ key: "thread-1", outcome: STANDS, standsAt: ["docs/a.md:3"], reason: "It stands." }] },
  });
  const settled = await settleEarlierFindings(run, {});
  assert.equal(settled.outstanding[0].title, "Stale claim");
});

test("an outstanding finding carries the other sites its comment names", async () => {
  const merged = "**Blocking · High: Leak**\n\n> The handle stays open.\n\n_Also at: `b.go:20`._";
  const { run } = fixtureRun({
    reviews: [],
    forgeThreads: [{ path: "a.go", line: 10, resolved: false, comments: [{ body: merged, commit_id: earlierHead }] }],
    answer: { findings: [{ key: "thread-1", outcome: STANDS, standsAt: ["a.go:10", "b.go:20"], reason: "It stands." }] },
  });
  const settled = await settleEarlierFindings(run, {});
  assert.deepEqual(settled.outstanding.map(({ path, line, alsoAt }) => [path, line, alsoAt]), [["a.go", 10, ["b.go:20"]]]);
});

test("a standing finding held in a review body is shown to the stage with the other sites its entry names", async () => {
  const merged = "**Blocking · High: Leak**\n\n> The handle stays open.\n\n_Also at: `b.go:20`, `c.go:5`._";
  const body = foldedBody.replace("**Blocking · High: Stale claim**\n\nThe page says otherwise.", merged);
  const { run, asked } = fixtureRun({
    reviews: [{ ...minosReview, body }],
    forgeThreads: [],
    answer: { findings: [{ key: "review-7-1", outcome: STANDS, standsAt: ["docs/a.md:3", "b.go:20", "c.go:5"], reason: "It stands." }] },
  });
  const settled = await settleEarlierFindings(run, {});
  assert.deepEqual(asked[0].given.findings.map(({ key, alsoAt }) => [key, alsoAt]), [["review-7-1", ["b.go:20", "c.go:5"]]]);
  assert.deepEqual(settled.outstanding.map(({ where, path, line, alsoAt }) => [where, path, line, alsoAt]),
    [["review-body", "docs/a.md", 3, ["b.go:20", "c.go:5"]]]);
});

test("a standing finding whose lines moved is placed where the stage reads its defect now", async () => {
  const { run } = fixtureRun({
    reviews: [],
    forgeThreads: [threads[0]],
    answer: { findings: [{ key: "thread-1", outcome: STANDS, standsAt: ["src/parse/scan.go:14"], reason: "The check moved to src/parse/scan.go:14 and still stops early." }] },
  });
  const settled = await settleEarlierFindings(run, {});
  assert.deepEqual(settled.outstanding.map(({ path, line, alsoAt }) => [path, line, alsoAt]), [["src/parse/scan.go", 14, undefined]]);
});

test("a merged finding with one site mended stands only where the stage places it, each place once", async () => {
  const merged = "**Blocking · High: Leak**\n\n> The handle stays open.\n\n_Also at: `b.go:20`, `c.go:5`._";
  const { run, asked } = fixtureRun({
    reviews: [],
    forgeThreads: [{ path: "a.go", line: 10, resolved: false, comments: [{ body: merged, commit_id: earlierHead }] }],
    answer: { findings: [{ key: "thread-1", outcome: STANDS, standsAt: ["a.go:12", "c.go:5", "a.go:12"], reason: "b.go:20 now closes the handle; a.go:12 and c.go:5 do not." }] },
  });
  const settled = await settleEarlierFindings(run, {});
  assert.deepEqual(asked[0].given.findings[0].alsoAt, ["b.go:20", "c.go:5"]);
  assert.deepEqual(settled.outstanding.map(({ path, line, alsoAt }) => [path, line, alsoAt]), [["a.go", 12, ["c.go:5"]]]);
});

test("a standing finding raised on this head stays where it was published", async () => {
  const { run } = fixtureRun({
    reviews: [],
    forgeThreads: [sameHeadThread],
    answer: { findings: [{ key: "thread-1", outcome: STANDS, standsAt: ["src/parse.go:51"], reason: "It was raised on this head and the author has not answered." }] },
  });
  const settled = await settleEarlierFindings(run, {});
  assert.deepEqual(settled.outstanding.map(({ path, line, alsoAt }) => [path, line, alsoAt]), [["src/parse.go", 50, undefined]]);
});

test("an answer names a standing finding's present places as path:line, and a settled finding's none", () => {
  const input = { head, findings: findingsToRead({ snapshot: snapshotWith([]), threads: [threads[0]], comments: [] }) };
  const answer = (outcome, standsAt) => ({ findings: [{ key: "thread-1", outcome, ...(standsAt === undefined ? {} : { standsAt }), reason: "Read at this head." }] });
  assert.equal(stage.answerProblem(answer(STANDS, ["src/a:b.go:9"]), input), null);
  assert.equal(stage.answerProblem(answer(STANDS, ["src/gone.go:9 (removed)", "src/gone.go:9"]), input), null);
  assert.match(stage.answerProblem(answer(STANDS, []), input), /names no place/);
  assert.match(stage.answerProblem(answer(DEFECT_GONE, ["src/parse.go:9"]), input), /settled but names places/);
  assert.match(stage.answerProblem(answer(AUTHOR_REJECTED), input), /no standsAt list/);
  for (const bad of ["src/parse.go", ":9", "src/parse.go:0", "src/parse.go:9a", "src/parse.go:9 (deleted)", 9])
    assert.match(stage.answerProblem(answer(STANDS, [bad]), input), /neither path:line nor path:line \(removed\)/, String(bad));
  const { schema } = judgementArgs(stage, input, { env });
  assert.ok(schema.properties.findings.items.required.includes("standsAt"));
  assert.deepEqual(schema.properties.findings.items.properties.standsAt, { type: "array", items: { type: "string" } });
});

test("a finding shown to the stage gives its other sites as a non-empty list of place texts", () => {
  const [shown] = findingsToRead({ snapshot: snapshotWith([]), threads: [threads[0]], comments: [] });
  assert.equal(stage.inputProblem({ head, findings: [{ ...shown, alsoAt: ["b.go:20", "c.go:4 (removed)"] }] }), null);
  for (const alsoAt of [[], ["b.go"], ["b.go:20 removed"], "b.go:20"])
    assert.match(stage.inputProblem({ head, findings: [{ ...shown, alsoAt }] }), /other sites/, JSON.stringify(alsoAt));
});

test("with nothing left to read the step asks no stage and reads no comments", async () => {
  const { run, asked, read } = fixtureRun({ reviews: [], forgeThreads: [threads[1], threads[2]] });

  assert.deepEqual(await settleEarlierFindings(run, {}), { outstanding: [] });
  assert.equal(asked.length, 0);
  assert.deepEqual(read, ["snapshot", "threads"]);
});

test("a review-body finding raised on this head still has the author's comments read", async () => {
  const { run, asked, read } = fixtureRun({
    reviews: [{ ...minosReview, commit_id: head,
      body: foldedBody.replace(/\n#### `src\/b\.go`[\s\S]*?(?=\nReviewed by:)/, "") }],
    forgeThreads: [],
    answer: { findings: [{ key: "review-7-1", outcome: AUTHOR_REJECTED, standsAt: [], reason: "The author named the Stale claim finding and rejected it." }] },
  });

  assert.deepEqual(await settleEarlierFindings(run, {}), { outstanding: [] });
  assert.deepEqual(read, ["snapshot", "threads", "comments"]);
  assert.deepEqual(asked[0].given.findings[0].comments, ["The Stale claim finding is wrong."]);
  assert.equal(asked[0].given.findings[0].finding, "**Blocking · High: Stale claim**\n\nThe page says otherwise.");
});

test("a defect read as gone lifts its block", async () => {
  const { run } = fixtureRun({
    reviews: [],
    forgeThreads: [threads[0]],
    answer: { findings: [{ key: "thread-1", outcome: DEFECT_GONE, standsAt: [], reason: "src/parse.go:9 now rejects trailing input." }] },
  });

  assert.deepEqual(await settleEarlierFindings(run, {}), { outstanding: [] });
});
