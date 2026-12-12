import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { issueLogEntry, readFindingSites } from "./finding-presentation.mjs";

// The composer is the one step between validated verdicts and what leaves
// the run. These tests drive the real CLI over fixture verdicts and
// decisions and read back the files it writes: the plan's order and verdict
// arguments are the publication contract the driver posts without
// judgement, and the triage entries are what the issue-log filing delivers.

const cliPath = fileURLToPath(new URL("./compose-review-publication.mjs", import.meta.url));

function finding(id, overrides = {}) {
  return {
    id,
    source: "Correctness",
    title: `Finding ${id}`,
    severity: "High",
    confidence: 86,
    verifierConfidence: 94,
    path: "internal/review.go",
    line: 42,
    explanation: `Explanation for ${id}.`,
    proposingModel: { pinnedModel: "gpt-6.1-sol", resolvedModel: "gpt-6.1-sol" },
    verifyingModel: { pinnedModel: "claude-opus-5-5", resolvedModel: "claude-opus-5-5" },
    ...overrides,
  };
}

function verdict(confirmedFindings, overrides = {}) {
  return {
    status: "complete",
    complete: true,
    reviewed: { target: "0981206c9876fed", head: "2c518981234abcd", occasion: null },
    incomplete: [],
    confirmedFindings,
    ran: [],
    skipped: [],
    misconfigurations: [],
    outOfScopeObservations: [],
    ...overrides,
  };
}

const OBSERVATION = { title: "Unverified leak", path: "internal/legacy.go", line: 9, explanation: "Not verified.", verified: false };

// An observation as the review stages record it: an id and the observing
// leg's label of its own, so repeats at one place differ in both.
function observed(label, index, overrides = {}) {
  return { id: `${label}:observation:${index}`, source: label, ...OBSERVATION, ...overrides, observingLabel: label };
}

function decision(verdictName, findings) {
  return {
    kind: "minos-verdict-decision-v1",
    verdict: verdictName,
    basis: "fixture decision",
    findings,
  };
}

function compose(t, { main, mainDecision, brief, briefDecision, outstanding, heldBack, threshold = "High", environment = {}, orientation = { repository: "/run/minos/review-17/workspace", source: { owner: "owner", repo: "repo" }, misconfigurations: [] } }) {
  const scratch = mkdtempSync(join(tmpdir(), "compose-review-publication-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const write = (name, value) => {
    const path = join(scratch, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const args = [cliPath, ...(outstanding === undefined ? [] : ["--outstanding", write("outstanding.json", outstanding)]),
    ...(heldBack === undefined ? [] : ["--held-back", write("held-back.json", heldBack)]), join(scratch, "out"), write("orientation.json", orientation), threshold, write("main.json", main), write("main-decision.json", mainDecision)];
  if (brief) args.push(write("brief.json", brief), write("brief-decision.json", briefDecision));
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(MINOS_|ENSEMBLE_)/.test(name))), ...environment };
  const result = spawnSync(process.execPath, args, { encoding: "utf8", env });
  const plan = result.status === 0 ? JSON.parse(result.stdout) : null;
  return { result, plan, scratch, read: (path) => readFileSync(path, "utf8"), readJson: (path) => JSON.parse(readFileSync(path, "utf8")) };
}

function posts(plan) {
  return plan.posts.map(({ review, verdict: argument }) => ({ review, verdict: argument }));
}

