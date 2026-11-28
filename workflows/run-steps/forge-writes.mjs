import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { HeadMoved } from "../run-endings.mjs";
import { outputSettings } from "../publication-layout.mjs";
import { composeSummary, plainSummary } from "../summary-comment.mjs";
import { keptWalkthrough } from "../walkthrough.mjs";

export async function currentSnapshot(run) {
  const snapshot = await run.forge("snapshot");
  if (snapshot.head_sha !== run.head) throw new HeadMoved(snapshot.head_sha);
  return snapshot;
}

export async function applied(run, operation, args, accepted = ["applied"]) {
  const result = await run.forge(operation, ...args);
  if (!accepted.includes(result?.outcome)) {
    const failure = new Error(`forge ${operation}: ${result?.reason ?? result?.outcome ?? "no write outcome"}`);
    failure.result = result;
    throw failure;
  }
  return result;
}

export function movedHead(error) {
  return error instanceof HeadMoved || error.result?.reason === "head moved";
}

// Status is informational. A rejected status must still stop the course if
// it says the head moved.
export async function setStatus(run, state, head = run.head, target = run.target) {
  try {
    await applied(run, "status", [head, target, state], ["applied", "not-needed"]);
  } catch (error) {
    if (movedHead(error)) throw error;
    return error.message;
  }
}

// The summary comment's text for `state` of this run's head, composed from
// `facts` (summary-comment.mjs names what the parts read) under the
// repository's output settings, with the walkthrough kept for the pull
// request (walkthrough.mjs) unless `facts` hands over a newer one, so no
// state's edit drops it. Returns `{ text, shown, problem }`, where
// `problem` joins what the layout gave way on for the report.
//
// The record `minos forge summary` writes is the comment's first line and
// needs no template, so nothing here costs the record its verdict: an
// output setting the run cannot read takes the shipped layout, a template
// that fails its checks gives way to the shipped one, and a part whose
// facts are malformed is left out while the rest are shown.
export function summaryText(run, state, facts = {}) {
  const summaryFacts = { walkthrough: keptWalkthrough(run.env), ...facts, state, head: run.head, target: run.target };
  const problems = [];
  let settings;
  try {
    settings = outputSettings(run.env);
  } catch (error) {
    settings = outputSettings({});
    problems.push(`The output settings could not be read, so the shipped layout was used: ${error.message}`);
  }
  let composed;
  try {
    composed = composeSummary(summaryFacts, { settings });
  } catch (error) {
    const plain = plainSummary(summaryFacts);
    composed = { text: plain.text, shown: new Set(), problems: [`The summary comment was written without its layout: ${error.message}`, ...plain.problems] };
  }
  problems.push(...composed.problems);
  return { text: composed.text, shown: composed.shown, problem: problems.length > 0 ? problems.join(" ") : undefined };
}

// Makes the summary comment say `state` of this run's head, with the text
// summaryText composes. The command binds the state to the head and edits
// the one comment in place. A write the forge did not confirm throws, a
// moved head as HeadMoved does. This is how a step writes a state that is
// the head's completion marker, clean or changes requested: the step fails
// when the marker is not on the forge. What the layout gave way on is
// returned as a presentation problem for the report.
export async function writeSummary(run, state, facts = {}, composed = summaryText(run, state, facts)) {
  const text = join(run.runDir, "summary-comment.md");
  writeFileSync(text, `${composed.text}\n`);
  await applied(run, "summary", [run.head, run.target, state, text]);
  return composed.problem;
}

// The same write for a state that only shows where the run has got to. A
// comment that could not be composed or written is then a presentation
// defect: it is returned as the problem for the report and the course goes
// on, unless it says the head moved.
export async function showSummary(run, state, facts) {
  try {
    return await writeSummary(run, state, facts);
  } catch (error) {
    if (movedHead(error)) throw error;
    return error.message;
  }
}
