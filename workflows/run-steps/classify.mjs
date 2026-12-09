// Classifies the confirmed findings: which gate, which take a never-gating
// class, which are advisory. That is a judgement, so this step gathers what
// the verdict-classification stage is given (each verdict's confirmed
// findings with their digest facts, everything Minos posted on this pull
// request before, and what the filing destination already holds). One
// answer covers both verdicts. If the stage's validator refuses the first
// answer, the step asks once more and requires a usable answer.
//
// Takes `review` and `briefReview`. Does nothing when no review ran.
// Settles `decisions`: `{ main, brief }`, each a validated verdict
// decision, `brief` absent when the brief stage returned no verdict.

import { readFileSync } from "node:fs";

import { earlierMinosFindings, placeFacts, resolveNumbering, reviewText } from "../earlier-minos-findings.mjs";
import { filedReviewBodies, readDefaultBranchDestination, readOpenIssues } from "../filing-destination.mjs";
import { destinationText, filingDestinations, filingRules } from "../filing-rules.mjs";
import { decisionFrom, stage as verdictClassification } from "../judgements/verdict-classification.mjs";
import { guidanceFromOrientation } from "../orientation-guidance.mjs";
import { pullRequestFromOrientation } from "../pull-request-description.mjs";
import { descriptionFromOrientation } from "../repository-description.mjs";
import { DECISION_KIND, findingKey, verdictDigest } from "../verdict-classification.mjs";
import { currentSnapshot } from "./forge-writes.mjs";

// One verdict's confirmed findings as the stage is shown them: the digest's
// facts with the reviewer's and the verifier's words beside them. A finding
// about removed code also carries the target its review read from: its line
// is numbered at the merge base of that target and the head, and in an
// increment that target is the earlier head, not the pull request's.
export function groupFindings(verdict, threshold) {
  const digest = verdictDigest({ review: verdict, threshold });
  if (digest.status !== "complete") throw new Error(`the verdict cannot be classified: ${digest.reason}`);
  const confirmed = new Map(verdict.confirmedFindings.map((finding) => [findingKey(finding), finding]));
  return digest.findings.map(({ key, severity, atOrAboveThreshold, path, line, title }) => {
    const finding = confirmed.get(key);
    const removed = finding.removed === true;
    return {
      key, severity, atOrAboveThreshold, path, line, removed,
      ...(removed ? { reviewTarget: String(verdict.reviewed?.target ?? "") } : {}),
      title,
      explanation: String(finding.explanation ?? ""),
      verification: String(finding.verification ?? ""),
      source: String(finding.source ?? ""),
    };
  });
}

// Supply the advice already on file where this round's findings would be
// filed. Each finding goes to the destination its path routes to
// (filing-rules.mjs), so only those destinations are read. Where every
// finding goes to one, what it holds; where they go to several, what each
// holds under a heading the stage's prompt describes (judgements/
// verdict-classification.md): "### <place>, where `<group> <key>`, …
// would be filed", naming every finding in exactly one heading.
export async function filedEntries(run, rules, snapshot, findings = {}) {
  if (rules.length === 1) {
    const { match, ...destination } = rules[0];
    return destinationEntries(run, destination, snapshot);
  }
  const routed = Object.entries(findings).flatMap(([group, list]) =>
    list.map(({ key, path }) => ({ kind: "advisory-finding", path, label: `${group} ${key}` })));
  const destinations = filingDestinations(rules, `${run.pullRequest.owner}/${run.pullRequest.repository}`, routed);
  const reached = destinations.filter(({ entries }) => entries.length > 0);
  if (reached.length <= 1) return destinationEntries(run, (reached[0] ?? destinations.at(-1)).destination, snapshot);
  const sections = [];
  for (const { destination, entries } of reached) {
    const labels = entries.map(({ label }) => codeSpan(label)).join(", ");
    sections.push(`### ${placeText(destination)}, where ${labels} would be filed\n\n${await destinationEntries(run, destination, snapshot)}`);
  }
  return sections.join("\n\n");
}

