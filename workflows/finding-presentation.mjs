// The one authority for what Minos publishes about its review. Every
// plain-Node producer of review material — the publication composer and
// the issue-log filing above all — renders through this module, so what a
// review body says, what a finding comment carries, how an issue-log entry
// reads and which material may be published cannot drift between
// producers. The summary comment's parts (summary-comment.mjs) are
// composed apart and take this module's wording helpers.
//
// Payload text is author-facing. Operator material — confidence values,
// probe questions and unit concerns, worker labels — belongs in the run
// record and never enters a payload here: the author reads what the
// finding is, how much it matters, and whether it blocks, not how the
// service convinced itself of it. How a review body and a finding comment
// are laid out is the repository's to choose by template
// (publication-layout.mjs); what they say is this module's.

import { PLACE_LIST_PATTERN, REMOVED_MARK, placeListMarkdown, readPlaceList } from "./finding-places.mjs";
import { FINDING_COMMENT, MAXIMUM_COMMENT_CHARACTERS, REVIEW_BODY, composeText, outputSettings } from "./publication-layout.mjs";

// A prose location is trustworthy only when it names this finding's anchor.
// Path syntax is repository-relative (a directory or filename extension), or
// the exact anchored path for extensionless root files. URL tokens are kept
// whole so neither their port nor a path inside them becomes a citation.
// Numeric diagnostic columns belong to the location token: stripping a line
// consumes them too, so a column never becomes a new line citation.
// This is lexical normalisation: it never reads files or guesses a new line.
function normaliseProse(text, finding) {
  return String(text).replace(
    /(?:[a-z][a-z0-9+.-]*:\/\/|\/\/)[^\s`"'()[\]{}<>]+|([^\s`"'()[\]{}<>:;,!?*]+):(\d+)(?:-(\d+))?(?::\d+)*/gi,
    (citation, path, line, endLine) => {
      if (path === undefined) return citation;
      const isPath = path === finding.path || path.includes("/") || /\.[a-z][a-z0-9]*$/i.test(path);
      if (!isPath) return citation;
      const ownAnchor = path === finding.path && Number(line) === finding.line;
      const ownRange = endLine === undefined ||
        (Number.isInteger(finding.endLine) && finding.endLine > finding.line && Number(endLine) === finding.endLine);
      return ownAnchor && ownRange ? citation : path;
    },
  );
}

function modelAttribution(model) {
  if (!model || typeof model !== "object") return null;
  if (typeof model.resolvedModel === "string" && model.resolvedModel !== "") {
    if (typeof model.pinnedModel === "string" && model.pinnedModel !== "" && model.pinnedModel !== model.resolvedModel)
      return `\`${model.resolvedModel}\` (pinned \`${model.pinnedModel}\`)`;
    return `\`${model.resolvedModel}\``;
  }
  if (typeof model.pinnedModel === "string" && model.pinnedModel !== "") return `\`${model.pinnedModel}\``;
  return null;
}

// One quiet provenance line: both families on one line, or nothing
// when the run record carries no model evidence for either.
function provenance(finding) {
  const proposingModel = modelAttribution(finding.proposingModel);
  const verifyingModel = modelAttribution(finding.verifyingModel);
  if (!proposingModel || !verifyingModel) return "";
  return `Proposed by ${proposingModel}; verified by ${verifyingModel}.`;
}

// A finding comment's first line is its structural grammar: whether it
// blocks and how severe it is, before its title. Readers of what Minos
// posted earlier rely on it (earlier-minos-findings.mjs), so it is written
// above the template's text and no template can move or reword it.
const BLOCKING_LABEL = "Blocking";
const ADVISORY_LABEL = "Advisory";

function findingOpening(label, severity, title) {
  return `**${label} · ${severity}: ${title}**`;
}

// What a published finding's first line says: whether it blocks and, where
// the line reads whole, its title.
export function readFindingOpening(text) {
  const opening = String(text).trimStart();
  const title = opening.match(/^\*\*(?:Blocking|Advisory) · [^:\r\n]+: (.+)\*\*(?:\r?\n|$)/)?.[1];
  return { blocking: opening.startsWith(`**${BLOCKING_LABEL}`), ...(title ? { title } : {}) };
}

// The other sites a published finding's "Also at" line names, as place
// texts (finding-places.mjs), wherever a layout placed or styled that
// line; a finding with none gives an empty object.
export function readFindingSites(text) {
  const line = String(text).match(new RegExp(`Also at: (${PLACE_LIST_PATTERN})\\.`))?.[1];
  if (!line) return {};
  const alsoAt = readPlaceList(line);
  return alsoAt.length > 0 ? { alsoAt } : {};
}

function hasOtherSites(finding) {
  return Array.isArray(finding.alsoAt) && finding.alsoAt.length > 0;
}

// The parts of a finding comment below its opening line, as the
// finding-comment template places them.
const FINDING_PARTS = {
  explanation: (finding) => normaliseProse(finding.explanation, finding),
  "also-raised": (finding) => Array.isArray(finding.alsoRaisedBy) && finding.alsoRaisedBy.length > 0
    ? `Also raised by: ${finding.alsoRaisedBy.map((source) => normaliseProse(source, finding)).join(", ")}.`
    : "",
  // The other sites of a defect the decision merged here, each saying
  // whether it is a removed line; literal sites, never normalised to this
  // comment's anchor.
  "also-at": (finding) => hasOtherSites(finding)
    ? `Also at: ${placeListMarkdown(finding.alsoAt)}.`
    : "",
  "see-also": (finding) => Array.isArray(finding.crossReferences) && finding.crossReferences.length > 0
    ? `See also on this line: ${finding.crossReferences.map((title) => `"${normaliseProse(title, finding)}"`).join(", ")}.`
    : "",
  attribution: provenance,
};

// The finding itself and the models that proposed and verified it, which
// every published finding names.
const FINDING_REQUIRED = ["explanation", "attribution"];

// A finding comment uses the validated disposition from verdict
// classification. An absent disposition renders as advisory. `settings` are
// the run's output settings (publication-layout.mjs), and each
// presentation problem met is pushed onto `problems`. A finding about
// removed code cites its line at the merge base of the reviewed range's
// target and head, so its comment carries `reviewTarget`, the target of
// the review that raised it, for the service to place the line on the pull
// request's own diff.
export function findingComment(finding, disposition = null, { settings = outputSettings(), problems = [], reviewTarget } = {}) {
  const gating = Boolean(disposition && disposition.gating === true);
  const label = gating ? BLOCKING_LABEL : ADVISORY_LABEL;
  const opening = findingOpening(label, finding.severity, normaliseProse(finding.title, finding));
  const required = hasOtherSites(finding) ? [...FINDING_REQUIRED, "also-at"] : FINDING_REQUIRED;
  const composed = composeText(FINDING_COMMENT, FINDING_PARTS, finding, {
    required, settings, maximum: MAXIMUM_COMMENT_CHARACTERS - opening.length - 2,
  });
  problems.push(...composed.problems);
  const comment = {
    path: finding.path,
    body: composed.text === "" ? opening : `${opening}\n\n${composed.text}`,
    line: finding.line,
  };
  // A finding about a range says so, so the forge boundary can cover the
  // lines it concerns rather than only the first of them.
  if (Number.isInteger(finding.endLine) && finding.endLine > finding.line)
    comment.end_line = finding.endLine;
  if (finding.removed === true) {
    if (typeof reviewTarget !== "string" || reviewTarget === "")
      throw new Error(`the finding about removed code at ${finding.path}:${finding.line} has no reviewed target to place its line by`);
    comment.removed = true;
    comment.review_target = reviewTarget;
  }
  return comment;
}

function severityRollUp(findings) {
  const counts = new Map();
  for (const finding of findings) counts.set(finding.severity, (counts.get(finding.severity) || 0) + 1);
  return ["Critical", "High", "Medium", "Low"]
    .filter((severity) => counts.has(severity))
    .map((severity) => `${counts.get(severity)} ${severity}`)
    .join(", ");
}

export function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function short(sha) {
  return typeof sha === "string" && sha.length >= 7 ? sha.slice(0, 7) : String(sha);
}

// The parts of the review body, as the review-body template places them.
// The review names the blocking findings; advice is filed, not posted.
// Brief names preserve the repository criteria.
const REVIEW_PARTS = {
  headline: () => "**Changes need attention.**",
  reviewed: ({ reviewed, target = reviewed.target }) => {
    const head = short(reviewed.head);
    const base = short(reviewed.target);
    return reviewed.target === target
      ? `Reviewed head \`${head}\` against target \`${base}\`.`
      : `Reviewed what changed from earlier head \`${base}\` to \`${head}\`. The pull request targets \`${short(target)}\`.`;
  },
  briefs: ({ briefsRan = [] }) => briefsRan.length > 0
    ? `Briefs applied: ${briefsRan.map((brief) => codeSpan(brief)).join(", ")}.`
    : "",
  findings: ({ findings }) => {
    if (findings.length === 0) return "No blocking findings.";
    const files = [...new Set(findings.map((finding) => finding.path))].sort();
    return `${plural(findings.length, "blocking finding")} (${severityRollUp(findings)}) ` +
      `in ${files.map((file) => codeSpan(file)).join(", ")}, each anchored inline where the diff allows; ` +
      `${findings.length === 1 ? "it" : "they"} must be resolved before this review approves.`;
  },
  scope: ({ reviewed }) =>
    `This review applies to head \`${short(reviewed.head)}\`.`,
};

// The count of blocking findings and the files they sit in, which every
// review body states.
const REVIEW_REQUIRED = ["findings"];

// Room left below the review body for what the service appends when it
// posts the review besides folded findings: the folded section's heading,
// the round advice, the signing model and the head-and-target record.
const REVIEW_FOOTER_ALLOWANCE = 2_000;

// What one finding comment adds to the review body if the service cannot
// anchor it inline and folds it there under a `#### `path` lines N-M`
// heading (`foldedReviewComments` in internal/shell/review_anchoring.go).
function foldedLength(comment) {
  return comment.path.length + comment.body.length + (comment.removed ? 80 : 40);
}

// The review body uses the reviewed range and, when supplied, the pull
// request target. The review-body template lays it out under `settings`
// and each presentation problem is pushed onto `problems`. At posting
// time the service appends the round advice, the findings it could not
// anchor inline and the head-and-target record. Which findings fold is known only then,
// so a repository's template is held to the room left with every one of
// `comments` (the review's finding comments) folded.
export function reviewBody(facts, { settings = outputSettings(), problems = [], comments = [] } = {}) {
  const folded = comments.reduce((total, comment) => total + foldedLength(comment), 0);
  const maximum = Math.max(0, MAXIMUM_COMMENT_CHARACTERS - REVIEW_FOOTER_ALLOWANCE - folded);
  const composed = composeText(REVIEW_BODY, REVIEW_PARTS, facts, { required: REVIEW_REQUIRED, settings, maximum });
  problems.push(...composed.problems);
  return composed.text;
}

// Prose folded into one list item: multi-line text stays inside the item,
// and the text ends as a sentence so what follows it reads as the next one.
function sentence(text) {
  const folded = String(text).trim().replace(/\n/g, "\n  ");
  return /[.!?]$/.test(folded) ? folded : `${folded}.`;
}

// The other sites an issue-log entry names after its own place `place`
// (`path:line`, as its marker gives it): the ", also at" list issueLogEntry
// writes for a merged finding, after what it says of a removed own place,
// as place texts (finding-places.mjs). An entry naming none gives an empty
// list.
export function readEntrySites(entry, place) {
  // The place follows the bold title. A citation inside the title can
  // look like that opening too, so require the attached site list.
  const opening = `** (\`${place}\``;
  const sites = new RegExp(`^(?:, a line the change removed, numbered as at [^,)]+)?, also at (${PLACE_LIST_PATTERN})(?=; also raised by |\\) — )`);
  for (const suffix of String(entry).split(opening).slice(1)) {
    const list = suffix.match(sites)?.[1];
    if (list) return readPlaceList(list);
  }
  return [];
}

// A removed entry names the commit in which its line is numbered. A
// record without that commit describes how it can be found.
function removedPlace(entry) {
  if (entry.removed !== true) return "";
  if (entry.numberedAt) return `, a line the change removed, numbered as at ${entry.numberedAt.slice(0, 12)}`;
  if (typeof entry.reviewTarget !== "string" || entry.reviewTarget === "")
    throw new Error(`the entry about removed code at ${entry.path}:${entry.line} has no reviewed target to number its line by`);
  return `, a line the change removed, numbered as at the merge base of ${entry.reviewTarget.slice(0, 12)} and the head`;
}

export function guidanceDiagnosticTitle(entry) {
  return `Guidance source misconfiguration: ${entry.sourceRepository || entry.repository}:${entry.path}`;
}

// One issue-log entry: a Markdown list item the project's triage reads cold,
// carrying the entry's kind, severity where it has one, title, site,
// explanation, provenance where the run recorded it, and its source. An
// observation says that it was never verified, so triage does not read it
// as a confirmed defect.
export function issueLogEntry(entry, attribution) {
  // A confirmed finding that does not block: advice on a defect, or a
  // safeguard request, which says it is no defect.
  if (entry.kind === "advisory-finding" || entry.kind === "safeguard-request") {
    const attributionLine = provenance(entry);
    const alsoAt = Array.isArray(entry.alsoAt) && entry.alsoAt.length > 0
      ? `, also at ${placeListMarkdown(entry.alsoAt)}`
      : "";
    const alsoRaised = Array.isArray(entry.alsoRaisedBy) && entry.alsoRaisedBy.length > 0
      ? `; also raised by ${entry.alsoRaisedBy.map((source) => normaliseProse(source, entry)).join(", ")}`
      : "";
    const [label, note] = entry.kind === "safeguard-request"
      ? ["Safeguard request", " This asks for a safeguard against a failure nobody has observed: a hardening suggestion, not a defect."]
      : ["Advisory", ""];
    return (
      `- **${label} · ${entry.severity}: ${normaliseProse(entry.title, entry)}** (\`${entry.path}:${entry.line}\`${removedPlace(entry)}${alsoAt}${alsoRaised}) — ${sentence(normaliseProse(entry.explanation, entry))}` +
      `${note}${attributionLine === "" ? "" : ` ${attributionLine}`} ${attribution}.`
    );
  }
  if (entry.kind === "out-of-scope-observation" || entry.kind === "verification-observation") {
    const origin = entry.kind === "verification-observation"
      ? "A verifier raised this in the last round. Nobody independently checked it."
      : "A reviewer noticed this outside the change under review; nobody checked it.";
    return (
      `- **Unverified observation: ${normaliseProse(entry.title, entry)}** (\`${entry.path}:${entry.line}\`${removedPlace(entry)}) — ${sentence(normaliseProse(entry.explanation, entry))}` +
      ` ${origin} ${attribution}.`
    );
  }
  if (entry.kind === "unsettled-finding") {
    const openFact = entry.outsideFact ? ` It rests on a fact the repository does not show: ${sentence(normaliseProse(entry.outsideFact, entry))}` : "";
    const settle = entry.wouldSettle ? ` What would settle it: ${sentence(normaliseProse(entry.wouldSettle, entry))}` : "";
    return (
      `- **Unsettled · ${entry.severity}: ${normaliseProse(entry.title, entry)}** (\`${entry.path}:${entry.line}\`${removedPlace(entry)}) — ${sentence(normaliseProse(entry.explanation, entry))}` +
      `${openFact}${settle} A verifier could neither confirm nor refute this from the repository, so it is an open question, not a confirmed defect. ${attribution}.`
    );
  }
  if (entry.kind === "review-brief-misconfiguration") {
    return `- **Review brief misconfiguration: ${entry.title}** (\`${entry.brief}\`) — ${sentence(entry.reason)} ${attribution}.`;
  }
  if (entry.kind === "guidance-source-misconfiguration") {
    const guidance = entry.origin === "checked-in" ? "checked-in guidance"
      : entry.origin === "configured" ? "configured guidance" : "guidance";
    return `- **${guidanceDiagnosticTitle(entry)}** — Could not read ${guidance} for ${entry.repository} (${entry.reason}). ${attribution}.`;
  }
  throw new Error(`unknown entry kind ${String(entry.kind)}`);
}

// Literal titles and paths may themselves contain Markdown code spans.
export function codeSpan(text) {
  const value = text.replace(/[\r\n]+/g, " ");
  const longest = Math.max(0, ...[...value.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = longest > 0 || (value.startsWith(" ") && value.endsWith(" ") && value.trim() !== "");
  return !pad ? `${fence}${value}${fence}` : `${fence} ${value} ${fence}`;
}

export function placeMarkdown({ path, line, removed }) {
  return `${codeSpan(`${path}:${line}`)}${removed === true ? REMOVED_MARK : ""}`;
}
