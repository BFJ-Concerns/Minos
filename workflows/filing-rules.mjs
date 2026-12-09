// The repository's filing rules: an ordered list, each naming the path
// globs it takes and the destination those findings go to, the last of
// which names no globs and is the fallback (`FilingRoutes` in
// internal/shell/config.go, exported as MINOS_FILING_RULES). The first rule
// one of whose globs matches the path a finding cites takes it. A finding
// that cites several places is routed by its own `path`, the first place it
// names and the one its marker carries; the others are only cited in its
// text. An entry that cites no path of the reviewed change, a configuration
// diagnostic, goes to the fallback.

import { canonicalPath, validFilingDestination } from "./filing-destination.mjs";

// A glob as a regular expression over a whole repository path: `**` spans
// any number of segments (`docs/**` takes everything under docs/ and
// `**/x.md` an x.md at any depth), `*` and `?` stay within one segment, and
// every other character stands for itself.
function globPattern(glob) {
  let pattern = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (glob.startsWith("**/", index)) {
      pattern += "(?:.*/)?";
      index += 2;
    } else if (glob.startsWith("/**", index) && index + 3 === glob.length) {
      pattern += "(?:/.*)?";
      index += 2;
    } else if (glob.startsWith("**", index)) {
      pattern += ".*";
      index += 1;
    } else if (character === "*") {
      pattern += "[^/]*";
    } else if (character === "?") {
      pattern += "[^/]";
    } else {
      pattern += character.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${pattern}$`);
}

export function globMatches(glob, path) {
  return typeof path === "string" && globPattern(glob).test(path);
}

// Mirrors the loader (`validPathGlob` in internal/shell/config.go).
function validGlob(glob) {
  return typeof glob === "string" && glob !== "" && !glob.startsWith("/") &&
    glob.split("/").every((segment) => !["", ".", ".."].includes(segment));
}

export function validFilingRules(rules) {
  if (!Array.isArray(rules) || rules.length === 0) return false;
  return rules.every((rule, index) => {
    if (!rule || typeof rule !== "object") return false;
    const { match, ...destination } = rule;
    const last = index === rules.length - 1;
    if (last ? match !== undefined : !(Array.isArray(match) && match.length > 0 && match.every(validGlob))) return false;
    return validFilingDestination(destination);
  });
}

// The run's filing rules, read from its environment; refused where the
// loader would have refused them.
export function filingRules(env) {
  let rules;
  try {
    rules = JSON.parse(env.MINOS_FILING_RULES);
  } catch {
    throw new Error("MINOS_FILING_RULES is missing or not valid JSON");
  }
  if (!validFilingRules(rules))
    throw new Error("MINOS_FILING_RULES must be a list of rules, each naming a destination of kind file, directory, issue, pull-request-comment or none with the fields that kind takes, every rule but the last matching at least one path glob and the last matching none");
  return rules.map((rule) => (rule.path === undefined ? rule : { ...rule, path: canonicalPath(rule.path) }));
}

const destinationOf = ({ match, ...destination }) => destination;

// The destination one rule names, with a file or directory on the reviewed
// repository named in full, so two rules naming one place are one
// destination however they name it.
function resolvedDestination(rule, reviewedRepository) {
  const destination = destinationOf(rule);
  if ((destination.kind === "file" || destination.kind === "directory") && destination.repository === undefined)
    return { ...destination, repository: reviewedRepository };
  return destination;
}

const destinationKey = (destination) => JSON.stringify([destination.kind, destination.repository ?? "", destination.path ?? ""]);

// The index of the rule that takes an entry.
export function ruleIndexFor(entry, rules) {
  const fallback = rules.length - 1;
  if (typeof entry?.kind !== "string" || entry.kind.endsWith("-misconfiguration")) return fallback;
  const index = rules.findIndex((rule, at) => at < fallback && rule.match.some((glob) => globMatches(glob, entry.path)));
  return index === -1 ? fallback : index;
}

// Every distinct destination the rules name, in rule order, each with the
// globs that send findings to it (`fallback` where it is also the
// fallback's) and the entries routed to it, in the order they came.
export function filingDestinations(rules, reviewedRepository, entries = []) {
  const groups = new Map();
  const groupOf = (rule) => {
    const destination = resolvedDestination(rule, reviewedRepository);
    const key = destinationKey(destination);
    if (!groups.has(key)) groups.set(key, { destination, match: [], fallback: false, entries: [] });
    return groups.get(key);
  };
  rules.forEach((rule, index) => {
    const group = groupOf(rule);
    if (index === rules.length - 1) group.fallback = true;
    else group.match.push(...rule.match);
  });
  for (const entry of entries) groupOf(rules[ruleIndexFor(entry, rules)]).entries.push(entry);
  return [...groups.values()];
}

// A destination in words, for the report and for what a stage is shown.
export function destinationText(destination) {
  switch (destination.kind) {
    case "file": return `the file ${destination.path} on ${destination.repository}`;
    case "directory": return `the directory ${destination.path} on ${destination.repository}`;
    case "issue": return `issues on ${destination.repository}`;
    case "pull-request-comment": return "a comment on the pull request";
    default: return "nowhere";
  }
}

// Which findings a destination takes, in words.
export function takesText({ match, fallback }) {
  const globs = match.map((glob) => `\`${glob}\``).join(", ");
  if (match.length === 0) return "every finding no other rule takes";
  return fallback ? `findings on ${globs} and every finding no other rule takes` : `findings on ${globs}`;
}
