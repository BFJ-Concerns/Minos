// The findings Minos posted on a pull request before this run, read from
// the forge's own record of them (`minos forge snapshot` and `minos forge
// threads`). A finding sits in one of two places. Most are inline threads,
// which `threads` lists already narrowed to the ones Minos opened: the
// first comment is the finding and its `commit_id` the head it was raised
// on. One the forge could not anchor inline sits in the body of the review
// that raised it, under the folded section the service writes
// (`foldedReviewHeading` in internal/shell/review_anchoring.go), beneath a
// `#### \`PATH\` line N` heading; that review's `commit_id` is its head.
//
// A finding about code the change removed sits at a line of the file
// before the change: an inline one on the diff's old side, which the
// thread's `removed` reports, and a folded one under a heading that says
// "removed". Its line is numbered in the merge base of a commit and the
// head it was raised on: for a thread, the pull request's target as the
// review that opened it recorded it, since the service placed it in the
// pull request's own diff; for a folded entry, the commit its heading
// names, or the target its review read from where the service could not
// name the commit.
//
// Reading these is mechanical. Which of them still block, and whether a
// finding of this run restates one, are judgements made elsewhere.

import { execFileSync } from "node:child_process";

import { readFindingOpening, readFindingSites } from "./finding-presentation.mjs";

export const THREAD = "thread";
export const REVIEW_BODY = "review-body";

