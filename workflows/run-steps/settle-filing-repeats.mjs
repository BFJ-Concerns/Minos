// Finds which of the round's unverified entries (the findings a verifier
// left unsettled and the observations made outside the change) repeat a
// problem the filing destination already holds, or one an entry before
// them in the round describes. Place tells part of that and needs no
// reading: the round's selection keeps one entry for a path and line, and
// an entry at a place an entry on file stands at is dropped at delivery.
// Lines move between heads and two legs anchor one defect a line apart, so
// whether the entries left describe a problem already told is a judgement.
// This step gathers them with what the destination holds, asks the
// filing-repeats stage, and settles which are held back. It finishes
// before the run publishes anything.
//
// The stage is asked only where it has something to judge: a `file` or
// `issue` destination, the kinds that take unverified material; an entry
// that no place rule already holds back; and either something on file or
// a second entry in the round.
//
// A repeat nobody could judge is not filed on a guess. Where the
// destination cannot be read, or the stage gives no usable answer, every
// unverified entry of the round is held back and the report says why; the
// verdict and the verified entries go on. A supervisor stop or a moved
// head ends the run.
//
// Takes `review`, `briefReview` and `outstanding`. Does nothing when no
// review ran.
// Settles `filingRepeats` where the round has unverified material for the
// destination:
//   heldBack   the entries the composer keeps out of the filing, each
//              { path, line }, with `removed: true` on a removed line
//   judged     the stage's answer for each entry it was shown, as { path,
//              line, removed (where true), title, outcome, reason } with `listedAt`, the place
//              of the entry repeated, or `filedEntry`, the filed entry's
//              own words, under the outcome that carries one
//   problem    why nothing could be judged, where nothing was

import { readDefaultBranchFile, readOpenIssues, withoutHeldUnverified } from "../filing-destination.mjs";
import { placeText } from "../finding-places.mjs";
import { REPEATS_FILED, REPEATS_LISTED, repeats, stage as filingRepeats } from "../judgements/filing-repeats.mjs";
import { unverifiedEntries } from "../unverified-entries.mjs";
import { filingDestination } from "./classify.mjs";
import { movedHead } from "./forge-writes.mjs";

// The kinds of destination unverified material is filed to.
const KINDS_TAKING_UNVERIFIED = ["file", "issue"];

// What the destination holds: `marked`, the text its entries' markers are
// read from, and `shown`, everything on file as the stage reads it, which
// is empty where nothing is. A tracker holds every open issue, whoever
// wrote it, and all of them are shown; only those Minos filed hold a
// place, as at delivery, so a marker someone copied into an issue of
// their own holds none.
async function filed(run, destination, reviewedRepository) {
  if (destination.kind === "file") {
    const text = await readDefaultBranchFile(run, destination.repository || reviewedRepository, destination.path) ?? "";
    return { marked: text, shown: text.trim() };
  }
  const issues = await readOpenIssues(run, destination.repository);
  return {
    marked: issues.filter((issue) => issue.filed).map((issue) => issue.body).join("\n"),
    shown: issues.map(({ title, body }) => `${title}\n\n${body.trim()}`.trim()).join("\n\n"),
  };
}

const places = (entries) => entries.map(({ path, line, removed }) => ({ path, line, ...(removed === true ? { removed } : {}) }));

export async function settleFilingRepeats(run, { review, briefReview, outstanding }) {
  if (!review) return undefined;
  const destination = filingDestination(run.env);
  if (!KINDS_TAKING_UNVERIFIED.includes(destination.kind)) return undefined;
  if (!Array.isArray(outstanding)) throw new Error("earlier findings have no settlement result");
  const entries = unverifiedEntries([review, briefReview].filter(Boolean), outstanding);
  if (entries.length === 0) return undefined;
  const unjudged = (problem) => ({ filingRepeats: { heldBack: places(entries), judged: [], problem } });

  const reviewedRepository = `${run.pullRequest.owner}/${run.pullRequest.repository}`;
  let onFile;
  try {
    onFile = await filed(run, destination, reviewedRepository);
  } catch {
    return unjudged("What the filing destination holds could not be read.");
  }
  const listed = withoutHeldUnverified(entries, onFile.marked, reviewedRepository)
    .map((entry, index) => ({ key: `entry-${index + 1}`, ...entry }));
  if (listed.length === 0 || (onFile.shown === "" && listed.length < 2)) return undefined;

  let answer;
  try {
    answer = await run.judge(filingRepeats, {
      head: run.head,
      repository: reviewedRepository,
      entries: listed,
      filedEntries: onFile.shown === "" ? "The filing destination holds nothing." : onFile.shown,
    });
  } catch (error) {
    if (error.stoppedBySupervisor || movedHead(error)) throw error;
    return unjudged(`The filing-repeats stage gave no usable answer: ${error.message}`);
  }
  // Nothing on file can be repeated where nothing is on file, and an
  // answer that says otherwise is no reading of what the stage was shown.
  if (onFile.shown === "" && answer.entries.some((entry) => entry.outcome === REPEATS_FILED))
    return unjudged("The filing-repeats stage called an entry a repeat of one on file where the destination holds nothing.");

  const byKey = new Map(listed.map((entry) => [entry.key, entry]));
  return {
    filingRepeats: {
      heldBack: places(repeats(answer).map(({ key }) => byKey.get(key))),
      judged: answer.entries.map(({ key, outcome, listedKey, filedEntry, reason }) => {
        const { path, line, removed, title } = byKey.get(key);
        return {
          path, line, ...(removed === true ? { removed } : {}), title, outcome, reason,
          ...(outcome === REPEATS_LISTED ? { listedAt: placeText(byKey.get(listedKey)) } : {}),
          ...(filedEntry === "" ? {} : { filedEntry }),
        };
      }),
    },
  };
}
