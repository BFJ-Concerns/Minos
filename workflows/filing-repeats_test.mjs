import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { markedFilingEntry } from "./filing-destination.mjs";
import { issueLogEntry } from "./finding-presentation.mjs";
import { judgementArgs } from "./judgement-stage.mjs";
import { NOT_A_REPEAT, REPEATS_FILED, REPEATS_LISTED, repeats, stage } from "./judgements/filing-repeats.mjs";
import { HeadMoved } from "./run-endings.mjs";
import { settleFilingRepeats } from "./run-steps/settle-filing-repeats.mjs";
import { operationRoot } from "./temporary-directory-fixture.mjs";

const head = "2222222222222222222222222222222222222222";
const env = { MINOS_PROVISIONED_ENGINES: "claude" };
const reviewedRepository = "owner/repo";

function observation(line, overrides = {}) {
  return { title: `Leak noticed at line ${line}`, path: "internal/legacy.go", line, explanation: "The handle is never closed.", ...overrides };
}

function question(line, overrides = {}) {
  return {
    title: `Open question at line ${line}`, severity: "Medium", path: "internal/legacy.go", line,
    explanation: "A 404 may mean an empty stream.", outsideFact: "What the service answers for an empty stream.",
    wouldSettle: "The service's documentation.", ...overrides,
  };
}

const listed = (key, entry, kind = "out-of-scope-observation") => ({ key, kind, ...entry });

function input(overrides = {}) {
  return {
    head,
    repository: reviewedRepository,
    entries: [listed("entry-1", question(8), "unsettled-finding"), listed("entry-2", observation(9)), listed("entry-3", observation(40))],
    filedEntries: "- **Unverified: The legacy handle leaks** — `internal/legacy.go:5`.",
    ...overrides,
  };
}

function answered(key, outcome = NOT_A_REPEAT, overrides = {}) {
  return { key, outcome, listedKey: "", filedEntry: "", reason: "It resembles nothing on file or listed before it.", ...overrides };
}

const answer = (...entries) => ({ entries });

