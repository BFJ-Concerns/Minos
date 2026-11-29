// The verdict classification's one deterministic home. The lead's judgement
// decides what verdict a completed review earned; this module owns
// everything about that decision that is genuinely black and white: the
// mechanical digest of the adjudicated verdict the judgement is informed by,
// and the fail-closed validation of the recorded decision. Publication
// structure lives with the guarded forge commands, which consume a validated
// decision and never re-derive a classification.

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
// keeps classed findings. Any other basis for
// declassification is the mechanical binding the lead's judgement exists to
// prevent.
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

// A finding the lead classed as already raised is published and filed
// nowhere: the review comment or the filed entry it restates is the copy
// the author has.
export function alreadyRaised(disposition) {
  return Boolean(disposition) && disposition.gating === false && disposition.class === ALREADY_RAISED_CLASS;
}

// A request for a safeguard against a failure nothing in the change causes
// is likewise never published, and filed only where the repository asks for
// safeguard requests, marked apart from the defects: one filed among them is
// read later as work to do, and work done from these adds guards, checks
// and tests the project never needed. The run record keeps the finding.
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

// The mechanical facts of one completed review, computed once and consumed
// twice: the lead reads the digest to judge the verdict, and the validation
// below recomputes it to check the recorded decision against the same facts.
// `thresholdIndication` is what the configured threshold alone would say —
// advisory by design: classification is the lead's judgement, informed by
// the threshold rather than mechanically bound to it. A finding at or above
// it gates unless judged a declared out-of-scope gap, a safeguard request or
// a restatement of a finding the author already has; one below it gates
// only as a named undergrade.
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

// Fail-closed validation of the lead's recorded classification. The
// judgement is the lead's; what is validated here is only coherence that is
// black and white: the decision names this contract, states its basis,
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
  // Restatements of one defect are one call: a label whose members gate
  // or are classed differently is a decision that has not decided, and the
  // composer would publish or withhold the defect by whichever member it
  // happened to keep. A member already raised stands apart from that call:
  // the author has the defect at that site, and the defect's sites the
  // author has not been told of take the call on their own.
  const callByDefect = new Map();
  for (const disposition of decision.findings) {
    if (typeof disposition.defect !== "string" || alreadyRaised(disposition)) continue;
    const seen = callByDefect.get(disposition.defect);
    if (seen !== undefined && seen.gating !== disposition.gating)
      return { ok: false, reason: `findings labelled one defect gate differently: ${disposition.defect}` };
    if (seen !== undefined && seen.class !== disposition.class)
      return { ok: false, reason: `findings labelled one defect are classed differently: ${disposition.defect}` };
    callByDefect.set(disposition.defect, disposition);
  }
  // Whether the author already has a defect is a fact about its site, so
  // the findings a label names at one site take one answer: where one is
  // already raised and the other is not, the decision would count the
  // defect as said and post it again at the same line. Findings no label
  // joins are separate findings, whatever their titles.
  const raisedBySite = new Map();
  for (const disposition of decision.findings) {
    if (typeof disposition.defect !== "string") continue;
    const { path, line } = digestByKey.get(disposition.key);
    const id = JSON.stringify([path, line, disposition.defect]);
    const seen = raisedBySite.get(id);
    if (seen !== undefined && seen !== alreadyRaised(disposition))
      return { ok: false, reason: `findings labelled ${disposition.defect} at ${path}:${line} are already raised in one disposition and new in another` };
    raisedBySite.set(id, alreadyRaised(disposition));
  }
  const anyGating = decision.findings.some((disposition) => disposition.gating === true);
  if (anyGating && decision.verdict !== "request-changes")
    return { ok: false, reason: "a gating finding makes the verdict request-changes" };
  if (!anyGating && decision.verdict !== "clean")
    return { ok: false, reason: "with no gating finding the verdict is clean" };
  return { ok: true };
}

// A `defect` label is the one thing that joins findings of the two
// decisions a run can hold, the main review's and the brief stage's, so
// the label's rules hold across them as they hold within one: the label's
// findings at one site take one answer on whether they are already raised,
// and those not already raised gate and are classed alike. Each member is
// a disposition from either decision with its finding's `path` and `line`.
// Returns the first rule broken, or null.
export function labelsAcrossDecisionsProblem(members) {
  const labelled = members.filter(({ disposition }) => typeof disposition?.defect === "string");
  const raisedAtSite = new Map();
  for (const { disposition, path, line } of labelled) {
    const id = JSON.stringify([path, line, disposition.defect]);
    const seen = raisedAtSite.get(id);
    if (seen !== undefined && seen !== alreadyRaised(disposition))
      return `findings labelled ${disposition.defect} at ${path}:${line} are already raised in one decision and new in the other`;
    raisedAtSite.set(id, alreadyRaised(disposition));
  }
  const callByDefect = new Map();
  for (const { disposition } of labelled) {
    if (alreadyRaised(disposition)) continue;
    const seen = callByDefect.get(disposition.defect);
    if (seen !== undefined && seen.gating !== disposition.gating)
      return `findings labelled one defect gate differently across the decisions: ${disposition.defect}`;
    if (seen !== undefined && seen.class !== disposition.class)
      return `findings labelled one defect are classed differently across the decisions: ${disposition.defect}`;
    callByDefect.set(disposition.defect, disposition);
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
// usage-exit 2 on argument errors. --digest hands the lead the mechanical
// facts; --validate checks a recorded decision against a fresh digest of the
// same verdict, so publication can require a validated decision as data.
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
