#!/usr/bin/env node

// The publication composer: the one deterministic step between the run's
// validated verdicts and what leaves the run. It turns the adjudicated
// verdicts and classification decisions into the files the guarded forge
// review command posts and the material for the configured filing destination.
//
// The pull request carries what blocks it and nothing else: a
// request-changes review holds the gating findings, and a clean result
// writes no review. Every other confirmed finding is advice, and goes to
// the configured filing destination on either outcome, where the project
// weighs it in its own time. So do the unverified observations reviewers
// made outside the change or in the last round, and the findings a
// verifier left unsettled, marked as open questions and never as defects. One defect leaves the run
// once: findings the decisions label as one defect, in one group or across
// the two, merge on that judgement, whatever their sites and titles, and
// findings no label joins are published as each was classified, however
// alike their sites and titles.
// A finding classed as already raised or as a gap the description
// declares leaves the run on neither surface: the plan counts it and
// nothing more. One classed as speculative hardening, a request for a
// safeguard against a failure nobody has observed, is counted the same way
// unless the repository files safeguard requests
// (MINOS_FILE_SAFEGUARD_REQUESTS is `true`): then it goes to the filing
// destination as a safeguard request, marked apart from the defects, and
// still never to the review.
//
// Usage:
//   compose-review-publication.mjs [--outstanding OUTSTANDING] [--held-back HELD_BACK] OUTPUT_DIR ORIENTATION THRESHOLD MAIN_VERDICT MAIN_DECISION [BRIEF_VERDICT BRIEF_DECISION]
//
// OUTSTANDING is a JSON list of the blocking findings earlier rounds
// confirmed that still stand, each naming its path and line, `removed`
// where that line is a removed one, and, in `alsoAt`, any other sites as
// place texts (finding-places.mjs): unverified
// material is kept from their places as from this round's confirmed
// findings', so nothing Minos confirmed is filed as unchecked.
//
// HELD_BACK is a JSON list of the round's unverified entries that are not
// to be filed, each named by its path and line, and `removed` where that
// line is a removed one: those judged to repeat a
// problem already on file or told earlier in the round, or all of them
// where that could not be judged (run-steps/settle-filing-repeats.mjs).
// The plan counts them and they leave the run on no surface. A place that
// names none of the round's unverified entries stops the composer.
//
// Writes OUTPUT_DIR/publication-plan.json — an ordered list of posts, each
// naming its body file, comments file and the verdict argument for
// `minos forge review`, and the triage entries file — beside the files it
// names, and the presentation problems the repository's output settings
// met (`problems`). ORIENTATION is setup's workspace record: each guidance
// source it could not read becomes a configuration diagnostic for the filing
// destination on any published outcome, never a finding. A decision that does not validate against its verdict stops the
// composer with exit 1 and nothing written: nothing leaves the run from an
// unvalidated decision.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { withOccurrences } from "./filing-destination.mjs";
import { findingComment, reviewBody } from "./finding-presentation.mjs";
import { promptSettingsFromEnvironment } from "./prompt-settings.mjs";
import { outputSettings } from "./publication-layout.mjs";
import { parsePlace, placeKey, placeText, placesOf } from "./finding-places.mjs";
import { OBSERVATION_KINDS, unverifiedEntries } from "./unverified-entries.mjs";
import { SEVERITY, alreadyRaised, declaredOutOfScope, findingKey, labelsAcrossDecisionsProblem, normalisedTitle, speculativeHardening, validateVerdictDecision, verdictDigest } from "./verdict-classification.mjs";