test("a blocking round posts only what blocks and files the rest", (t) => {
  const confirmed = [finding("a"), finding("b", { severity: "Medium", line: 7 }), finding("c", { severity: "Low", line: 9 })];
  const { result, plan, read, readJson } = compose(t, {
    main: verdict(confirmed, { outOfScopeObservations: [OBSERVATION] }),
    mainDecision: decision("request-changes", confirmed.map((f) => ({ key: f.id, gating: f.id === "a" }))),
    environment: { MINOS_TARGET_SHA: "0981206c9876fed" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(posts(plan), [{ review: "main", verdict: "request-changes" }]);
  const comments = readJson(plan.posts[0].comments);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /Blocking · High/);
  assert.match(read(plan.posts[0].body), /Reviewed head `2c51898` against target `0981206`\./);
  assert.match(read(plan.posts[0].body), /1 blocking finding.*1 High/);
  assert.doesNotMatch(read(plan.posts[0].body), /advisory/i);
  assert.doesNotMatch(JSON.stringify(comments), /Unverified leak/);
  const entries = readJson(plan.triage.entries);
  assert.deepEqual(entries.map((entry) => [entry.kind, entry.severity]),
    [["advisory-finding", "Medium"], ["advisory-finding", "Low"], ["out-of-scope-observation", undefined]]);
  assert.deepEqual(plan.triage, { entries: plan.triage.entries, advisory: 2, safeguardRequests: 0, unsettled: 0, observations: 1, misconfigurations: 0, guidanceMisconfigurations: 0 });
});

test("a blocking finding about removed code carries the target of the range its review read", (t) => {
  const confirmed = [finding("gone", { removed: true, line: 18, endLine: 20 }), finding("kept", { path: "internal/other.go" })];
  const { result, plan, readJson } = compose(t, {
    main: verdict(confirmed, { reviewed: { target: "a1b2c3d4e5f6a7b8", head: "2c518981234abcd", occasion: null } }),
    mainDecision: decision("request-changes", confirmed.map((f) => ({ key: f.id, gating: true }))),
  });
  assert.equal(result.status, 0, result.stderr);
  const comments = readJson(plan.posts[0].comments);
  assert.deepEqual(comments.map(({ path, line, end_line, removed, review_target }) => ({ path, line, end_line, removed, review_target })), [
    { path: "internal/review.go", line: 18, end_line: 20, removed: true, review_target: "a1b2c3d4e5f6a7b8" },
    { path: "internal/other.go", line: 42, end_line: undefined, removed: undefined, review_target: undefined },
  ]);
});

test("filed findings name the commit numbering their removed line in each reviewed range", (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "compose-review-workspace-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();
  const commit = (message) => {
    git("-c", "user.name=Minos Test", "-c", "user.email=minos@example.invalid",
      "commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const base = commit("merge base");
  git("checkout", "-q", "-b", "change");
  const earlier = commit("earlier head");
  const head = commit("head");
  git("checkout", "-q", "main");
  const target = commit("target moves on");

  const advice = finding("advice", { removed: true, line: 18, severity: "Low" });
  const question = { ...finding("q", { removed: true, line: 30, severity: "Medium" }),
    verdict: "unsettled", outsideFact: "A fact.", wouldSettle: "A document." };
  const { result, plan, readJson } = compose(t, {
    main: verdict([advice], { reviewed: { target, head } }),
    mainDecision: decision("clean", [{ key: advice.id, gating: false }]),
    brief: verdict([], { reviewed: { target: earlier, head }, unsettledFindings: [question] }),
    briefDecision: decision("clean", []),
    orientation: { repository: workspace, source: { owner: "owner", repo: "repo" } },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(plan.problems, []);
  const entries = readJson(plan.triage.entries);
  assert.deepEqual(entries.map(({ kind, line, removed, reviewTarget, numberedAt }) => ({ kind, line, removed, reviewTarget, numberedAt })), [
    { kind: "advisory-finding", line: 18, removed: true, reviewTarget: target, numberedAt: base },
    { kind: "unsettled-finding", line: 30, removed: true, reviewTarget: earlier, numberedAt: earlier },
  ]);
  for (const [index, commit] of [base, earlier].entries()) {
    const filed = issueLogEntry(entries[index], "Filed by Minos");
    assert.match(filed, new RegExp(`numbered as at ${commit.slice(0, 12)}\\)`));
  }
});

test("filing retains its merge-base description when the numbering commit is unavailable", (t) => {
  const target = "a1b2c3d4e5f6a7b8";
  const advice = finding("advice", { removed: true, line: 18, severity: "Low" });
  const { result, plan, readJson } = compose(t, {
    main: verdict([advice], { reviewed: { target, head: "2c518981234abcd" } }),
    mainDecision: decision("clean", [{ key: advice.id, gating: false }]),
    orientation: { source: { owner: "owner", repo: "repo" } },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(plan.problems, ["Could not resolve the commit numbering filed removed lines for review target a1b2c3d4e5f6."]);
  const [entry] = readJson(plan.triage.entries);
  assert.match(issueLogEntry(entry, "Filed by Minos"), /numbered as at the merge base of a1b2c3d4e5f6 and the head/);
});

test("the review is laid out by the repository's templates, and a template that cannot be used is a problem the plan carries", (t) => {
  const templates = mkdtempSync(join(tmpdir(), "minos-templates-"));
  t.after(() => rmSync(templates, { recursive: true, force: true }));
  writeFileSync(join(templates, "review-body.md"), "House review.\n\n{{findings}}\n");
  writeFileSync(join(templates, "finding-comment.md"), "<!-- {{explanation}} -->\n\n{{attribution}}\n");
  const confirmed = [finding("a")];
  const { result, plan, read, readJson } = compose(t, {
    main: verdict(confirmed),
    mainDecision: decision("request-changes", [{ key: "a", gating: true }]),
    environment: { MINOS_OUTPUT: JSON.stringify({ templates }) },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(read(plan.posts[0].body), /^House review\.\n\n1 blocking finding/);
  const [comment] = readJson(plan.posts[0].comments);
  assert.match(comment.body, /^\*\*Blocking · High: Finding a\*\*\n\nExplanation for a\./);
  assert.deepEqual(plan.problems, ["The finding comment was laid out by the shipped template: the repository's finding-comment template was not used: it must place explanation outside HTML comments."]);
});

test("an unsettled finding is filed as an open question and never posted or classified", (t) => {
  const confirmed = [finding("a")];
  const unsettled = {
    ...finding("u", { line: 77, severity: "Medium", title: "Stream lookup treats a 404 as empty" }),
    verdict: "unsettled",
    outsideFact: "The service answers 404 for a stream that has no messages.",
    wouldSettle: "The service's API documentation for the stream endpoint.",
  };
  const elsewhere = { ...unsettled, id: "v", line: 42, title: "Second question at a confirmed site" };
  const { result, plan, readJson } = compose(t, {
    main: verdict(confirmed, { unsettledFindings: [unsettled, elsewhere] }),
    mainDecision: decision("request-changes", [{ key: "a", gating: true }]),
  });
  assert.equal(result.status, 0, result.stderr);
  const comments = readJson(plan.posts[0].comments);
  assert.equal(comments.length, 1);
  assert.doesNotMatch(JSON.stringify(comments), /Stream lookup/);
  const entries = readJson(plan.triage.entries);
  assert.deepEqual(entries, [{
    kind: "unsettled-finding",
    title: "Stream lookup treats a 404 as empty",
    severity: "Medium",
    path: "internal/review.go",
    line: 77,
    explanation: "Explanation for u.",
    outsideFact: "The service answers 404 for a stream that has no messages.",
    wouldSettle: "The service's API documentation for the stream endpoint.",
  }]);
  assert.equal(plan.triage.unsettled, 1);
  const filed = issueLogEntry(entries[0], "Filed by Minos");
  assert.match(filed, /^- \*\*Unsettled · Medium: Stream lookup treats a 404 as empty\*\*/);
  assert.match(filed, /neither confirm nor refute/);
  assert.match(filed, /not a confirmed defect/);
  assert.match(filed, /What would settle it: The service's API documentation/);
  assert.doesNotMatch(filed, /Advisory|Blocking/);
});

for (const severities of [[], ["Medium", "Low"]]) {
  test(`a clean round with ${severities.length} findings writes no review and files all confirmed findings`, (t) => {
    const confirmed = severities.map((severity, i) => finding(String(i), { severity }));
    const { result, plan, readJson, scratch } = compose(t, {
      main: verdict(confirmed),
      mainDecision: decision("clean", confirmed.map((f) => ({ key: f.id, gating: false }))),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(plan.verdict, "clean");
    assert.deepEqual(plan.posts, []);
    assert.equal(existsSync(join(scratch, "out", "main-review.md")), false);
    const entries = readJson(plan.triage.entries);
    assert.deepEqual(entries.map((entry) => entry.severity), severities);
    assert.ok(entries.every((entry) => entry.kind === "advisory-finding"));
  });
}

for (const gatingGroup of ["main", "brief"]) {
  test(`a blocker in ${gatingGroup} posts that group's finding and files the other group's advice`, (t) => {
    const { result, plan, readJson, read } = compose(t, {
      main: verdict([finding("a", { severity: gatingGroup === "main" ? "High" : "Low" })]),
      mainDecision: decision(gatingGroup === "main" ? "request-changes" : "clean", [{ key: "a", gating: gatingGroup === "main" }]),
      brief: verdict([finding("b", { severity: gatingGroup === "brief" ? "High" : "Medium", line: 90 })], {
        ran: [{ brief: ".review/money.md" }],
      }),
      briefDecision: decision(gatingGroup === "brief" ? "request-changes" : "clean", [{ key: "b", gating: gatingGroup === "brief" }]),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(posts(plan), [{ review: "main", verdict: "request-changes" }]);
    const comments = readJson(plan.posts[0].comments);
    assert.equal(comments.length, 1);
    assert.match(comments[0].body, /Blocking · High/);
    assert.match(read(plan.posts[0].body), /Briefs applied: `.review\/money.md`/);
    assert.deepEqual(readJson(plan.triage.entries).map((entry) => [entry.kind, entry.id]),
      [["advisory-finding", gatingGroup === "main" ? "b" : "a"]]);
  });
}

test("one unverified observation per site is filed across both groups, excluding confirmed sites", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("a", { severity: "Medium" })], {
      outOfScopeObservations: [
        observed("specialist-correctness", 1),
        observed("specialist-security", 1, { title: "Another description of the leak", explanation: "A resource remains open." }),
        observed("specialist-security", 2, { title: "Restates the finding", path: "internal/review.go", line: 42 }),
      ],
    }),
    mainDecision: decision("clean", [{ key: "a", gating: false }]),
    brief: verdict([finding("b", { severity: "Low", line: 90 })], {
      outOfScopeObservations: [
        observed("brief-unit-1", 1, { title: "The handle is never closed", explanation: "The handle stays open." }),
        observed("brief-unit-1", 2, { title: "Brief observation", line: 12 }),
        observed("brief-unit-2", 1, { title: "Another file", path: "internal/other.go" }),
      ],
      misconfigurations: [{ kind: "missing-scope", title: "Missing directory", brief: ".review/a.md", reason: "absent" }],
    }),
    briefDecision: decision("clean", [{ key: "b", gating: false }]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(plan.posts, []);
  const entries = readJson(plan.triage.entries);
  assert.deepEqual(entries.map((entry) => entry.kind),
    ["advisory-finding", "advisory-finding", "out-of-scope-observation", "out-of-scope-observation", "out-of-scope-observation", "review-brief-misconfiguration"]);
  assert.equal(plan.triage.observations, 3);
  assert.deepEqual(entries.filter((entry) => entry.kind === "out-of-scope-observation"), [
    { kind: "out-of-scope-observation", title: "Unverified leak", path: "internal/legacy.go", line: 9, explanation: "Not verified." },
    { kind: "out-of-scope-observation", title: "Brief observation", path: "internal/legacy.go", line: 12, explanation: "Not verified." },
    { kind: "out-of-scope-observation", title: "Another file", path: "internal/other.go", line: 9, explanation: "Not verified." },
  ]);
});

test("no unverified material is filed at the place of an earlier confirmed finding still outstanding", (t) => {
  const earlier = { key: "review-body:1", where: "review-body", path: "internal/legacy.go", line: 9, head: "0981206c9876fed", title: "Leak on the error path", reason: "The handle still leaks." };
  const { result, plan, readJson } = compose(t, {
    main: verdict([], {
      outOfScopeObservations: [
        observed("specialist-correctness", 1),
        observed("specialist-correctness", 2, { title: "Elsewhere", line: 30 }),
      ],
      unsettledFindings: [{ ...finding("u", { path: "internal/legacy.go", line: 9 }), verdict: "unsettled", outsideFact: "A fact.", wouldSettle: "A document." }],
    }),
    mainDecision: decision("clean", []),
    outstanding: [earlier],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(plan.triage.entries).map(({ kind, line }) => [kind, line]),
    [["out-of-scope-observation", 30]]);
});

test("no unverified material is filed at any other site an outstanding finding names", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([], { outOfScopeObservations: [
      observed("specialist-correctness", 1, { path: "b.go", line: 20 }),
      observed("specialist-correctness", 2, { title: "Elsewhere", line: 30 }),
    ] }),
    mainDecision: decision("clean", []),
    outstanding: [{ path: "a.go", line: 10, alsoAt: ["b.go:20"] }],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(plan.triage.entries).map(({ path, line }) => [path, line]), [["internal/legacy.go", 30]]);
  const malformed = compose(t, { main: verdict([]), mainDecision: decision("clean", []), outstanding: [{ path: "a.go", line: 10, alsoAt: ["b.go"] }] });
  assert.equal(malformed.result.status, 1);
});

test("a round files one unverified entry at a place, an unsettled finding ahead of an observation", (t) => {
  const question = (id, overrides) => ({ ...finding(id, { path: "internal/legacy.go", ...overrides }), verdict: "unsettled" });
  const { result, plan, readJson } = compose(t, {
    main: verdict([], {
      outOfScopeObservations: [observed("specialist-correctness", 1, { title: "Seen where a question is open" })],
      unsettledFindings: [question("u", { line: 9, title: "Open at 9" })],
    }),
    mainDecision: decision("clean", []),
    brief: verdict([], {
      unsettledFindings: [question("v", { line: 9, title: "Also open at 9" }), question("w", { line: 12, title: "Open at 12" })],
      outOfScopeObservations: [observed("brief-unit-1", 1, { title: "Seen where the brief's question is open", line: 12 })],
    }),
    briefDecision: decision("clean", []),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(plan.triage.entries).map(({ kind, title, line }) => [kind, title, line]), [
    ["unsettled-finding", "Open at 9", 9],
    ["unsettled-finding", "Open at 12", 12],
  ]);
  assert.equal(plan.triage.unsettled, 2);
  assert.equal(plan.triage.observations, 0);
});

test("an unverified entry held back is not filed and is counted, whichever kind it is", (t) => {
  const question = (id, line) => ({ ...finding(id, { path: "internal/legacy.go", line, title: `Open at ${line}` }), verdict: "unsettled" });
  const round = {
    main: verdict([finding("a", { severity: "Medium" })], {
      unsettledFindings: [question("u", 8), question("v", 20)],
      outOfScopeObservations: [observed("specialist-correctness", 1), observed("specialist-correctness", 2, { title: "Elsewhere", line: 30 })],
    }),
    mainDecision: decision("clean", [{ key: "a", gating: false }]),
  };
  const filedPlaces = ({ plan, readJson }) => readJson(plan.triage.entries).map(({ kind, line }) => [kind, line]);

  const all = compose(t, round);
  assert.equal(all.result.status, 0, all.result.stderr);
  assert.deepEqual(filedPlaces(all), [["advisory-finding", 42], ["unsettled-finding", 8], ["unsettled-finding", 20], ["out-of-scope-observation", 9], ["out-of-scope-observation", 30]]);
  assert.equal(all.plan.heldBackUnverified, 0);

  const held = compose(t, { ...round, heldBack: [{ path: "internal/legacy.go", line: 8 }, { path: "internal/legacy.go", line: 9 }] });
  assert.equal(held.result.status, 0, held.result.stderr);
  assert.deepEqual(filedPlaces(held), [["advisory-finding", 42], ["unsettled-finding", 20], ["out-of-scope-observation", 30]]);
  assert.equal(held.plan.heldBackUnverified, 2);
  assert.equal(held.plan.triage.unsettled, 1);
  assert.equal(held.plan.triage.observations, 1);
});

test("a held-back entry that names none of the round's unverified entries stops the composer with nothing written", (t) => {
  const round = {
    main: verdict([finding("a", { severity: "Medium" })], { outOfScopeObservations: [observed("specialist-correctness", 1)] }),
    mainDecision: decision("clean", [{ key: "a", gating: false }]),
  };
  for (const [heldBack, problem] of [
    [[{ path: "internal/legacy.go", line: 10 }], /a held-back entry names no unverified entry of this round: internal\/legacy.go:10/],
    // A confirmed finding's place holds no unverified entry to hold back.
    [[{ path: "internal/review.go", line: 42 }], /a held-back entry names no unverified entry of this round: internal\/review.go:42/],
    [[{ path: "internal/legacy.go" }], /held-back entries must be a list naming each one's path and line/],
    [{ path: "internal/legacy.go", line: 9 }, /held-back entries must be a list naming each one's path and line/],
  ]) {
    const { result, scratch } = compose(t, { ...round, heldBack });
    assert.equal(result.status, 1);
    assert.match(result.stderr, problem);
    assert.equal(existsSync(join(scratch, "out")), false);
  }
});

test("an outstanding list that names no place stops the composer", (t) => {
  const { result } = compose(t, {
    main: verdict([]), mainDecision: decision("clean", []), outstanding: [{ key: "k", line: 9 }],
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /outstanding findings must be a list naming each one's path and line/);
});

test("no unverified material is filed at any place a merged confirmed finding stands at", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("a", { severity: "Medium" })], {
      outOfScopeObservations: [observed("specialist-correctness", 1, { title: "Seen at the restatement", path: "internal/review.go", line: 90 })],
      unsettledFindings: [{ ...finding("u", { line: 90, title: "Open question at the restatement" }), verdict: "unsettled" }],
    }),
    mainDecision: decision("clean", [{ key: "a", gating: false, defect: "unclosed-handle" }]),
    brief: verdict([finding("b", { severity: "Low", line: 90 })], {
      outOfScopeObservations: [observed("brief-unit-1", 1, { title: "Seen elsewhere", path: "internal/other.go", line: 5 })],
    }),
    briefDecision: decision("clean", [{ key: "b", gating: false, defect: "unclosed-handle" }]),
  });
  assert.equal(result.status, 0, result.stderr);
  const entries = readJson(plan.triage.entries);
  assert.deepEqual(entries.map((entry) => [entry.kind, entry.path, entry.line, entry.alsoAt]), [
    ["advisory-finding", "internal/review.go", 42, ["internal/review.go:90"]],
    ["out-of-scope-observation", "internal/other.go", 5, undefined],
  ]);
  assert.equal(plan.triage.unsettled, 0);
  assert.equal(plan.triage.observations, 1);
});

test("no unverified material is filed at a place named by a confirmed finding that merged into another", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("a", { severity: "Medium" })], {
      outOfScopeObservations: [
        observed("specialist-correctness", 1, { title: "Seen at the restatement's other site", path: "internal/other.go", line: 5 }),
        observed("specialist-correctness", 2, { title: "Seen elsewhere", path: "internal/other.go", line: 6 }),
      ],
    }),
    mainDecision: decision("clean", [{ key: "a", gating: false, defect: "unclosed-handle" }]),
    brief: verdict([finding("b", { severity: "Low", line: 90, alsoAt: ["internal/other.go:5"] })]),
    briefDecision: decision("clean", [{ key: "b", gating: false, defect: "unclosed-handle" }]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(plan.triage.entries).map(({ kind, path, line, alsoAt }) => [kind, path, line, alsoAt]), [
    ["advisory-finding", "internal/review.go", 42, ["internal/review.go:90", "internal/other.go:5"]],
    ["out-of-scope-observation", "internal/other.go", 6, undefined],
  ]);
});

test("a finding classed as speculative hardening reaches no review and no filing", (t) => {
  const confirmed = [finding("a"), finding("b", { severity: "Medium", line: 7 }), finding("c", { line: 9 })];
  const { result, plan, readJson } = compose(t, {
    main: verdict(confirmed),
    mainDecision: decision("request-changes", [
      { key: "a", gating: true },
      { key: "b", gating: false, class: "speculative-hardening" },
      { key: "c", gating: false, class: "speculative-hardening" },
    ]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readJson(plan.posts[0].comments).length, 1);
  assert.deepEqual(readJson(plan.triage.entries), []);
  assert.equal(plan.speculativeHardening, 2);
  assert.equal(plan.alreadyRaised, 0);
});

test("a repository that files safeguard requests gets each classed one filed as such, never in the review", (t) => {
  const confirmed = [
    finding("a"),
    finding("b", { severity: "Medium", line: 7, title: "Guard the retry" }),
    finding("c", { line: 9, title: "Guard the retry again" }),
    finding("d", { line: 11, severity: "Low" }),
  ];
  const mainDecision = decision("request-changes", [
    { key: "a", gating: true },
    { key: "b", gating: false, class: "speculative-hardening", defect: "retry-guard" },
    { key: "c", gating: false, class: "speculative-hardening", defect: "retry-guard" },
    { key: "d", gating: false },
  ]);
  const { result, plan, readJson } = compose(t, {
    main: verdict(confirmed), mainDecision, environment: { MINOS_FILE_SAFEGUARD_REQUESTS: "true" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(plan.posts[0].comments).map((comment) => comment.line), [42]);
  const entries = readJson(plan.triage.entries);
  assert.deepEqual(entries.map(({ kind, title, line, alsoAt }) => ({ kind, title, line, alsoAt })), [
    { kind: "advisory-finding", title: "Finding d", line: 11, alsoAt: undefined },
    { kind: "safeguard-request", title: "Guard the retry again", line: 9, alsoAt: ["internal/review.go:7"] },
  ]);
  assert.equal(plan.triage.safeguardRequests, 1);
  assert.equal(plan.triage.advisory, 1);
  assert.equal(plan.speculativeHardening, 1);

  for (const value of [undefined, "false"]) {
    const off = compose(t, {
      main: verdict(confirmed), mainDecision,
      environment: value === undefined ? {} : { MINOS_FILE_SAFEGUARD_REQUESTS: value },
    });
    assert.equal(off.result.status, 0, off.result.stderr);
    assert.deepEqual(off.readJson(off.plan.triage.entries).map((entry) => entry.kind), ["advisory-finding"]);
    assert.equal(off.plan.triage.safeguardRequests, 0);
  }
});

test("a safeguard request filed with no blocker beside it leaves the round clean", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("a", { severity: "High", title: "Guard the retry" })]),
    mainDecision: decision("clean", [{ key: "a", gating: false, class: "speculative-hardening" }]),
    environment: { MINOS_FILE_SAFEGUARD_REQUESTS: "true" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(plan.verdict, "clean");
  assert.deepEqual(plan.posts, []);
  assert.deepEqual(readJson(plan.triage.entries).map(({ kind, title }) => ({ kind, title })),
    [{ kind: "safeguard-request", title: "Guard the retry" }]);
  assert.equal(plan.triage.safeguardRequests, 1);
});

test("a safeguard-request setting that is neither true nor false stops the composer with nothing written", (t) => {
  const { result, scratch } = compose(t, {
    main: verdict([finding("a")]),
    mainDecision: decision("clean", [{ key: "a", gating: false, class: "speculative-hardening" }]),
    environment: { MINOS_FILE_SAFEGUARD_REQUESTS: "yes" },
  });
  assert.equal(result.status, 2);
  assert.equal(result.stderr, "MINOS_FILE_SAFEGUARD_REQUESTS must be one of false, true\n");
  assert.equal(existsSync(join(scratch, "out", "publication-plan.json")), false);
});

// Shaped as setup-workspace writes it: `repository` is the workspace path,
// the forge identity lives under `source`.
const unreadableGuidance = {
  repository: "/run/minos/review-17/workspace",
  source: { owner: "owner", repo: "repo", pr: 4, date: "2026-10-01" },
  misconfigurations: [{ kind: "guidance-source", source: { repository: "owner/guidance", path: "docs/INTENT.md" }, reason: "is missing or empty", origin: "configured" }],
};

for (const verdictName of ["clean", "request-changes"]) {
  test(`an unreadable guidance source is filed as a configuration diagnostic on a ${verdictName} outcome, never as a finding`, (t) => {
    const confirmed = [finding("a", { severity: verdictName === "clean" ? "Medium" : "High" })];
    const { result, plan, read, readJson } = compose(t, {
      main: verdict(confirmed),
      mainDecision: decision(verdictName, [{ key: "a", gating: verdictName === "request-changes" }]),
      orientation: unreadableGuidance,
    });
    assert.equal(result.status, 0, result.stderr);
    const guidance = readJson(plan.triage.entries).filter((entry) => entry.kind === "guidance-source-misconfiguration");
    assert.deepEqual(guidance, [{
      kind: "guidance-source-misconfiguration", repository: "owner/repo",
      sourceRepository: "owner/guidance", path: "docs/INTENT.md", reason: "is missing or empty", origin: "configured",
    }]);
    assert.equal(plan.triage.guidanceMisconfigurations, 1);
    assert.match(issueLogEntry(guidance[0], "(PR #4)"),
      /^- \*\*Guidance source misconfiguration: owner\/guidance:docs\/INTENT\.md\*\* — Could not read configured guidance for owner\/repo \(is missing or empty\)\. \(PR #4\)\.$/);
    for (const post of plan.posts) {
      assert.doesNotMatch(read(post.body), /INTENT\.md/);
      assert.doesNotMatch(read(post.comments), /INTENT\.md/);
    }
    assert.equal(plan.verdict, verdictName);
  });
}

test("a malformed orientation misconfiguration stops the composer with nothing written", (t) => {
  const { result, scratch } = compose(t, {
    main: verdict([]),
    mainDecision: decision("clean", []),
    orientation: { ...unreadableGuidance, misconfigurations: [{ kind: "guidance-source", reason: "no source" }] },
  });
  assert.equal(result.status, 1);
  assert.equal(existsSync(join(scratch, "out")), false);
});

for (const [origin, label] of [["checked-in", "checked-in guidance"], ["configured", "configured guidance"], [undefined, "guidance"]]) {
  test(`a local guidance diagnostic identifies its source as ${label}`, (t) => {
    const { result, plan, readJson } = compose(t, {
      main: verdict([]),
      mainDecision: decision("clean", []),
      orientation: {
        ...unreadableGuidance,
        misconfigurations: [{ kind: "guidance-source", source: { path: "AGENTS.md" }, reason: "resolves outside its checkout", origin }],
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const [entry] = readJson(plan.triage.entries);
    assert.equal(issueLogEntry(entry, "(PR #4)"),
      `- **Guidance source misconfiguration: owner/repo:AGENTS.md** — Could not read ${label} for owner/repo (resolves outside its checkout). (PR #4).`);
  });
}

for (const [label, contents] of [["unreadable", null], ["invalid JSON", "{nope"]]) {
  test(`an ${label} orientation stops the composer with exit 1 and nothing written`, (t) => {
    const scratch = mkdtempSync(join(tmpdir(), "compose-review-publication-"));
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    const orientationPath = join(scratch, "orientation.json");
    if (contents !== null) writeFileSync(orientationPath, contents);
    const main = join(scratch, "main.json");
    const mainDecision = join(scratch, "main-decision.json");
    writeFileSync(main, JSON.stringify(verdict([])));
    writeFileSync(mainDecision, JSON.stringify(decision("clean", [])));
    const result = spawnSync(process.execPath, [cliPath, join(scratch, "out"), orientationPath, "High", main, mainDecision], { encoding: "utf8" });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /orientation is missing or not valid JSON/);
    assert.equal(existsSync(join(scratch, "out")), false);
  });
}

test("findings at one site under one title that no label joins are published as each was classified", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("a", { severity: "Medium", title: "Lost update" })]),
    mainDecision: decision("clean", [{ key: "a", gating: false }]),
    brief: verdict([finding("b", { title: "lost update", source: "Money safety" })]),
    briefDecision: decision("request-changes", [{ key: "b", gating: true }]),
  });
  assert.equal(result.status, 0, result.stderr);
  const comments = readJson(plan.posts[0].comments);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /Blocking · High: lost update/);
  assert.match(comments[0].body, /Explanation for b\./);
  assert.doesNotMatch(comments[0].body, /Also raised by/);
  const triage = readJson(plan.triage.entries);
  assert.equal(triage.length, 1);
  assert.equal(triage[0].kind, "advisory-finding");
  assert.match(JSON.stringify(triage[0]), /Explanation for a\./);
});

test("advisory findings at one site under one title that no label joins are filed as two entries", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("a", { severity: "Medium", title: "Lost update" })]),
    mainDecision: decision("clean", [{ key: "a", gating: false }]),
    brief: verdict([finding("b", { severity: "Medium", title: "Lost update", source: "Money safety" })]),
    briefDecision: decision("clean", [{ key: "b", gating: false }]),
  });
  assert.equal(result.status, 0, result.stderr);
  const triage = readJson(plan.triage.entries);
  assert.deepEqual(triage.map((entry) => [entry.id, entry.occurrence]), [["a", undefined], ["b", 2]]);
});

test("findings at one site under one title that the decisions label as one defect merge once at the higher severity", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("a", { severity: "Medium", title: "Lost update" })]),
    mainDecision: decision("request-changes", [{ key: "a", gating: true, defect: "lost-update", undergrade: "the lost write is money" }]),
    brief: verdict([finding("b", { title: "lost update", source: "Money safety" })]),
    briefDecision: decision("request-changes", [{ key: "b", gating: true, defect: "lost-update" }]),
  });
  assert.equal(result.status, 0, result.stderr);
  const comments = readJson(plan.posts[0].comments);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /Blocking · High: lost update/);
  assert.match(comments[0].body, /Also raised by: Correctness\./);
  assert.deepEqual(readJson(plan.triage.entries), []);
});

