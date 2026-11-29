import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { findingComment, issueLogEntry, readEntrySites, readFindingSites } from "./finding-presentation.mjs";
import { parsePlace, placeKey, placeText, placesOf } from "./finding-places.mjs";
import { presentSites } from "./judgements/earlier-findings.mjs";

test("a place's text says whether its line was removed, and reads back as it was written", () => {
  assert.equal(placeText({ path: "a.go", line: 3 }), "a.go:3");
  assert.equal(placeText({ path: "a.go", line: 3, removed: true }), "a.go:3 (removed)");
  assert.deepEqual(parsePlace("a.go:3"), { path: "a.go", line: 3 });
  assert.deepEqual(parsePlace("dir with space/x:y.go:7 (removed)"), { path: "dir with space/x:y.go", line: 7, removed: true });
  for (const bad of ["a.go", "a.go:0", ":3", "a.go:3 (deleted)", "a.go:3(removed)", 3, null])
    assert.equal(parsePlace(bad), null, String(bad));
});

test("two places are one only where path, line and removed mark agree", () => {
  assert.equal(placeKey({ path: "a.go", line: 3 }), placeKey({ path: "a.go", line: 3, removed: false }));
  assert.notEqual(placeKey({ path: "a.go", line: 3 }), placeKey({ path: "a.go", line: 3, removed: true }));
  assert.deepEqual(placesOf({ path: "a.go", line: 3, removed: true, alsoAt: ["a.go:3", "b.go:4 (removed)"] }), [
    placeKey({ path: "a.go", line: 3, removed: true }),
    placeKey({ path: "a.go", line: 3 }),
    placeKey({ path: "b.go", line: 4, removed: true }),
  ]);
});

test("a finding comment and an issue-log entry show each other site's mark, and are read back with it", () => {
  const finding = {
    title: "Bounds check removed", severity: "High", path: "a.go", line: 3, explanation: "Why.",
    alsoAt: ["a.go:3 (removed)", "b.go:4"],
    proposingModel: { resolvedModel: "p" }, verifyingModel: { resolvedModel: "v" },
  };
  const comment = findingComment(finding, { gating: true });
  assert.match(comment.body, /Also at: `a\.go:3` \(removed\), `b\.go:4`\./);
  assert.deepEqual(readFindingSites(comment.body), { alsoAt: finding.alsoAt });

  for (const own of [{}, { removed: true, numberedAt: "a1b2c3d4e5f6a7b8" }, { removed: true, reviewTarget: "a1b2c3d4e5f6a7b8" }]) {
    const entry = issueLogEntry({ ...finding, ...own, kind: "advisory-finding" }, "Filed by Minos");
    assert.deepEqual(readEntrySites(entry, "a.go:3"), finding.alsoAt, entry);
  }
});

test("a standing finding's places keep their marks, each place once", () => {
  assert.deepEqual(presentSites(["a.go:3 (removed)", "a.go:3", "a.go:3 (removed)", "b.go:4"]),
    { path: "a.go", line: 3, removed: true, alsoAt: ["a.go:3", "b.go:4"] });
  assert.deepEqual(presentSites(["a.go:3"]), { path: "a.go", line: 3 });
});
