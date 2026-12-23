import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SUMMARY_COMMENT, outputSettings, shippedTemplate } from "./publication-layout.mjs";
import { BRIEF, CONCERN, GENERAL, GENERAL_SECTION, INSPECTING, MAXIMUM_SUMMARY_CHARACTERS, PARTS, REQUIRED_PARTS, REVIEWING, STATES, STOPPED, composeSummary, plainSummary } from "./summary-comment.mjs";
import { slotNames } from "./review-prompts.mjs";
import { CHANGES_REQUESTED, CLEAN, INCOMPLETE } from "./run-endings.mjs";

const shipped = outputSettings({});

// The text a summary is composed into, with no problem met on the way.
function summary(facts, settings = shipped) {
  const { text, problems } = composeSummary(facts, { settings });
  assert.deepEqual(problems, []);
  return text;
}

// The repository's own summary template, in a templates directory of its
// own, with `toggles` beside it.
function ownTemplate(t, template, toggles = {}) {
  const directory = mkdtempSync(join(tmpdir(), "minos-templates-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  if (template !== undefined) writeFileSync(join(directory, "summary-comment.md"), template);
  return outputSettings({ MINOS_OUTPUT: JSON.stringify({ templates: directory, ...toggles }) });
}

const head = "a".repeat(40);
const target = "b".repeat(40);
const raisedOn = "c".repeat(40);

test("the shipped template places every part once and nothing else", () => {
  assert.deepEqual(slotNames(shippedTemplate(SUMMARY_COMMENT)).sort(), Object.keys(PARTS).sort());
});

test("every state names the head it speaks of", () => {
  for (const state of STATES) {
    const text = summary({ state, head, target });
    assert.match(text, /^\*\*[A-Z][a-z ]+\.\*\*\n\nHead `aaaaaaa` against target `bbbbbbb`\./, state);
    assert.doesNotMatch(text, /Minos/, state);
  }
  assert.notEqual(summary({ state: INSPECTING, head, target }), summary({ state: REVIEWING, head, target }));
});

test("a judged head shows its sections and the earlier findings that stand", () => {
  const text = summary({
    state: CHANGES_REQUESTED, head, target,
    sections: [
      { kind: CONCERN, name: "correctness", findings: 2 },
      { kind: CONCERN, name: "security", findings: 0 },
      { kind: BRIEF, name: ".review/api.md", findings: 1 },
      { kind: BRIEF, name: ".review/docs.md", skipped: "no changed path\nis in its scope | none" },
      { kind: CONCERN, name: "failure", skipped: "nothing fails here", findings: 1 },
    ],
    outstanding: [{ path: "lexer.go", line: 5, head: raisedOn }],
  });
  assert.equal(text, [
    "**Changes requested.**", "",
    "Head `aaaaaaa` against target `bbbbbbb`.", "",
    "| Section | Findings |", "|---|---|",
    "| correctness | 2 |",
    "| security | none |",
    "| Brief `.review/api.md` | 1 |",
    "| Brief `.review/docs.md` | skipped: no changed path is in its scope \\| none |",
    "| failure | 1 (skipped: nothing fails here) |", "",
    "**1 earlier blocking finding still outstanding:**", "",
    "- `lexer.go:5`, raised at `ccccccc`",
  ].join("\n"));
});

test("a quick review's general reviewers show as one section", () => {
  const text = summary({
    state: CHANGES_REQUESTED, head, target,
    sections: [{ kind: GENERAL, name: GENERAL_SECTION, findings: 3 }, { kind: BRIEF, name: ".review/api.md", findings: 0 }],
  });
  assert.match(text, /\| Section \| Findings \|\n\|---\|---\|\n\| General review \| 3 \|\n\| Brief `\.review\/api\.md` \| none \|/);
});

test("a part with nothing to say leaves no gap", () => {
  assert.equal(summary({ state: CLEAN, head, target }),
    "**No blocking findings.**\n\nHead `aaaaaaa` against target `bbbbbbb`.");
});

test("an incomplete summary describes the attempt without a verdict on the head", () => {
  const incomplete = "**Review incomplete.**\n\nHead `aaaaaaa` against target `bbbbbbb`.";
  assert.equal(summary({ state: INCOMPLETE, head, target, condition: "a verifier did not finish" }),
    `${incomplete}\n\nA verifier did not finish.`);
  assert.equal(summary({ state: INCOMPLETE, head, target }), incomplete);
  assert.doesNotMatch(summary({ state: CLEAN, head, target, condition: "left over" }), /left over/);
});

test("a stopped summary describes the stalled attempt and how to ask again", () => {
  assert.equal(summary({ state: STOPPED, head, target, mention: "minos-review" }),
    "**Review stopped.**\n\nHead `aaaaaaa` against target `bbbbbbb`.\n\n" +
    "The continuation made no progress beyond the previous run.\n\n" +
    "Push a new head to have it reviewed, or ask again: a user with write access comments `@minos-review review` as the first line of a comment.");
  assert.match(summary({ state: STOPPED, head, target, condition: "the stage stalled" }),
    /The stage stalled\.\n\n.*comments a review command as the first line/);
  // A mention that is no login is never written into the command.
  assert.match(summary({ state: STOPPED, head, target, mention: "x` @everyone" }), /comments a review command as/);
});

test("a repository's own template lays the parts out, and a toggle hides the sections", (t) => {
  const facts = { state: CLEAN, head, target, sections: [{ kind: CONCERN, name: "correctness", findings: 0 }] };
  const text = summary(facts, ownTemplate(t, "{{sections}}\n\nOur house note.\n\n{{state}}\n\n{{outstanding}}\n"));
  assert.match(text, /^\| Section \| Findings \|\n\|---\|---\|\n\| correctness \| none \|\n\nOur house note\.\n\n\*\*No blocking findings\.\*\*/);
  assert.doesNotMatch(summary(facts, ownTemplate(t, undefined, { "summary-sections": false })), /Section/);
  assert.match(summary(facts, ownTemplate(t, undefined)), /\| correctness \| none \|/);
  // A template is posted as written around its slots, block markers included,
  // paired or not and whatever the part they name holds.
  for (const marked of ["{{#sections}}Sections:{{/sections}}", "{{#banner}}Note:{{/banner}}", "{{/sections}}"])
    assert.ok(summary(facts, ownTemplate(t, `{{state}}\n\n${marked}\n\n{{outstanding}}\n`)).includes(`\n\n${marked}`), marked);
});

test("no template and no toggle keeps the state or the outstanding findings from the author", (t) => {
  assert.deepEqual(REQUIRED_PARTS, ["state", "outstanding"]);
  const facts = { state: CHANGES_REQUESTED, head, target, outstanding: [{ path: "lexer.go", line: 5, head: raisedOn, title: "Lost token" }] };
  for (const template of [
    "{{state}}\n\nNothing else.",
    "{{outstanding}}",
    "{{state}}\n\n{{outstanding}}\n\n{{banner}}",
    // A block marker is no slot: it places nothing.
    "{{state}}\n\n{{#outstanding}}See the review.{{/outstanding}}",
  ]) {
    const { text, problems } = composeSummary(facts, { settings: ownTemplate(t, template) });
    assert.equal(text, summary(facts), template);
    assert.equal(problems.length, 1, template);
    assert.match(problems[0], /^The summary comment was laid out by the shipped template: the repository's summary-comment template was not used: /, template);
  }
});

test("outstanding findings distinguish a removed line from its replacement", () => {
  const place = { path: "lexer.go", line: 5, head: raisedOn };
  const facts = { state: CHANGES_REQUESTED, head, target, outstanding: [place, { ...place, removed: true }] };
  for (const { text, problems } of [composeSummary(facts, { settings: shipped }), plainSummary(facts)]) {
    assert.deepEqual(problems, []);
    assert.ok(text.includes("- `lexer.go:5`, raised at `ccccccc`"), text);
    assert.ok(text.includes("- `lexer.go:5` (removed), raised at `ccccccc`"), text);
  }
});

test("a summary template must place its state and outstanding findings outside HTML comments", (t) => {
  const facts = { state: CHANGES_REQUESTED, head, target, outstanding: [{ path: "lexer.go", line: 5, head: raisedOn }] };
  for (const [reason, template] of [
    ["it must place state outside HTML comments", "<!-- {{state}} -->\n\n{{outstanding}}"],
    ["it must place outstanding outside HTML comments", "{{state}}\n\n<!--\n{{outstanding}}\n-->"],
    ["it has an unclosed HTML comment", "{{state}}\n\n<!-- {{outstanding}}"],
  ]) {
    const { text, problems } = composeSummary(facts, { settings: ownTemplate(t, template) });
    assert.equal(text, summary(facts), template);
    assert.equal(problems.length, 1, template);
    assert.ok(problems[0].includes(reason), problems[0]);
  }
});

test("an absent templates directory is reported, and an absent template file is allowed", (t) => {
  const facts = { state: CLEAN, head, target };
  const settings = ownTemplate(t, undefined);
  assert.equal(summary(facts, settings), summary(facts));

  const absent = { ...settings, templates: join(settings.templates, "missing") };
  const { text, problems } = composeSummary(facts, { settings: absent });
  assert.equal(text, summary(facts));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /template could not be read/);
});

test("a template that cannot be read gives way to the shipped one", (t) => {
  const settings = ownTemplate(t, undefined);
  const facts = { state: CLEAN, head, target };
  // A directory where the template should be cannot be read as one.
  const unreadable = mkdtempSync(join(tmpdir(), "minos-templates-"));
  t.after(() => rmSync(unreadable, { recursive: true, force: true }));
  mkdirSync(join(unreadable, "summary-comment.md"));
  const { text, problems } = composeSummary(facts, { settings: { ...settings, templates: unreadable } });
  assert.equal(text, summary(facts));
  assert.match(problems[0], /template could not be read/);
});

test("a part with malformed facts is left out and every other part is shown", () => {
  const { text, problems } = composeSummary({
    state: CHANGES_REQUESTED, head, target,
    sections: [{ kind: CONCERN, name: "x" }],
    outstanding: [{ path: "lexer.go", line: 5, head: raisedOn }],
  }, { settings: shipped });
  assert.match(text, /^\*\*Changes requested\.\*\*/);
  assert.match(text, /1 earlier blocking finding still outstanding/);
  assert.doesNotMatch(text, /Section/);
  assert.deepEqual(problems, [`The summary comment's sections part was left out: a summary section names a concern, the general review or a brief and its count of findings, why it was skipped, or both: {"kind":"concern","name":"x"}`]);
});

test("a comment too long for the forge leaves out the walkthrough first, then the sections, and never what stands", () => {
  const walkthrough = {
    head, target, reviewBase: target, overview: "o".repeat(29_000),
    groups: [{ title: "g", summary: "s".repeat(500), files: ["a.go"] }], diagrams: [], models: { walkthrough: "claude-opus-5-5" },
  };
  const sections = Array.from({ length: 100 }, (_, index) => ({ kind: BRIEF, name: `.review/${"b".repeat(60)}-${index}.md`, findings: 1 }));
  const outstanding = Array.from({ length: 300 }, (_, index) => ({ path: `pkg/${"p".repeat(80)}.go`, line: index + 1, head: raisedOn, title: "t".repeat(60) }));
  const facts = { state: CHANGES_REQUESTED, head, target, sections, outstanding, walkthrough };
  const fitting = composeSummary({ ...facts, outstanding: outstanding.slice(0, 40) }, { settings: shipped });
  assert.ok(fitting.text.length <= MAXIMUM_SUMMARY_CHARACTERS);
  assert.ok(fitting.shown.has("walkthrough") && fitting.shown.has("sections"));

  const crowded = composeSummary({ ...facts, outstanding: outstanding.slice(0, 150) }, { settings: shipped });
  assert.ok(crowded.text.length <= MAXIMUM_SUMMARY_CHARACTERS);
  assert.ok(!crowded.shown.has("walkthrough") && crowded.shown.has("sections"));
  assert.deepEqual(crowded.problems, [`The summary comment's walkthrough part was left out: the comment would be longer than ${MAXIMUM_SUMMARY_CHARACTERS} characters.`]);

  const full = composeSummary(facts, { settings: shipped });
  assert.ok(full.text.length <= MAXIMUM_SUMMARY_CHARACTERS);
  assert.ok(!full.shown.has("walkthrough") && !full.shown.has("sections"));
  assert.equal(full.problems.length, 2);
  assert.equal((full.text.match(/raised at/g) ?? []).length, 300);
});

test("a repository's template too long for the forge gives way to the shipped one", (t) => {
  const facts = { state: CLEAN, head, target };
  const { text, problems } = composeSummary(facts, { settings: ownTemplate(t, `{{state}}\n\n{{outstanding}}\n\n${"x".repeat(66_000)}\n`) });
  assert.equal(text, summary(facts));
  assert.deepEqual(problems, [`The summary comment was laid out by the shipped template: the comment would be longer than ${MAXIMUM_SUMMARY_CHARACTERS} characters in the repository's own.`]);
});

test("outstanding findings too many to list are listed as far as they fit and the rest counted", () => {
  const outstanding = Array.from({ length: 400 }, (_, index) => ({ path: `pkg/${"p".repeat(80)}.go`, line: index + 1, head: raisedOn, title: "t".repeat(60) }));
  const { text, problems } = composeSummary({ state: CHANGES_REQUESTED, head, target, outstanding }, { settings: shipped });
  assert.ok(text.length <= MAXIMUM_SUMMARY_CHARACTERS);
  assert.match(text, /\*\*400 earlier blocking findings still outstanding:\*\*/);
  const listed = (text.match(/raised at/g) ?? []).length;
  assert.ok(listed > 300 && listed < 400, String(listed));
  assert.match(text, new RegExp(`- and ${400 - listed} more, each still open where it was raised on this pull request$`));
  assert.deepEqual(problems, [`The summary comment lists ${listed} earlier blocking findings of 400 still outstanding and counts the rest: the comment would be longer than ${MAXIMUM_SUMMARY_CHARACTERS} characters.`]);
});

test("a comment that still does not fit is cut at the limit", () => {
  const { text, problems } = composeSummary({ state: INCOMPLETE, head, target, condition: "c".repeat(70_000) }, { settings: shipped });
  assert.equal(text.length, MAXIMUM_SUMMARY_CHARACTERS);
  assert.match(problems.at(-1), /was cut at 64000 characters/);
});

test("a part's text is never read for slots", () => {
  const text = summary({ state: CLEAN, head, target, sections: [{ kind: BRIEF, name: "{{state}}", findings: 0 }] });
  assert.match(text, /\| Brief `\{\{state\}\}` \| none \|/);
});

test("a brief's path shows as code and a skip reason as text, whatever either holds", () => {
  const text = summary({ state: CLEAN, head, target, sections: [
    { kind: BRIEF, name: ".review/a`b.md", skipped: "no `*.go` path, see <docs> & _notes_" },
  ] });
  assert.match(text, /\| Brief ``\s?\.review\/a`b\.md\s?`` \| skipped: no \\`\\\*\.go\\` path, see \\<docs\\> \\& \\_notes\\_ \|/);
});

test("facts the state cannot render are named, and the rest is still shown", () => {
  for (const [facts, reason] of [
    [{ state: "approved", head, target }, /no state "approved"/],
    [{ state: CLEAN, head: "", target }, /needs the head/],
  ]) {
    const { problems } = composeSummary(facts, { settings: shipped });
    assert.match(problems[0], reason);
  }
  for (const sections of [[{ kind: CONCERN, name: "x", findings: -1, skipped: "why" }], [{ kind: CONCERN, name: "x", findings: 1, skipped: " " }], [{ kind: "stage", name: "x", findings: 1 }]])
    assert.match(composeSummary({ state: CLEAN, head, target, sections }, { settings: shipped }).problems[0], /its count of findings, why it was skipped, or both/);
  assert.match(composeSummary({ state: CLEAN, head, target, outstanding: [{ path: "a.go" }] }, { settings: shipped }).problems[0], /names its path, line and head/);
});

test("the text with no template is every part that renders, in the shipped order, within the limit", () => {
  assert.deepEqual(plainSummary({ state: CHANGES_REQUESTED, head, target, sections: "unreadable", outstanding: [{ path: "lexer.go", line: 5, head: raisedOn }] }), {
    text: "**Changes requested.**\n\nHead `aaaaaaa` against target `bbbbbbb`.\n\n**1 earlier blocking finding still outstanding:**\n\n- `lexer.go:5`, raised at `ccccccc`",
    problems: [],
  });
  assert.match(plainSummary({ state: CHANGES_REQUESTED, head, target, sections: [{ kind: BRIEF, name: ".review/security.md", findings: 2 }] }).text,
    /\| Brief `\.review\/security\.md` \| 2 \|/);
  assert.match(plainSummary({ state: INCOMPLETE, head, target, condition: "a verifier did not finish" }).text,
    /A verifier did not finish\.$/);
  const outstanding = Array.from({ length: 400 }, (_, index) => ({ path: `pkg/${"p".repeat(83)}.go`, line: index + 1, head: raisedOn, title: "t".repeat(60) }));
  const sections = Array.from({ length: 50 }, (_, index) => ({ kind: BRIEF, name: `.review/b-${index}.md`, findings: 1 }));
  const { text, problems } = plainSummary({ state: CHANGES_REQUESTED, head, target, outstanding, sections });
  assert.ok(text.length <= MAXIMUM_SUMMARY_CHARACTERS);
  assert.match(text, /\*\*400 earlier blocking findings still outstanding:\*\*/);
  assert.match(text, /- and \d+ more, each still open where it was raised on this pull request$/);
  assert.doesNotMatch(text, /\| Section \|/);
  assert.match(problems[0], /^The summary comment's sections part was left out/);
  assert.match(problems[1], /^The summary comment lists \d+ earlier blocking findings of 400 still outstanding/);
});