const FOLDED_SECTION = "\n\n---\n\nFindings that could not be anchored inline:\n";
// postReview appends optional attribution and the head-and-target record.
const REVIEW_FOOTER = /\n\n(?:Reviewed by: `[^`\n]+`\.\n\n)?<!-- Minos:(?: [a-z][a-z0-9-]*=[A-Za-z0-9._/@-]+)+ -->\s*$/;

export function reviewText(body) {
  return body.replace(REVIEW_FOOTER, "");
}

// A heading names the place as `foldedReviewComments` writes it
// (internal/shell/review_anchoring.go): `path` line N or lines N-M, the
// place of a finding about removed code opening with "removed" and closing
// with the commit its line is numbered in, or, where the service could not
// resolve that commit, with the merge base that names it.
const FOLDED_ENTRY = /^#### `(.+)` (removed )?lines? (\d+)(?:-\d+)?(?:, numbered as at (?:([0-9a-f]+)|the merge base of ([0-9a-f]+) and the head))?$/;

// The entries of one review body's folded section, each with the path,
// line and text the heading and the lines below it give, and, on an entry
// about removed code, `removed` and what its heading says numbers its
// line: `numberedAt`, a commit, or `numberedAtMergeBaseOf`, a commit whose
// merge base with the review's head numbers it. A body without the section
// has none.
export function foldedEntries(body) {
  const at = typeof body === "string" ? body.indexOf(FOLDED_SECTION) : -1;
  if (at === -1) return [];
  const entries = [];
  let current = null;
  for (const line of reviewText(body).slice(at + FOLDED_SECTION.length).split("\n")) {
    const heading = line.match(FOLDED_ENTRY);
    if (heading) {
      const [, path, removed, number, numberedAt, mergeBaseOf] = heading;
      current = {
        path, line: Number(number),
        ...(removed ? { removed: true } : {}),
        ...(removed && numberedAt ? { numberedAt } : {}),
        ...(removed && mergeBaseOf ? { numberedAtMergeBaseOf: mergeBaseOf } : {}),
        lines: [],
      };
      entries.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return entries.map(({ lines, ...place }) => ({ ...place, finding: lines.join("\n").trim() }));
}

const RECORD_TARGET = /<!-- Minos:(?: [a-z][a-z0-9-]*=[A-Za-z0-9._/@-]+)* target=([A-Za-z0-9._/@-]+)(?: [a-z][a-z0-9-]*=[A-Za-z0-9._/@-]+)* -->\s*$/;

// The target the head-and-target record at the foot of a review body names
// (`postReview` in internal/shell/forge_command.go), or undefined.
export function recordedTarget(body) {
  return typeof body === "string" ? body.match(RECORD_TARGET)?.[1] : undefined;
}

// What a stage is told of a finding's place beyond its path and line:
// `removed`, and on a finding about removed code the commit that numbers
// its line, `numberedAt`, or where that could not be resolved,
// `numberedAtMergeBaseOf`, the commit whose merge base with the finding's
// `head` numbers it. A removed finding that carries neither came from a
// review whose record could not be read.
export function placeFacts(finding) {
  if (finding.removed !== true) return { removed: false };
  return {
    removed: true,
    ...(finding.numberedAt ? { numberedAt: finding.numberedAt } : {}),
    ...(!finding.numberedAt && finding.numberedAtMergeBaseOf ? { numberedAtMergeBaseOf: finding.numberedAtMergeBaseOf } : {}),
  };
}

// What is wrong with the place facts a stage's input gives an earlier
// finding, or null. `removed` may be absent, as on an input recorded
// before earlier findings carried it.
export function placeFactsProblem(finding, name) {
  if (finding.removed === undefined) return null;
  if (typeof finding.removed !== "boolean") return `${name} says whether its line was removed as something other than a boolean`;
  for (const field of ["numberedAt", "numberedAtMergeBaseOf"]) {
    if (finding[field] === undefined) continue;
    if (!finding.removed) return `${name} is about a line of the head and carries ${field}`;
    if (typeof finding[field] !== "string" || finding[field] === "") return `${name} gives its ${field} as something other than a commit`;
  }
  if (finding.numberedAt !== undefined && finding.numberedAtMergeBaseOf !== undefined)
    return `${name} gives both numberedAt and numberedAtMergeBaseOf`;
  return null;
}

// Resolves each removed finding's `numberedAtMergeBaseOf` to the commit
// that numbers its line, by `git merge-base` in the clone. One the clone
// cannot resolve, as where it lacks a commit, keeps the commit it was
// given; without a clone every one does.
export function resolveNumbering(findings, workspace) {
  if (typeof workspace !== "string" || workspace === "") return findings;
  return findings.map((finding) => {
    if (finding.removed !== true || finding.numberedAt || !finding.numberedAtMergeBaseOf) return finding;
    try {
      const base = execFileSync("git", ["-C", workspace, "merge-base", finding.numberedAtMergeBaseOf, finding.head], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (!/^[0-9a-f]{7,}$/.test(base)) return finding;
      const { numberedAtMergeBaseOf, ...rest } = finding;
      return { ...rest, numberedAt: base };
    } catch {
      return finding;
    }
  });
}

// Every finding Minos posted, oldest place first: threads in the order the
// forge lists them, then each Minos review's folded entries. Each carries
// `key` (unique in this list), `where`, `path`, `line`, `removed`, `head`,
// `finding` and `blocking`, on a removed finding what numbers its line
// (`numberedAt` or `numberedAtMergeBaseOf`, as `foldedEntries` gives
// them), and `title` where the finding's opening line gives one
// (`readFindingOpening` in finding-presentation.mjs, beside the writer of
// that line), and `alsoAt` where its "Also at" line names other sites
// (`readFindingSites`). A thread finding carries `resolved` and its `replies`,
// the thread's later comments as the forge gave them; a review-body
// finding carries the review's `submittedAt`.
export function earlierMinosFindings(snapshot, threads) {
  if (!snapshot || typeof snapshot.authenticated_user !== "string" || snapshot.authenticated_user === "")
    throw new Error("the forge snapshot names no authenticated user, so Minos's own reviews cannot be told apart");
  if (!Array.isArray(threads)) throw new Error("the forge's threads are not a list");
  const reviews = Array.isArray(snapshot.reviews) ? snapshot.reviews : [];
  const targetOf = new Map(reviews.map((review) => [review.id, recordedTarget(review.body)]));
  const found = [];
  threads.forEach((thread, index) => {
    const [first, ...replies] = Array.isArray(thread.comments) ? thread.comments : [];
    if (!first || typeof first.body !== "string") return;
    const removed = thread.removed === true;
    const target = removed ? targetOf.get(first.review_id) : undefined;
    found.push({
      key: `thread-${index + 1}`,
      where: THREAD,
      path: thread.path,
      line: thread.line,
      removed,
      ...(target ? { numberedAtMergeBaseOf: target } : {}),
      head: first.commit_id,
      finding: first.body.trim(),
      ...readFindingOpening(first.body),
      ...readFindingSites(first.body),
      resolved: thread.resolved === true,
      replies,
    });
  });
  for (const review of reviews) {
    if (review.user !== snapshot.authenticated_user) continue;
    foldedEntries(review.body).forEach((entry, index) => {
      found.push({
        key: `review-${review.id}-${index + 1}`,
        where: REVIEW_BODY,
        ...entry,
        removed: entry.removed === true,
        head: review.commit_id,
        ...readFindingOpening(entry.finding),
        ...readFindingSites(entry.finding),
        submittedAt: review.submitted_at,
      });
    });
  }
  return found;
}
