import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DECISION_KIND,
  DIGEST_KIND,
  validateVerdictDecision,
  verdictDigest,
} from "./verdict-classification.mjs";

const cliPath = fileURLToPath(new URL("./verdict-classification.mjs", import.meta.url));

function finding(overrides = {}) {
  return {
    id: "specialist-1:1",
    title: "Off-by-one in retry bound",
    severity: "High",
    confidence: 80,
    verifierConfidence: 90,
    path: "internal/retry.go",
    line: 42,
    explanation: "The loop retries one time fewer than the configured bound.",
    ...overrides,
  };
}

function verdict(findings) {
  return { status: "complete", confirmedFindings: findings };
}

function completeDigest(findings, threshold = "High") {
  const digest = verdictDigest({ review: verdict(findings), threshold });
  assert.equal(digest.status, "complete");
  return digest;
}

function decision(digest, overrides = {}) {
  return {
    kind: DECISION_KIND,
    verdict: digest.findings.some((entry) => entry.atOrAboveThreshold) ? "request-changes" : "clean",
    basis: "the gating finding is a confirmed defect in the change's own logic",
    findings: digest.findings.map((entry) => ({ key: entry.key, gating: entry.atOrAboveThreshold })),
    ...overrides,
  };
}

test("digest reports threshold position per finding and the advisory indication", () => {
  const digest = completeDigest([
    finding(),
    finding({ id: "specialist-2:1", title: "Sloppy log wording", severity: "Low", line: 7 }),
  ]);
  assert.equal(digest.kind, DIGEST_KIND);
  assert.equal(digest.threshold, "High");
  assert.equal(digest.findings.length, 2);
  assert.equal(digest.atOrAboveThresholdKeys.length, 1);
  assert.equal(digest.belowThresholdKeys.length, 1);
  assert.equal(digest.thresholdIndication, "request-changes");
  const below = digest.findings.find((entry) => !entry.atOrAboveThreshold);
  assert.equal(below.severity, "Low");
});

test("digest with no at-or-above-threshold finding indicates clean", () => {
  const digest = completeDigest([finding({ severity: "Low" })]);
  assert.equal(digest.thresholdIndication, "clean");
});

test("an omitted threshold defaults High findings to the gating side", () => {
  const digest = verdictDigest({ review: verdict([finding({ severity: "High" })]) });
  assert.equal(digest.status, "complete");
  assert.equal(digest.threshold, "High");
  assert.deepEqual(digest.atOrAboveThresholdKeys, ["specialist-1:1"]);
  assert.equal(digest.thresholdIndication, "request-changes");
});

test("digest fails closed on an incomplete review, an unknown threshold, and duplicate identities", () => {
  assert.equal(verdictDigest({ review: { status: "incomplete", confirmedFindings: [] } }).status, "invalid");
  assert.equal(verdictDigest({ review: verdict([]), threshold: "P1" }).status, "invalid");
  const duplicated = verdictDigest({ review: verdict([finding(), finding()]) });
  assert.equal(duplicated.status, "invalid");
  assert.match(duplicated.reason, /duplicate identities/);
});

test("digest keys by the verdict's finding id, so two findings at one site stay distinct", () => {
  const digest = completeDigest([
    finding({ id: "specialist-1:1" }),
    finding({ id: "specialist-2:1" }),
  ]);
  assert.equal(digest.status, "complete");
  assert.deepEqual(digest.findings.map((entry) => entry.key), ["specialist-1:1", "specialist-2:1"]);
});

test("an unknown class or malformed undergrade is refused wherever it appears", () => {
  const digest = completeDigest([finding()]);
  const unknownClass = decision(digest, {
    findings: [{ key: digest.findings[0].key, gating: true, class: "just-because" }],
  });
  const refused = validateVerdictDecision(unknownClass, digest);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /unknown class/);

  const badUndergrade = decision(digest, {
    findings: [{ key: digest.findings[0].key, gating: true, undergrade: "  " }],
  });
  const refusedUndergrade = validateVerdictDecision(badUndergrade, digest);
  assert.equal(refusedUndergrade.ok, false);
  assert.match(refusedUndergrade.reason, /undergrade must be a non-empty string/);
});

test("a gating finding carrying a never-gating class is refused", () => {
  const digest = completeDigest([finding()]);
  for (const className of ["declared-out-of-scope", "speculative-hardening", "already-raised"]) {
    const classed = decision(digest, {
      findings: [{ key: digest.findings[0].key, gating: true, class: className }],
    });
    const refused = validateVerdictDecision(classed, digest);
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /a gating finding carries no never-gating class/);
  }
});