test("the prompt shows the repository, the head, the round's entries and what is on file as the stage is told them", () => {
  const args = judgementArgs(stage, input(), { env });

  assert.match(args.prompt, /The repository is `owner\/repo`/);
  assert.ok(args.prompt.includes(`checked out at the pull request's head, \`${head}\``));
  assert.ok(args.prompt.includes(JSON.stringify(input().entries, null, 2)));
  assert.ok(args.prompt.includes("<filed-entries>\n- **Unverified: The legacy handle leaks** — `internal/legacy.go:5`.\n</filed-entries>"));
  assert.doesNotMatch(args.prompt, /\{\{/);
  assert.equal(args.routing.engine, "claude");
});

test("the answer is one of three outcomes for each entry shown, every field required", () => {
  const { properties, required } = stage.answerSchema(input()).properties.entries.items;

  assert.deepEqual(required, ["key", "outcome", "listedKey", "filedEntry", "reason"]);
  assert.deepEqual(properties.key.enum, ["entry-1", "entry-2", "entry-3"]);
  assert.deepEqual(properties.outcome.enum, [NOT_A_REPEAT, REPEATS_FILED, REPEATS_LISTED]);
  assert.deepEqual(properties.listedKey.enum, ["", "entry-1", "entry-2", "entry-3"]);
});

test("an input missing what the stage is told is refused, naming the part", () => {
  assert.equal(stage.inputProblem(input()), null);
  for (const [overrides, problem] of [
    [{ head: "" }, /head must be a commit/],
    [{ repository: "repo" }, /repository must be an owner\/name/],
    [{ entries: [] }, /entries must be a non-empty list/],
    [{ entries: [listed("entry-1", observation(8)), listed("entry-1", observation(9))] }, /entries name entry-1 twice/],
    [{ entries: [listed("entry-1", observation(8), "advisory-finding")] }, /entry entry-1 is of no unverified kind/],
    [{ entries: [listed("entry-1", observation(8, { line: "8" }))] }, /entry-1 needs its path and line/],
    [{ entries: [listed("entry-1", observation(8, { explanation: undefined }))] }, /entry-1 needs its explanation/],
    [{ entries: [listed("entry-1", question(8))] }, /entry-1 is no unsettled finding and carries severity/],
    [{ entries: [listed("entry-1", question(8, { wouldSettle: 4 }), "unsettled-finding")] }, /entry-1 gives its wouldSettle as something other than text/],
    [{ filedEntries: " " }, /filedEntries must give the destination's text or say that it holds nothing/],
  ]) assert.match(stage.inputProblem(input(overrides)), problem);
  // A verifier may leave an unsettled finding without the fact it rests on.
  assert.equal(stage.inputProblem(input({ entries: [listed("entry-1", question(8, { outsideFact: undefined }), "unsettled-finding")] })), null);
});

test("an unsettled finding about removed code is shown with the target that numbers its line, and only then", () => {
  const removed = listed("entry-1", question(8, { removed: true, reviewTarget: "a".repeat(40) }), "unsettled-finding");
  assert.equal(stage.inputProblem(input({ entries: [removed] })), null);
  const discovery = listed("entry-1", observation(8, { removed: true, reviewTarget: "a".repeat(40) }), "verification-observation");
  assert.equal(stage.inputProblem(input({ entries: [discovery] })), null);
  assert.ok(judgementArgs(stage, input({ entries: [removed] }), { env }).prompt.includes(`"reviewTarget": "${"a".repeat(40)}"`));
  for (const [entry, problem] of [
    [{ ...removed, reviewTarget: undefined }, /reviewTarget exactly when its line was removed/],
    [{ ...removed, removed: undefined }, /reviewTarget exactly when its line was removed/],
    [{ ...removed, removed: false }, /marks its line removed as something other than true/],
    [listed("entry-1", observation(8, { removed: true, reviewTarget: "a".repeat(40) })), /out-of-scope entry entry-1 is marked removed/],
  ]) assert.match(stage.inputProblem(input({ entries: [entry] })), problem);
});

test("an answer names each entry once, with its own outcome's field and no other", () => {
  const filed = answered("entry-1", REPEATS_FILED, { filedEntry: "Unverified: The legacy handle leaks", reason: "Both describe the unclosed handle." });
  const afterFirst = answered("entry-2", REPEATS_LISTED, { listedKey: "entry-1", reason: "Both describe the unclosed handle." });
  const usable = answer(filed, afterFirst, answered("entry-3"));

  assert.equal(stage.answerProblem(usable, input()), null);
  assert.deepEqual(repeats(usable).map(({ key }) => key), ["entry-1", "entry-2"]);
  for (const [entries, problem] of [
    [[filed, filed, answered("entry-3")], /entry-1 is answered twice/],
    [[filed, afterFirst], /no answer for entry-3/],
    [[filed, afterFirst, answered("entry-3", NOT_A_REPEAT, { reason: " " })], /the reason for entry-3 is blank/],
    [[{ ...filed, filedEntry: " " }, afterFirst, answered("entry-3")], /entry-1 repeats a filed entry and quotes none/],
    [[{ ...filed, listedKey: "entry-1" }, afterFirst, answered("entry-3")], /entry-1 names a listed entry it is not said to repeat/],
    [[filed, { ...afterFirst, filedEntry: "The legacy handle leaks" }, answered("entry-3")], /entry-2 quotes a filed entry it is not said to repeat/],
    [[filed, { ...afterFirst, listedKey: "" }, answered("entry-3")], /entry-2 repeats a listed entry and names none/],
    [[filed, answered("entry-2"), answered("entry-3", NOT_A_REPEAT, { filedEntry: "The legacy handle leaks" })], /entry-3 quotes a filed entry/],
  ]) assert.match(stage.answerProblem(answer(...entries), input()), problem);
});

test("an entry repeats only one listed before it, so the first on a problem is never held back for a later one", () => {
  const repeating = (key, listedKey) => answered(key, REPEATS_LISTED, { listedKey, reason: "Both describe the unclosed handle." });

  assert.match(stage.answerProblem(answer(repeating("entry-1", "entry-2"), answered("entry-2"), answered("entry-3")), input()),
    /entry-1 repeats entry-2, which is not listed before it/);
  assert.match(stage.answerProblem(answer(answered("entry-1"), repeating("entry-2", "entry-2"), answered("entry-3")), input()),
    /entry-2 repeats entry-2, which is not listed before it/);
  assert.equal(stage.answerProblem(answer(answered("entry-1"), repeating("entry-2", "entry-1"), repeating("entry-3", "entry-2")), input()), null);
});

// A run as the step sees it, filing to the tracker `owner/issues` unless
// told otherwise: a forge that returns the open issues given, and a stage
// that answers as told.
function stepRun({ destination = { kind: "issue", repository: "owner/issues" }, rules = [destination], issues = [], answer: given, forge } = {}) {
  const asked = [];
  return {
    asked,
    run: {
      env: { MINOS_FILING_RULES: JSON.stringify(rules) },
      head,
      pullRequest: { owner: "owner", repository: "repo" },
      forge: forge ?? (async (command, ...args) => {
        assert.equal(command, "open-issues");
        assert.deepEqual(args, [destination.repository]);
        if (issues instanceof Error) throw issues;
        return issues;
      }),
      judge: async (judged, stageInput) => {
        assert.equal(judged, stage);
        assert.equal(stage.inputProblem(stageInput), null);
        asked.push(stageInput);
        if (given instanceof Error) throw given;
        const stageAnswer = typeof given === "function" ? given(stageInput) : given;
        assert.equal(stage.answerProblem(stageAnswer, stageInput), null);
        return stageAnswer;
      },
    },
  };
}

function verdict(overrides = {}) {
  return { status: "complete", confirmedFindings: [], unsettledFindings: [], outOfScopeObservations: [], ...overrides };
}

// An issue the tracker holds for an entry Minos filed, with its marker.
const attribution = "Filed by Minos from owner/repo#3, 2026-11-20";

function filedIssue(entry, repository = reviewedRepository) {
  return { title: entry.title, body: `${markedFilingEntry(entry, attribution, repository)}\n`, filed: true };
}

const settle = (run, settled) => settleFilingRepeats(run, { outstanding: [], ...settled });

test("a problem on file at a line that has since moved, named a line apart by two legs, is held back and another problem is not", async () => {
  // The entry on file names line 5. Three lines were put above the defect,
  // and this round's legs name it at lines 8 and 9.
  const onFile = { kind: "out-of-scope-observation", ...observation(5, { title: "The legacy handle leaks" }) };
  const { run, asked } = stepRun({
    issues: [filedIssue(onFile)],
    answer: answer(
      answered("entry-1", REPEATS_FILED, { filedEntry: "The legacy handle leaks", reason: "Both describe the handle left open on the error path; the lines above it moved." }),
      answered("entry-2", REPEATS_LISTED, { listedKey: "entry-1", reason: "It cites the call the first entry's line makes." }),
      answered("entry-3", NOT_A_REPEAT, { reason: "It concerns the retry loop, which no other entry describes." }),
    ),
  });

  const settled = await settle(run, {
    review: verdict({ outOfScopeObservations: [observation(8)] }),
    briefReview: verdict({ outOfScopeObservations: [observation(9), observation(40, { title: "The retry loop never backs off" })] }),
  });

  assert.equal(asked.length, 1);
  assert.equal(asked[0].head, head);
  assert.equal(asked[0].repository, reviewedRepository);
  assert.deepEqual(asked[0].entries.map(({ key, kind, line }) => [key, kind, line]), [
    ["entry-1", "out-of-scope-observation", 8], ["entry-2", "out-of-scope-observation", 9], ["entry-3", "out-of-scope-observation", 40],
  ]);
  assert.ok(asked[0].filedEntries.startsWith(`The legacy handle leaks\n\n${issueLogEntry(onFile, attribution)}`), asked[0].filedEntries);
  assert.deepEqual(settled.filingRepeats.heldBack, [{ path: "internal/legacy.go", line: 8 }, { path: "internal/legacy.go", line: 9 }]);
  assert.deepEqual(settled.filingRepeats.judged, [
    { path: "internal/legacy.go", line: 8, title: "Leak noticed at line 8", outcome: REPEATS_FILED, filedEntry: "The legacy handle leaks",
      reason: "Both describe the handle left open on the error path; the lines above it moved." },
    { path: "internal/legacy.go", line: 9, title: "Leak noticed at line 9", outcome: REPEATS_LISTED, listedAt: "internal/legacy.go:8",
      reason: "It cites the call the first entry's line makes." },
    { path: "internal/legacy.go", line: 40, title: "The retry loop never backs off", outcome: NOT_A_REPEAT,
      reason: "It concerns the retry loop, which no other entry describes." },
  ]);
  assert.equal(settled.filingRepeats.problem, undefined);
});

test("a repeat retains the removed mark on both of the listed entries it names", async () => {
  const { run } = stepRun({
    answer: answer(answered("entry-1"), answered("entry-2", REPEATS_LISTED, { listedKey: "entry-1" })),
  });
  const unsettledFindings = [8, 9].map((line) => question(line, { removed: true }));
  const settled = await settle(run, {
    review: verdict({ unsettledFindings, reviewed: { target: head } }),
  });

  assert.deepEqual(settled.filingRepeats.heldBack, [{ path: "internal/legacy.go", line: 9, removed: true }]);
  assert.equal(settled.filingRepeats.judged[1].removed, true);
  assert.equal(settled.filingRepeats.judged[1].listedAt, "internal/legacy.go:8 (removed)");
});

test("the stage is shown the round's entries in filing order, unsettled findings first, with what each carries", async () => {
  const { run, asked } = stepRun({ answer: ({ entries }) => answer(...entries.map(({ key }) => answered(key))) });

  const settled = await settle(run, {
    review: verdict({ outOfScopeObservations: [observation(9)] }),
    briefReview: verdict({ unsettledFindings: [{ id: "u", source: "logic", verdict: "unsettled", ...question(30) }] }),
  });

  assert.deepEqual(asked[0].entries, [
    { key: "entry-1", kind: "unsettled-finding", ...question(30) },
    { key: "entry-2", kind: "out-of-scope-observation", ...observation(9) },
  ]);
  assert.equal(asked[0].filedEntries, "The filing destination holds nothing.");
  assert.deepEqual(settled.filingRepeats.heldBack, []);
  assert.equal(settled.filingRepeats.judged.length, 2);
});

test("the stage is asked nothing where place already tells every repeat or nothing could be repeated", async () => {
  const review = verdict({ outOfScopeObservations: [observation(9)] });
  const cases = [
    ["no review ran", {}, {}],
    ["the round has no unverified material", {}, { review: verdict() }],
    ["a pull-request-comment destination files no unverified material", { destination: { kind: "pull-request-comment" } }, { review }],
    ["a destination of the none kind files nothing", { destination: { kind: "none" } }, { review }],
    ["nothing is on file and the round has one entry", {}, { review }],
    ["the one entry stands where an entry on file stands", { issues: [filedIssue({ kind: "advisory-finding", ...observation(9), severity: "Low" })] }, { review }],
    ["the one entry stands where a confirmed finding stands", { issues: [filedIssue({ kind: "out-of-scope-observation", ...observation(70) })] },
      { review: verdict({ confirmedFindings: [{ path: "internal/legacy.go", line: 9 }], outOfScopeObservations: [observation(9)] }) }],
    ["the one entry stands where an earlier blocking finding still stands", { issues: [filedIssue({ kind: "out-of-scope-observation", ...observation(70) })] },
      { review, outstanding: [{ path: "internal/other.go", line: 3, alsoAt: ["internal/legacy.go:9"] }] }],
  ];
  for (const [label, fixture, settled] of cases) {
    const { run, asked } = stepRun({ ...fixture, forge: ["file", "issue"].includes(fixture.destination?.kind ?? "issue") ? undefined : async () => assert.fail(`${label}: the destination was read`) });
    assert.equal(await settle(run, settled), undefined, label);
    assert.equal(asked.length, 0, label);
  }
});

test("an entry at a place the destination holds is not put to the stage, and an entry about another repository holds no place", async () => {
  const { run, asked } = stepRun({
    issues: [
      filedIssue({ kind: "out-of-scope-observation", ...observation(9) }),
      filedIssue({ kind: "out-of-scope-observation", ...observation(12) }, "owner/other"),
    ],
    answer: ({ entries }) => answer(...entries.map(({ key }) => answered(key))),
  });

  const settled = await settle(run, { review: verdict({ outOfScopeObservations: [observation(9), observation(12)] }) });

  assert.deepEqual(asked[0].entries.map(({ line }) => line), [12]);
  assert.deepEqual(settled.filingRepeats.heldBack, []);
});

test("an issue someone wrote by hand is on file: one entry is put to the stage against it, and a copied marker holds no place", async () => {
  const copied = filedIssue({ kind: "out-of-scope-observation", ...observation(9) });
  const { run, asked } = stepRun({
    issues: [
      { title: "Legacy handle is never closed", body: "Seen while debugging the importer.", filed: false },
      { title: "Notes", body: "", filed: false },
      // Someone's own issue quoting a marker for the entry's place.
      { ...copied, title: "Quoting Minos", filed: false },
    ],
    answer: answer(answered("entry-1", REPEATS_FILED, { filedEntry: "Legacy handle is never closed", reason: "Both describe the handle left open." })),
  });

  const settled = await settle(run, { review: verdict({ outOfScopeObservations: [observation(9)] }) });

  assert.deepEqual(asked[0].entries.map(({ line }) => line), [9]);
  assert.equal(asked[0].filedEntries,
    `Legacy handle is never closed\n\nSeen while debugging the importer.\n\nNotes\n\nQuoting Minos\n\n${copied.body.trim()}`);
  assert.deepEqual(settled.filingRepeats.heldBack, [{ path: "internal/legacy.go", line: 9 }]);
});

test("a destination that cannot be read holds back every unverified entry of the round, unjudged", async () => {
  const review = verdict({ unsettledFindings: [question(8)], outOfScopeObservations: [observation(9)] });
  for (const issues of [new Error("issue tracker unavailable"), null, [{ title: "No body", filed: false }], [{ title: "Not said whose", body: "" }]]) {
    const { run, asked } = stepRun({ issues });
    const settled = await settle(run, { review });

    assert.equal(asked.length, 0);
    assert.deepEqual(settled.filingRepeats, {
      heldBack: [{ path: "internal/legacy.go", line: 8 }, { path: "internal/legacy.go", line: 9 }],
      judged: [],
      problem: "What the filing destination holds could not be read.",
      unjudged: 2,
    });
  }
});

test("a stage with no usable answer holds back every unverified entry of the round and says why", async () => {
  const review = verdict({ outOfScopeObservations: [observation(8), observation(9)] });
  const { run } = stepRun({ answer: new Error("stage filing-repeats gave an unusable answer: no answer for entry-2") });

  const settled = await settle(run, { review });

  assert.deepEqual(settled.filingRepeats.heldBack.map(({ line }) => line), [8, 9]);
  assert.deepEqual(settled.filingRepeats.judged, []);
  assert.equal(settled.filingRepeats.problem,
    "The filing-repeats stage gave no usable answer: stage filing-repeats gave an unusable answer: no answer for entry-2");
});

test("an answer that finds a repeat on file where nothing is on file is no usable answer", async () => {
  const review = verdict({ outOfScopeObservations: [observation(8), observation(9)] });
  const { run } = stepRun({ answer: answer(
    answered("entry-1", REPEATS_FILED, { filedEntry: "The legacy handle leaks", reason: "Both describe the unclosed handle." }),
    answered("entry-2"),
  ) });

  const settled = await settle(run, { review });

  assert.deepEqual(settled.filingRepeats.heldBack.map(({ line }) => line), [8, 9]);
  assert.deepEqual(settled.filingRepeats.judged, []);
  assert.match(settled.filingRepeats.problem, /a repeat of one on file where the destination holds nothing/);
});

test("a supervisor stop or a moved head during the judgement ends the run", async () => {
  const review = verdict({ outOfScopeObservations: [observation(8), observation(9)] });
  const stopped = Object.assign(new Error("the supervisor stopped the stage"), { stoppedBySupervisor: true });
  for (const failure of [stopped, new HeadMoved("3".repeat(40))]) {
    const { run } = stepRun({ answer: failure });
    await assert.rejects(settle(run, { review }), failure);
  }
});

test("a round with unverified material and no settlement of earlier findings is refused", async () => {
  const { run } = stepRun();
  await assert.rejects(settleFilingRepeats(run, { review: verdict({ outOfScopeObservations: [observation(9)] }) }),
    /earlier findings have no settlement result/);
});

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();
}

test("a file destination is read on its default branch, people's own lines included", async (t) => {
  const root = operationRoot(t, "minos-filing-repeats-");
  const repository = join(root, "repository");
  mkdirSync(repository);
  git(repository, "init", "-qb", "default");
  const onFile = { kind: "out-of-scope-observation", ...observation(5, { title: "The legacy handle leaks" }) };
  const text = `# Issues\n\n- The retry loop never backs off (noted by hand).\n\n${markedFilingEntry(onFile, attribution, reviewedRepository)}\n`;
  writeFileSync(join(repository, "ISSUES.md"), text);
  git(repository, "add", ".");
  git(repository, "commit", "-qm", "Issues");
  const destination = { kind: "file", path: "ISSUES.md" };
  const forge = async (command, ...args) => {
    assert.deepEqual(args, ["owner", "repo"]);
    return {
      "repository-metadata": { clone_url: repository, default_branch: "default" },
      "clone-credential": { username: "fixture", password: "fixture" },
    }[command];
  };
  const { run, asked } = stepRun({
    destination, forge,
    answer: answer(answered("entry-1", REPEATS_FILED, { filedEntry: "The retry loop never backs off (noted by hand).", reason: "Both describe the retry loop's missing back-off." })),
  });
  Object.assign(run, { runDir: root, env: { ...process.env, ...run.env } });

  const settled = await settle(run, { review: verdict({ outOfScopeObservations: [observation(5), observation(40, { title: "Retries are immediate" })] }) });

  assert.equal(asked[0].filedEntries, text.trim());
  assert.deepEqual(asked[0].entries.map(({ line }) => line), [40]);
  assert.deepEqual(settled.filingRepeats.heldBack, [{ path: "internal/legacy.go", line: 40 }]);

  const missing = stepRun({ destination: { kind: "file", path: "MISSING.md" }, forge });
  Object.assign(missing.run, { runDir: root, env: { ...process.env, ...missing.run.env } });
  assert.equal(await settle(missing.run, { review: verdict({ outOfScopeObservations: [observation(40)] }) }), undefined);
  assert.equal(missing.asked.length, 0);
});

test("each destination the rules send unverified entries to is judged on its own, and one that cannot be read holds back only its own", async () => {
  const docs = (line) => observation(line, { path: `docs/page-${line}.md`, title: `Stale page ${line}` });
  const review = verdict({ outOfScopeObservations: [observation(8), docs(3), docs(4), observation(5, { path: "pkg/x.go" })] });
  const onFile = filedIssue({ kind: "out-of-scope-observation", ...observation(40, { title: "Another leak" }) });
  const { run, asked } = stepRun({
    rules: [
      { match: ["docs/**"], kind: "issue", repository: "owner/docs" },
      { match: ["internal/**"], kind: "issue", repository: "owner/issues" },
      { kind: "pull-request-comment" },
    ],
    forge: async (command, repository) => {
      assert.equal(command, "open-issues");
      if (repository === "owner/docs") throw new Error("tracker unavailable");
      assert.equal(repository, "owner/issues");
      return [onFile];
    },
    answer: answer(answered("entry-1")),
  });

  const settled = await settle(run, { review });

  // Only the internal/ entry is put to the stage, against its own tracker;
  // the pkg/ entry goes to the pull request, which takes no unverified
  // material, and is neither judged nor held back here.
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].entries.map(({ path, line }) => `${path}:${line}`), ["internal/legacy.go:8"]);
  assert.equal(asked[0].filedEntries, `${onFile.title}\n\n${onFile.body.trim()}`);
  assert.deepEqual(settled.filingRepeats, {
    heldBack: [{ path: "docs/page-3.md", line: 3 }, { path: "docs/page-4.md", line: 4 }],
    judged: [{ path: "internal/legacy.go", line: 8, title: "Leak noticed at line 8", outcome: NOT_A_REPEAT, reason: "It resembles nothing on file or listed before it." }],
    problem: "What issues on owner/docs holds could not be read.",
    unjudged: 2,
  });
});
