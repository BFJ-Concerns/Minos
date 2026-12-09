import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { filingRules } from "../filing-rules.mjs";
import { runCommand } from "../run-process.mjs";
import { DEFAULT_THRESHOLD } from "../verdict-classification.mjs";
import { applied, currentSnapshot, movedHead } from "./forge-writes.mjs";

function helper(name) {
  return fileURLToPath(new URL(`../${name}`, import.meta.url));
}

function recordInput(run, name, value) {
  const path = join(run.runDir, name);
  writeFileSync(path, `${JSON.stringify(value)}\n`);
  return path;
}

export async function publish(run, { review, briefReview, reviewFile, briefReviewFile, decisions, outstanding, filingRepeats }) {
  if (!review) return;
  if (!Array.isArray(outstanding)) throw new Error("earlier findings have no settlement result");
  const output = join(run.runDir, "publication");
  const heldBack = filingRepeats?.heldBack ?? [];
  const args = [
    "--outstanding", recordInput(run, "outstanding-findings.json", outstanding),
    ...(heldBack.length > 0 ? ["--held-back", recordInput(run, "held-back-unverified.json", heldBack)] : []),
    output, run.orientation, run.env.MINOS_REVIEW_THRESHOLD || DEFAULT_THRESHOLD,
    reviewFile, recordInput(run, "verdict-decision.json", decisions.main),
  ];
  if (briefReview) args.push(briefReviewFile, recordInput(run, "verdict-decision-brief.json", decisions.brief));
  const plan = JSON.parse(await runCommand(run, process.execPath, [helper("compose-review-publication.mjs"), ...args]));
  for (const post of plan.posts) {
    await applied(run, "review", [run.head, run.target, post.verdict, post.body, post.comments]);
  }

  let filing;
  try {
    const { entries, ...counts } = plan.triage;
    if (Object.values(counts).some((count) => count > 0)) {
      if (filingRules(run.env).some(({ kind }) => ["file", "directory", "issue"].includes(kind))) await currentSnapshot(run);
    }
    const result = await runCommand(run, process.execPath, [helper("file-triage.mjs"), entries, run.orientation]);
    filing = JSON.parse(result);
  } catch (error) {
    if (movedHead(error)) throw error;
    filing = { outcome: "unfiled", reason: error.message };
  }
  let filingRecordProblem;
  try {
    writeFileSync(join(run.runDir, "triage-result.json"), `${JSON.stringify(filing)}\n`);
  } catch (error) {
    filingRecordProblem = `Could not record triage delivery. ${error.message}`;
  }
  return { publication: { plan, filing, filingRecordProblem } };
}
