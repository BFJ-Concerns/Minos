import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fixtureArchive as archiveFixture } from "./archive-fixture.mjs";
import { adjudicate } from "./run-record-adjudicator.mjs";

const legs = [
  { label: "exploration", role: "exploration", pinnedModel: "gpt-6.1-sol" },
  { label: "specialist-1", role: "specialist", pinnedModel: "gpt-6.1-sol" },
  { label: "verify-1", role: "verifier", pinnedModel: "claude-opus-5-5" },
];

const envelope = {
  reviewed: { target: "target-sha", head: "head-sha", occasion: null },
  stage: "present",
  requiredModelEvidence: legs,
  proposedFindings: [{
    id: "specialist-1:1",
    source: "Correctness",
    title: "Distinct failure",
    severity: "High",
    confidence: 86,
    path: "internal/review.go",
    line: 42,
    explanation: "The changed branch accepts an invalid state.",
    proposingLabel: "specialist-1",
    verifyLabel: "verify-1",
    rawVerifier: { verdict: "confirmed", confidence: 94, severity: "High", reason: "The invalid state is reachable.", outsideFact: "", wouldSettle: "" },
  }],
  briefs: [{ brief: ".review/errors.md", title: "Error handling", status: "run", reason: "applicable concern reviewed" }],
  misconfigurations: [],
  dispatches: [{ brief: ".review/errors.md", label: "specialist-1" }],
  reviewers: [],
};

const zeroLegEnvelope = {
  reviewed: { target: "target-sha", head: "head-sha", occasion: null },
  stage: "absent",
  requiredModelEvidence: [],
  proposedFindings: [],
  briefs: [],
  misconfigurations: [],
  dispatches: [],
  reviewers: [],
};

function fixtureArchive(t, options = {}) {
  return archiveFixture(t, {
    records: {
      exploration: { status: "complete", resolved_model: "gpt-6.1-sol-served" },
      "specialist-1": { status: "complete", resolved_model: "gpt-6.1-sol-served" },
      "verify-1": { status: "complete", resolved_model: "claude-opus-5-5" },
    },
    ...options,
  });
}

function assertWithheld(adapterVerdict, condition) {
  assert.notEqual(adapterVerdict.status, "complete");
  assert.ok(adapterVerdict.incomplete.length > 0);
  if (typeof condition === "string")
    assert.ok(adapterVerdict.incomplete.includes(condition), adapterVerdict.incomplete.join("\n"));
  else
    assert.ok(
      adapterVerdict.incomplete.some((entry) => condition.test(entry)),
      adapterVerdict.incomplete.join("\n"),
    );
  assert.deepEqual(adapterVerdict.confirmedFindings, []);
}

function missingRecordDirectory(t) {
  const recordDir = mkdtempSync(join(tmpdir(), "minos-missing-adjudicator-fixture-"));
  rmSync(recordDir, { recursive: true });
  t.after(() => rmSync(recordDir, { recursive: true, force: true }));
  return recordDir;
}

test("complete legs and a complete verifier result produce a complete adapter verdict", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const adapterVerdict = await adjudicate({ envelope, recordDir: fixtureArchiveDir });

  assert.equal(adapterVerdict.status, "complete");
  assert.equal(adapterVerdict.complete, true);
  assert.deepEqual(adapterVerdict.confirmedFindings.map((finding) => finding.id), ["specialist-1:1"]);
  // The verdict carries the finding and its model evidence as data; what the
  // author reads is the publication composer's rendering, never the
  // adjudicator's.
  assert.deepEqual(
    adapterVerdict.confirmedFindings.map(({ path, line, proposingModel, verifyingModel }) => ({ path, line, proposingModel, verifyingModel })),
    [{
      path: "internal/review.go",
      line: 42,
      proposingModel: { pinnedModel: "gpt-6.1-sol", resolvedModel: "gpt-6.1-sol-served" },
      verifyingModel: { pinnedModel: "claude-opus-5-5", resolvedModel: "claude-opus-5-5" },
    }],
  );
  assert.equal("reviewBody" in adapterVerdict, false);
  // A main review names its mode and the verdict carries it; the brief
  // stage names none, and nothing but a mode is taken for one.
  assert.equal("mode" in adapterVerdict, false);
  for (const mode of ["specialist", "quick"])
    assert.equal((await adjudicate({ envelope: { ...envelope, mode }, recordDir: fixtureArchiveDir })).mode, mode);
  assert.equal("mode" in await adjudicate({ envelope: { ...envelope, mode: "automatic" }, recordDir: fixtureArchiveDir }), false);
  assert.deepEqual(adapterVerdict.ran, [{ brief: ".review/errors.md", title: "Error handling" }]);
  assert.deepEqual(adapterVerdict.skipped, []);
  assert.deepEqual(adapterVerdict.misconfigurations, []);
  assert.deepEqual(
    adapterVerdict.modelEvidence.map(({ label, resolvedModel, status }) => ({ label, resolvedModel, status })),
    [
      { label: "exploration", resolvedModel: "gpt-6.1-sol-served", status: "complete" },
      { label: "specialist-1", resolvedModel: "gpt-6.1-sol-served", status: "complete" },
      { label: "verify-1", resolvedModel: "claude-opus-5-5", status: "complete" },
    ],
  );
});

