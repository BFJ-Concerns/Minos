// The unverified material a round would file: the findings a verifier
// left unsettled and the observations reviewers made outside the change.
// Nobody confirmed any of it, so it gives way by place to everything that
// was confirmed, and a round files one entry for a place. The publication
// composer files what this selects, and the filing-repeats step puts the
// same selection to its stage before the composer runs, so both read the
// round's verdicts through this one function.

export const UNSETTLED_FINDING = "unsettled-finding";
export const OUT_OF_SCOPE_OBSERVATION = "out-of-scope-observation";

// Entry kinds nobody confirmed.
export const UNVERIFIED_KINDS = [OUT_OF_SCOPE_OBSERVATION, UNSETTLED_FINDING];

// A place is a path and line. Keys are JSON-encoded tuples: a path may
// contain any character, so a delimiter-joined string could make two
// distinct places read as one.
export function placeKey({ path, line }) {
  return JSON.stringify([path, line]);
}

// Every place a finding names: its own, and each it lists in `alsoAt` as
// `path:line`.
export function placesOf(finding) {
  return [placeKey(finding), ...(finding.alsoAt || []).map((at) => {
    const separator = at.lastIndexOf(":");
    return placeKey({ path: at.slice(0, separator), line: Number(at.slice(separator + 1)) });
  })];
}

// The unverified entries of a round in the order they are filed: one for
// each path and line, the unsettled findings ahead of the observations
// and, within each, `verdicts` in the order given. Reviewers describe one
// problem in different words, so a title never tells a second entry at a
// place from the first. None stands at a place a confirmed finding of the
// round names, whatever became of that finding afterwards, nor at a place
// of an `outstanding` finding, a blocking finding an earlier round
// confirmed that still stands: nothing Minos confirmed is filed as
// unchecked.
export function unverifiedEntries(verdicts, outstanding = []) {
  const occupied = new Set([
    ...verdicts.flatMap((verdict) => verdict.confirmedFindings || []).flatMap(placesOf),
    ...outstanding.flatMap(placesOf),
  ]);
  const firstAtItsPlace = (entry) => {
    const key = placeKey(entry);
    if (occupied.has(key)) return false;
    occupied.add(key);
    return true;
  };
  // An unsettled finding about removed code keeps its review's target, by
  // which its line is numbered.
  const unsettled = verdicts.flatMap((verdict) => (verdict.unsettledFindings || []).map((finding) =>
    finding.removed === true ? { ...finding, reviewTarget: verdict.reviewed?.target } : finding)).filter(firstAtItsPlace);
  const observations = verdicts.flatMap((verdict) => verdict.outOfScopeObservations || []).filter(firstAtItsPlace);
  return [
    ...unsettled.map(({ title, severity, path, line, removed, reviewTarget, explanation, outsideFact, wouldSettle }) =>
      ({ kind: UNSETTLED_FINDING, title, severity, path, line, ...(removed === true ? { removed, reviewTarget } : {}), explanation, outsideFact, wouldSettle })),
    ...observations.map(({ title, path, line, explanation }) => ({ kind: OUT_OF_SCOPE_OBSERVATION, title, path, line, explanation })),
  ];
}