// Each option is given at most once, ahead of the positional arguments.
const OPTIONS = ["--outstanding", "--held-back"];
const argv = process.argv.slice(2);
const options = {};
while (OPTIONS.includes(argv[0]) && !Object.hasOwn(options, argv[0])) {
  const [name, path] = argv.splice(0, 2);
  options[name] = path;
}
if ((argv.length !== 5 && argv.length !== 7) || argv.some((argument) => OPTIONS.includes(argument))) {
  process.stderr.write(
    "usage: node workflows/compose-review-publication.mjs [--outstanding OUTSTANDING] [--held-back HELD_BACK] OUTPUT_DIR ORIENTATION THRESHOLD MAIN_VERDICT MAIN_DECISION [BRIEF_VERDICT BRIEF_DECISION]\n",
  );
  process.exit(2);
}
const { "--outstanding": outstandingPath, "--held-back": heldBackPath } = options;
const [outputDir, orientationPath, threshold, mainVerdictPath, mainDecisionPath, briefVerdictPath, briefDecisionPath] = argv;

// The setting the prompts read too, so a run's reviewers and its filing
// never disagree on it; unset, as when the composer runs by hand, it is
// off, the setting's documented default.
const fileSafeguardRequests = (() => {
  try {
    return promptSettingsFromEnvironment()["file-safeguard-requests"] === "true";
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
})();

function readJson(path, label, failureExit = 2) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    process.stderr.write(`${label} is missing or not valid JSON: ${path} (${error.message})\n`);
    process.exit(failureExit);
  }
}

// A group is one verdict the run holds: the complete adjudicated verdict
// and the validated decision over its confirmed findings.
function loadGroup(name, verdictPath, decisionPath) {
  const verdict = readJson(verdictPath, `${name} verdict`);
  const decision = readJson(decisionPath, `${name} decision`);
  const digest = verdictDigest({ review: verdict, threshold });
  if (digest.status !== "complete") {
    process.stderr.write(`${name} verdict cannot be digested: ${digest.reason}\n`);
    process.exit(1);
  }
  const validation = validateVerdictDecision(decision, digest);
  if (!validation.ok) {
    process.stderr.write(`${name} decision does not validate: ${validation.reason}\n`);
    process.exit(1);
  }
  // Dispositions are keyed exactly as the digest keys findings, so a
  // gating call can never fail to find its finding.
  const dispositions = new Map(decision.findings.map((disposition) => [disposition.key, disposition]));
  const dispositionOf = (finding) => dispositions.get(findingKey(finding)) || null;
  return {
    verdict,
    dispositions,
    dispositionOf,
    findings: verdict.confirmedFindings.map((finding) => ({ ...finding })),
  };
}

// Setup's orientation names the workspace path under `repository`; the
// reviewed repository's forge identity is its `source` owner and name.
function readOrientation(path) {
  const orientation = readJson(path, "orientation", 1);
  const misconfigurations = orientation?.misconfigurations ?? [];
  const malformed = !Array.isArray(misconfigurations) || misconfigurations.some((entry) =>
    entry?.kind === "guidance-source" && (typeof entry.source?.path !== "string" || typeof entry.reason !== "string"));
  const { owner, repo } = orientation?.source ?? {};
  if (malformed || (misconfigurations.length > 0 && (typeof owner !== "string" || typeof repo !== "string"))) {
    process.stderr.write(`orientation misconfigurations are malformed: ${path}\n`);
    process.exit(1);
  }
  return { repository: `${owner}/${repo}`, workspace: orientation?.repository, misconfigurations };
}
const orientation = readOrientation(orientationPath);
const guidanceMisconfigurations = orientation.misconfigurations;

// A place given as fields: a path, a line, and `removed`, true or absent.
const isPlace = (place) => typeof place?.path === "string" && Number.isInteger(place.line) &&
  (place.removed === undefined || typeof place.removed === "boolean");

// The places of the blocking findings earlier rounds left open.
function readOutstanding(path) {
  if (path === undefined) return [];
  const outstanding = readJson(path, "outstanding findings");
  if (!Array.isArray(outstanding) || outstanding.some((finding) =>
    !isPlace(finding) ||
    (finding.alsoAt !== undefined && (!Array.isArray(finding.alsoAt) ||
      finding.alsoAt.some((at) => parsePlace(at) === null))))) {
    process.stderr.write(`outstanding findings must be a list naming each one's path and line, whether that line was removed, and any other sites as path:line or path:line (removed): ${path}\n`);
    process.exit(1);
  }
  return outstanding;
}
const outstanding = readOutstanding(outstandingPath);

