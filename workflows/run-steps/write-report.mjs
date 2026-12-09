import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { parsePlace } from "../finding-places.mjs";
import { placeMarkdown } from "../finding-presentation.mjs";
import { AUTOMATIC } from "../review-mode.mjs";
import { runCommand } from "../run-process.mjs";

export async function writeReport(run, settled, ending, closingProblems = []) {
  const { owner, repository, number } = run.pullRequest;
  const { inspection, decisions, outstanding, publication, filingRepeats } = settled;
  const problems = [
    ...closingProblems,
    settled.claimSummaryProblem, settled.reviewingSummaryProblem,
    settled.workingStatusProblem, settled.summaryLayoutProblem, settled.terminalStatusProblem, settled.terminalMarkerProblem,
    settled.reviewMode?.problem && `The review-mode stage gave no usable answer, so the head got the specialist review: ${settled.reviewMode.problem}`,
    settled.reviewDispatchProblem, settled.briefDispatchProblem,
    filingRepeats?.problem && `${unverifiedCount(unjudgedCount(filingRepeats))} of this round ${unjudgedCount(filingRepeats) === 1 ? "was" : "were"} not filed, because whether any repeats a problem already on file could not be judged. ${filingRepeats.problem}`,
    publication?.filingRecordProblem,
    ...(publication?.plan.problems ?? []),
    ...(publication?.filing.outcome === "unfiled" ? [publication.filing.reason] : []),
  ].filter(Boolean);
  try {
    const orientation = JSON.parse(readFileSync(run.orientation, "utf8"));
    for (const { source, reason } of orientation.misconfigurations ?? []) {
      problems.push(`${source?.repository ? `${source.repository}:` : ""}${source?.path ?? "Guidance"} — ${reason}`);
    }
  } catch (error) {
    problems.push(`Could not read orientation for the report. ${error.message}`);
  }
  const skipped = (settled.briefReview?.skipped ?? []).map(({ brief, reason }) => `- Skipped ${brief} — ${reason}`);
  const earlierFindings = run.judgementAnswers?.get("earlier-findings")?.findings ?? [];
  const timings = await timingLines(run, problems);
  // The mode the main review names in its verdict, a carried one included;
  // the mode the run settled where no verdict came back.
  const mode = settled.review?.mode ?? settled.reviewMode?.mode;

  const lines = [
    `# ${owner}/${repository}#${number}`, "",
    `Head \`${run.head}\` ended **${ending.outcome}**.`,
    ...(ending.step ? [`${ending.step} — ${ending.cause}`] : []),
    ...(settled.terminalCause ? [settled.terminalCause] : []),
    "", "## Review", "",
    ...(inspection ? [`- Push inspection chose **${inspection.outcome}**. ${inspection.reason}`] : []),
    ...(mode ? [`- Main review in the **${mode}** mode.`] : []),
    ...modeChoiceLines(settled.reviewMode),
    ...(settled.carriedReview ? ["- Reused the predecessor's completed main review."] : []),
    ...(decisions?.main ? [`- Main classification — ${decisions.main.basis}`] : []),
    ...(decisions?.brief ? [`- Brief classification — ${decisions.brief.basis}`] : []),
    ...(outstanding ? [`- Earlier blocking findings still outstanding — ${outstanding.length}`] : []),
    ...earlierFindings.map(({ key, outcome, reason }) => `  - ${key} — ${outcome}. ${reason}`),
    ...filingRepeatLines(filingRepeats),
    ...(publication ? [`- Triage delivery — ${publication.filing.outcome}`] : []),
    ...deliveryLines(publication?.filing),
    ...skipped,
    ...(run.forgeNotes?.length ? ["", "## Forge notes", "", ...run.forgeNotes.map((note) => `- ${note}`)] : []),
    "", "## Timings", "", ...timings,
    ...(problems.length ? ["", "## Anomalies", "", ...problems.map((problem) => `- ${problem}`)] : []),
  ];
  writeFileSync(join(run.runDir, "report.md"), `${lines.join("\n")}\n`);
}

