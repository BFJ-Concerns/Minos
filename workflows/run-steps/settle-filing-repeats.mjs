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
// Each destination is judged on its own: the repository's filing rules
// route each entry to one (filing-rules.mjs), and the stage is shown that
// destination's entries with what it holds. It is asked only where it has
// something to judge: a `file`, `directory` or `issue` destination, the
// kinds that take unverified material; an entry that no place rule already
// holds back; and either something on file or a second entry for that
// destination in the round.
//
// A repeat nobody could judge is not filed on a guess. Where a destination
// cannot be read, or the stage gives no usable answer for it, every
// unverified entry of the round bound for it is held back and the report
// says why; the verdict, the verified entries and the other destinations go
// on. A supervisor stop or a moved head ends the run.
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
//   problem    why a destination's entries could not be judged, where
//              one's could not
//   unjudged   how many of heldBack were held back for that, beside a
//              problem

import { readDefaultBranchDestination, readOpenIssues, withoutHeldUnverified } from "../filing-destination.mjs";
import { placeText } from "../finding-places.mjs";
import { destinationText, filingDestinations, filingRules } from "../filing-rules.mjs";
import { REPEATS_FILED, REPEATS_LISTED, repeats, stage as filingRepeats } from "../judgements/filing-repeats.mjs";
import { unverifiedEntries } from "../unverified-entries.mjs";
import { movedHead } from "./forge-writes.mjs";

// The kinds of destination unverified material is filed to.
const KINDS_TAKING_UNVERIFIED = ["file", "directory", "issue"];

// What the destination holds: `marked`, the text its entries' markers are
// read from, and `shown`, everything on file as the stage reads it, which
// is empty where nothing is. A tracker holds every open issue, whoever
// wrote it, and all of them are shown; only those Minos filed hold a
// place, as at delivery, so a marker someone copied into an issue of
// their own holds none.
async function filed(run, destination, reviewedRepository) {
  if (destination.kind === "file" || destination.kind === "directory") {
    const text = await readDefaultBranchDestination(run, destination, reviewedRepository) ?? "";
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
  const rules = filingRules(run.env);
  if (!rules.some(({ kind }) => KINDS_TAKING_UNVERIFIED.includes(kind))) return undefined;
  if (!Array.isArray(outstanding)) throw new Error("earlier findings have no settlement result");
  const entries = unverifiedEntries([review, briefReview].filter(Boolean), outstanding);
  if (entries.length === 0) return undefined;

  const reviewedRepository = `${run.pullRequest.owner}/${run.pullRequest.repository}`;
  const settled = { heldBack: [], judged: [], problems: [], unjudged: 0 };
  const bound = filingDestinations(rules, reviewedRepository, entries)
    .filter(({ destination, entries: routed }) => routed.length > 0 && KINDS_TAKING_UNVERIFIED.includes(destination.kind));
  for (const { destination, entries: routed } of bound) {
    // A destination is named in what the report says only where the round
    // has entries for more than one.
    const label = bound.length > 1 ? destinationText(destination) : null;
    const { heldBack, judged, problem } = await settleDestination(run, destination, routed, reviewedRepository, label);
    settled.heldBack.push(...heldBack);
    settled.judged.push(...judged);
    if (problem) {
      settled.problems.push(problem);
      settled.unjudged += heldBack.length;
    }
  }
  const { heldBack, judged, problems, unjudged } = settled;
  if (heldBack.length === 0 && judged.length === 0 && problems.length === 0) return undefined;
  return { filingRepeats: { heldBack, judged, ...(problems.length > 0 ? { problem: problems.join(" "), unjudged } : {}) } };
}

// The repeats among the entries bound for one destination.
async function settleDestination(run, destination, entries, reviewedRepository, label) {
  const nothing = { heldBack: [], judged: [] };
  const unjudged = (problem) => ({ heldBack: places(entries), judged: [], problem });

  let onFile;
  try {
    onFile = await filed(run, destination, reviewedRepository);
  } catch {
    return unjudged(`What ${label ?? "the filing destination"} holds could not be read.`);
  }
  const listed = withoutHeldUnverified(entries, onFile.marked, reviewedRepository)
    .map((entry, index) => ({ key: `entry-${index + 1}`, ...entry }));
  if (listed.length === 0 || (onFile.shown === "" && listed.length < 2)) return nothing;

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
    return unjudged(`The filing-repeats stage gave no usable answer${label ? ` for ${label}` : ""}: ${error.message}`);
  }
  // Nothing on file can be repeated where nothing is on file, and an
  // answer that says otherwise is no reading of what the stage was shown.
  if (onFile.shown === "" && answer.entries.some((entry) => entry.outcome === REPEATS_FILED))
    return unjudged(`The filing-repeats stage called an entry a repeat of one on file where ${label ?? "the destination"} holds nothing.`);

  const byKey = new Map(listed.map((entry) => [entry.key, entry]));
  return {
    heldBack: places(repeats(answer).map(({ key }) => byKey.get(key))),
    judged: answer.entries.map(({ key, outcome, listedKey, filedEntry, reason }) => {
      const { path, line, removed, title } = byKey.get(key);
      return {
        path, line, ...(removed === true ? { removed } : {}), title, outcome, reason,
        ...(outcome === REPEATS_LISTED ? { listedAt: placeText(byKey.get(listedKey)) } : {}),
        ...(filedEntry === "" ? {} : { filedEntry }),
      };
    }),
  };
}
