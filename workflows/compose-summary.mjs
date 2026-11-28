#!/usr/bin/env node

// The summary comment's text for a head no run holds, composed for the
// service. Where the service writes the comment itself, it asks here
// (scripts/run-body/compose-summary) and gets the text a run would write
// of that head: the same parts, the repository's own layout and the
// walkthrough kept for the pull request (summaryText in
// run-steps/forge-writes.mjs).
//
// The request is one JSON value on standard input:
//
//   { "state": "", "head": "", "target": "", "facts": {} }
//
// `state` is one of STATES, and `facts` holds whatever else the parts read
// of that state (summary-comment.mjs); it may be left out. The
// repository's settings arrive as a run's do, in the environment:
//
//   MINOS_OUTPUT               the output settings (publication-layout.mjs)
//   MINOS_WALKTHROUGH          the walkthrough settings (walkthrough.mjs)
//   MINOS_WALKTHROUGH_RECORD   the path of the kept walkthrough, or unset
//
// The answer is one JSON value on standard output:
//
//   { "text": "", "problem": "" }
//
// `text` is the Markdown below the comment's record line, and `problem`
// says what the layout gave way on, absent where it gave way on nothing.
//
// A request that is not whole is refused: one that names no state the
// comment has, no head or no target. The reason goes to standard error,
// the exit is 1 and standard output stays empty, so the service never
// posts a comment that says nothing of its head. Everything a run's own
// write survives is survived here too: settings that cannot be read, a
// template that fails its checks and a kept walkthrough that is not whole
// each cost their own part of the layout and are named in `problem`.

import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

import { summaryText } from "./run-steps/forge-writes.mjs";
import { checkHead } from "./summary-comment.mjs";

// The answer to one request, under the settings `env` carries. Throws on a
// request that is not whole.
export function requestedSummary(request, env = process.env) {
  if (!isObject(request)) throw new Error("the request is not a JSON object");
  const { state, head, target, facts = {} } = request;
  checkHead({ state, head, target });
  if (!isObject(facts)) throw new Error("the request's facts are not a JSON object");
  // Of a run, summaryText reads its environment, head and target alone.
  const { text, problem } = summaryText({ env, head, target }, state, facts);
  return problem === undefined ? { text } : { text, problem };
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const answer = requestedSummary(JSON.parse(await text(process.stdin)));
    process.stdout.write(`${JSON.stringify(answer)}\n`);
  } catch (error) {
    process.stderr.write(`compose-summary: ${error.message}\n`);
    process.exitCode = 1;
  }
}
