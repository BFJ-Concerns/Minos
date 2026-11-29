import "./isolate-from-live-run.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  findingComment,
  issueLogEntry,
  readEntrySites,
  readFindingOpening,
  readFindingSites,
  reviewBody,
} from "./finding-presentation.mjs";
import { outputSettings } from "./publication-layout.mjs";

// Output settings naming a templates directory that holds `templates`, a
// file name for each text, with `toggles` beside it.
function ownTemplates(t, templates, toggles = {}) {
  const directory = mkdtempSync(join(tmpdir(), "minos-templates-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(templates)) writeFileSync(join(directory, name), text);
  return outputSettings({ MINOS_OUTPUT: JSON.stringify({ templates: directory, ...toggles }) });
}

// The presentation module is the single authority for review and triage
// text. These tests pin the author-facing contract: a payload carries the
// finding — whether it blocks, its severity, title, explanation, location —
// and none of the run's internals.

const confirmed = {
  id: "specialist-2-gpt:1",
  source: "Does the change handle concurrent writers safely?",
  title: "Lost update on concurrent write",
  explanation: "Two writers read the same revision and the later write wins silently.",
  severity: "High",
  confidence: 62,
  verifierConfidence: 55,
  combinedConfidence: 58,
  path: "internal/store.go",
  line: 41,
  verifyLabel: "verify-1-claude",
  proposingModel: { pinnedModel: "gpt-6.1-sol", resolvedModel: "gpt-6.1-sol-served" },
  verifyingModel: { pinnedModel: "claude-opus-5-5", resolvedModel: "claude-opus-5-5" },
};

const LEAKS = ["Does the change handle", "62", "55", "onfidence", "specialist-2-gpt", "verify-1-claude"];

test("a blocking finding comment leads with its disposition and severity, then one quiet provenance line", () => {
  const comment = findingComment(confirmed, { key: confirmed.id, gating: true });
  assert.equal(comment.path, "internal/store.go");
  assert.equal(comment.line, 41);
  assert.equal(
    comment.body,
    "**Blocking · High: Lost update on concurrent write**\n\n" +
      "Two writers read the same revision and the later write wins silently.\n\n" +
      "Proposed by `gpt-6.1-sol-served` (pinned `gpt-6.1-sol`); verified by `claude-opus-5-5`.",
  );
  // The exact-body assertion above is the contract; these name the leaks
  // it exists to prevent, so a loosened rendering fails with the leak's
  // own name.
  for (const leaked of LEAKS) assert.ok(!comment.body.includes(leaked), `payload leaked ${leaked}`);
});

test("a finding with no gating disposition renders as advisory, and no model evidence means no provenance line", () => {
  const comment = findingComment({
    title: "Lost update on concurrent write",
    explanation: "Two writers read the same revision and the later write wins silently.",
    severity: "Low",
    path: "internal/store.go",
    line: 41,
  });
  assert.equal(
    comment.body,
    "**Advisory · Low: Lost update on concurrent write**\n\n" +
      "Two writers read the same revision and the later write wins silently.",
  );
  const declassified = findingComment(confirmed, { key: confirmed.id, gating: false, class: "speculative-hardening" });
  assert.match(declassified.body, /^\*\*Advisory · High: /);
});

test("a comment renders duplicate-source attribution and neighbouring-finding references", () => {
  const comment = findingComment(
    {
      ...confirmed,
      proposingModel: undefined,
      verifyingModel: undefined,
      alsoRaisedBy: ["Money safety"],
      crossReferences: ["Rounding drops the remainder"],
    },
    { key: confirmed.id, gating: true },
  );
  assert.equal(
    comment.body,
    "**Blocking · High: Lost update on concurrent write**\n\n" +
      "Two writers read the same revision and the later write wins silently.\n\n" +
      "Also raised by: Money safety.\n\n" +
      'See also on this line: "Rounding drops the remainder".',
  );
});

test("a finding about a range carries its end line, a single-line finding does not", () => {
  const range = findingComment({
    title: "Duplicated decision",
    explanation: "The three branches repeat one decision.",
    severity: "Medium",
    path: "internal/store.go",
    line: 41,
    endLine: 44,
  });
  assert.equal(range.line, 41);
  assert.equal(range.end_line, 44);

  const single = findingComment({
    title: "Lost update",
    explanation: "The later write wins silently.",
    severity: "High",
    path: "internal/store.go",
    line: 41,
  });
  assert.ok(!("end_line" in single), "a single-line finding invented a range");
});

test("a finding about removed code says so on its comment, with the target its line is numbered against", () => {
  const removed = { title: "Guard deleted", explanation: "Nothing checks the size now.", severity: "High", path: "internal/store.go", line: 41, removed: true };
  const comment = findingComment(removed, null, { reviewTarget: "0981206c9876fed" });
  assert.equal(comment.removed, true);
  assert.equal(comment.review_target, "0981206c9876fed");
  assert.throws(() => findingComment(removed), /no reviewed target/);
  const kept = findingComment({ ...removed, removed: false }, null, { reviewTarget: "0981206c9876fed" });
  assert.ok(!("removed" in kept) && !("review_target" in kept), "a head-line finding was marked as removed code");
});

test("a filed entry about removed code says its line is a removed one and which target it is numbered against", () => {
  const base = { title: "Guard deleted", explanation: "Nothing checks the size now.", severity: "Medium", path: "src/check.go", line: 19 };
  const note = /\(`src\/check\.go:19`, a line the change removed, numbered as at the merge base of 0981206c9876 and the head\)/;
  for (const kind of ["advisory-finding", "safeguard-request", "unsettled-finding"]) {
    const removed = issueLogEntry({ ...base, kind, removed: true, reviewTarget: "0981206c9876fed" }, "Filed by Minos");
    assert.match(removed, note, kind);
    assert.doesNotMatch(issueLogEntry({ ...base, kind }, "Filed by Minos"), /removed/, kind);
    assert.throws(() => issueLogEntry({ ...base, kind, removed: true }, "Filed by Minos"), /no reviewed target/, kind);
  }
  const merged = issueLogEntry({ ...base, kind: "advisory-finding", removed: true, reviewTarget: "0981206c9876fed", alsoAt: ["src/other.go:4"] }, "Filed by Minos");
  assert.deepEqual(readEntrySites(merged, "src/check.go:19"), ["src/other.go:4"]);
});

const reviewed = { head: "2c518981234abcd", target: "0981206c9876fed", occasion: null };

test("a blocking review body states what blocks and which head the review covers", () => {
  const findings = [
    { id: "a", title: "Lost update", severity: "High", path: "internal/store.go", line: 41 },
    { id: "c", title: "Remainder dropped", severity: "Critical", path: "internal/review.go", line: 60 },
  ];
  assert.equal(
    reviewBody({ reviewed, findings }),
    "**Changes need attention.**\n" +
      "\n" +
      "Reviewed head `2c51898` against target `0981206`.\n" +
      "2 blocking findings (1 Critical, 1 High) in `internal/review.go`, `internal/store.go`, each anchored inline where the diff allows; they must be resolved before this review approves.\n" +
      "\n" +
      "This review applies to head `2c51898`.",
  );
});

test("the review body names the briefs applied", () => {
  const findings = [{ id: "x", title: "Float in money path", severity: "High", path: "pkg/money.go", line: 3 }];
  const body = reviewBody({
    reviewed,
    findings,
    briefsRan: [".review/money-safety.md"],
  });
  assert.match(body, /^\*\*Changes need attention\.\*\*\n/);
  assert.doesNotMatch(body, /Minos:/);
  assert.match(body, /\nBriefs applied: `\.review\/money-safety\.md`\.\n/);
  assert.match(body, /1 blocking finding \(1 High\) in `pkg\/money\.go`/);
  assert.doesNotMatch(body, /approved/);
});

test("a repository's review-body template lays the body out, and a toggle leaves the briefs out", (t) => {
  const findings = [{ id: "x", title: "Float in money path", severity: "High", path: "pkg/money.go", line: 3 }];
  const facts = { reviewed, findings, briefsRan: [".review/money-safety.md"] };
  const problems = [];
  const body = reviewBody(facts, { settings: ownTemplates(t, { "review-body.md": "Our review.\n\n{{findings}}\n\n{{briefs}}\n" }), problems });
  assert.equal(body, "Our review.\n\n1 blocking finding (1 High) in `pkg/money.go`, each anchored inline where the diff allows; it must be resolved before this review approves.\n\nBriefs applied: `.review/money-safety.md`.");
  assert.deepEqual(problems, []);
  assert.doesNotMatch(reviewBody(facts, { settings: ownTemplates(t, {}, { "review-briefs": false }) }), /Briefs applied/);
});

test("a review-body template with no visible findings slot gives way to the shipped one", (t) => {
  const findings = [{ id: "x", title: "Float in money path", severity: "High", path: "pkg/money.go", line: 3 }];
  const facts = { reviewed, findings };
  for (const template of ["{{headline}}\n", "{{headline}}\n\n<!-- {{findings}} -->\n"]) {
    const problems = [];
    const body = reviewBody(facts, { settings: ownTemplates(t, { "review-body.md": template }), problems });
    assert.equal(body, reviewBody(facts, { settings: outputSettings({}) }));
    assert.deepEqual(problems, ["The review body was laid out by the shipped template: the repository's review-body template was not used: it must place findings outside HTML comments."]);
  }
});

test("a review-body template with a visible and a commented findings slot keeps its layout", (t) => {
  const facts = { reviewed, findings: [confirmed] };
  const template = "Our review.\n\n<!-- {{findings}} -->\n\n{{findings}}\n";
  const settings = ownTemplates(t, { "review-body.md": template });
  const problems = [];
  const body = reviewBody(facts, { settings, problems });
  assert.match(body, /^Our review\.\n\n<!-- 1 blocking finding .* -->\n\n1 blocking finding /);
  assert.deepEqual(problems, []);
});

test("an unclosed HTML comment after the findings slot gives way to the shipped review body", (t) => {
  const facts = { reviewed, findings: [confirmed] };
  const template = "Our review.\n\n<!-- A closed comment -->\n\n{{findings}}\n\n<!-- An unclosed comment\n";
  const settings = ownTemplates(t, { "review-body.md": template });
  const problems = [];
  assert.equal(reviewBody(facts, { settings, problems }), reviewBody(facts, { settings: outputSettings({}) }));
  assert.deepEqual(problems, ["The review body was laid out by the shipped template: the repository's review-body template was not used: it has an unclosed HTML comment."]);
});

test("a finding-comment template restyles what follows the opening line and never moves that line", (t) => {
  const finding = { ...confirmed, alsoAt: ["internal/other.go:9"] };
  const problems = [];
  const comment = findingComment(finding, { gating: true }, {
    settings: ownTemplates(t, { "finding-comment.md": "> {{explanation}}\n\n{{attribution}}\n\n_{{also-at}}_\n" }), problems,
  });
  assert.equal(comment.body,
    "**Blocking · High: Lost update on concurrent write**\n\n" +
    "> Two writers read the same revision and the later write wins silently.\n\n" +
    "Proposed by `gpt-6.1-sol-served` (pinned `gpt-6.1-sol`); verified by `claude-opus-5-5`.\n\n" +
    "_Also at: `internal/other.go:9`._");
  assert.deepEqual(problems, []);
  assert.deepEqual(readFindingOpening(comment.body), { blocking: true, title: "Lost update on concurrent write" });
  assert.deepEqual(readFindingSites(comment.body), { alsoAt: ["internal/other.go:9"] });
});

test("a published finding's other sites are read back from its Also at line", () => {
  assert.deepEqual(readFindingSites("**Blocking · High: Leak**\n\nWhy.\n\nAlso at: `b.go:20`, `dir/c.go:3`."), { alsoAt: ["b.go:20", "dir/c.go:3"] });
  assert.deepEqual(readFindingSites("**Blocking · High: Leak**\n\nWhy."), {});
});

test("no finding-comment template drops a finding's explanation or its models", (t) => {
  for (const template of [
    "{{attribution}}\n",
    "{{explanation}}\n",
    "{{explanation}} {{attribution}} {{verdict}}",
    "<!-- {{explanation}} -->\n\n{{attribution}}",
  ]) {
    const problems = [];
    const comment = findingComment(confirmed, { gating: true }, { settings: ownTemplates(t, { "finding-comment.md": template }), problems });
    assert.equal(comment.body, findingComment(confirmed, { gating: true }, { settings: outputSettings({}) }).body, template);
    assert.equal(problems.length, 1, template);
  }
});

test("a finding-comment template must show the other sites of a merged finding", (t) => {
  const disposition = { gating: true };
  const finding = { ...confirmed, alsoAt: ["internal/other.go:9"] };
  const template = "> {{explanation}}\n\n{{attribution}}\n";
  const expected = findingComment(finding, disposition, { settings: outputSettings({}) }).body;
  assert.match(expected, /Also at: `internal\/other\.go:9`\./);

  for (const layout of [template, template + "\n<!-- {{also-at}} -->\n"]) {
    const settings = ownTemplates(t, { "finding-comment.md": layout });
    const problems = [];
    assert.equal(findingComment(finding, disposition, { settings, problems }).body, expected);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /it must place also-at/);
  }

  const settings = ownTemplates(t, { "finding-comment.md": template });
  const problems = [];
  const singleSite = findingComment(confirmed, disposition, { settings, problems }).body;
  assert.match(singleSite, /\n> Two writers/);
  assert.deepEqual(problems, []);
});

test("a repository's template that makes a review or a finding comment too long for the forge gives way to the shipped one", (t) => {
  const findings = [{ ...confirmed }];
  const settings = ownTemplates(t, {
    "review-body.md": `${"x".repeat(66_000)}\n\n{{findings}}\n`,
    "finding-comment.md": `${"x".repeat(66_000)}\n\n{{explanation}}\n\n{{attribution}}\n`,
  });
  const problems = [];
  const body = reviewBody({ reviewed, findings }, { settings, problems });
  const comment = findingComment(confirmed, { gating: true }, { settings, problems });
  assert.equal(body, reviewBody({ reviewed, findings }, { settings: outputSettings({}) }));
  assert.equal(comment.body, findingComment(confirmed, { gating: true }, { settings: outputSettings({}) }).body);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^The review body was laid out by the shipped template: the repository's review-body template made it longer than 62000 characters\.$/);
  assert.match(problems[1], /^The finding comment was laid out by the shipped template: the repository's finding-comment template made it longer than \d+ characters\.$/);
});

test("a review-body template is held to the room left with every finding comment folded below it", (t) => {
  const finding = { ...confirmed, explanation: "e".repeat(7_000) };
  const comments = [findingComment(finding, { gating: true }, { settings: outputSettings({}) })];
  const settings = ownTemplates(t, { "review-body.md": `${"x".repeat(59_000)}\n\n{{findings}}\n` });
  const problems = [];
  const body = reviewBody({ reviewed, findings: [finding] }, { settings, problems, comments });
  assert.equal(body, reviewBody({ reviewed, findings: [finding] }, { settings: outputSettings({}) }));
  assert.match(problems[0], /review-body template made it longer than \d+ characters/);
  const folded = comments[0].body.length + comments[0].path.length + 40;
  assert.ok(59_100 + folded > 64_000);
  assert.deepEqual((() => { const none = []; reviewBody({ reviewed, findings: [finding] }, { settings, problems: none }); return none; })(), []);
});

test("the opening line says whether a finding blocks and, read whole, its title", () => {
  assert.deepEqual(readFindingOpening("**Blocking · High: Lost update**\n\nWhy."), { blocking: true, title: "Lost update" });
  assert.deepEqual(readFindingOpening("  **Advisory · Low: Naming**"), { blocking: false, title: "Naming" });
  assert.deepEqual(readFindingOpening("**Blocking · High: split\ntitle**"), { blocking: true });
  assert.deepEqual(readFindingOpening("Some other comment"), { blocking: false });
});

const attribution = "Filed by Minos from owner/repository#17, 2026-09-12";

test("an issue-log entry is one list item carrying the finding, its site, provenance and source", () => {
  const entry = issueLogEntry({ ...confirmed, kind: "advisory-finding" }, attribution);
  assert.equal(
    entry,
    "- **Advisory · High: Lost update on concurrent write** (`internal/store.go:41`) — " +
      "Two writers read the same revision and the later write wins silently. " +
      "Proposed by `gpt-6.1-sol-served` (pinned `gpt-6.1-sol`); verified by `claude-opus-5-5`. " +
      "Filed by Minos from owner/repository#17, 2026-09-12.",
  );
  for (const leaked of LEAKS) assert.ok(!entry.includes(leaked), `entry leaked ${leaked}`);
  assert.equal(
    issueLogEntry({ ...confirmed, kind: "safeguard-request", alsoAt: ["internal/store.go:60"] }, attribution),
    "- **Safeguard request · High: Lost update on concurrent write** (`internal/store.go:41`, also at `internal/store.go:60`) — " +
      "Two writers read the same revision and the later write wins silently. " +
      "This asks for a safeguard against a failure nobody has observed: a hardening suggestion, not a defect. " +
      "Proposed by `gpt-6.1-sol-served` (pinned `gpt-6.1-sol`); verified by `claude-opus-5-5`. " +
      "Filed by Minos from owner/repository#17, 2026-09-12.",
  );
  assert.throws(() => issueLogEntry({ kind: "something-else" }, attribution), /unknown entry kind/);
  assert.equal(
    issueLogEntry({
      kind: "out-of-scope-observation",
      title: "Unrelated nil deref",
      path: "pkg/server.go",
      line: 12,
      explanation: "A nil map write outside the reviewed range",
    }, attribution),
    "- **Unverified observation: Unrelated nil deref** (`pkg/server.go:12`) — A nil map write outside the reviewed range. " +
      "A reviewer noticed this outside the change under review; nobody checked it. " +
      "Filed by Minos from owner/repository#17, 2026-09-12.",
  );
  assert.equal(
    issueLogEntry({
      kind: "review-brief-misconfiguration",
      title: "Security brief",
      brief: ".review/security.md",
      reason: "declared scope directory does not exist",
    }, attribution),
    "- **Review brief misconfiguration: Security brief** (`.review/security.md`) — declared scope directory does not exist. " +
      "Filed by Minos from owner/repository#17, 2026-09-12.",
  );
  // A multi-line explanation stays inside its list item.
  assert.match(
    issueLogEntry({ kind: "advisory-finding", severity: "Low", title: "T", path: "p", line: 1, explanation: "first\nsecond" }, attribution),
    /first\n  second/,
  );
  assert.throws(() => issueLogEntry({ kind: "review-finding", title: "x" }, attribution), /unknown entry kind review-finding/);
});

// Every prose field must obey the same anchor rule; expected text is literal,
// independent of the renderer, including punctuation and Markdown boundaries.
for (const surface of ["inline", "filing"]) for (const ranged of [false, true]) {
  test(`${surface} prose citations cannot leak unrelated lines through inline comments or filing entries (${ranged ? "range" : "single-line"} anchor)`, () => {
    const finding = {
      ...confirmed,
      title: "Lost update in internal/store.go:99",
      explanation: "Same file `internal/store.go:99`; other file [consumer](cmd/minos/main.go:12); " +
        "own anchor internal/store.go:41; unrelated range internal/store.go:90-94; " +
        "partial range internal/store.go:41-42; exact range internal/store.go:41-44; " +
        "overlapping range internal/store.go:40-44; root file README.md:7; " +
        "extensionless scripts/run:8; URL https://host:3000/src/code.go:9; " +
        "port host:3000; time 10:30.",
      ...(ranged ? { endLine: 44 } : {}),
      proposingModel: undefined,
      verifyingModel: undefined,
      crossReferences: ["Neighbour at internal/store.go:99"],
      alsoRaisedBy: ["Criterion at docs/rules.md:12"],
    };
    const explanation = "Same file `internal/store.go`; other file [consumer](cmd/minos/main.go); " +
      "own anchor internal/store.go:41; unrelated range internal/store.go; " +
      "partial range internal/store.go; exact range " + (ranged ? "internal/store.go:41-44" : "internal/store.go") + "; " +
      "overlapping range internal/store.go; root file README.md; " +
      "extensionless scripts/run; URL https://host:3000/src/code.go:9; " +
      "port host:3000; time 10:30.";
    const comment = findingComment(finding);
    if (surface === "inline") assert.equal(comment.body,
      "**Advisory · High: Lost update in internal/store.go**\n\n" + explanation +
      "\n\nAlso raised by: Criterion at docs/rules.md." +
      '\n\nSee also on this line: "Neighbour at internal/store.go".',
      "inline prose leaked an unrelated citation, lost an exact anchor, or rewrote a URL, port or time");
    assert.equal(comment.path, "internal/store.go", "normalisation changed the mechanical path");
    assert.equal(comment.line, 41, "normalisation changed the mechanical line");
    assert.equal(comment.end_line, ranged ? 44 : undefined, "normalisation changed the mechanical range");
    if (surface === "filing") assert.equal(issueLogEntry({ ...finding, kind: "advisory-finding" }, attribution),
      "- **Advisory · High: Lost update in internal/store.go** (`internal/store.go:41`; also raised by Criterion at docs/rules.md) — " +
      explanation + " " + attribution + ".",
      "filing prose leaked an unrelated citation, lost an exact anchor, or rewrote a URL, port or time");
  });
}

for (const surface of ["inline", "filing"]) test(`${surface}: an extensionless anchored filename distinguishes its citations from a host port`, () => {
  const finding = {
    title: "Check Makefile:7", severity: "Low", path: "Makefile", line: 3,
    explanation: "Makefile:7 differs from Makefile:3; host:3000 and 10:30 stay intact.",
  };
  if (surface === "inline") assert.equal(findingComment(finding).body,
    "**Advisory · Low: Check Makefile**\n\nMakefile differs from Makefile:3; host:3000 and 10:30 stay intact.",
    "an extensionless file leaked an unrelated line or a non-path colon was rewritten");
  if (surface === "filing") assert.equal(issueLogEntry({ ...finding, kind: "advisory-finding" }, attribution),
    "- **Advisory · Low: Check Makefile** (`Makefile:3`) — Makefile differs from Makefile:3; host:3000 and 10:30 stay intact. " + attribution + ".",
    "filing an extensionless file leaked an unrelated line or a non-path colon was rewritten");
});

for (const surface of ["inline", "filing"]) test(`${surface}: diagnostic columns cannot become invented line citations`, () => {
  const finding = {
    title: "Diagnostic location", severity: "High", path: "ledger/ledger.go", line: 110, endLine: 112,
    explanation: "go vet: ledger/ledger.go:94:5: unreachable code; " +
      "other cmd/minos/main.go:110:3; own ledger/ledger.go:110:3; " +
      "nested ledger/ledger.go:94:5:2; wrong range ledger/ledger.go:110-111:3; " +
      "own range ledger/ledger.go:110-112:3.",
  };
  const explanation = "go vet: ledger/ledger.go: unreachable code; " +
    "other cmd/minos/main.go; own ledger/ledger.go:110:3; " +
    "nested ledger/ledger.go; wrong range ledger/ledger.go; " +
    "own range ledger/ledger.go:110-112:3.";
  if (surface === "inline") assert.equal(findingComment(finding).body,
    "**Advisory · High: Diagnostic location**\n\n" + explanation,
    "stripping a diagnostic location invented a line from its column suffix");
  if (surface === "filing") assert.equal(issueLogEntry({ ...finding, kind: "advisory-finding" }, attribution),
    "- **Advisory · High: Diagnostic location** (`ledger/ledger.go:110`) — " + explanation + " " + attribution + ".",
    "filing a diagnostic location invented a line from its column suffix");
});
