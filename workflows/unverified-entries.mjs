// The unverified material a round would file: the findings a verifier
// left unsettled, final-round discoveries and out-of-scope observations.
// Nobody confirmed any of it, so it gives way by place to everything that
// was confirmed, and a round files one entry for a place. The publication
// composer files what this selects, and the filing-repeats step puts the
// same selection to its stage before the composer runs, so both read the
// round's verdicts through this one function.

export const UNSETTLED_FINDING = "unsettled-finding";
export const OUT_OF_SCOPE_OBSERVATION = "out-of-scope-observation";

export const VERIFICATION_OBSERVATION = "verification-observation";
export const OBSERVATION_KINDS = [OUT_OF_SCOPE_OBSERVATION, VERIFICATION_OBSERVATION];

// Entry kinds nobody confirmed.
export const UNVERIFIED_KINDS = [...OBSERVATION_KINDS, UNSETTLED_FINDING];

import { placeKey, placesOf } from "./finding-places.mjs";

// The unverified entries of a round in the order they are filed: one for
// each place (finding-places.mjs), the unsettled findings ahead of the observations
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
  // An entry about removed code keeps its review's target, by
  // which its line is numbered.
  const atTarget = (field) => verdicts.flatMap((verdict) => (verdict[field] || []).map((finding) =>
    finding.removed === true ? { ...finding, reviewTarget: verdict.reviewed?.target } : finding)).filter(firstAtItsPlace);
  const unsettled = atTarget("unsettledFindings");
  const discoveries = atTarget("verificationObservations");
  const observations = verdicts.flatMap((verdict) => verdict.outOfScopeObservations || []).filter(firstAtItsPlace);
  return [
    ...unsettled.map(({ title, severity, path, line, removed, reviewTarget, explanation, outsideFact, wouldSettle }) =>
      ({ kind: UNSETTLED_FINDING, title, severity, path, line, ...(removed === true ? { removed, reviewTarget } : {}), explanation, outsideFact, wouldSettle })),
    ...discoveries.map(({ title, path, line, removed, reviewTarget, explanation }) =>
      ({ kind: VERIFICATION_OBSERVATION, title, path, line, ...(removed === true ? { removed, reviewTarget } : {}), explanation })),
    ...observations.map(({ title, path, line, explanation }) => ({ kind: OUT_OF_SCOPE_OBSERVATION, title, path, line, explanation })),
  ];
}