test("distinct findings on one line cross-reference each other", (t) => {
  const { plan, readJson } = compose(t, {
    main: verdict([finding("a", { title: "Lost update" }), finding("b", { title: "Unchecked error" })]),
    mainDecision: decision("request-changes", [{ key: "a", gating: true }, { key: "b", gating: true }]),
  });
  const comments = readJson(plan.posts[0].comments);
  assert.match(comments[0].body, /See also on this line: "Unchecked error"/);
  assert.match(comments[1].body, /See also on this line: "Lost update"/);
});

test("a blocking comment does not point at a finding that is filed and not posted", (t) => {
  const { plan, readJson } = compose(t, {
    main: verdict([finding("a", { title: "Lost update" }), finding("b", { severity: "Low", title: "Unchecked error" })]),
    mainDecision: decision("request-changes", [{ key: "a", gating: true }, { key: "b", gating: false }]),
  });
  const comments = readJson(plan.posts[0].comments);
  assert.equal(comments.length, 1);
  assert.doesNotMatch(comments[0].body, /See also on this line/);
});

test("findings the decisions label as one defect merge across groups and sites into the highest-severity member", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("a", {
      severity: "Medium", title: "MinInt64 overflows Split", line: 83, alsoAt: ["internal/other.go:10"],
    })]),
    mainDecision: decision("request-changes", [{ key: "a", gating: true, defect: "minint-overflow", undergrade: "the overflow reaches money arithmetic" }]),
    brief: verdict([
      finding("b", {
        severity: "Low", title: "Split rejects the minimum value", line: 75, source: "Conservation",
        alsoAt: ["internal/other.go:11", "internal/other.go:10", "internal/review.go:83"],
      }),
      finding("c", {
        severity: "Low", title: "Remainder sign on MinInt64", line: 73, source: "Contracts",
        alsoAt: ["internal/other.go:11", "internal/review.go:73"],
      }),
    ]),
    briefDecision: decision("request-changes", [
      { key: "b", gating: true, defect: "minint-overflow", undergrade: "the overflow reaches money arithmetic" },
      { key: "c", gating: true, defect: "minint-overflow", undergrade: "the overflow reaches money arithmetic" },
    ]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(plan.verdict, "request-changes");
  const comments = readJson(plan.posts[0].comments);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].line, 83);
  assert.match(comments[0].body, /Blocking · Medium: MinInt64 overflows Split/);
  assert.match(comments[0].body, /Also raised by: Contracts, Conservation\./);
  assert.deepEqual(readFindingSites(comments[0].body).alsoAt, [
    "internal/other.go:10", "internal/review.go:73", "internal/other.go:11", "internal/review.go:75",
  ]);
  assert.doesNotMatch(comments[0].body, /See also on this line/);
});