test("a defect label is a non-empty string whose members gate alike", () => {
  const digest = completeDigest([
    finding(),
    finding({ id: "specialist-2:1", title: "Retry bound short by one at the loop exit", line: 57 }),
  ]);
  const [first, second] = digest.findings;
  const blank = decision(digest, {
    findings: [{ key: first.key, gating: true, defect: " " }, { key: second.key, gating: true }],
  });
  const refusedBlank = validateVerdictDecision(blank, digest);
  assert.equal(refusedBlank.ok, false);
  assert.match(refusedBlank.reason, /defect must be a non-empty label/);
  // Labels are compared exactly by the composer, so a padded one is refused
  // here rather than silently failing to merge there.
  const padded = decision(digest, {
    findings: [{ key: first.key, gating: true, defect: "retry-bound " }, { key: second.key, gating: true, defect: "retry-bound" }],
  });
  assert.match(validateVerdictDecision(padded, digest).reason, /without surrounding whitespace/);

  const split = decision(digest, {
    findings: [{ key: first.key, gating: true, defect: "retry-bound" }, { key: second.key, gating: false, class: "speculative-hardening", defect: "retry-bound" }],
  });
  const refusedSplit = validateVerdictDecision(split, digest);
  assert.equal(refusedSplit.ok, false);
  assert.match(refusedSplit.reason, /labelled one defect gate differently: retry-bound/);

  // One labelled defect is published or withheld as one, so a label whose
  // members carry different classes is refused too.
  const mixed = decision(digest, { verdict: "clean",
    findings: [{ key: first.key, gating: false, class: "speculative-hardening", defect: "retry-bound" }, { key: second.key, gating: false, class: "declared-out-of-scope", defect: "retry-bound" }],
  });
  assert.match(validateVerdictDecision(mixed, digest).reason, /labelled one defect are classed differently: retry-bound/);

  const labelled = decision(digest, {
    findings: [{ key: first.key, gating: true, defect: "retry-bound" }, { key: second.key, gating: true, defect: "retry-bound" }],
  });
  assert.deepEqual(validateVerdictDecision(labelled, digest), { ok: true });
});

test("a defect label's already-raised members stand apart from the call its other sites take", () => {
  const digest = completeDigest([
    finding(),
    finding({ id: "specialist-2:1", title: "Retry bound short by one at the loop exit", line: 57 }),
    finding({ id: "specialist-3:1", title: "Retry bound short by one in the backoff", line: 71 }),
  ]);
  const [earlier, fresh, other] = digest.findings;
  const raised = { key: earlier.key, gating: false, class: "already-raised", defect: "retry-bound" };
  const gated = decision(digest, {
    findings: [raised, { key: fresh.key, gating: true, defect: "retry-bound" }, { key: other.key, gating: true, defect: "retry-bound" }],
  });
  assert.deepEqual(validateVerdictDecision(gated, digest), { ok: true });
  const advisory = decision(digest, { verdict: "clean",
    findings: [raised, { key: fresh.key, gating: false, class: "declared-out-of-scope", defect: "retry-bound" }, { key: other.key, gating: false, class: "declared-out-of-scope", defect: "retry-bound" }],
  });
  assert.deepEqual(validateVerdictDecision(advisory, digest), { ok: true });
  // The sites the author has not been told of still take one call.
  const split = decision(digest, {
    findings: [raised, { key: fresh.key, gating: true, defect: "retry-bound" }, { key: other.key, gating: false, class: "speculative-hardening", defect: "retry-bound" }],
  });
  assert.match(validateVerdictDecision(split, digest).reason, /labelled one defect gate differently: retry-bound/);
});

