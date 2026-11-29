import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { requestedSummary } from "./compose-summary.mjs";
import { summaryText } from "./run-steps/forge-writes.mjs";
import { INCOMPLETE } from "./run-endings.mjs";
import { operationRoot } from "./temporary-directory-fixture.mjs";
import { RECORD_KIND, RECORD_VARIABLE, SETTINGS_VARIABLE } from "./walkthrough.mjs";

const entry = fileURLToPath(new URL("./compose-summary.mjs", import.meta.url));
const head = "a".repeat(40);
const target = "b".repeat(40);
const earlier = "c".repeat(40);

// The entry as the service runs it: the request on standard input, the
// repository's settings in `env`.
function asked(request, env = {}) {
  return spawnSync(process.execPath, [entry], { input: JSON.stringify(request), encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
}

test("a head no run holds gets the text a run would write of it", () => {
  const facts = { condition: "the review was stopped" };
  const answer = requestedSummary({ state: INCOMPLETE, head, target, facts }, {});
  assert.deepEqual(answer, { text: summaryText({ env: {}, head, target }, INCOMPLETE, facts).text });
  assert.match(answer.text, /^\*\*Review incomplete\.\*\*\n\nHead `aaaaaaa` against target `bbbbbbb`\.\n\nThis head has not been judged: the review was stopped\.$/);
});

test("the kept walkthrough and the repository's own layout are in the text", (t) => {
  const root = operationRoot(t, "minos-compose-summary-");
  const record = join(root, "walkthrough.json");
  writeFileSync(record, JSON.stringify({
    kind: RECORD_KIND, head: earlier, target, reviewBase: target,
    overview: "The parser learns to read empty tokens.",
    groups: [{ title: "Parsing", summary: "Empty tokens are kept.", files: ["parser.go"] }],
    diagrams: [],
    models: { walkthrough: "claude-opus-5-5" },
  }));
  writeFileSync(join(root, "summary-comment.md"), "{{state}}\n\n---\n\n{{outstanding}}\n\n{{walkthrough}}\n");
  const { text, problem } = requestedSummary({ state: INCOMPLETE, head, target }, {
    MINOS_OUTPUT: JSON.stringify({ templates: root }),
    [SETTINGS_VARIABLE]: '{"enabled":true,"diagrams":false}',
    [RECORD_VARIABLE]: record,
  });
  assert.equal(problem, undefined);
  assert.match(text, /This head has not been judged\.\n\n---\n\n### Walkthrough of `ccccccc`\n\nThe parser learns to read empty tokens\./);
});

test("what the layout gave way on is the answer's problem and costs no text", () => {
  const { text, problem } = requestedSummary({ state: INCOMPLETE, head, target }, { MINOS_OUTPUT: "not JSON" });
  assert.match(text, /^\*\*Review incomplete\.\*\*/);
  assert.match(problem, /^The output settings could not be read, so the shipped layout was used: /);
});

test("a request that is not whole is refused", () => {
  assert.throws(() => requestedSummary(null, {}), /the request is not a JSON object/);
  assert.throws(() => requestedSummary({ state: "judged", head, target }, {}), /the summary comment has no state "judged"/);
  assert.throws(() => requestedSummary({ state: INCOMPLETE, target }, {}), /the summary comment needs the head it speaks of/);
  assert.throws(() => requestedSummary({ state: INCOMPLETE, head, target: "" }, {}), /the summary comment needs the target it speaks of/);
  assert.throws(() => requestedSummary({ state: INCOMPLETE, head, target, facts: [] }, {}), /the request's facts are not a JSON object/);
});

test("the entry answers on standard output, and refuses with a reason, exit 1 and no answer", () => {
  const answered = asked({ state: INCOMPLETE, head, target, facts: { condition: "the review was stopped" } });
  assert.equal(answered.status, 0, answered.stderr);
  assert.deepEqual(JSON.parse(answered.stdout), requestedSummary({ state: INCOMPLETE, head, target, facts: { condition: "the review was stopped" } }, {}));

  const refused = asked({ state: "judged", head, target });
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, "");
  assert.equal(refused.stderr, 'compose-summary: the summary comment has no state "judged"\n');

  const unread = spawnSync(process.execPath, [entry], { input: "{", encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(unread.status, 1);
  assert.equal(unread.stdout, "");
  assert.match(unread.stderr, /^compose-summary: /);
});

test("the service can invoke the composer through a linked installation directory", (t) => {
  const linkedDir = join(operationRoot(t, "minos-compose-summary-"), "workflows");
  symlinkSync(dirname(entry), linkedDir);
  const request = { state: INCOMPLETE, head, target };
  const result = spawnSync(process.execPath, [join(linkedDir, basename(entry))], {
    input: JSON.stringify(request), encoding: "utf8", env: { PATH: process.env.PATH },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), requestedSummary(request, {}));
});