for (const [description, findingIds, expectedFindingIds] of [
  ["an omitted findingIds field", undefined, undefined],
  ["a valid findingIds array", ["specialist-1:1"], ["specialist-1:1"]],
]) {
  test(`${description} preserves a complete model-evidence leg`, async (t) => {
    const fixtureArchiveDir = fixtureArchive(t);
    const verifierLeg = { ...legs[2] };
    if (findingIds !== undefined) verifierLeg.findingIds = findingIds;
    const findingIdsEnvelope = {
      ...envelope,
      requiredModelEvidence: [...legs.slice(0, 2), verifierLeg],
    };
    const adapterVerdict = await adjudicate({ envelope: findingIdsEnvelope, recordDir: fixtureArchiveDir });
    assert.equal(adapterVerdict.status, "complete", adapterVerdict.incomplete.join("\n"));
    assert.deepEqual(adapterVerdict.modelEvidence[2].findingIds, expectedFindingIds);
  });
}

for (const [description, findingIds] of [
  ["an empty array", []],
  ["duplicate ids", ["specialist-1:1", "specialist-1:1"]],
  ["an empty id", [""]],
  ["a non-string id", [42]],
  ["a string instead of an array", "specialist-1:1"],
  ["null", null],
  ["an object instead of an array", { id: "specialist-1:1" }],
]) {
  test(`findingIds with ${description} makes its model-evidence leg incomplete`, async (t) => {
    const fixtureArchiveDir = fixtureArchive(t);
    const findingIdsEnvelope = {
      ...envelope,
      requiredModelEvidence: [
        ...legs.slice(0, 2),
        { ...legs[2], findingIds },
      ],
    };
    const adapterVerdict = await adjudicate({ envelope: findingIdsEnvelope, recordDir: fixtureArchiveDir });
    assertWithheld(adapterVerdict, /required model-evidence leg 3 is malformed/);
  });
}

test("a refuted verifier completes the run without publishing a finding", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const refutedEnvelope = {
    ...envelope,
    proposedFindings: [{
      ...envelope.proposedFindings[0],
      rawVerifier: { verdict: "refuted", confidence: 94, severity: "None", reason: "The invalid state is not reachable.", outsideFact: "", wouldSettle: "" },
    }],
  };
  const adapterVerdict = await adjudicate({ envelope: refutedEnvelope, recordDir: fixtureArchiveDir });

  assert.equal(adapterVerdict.status, "complete");
  assert.equal(adapterVerdict.complete, true);
  assert.deepEqual(adapterVerdict.confirmedFindings, []);
  assert.deepEqual(adapterVerdict.unsettledFindings, []);
});

test("a confirmed finding carries the verifier's severity, keeping the proposer's beside it", async (t) => {
  const regraded = {
    ...envelope,
    proposedFindings: [{
      ...envelope.proposedFindings[0],
      rawVerifier: { ...envelope.proposedFindings[0].rawVerifier, severity: "Low" },
    }],
  };
  const adapterVerdict = await adjudicate({ envelope: regraded, recordDir: fixtureArchive(t) });

  assert.equal(adapterVerdict.status, "complete");
  assert.equal(adapterVerdict.confirmedFindings[0].severity, "Low");
  assert.equal(adapterVerdict.confirmedFindings[0].proposedSeverity, "High");
});

test("an unsettled finding completes the run and is never among the confirmed findings", async (t) => {
  const unsettled = {
    ...envelope,
    proposedFindings: [{
      ...envelope.proposedFindings[0],
      rawVerifier: {
        verdict: "unsettled", confidence: 40, severity: "Medium", reason: "The client's retry depends on the server.",
        outsideFact: "", wouldSettle: "Run the retry against a stalled server.",
      },
    }],
  };
  const adapterVerdict = await adjudicate({ envelope: unsettled, recordDir: fixtureArchive(t) });

  assert.equal(adapterVerdict.status, "complete", adapterVerdict.incomplete.join("\n"));
  assert.deepEqual(adapterVerdict.confirmedFindings, []);
  assert.deepEqual(adapterVerdict.operatorAttention, []);
  assert.equal(adapterVerdict.unsettledFindings.length, 1);
  assert.deepEqual(
    (({ id, verdict, severity, proposedSeverity, outsideFact, wouldSettle }) =>
      ({ id, verdict, severity, proposedSeverity, outsideFact, wouldSettle }))(adapterVerdict.unsettledFindings[0]),
    {
      id: "specialist-1:1", verdict: "unsettled", severity: "Medium", proposedSeverity: "High",
      outsideFact: "", wouldSettle: "Run the retry against a stalled server.",
    },
  );
});

