// The summary comment's text: the one comment Minos keeps on a pull
// request, created at the first claim and edited in place ever after.
//
// The text is made of parts. A part is one element of the comment under a
// name, rendered from the facts a run holds about the head: PARTS maps
// each name to its renderer, `(facts) => Markdown`, which returns "" when
// it has nothing to say. The template
// (publication-templates/summary-comment.md) places each part by a
// `{{name}}` slot. A new element of the comment is therefore one renderer
// here and one slot in the template. How a repository lays the comment out
// and which parts it switches off are its output settings
// (publication-layout.mjs), save that the parts in REQUIRED_PARTS are
// always shown.
//
// Every write composes the whole text from the facts given. Nothing is
// read back out of the comment as it stands, so a part shows only what
// its writer handed over.
//
// The record that binds the comment's state to a head is not composed
// here. `minos forge summary` writes it as the comment's first line, from
// the state and head the command is given (run-steps/forge-writes.mjs).

import { codeSpan, placeMarkdown, plural, short } from "./finding-presentation.mjs";
import { SUMMARY_COMMENT, composeText, outputSettings } from "./publication-layout.mjs";
import { CHANGES_REQUESTED, CLEAN, INCOMPLETE } from "./run-endings.mjs";
import { renderWalkthrough } from "./walkthrough.mjs";

// What the comment says of the head it names. The three a run can end on
// are the endings' own names (run-endings.mjs); these two are shown while
// a run is at work. `minos forge summary` takes those five words. The
// sixth is admission's alone: it stopped the head's runs unjudged, because
// a continuation made no progress beyond the run before it, and the
// service writes it (compose-summary.mjs), never a run.
export const INSPECTING = "inspecting";
export const REVIEWING = "reviewing";
export const STOPPED = "stopped";
export const STATES = [INSPECTING, REVIEWING, CLEAN, CHANGES_REQUESTED, INCOMPLETE, STOPPED];

// The kinds of section a review has: a specialist concern, a repository
// brief, or the quick review's general reviewers taken together, whose
// section is named GENERAL_SECTION.
export const CONCERN = "concern";
export const BRIEF = "brief";
export const GENERAL = "general";
export const GENERAL_SECTION = "General review";

const HEADLINE = {
  [INSPECTING]: "looking at what changed",
  [REVIEWING]: "review in progress",
  [CLEAN]: "no blocking findings",
  [CHANGES_REQUESTED]: "changes requested",
  [INCOMPLETE]: "review incomplete",
  [STOPPED]: "review stopped",
};

// The head under review and its state. `condition` is why a run stopped
// short, in words the author can read; it is shown only on an incomplete
// or stopped head. A stopped head also says how to have it reviewed
// again; `mention` is the account a review command names, as it is
// written after the `@`.
function state(facts) {
  checkHead(facts);
  const { state, head, target, condition, mention } = facts;
  const lines = [`**${capitalised(HEADLINE[state])}.**`, "", `Head \`${short(head)}\` against target \`${short(target)}\`.`];
  const given = typeof condition === "string" && condition.trim() !== "";
  if (state === INCOMPLETE) {
    lines.push("", given ? `This head has not been judged: ${sentence(condition)}` : "This head has not been judged.");
  }
  if (state === STOPPED) {
    lines.push("", `This head has not been judged: ${sentence(given ? condition : STOPPED_CONDITION)}`, "", retry(mention));
  }
  return lines.join("\n");
}

// Why admission stops a head, where the writer gives no words of its own.
const STOPPED_CONDITION = "a continuation of its review made no progress beyond the run before it";

// How the author of a stopped head has it reviewed again. A review command
// counts only as the first line of a comment from a user with write
// access.
function retry(mention) {
  const command = typeof mention === "string" && /^[\w.-]+$/.test(mention)
    ? `\`@${mention} review\``
    : "a review command";
  return `Push a new head to have it reviewed, or ask again: a user with write access comments ${command} as the first line of a comment.`;
}

// The review's sections, one row each: a specialist concern, the general
// review or a brief,
// with the count of findings it returned, that it found none, or why it
// was skipped. A skipped section is never shown as one that found none,
// and one that was skipped and still returned a finding, as a specialist
// may find something outside its concern, shows both.
// Absent or empty, as before a review has run and on a head that needed
// none, the part says nothing.
function sections({ sections = [] }) {
  checkSections(sections);
  if (sections.length === 0) return "";
  const rows = sections.map(({ kind, name, findings, skipped }) => {
    const label = kind === BRIEF ? `Brief ${cell(codeSpan(name))}` : cell(name);
    const count = findings === undefined || findings === 0 ? undefined : String(findings);
    const result = skipped === undefined ? count ?? "none"
      : count === undefined ? `skipped: ${cell(literal(skipped))}` : `${count} (skipped: ${cell(literal(skipped))})`;
    return `| ${label} | ${result} |`;
  });
  return ["| Section | Findings |", "|---|---|", ...rows].join("\n");
}

