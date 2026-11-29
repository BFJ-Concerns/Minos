import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { stage as earlierFindingsStage } from "./judgements/earlier-findings.mjs";
import { FULL, stage as pushInspectionStage } from "./judgements/push-inspection.mjs";
import { stage as verdictClassificationStage } from "./judgements/verdict-classification.mjs";
import { classify } from "./run-steps/classify.mjs";
import { inspectPush } from "./run-steps/inspect-push.mjs";
import { settleEarlierFindings } from "./run-steps/settle-earlier-findings.mjs";
import { operationRoot } from "./temporary-directory-fixture.mjs";

// Three stages are shown the blocking findings Minos raised on earlier
// heads: push inspection, the earlier-findings settlement and verdict
// classification. A finding on a removed line is numbered at the merge
// base of the target its review recorded and the head it was raised on.
// Each step resolves that commit in the run's clone, and where the clone
// cannot, hands the stage the commit to work it out from. These tests
// drive the three steps over one clone and read what each stage is given.

const unknownTarget = "5".repeat(40);

function fixtureRun(t) {
  const root = operationRoot(t, "minos-removed-earlier-");
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" }).trim();
  const commit = (file, message) => {
    writeFileSync(join(workspace, file), `${message}\n`);
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  writeFileSync(join(workspace, "README.md"), "A library.\n");
  const base = commit("a.txt", "base");
  const target = commit("b.txt", "target moves on");
  git("checkout", "-q", "-b", "change", base);
  const raisedOn = commit("c.txt", "the head the findings were raised on");
  const head = commit("d.txt", "the head under review");

  const record = (recordedTarget) => `**Minos: changes need attention.**\n\n<!-- Minos: head=${raisedOn} target=${recordedTarget} -->`;
  const reviews = [
    { id: 7, user: "minos", commit_id: raisedOn, submitted_at: "2026-11-20T10:00:00Z", body: record(target) },
    { id: 8, user: "minos", commit_id: raisedOn, submitted_at: "2026-11-20T11:00:00Z", body: record(unknownTarget) },
  ];
  const thread = (path, reviewId, title) => ({ path, line: 7, removed: true, resolved: false, comments: [
    { user: "minos", body: `**Blocking · High: ${title}**`, commit_id: raisedOn, review_id: reviewId }] });
  const threads = [thread("src/numbered.go", 7, "Check deleted"), thread("src/unnumbered.go", 8, "Guard deleted")];

  const orientation = join(root, "orientation.json");
  writeFileSync(orientation, JSON.stringify({
    repository: workspace, head,
    guidance: [{ source: { path: "README.md" }, location: join(workspace, "README.md"), origin: "checked-in" }],
    misconfigurations: [],
  }));
  const asked = new Map();
  const answers = new Map([
    [pushInspectionStage, { outcome: FULL, reason: "Review the whole change." }],
    [earlierFindingsStage, { findings: [
      { key: "thread-1", outcome: "stands", standsAt: ["src/numbered.go:7 (removed)"], reason: "The check is still gone." },
      { key: "thread-2", outcome: "stands", standsAt: ["src/unnumbered.go:7 (removed)"], reason: "The guard is still gone." },
    ] }],
  ]);
  const run = {
    env: { MINOS_PUSH_INSPECTION_OUTCOMES: JSON.stringify([FULL]), MINOS_REVIEW_THRESHOLD: "High", MINOS_FILING_DESTINATION: '{"kind":"none"}' },
    head, target, workspace, orientation, runDir: root,
    forge: async (command) => ({
      snapshot: { head_sha: head, authenticated_user: "minos", author: "alice", reviews },
      threads,
      comments: [],
      earlier: { outcome: "none" },
    })[command],
    judge: async (judged, given) => {
      asked.set(judged, given);
      if (!answers.has(judged)) throw new Error("the fixture answers no classification");
      return answers.get(judged);
    },
  };
  return { run, asked, base };
}

const placesShown = (findings) => findings.map(({ path, line, removed, numberedAt, numberedAtMergeBaseOf }) =>
  ({ path, line, removed, numberedAt, numberedAtMergeBaseOf }));

test("each stage shown earlier findings is handed a removed line's numbering, resolved in the clone or left to the stage", async (t) => {
  const { run, asked, base } = fixtureRun(t);
  const expected = [
    { path: "src/numbered.go", line: 7, removed: true, numberedAt: base, numberedAtMergeBaseOf: undefined },
    { path: "src/unnumbered.go", line: 7, removed: true, numberedAt: undefined, numberedAtMergeBaseOf: unknownTarget },
  ];

  await inspectPush(run);
  const inspected = asked.get(pushInspectionStage);
  assert.equal(pushInspectionStage.inputProblem(inspected), null);
  assert.deepEqual(placesShown(inspected.earlierFindings), expected);

  const settled = await settleEarlierFindings(run);
  const settling = asked.get(earlierFindingsStage);
  assert.equal(earlierFindingsStage.inputProblem(settling), null);
  assert.deepEqual(placesShown(settling.findings), expected);
  assert.deepEqual(settled.outstanding.map(({ path, line, removed }) => [path, line, removed]),
    [["src/numbered.go", 7, true], ["src/unnumbered.go", 7, true]]);

  const review = { status: "complete", confirmedFindings: [{
    id: "logic-1", severity: "Medium", confidence: 80, verifierConfidence: 90, path: "src/parse.go", line: 12,
    title: "Trailing input is accepted", explanation: "The parser stops at the first token.", verification: "Confirmed.", source: "logic",
  }] };
  await assert.rejects(classify(run, { review }), /answers no classification/);
  const classifying = asked.get(verdictClassificationStage);
  assert.equal(verdictClassificationStage.inputProblem(classifying), null);
  assert.deepEqual(placesShown(classifying.earlierFindings), expected);
});