// The places of the unverified entries that are not to be filed.
function readHeldBack(path) {
  if (path === undefined) return [];
  const heldBack = readJson(path, "held-back entries");
  if (!Array.isArray(heldBack) || heldBack.some((entry) => !isPlace(entry))) {
    process.stderr.write(`held-back entries must be a list naming each one's path and line, and whether that line was removed: ${path}\n`);
    process.exit(1);
  }
  return heldBack;
}
const heldBack = readHeldBack(heldBackPath);

const main = loadGroup("main", mainVerdictPath, mainDecisionPath);
const brief = briefVerdictPath ? loadGroup("brief", briefVerdictPath, briefDecisionPath) : null;

function refuse(reason) {
  process.stderr.write(`${reason}\n`);
  process.exit(1);
}

function nameSource(finding, source) {
  if (source === finding.source || (finding.alsoRaisedBy || []).includes(source)) return;
  finding.alsoRaisedBy = [...(finding.alsoRaisedBy || []), source];
}

// Adds `sites`, as place texts, to a finding's other sites, each place
// once and never its own: a removed line and a line of the head that share
// a path and number are both kept.
function mergeSites(finding, sites) {
  const own = placeKey(finding);
  const otherSites = new Map();
  for (const at of [...(finding.alsoAt || []), ...sites]) {
    const key = placeKey(parsePlace(at));
    if (key !== own && !otherSites.has(key)) otherSites.set(key, at);
  }
  if (otherSites.size > 0) finding.alsoAt = [...otherSites.values()];
  else delete finding.alsoAt;
}

const groups = [main, brief].filter(Boolean);

// Restatements the classification judged. Dispositions carrying the same `defect`
// label — in one decision or across the two — describe one defect, which
// the composer publishes once at its highest-severity member (the main
// group's, then the first path, the lowest line, the title and the key, on
// ties, so the listing order never picks it), naming every site its
// members name and the groups that also raised it. Members gate
// and are classed alike: the validator holds that within one decision, and
// `labelsAcrossDecisionsProblem` across the two, so the canonical
// member's own disposition is the defect's. A member already raised merges into
// nothing: the author has the defect at that site, so it is counted and
// not said again, while the label's other members carry the defect's call
// at the sites the author has not been told of.
//
// Whether the author already has the defect is a fact about a site, so a
// label's findings at one line take one answer on it across the decisions
// too: an already-raised member set aside beside a gating one at the same
// line would post again what the author has.
const labelProblem = labelsAcrossDecisionsProblem(groups.flatMap((group) =>
  group.findings.map((finding) => ({
    disposition: group.dispositionOf(finding), path: finding.path, line: finding.line,
    ...(finding.removed === true ? { removed: true, reviewTarget: group.verdict.reviewed?.target } : {}),
  }))));
if (labelProblem) refuse(labelProblem);
const byDefect = new Map();
for (const group of groups)
  for (const finding of group.findings) {
    const disposition = group.dispositionOf(finding);
    const label = disposition?.defect;
    if (typeof label !== "string" || alreadyRaised(disposition)) continue;
    byDefect.set(label, [...(byDefect.get(label) || []), { group, finding }]);
  }