// The gating findings of earlier reviews that still stand, as
// settle-earlier-findings settles them: where each sits at this head and
// the head it was raised on.
// `listed`, where the comment has no room for every finding, is how many
// are listed: the rest are counted, and stay where each was raised on the
// pull request.
function outstanding({ outstanding = [], listed }) {
  checkOutstanding(outstanding);
  if (outstanding.length === 0) return "";
  const shown = listed === undefined ? outstanding : outstanding.slice(0, listed);
  const more = outstanding.length - shown.length;
  return [
    `**${plural(outstanding.length, "earlier blocking finding")} still outstanding:**`, "",
    ...shown.map((finding) =>
      `- ${finding.title ? codeSpan(finding.title) + " at " : ""}${placeMarkdown(finding)}, raised at \`${short(finding.head)}\``),
    ...(more > 0 ? [`- and ${more} more, each still open where it was raised on this pull request`] : []),
  ].join("\n");
}

// The walkthrough of the pull request's change, where the writer hands one
// over: a record walkthrough.mjs has checked, shown under the head it
// describes. It is the one part a state does not decide: a kept
// walkthrough rides every write until a newer one replaces it.
function walkthrough({ walkthrough, head }) {
  return walkthrough ? renderWalkthrough(walkthrough, head) : "";
}

export const PARTS = { state, sections, outstanding, walkthrough };


// Text inside one table cell: a bar would end the cell and a line break
// the row.
function cell(text) {
  return String(text).replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
}

