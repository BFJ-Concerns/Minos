// Finds which blocking findings of earlier Minos reviews on this pull
// request still stand. Part of that is mechanical: a resolved thread is the
// author's answer. A finding raised on this head is read like any other,
// because an earlier run on the same head may have raised it. Settlement
// finishes before this run publishes anything.
// Whether the author rejected a finding in words, and whether the defect it
// describes is gone from the code at this head, are judgements, so this
// step gathers the rest with their replies and the author's comments, asks
// the earlier-findings stage, and carries its answer. It runs on every
// head, reviewed or not.
//
// Settles `outstanding`: the earlier blocking findings that stand, each
// { key, where, path, line, head, reason }, with a title when the original
// finding has one. `path` and `line` are where the stage places the
// defect at this head, and `alsoAt` the other places it still stands at,
// so unverified material is kept from where the defect is now and not
// from where it was published. An empty list means none stands.

import { REVIEW_BODY, THREAD, earlierMinosFindings, placeFacts, resolveNumbering } from "../earlier-minos-findings.mjs";
import { STANDS, presentSites, stage as earlierFindings } from "../judgements/earlier-findings.mjs";
import { currentSnapshot } from "./forge-writes.mjs";

// The comments that can answer a review-body finding: the pull request's
// author's, written after the review that holds the finding was published.
// Times are compared as instants, so two spellings of one moment agree.
export function authorCommentsAfter(comments, author, submittedAt) {
  const published = Date.parse(submittedAt);
  if (Number.isNaN(published)) throw new Error(`a Minos review's submitted_at is not a time: ${JSON.stringify(submittedAt)}`);
  return comments
    .filter((comment) => comment.user === author && Date.parse(comment.created_at) > published)
    .map((comment) => comment.body);
}

// The blocking findings that need reading, as the stage is shown them.
// `workspace`, the clone, resolves the commit that numbers a removed line
// where it can.
export function findingsToRead({ snapshot, threads, comments, workspace }) {
  const unsettled = earlierMinosFindings(snapshot, threads)
    .filter((finding) => finding.blocking && !(finding.where === THREAD && finding.resolved));
  return resolveNumbering(unsettled, workspace)
    .map((earlier) => {
      const { key, where, path, line, alsoAt, head: raisedOn, finding, replies, submittedAt } = earlier;
      return {
        key, path, line, ...placeFacts(earlier), ...(alsoAt ? { alsoAt } : {}), head: raisedOn, finding, where,
        ...(where === THREAD
          ? { replies: replies.map((reply) => ({ byAuthor: reply.user === snapshot.author, body: reply.body })) }
          : { comments: authorCommentsAfter(comments, snapshot.author, submittedAt) }),
      };
    });
}

export async function settleEarlierFindings(run) {
  const snapshot = await currentSnapshot(run);
  const threads = await run.forge("threads");
  const earlier = earlierMinosFindings(snapshot, threads);
  const needsComments = earlier
    .some((finding) => finding.blocking && finding.where === REVIEW_BODY);
  const comments = needsComments ? await run.forge("comments") : [];
  const findings = findingsToRead({ snapshot, threads, comments, workspace: run.workspace });
  if (findings.length === 0) return { outstanding: [] };

  const answer = await run.judge(earlierFindings, { head: run.head, findings });
  const byKey = new Map(earlier.map((finding) => [finding.key, finding]));
  return {
    outstanding: answer.findings
      .filter((entry) => entry.outcome === STANDS)
      .map(({ key, standsAt, reason }) => {
        const { where, path, line, removed, alsoAt, head, title } = byKey.get(key);
        // Code at the head a finding was raised on cannot have moved, so
        // such a finding stands where it was published.
        const sites = head === run.head
          ? { path, line, ...(removed === true ? { removed } : {}), ...(alsoAt ? { alsoAt } : {}) }
          : presentSites(standsAt);
        return { key, where, ...sites, head, ...(title ? { title } : {}), reason };
      }),
  };
}