for (const [label, members] of byDefect) {
  if (members.length < 2) continue;
  members.sort((a, b) =>
    SEVERITY[b.finding.severity] - SEVERITY[a.finding.severity]
    || groups.indexOf(a.group) - groups.indexOf(b.group)
    || a.finding.path.localeCompare(b.finding.path)
    || a.finding.line - b.finding.line
    || normalisedTitle(a.finding).localeCompare(normalisedTitle(b.finding))
    || findingKey(a.finding).localeCompare(findingKey(b.finding)));
  const [{ finding: canonical }, ...restatements] = members;
  mergeSites(canonical, restatements.flatMap(({ finding }) => [placeText(finding), ...(finding.alsoAt || [])]));
  for (const { group, finding } of restatements) {
    for (const source of [finding.source, ...(finding.alsoRaisedBy || [])]) nameSource(canonical, source);
    group.findings = group.findings.filter((other) => other !== finding);
  }
}

const groupOf = (finding) => groups.find((group) => group.findings.includes(finding));
// A finding about removed code is numbered at the merge base of its own
// review's target and the head, so every place it is published or filed
// carries that target.
const reviewTargetOf = (finding) => finding.removed === true ? { reviewTarget: groupOf(finding).verdict.reviewed?.target } : {};
const dispositionOf = (finding) => groupOf(finding).dispositionOf(finding);
// What the author already has or has declared is not said again, and a
// safeguard nothing in the change calls for is not handed on as work unless
// the repository asks for safeguard requests: these findings were
// confirmed, so they are counted, and they reach no review, and no filing
// but that one.
const confirmed = groups.flatMap((group) => group.findings);
const surfacesNowhere = (disposition) =>
  alreadyRaised(disposition) || speculativeHardening(disposition) || declaredOutOfScope(disposition);
const findings = confirmed.filter((finding) => !surfacesNowhere(dispositionOf(finding)));
const safeguardRequests = fileSafeguardRequests
  ? confirmed.filter((finding) => speculativeHardening(dispositionOf(finding)))
  : [];
const blocking = findings.filter((finding) => dispositionOf(finding)?.gating === true);
const advisory = findings.filter((finding) => dispositionOf(finding)?.gating !== true);
const verdict = blocking.length > 0 ? "request-changes" : "clean";

// Distinct blocking findings at one site name their neighbours, so a
// comment only ever points at another comment on the pull request;
// duplicates were merged above. A merged defect is present at every site
// it was raised at, so a finding anchored where one of its restatements
// was names it too.
const bySite = new Map();
for (const finding of blocking)
  for (const key of placesOf(finding)) bySite.set(key, [...(bySite.get(key) || []), finding]);
for (const finding of blocking) {
  const neighbours = bySite.get(placeKey(finding)).filter((other) => other !== finding);
  if (neighbours.length > 0) finding.crossReferences = neighbours.map((other) => other.title);
}

// The repository's output settings lay the review out; what a template
// or a setting could not be used for is a presentation problem the plan
// carries for the run report, never a reason to stop.
const layout = { problems: [] };
try {
  layout.settings = outputSettings();
} catch (error) {
  layout.settings = outputSettings({});
  layout.problems.push(`The output settings could not be read, so the shipped layout was used: ${error.message}`);
}

// The round's unverified material, one entry for a place and none where
// anything confirmed stands (unverified-entries.mjs), less the entries
// held back. A place holds one such entry, so a place names it; one that
// names none was not read from this round's selection, and filing on it
// would let through the entry it was meant to hold.
const selected = unverifiedEntries(groups.map((group) => group.verdict), outstanding);
const heldPlaces = new Set(heldBack.map(placeKey));
const selectedPlaces = new Set(selected.map(placeKey));
const unknown = heldBack.find((entry) => !selectedPlaces.has(placeKey(entry)));
if (unknown) refuse(`a held-back entry names no unverified entry of this round: ${placeText(unknown)}`);
const unverified = selected.filter((entry) => !heldPlaces.has(placeKey(entry)));

