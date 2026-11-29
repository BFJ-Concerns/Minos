// How a text Minos posts is laid out from its template and the
// repository's output settings.
//
// Each published text is made of named parts, and a template places them
// by `{{name}}` slots (publication-templates/README.md). The module that
// composes a text hands over its parts, `name => (facts) => Markdown`, and
// the names of the parts its template must place: a required part carries
// what the contract promises the author, such as a gating finding's
// explanation or the earlier findings still standing, so no template and no
// setting can leave it out.
//
// The repository's output settings (MINOS_OUTPUT, written by the service
// from the `[output]` table) name a directory whose files replace the
// shipped templates of the same name, and switch off the parts that may be
// hidden. A template that cannot be read or that fails its checks costs
// only its layout: the shipped template is used and the reason returned as
// a presentation problem. A part that cannot render from the facts given is
// left out, and named as a problem, while every other part is still shown.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { fillPrompt, slotNames } from "./review-prompts.mjs";

const SHIPPED = new URL("./publication-templates/", import.meta.url);

export const SUMMARY_COMMENT = "summary-comment";
export const REVIEW_BODY = "review-body";
export const FINDING_COMMENT = "finding-comment";

// The longest comment the forges take, with room to spare: GitHub's limit
// on a comment or review body is 65,536 characters, and Forgejo's is
// higher.
export const MAXIMUM_COMMENT_CHARACTERS = 64_000;

// Each text's name in a problem the run report shows.
const LABELS = { [SUMMARY_COMMENT]: "summary comment", [REVIEW_BODY]: "review body", [FINDING_COMMENT]: "finding comment" };

// Each output toggle and the part of which text it switches off. The
// settings catalogue (internal/shell/settings_catalogue.go) describes the
// same keys.
export const TOGGLES = {
  "summary-sections": [SUMMARY_COMMENT, "sections"],
  "review-briefs": [REVIEW_BODY, "briefs"],
};

export function shippedTemplate(name) {
  return readFileSync(new URL(`${name}.md`, SHIPPED), "utf8");
}

// The run's output settings: `templates`, the directory of the
// repository's own templates or "" for the shipped ones, and each toggle,
// on unless set false. Unset, as when a step runs by hand, every part is
// shown from the shipped templates.
export function outputSettings(env = process.env) {
  const raw = env.MINOS_OUTPUT;
  const settings = raw === undefined || raw === "" ? {} : JSON.parse(raw);
  if (settings === null || typeof settings !== "object" || Array.isArray(settings))
    throw new Error("MINOS_OUTPUT is not an object of output settings");
  const templates = settings.templates ?? "";
  if (typeof templates !== "string") throw new Error("the output templates setting is not a directory path");
  for (const toggle of Object.keys(TOGGLES))
    if (settings[toggle] !== undefined && typeof settings[toggle] !== "boolean")
      throw new Error(`the output setting ${toggle} is not true or false`);
  return { templates, ...Object.fromEntries(Object.keys(TOGGLES).map((toggle) => [toggle, settings[toggle] !== false])) };
}

function hiddenParts(name, settings) {
  return Object.entries(TOGGLES)
    .filter(([toggle, [text]]) => text === name && settings[toggle] === false)
    .map(([, [, part]]) => part);
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function templateProblem(template, parts, required) {
  const slots = slotNames(template);
  const unknown = slots.filter((slot) => !Object.hasOwn(parts, slot));
  if (unknown.length > 0) return `it has no part named ${unknown.join(", ")}`;
  let unclosedComment = false;
  const visibleTemplate = template.replace(/<!--[\s\S]*?(?:(-->)|$)/g, (_, closingMarker) => {
    if (closingMarker === undefined) unclosedComment = true;
    return " ";
  });
  if (unclosedComment) return "it has an unclosed HTML comment";
  const visibleSlots = slotNames(visibleTemplate);
  const missing = required.filter((part) => !visibleSlots.includes(part));
  if (missing.length > 0) return `it must place ${missing.join(", ")} outside HTML comments`;
  return null;
}

// The template a text is laid out by: the repository's own where its
// templates directory holds one that passes the checks, the shipped one
// otherwise, with the reason as a problem.
function chosenTemplate(name, parts, required, settings) {
  if (settings.templates === "") return { template: shippedTemplate(name) };
  let own;
  try {
    own = readFileSync(join(settings.templates, `${name}.md`), "utf8");
  } catch (error) {
    // A directory that holds no file of this name leaves the text its
    // shipped layout; a directory that is not there is a setting gone
    // wrong, and says so.
    if (error.code === "ENOENT" && isDirectory(settings.templates)) return { template: shippedTemplate(name) };
    return { template: shippedTemplate(name), problem: `the repository's ${name} template could not be read (${error.message})` };
  }
  const problem = templateProblem(own, parts, required);
  if (problem) return { template: shippedTemplate(name), problem: `the repository's ${name} template was not used: ${problem}` };
  return { template: own };
}

// The text named `name` for `facts`. Returns `{ text, shown, problems }`:
// the Markdown, the names of the parts that put something in it, and each
// presentation problem met on the way, in words for the run report.
// `hide` names parts the composer leaves out for reasons of its own, as
// the summary comment does when it would be too long for the forge.
// `maximum`, where given, is the longest text the forge is to be sent: a
// repository's template whose text comes out longer gives way to the
// shipped one, so an operator's layout never costs the author the post.
export function composeText(name, parts, facts, { required = [], settings = outputSettings(), hide = [], maximum } = {}) {
  const composed = laidOutText(name, parts, facts, { required, settings, hide });
  if (maximum === undefined || composed.text.length <= maximum || settings.templates === "") return composed;
  const shipped = laidOutText(name, parts, facts, { required, settings: { ...settings, templates: "" }, hide });
  return {
    ...shipped,
    problems: [...shipped.problems, `The ${LABELS[name]} was laid out by the shipped template: the repository's ${name} template made it longer than ${maximum} characters.`],
  };
}

function laidOutText(name, parts, facts, { required, settings, hide }) {
  const problems = [];
  const { template, problem } = chosenTemplate(name, parts, required, settings);
  if (problem) problems.push(`The ${LABELS[name]} was laid out by the shipped template: ${problem}.`);
  const hidden = [...hiddenParts(name, settings), ...hide].filter((part) => !required.includes(part));
  const shown = new Set();
  const rendered = Object.fromEntries(Object.entries(parts).map(([part, render]) => {
    if (hidden.includes(part)) return [part, ""];
    try {
      const text = render(facts);
      if (text !== "" && slotNames(template).includes(part)) shown.add(part);
      return [part, text];
    } catch (error) {
      problems.push(`The ${LABELS[name]}'s ${part} part was left out: ${error.message}`);
      return [part, ""];
    }
  }));
  // A part with nothing to say leaves no gap: a line holding only its slot
  // goes with it, and the blank lines around it close up.
  const laidOut = template.split("\n")
    .filter((line) => !(/^\{\{[a-z-]+\}\}$/.test(line.trim()) && rendered[line.trim().slice(2, -2)] === ""))
    .join("\n");
  const text = fillPrompt(laidOut, rendered).replace(/\n{3,}/g, "\n\n").trim();
  return { text, shown, problems };
}