test("a verdict naming an outside fact is unsettled whatever it calls itself", async (t) => {
  const sureOfTheService = {
    ...envelope,
    proposedFindings: [{
      ...envelope.proposedFindings[0],
      rawVerifier: {
        ...envelope.proposedFindings[0].rawVerifier,
        confidence: 95,
        outsideFact: "The remote endpoint answers 404 for a missing stream.",
        wouldSettle: "The service's API documentation for the stream endpoint.",
      },
    }],
  };
  const adapterVerdict = await adjudicate({ envelope: sureOfTheService, recordDir: fixtureArchive(t) });

  assert.equal(adapterVerdict.status, "complete");
  assert.deepEqual(adapterVerdict.confirmedFindings, []);
  assert.equal(adapterVerdict.unsettledFindings[0].verdict, "unsettled");
  assert.equal(adapterVerdict.unsettledFindings[0].outsideFact, "The remote endpoint answers 404 for a missing stream.");
});

test("a refutation resting on an outside fact is unsettled and graded as its proposer feared", async (t) => {
  const refutedFromMemory = {
    ...envelope,
    proposedFindings: [{
      ...envelope.proposedFindings[0],
      rawVerifier: {
        verdict: "refuted", confidence: 90, severity: "None", reason: "The endpoint never answers 404.",
        outsideFact: "The remote endpoint never answers 404 for a missing stream.",
        wouldSettle: "The service's API documentation for the stream endpoint.",
      },
    }],
  };
  const adapterVerdict = await adjudicate({ envelope: refutedFromMemory, recordDir: fixtureArchive(t) });

  assert.equal(adapterVerdict.status, "complete", adapterVerdict.incomplete.join("\n"));
  assert.equal(adapterVerdict.unsettledFindings.length, 1);
  assert.equal(adapterVerdict.unsettledFindings[0].severity, "High");
  assert.equal(adapterVerdict.unsettledFindings[0].proposedSeverity, "High");
});

test("a verdict outside confirmed, refuted and unsettled is no usable verdict and withholds the run", async (t) => {
  const legacy = {
    ...envelope,
    proposedFindings: [{
      ...envelope.proposedFindings[0],
      rawVerifier: { verdict: "upheld", confidence: 94, reason: "The invalid state is reachable." },
    }],
  };
  const adapterVerdict = await adjudicate({ envelope: legacy, recordDir: fixtureArchive(t) });

  assertWithheld(adapterVerdict, /has no complete verdict \(verifier returned no valid result\)/);
  assert.deepEqual(adapterVerdict.unsettledFindings, []);
});

test("only discoveries from a completed verifier can survive without a verdict", async (t) => {
  const withUnchecked = {
    ...envelope,
    uncheckedFindings: [{
      id: "verify-1:raised:1",
      source: "verification",
      title: "Second defect the verifier traced",
      severity: "Medium",
      confidence: 80,
      path: "internal/review.go",
      line: 50,
      explanation: "The loop never exits on an empty page.",
      dependsOn: "",
      proposingLabel: "verify-1",
    }],
  };
  const adapterVerdict = await adjudicate({ envelope: withUnchecked, recordDir: fixtureArchive(t) });
  assert.equal(adapterVerdict.status, "complete");
  assert.equal(adapterVerdict.confirmedFindings.length, 1);
  assert.equal(adapterVerdict.verificationObservations[0].verified, false);
  for (const proposingLabel of ["specialist-1", "absent"]) {
    const uncheckedFindings = [{ ...withUnchecked.uncheckedFindings[0], proposingLabel, id: `${proposingLabel}:raised:1` }];
    assertWithheld(await adjudicate({ envelope: { ...envelope, uncheckedFindings }, recordDir: fixtureArchive(t) }),
      "unchecked finding 1 is malformed");
  }
  const missing = { ...withUnchecked, proposedFindings: [{ ...envelope.proposedFindings[0], rawVerifier: null }] };
  assertWithheld(await adjudicate({ envelope: missing, recordDir: fixtureArchive(t) }),
    'finding "Distinct failure" has no complete verdict (verifier returned no valid result)');

  const malformed = await adjudicate({
    envelope: { ...withUnchecked, uncheckedFindings: [{ id: "verify-1:raised:1" }] },
    recordDir: fixtureArchive(t),
  });
  assertWithheld(malformed, "unchecked finding 1 is malformed");
});

test("operator attention follows the combined-confidence threshold", async (t) => {
  const lowFixtureArchiveDir = fixtureArchive(t);
  const lowConfidenceEnvelope = {
    ...envelope,
    proposedFindings: [{
      ...envelope.proposedFindings[0],
      confidence: 40,
      rawVerifier: { verdict: "confirmed", confidence: 50, severity: "High", reason: "The invalid state is reachable.", outsideFact: "", wouldSettle: "" },
    }],
  };
  const lowVerdict = await adjudicate({ envelope: lowConfidenceEnvelope, recordDir: lowFixtureArchiveDir });

  assert.equal(lowVerdict.status, "complete");
  assert.deepEqual(lowVerdict.operatorAttention, [{
    finding: "specialist-1:1",
    title: "Distinct failure",
    combinedConfidence: 45,
    threshold: 70,
  }]);

  const highFixtureArchiveDir = fixtureArchive(t);
  const highVerdict = await adjudicate({ envelope, recordDir: highFixtureArchiveDir });
  assert.equal(highVerdict.status, "complete");
  assert.deepEqual(highVerdict.operatorAttention, []);
});

