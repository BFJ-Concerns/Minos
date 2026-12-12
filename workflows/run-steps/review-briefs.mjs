import { dispatchReview } from "./dispatch-review.mjs";

export async function reviewBriefs(run, { inspection, review }) {
  if (inspection.reviewBase === null) return;
  // A carried main verdict belongs to this same range. Only claims still
  // standing can cover a discovery. Refuting a claim can reveal a real fault.
  const mainFindings = [...review.confirmedFindings, ...(review.unsettledFindings ?? [])]
    .map(({ title, path, line, removed, explanation, dependsOn }) =>
      ({ title, path, line, removed, explanation, dependsOn }));
  const { verdict, file, dispatchProblem } = await dispatchReview(run, inspection, {
    name: "review-brief", mainFindings, builder: "review-brief-inputs.mjs", workflow: "review-briefs.js",
  });
  return { briefReview: verdict, briefReviewFile: file, briefDispatchProblem: dispatchProblem };
}