// How an `automatic` setting came by the head's mode: the stage's choice
// and its reason, the carried verdict, or the stage's failure, whose cause
// the anomalies give.
function modeChoiceLines(reviewMode) {
  if (reviewMode?.setting !== AUTOMATIC) return [];
  if (reviewMode.carried) return ["  - The mode was left to each head; the reused review settled it, and no choice was asked for."];
  if (reviewMode.problem) return ["  - The mode was left to each head and no choice was made; the specialist review stood in."];
  return [`  - The mode was left to each head and the review-mode stage chose it. ${reviewMode.chosen}`];
}

function unverifiedCount(count) {
  return `${count} unverified ${count === 1 ? "entry" : "entries"}`;
}

// What became of the round's unverified entries before filing: each one
// the filing-repeats stage was shown, with its answer and the reason, or
// how many were held back where nothing could be judged, which the
// anomalies explain.
function filingRepeatLines(filingRepeats) {
  if (!filingRepeats) return [];
  const unjudged = filingRepeats.problem ? [`- ${unverifiedCount(unjudgedCount(filingRepeats))} held back from filing, unjudged.`] : [];
  if (filingRepeats.judged.length === 0) return unjudged;
  return [
    ...unjudged,
    `- ${unverifiedCount(filingRepeats.judged.length)} read for repeats — ${filingRepeats.heldBack.length - unjudgedCount(filingRepeats)} held back from filing`,
    ...filingRepeats.judged.map((entry) => {
      const { title, outcome, listedAt, filedEntry, reason } = entry;
      const repeated = listedAt ? ` of the entry at ${placeMarkdown(parsePlace(listedAt))}` : filedEntry ? ` of “${filedEntry}”` : "";
      return `  - ${placeMarkdown(entry)} ${title} — ${outcome}${repeated}. ${reason}`;
    }),
  ];
}

// How many of the held-back entries were held back unjudged: those of a
// destination whose entries could not be judged.
function unjudgedCount(filingRepeats) {
  return filingRepeats.unjudged ?? (filingRepeats.problem ? filingRepeats.heldBack.length : 0);
}

// Where the round's filing went, one line for each destination, where the
// filing rules sent entries to more than one.
function deliveryLines(filing) {
  const deliveries = filing?.deliveries ?? [];
  if (deliveries.length < 2) return [];
  return deliveries.map(({ destination, outcome, written }) =>
    `  - ${destination} — ${outcome}${Number.isInteger(written) && written > 0 ? `, ${written} written` : ""}`);
}

async function timingLines(run, problems) {
  const path = join(run.runDir, "timing-record.json");
  try {
    await runCommand(run, join(dirname(run.env.MINOS_SETUP_WORKSPACE), "collect-timings"), [run.runDir, path]);
    const { commands, phases, workers = [] } = JSON.parse(readFileSync(path, "utf8"));
    return [
      ...commands.map(({ name, attempt, duration_ms }) => `- ${name}${attempt > 1 ? `@${attempt}` : ""} — ${seconds(duration_ms)}`),
      ...(commands.length ? [] : ["No stage spans were recorded."]),
      ...phases.flatMap(({ record, phase, arms, wall_ms, straggler, longest_arm }) => [
        `- ${record} / ${phase ?? "no phase"} — ${arms} ${arms === 1 ? "worker" : "workers"}, ${seconds(wall_ms)} wall`
          + (straggler ? `; waited on ${longest_arm.label} (${seconds(longest_arm.ms)})` : ""),
        ...workers.filter((worker) => worker.record === record && worker.phase === phase).map(workerLine),
      ]),
    ];
  } catch (error) {
    problems.push(`Could not assemble the recorded timings. ${error.message}`);
    return ["Timings unavailable."];
  }
}

// One dispatched worker: its label, where it ran, how it ended and for how
// long, read from its Ensemble record.
function workerLine({ label, id, engine, model, status, execution_ms, started_at, ended_at }) {
  const ranFor = execution_ms ?? (started_at && ended_at ? Date.parse(ended_at) - Date.parse(started_at) : null);
  const where = [engine, model].filter(Boolean).join(" ");
  return `  - ${label ?? id ?? "unlabelled worker"}${where ? ` (${where})` : ""} — ${status ?? "status unknown"}, ${seconds(ranFor)}`;
}

function seconds(ms) {
  return Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : "time unknown";
}