test("adjudication retains every confirmed finding regardless of severity", async (t) => {
  const lowSeverityLegs = [
    ...legs,
    { label: "specialist-2", role: "specialist", pinnedModel: "gpt-6.1-sol" },
    { label: "verify-2", role: "verifier", pinnedModel: "claude-opus-5-5" },
  ];
  const recordsWithLowSeverityLegs = {
    exploration: { status: "complete", resolved_model: "gpt-6.1-sol-served" },
    "specialist-1": { status: "complete", resolved_model: "gpt-6.1-sol-served" },
    "verify-1": { status: "complete", resolved_model: "claude-opus-5-5" },
    "specialist-2": { status: "complete", resolved_model: "gpt-6.1-sol-served" },
    "verify-2": { status: "complete", resolved_model: "claude-opus-5-5" },
  };
  const fixtureArchiveDir = fixtureArchive(t, { records: recordsWithLowSeverityLegs });
  const lowSeverityFinding = {
    ...envelope.proposedFindings[0],
    id: "specialist-2:1",
    title: "Advisory wording obscures the recovery path",
    severity: "Low",
    path: "internal/review.go",
    line: 7,
    explanation: "The recovery path is correct but difficult to identify.",
    confidence: 71,
    proposingLabel: "specialist-2",
    verifyLabel: "verify-2",
    rawVerifier: { verdict: "confirmed", confidence: 74, severity: "Low", reason: "The wording reaches operators.", outsideFact: "", wouldSettle: "" },
  };
  const mixedVerdict = await adjudicate({
    envelope: {
      ...envelope,
      requiredModelEvidence: lowSeverityLegs,
      proposedFindings: [...envelope.proposedFindings, lowSeverityFinding],
    },
    recordDir: fixtureArchiveDir,
  });

  assert.equal(mixedVerdict.status, "complete", mixedVerdict.incomplete.join("\n"));
  assert.deepEqual(
    mixedVerdict.confirmedFindings.map(({ id, severity, path, line }) => ({ id, severity, path, line })),
    [
      { id: "specialist-1:1", severity: "High", path: "internal/review.go", line: 42 },
      { id: "specialist-2:1", severity: "Low", path: "internal/review.go", line: 7 },
    ],
    "every confirmed finding, below threshold included, reaches the verdict",
  );
  assert.doesNotMatch(JSON.stringify(mixedVerdict.confirmedFindings), /proposingLabel|verifyLabel|rawVerifier/);

  const lowOnlyFixtureArchiveDir = fixtureArchive(t, { records: recordsWithLowSeverityLegs });
  const lowOnlyVerdict = await adjudicate({
    envelope: { ...envelope, requiredModelEvidence: lowSeverityLegs, proposedFindings: [lowSeverityFinding] },
    recordDir: lowOnlyFixtureArchiveDir,
  });
  assert.equal(lowOnlyVerdict.status, "complete", lowOnlyVerdict.incomplete.join("\n"));
  assert.deepEqual(lowOnlyVerdict.confirmedFindings.map((finding) => finding.id), ["specialist-2:1"]);
});

test("an unexpected resolved_model family does not withhold a complete verdict", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t, {
    records: {
      exploration: { status: "complete", resolved_model: "gpt-6.1-sol-served" },
      "specialist-1": { status: "complete", resolved_model: "claude-opus-5-5" },
      "verify-1": { status: "complete", resolved_model: "claude-opus-5-5" },
    },
  });
  const adapterVerdict = await adjudicate({ envelope, recordDir: fixtureArchiveDir });

  assert.equal(adapterVerdict.status, "complete");
  assert.equal(adapterVerdict.complete, true);
  assert.deepEqual(adapterVerdict.confirmedFindings.map((finding) => finding.id), ["specialist-1:1"]);
  assert.equal(adapterVerdict.modelEvidence.find((entry) => entry.label === "specialist-1").resolvedModel, "claude-opus-5-5");
});

test("missing resolved_model does not withhold a complete verdict", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t, {
    records: {
      exploration: { status: "complete" },
      "specialist-1": { status: "complete" },
      "verify-1": { status: "complete" },
    },
  });
  const adapterVerdict = await adjudicate({ envelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "complete");
  assert.equal(adapterVerdict.complete, true);
  assert.deepEqual(adapterVerdict.confirmedFindings.map((finding) => finding.id), ["specialist-1:1"]);
  assert.ok(adapterVerdict.modelEvidence.every((entry) => entry.resolvedModel === null));
});

for (const manifestStatus of ["failed", "timed-out", "interrupted"]) {
  test(`manifest ${manifestStatus} is an infrastructure failure`, async (t) => {
    const fixtureArchiveDir = fixtureArchive(t, { manifestStatus });
    const adapterVerdict = await adjudicate({ envelope, recordDir: fixtureArchiveDir });
    assert.equal(adapterVerdict.status, "infrastructure-failure");
    assert.equal(adapterVerdict.infrastructureFailure.kind, manifestStatus);
    assertWithheld(adapterVerdict, `ensemble run ended ${manifestStatus}`);
  });
}

