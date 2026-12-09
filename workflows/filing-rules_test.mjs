import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { destinationText, filingDestinations, filingRules, globMatches, ruleIndexFor, validFilingRules } from "./filing-rules.mjs";

test("a glob matches a whole repository path, `*` and `?` within a segment and `**` across any number", () => {
  for (const [glob, path] of [
    ["docs/**", "docs/guide.md"], ["docs/**", "docs/a/b/c.md"], ["docs/**", "docs"],
    ["**/*.md", "README.md"], ["**/*.md", "docs/a/README.md"], ["cmd/*.go", "cmd/main.go"],
    ["internal/**/store.go", "internal/store.go"], ["internal/**/store.go", "internal/a/b/store.go"],
    ["docs/guide**/index.md", "docs/guide/index.md"], ["docs/guide**/index.md", "docs/guide-v2/index.md"],
    ["docs/**/**", "docs"], ["docs/**/guide/**", "docs/a/b/guide"], ["docs/**/guide/**", "docs/guide/a/b"],
    ["src/?.c", "src/a.c"], ["a+b/(x).md", "a+b/(x).md"], ["**", "any/path/at/all"],
  ]) assert.equal(globMatches(glob, path), true, `${glob} takes ${path}`);
  for (const [glob, path] of [
    ["docs/**", "documents/guide.md"], ["cmd/*.go", "cmd/sub/main.go"], ["*.md", "docs/README.md"],
    ["docs/guide**/index.md", "docs/guideindex.md"], ["docs/guide**/index.md", "docs/guide/v2/index.md"],
    ["docs/guide**", "docs/guide/v2"], ["docs/**guide/index.md", "docs/v2/guide/index.md"],
    ["src/?.c", "src/ab.c"], ["a+b/(x).md", "aab/x.md"], ["docs/**", undefined],
  ]) assert.equal(globMatches(glob, path), false, `${glob} leaves ${path}`);
});

test("rules are refused unless every rule but the last names globs, the last names none, and each destination is whole", () => {
  for (const valid of [
    [{ kind: "none" }],
    [{ match: ["docs/**"], kind: "directory", path: "findings" }, { kind: "pull-request-comment" }],
    [{ match: ["a/*", "b/**"], kind: "issue", repository: "o/r" }, { match: ["c"], kind: "none" }, { kind: "file", path: "ISSUES.md" }],
  ]) assert.equal(validFilingRules(valid), true, JSON.stringify(valid));
  for (const invalid of [
    null, [], {}, [{ match: ["docs/**"], kind: "none" }], [{ kind: "none" }, { kind: "none" }],
    [{ match: [], kind: "none" }, { kind: "none" }], [{ match: "docs/**", kind: "none" }, { kind: "none" }],
    [{ match: ["/docs/**"], kind: "none" }, { kind: "none" }], [{ match: ["../x"], kind: "none" }, { kind: "none" }],
    [{ match: ["a//b"], kind: "none" }, { kind: "none" }], [{ match: ["docs/**"], kind: "issue" }, { kind: "none" }],
    [{ kind: "email" }],
  ]) assert.equal(validFilingRules(invalid), false, JSON.stringify(invalid));
  assert.deepEqual(filingRules({ MINOS_FILING_RULES: '[{"kind":"none"}]' }), [{ kind: "none" }]);
  // A path is read in one spelling, whichever the configuration used.
  assert.deepEqual(filingRules({ MINOS_FILING_RULES: JSON.stringify([
    { match: ["docs/**"], kind: "directory", path: "notes/findings/" }, { match: ["a"], kind: "directory", path: "./" }, { kind: "file", path: "./docs//ISSUES.md" },
  ]) }).map(({ path }) => path), ["notes/findings", ".", "docs/ISSUES.md"]);
  assert.throws(() => filingRules({}), /MINOS_FILING_RULES is missing or not valid JSON/);
  assert.throws(() => filingRules({ MINOS_FILING_RULES: '{"kind":"none"}' }), /MINOS_FILING_RULES must be a list of rules/);
});

const rules = [
  { match: ["docs/**"], kind: "directory", path: "findings" },
  { match: ["docs/guide.md", "internal/**"], kind: "issue", repository: "owner/plans" },
  { match: ["cmd/**"], kind: "file", repository: "owner/repository", path: "ISSUES.md" },
  { kind: "file", path: "ISSUES.md" },
];
const finding = (path, kind = "advisory-finding") => ({ kind, path, line: 1, title: path });

test("the first rule whose glob matches the path a finding cites takes it, and the fallback takes the rest", () => {
  assert.equal(ruleIndexFor(finding("docs/guide.md"), rules), 0, "an earlier rule wins over a later one naming the path");
  assert.equal(ruleIndexFor(finding("internal/store.go", "out-of-scope-observation"), rules), 1);
  assert.equal(ruleIndexFor(finding("cmd/main.go", "unsettled-finding"), rules), 2);
  assert.equal(ruleIndexFor(finding("README.md", "safeguard-request"), rules), 3);
  // A merged finding goes by its own path, the first place it names; the
  // places it also stands at do not route it.
  assert.equal(ruleIndexFor({ ...finding("README.md"), alsoAt: ["docs/guide.md:3"] }, rules), 3);
  // A configuration diagnostic cites no path of the change, even where it
  // names a guidance source's path.
  assert.equal(ruleIndexFor({ kind: "review-brief-misconfiguration", brief: ".review/docs.md" }, rules), 3);
  assert.equal(ruleIndexFor({ kind: "guidance-source-misconfiguration", path: "docs/INTENT.md" }, rules), 3);
});

test("rules naming one place are one destination, which keeps every glob sending findings to it", () => {
  const grouped = filingDestinations(rules, "owner/repository", [
    finding("docs/a.md"), finding("cmd/x.go"), finding("README.md"), finding("internal/y.go"),
  ]);
  assert.deepEqual(grouped, [
    { destination: { kind: "directory", path: "findings", repository: "owner/repository" }, entries: [finding("docs/a.md")] },
    { destination: { kind: "issue", repository: "owner/plans" }, entries: [finding("internal/y.go")] },
    { destination: { kind: "file", repository: "owner/repository", path: "ISSUES.md" }, entries: [finding("cmd/x.go"), finding("README.md")] },
  ]);
  assert.deepEqual(grouped.map(({ destination }) => destinationText(destination)), [
    "the directory findings on owner/repository", "issues on owner/plans", "the file ISSUES.md on owner/repository",
  ]);
});
