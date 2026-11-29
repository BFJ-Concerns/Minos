// Builds the digest that informs verdict classification and checks the
// resulting decision. The publication composer consumes a validated
// decision to produce the review and filing payloads.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DIGEST_KIND = "minos-verdict-digest-v1";
export const DECISION_KIND = "minos-verdict-decision-v1";
export const SEVERITY = { Low: 1, Medium: 2, High: 3, Critical: 4 };
export const DEFAULT_THRESHOLD = "High";

// The classes that judge an at-or-above-threshold confirmed finding out of
// gating; a below-threshold finding may carry one too. The first two object
// to the kind of finding. The third objects to saying it again: the author
// already has this finding from Minos and the cited code is unchanged. A
// below-threshold finding may also repeat a filing entry. The run record
// keeps classed findings. At or above the threshold, a non-gating finding
// must carry one of these classes.
export const DECLARED_OUT_OF_SCOPE_CLASS = "declared-out-of-scope";
export const ALREADY_RAISED_CLASS = "already-raised";
export const SPECULATIVE_HARDENING_CLASS = "speculative-hardening";
export const NEVER_GATING_CLASSES = [DECLARED_OUT_OF_SCOPE_CLASS, SPECULATIVE_HARDENING_CLASS, ALREADY_RAISED_CLASS];

// A gap the pull request's description declares as known or out of scope
// is published and filed nowhere: the author has said they know of it, so
// neither the pull request nor the filing destination is told it again.
export function declaredOutOfScope(disposition) {
  return Boolean(disposition) && disposition.gating === false && disposition.class === DECLARED_OUT_OF_SCOPE_CLASS;
}

// A finding classed as already raised is published and filed
// nowhere: the review comment or the filed entry it restates is the copy
// the author has.
export function alreadyRaised(disposition) {
  return Boolean(disposition) && disposition.gating === false && disposition.class === ALREADY_RAISED_CLASS;
}

// A request for a safeguard against a failure nothing in the change causes
// is likewise never published, and filed only where the repository asks for
// safeguard requests, marked apart from the defects: one filed among them is
// read later as work to do, and work done from these adds guards, checks
// and tests the project never needed. The class also takes a fault the
// stage judges to be in logic that exists only to guard a state nobody has
// observed, its decision's basis naming that ground; the validator holds
// it like any other class. The run record keeps the finding.
export function speculativeHardening(disposition) {
  return Boolean(disposition) && disposition.gating === false && disposition.class === SPECULATIVE_HARDENING_CLASS;
}

export function atOrAboveThreshold(finding, threshold) {
  return SEVERITY[finding.severity] >= SEVERITY[threshold];
}

export function normalisedTitle(finding) {
  return String(finding.title || "").trim().toLowerCase().replace(/\s+/g, " ");
}

// The adjudicated verdict's own finding ids are the identity vocabulary:
// unique by construction, so two specialists confirming the same defect at
// the same site stay two disposable findings. The content key is only the
// fallback for a verdict without ids.
export function findingKey(finding) {
  if (typeof finding.id === "string" && finding.id !== "") return finding.id;
  return JSON.stringify([finding.path, finding.line, normalisedTitle(finding)]);
}

function invalidDigestInputReason(input) {
  if (!input || typeof input !== "object") return "verdict digest needs an input object";
  if (!input.review || typeof input.review !== "object" || !Array.isArray(input.review.confirmedFindings))
    return "verdict digest needs a review with confirmedFindings";
  if (input.review.status !== "complete")
    return "verdict digest needs a complete review";
  const threshold = input.threshold === undefined ? DEFAULT_THRESHOLD : input.threshold;
  if (!Object.hasOwn(SEVERITY, threshold))
    return `unknown review threshold ${String(threshold)}`;
  return null;
}

// A finding about removed code cites a line of the file at the merge base
// of its review's target and the head, so the digest carries the mark and
// that target beside the line; a finding about the head carries neither.
function removedFacts(finding, review) {
  return finding.removed === true ? { removed: true, reviewTarget: String(review.reviewed?.target ?? "") } : {};
}