for (const manifests of [0, 2]) {
  test(`${manifests} manifests fail closed`, async (t) => {
    const fixtureArchiveDir = fixtureArchive(t, { manifests });
    const adapterVerdict = await adjudicate({ envelope, recordDir: fixtureArchiveDir });
    assertWithheld(
      adapterVerdict,
      `run-record directory contains ${manifests} manifests; expected exactly one`,
    );
  });
}

for (const {
  description,
  archive = {},
  caseEnvelope = envelope,
  condition,
} of [
  {
    description: "unreadable agent JSON",
    archive: { rawAgentRecords: ["not-json"] },
    condition: /^agent records are unreadable: .*not-json.*$/,
  },
  {
    description: "a zero-leg archive with unreadable agent JSON",
    archive: { records: {}, rawAgentRecords: ["not-json"] },
    caseEnvelope: zeroLegEnvelope,
    condition: /^agent records are unreadable: .*not-json.*$/,
  },
  {
    description: "a missing agents directory with required legs",
    archive: { records: {}, agentsDirectory: false },
    condition: /^agent records are unreadable: ENOENT: no such file or directory, scandir '.+\/agents'$/,
  },
  {
    description: "an agent record without a readable label",
    archive: { duplicateRecords: [["ignored", { label: "", status: "complete" }]] },
    condition: "agent record 000004 has no readable label",
  },
  {
    description: "a malformed required model-evidence leg",
    caseEnvelope: {
      ...envelope,
      requiredModelEvidence: [{ label: "exploration" }, ...legs.slice(1)],
    },
    condition: "required model-evidence leg 1 is malformed",
  },
  {
    description: "an array envelope",
    caseEnvelope: [],
    condition: "launcher returned an unreadable envelope",
  },
  {
    description: "an absent reviewed identity",
    caseEnvelope: { ...envelope, reviewed: undefined },
    condition: "envelope reviewed identity is absent",
  },
  {
    description: "an absent reviewed target",
    caseEnvelope: { ...envelope, reviewed: { ...envelope.reviewed, target: "" } },
    condition: "envelope reviewed target is absent or unreadable",
  },
  {
    description: "an absent reviewed head",
    caseEnvelope: { ...envelope, reviewed: { ...envelope.reviewed, head: "" } },
    condition: "envelope reviewed head is absent or unreadable",
  },
  {
    description: "an unreadable reviewed occasion",
    caseEnvelope: { ...envelope, reviewed: { ...envelope.reviewed, occasion: 42 } },
    condition: "envelope reviewed occasion is unreadable",
  },
  {
    description: "an unknown stage",
    caseEnvelope: { ...envelope, stage: "unknown" },
    condition: "envelope stage is absent or unknown",
  },
  {
    description: "a running manifest",
    archive: { manifestStatus: "running" },
    condition: "run manifest status is running; expected complete",
  },
  {
    description: "a manifest without a readable status",
    archive: { manifestStatus: null },
    condition: "run manifest status is absent or unreadable",
  },
  ...[
    "requiredModelEvidence",
    "proposedFindings",
    "briefs",
    "dispatches",
    "reviewers",
  ].map((field) => ({
    description: `an unreadable ${field} field`,
    caseEnvelope: { ...envelope, [field]: null },
    condition: `envelope ${field} is absent or unreadable`,
  })),
  {
    description: "a not-run brief disposition",
    caseEnvelope: {
      ...envelope,
      briefs: [{
        brief: ".review/errors.md",
        title: "Error handling",
        status: "not-run",
        reason: "specialist returned no result",
      }],
    },
    condition: 'brief "Error handling" was not run (specialist returned no result)',
  },
]) {
  test(`${description} cannot become publishable`, { timeout: 1000 }, async (t) => {
    const fixtureArchiveDir = fixtureArchive(t, archive);
    const adapterVerdict = await adjudicate({ envelope: caseEnvelope, recordDir: fixtureArchiveDir });
    assertWithheld(adapterVerdict, condition);
  });
}

for (const [description, recordDir] of [
  ["a non-string record directory", null],
  ["an empty record directory", ""],
]) {
  test(`${description} cannot become publishable`, { timeout: 1000 }, async () => {
    const adapterVerdict = await adjudicate({ envelope, recordDir });
    assertWithheld(adapterVerdict, "run-record directory is absent");
  });
}

test("an unreadable record directory cannot become publishable", { timeout: 1000 }, async (t) => {
  const recordDir = missingRecordDirectory(t);
  const adapterVerdict = await adjudicate({ envelope, recordDir });
  assertWithheld(
    adapterVerdict,
    /^run-record directory could not be read: ENOENT: no such file or directory, scandir '.+'$/,
  );
});