test("a labelled defect at one site under two titles merges where the site-and-title rule cannot", (t) => {
  const { plan, readJson } = compose(t, {
    main: verdict([
      finding("a", { title: "Negative total loses pence", line: 37 }),
      finding("b", { title: "Pence lost when the total is below zero", line: 37, source: "Conservation" }),
    ]),
    mainDecision: decision("request-changes", [
      { key: "a", gating: true, defect: "negative-total-pence" },
      { key: "b", gating: true, defect: "negative-total-pence" },
    ]),
  });
  const comments = readJson(plan.posts[0].comments);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /Blocking · High: Negative total loses pence/);
  assert.match(comments[0].body, /Also raised by: Conservation\./);
  assert.doesNotMatch(comments[0].body, /Also at/);
  assert.doesNotMatch(comments[0].body, /See also on this line/);
});

test("a label whose findings gate differently across the two decisions stops the composer with nothing written", (t) => {
  const { result, scratch } = compose(t, {
    main: verdict([finding("a", { title: "MinInt64 overflows Split", line: 83 })]),
    mainDecision: decision("request-changes", [{ key: "a", gating: true, defect: "minint-overflow" }]),
    brief: verdict([finding("b", { severity: "Low", title: "Split rejects the minimum value", line: 75, source: "Conservation" })]),
    briefDecision: decision("clean", [{ key: "b", gating: false, defect: "minint-overflow" }]),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /labelled one defect gate differently across the decisions: minint-overflow/);
  assert.equal(existsSync(join(scratch, "out", "publication-plan.json")), false);
});

// Findings at one site under one title that no label joins are separate
// findings, so each keeps the call its decision gave it: a gating one is
// posted and the other is counted, filed or set aside by its own class,
// whichever decision holds which.
for (const className of ["declared-out-of-scope", "speculative-hardening", "already-raised"])
  for (const classedGroup of ["main", "brief"])
    test(`a gating finding is posted and a ${classedGroup} finding at its site and title classed ${className} keeps its class`, (t) => {
      const classed = { gating: false, class: className };
      const gating = { gating: true };
      const { result, plan, readJson } = compose(t, {
        main: verdict([finding("a", { title: "Lost update" })]),
        mainDecision: decision(classedGroup === "main" ? "clean" : "request-changes", [{ key: "a", ...(classedGroup === "main" ? classed : gating) }]),
        brief: verdict([finding("b", { title: "Lost update", source: "Money safety" })]),
        briefDecision: decision(classedGroup === "brief" ? "clean" : "request-changes", [{ key: "b", ...(classedGroup === "brief" ? classed : gating) }]),
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(posts(plan), [{ review: "main", verdict: "request-changes" }]);
      const comments = readJson(plan.posts[0].comments);
      assert.equal(comments.length, 1);
      assert.match(comments[0].body, /Blocking · High: Lost update/);
      assert.doesNotMatch(comments[0].body, /Also raised by/);
      assert.equal(plan.alreadyRaised, className === "already-raised" ? 1 : 0);
      assert.equal(plan.speculativeHardening, className === "speculative-hardening" ? 1 : 0);
      assert.equal(plan.declaredOutOfScope, className === "declared-out-of-scope" ? 1 : 0);
      assert.deepEqual(readJson(plan.triage.entries), []);
    });

// Two main findings at one site under one title are two findings unless
// the decision labels them one defect, so one may be already raised while
// the other gates, in either listing order.
for (const order of ["raised first", "gating first"])
  test(`main findings at one site and title that no label joins take their own answers on already raised (${order})`, (t) => {
    const mainFindings = [finding("a", { title: "Lost update" }), finding("b", { title: "Lost update" })];
    const mainDispositions = [{ key: "a", gating: false, class: "already-raised" }, { key: "b", gating: true }];
    const reversed = order === "gating first";
    const { result, plan, readJson } = compose(t, {
      main: verdict(reversed ? [...mainFindings].reverse() : mainFindings),
      mainDecision: decision("request-changes", reversed ? [...mainDispositions].reverse() : mainDispositions),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(plan.alreadyRaised, 1);
    const comments = readJson(plan.posts[0].comments);
    assert.equal(comments.length, 1);
    assert.match(comments[0].body, /Explanation for b\./);
  });

// A label's findings at one line under two titles are one defect at one
// site too: one already raised beside one that gates would post the defect
// again where the author already has it.
for (const order of ["raised first", "gating first"])
  for (const placement of ["one decision", "across the decisions"])
    test(`a label's findings at one line that disagree on whether the defect is new stop the composer (${placement}, ${order})`, (t) => {
      const raised = { found: finding("old", { title: "MinInt64 overflows Split", line: 83 }), disposition: { key: "old", gating: false, class: "already-raised", defect: "minint-overflow" } };
      const fresh = { found: finding("new", { title: "Split rejects the minimum value", line: 83, source: "Conservation" }), disposition: { key: "new", gating: true, defect: "minint-overflow" } };
      const [first, second] = order === "raised first" ? [raised, fresh] : [fresh, raised];
      const groups = placement === "one decision"
        ? { main: verdict([first.found, second.found]), mainDecision: decision("request-changes", [first.disposition, second.disposition]) }
        : {
          main: verdict([first.found]), mainDecision: decision(first === fresh ? "request-changes" : "clean", [first.disposition]),
          brief: verdict([second.found]), briefDecision: decision(second === fresh ? "request-changes" : "clean", [second.disposition]),
        };
      const { result, scratch } = compose(t, groups);
      assert.equal(result.status, 1);
      assert.match(result.stderr, placement === "one decision"
        ? /^main decision does not validate: findings labelled minint-overflow at internal\/review\.go:83 are already raised in one disposition and new in another$/m
        : /^findings labelled minint-overflow at internal\/review\.go:83 are already raised in one decision and new in the other$/m);
      assert.equal(existsSync(join(scratch, "out", "publication-plan.json")), false);
    });

// The composer's answer never depends on the order a verdict lists its
// findings in. Each case below holds one of the tie-breaks that make it so.
for (const order of ["listed", "reversed"]) {
  const listed = (items) => (order === "listed" ? items : [...items].reverse());

  test(`a labelled defect's canonical member at one site is the first title, not the first listed (${order})`, (t) => {
    const members = [finding("z", { title: "Alpha: lost update" }), finding("a", { title: "Beta: update dropped", source: "Conservation" })];
    const { result, plan, readJson } = compose(t, {
      main: verdict(listed(members)),
      mainDecision: decision("request-changes", listed([{ key: "z", gating: true, defect: "lost-update" }, { key: "a", gating: true, defect: "lost-update" }])),
    });
    assert.equal(result.status, 0, result.stderr);
    const comments = readJson(plan.posts[0].comments);
    assert.equal(comments.length, 1);
    assert.match(comments[0].body, /Blocking · High: Alpha: lost update/);
    assert.match(comments[0].body, /Also raised by: Conservation\./);
  });

  test(`a labelled defect's canonical member under one title is the lowest key, not the first listed (${order})`, (t) => {
    const members = [finding("k1", { title: "Lost update", source: "Alpha" }), finding("k2", { title: "Lost update", source: "Beta" })];
    const { result, plan, readJson } = compose(t, {
      main: verdict(listed(members)),
      mainDecision: decision("request-changes", listed([{ key: "k1", gating: true, defect: "lost-update" }, { key: "k2", gating: true, defect: "lost-update" }])),
    });
    assert.equal(result.status, 0, result.stderr);
    const comments = readJson(plan.posts[0].comments);
    assert.equal(comments.length, 1);
    assert.match(comments[0].body, /Explanation for k1\./);
    assert.match(comments[0].body, /Also raised by: Beta\./);
  });

}

for (const [mainClass, briefClass] of [["already-raised", "already-raised"], ["already-raised", undefined], [undefined, "speculative-hardening"], ["already-raised", "declared-out-of-scope"]])
  test(`advisory findings at one site and title classed ${mainClass ?? "unclassed"} and ${briefClass ?? "unclassed"} with no label keep their own classes`, (t) => {
    const { result, plan, readJson } = compose(t, {
      main: verdict([finding("a", { severity: "Medium", title: "Lost update" })]),
      mainDecision: decision("clean", [{ key: "a", gating: false, ...(mainClass ? { class: mainClass } : {}) }]),
      brief: verdict([finding("b", { severity: "Medium", title: "Lost update", source: "Money safety" })]),
      briefDecision: decision("clean", [{ key: "b", gating: false, ...(briefClass ? { class: briefClass } : {}) }]),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(plan.posts, []);
    const classes = [mainClass, briefClass];
    assert.equal(plan.alreadyRaised, classes.filter((name) => name === "already-raised").length);
    assert.equal(plan.speculativeHardening, classes.filter((name) => name === "speculative-hardening").length);
    assert.equal(plan.declaredOutOfScope, classes.filter((name) => name === "declared-out-of-scope").length);
    assert.equal(readJson(plan.triage.entries).length, classes.filter((name) => name === undefined).length);
  });

test("a label whose findings are classed differently across the two decisions stops the composer with nothing written", (t) => {
  const { result, scratch } = compose(t, {
    main: verdict([finding("a", { severity: "Medium", title: "MinInt64 overflows Split", line: 83 })]),
    mainDecision: decision("clean", [{ key: "a", gating: false, class: "declared-out-of-scope", defect: "minint-overflow" }]),
    brief: verdict([finding("b", { severity: "Low", title: "Split rejects the minimum value", line: 75, source: "Conservation" })]),
    briefDecision: decision("clean", [{ key: "b", gating: false, defect: "minint-overflow" }]),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /labelled one defect are classed differently across the decisions: minint-overflow/);
  assert.equal(existsSync(join(scratch, "out", "publication-plan.json")), false);
});

test("findings at one site under one title with two different labels are two defects that cross-reference each other", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("a", { title: "Lost update" })]),
    mainDecision: decision("request-changes", [{ key: "a", gating: true, defect: "one" }]),
    brief: verdict([finding("b", { title: "Lost update", source: "Money safety" })]),
    briefDecision: decision("request-changes", [{ key: "b", gating: true, defect: "two" }]),
  });
  assert.equal(result.status, 0, result.stderr);
  const comments = readJson(plan.posts[0].comments);
  assert.equal(comments.length, 2);
  for (const comment of comments) assert.match(comment.body, /See also on this line: "Lost update"/);
});

test("a distinct defect at an absorbed member's site cross-references the merged defect", (t) => {
  const { plan, readJson } = compose(t, {
    main: verdict([
      finding("d-low", { severity: "Low", title: "Remainder sign on MinInt64", line: 42 }),
      finding("d-high", { title: "MinInt64 overflows Split", line: 80 }),
      finding("e", { title: "Unchecked error", line: 42 }),
    ]),
    mainDecision: decision("request-changes", [
      { key: "d-low", gating: true, defect: "minint-overflow", undergrade: "the overflow reaches money arithmetic" },
      { key: "d-high", gating: true, defect: "minint-overflow" },
      { key: "e", gating: true },
    ]),
  });
  const comments = readJson(plan.posts[0].comments);
  assert.equal(comments.length, 2);
  const merged = comments.find((comment) => comment.line === 80);
  const distinct = comments.find((comment) => comment.line === 42);
  assert.match(merged.body, /Also at: `internal\/review\.go:42`\./);
  assert.doesNotMatch(merged.body, /See also on this line/);
  assert.match(distinct.body, /See also on this line: "MinInt64 overflows Split"/);
});

test("a clean run files a labelled defect as one entry naming its other sites", (t) => {
  const { plan, readJson } = compose(t, {
    main: verdict([finding("a", { severity: "Low", title: "MinInt64 overflows Split", line: 83 })]),
    mainDecision: decision("clean", [{ key: "a", gating: false, defect: "minint-overflow" }]),
    brief: verdict([finding("b", { severity: "Low", title: "Split rejects the minimum value", line: 75, source: "Conservation" })]),
    briefDecision: decision("clean", [{ key: "b", gating: false, defect: "minint-overflow" }]),
  });
  assert.deepEqual(plan.posts, []);
  const entries = readJson(plan.triage.entries);
  assert.equal(entries.length, 1);
  assert.match(issueLogEntry(entries[0], "Filed"), /\(`internal\/review\.go:83`, also at `internal\/review\.go:75`; also raised by Conservation\)/);
});

test("a finding classed as already raised reaches no review and no filing", (t) => {
  const confirmed = [finding("a"), finding("b", { line: 7 }), finding("c", { severity: "Low", line: 9 })];
  const blocking = compose(t, {
    main: verdict(confirmed),
    mainDecision: decision("request-changes", [
      { key: "a", gating: true },
      { key: "b", gating: false, class: "already-raised" },
      { key: "c", gating: false, class: "already-raised" },
    ]),
  });
  assert.equal(blocking.result.status, 0, blocking.result.stderr);
  assert.equal(blocking.plan.alreadyRaised, 2);
  const comments = blocking.readJson(blocking.plan.posts[0].comments);
  assert.deepEqual(comments.map((comment) => comment.line), [42]);
  assert.doesNotMatch(blocking.read(blocking.plan.posts[0].body), /advisory/);

  const clean = compose(t, {
    main: verdict(confirmed),
    mainDecision: decision("clean", [
      { key: "a", gating: false, class: "already-raised" },
      { key: "b", gating: false, class: "declared-out-of-scope" },
      { key: "c", gating: false, class: "already-raised" },
    ]),
  });
  assert.equal(clean.result.status, 0, clean.result.stderr);
  assert.deepEqual(clean.plan.posts, []);
  assert.equal(clean.plan.alreadyRaised, 2);
  assert.equal(clean.plan.declaredOutOfScope, 1);
  assert.deepEqual(clean.readJson(clean.plan.triage.entries), []);
});

test("a finding classed as a declared out-of-scope gap reaches no review and no filing", (t) => {
  const confirmed = [finding("a"), finding("b", { line: 7 }), finding("c", { severity: "Low", line: 9 }), finding("d", { severity: "Low", line: 11 })];
  const { result, plan, read, readJson } = compose(t, {
    main: verdict(confirmed),
    mainDecision: decision("request-changes", [
      { key: "a", gating: true },
      { key: "b", gating: false, class: "declared-out-of-scope" },
      { key: "c", gating: false, class: "declared-out-of-scope" },
      { key: "d", gating: false },
    ]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(plan.declaredOutOfScope, 2);
  assert.deepEqual(readJson(plan.posts[0].comments).map((comment) => comment.line), [42]);
  assert.doesNotMatch(read(plan.posts[0].body), /Finding [bc]/);
  assert.deepEqual(readJson(plan.triage.entries).map((entry) => entry.id), ["d"]);
  assert.equal(plan.triage.advisory, 1);
});

// One defect the author was told of at one site and not at another: the
// earlier site is not said again and the new one carries the defect's call.
for (const order of ["earlier site first", "new site first"])
  for (const placement of ["one decision", "across the decisions"])
    test(`a labelled defect at an already-raised site and a new site posts only the new site (${placement}, ${order})`, (t) => {
      const earlier = { found: finding("old", { title: "MinInt64 overflows Split", line: 83 }), disposition: { key: "old", gating: false, class: "already-raised", defect: "minint-overflow" } };
      const fresh = { found: finding("new", { title: "Split rejects the minimum value", line: 75, source: "Conservation" }), disposition: { key: "new", gating: true, defect: "minint-overflow" } };
      const members = order === "earlier site first" ? [earlier, fresh] : [fresh, earlier];
      const groups = placement === "one decision"
        ? {
          main: verdict(members.map((member) => member.found)),
          mainDecision: decision("request-changes", members.map((member) => member.disposition)),
        }
        : {
          main: verdict([earlier.found]),
          mainDecision: decision("clean", [earlier.disposition]),
          brief: verdict([fresh.found]),
          briefDecision: decision("request-changes", [fresh.disposition]),
        };
      const { result, plan, readJson } = compose(t, groups);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(posts(plan), [{ review: "main", verdict: "request-changes" }]);
      const comments = readJson(plan.posts[0].comments);
      assert.deepEqual(comments.map((comment) => comment.line), [75]);
      assert.doesNotMatch(comments[0].body, /Also at/);
      assert.equal(plan.alreadyRaised, 1);
      assert.deepEqual(readJson(plan.triage.entries), []);
    });

test("a labelled defect at an already-raised site files its new sites as one advisory entry", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([
      finding("old", { severity: "Low", title: "MinInt64 overflows Split", line: 83 }),
      finding("new-a", { severity: "Low", title: "Split rejects the minimum value", line: 75 }),
      finding("new-b", { severity: "Low", title: "Split rejects the minimum value", line: 91 }),
    ]),
    mainDecision: decision("clean", [
      { key: "old", gating: false, class: "already-raised", defect: "minint-overflow" },
      { key: "new-a", gating: false, defect: "minint-overflow" },
      { key: "new-b", gating: false, defect: "minint-overflow" },
    ]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(plan.posts, []);
  assert.equal(plan.alreadyRaised, 1);
  const entries = readJson(plan.triage.entries);
  assert.equal(entries.length, 1);
  assert.match(issueLogEntry(entries[0], "Filed"), /\(`internal\/review\.go:75`, also at `internal\/review\.go:91`\)/);
});

test("an id-less verdict uses its content key", (t) => {
  const { id, ...idless } = finding("a");
  const { result, plan } = compose(t, {
    main: verdict([idless]),
    mainDecision: decision("request-changes", [{ key: JSON.stringify(["internal/review.go", 42, "finding a"]), gating: true }]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(plan.verdict, "request-changes");
});

test("invalid and incomplete verdicts produce no publication", (t) => {
  for (const main of [verdict([finding("a")]), verdict([], { status: "incomplete" })]) {
    const { result, scratch } = compose(t, { main, mainDecision: decision("clean", []) });
    assert.equal(result.status, 1);
    assert.equal(existsSync(join(scratch, "out")), false);
  }
});

test("argument errors exit 2 with usage", () => {
  const positional = ["out", "orientation.json", "High", "main.json", "main-decision.json"];
  for (const args of [
    ["only-one"],
    // An option is given once, ahead of the positional arguments.
    ["--held-back", "a.json", "--held-back", "b.json", ...positional],
    ["--outstanding", "a.json", "--held-back", "b.json", "--outstanding", "c.json", ...positional],
    [...positional, "--held-back", "a.json"],
  ]) {
    const result = spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8" });
    assert.equal(result.status, 2, args.join(" "));
    assert.match(result.stderr, /^usage: node workflows\/compose-review-publication/);
  }
});

test("the two options are read in either order", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "compose-review-publication-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const write = (name, value) => {
    const path = join(scratch, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const outstanding = ["--outstanding", write("outstanding.json", [{ path: "internal/legacy.go", line: 30 }])];
  const heldBack = ["--held-back", write("held-back.json", [{ path: "internal/legacy.go", line: 9 }])];
  const positional = [
    write("orientation.json", { source: { owner: "owner", repo: "repo" }, misconfigurations: [] }), "High",
    write("main.json", verdict([], { outOfScopeObservations: [
      observed("specialist-correctness", 1), observed("specialist-correctness", 2, { line: 30 }), observed("specialist-correctness", 3, { line: 31 }),
    ] })),
    write("main-decision.json", decision("clean", [])),
  ];
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(MINOS_|ENSEMBLE_)/.test(name)));
  for (const [index, options] of [[...outstanding, ...heldBack], [...heldBack, ...outstanding]].entries()) {
    const out = join(scratch, `out-${index}`);
    const result = spawnSync(process.execPath, [cliPath, ...options, out, ...positional], { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(join(out, "triage-entries.json"), "utf8")).map(({ line }) => line), [31]);
  }
});

// Read the producer's actual payload file, not an expected value rendered
// through the same presentation function as the code under test.
test("the publication composer writes anchor-normalised finding prose to its comments payload", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("citation", {
      title: "Invalid state at internal/review.go:99",
      explanation: "Compare internal/review.go:99 and cmd/minos/main.go:12 with internal/review.go:42.",
      proposingModel: undefined, verifyingModel: undefined,
    })]),
    mainDecision: decision("request-changes", [{ key: "citation", gating: true }]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(plan.posts[0].comments), [{
    path: "internal/review.go", line: 42,
    body: "**Blocking · High: Invalid state at internal/review.go**\n\n" +
      "Compare internal/review.go and cmd/minos/main.go with internal/review.go:42.",
  }], "the producer's comments file leaked model-written lines unrelated to its mechanical anchor");
});

test("a merged defect names a removed site as removed, beside the head's line of its path and number", (t) => {
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("head-line", { title: "Bounds check missing" })]),
    mainDecision: decision("request-changes", [{ key: "head-line", gating: true, defect: "bounds" }]),
    brief: verdict([finding("removed-line", { severity: "Medium", title: "Bounds check removed", removed: true, alsoAt: ["internal/other.go:5 (removed)", "internal/review.go:42"] })]),
    briefDecision: decision("request-changes", [{ key: "removed-line", gating: true, defect: "bounds", undergrade: "the check guarded user input" }]),
  });
  assert.equal(result.status, 0, result.stderr);
  const [comment] = readJson(plan.posts[0].comments);
  assert.equal(comment.line, 42);
  assert.equal(comment.removed, undefined);
  assert.match(comment.body, /Also at: `internal\/review\.go:42` \(removed\), `internal\/other\.go:5` \(removed\)\./);
  assert.deepEqual(readFindingSites(comment.body).alsoAt, ["internal/review.go:42 (removed)", "internal/other.go:5 (removed)"]);
});