// The classification stage and the decision validator both use the digest's
// facts about one completed review. `thresholdIndication` shows what the
// threshold alone would decide. A finding at or above it gates unless
// assigned a never-gating class. One below it gates with an undergrade basis.
export function verdictDigest(input) {
  const inputFailure = invalidDigestInputReason(input);
  if (inputFailure) return { kind: DIGEST_KIND, status: "invalid", reason: inputFailure };

  const threshold = input.threshold === undefined ? DEFAULT_THRESHOLD : input.threshold;
  const findings = input.review.confirmedFindings.map((finding) => ({
    key: findingKey(finding),
    severity: finding.severity,
    confidence: finding.confidence,
    verifierConfidence: finding.verifierConfidence,
    path: finding.path,
    line: finding.line,
    ...removedFacts(finding, input.review),
    title: finding.title,
    atOrAboveThreshold: atOrAboveThreshold(finding, threshold),
  }));
  const duplicateKeys = new Set();
  const seen = new Set();
  for (const finding of findings) {
    if (seen.has(finding.key)) duplicateKeys.add(finding.key);
    seen.add(finding.key);
  }
  if (duplicateKeys.size > 0)
    return {
      kind: DIGEST_KIND,
      status: "invalid",
      reason: `confirmed findings carry duplicate identities: ${[...duplicateKeys].join(", ")}`,
    };

  return {
    kind: DIGEST_KIND,
    status: "complete",
    threshold,
    findings,
    atOrAboveThresholdKeys: findings.filter((f) => f.atOrAboveThreshold).map((f) => f.key),
    belowThresholdKeys: findings.filter((f) => !f.atOrAboveThreshold).map((f) => f.key),
    thresholdIndication: findings.some((f) => f.atOrAboveThreshold) ? "request-changes" : "clean",
  };
}

// A valid classification decision names its contract, states its basis,
// disposes of every confirmed finding exactly once, declassifies an
// at-or-above-threshold finding only under one of the never-gating
// classes (named per finding), puts no such class on a gating finding, gates a below-threshold finding only with an
// undergrade basis naming it, labels restatements of one defect with one
// non-empty `defect` label whose members gate and are classed alike, save
// those already raised, gives findings of one defect at one site one answer
// on whether they are already raised, and earns request-changes exactly
// when a gating finding exists.
export function validateVerdictDecision(decision, digest) {
  if (!digest || digest.kind !== DIGEST_KIND || digest.status !== "complete")
    return { ok: false, reason: "verdict decision validation needs a complete verdict digest" };
  if (!decision || typeof decision !== "object" || Array.isArray(decision))
    return { ok: false, reason: "verdict decision must be an object" };
  if (decision.kind !== DECISION_KIND)
    return { ok: false, reason: `verdict decision must have kind ${DECISION_KIND}` };
  if (decision.verdict !== "clean" && decision.verdict !== "request-changes")
    return { ok: false, reason: "verdict decision verdict must be clean or request-changes" };
  if (typeof decision.basis !== "string" || decision.basis.trim() === "")
    return { ok: false, reason: "verdict decision must state a non-empty basis" };
  if (!Array.isArray(decision.findings))
    return { ok: false, reason: "verdict decision must dispose of the confirmed findings as an array" };

  const digestByKey = new Map(digest.findings.map((finding) => [finding.key, finding]));
  const disposed = new Set();
  for (const disposition of decision.findings) {
    if (!disposition || typeof disposition !== "object" || typeof disposition.key !== "string")
      return { ok: false, reason: "each finding disposition needs the digest's finding key" };
    const finding = digestByKey.get(disposition.key);
    if (!finding)
      return { ok: false, reason: `finding disposition names an unknown finding: ${disposition.key}` };
    if (disposed.has(disposition.key))
      return { ok: false, reason: `finding disposed of twice: ${disposition.key}` };
    disposed.add(disposition.key);
    if (disposition.gating !== true && disposition.gating !== false)
      return { ok: false, reason: `finding disposition must set gating true or false: ${disposition.key}` };
    if (disposition.class !== undefined && !NEVER_GATING_CLASSES.includes(disposition.class))
      return { ok: false, reason: `finding disposition carries an unknown class: ${disposition.key}` };
    if (disposition.gating === true && disposition.class !== undefined)
      return { ok: false, reason: `a gating finding carries no never-gating class: ${disposition.key}` };
    if (disposition.undergrade !== undefined && (typeof disposition.undergrade !== "string" || disposition.undergrade.trim() === ""))
      return { ok: false, reason: `finding disposition undergrade must be a non-empty string: ${disposition.key}` };
    if (disposition.defect !== undefined && (typeof disposition.defect !== "string" || disposition.defect.trim() === "" || disposition.defect !== disposition.defect.trim()))
      return { ok: false, reason: `finding disposition defect must be a non-empty label without surrounding whitespace: ${disposition.key}` };
    if (finding.atOrAboveThreshold && disposition.gating === false) {
      if (!NEVER_GATING_CLASSES.includes(disposition.class))
        return {
          ok: false,
          reason: `an at-or-above-threshold finding may be judged non-gating only as ${NEVER_GATING_CLASSES.join(", ")}: ${disposition.key}`,
        };
    }
    if (!finding.atOrAboveThreshold && disposition.gating === true) {
      if (typeof disposition.undergrade !== "string" || disposition.undergrade.trim() === "")
        return {
          ok: false,
          reason: `a below-threshold finding gates only with an undergrade basis naming it: ${disposition.key}`,
        };
    }
  }
  for (const key of digestByKey.keys()) {
    if (!disposed.has(key))
      return { ok: false, reason: `confirmed finding has no disposition: ${key}` };
  }
  const labelProblem = defectLabelsProblem(decision.findings.map((disposition) => {
    const { path, line, removed, reviewTarget } = digestByKey.get(disposition.key);
    return { disposition, path, line, removed, reviewTarget };
  }));
  if (labelProblem) return { ok: false, reason: labelProblem };
  const anyGating = decision.findings.some((disposition) => disposition.gating === true);
  if (anyGating && decision.verdict !== "request-changes")
    return { ok: false, reason: "a gating finding makes the verdict request-changes" };
  if (!anyGating && decision.verdict !== "clean")
    return { ok: false, reason: "with no gating finding the verdict is clean" };
  return { ok: true };
}