test("a non-complete leg makes the run incomplete", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t, {
    records: {
      exploration: { status: "complete", resolved_model: "gpt-6.1-sol" },
      "specialist-1": { status: "failed", resolved_model: "gpt-6.1-sol" },
      "verify-1": { status: "complete", resolved_model: "claude-opus-5-5" },
    },
  });
  const adapterVerdict = await adjudicate({ envelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "incomplete");
  assert.deepEqual(adapterVerdict.confirmedFindings, []);
  assert.match(adapterVerdict.incomplete.join("\n"), /specialist-1 has status failed; expected complete/);
  assert.match(adapterVerdict.incomplete.join("\n"), /no complete verdict/);
});

test("a failed leg without an attempt carries its recorded startup refusal", async (t) => {
  const recordDir = fixtureArchive(t, {
    records: {
      exploration: {
        status: "failed",
        termination_cause: { message: "spawn codex ENOENT" },
        attempts: [],
      },
    },
  });
  const verdict = await adjudicate({ envelope, recordDir });
  assertWithheld(verdict, "agent exploration has status failed; expected complete: spawn codex ENOENT");
});

test("an absent required agent record makes the run incomplete", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t, {
    records: {
      exploration: { status: "complete", resolved_model: "gpt-6.1-sol-served" },
      "verify-1": { status: "complete", resolved_model: "claude-opus-5-5" },
    },
  });
  const adapterVerdict = await adjudicate({ envelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "incomplete");
  assert.match(adapterVerdict.incomplete.join("\n"), /agent record for specialist-1 is absent or ambiguous/);
});

test("ambiguous agent records make the run incomplete", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t, {
    duplicateRecords: [["specialist-1", { status: "complete", resolved_model: "gpt-6.1-sol-served" }]],
  });
  const adapterVerdict = await adjudicate({ envelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "incomplete");
  assert.match(adapterVerdict.incomplete.join("\n"), /agent label specialist-1 occurs more than once/);
  assert.match(adapterVerdict.incomplete.join("\n"), /agent record for specialist-1 is absent or ambiguous/);
});

test("duplicate required labels make the run incomplete", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const duplicateLegEnvelope = {
    ...envelope,
    requiredModelEvidence: [...envelope.requiredModelEvidence, envelope.requiredModelEvidence[1]],
  };
  const adapterVerdict = await adjudicate({ envelope: duplicateLegEnvelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "incomplete");
  assert.match(adapterVerdict.incomplete.join("\n"), /required model-evidence label specialist-1 occurs more than once/);
});

test("a missing verifier result makes the run incomplete", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const missingVerifierEnvelope = {
    ...envelope,
    proposedFindings: [{ ...envelope.proposedFindings[0], rawVerifier: null }],
  };
  const adapterVerdict = await adjudicate({ envelope: missingVerifierEnvelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "incomplete");
  assert.match(adapterVerdict.incomplete.join("\n"), /verifier returned no valid result/);
});

test("an invalid verifier result makes the run incomplete", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const invalidVerifierEnvelope = {
    ...envelope,
    proposedFindings: [{
      ...envelope.proposedFindings[0],
      rawVerifier: { verdict: "maybe", confidence: 94, reason: "No verdict." },
    }],
  };
  const adapterVerdict = await adjudicate({ envelope: invalidVerifierEnvelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "incomplete");
  assert.match(adapterVerdict.incomplete.join("\n"), /verifier returned no valid result/);
});

test("a malformed proposed finding cannot become publishable", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const malformedEnvelope = {
    ...envelope,
    proposedFindings: [{ ...envelope.proposedFindings[0], path: "" }],
  };
  const adapterVerdict = await adjudicate({ envelope: malformedEnvelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "incomplete");
  assert.deepEqual(adapterVerdict.confirmedFindings, []);
  assert.match(adapterVerdict.incomplete.join("\n"), /proposed finding 1 is absent or malformed/);
});