test("a removed line and the head's line of its path and number are not one line to a blocking comment", (t) => {
  const { plan, readJson } = compose(t, {
    main: verdict([finding("a", { title: "Lost update" }), finding("b", { title: "Removed lock", removed: true })]),
    mainDecision: decision("request-changes", [{ key: "a", gating: true }, { key: "b", gating: true }]),
  });
  for (const comment of readJson(plan.posts[0].comments)) assert.doesNotMatch(comment.body, /See also on this line/);
});

test("unverified material gives way only at a place whose path, line and removed mark all agree", (t) => {
  const question = (id, overrides) => ({ ...finding(id, { path: "internal/legacy.go", ...overrides }), verdict: "unsettled" });
  const { result, plan, readJson } = compose(t, {
    main: verdict([finding("confirmed", { path: "internal/legacy.go", line: 5, severity: "Low" })], {
      unsettledFindings: [
        question("removed-beside-confirmed", { line: 5, removed: true }),
        question("removed-at-outstanding", { line: 9, removed: true }),
        question("removed-beside-outstanding-site", { line: 30, removed: true }),
      ],
      outOfScopeObservations: [
        observed("specialist-correctness", 1, { line: 9 }),
        observed("specialist-correctness", 2, { line: 30 }),
        observed("specialist-correctness", 3, { line: 11 }),
      ],
    }),
    mainDecision: decision("clean", [{ key: "confirmed", gating: false }]),
    outstanding: [{ path: "internal/legacy.go", line: 9, removed: true, alsoAt: ["internal/legacy.go:30", "internal/legacy.go:11 (removed)"] }],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(plan.triage.entries).filter((entry) => entry.kind !== "advisory-finding")
    .map(({ kind, line, removed }) => [kind, line, removed === true]), [
    ["unsettled-finding", 5, true],
    ["unsettled-finding", 30, true],
    ["out-of-scope-observation", 9, false],
    ["out-of-scope-observation", 11, false],
  ]);
});

test("a held-back entry holds back the entry of its own removed mark and no other", (t) => {
  const main = verdict([], {
    unsettledFindings: [{ ...finding("q", { path: "internal/legacy.go", line: 9, removed: true }), verdict: "unsettled" }],
    outOfScopeObservations: [observed("specialist-correctness", 1)],
  });
  const removed = compose(t, { main, mainDecision: decision("clean", []), heldBack: [{ path: "internal/legacy.go", line: 9, removed: true }] });
  assert.equal(removed.result.status, 0, removed.result.stderr);
  assert.deepEqual(removed.readJson(removed.plan.triage.entries).map(({ kind }) => kind), ["out-of-scope-observation"]);
  const headLine = compose(t, { main, mainDecision: decision("clean", []), heldBack: [{ path: "internal/legacy.go", line: 9 }] });
  assert.equal(headLine.result.status, 0, headLine.result.stderr);
  assert.deepEqual(headLine.readJson(headLine.plan.triage.entries).map(({ kind }) => kind), ["unsettled-finding"]);
  const unknown = compose(t, { main: verdict([], { outOfScopeObservations: [observed("specialist-correctness", 1)] }), mainDecision: decision("clean", []),
    heldBack: [{ path: "internal/legacy.go", line: 9, removed: true }] });
  assert.equal(unknown.result.status, 1);
  assert.match(unknown.result.stderr, /internal\/legacy\.go:9 \(removed\)/);
});

test("a label's removed line and the head's line of its number may differ on already-raised, in one decision or across two", (t) => {
  const old = finding("old", { severity: "Low", title: "Bounds check removed", removed: true });
  const fresh = finding("fresh", { severity: "Low", title: "Bounds check missing" });
  const oneDecision = compose(t, {
    main: verdict([old, fresh]),
    mainDecision: decision("clean", [
      { key: "old", gating: false, class: "already-raised", defect: "bounds" },
      { key: "fresh", gating: false, defect: "bounds" },
    ]),
  });
  assert.equal(oneDecision.result.status, 0, oneDecision.result.stderr);
  assert.equal(oneDecision.plan.alreadyRaised, 1);
  assert.deepEqual(oneDecision.readJson(oneDecision.plan.triage.entries).map(({ kind, line, removed }) => [kind, line, removed]),
    [["advisory-finding", 42, undefined]]);

  const twoDecisions = compose(t, {
    main: verdict([old]),
    mainDecision: decision("clean", [{ key: "old", gating: false, class: "already-raised", defect: "bounds" }]),
    brief: verdict([fresh]),
    briefDecision: decision("clean", [{ key: "fresh", gating: false, defect: "bounds" }]),
  });
  assert.equal(twoDecisions.result.status, 0, twoDecisions.result.stderr);
  assert.equal(twoDecisions.plan.alreadyRaised, 1);

  const sameSide = compose(t, {
    main: verdict([{ ...old, removed: false }]),
    mainDecision: decision("clean", [{ key: "old", gating: false, class: "already-raised", defect: "bounds" }]),
    brief: verdict([fresh]),
    briefDecision: decision("clean", [{ key: "fresh", gating: false, defect: "bounds" }]),
  });
  assert.equal(sameSide.result.status, 1);
});

test("last-round discoveries keep their diff side and never enter the blocking review", (t) => {
  const confirmed = [finding("block")];
  const { result, plan, readJson } = compose(t, {
    main: verdict(confirmed, { verificationObservations: [
      { ...OBSERVATION, path: confirmed[0].path, line: 42 },
      { ...OBSERVATION, path: confirmed[0].path, line: 42, removed: true },
    ] }),
    mainDecision: decision("request-changes", [{ key: "block", gating: true }]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(posts(plan), [{ review: "main", verdict: "request-changes" }]);
  assert.equal(readJson(plan.posts[0].comments).length, 1);
  assert.equal(plan.triage.observations, 1);
  const [entry] = readJson(plan.triage.entries);
  assert.equal(entry.kind, "verification-observation");
  assert.equal(entry.removed, true);
  assert.equal(entry.reviewTarget, "0981206c9876fed");
  assert.match(issueLogEntry(entry, "Minos"), /Unverified observation.*removed.*last round.*Nobody independently checked it/);
});
