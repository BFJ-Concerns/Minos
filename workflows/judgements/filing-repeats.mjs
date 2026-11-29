// Filing repeats: which of a round's unverified entries (unsettled findings
// and observations from outside the change) describe a problem the filing
// destination already holds, or one an entry before them in the round
// describes, and so are not filed. The stage is shown the entries the round
// would file once the rules of place have been applied (one entry for a
// place, none at a place a confirmed finding or a filed entry holds), with
// the destination's text as the run read it. Place and wording do not tell
// a repeat, so its agent reads the code in the clone to learn what an entry
// is about. It never checks an entry.

import { UNSETTLED_FINDING, UNVERIFIED_KINDS } from "../unverified-entries.mjs";

export const NOT_A_REPEAT = "not-a-repeat";
export const REPEATS_FILED = "repeats-filed";
export const REPEATS_LISTED = "repeats-listed";
export const OUTCOMES = [NOT_A_REPEAT, REPEATS_FILED, REPEATS_LISTED];

// What only an unsettled finding carries. The verifier may have named
// neither fact, so each is checked only where it is given.
const UNSETTLED_FIELDS = ["severity", "outsideFact", "wouldSettle"];

function entryProblem(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return "each entry must be an object";
  if (typeof entry.key !== "string" || entry.key === "") return "an entry's key must be a non-empty string";
  if (!UNVERIFIED_KINDS.includes(entry.kind)) return `entry ${entry.key} is of no unverified kind`;
  if (typeof entry.path !== "string" || entry.path === "" || !Number.isInteger(entry.line)) return `entry ${entry.key} needs its path and line`;
  for (const field of ["title", "explanation"])
    if (typeof entry[field] !== "string") return `entry ${entry.key} needs its ${field}`;
  for (const field of UNSETTLED_FIELDS) {
    if (entry[field] === undefined) continue;
    if (entry.kind !== UNSETTLED_FINDING) return `entry ${entry.key} is no unsettled finding and carries ${field}`;
    if (typeof entry[field] !== "string") return `entry ${entry.key} gives its ${field} as something other than text`;
  }
  if (entry.removed !== undefined && entry.removed !== true) return `entry ${entry.key} marks its line removed as something other than true`;
  if (entry.removed === true && entry.kind !== UNSETTLED_FINDING) return `entry ${entry.key} is no unsettled finding and is marked removed`;
  if ((entry.removed === true) !== (typeof entry.reviewTarget === "string" && entry.reviewTarget !== ""))
    return `entry ${entry.key} must carry a reviewTarget exactly when its line was removed`;
  return null;
}

export const stage = {
  name: "filing-repeats",
  slots: ["head", "repository", "entries", "filed-entries"],

  // {
  //   head           the commit the pull request stands at
  //   repository     the reviewed repository, as owner/name: one
  //                  destination may serve several, and an entry about
  //                  another repository is never the one repeated
  //   entries        the unverified entries the round would file, in
  //                  filing order, unsettled findings before observations,
  //                  each { key, kind, path, line, title, explanation }
  //                  with the kind unsettled-finding or
  //                  out-of-scope-observation, and on an unsettled finding
  //                  its severity, outsideFact and wouldSettle, and
  //                  `removed: true` and `reviewTarget` where its line is
  //                  one the change removed, numbered at the merge base of
  //                  that target and the head
  //   filedEntries   the destination's text as read (the file on the
  //                  default branch, or the open issues' titles and
  //                  bodies), or a sentence saying that it holds nothing.
  //                  A destination that could not be read is not put to
  //                  the stage
  // }
  inputProblem(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return "the input must be an object";
    if (typeof input.head !== "string" || input.head === "") return "head must be a commit";
    if (typeof input.repository !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(input.repository)) return "repository must be an owner/name";
    if (!Array.isArray(input.entries) || input.entries.length === 0) return "entries must be a non-empty list";
    const keys = new Set();
    for (const entry of input.entries) {
      const problem = entryProblem(entry);
      if (problem) return problem;
      if (keys.has(entry.key)) return `entries name ${entry.key} twice`;
      keys.add(entry.key);
    }
    return typeof input.filedEntries === "string" && input.filedEntries.trim() !== ""
      ? null : "filedEntries must give the destination's text or say that it holds nothing";
  },

  promptValues(input) {
    return {
      head: input.head,
      repository: input.repository,
      entries: JSON.stringify(input.entries, null, 2),
      "filed-entries": input.filedEntries,
    };
  },

  // One answer for each entry shown. `listedKey` names the entry a
  // `repeats-listed` answer repeats and `filedEntry` quotes the entry on
  // file a `repeats-filed` answer repeats, for the report's reader to
  // search the destination with; each is an empty string under any other
  // outcome. Every field is required, since the judgement role may run on
  // an engine whose schemas take no optional property.
  //
  // The schema cannot say that every entry is answered once, that
  // `listedKey` and `filedEntry` are filled under their own outcome and
  // empty under the others, that the reason is not blank, or that
  // `listedKey` names an entry listed before the one answered. That last
  // rule is what keeps the first entry on a problem: an entry can be held
  // back as a repeat only of one before it, so the first is never a repeat
  // of another in the round and no two are held back as repeats of each
  // other.
  answerSchema(input) {
    const keys = input.entries.map((entry) => entry.key);
    return {
      type: "object",
      additionalProperties: false,
      required: ["entries"],
      properties: {
        entries: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["key", "outcome", "listedKey", "filedEntry", "reason"],
            properties: {
              key: { type: "string", enum: keys },
              outcome: { type: "string", enum: OUTCOMES },
              listedKey: { type: "string", enum: ["", ...keys] },
              filedEntry: { type: "string" },
              reason: { type: "string" },
            },
          },
        },
      },
    };
  },

  // What the schema cannot say, as the comment above lists it. An answer
  // that breaks one of these names no usable repeat: the step that asked
  // then files none of the entries and records why.
  answerProblem(answer, input) {
    const keys = input.entries.map((entry) => entry.key);
    const answered = new Set();
    for (const entry of answer.entries) {
      if (answered.has(entry.key)) return `entry ${entry.key} is answered twice`;
      answered.add(entry.key);
      if (typeof entry.reason !== "string" || entry.reason.trim() === "") return `the reason for ${entry.key} is blank`;
      const listed = entry.outcome === REPEATS_LISTED;
      const filed = entry.outcome === REPEATS_FILED;
      if (!listed && entry.listedKey !== "") return `entry ${entry.key} names a listed entry it is not said to repeat`;
      if (!filed && entry.filedEntry !== "") return `entry ${entry.key} quotes a filed entry it is not said to repeat`;
      if (filed && entry.filedEntry.trim() === "") return `entry ${entry.key} repeats a filed entry and quotes none`;
      if (listed) {
        const repeated = keys.indexOf(entry.listedKey);
        if (repeated === -1) return `entry ${entry.key} repeats a listed entry and names none`;
        if (repeated >= keys.indexOf(entry.key)) return `entry ${entry.key} repeats ${entry.listedKey}, which is not listed before it`;
      }
    }
    const missing = keys.filter((key) => !answered.has(key));
    return missing.length === 0 ? null : `no answer for ${missing.join(", ")}`;
  },
};

// The entries an answer holds back from filing: every one it calls a
// repeat, of an entry on file or of one listed before it.
export function repeats(answer) {
  return answer.entries.filter((entry) => entry.outcome !== NOT_A_REPEAT);
}