test("the adjudicator carries no grouped-run members reader", () => {
  const source = readFileSync(new URL("./run-record-adjudicator.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bmembers\b/);
});

test("a finding about a range reaches the verdict with its end line", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const rangeEnvelope = {
    ...envelope,
    proposedFindings: [{ ...envelope.proposedFindings[0], endLine: 46 }],
  };
  const adapterVerdict = await adjudicate({ envelope: rangeEnvelope, recordDir: fixtureArchiveDir });

  assert.equal(adapterVerdict.status, "complete");
  assert.deepEqual(
    adapterVerdict.confirmedFindings.map(({ line, endLine }) => ({ line, endLine })),
    [{ line: 42, endLine: 46 }],
  );
});

for (const [description, findingField] of [
  ["an empty source", { source: "" }],
  ["an empty title", { title: "" }],
  ["an empty explanation", { explanation: "" }],
  ["an unknown severity", { severity: "Wibble" }],
  ["an out-of-range confidence", { confidence: 999 }],
  ["an invalid line number", { line: -5 }],
  ["an end line before its line", { endLine: 3 }],
]) {
  test(`a proposed finding with ${description} cannot become publishable`, { timeout: 1000 }, async (t) => {
    const fixtureArchiveDir = fixtureArchive(t);
    const malformedEnvelope = {
      ...envelope,
      proposedFindings: [{ ...envelope.proposedFindings[0], ...findingField }],
    };
    const adapterVerdict = await adjudicate({ envelope: malformedEnvelope, recordDir: fixtureArchiveDir });
    assertWithheld(adapterVerdict, "proposed finding 1 is absent or malformed");
  });
}

for (const [description, verifierField] of [
  ["a non-integer confidence", { confidence: "lots" }],
  ["a non-string reason", { reason: null }],
]) {
  test(`a verifier result with ${description} cannot become publishable`, { timeout: 1000 }, async (t) => {
    const fixtureArchiveDir = fixtureArchive(t);
    const malformedEnvelope = {
      ...envelope,
      proposedFindings: [{
        ...envelope.proposedFindings[0],
        rawVerifier: { ...envelope.proposedFindings[0].rawVerifier, ...verifierField },
      }],
    };
    const adapterVerdict = await adjudicate({ envelope: malformedEnvelope, recordDir: fixtureArchiveDir });
    assertWithheld(
      adapterVerdict,
      'finding "Distinct failure" has no complete verdict (verifier returned no valid result)',
    );
  });
}

for (const [description, briefDisposition, condition] of [
  [
    "run disposition with no title",
    { brief: ".review/errors.md", status: "run" },
    /envelope contains a malformed run disposition/,
  ],
  [
    "skipped disposition with an empty title",
    {
      brief: ".review/errors.md",
      title: "",
      status: "skipped",
      skipKind: "inapplicable",
      reason: "concern does not apply",
    },
    /envelope contains a malformed skipped disposition/,
  ],
  [
    "skipped disposition with an empty reason",
    {
      brief: ".review/errors.md",
      title: "Error handling",
      status: "skipped",
      skipKind: "inapplicable",
      reason: "",
    },
    /envelope contains a malformed skipped disposition/,
  ],
  [
    "run disposition with a non-array inapplicable-unit list",
    {
      brief: ".review/errors.md",
      title: "Error handling",
      status: "run",
      reason: "applicable concern reviewed",
      inapplicableUnits: "unit-1",
    },
    /brief "Error handling" carries an unreadable inapplicable-unit list/,
  ],
  [
    "run disposition with a null inapplicable-unit element",
    {
      brief: ".review/errors.md",
      title: "Error handling",
      status: "run",
      reason: "applicable concern reviewed",
      inapplicableUnits: [null],
    },
    /brief "Error handling" carries a malformed inapplicable-unit record/,
  ],
  [
    "run disposition with an inapplicable unit missing its reason",
    {
      brief: ".review/errors.md",
      title: "Error handling",
      status: "run",
      reason: "applicable concern reviewed",
      inapplicableUnits: [{ label: "unit-1", concern: "API behaviour" }],
    },
    /brief "Error handling" carries a malformed inapplicable-unit record/,
  ],
  [
    "run disposition with an empty inapplicable-unit reason",
    {
      brief: ".review/errors.md",
      title: "Error handling",
      status: "run",
      reason: "applicable concern reviewed",
      inapplicableUnits: [{ label: "unit-1", concern: "API behaviour", reason: "" }],
    },
    /brief "Error handling" carries a malformed inapplicable-unit record/,
  ],
  [
    "run disposition with a whitespace-only inapplicable-unit reason",
    {
      brief: ".review/errors.md",
      title: "Error handling",
      status: "run",
      reason: "applicable concern reviewed",
      inapplicableUnits: [{ label: "unit-1", concern: "API behaviour", reason: "  \n\t" }],
    },
    /brief "Error handling" carries a malformed inapplicable-unit record/,
  ],
  [
    "run disposition with an empty inapplicable-unit label",
    {
      brief: ".review/errors.md",
      title: "Error handling",
      status: "run",
      reason: "applicable concern reviewed",
      inapplicableUnits: [{ label: "", concern: "API behaviour", reason: "no changed behaviour" }],
    },
    /brief "Error handling" carries a malformed inapplicable-unit record/,
  ],
  [
    "skipped disposition with a malformed inapplicable unit",
    {
      brief: ".review/errors.md",
      title: "Error handling",
      status: "skipped",
      skipKind: "inapplicable",
      reason: "all 2 partition units were inapplicable",
      inapplicableUnits: [
        { label: "unit-1", concern: "API behaviour", reason: "no relevant change" },
        { label: "unit-2", concern: 7, reason: "no relevant change" },
      ],
    },
    /brief "Error handling" carries a malformed inapplicable-unit record/,
  ],
]) {
  test(`a malformed ${description} cannot become publishable`, { timeout: 1000 }, async (t) => {
    const fixtureArchiveDir = fixtureArchive(t);
    const malformedEnvelope = {
      ...envelope,
      briefs: [briefDisposition],
    };
    const adapterVerdict = await adjudicate({ envelope: malformedEnvelope, recordDir: fixtureArchiveDir });
    assertWithheld(adapterVerdict, condition);
  });
}

test("valid inapplicable units are carried onto their dispositions, projected to label, concern, and reason", { timeout: 1000 }, async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const partitionedEnvelope = {
    ...envelope,
    briefs: [
      {
        brief: ".review/errors.md",
        title: "Error handling",
        status: "run",
        reason: "applicable concern reviewed",
        inapplicableUnits: [{
          label: "repository-review-errors-md-2-gpt",
          concern: "UI behaviour",
          reason: "the UI partition contains no changed behaviour to judge",
          extra: "discarded",
        }],
      },
      {
        brief: ".review/full.md",
        title: "Full",
        status: "skipped",
        skipKind: "inapplicable",
        reason: "all 1 partition units were inapplicable",
        inapplicableUnits: [{
          label: "repository-review-full-md-1-gpt",
          concern: null,
          reason: "the whole scope has no relevant change",
        }],
      },
    ],
  };
  const adapterVerdict = await adjudicate({ envelope: partitionedEnvelope, recordDir: fixtureArchiveDir });

  assert.equal(adapterVerdict.status, "complete");
  assert.deepEqual(adapterVerdict.ran, [{
    brief: ".review/errors.md",
    title: "Error handling",
    inapplicableUnits: [{
      label: "repository-review-errors-md-2-gpt",
      concern: "UI behaviour",
      reason: "the UI partition contains no changed behaviour to judge",
    }],
  }]);
  assert.deepEqual(adapterVerdict.skipped, [{
    brief: ".review/full.md",
    title: "Full",
    skipKind: "inapplicable",
    reason: "all 1 partition units were inapplicable",
    inapplicableUnits: [{
      label: "repository-review-full-md-1-gpt",
      concern: null,
      reason: "the whole scope has no relevant change",
    }],
  }]);
});