// Whether the author already has a defect is a fact about its site: two
// findings of one defect at one line cannot be both already raised and new.
for (const order of ["raised first", "new first"]) {
  const listed = (pair) => (order === "raised first" ? pair : [...pair].reverse());

  test(`findings at one site under one title that no label joins take their own answers on already raised (${order})`, () => {
    const digest = completeDigest([finding(), finding({ id: "specialist-2:1", title: "  off-by-one IN retry bound " })]);
    const [first, second] = digest.findings;
    const apart = validateVerdictDecision(decision(digest, {
      findings: listed([{ key: first.key, gating: false, class: "already-raised" }, { key: second.key, gating: true }]),
    }), digest);
    assert.deepEqual(apart, { ok: true });
    const labelled = validateVerdictDecision(decision(digest, {
      findings: listed([{ key: first.key, gating: false, class: "already-raised", defect: "retry-bound" }, { key: second.key, gating: true, defect: "retry-bound" }]),
    }), digest);
    assert.equal(labelled.ok, false);
    assert.equal(labelled.reason, "findings labelled retry-bound at internal/retry.go:42 are already raised in one disposition and new in another");
  });

  test(`a label's findings at one site under two titles take one answer on already raised (${order})`, () => {
    const digest = completeDigest([finding(), finding({ id: "specialist-2:1", title: "Retry loop stops one attempt early" })]);
    const [first, second] = digest.findings;
    const refused = validateVerdictDecision(decision(digest, {
      findings: listed([{ key: first.key, gating: false, class: "already-raised", defect: "retry-bound" }, { key: second.key, gating: true, defect: "retry-bound" }]),
    }), digest);
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, "findings labelled retry-bound at internal/retry.go:42 are already raised in one disposition and new in another");
    // Distinct defects at one line are separate facts.
    const distinct = validateVerdictDecision(decision(digest, {
      findings: [{ key: first.key, gating: false, class: "already-raised" }, { key: second.key, gating: true }],
    }), digest);
    assert.deepEqual(distinct, { ok: true });
  });
}

// A removed line is numbered in the file before the change, so it and a
// line of the head that share a number are two sites, and a label's
// findings at the two may answer apart on already raised.
test("a removed line and a line of the head that share a number are two sites for already raised", () => {
  const review = { ...verdict([finding(), finding({ id: "specialist-2:1", removed: true })]), reviewed: { target: "a".repeat(40) } };
  const digest = verdictDigest({ review, threshold: "High" });
  const [headLine, removedLine] = digest.findings;
  assert.equal(headLine.removed, undefined);
  assert.deepEqual([removedLine.removed, removedLine.reviewTarget], [true, "a".repeat(40)]);
  assert.deepEqual(validateVerdictDecision(decision(digest, {
    findings: [{ key: headLine.key, gating: true, defect: "retry-bound" }, { key: removedLine.key, gating: false, class: "already-raised", defect: "retry-bound" }],
  }), digest), { ok: true });

  const bothRemoved = verdictDigest({ review: { ...review, confirmedFindings: review.confirmedFindings.map((one) => ({ ...one, removed: true })) }, threshold: "High" });
  const [first, second] = bothRemoved.findings;
  const refused = validateVerdictDecision(decision(bothRemoved, {
    findings: [{ key: first.key, gating: true, defect: "retry-bound" }, { key: second.key, gating: false, class: "already-raised", defect: "retry-bound" }],
  }), bothRemoved);
  assert.equal(refused.reason, "findings labelled retry-bound at removed internal/retry.go:42 are already raised in one disposition and new in another");
});

test("a defect label spelled like another finding's title is a separate identity", () => {
  const digest = completeDigest([
    finding({ id: "a", title: "Cache leak" }),
    finding({ id: "b", title: "Wrong result" }),
    finding({ id: "c", title: "Wrong result again", line: 43 }),
  ]);
  const checked = validateVerdictDecision(decision(digest, {
    findings: [
      { key: "a", gating: false, class: "already-raised" },
      { key: "b", gating: true, defect: "cache leak" },
      { key: "c", gating: true, defect: "cache leak" },
    ],
  }), digest);
  assert.deepEqual(checked, { ok: true });
});

test("a coherent decision validates", () => {
  const digest = completeDigest([finding()]);
  assert.deepEqual(validateVerdictDecision(decision(digest), digest), { ok: true });
});

test("validation refuses a missing basis", () => {
  const digest = completeDigest([finding()]);
  const result = validateVerdictDecision(decision(digest, { basis: "  " }), digest);
  assert.equal(result.ok, false);
  assert.match(result.reason, /non-empty basis/);
});

test("declassifying an at-or-above-threshold finding requires one of the never-gating classes", () => {
  const digest = completeDigest([finding()]);
  const unnamed = decision(digest, {
    verdict: "clean",
    findings: [{ key: digest.findings[0].key, gating: false }],
  });
  const refused = validateVerdictDecision(unnamed, digest);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /declared-out-of-scope, speculative-hardening, already-raised/);

  for (const className of ["declared-out-of-scope", "speculative-hardening", "already-raised"]) {
    const named = decision(digest, {
      verdict: "clean",
      findings: [{ key: digest.findings[0].key, gating: false, class: className }],
    });
    assert.deepEqual(validateVerdictDecision(named, digest), { ok: true });
  }
});