// Text shown as written, never read as Markdown: each character Markdown
// would act on inside a table cell is escaped.
function literal(text) {
  return String(text).replace(/[\\`*_[\]<>~&]/g, "\\$&");
}

function capitalised(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function sentence(text) {
  const trimmed = String(text).trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

// Throws unless the facts name a state the comment has and the head and
// target it speaks of: what the `state` part cannot be rendered without.
export function checkHead({ state, head, target } = {}) {
  if (!STATES.includes(state)) throw new Error(`the summary comment has no state ${JSON.stringify(state)}`);
  for (const [name, sha] of [["head", head], ["target", target]])
    if (typeof sha !== "string" || sha === "") throw new Error(`the summary comment needs the ${name} it speaks of`);
}

function checkSections(sections) {
  if (!Array.isArray(sections)) throw new Error("the summary comment's sections are a list");
  for (const section of sections) {
    const counted = Number.isInteger(section?.findings) && section.findings >= 0;
    const skipped = typeof section?.skipped === "string" && section.skipped.trim() !== "";
    const malformed = (section?.findings !== undefined && !counted) || (section?.skipped !== undefined && !skipped);
    if (![CONCERN, GENERAL, BRIEF].includes(section?.kind) || typeof section.name !== "string" || section.name === "" || malformed || !(counted || skipped))
      throw new Error(`a summary section names a concern, the general review or a brief and its count of findings, why it was skipped, or both: ${JSON.stringify(section)}`);
  }
}

function checkOutstanding(outstanding) {
  if (!Array.isArray(outstanding)) throw new Error("the summary comment's outstanding findings are a list");
  for (const finding of outstanding)
    if (typeof finding?.path !== "string" || !Number.isInteger(finding.line) || typeof finding.head !== "string")
      throw new Error(`an outstanding finding names its path, line and head: ${JSON.stringify(finding)}`);
}

// The parts every layout places: the state the comment records of its head
// and the earlier blocking findings that still stand, which no template and
// no setting may keep from the author.
export const REQUIRED_PARTS = ["state", "outstanding"];

// The longest text a summary comment is written with: GitHub's limit on a
// comment, 65,536 characters, less room for the record line `minos forge
// summary` writes above the text. Forgejo's limit is higher.
export const MAXIMUM_SUMMARY_CHARACTERS = 64_000;

// What gives way, in order, when the comment would be too long: the
// walkthrough, then the sections table, then a repository's own template,
// whose literal text the shipped one does not carry, then the listing of
// the outstanding findings, which keeps their count and the first that
// fit. The state never gives way, and a text that still does not fit is
// cut at the limit, so the write the verdict rests on is never refused
// for its length.
const YIELDS = ["walkthrough", "sections"];

// The comment's text for `facts`: `state` (one of STATES), `head` and
// `target`, and whatever else the parts read: `condition`, `sections`
// (each `{ kind, name }` with `findings` or `skipped`), `outstanding` and
// `walkthrough`. `settings` are the run's output settings
// (publication-layout.mjs). Returns `{ text, shown, problems }`: a part
// whose facts are malformed is left out, a template that fails its checks
// gives way to the shipped one, and a text too long for the forge gives
// way as above, each named among the problems. Throws only where the
// shipped template cannot be read.
export function composeSummary(facts, { settings = outputSettings() } = {}) {
  const fits = ({ text }) => text.length <= MAXIMUM_SUMMARY_CHARACTERS;
  const compose = (layout, hide, given = facts) =>
    composeText(SUMMARY_COMMENT, PARTS, given, { required: REQUIRED_PARTS, settings: layout, hide });
  let layout = settings;
  let composed = compose(layout, []);
  const left = [];
  const yielded = [];
  const shed = () => {
    for (const part of YIELDS) {
      if (fits(composed)) return;
      if (!composed.shown.has(part) || left.includes(part)) continue;
      left.push(part);
      yielded.push(`The summary comment's ${part} part was left out: ${TOO_LONG}.`);
      composed = compose(layout, left);
    }
  };
  shed();
  if (!fits(composed) && layout.templates !== "") {
    layout = { ...layout, templates: "" };
    yielded.push(`The summary comment was laid out by the shipped template: ${TOO_LONG} in the repository's own.`);
    composed = compose(layout, left);
    shed();
  }
  composed = fitted(composed, facts, (given) => compose(layout, left, given), yielded);
  return { ...composed, problems: [...composed.problems, ...yielded] };
}

const TOO_LONG = `the comment would be longer than ${MAXIMUM_SUMMARY_CHARACTERS} characters`;

// The last steps of fitting a composed comment within the limit, where
// what yields has already gone: the listing of the outstanding findings
// keeps their count and lists as many as fit, and a text that still does
// not fit is cut at the limit. `compose(facts)` composes the comment for
// facts; each step taken is pushed onto `problems`.
function fitted(composed, facts, compose, problems) {
  const fits = ({ text }) => text.length <= MAXIMUM_SUMMARY_CHARACTERS;
  const count = Array.isArray(facts.outstanding) ? facts.outstanding.length : 0;
  if (!fits(composed) && count > 0) {
    // The most findings listed that still fit, found by halving.
    let listed = 0;
    let best = compose({ ...facts, listed });
    let low = 1;
    let high = count - 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const attempt = compose({ ...facts, listed: middle });
      if (fits(attempt)) {
        best = attempt;
        listed = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    composed = best;
    problems.push(`The summary comment lists ${plural(listed, "earlier blocking finding")} of ${count} still outstanding and counts the rest: ${TOO_LONG}.`);
  }
  if (!fits(composed)) {
    composed = { ...composed, text: composed.text.slice(0, MAXIMUM_SUMMARY_CHARACTERS) };
    problems.push(`The summary comment was cut at ${MAXIMUM_SUMMARY_CHARACTERS} characters: it was still too long with every other part given way.`);
  }
  return composed;
}

// The comment's text where even the shipped template cannot be read: every
// part that renders, in the shipped order, fitted within the limit as
// composeSummary fits a comment: the walkthrough and then the sections give
// way first. Returns `{ text, problems }`.
export function plainSummary(facts) {
  const compose = (given, hide = []) => ({
    text: Object.entries(PARTS).filter(([name]) => !hide.includes(name)).map(([, render]) => {
      try {
        return render(given);
      } catch {
        return "";
      }
    }).filter((text) => text !== "").join("\n\n"),
  });
  const problems = [];
  const left = [];
  let composed = compose(facts);
  for (const part of YIELDS) {
    if (composed.text.length <= MAXIMUM_SUMMARY_CHARACTERS) break;
    if (compose(facts, [...left, part]).text === composed.text) continue;
    left.push(part);
    problems.push(`The summary comment's ${part} part was left out: ${TOO_LONG}.`);
    composed = compose(facts, left);
  }
  const { text } = fitted(composed, facts, (given) => compose(given, left), problems);
  return { text, problems };
}