test("a disposition without partition detail carries no inapplicable-unit field", { timeout: 1000 }, async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const plainEnvelope = {
    ...envelope,
    briefs: [
      { brief: ".review/errors.md", title: "Error handling", status: "run", reason: "applicable concern reviewed" },
      { brief: ".review/full.md", title: "Full", status: "run", reason: "applicable concern reviewed", inapplicableUnits: [] },
    ],
  };
  const adapterVerdict = await adjudicate({ envelope: plainEnvelope, recordDir: fixtureArchiveDir });

  assert.equal(adapterVerdict.status, "complete");
  assert.deepEqual(adapterVerdict.ran, [
    { brief: ".review/errors.md", title: "Error handling" },
    { brief: ".review/full.md", title: "Full" },
  ]);
  assert.equal(adapterVerdict.ran.some((entry) => "inapplicableUnits" in entry), false);
});

test("a malformed misconfigurations field cannot become publishable", { timeout: 1000 }, async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const malformedEnvelope = {
    ...envelope,
    misconfigurations: null,
  };
  const adapterVerdict = await adjudicate({ envelope: malformedEnvelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "incomplete");
  assert.deepEqual(adapterVerdict.confirmedFindings, []);
  assert.match(adapterVerdict.incomplete.join("\n"), /envelope misconfigurations is absent or unreadable/);
});

test("a brief misconfiguration carries its review-only shape", { timeout: 1000 }, async (t) => {
  const fixtureArchiveDir = fixtureArchive(t);
  const adapterVerdict = await adjudicate({
    envelope: {
      ...envelope,
      misconfigurations: [{
        brief: ".review/missing/scoped.md",
        title: "Scoped",
        kind: "misconfigured-scope",
        reason: "brief scope missing/ matches no repository directory",
      }],
    },
    recordDir: fixtureArchiveDir,
  });

  assert.deepEqual(adapterVerdict.misconfigurations, [{
    brief: ".review/missing/scoped.md",
    title: "Scoped",
    kind: "misconfigured-scope",
    reason: "brief scope missing/ matches no repository directory",
  }]);
});

for (const [description, misconfiguration] of [
  ["missing kind", {
    brief: ".review/missing/scoped.md",
    title: "Scoped",
    reason: "brief scope missing/ matches no repository directory",
  }],
  ["empty reason", {
    brief: ".review/missing/scoped.md",
    title: "Scoped",
    kind: "misconfigured-scope",
    reason: "",
  }],
]) {
  test(`a misconfiguration entry with ${description} cannot become publishable`, { timeout: 1000 }, async (t) => {
    const fixtureArchiveDir = fixtureArchive(t);
    const malformedEnvelope = {
      ...envelope,
      misconfigurations: [misconfiguration],
    };
    const adapterVerdict = await adjudicate({ envelope: malformedEnvelope, recordDir: fixtureArchiveDir });
    assert.equal(adapterVerdict.status, "incomplete");
    assert.deepEqual(adapterVerdict.confirmedFindings, []);
    assert.match(adapterVerdict.incomplete.join("\n"), /envelope contains a malformed brief misconfiguration/);
  });
}

test("a zero-leg archive needs no agents directory", async (t) => {
  const fixtureArchiveDir = fixtureArchive(t, { records: {}, agentsDirectory: false });
  const adapterVerdict = await adjudicate({ envelope: zeroLegEnvelope, recordDir: fixtureArchiveDir });
  assert.equal(adapterVerdict.status, "complete");
  assert.deepEqual(adapterVerdict.modelEvidence, []);
});