const reviewed = main.verdict.reviewed;
mkdirSync(outputDir, { recursive: true });
const posts = [];
if (verdict === "request-changes") {
  const body = join(outputDir, "main-review.md");
  const comments = join(outputDir, "main-review-comments.json");
  const findingComments = blocking.map((finding) => findingComment(finding, dispositionOf(finding), {
    ...layout, ...reviewTargetOf(finding),
  }));
  writeFileSync(body, `${reviewBody({
    reviewed, target: process.env.MINOS_TARGET_SHA || undefined, findings: blocking,
    briefsRan: (brief?.verdict.ran || []).map((entry) => entry.brief),
  }, { ...layout, comments: findingComments })}\n`);
  writeFileSync(comments, `${JSON.stringify(findingComments)}\n`);
  posts.push({ review: "main", verdict, body, comments });
}

// The reviewed range can start at a different target for the main and
// brief reviews. Both end at the run head. Resolve each start once in the
// workspace before handing the entries to the filing destinations.
const numberingCommits = new Map();
function numberRemovedEntry(entry) {
  if (entry.removed !== true || !entry.reviewTarget) return entry;
  const target = entry.reviewTarget;
  if (!numberingCommits.has(target)) {
    let base;
    try {
      if (!orientation.workspace) throw new Error("the orientation names no workspace");
      base = execFileSync("git", ["merge-base", "--", target, reviewed.head], {
        cwd: orientation.workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    } catch {
      layout.problems.push(`Could not resolve the commit numbering filed removed lines for review target ${target.slice(0, 12)}.`);
    }
    numberingCommits.set(target, base);
  }
  const numberedAt = numberingCommits.get(target);
  return numberedAt ? { ...entry, numberedAt } : entry;
}

const triageEntries = [
  ...withOccurrences([
    ...advisory.map((finding) => ({ ...finding, ...reviewTargetOf(finding), kind: "advisory-finding" })),
    ...safeguardRequests.map((finding) => ({ ...finding, ...reviewTargetOf(finding), kind: "safeguard-request" })),
  ]),
  ...unverified,
].map(numberRemovedEntry);
for (const group of groups)
  for (const misconfiguration of group.verdict.misconfigurations || [])
    triageEntries.push({ ...misconfiguration, kind: "review-brief-misconfiguration" });
for (const misconfiguration of guidanceMisconfigurations)
  if (misconfiguration.kind === "guidance-source")
    triageEntries.push({
      kind: "guidance-source-misconfiguration",
      repository: orientation.repository,
      sourceRepository: misconfiguration.source.repository || null,
      path: misconfiguration.source.path,
      reason: misconfiguration.reason,
      origin: misconfiguration.origin,
    });
const triagePath = join(outputDir, "triage-entries.json");
writeFileSync(triagePath, `${JSON.stringify(triageEntries)}\n`);
const planDocument = {
  kind: "minos-publication-plan-v1",
  verdict,
  head: reviewed.head,
  target: reviewed.target,
  posts,
  problems: [...new Set(layout.problems)],
  alreadyRaised: confirmed.filter((finding) => alreadyRaised(dispositionOf(finding))).length,
  speculativeHardening: confirmed.filter((finding) => speculativeHardening(dispositionOf(finding))).length,
  declaredOutOfScope: confirmed.filter((finding) => declaredOutOfScope(dispositionOf(finding))).length,
  heldBackUnverified: selected.length - unverified.length,
  triage: {
    entries: triagePath,
    advisory: triageEntries.filter((entry) => entry.kind === "advisory-finding").length,
    safeguardRequests: triageEntries.filter((entry) => entry.kind === "safeguard-request").length,
    unsettled: triageEntries.filter((entry) => entry.kind === "unsettled-finding").length,
    observations: triageEntries.filter((entry) => OBSERVATION_KINDS.includes(entry.kind)).length,
    misconfigurations: triageEntries.filter((entry) => entry.kind === "review-brief-misconfiguration").length,
    guidanceMisconfigurations: triageEntries.filter((entry) => entry.kind === "guidance-source-misconfiguration").length,
  },
};
writeFileSync(join(outputDir, "publication-plan.json"), `${JSON.stringify(planDocument, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(planDocument)}\n`);