// The main and brief decisions share one label vocabulary. Each member is
// { disposition, path, line }, with `removed` and `reviewTarget` on a
// finding about removed code.
export function labelsAcrossDecisionsProblem(members) {
  return defectLabelsProblem(members, true);
}

// Members of a label agree on whether the author already has the defect
// at each site. Members the author has yet to hear about share one gating
// and class decision, so publication can use any of them for the defect.
function defectLabelsProblem(members, acrossDecisions = false) {
  const labelled = members.filter(({ disposition }) => typeof disposition?.defect === "string");
  return acrossDecisions
    ? alreadyRaisedAtSiteProblem(labelled, acrossDecisions) || newMembersProblem(labelled, acrossDecisions)
    : newMembersProblem(labelled, acrossDecisions) || alreadyRaisedAtSiteProblem(labelled, acrossDecisions);
}

function newMembersProblem(labelled, acrossDecisions) {
  const scope = acrossDecisions ? " across the decisions" : "";
  const callByDefect = new Map();
  for (const { disposition } of labelled) {
    if (alreadyRaised(disposition)) continue;
    const seen = callByDefect.get(disposition.defect);
    if (seen !== undefined && seen.gating !== disposition.gating)
      return `findings labelled one defect gate differently${scope}: ${disposition.defect}`;
    if (seen !== undefined && seen.class !== disposition.class)
      return `findings labelled one defect are classed differently${scope}: ${disposition.defect}`;
    callByDefect.set(disposition.defect, disposition);
  }
  return null;
}

// A site is a path and line, and for a finding about removed code the
// line is the old file's, numbered at the merge base of its review's
// target and the head: a removed line and a line of the head that share a
// number are two sites.
function siteOf({ path, line, removed, reviewTarget }) {
  return removed === true
    ? { id: [path, line, "removed", reviewTarget ?? ""], named: `removed ${path}:${line}` }
    : { id: [path, line], named: `${path}:${line}` };
}

function alreadyRaisedAtSiteProblem(labelled, acrossDecisions) {
  const raisedConflict = acrossDecisions
    ? "in one decision and new in the other"
    : "in one disposition and new in another";
  const raisedAtSite = new Map();
  for (const member of labelled) {
    const { disposition } = member;
    const site = siteOf(member);
    const id = JSON.stringify([...site.id, disposition.defect]);
    const raised = alreadyRaised(disposition);
    const seen = raisedAtSite.get(id);
    if (seen !== undefined && seen !== raised)
      return `findings labelled ${disposition.defect} at ${site.named} are already raised ${raisedConflict}`;
    raisedAtSite.set(id, raised);
  }
  return null;
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    process.stderr.write(`${label} is missing or not valid JSON: ${path}\n`);
    process.exitCode = 2;
    return undefined;
  }
}

// CLI, in the deterministic input-builder idiom: one JSON line on stdout,
// usage-exit 2 on argument errors. --digest reports the facts of a verdict.
// --validate checks a recorded decision against a fresh digest of that verdict.
function runVerdictClassificationCli(argv) {
  const usage =
    "usage: node workflows/verdict-classification.mjs --digest VERDICT_FILE [THRESHOLD]\n" +
    "       node workflows/verdict-classification.mjs --validate VERDICT_FILE DECISION_FILE [THRESHOLD]\n";
  if (argv[0] === "--digest" && (argv.length === 2 || argv.length === 3)) {
    const review = readJson(argv[1], "verdict file");
    if (review === undefined) return;
    const input = argv.length === 3 ? { review, threshold: argv[2] } : { review };
    process.stdout.write(`${JSON.stringify(verdictDigest(input))}\n`);
    return;
  }
  if (argv[0] === "--validate" && (argv.length === 3 || argv.length === 4)) {
    const review = readJson(argv[1], "verdict file");
    if (review === undefined) return;
    const decision = readJson(argv[2], "decision file");
    if (decision === undefined) return;
    const input = argv.length === 4 ? { review, threshold: argv[3] } : { review };
    const digest = verdictDigest(input);
    if (digest.status !== "complete") {
      process.stdout.write(`${JSON.stringify({ ok: false, reason: digest.reason })}\n`);
      return;
    }
    process.stdout.write(`${JSON.stringify(validateVerdictDecision(decision, digest))}\n`);
    return;
  }
  process.stderr.write(usage);
  process.exitCode = 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  runVerdictClassificationCli(process.argv.slice(2));