// A place in a heading: where it is, and for the none kind that nothing
// sent there is kept.
function placeText(destination) {
  return destination.kind === "none" ? "nowhere (the project keeps no advice sent here)" : destinationText(destination);
}

// Text as one Markdown code span, whatever backticks it holds: the fence is
// a run of backticks longer than any inside, padded where the text begins
// or ends with one. A key made from a finding's place and title (findingKey)
// may hold backticks.
export function codeSpan(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

async function destinationEntries(run, destination, snapshot) {
  if (destination.kind === "none") return "Nothing sent here is filed, so no entries are on file.";
  if (destination.kind === "pull-request-comment") {
    try {
      const text = filedReviewBodies(snapshot).map(reviewText).join("\n\n");
      return text || "Minos has filed no entries on this pull request.";
    } catch {
      return "The pull-request filing comments could not be read in this run.";
    }
  }
  if (destination.kind === "file" || destination.kind === "directory") {
    const repository = destination.repository || `${run.pullRequest.owner}/${run.pullRequest.repository}`;
    try {
      const text = await readDefaultBranchDestination(run, destination, repository);
      if (text === null) return `${destination.path} does not exist on the default branch of ${repository}.`;
      return text.trim() === "" ? `${destination.path} is empty.` : text;
    } catch {
      return `The filing ${destination.kind} ${destination.path} on the default branch of ${repository} could not be read in this run.`;
    }
  }
  if (destination.kind === "issue") {
    try {
      const issues = await readOpenIssues(run, destination.repository);
      return issues.map(({ title, body }) => `${title}\n\n${body.trim()}`).join("\n\n") ||
        `There are no open issues on ${destination.repository}.`;
    } catch {
      return `The open issues on ${destination.repository} could not be read in this run.`;
    }
  }
  return `The filing destination (${destination.kind} on ${destination.repository}) could not be read in this run.`;
}

// The decision a group with no confirmed findings takes. Nothing is left
// to judge in it: with no finding there is nothing to gate, and the
// verdict is clean by arithmetic.
function emptyDecision() {
  return { kind: DECISION_KIND, verdict: "clean", basis: "The review confirmed no findings.", findings: [] };
}

export async function classify(run, settled) {
  if (settled.review === undefined) return undefined;
  const threshold = run.env.MINOS_REVIEW_THRESHOLD;
  const findings = {
    main: groupFindings(settled.review, threshold),
    ...(settled.briefReview === undefined ? {} : { brief: groupFindings(settled.briefReview, threshold) }),
  };
  const groups = Object.keys(findings);
  if (groups.every((group) => findings[group].length === 0))
    return { decisions: Object.fromEntries(groups.map((group) => [group, emptyDecision()])) };

  const snapshot = await currentSnapshot(run);
  const threads = await run.forge("threads");
  const orientation = JSON.parse(readFileSync(run.orientation, "utf8"));
  const pullRequest = pullRequestFromOrientation(orientation);
  const repositoryDescription = descriptionFromOrientation(orientation);
  const input = {
    target: run.target,
    head: run.head,
    guidance: guidanceFromOrientation(orientation),
    ...(pullRequest === undefined ? {} : { pullRequest }),
    ...(repositoryDescription === undefined ? {} : { repositoryDescription }),
    threshold,
    findings,
    earlierFindings: resolveNumbering(earlierMinosFindings(snapshot, threads), run.workspace)
      .map((earlier) => ({ path: earlier.path, line: earlier.line, ...placeFacts(earlier), head: earlier.head, finding: earlier.finding })),
    filedEntries: await filedEntries(run, filingRules(run.env), snapshot, findings),
  };

  const answer = await askOnceMore(() => run.judge(verdictClassification, input));
  return { decisions: Object.fromEntries(groups.map((group) => [group, decisionFrom(answer[group])])) };
}

// An answer the stage refuses, such as one splitting a defect label across
// the two verdicts, is a mistake one more call can mend, and without a
// usable answer the run ends incomplete with its review spent. So the
// stage is asked once more; a second refusal, and any other failure, ends
// the step.
async function askOnceMore(ask) {
  try {
    return await ask();
  } catch (error) {
    if (!error?.unusableAnswer) throw error;
    return ask();
  }
}
