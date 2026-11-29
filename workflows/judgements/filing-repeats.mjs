// Filing repeats: which of a round's unverified entries (unsettled findings
// and observations from outside the change) describe a problem the filing
// destination already holds, or one an entry before them in the round
// describes, and so are not filed. The stage is shown the entries the round
// would file once the rules of place have been applied (one entry for a
// place, none at a place a confirmed finding or a filed entry holds), with
// the destination's text as the run read it. Place and wording do not tell
// a repeat, so its agent reads the code in the clone to learn what an entry
// is about. It never checks an entry.

export const NOT_A_REPEAT = "not-a-repeat";
export const REPEATS_FILED = "repeats-filed";
export const REPEATS_LISTED = "repeats-listed";
export const OUTCOMES = [NOT_A_REPEAT, REPEATS_FILED, REPEATS_LISTED];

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
  //                  its severity, outsideFact and wouldSettle
  //   filedEntries   the destination's text as read (the file on the
  //                  default branch, or the open issues' titles and
  //                  bodies), or a sentence saying that it holds nothing.
  //                  A destination that could not be read is not put to
  //                  the stage
  // }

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
};
