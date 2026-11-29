// A place a finding names: a path, a line, and whether that line is one
// the change removed. A removed line is numbered in an older copy of the
// file than the head, so a removed line and a line of the head that share
// a path and number are two places, and every place a finding names says
// which it is: its own in `removed`, and each other site in its text.
//
// A place's text is `path:line` for a line of the head and
// `path:line (removed)` for a removed one. The path is everything before
// the last colon, so a path may hold colons of its own, and the line is a
// whole number from 1. A place with no mark is a line of the head, as
// every place was before a finding could cite a removed line.

export const REMOVED_MARK = " (removed)";

// A place's text, as `alsoAt` and the stages' place lists carry it.
export function placeText({ path, line, removed }) {
  return `${path}:${line}${removed === true ? REMOVED_MARK : ""}`;
}

// A place's text read as { path, line }, with `removed: true` on a removed
// line, or null where it is not one.
export function parsePlace(at) {
  if (typeof at !== "string") return null;
  const removed = at.endsWith(REMOVED_MARK);
  const place = removed ? at.slice(0, -REMOVED_MARK.length) : at;
  const separator = place.lastIndexOf(":");
  const path = place.slice(0, separator);
  const line = place.slice(separator + 1);
  if (separator <= 0 || path.trim() === "" || !/^[1-9]\d*$/.test(line)) return null;
  return { path, line: Number(line), ...(removed ? { removed: true } : {}) };
}

// Two places are one only where path, line and mark agree. Keys are
// JSON-encoded tuples: a path may contain any character, so a
// delimiter-joined string could make two distinct places read as one.
export function placeKey({ path, line, removed }) {
  return JSON.stringify(removed === true ? [path, line, "removed"] : [path, line]);
}

// Every place a finding names: its own, and each in its `alsoAt`.
export function placesOf(finding) {
  return [placeKey(finding), ...(finding.alsoAt || []).map((at) => placeKey(parsePlace(at)))];
}

// A list of places as published text shows them: each place's `path:line`
// in a code span, a removed one followed by its mark.
export function placeListMarkdown(places) {
  return places.map((at) => {
    const { path, line, removed } = parsePlace(at);
    return `\`${path}:${line}\`${removed ? REMOVED_MARK : ""}`;
  }).join(", ");
}

// The pattern of a list `placeListMarkdown` writes, for a reader to anchor.
export const PLACE_LIST_PATTERN = "`[^`\\r\\n]+`(?: \\(removed\\))?(?:, `[^`\\r\\n]+`(?: \\(removed\\))?)*";

// The places in a published list, as place texts; anything in the list
// that reads as no place is left out.
export function readPlaceList(list) {
  return [...String(list).matchAll(/`([^`\r\n]+)`( \(removed\))?/g)]
    .map(([, at, removed]) => `${at}${removed ? REMOVED_MARK : ""}`)
    .filter((at) => parsePlace(at) !== null);
}