test("gating a below-threshold finding requires an undergrade basis naming it", () => {
  const digest = completeDigest([finding({ severity: "Low" })]);
  const unnamed = decision(digest, {
    verdict: "request-changes",
    findings: [{ key: digest.findings[0].key, gating: true }],
  });
  const refused = validateVerdictDecision(unnamed, digest);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /undergrade basis/);

  const named = decision(digest, {
    verdict: "request-changes",
    findings: [{ key: digest.findings[0].key, gating: true, undergrade: "a data-loss path graded Low" }],
  });
  assert.deepEqual(validateVerdictDecision(named, digest), { ok: true });
});

test("every confirmed finding needs exactly one disposition", () => {
  const digest = completeDigest([finding(), finding({ id: "specialist-3:1", title: "Second defect", line: 9 })]);
  const missing = decision(digest, { findings: [decision(digest).findings[0]] });
  const refusedMissing = validateVerdictDecision(missing, digest);
  assert.equal(refusedMissing.ok, false);
  assert.match(refusedMissing.reason, /no disposition/);

  const doubled = decision(digest, {
    findings: [decision(digest).findings[0], decision(digest).findings[0], decision(digest).findings[1]],
  });
  const refusedDoubled = validateVerdictDecision(doubled, digest);
  assert.equal(refusedDoubled.ok, false);
  assert.match(refusedDoubled.reason, /disposed of twice/);

  const unknown = decision(digest, {
    findings: [...decision(digest).findings, { key: "no-such-key", gating: false }],
  });
  const refusedUnknown = validateVerdictDecision(unknown, digest);
  assert.equal(refusedUnknown.ok, false);
  assert.match(refusedUnknown.reason, /unknown finding/);
});

test("the verdict must match the gating outcome in both directions", () => {
  const digest = completeDigest([finding()]);
  const understated = decision(digest, { verdict: "clean" });
  const refused = validateVerdictDecision(understated, digest);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /request-changes/);

  const cleanDigest = completeDigest([finding({ severity: "Low" })]);
  const overstated = decision(cleanDigest, {
    verdict: "request-changes",
    findings: [{ key: cleanDigest.findings[0].key, gating: false }],
  });
  const refusedClean = validateVerdictDecision(overstated, cleanDigest);
  assert.equal(refusedClean.ok, false);
  assert.match(refusedClean.reason, /verdict is clean/);
});

test("CLI --digest and --validate run the same policy; argument errors exit 2", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "verdict-classification-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const verdictPath = join(scratch, "verdict.json");
  writeFileSync(verdictPath, JSON.stringify(verdict([finding()])));
  const digest = JSON.parse(execFileSync(
    process.execPath, [cliPath, "--digest", verdictPath], { encoding: "utf8" },
  ));
  assert.equal(digest.status, "complete");
  assert.equal(digest.threshold, "High");
  assert.equal(digest.thresholdIndication, "request-changes");

  const explicitDigest = JSON.parse(execFileSync(
    process.execPath, [cliPath, "--digest", verdictPath, "Critical"], { encoding: "utf8" },
  ));
  assert.equal(explicitDigest.threshold, "Critical");
  assert.equal(explicitDigest.thresholdIndication, "clean");

  const defaultDecisionPath = join(scratch, "default-decision.json");
  writeFileSync(defaultDecisionPath, JSON.stringify(decision(digest)));
  const validatedAtDefault = JSON.parse(execFileSync(
    process.execPath, [cliPath, "--validate", verdictPath, defaultDecisionPath], { encoding: "utf8" },
  ));
  assert.deepEqual(validatedAtDefault, { ok: true });

  const decisionPath = join(scratch, "decision.json");
  writeFileSync(decisionPath, JSON.stringify(decision(explicitDigest)));
  const validated = JSON.parse(execFileSync(
    process.execPath, [cliPath, "--validate", verdictPath, decisionPath, "Critical"], { encoding: "utf8" },
  ));
  assert.deepEqual(validated, { ok: true });

  const usage = (args) => {
    try {
      execFileSync(process.execPath, [cliPath, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      assert.fail("expected a usage exit");
    } catch (error) {
      assert.equal(error.status, 2);
      assert.match(String(error.stderr), /usage:/);
    }
  };
  usage([]);
  usage(["--digest"]);
  usage(["--validate", verdictPath]);
});

test("the classification command prints a digest when invoked through a link", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "minos-verdict-classification-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const command = join(scratch, "linked-command.mjs");
  symlinkSync(cliPath, command);
  const review = verdict([finding()]);
  const verdictPath = join(scratch, "verdict.json");
  writeFileSync(verdictPath, JSON.stringify(review));
  const output = execFileSync(process.execPath, [command, "--digest", verdictPath], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(output), verdictDigest({ review }));
});
