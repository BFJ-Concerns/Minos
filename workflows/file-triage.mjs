#!/usr/bin/env node

// Delivers the publication plan's triage entries to the repository's filing
// destinations, each entry to the one its filing rules route it to
// (filing-rules.mjs). The rules, the run's coordinates and the commit
// identity arrive in the environment the service exported; an unavailable
// destination leaves its entries in the run record, and filing may post one
// comment-verdict review for the pull-request-comment kind.
// Filing never posts an approval or request-changes verdict or changes the
// run's classification.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { deliverFilingEntries } from "./filing-destination.mjs";
import { destinationText, filingDestinations, filingRules } from "./filing-rules.mjs";

const argv = process.argv.slice(2);
if (argv.length !== 2) {
  process.stderr.write("usage: node workflows/file-triage.mjs ENTRIES_FILE ORIENTATION\n");
  process.exit(2);
}
const [entriesPath, orientationPath] = argv;

function usageError(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    usageError(`${label} is missing or not valid JSON: ${path} (${error.message})`);
  }
}

function requiredEnvironment(name) {
  const value = process.env[name];
  if (!value) usageError(`${name} is required`);
  return value;
}

const entries = readJson(entriesPath, "triage entries");
if (!Array.isArray(entries)) usageError(`triage entries must be a JSON array: ${entriesPath}`);
const orientation = readJson(orientationPath, "orientation record");

let rules;
try {
  rules = filingRules(process.env);
} catch (error) {
  usageError(error.message);
}

const reviewedRepository = `${requiredEnvironment("MINOS_OWNER")}/${requiredEnvironment("MINOS_REPO_NAME")}`;
const delivery = {
  source: orientation && orientation.source,
  reviewedRepository,
  runDir: requiredEnvironment("MINOS_RUN_DIR"),
  identity: { name: requiredEnvironment("MINOS_COMMIT_AUTHOR_NAME"), email: requiredEnvironment("MINOS_COMMIT_AUTHOR_EMAIL") },
  // The reviewed repository's own clone carries the workspace's push guard:
  // the pull-request branch is protected wherever Minos holds a clone.
  protection: {
    headBranch: requiredEnvironment("MINOS_HEAD_BRANCH"),
    pushGuard: join(dirname(requiredEnvironment("MINOS_SETUP_WORKSPACE")), "pre-push-guard"),
  },
};
const deliveries = [];
for (const { destination, entries: routed } of filingDestinations(rules, reviewedRepository, entries)) {
  if (routed.length === 0) continue;
  const outcome = await deliverFilingEntries({ ...delivery, destination, entries: routed });
  deliveries.push({ ...outcome, destination: destinationText(destination) });
}
process.stdout.write(`${JSON.stringify(filingOutcome(deliveries))}\n`);

// The round's filing as one outcome: unfiled where any destination was
// unfiled, with each reason; otherwise filed where any destination filed,
// discarded where every one discarded, and nothing-to-file where no entry
// was left to file. `deliveries` keeps each destination's own outcome.
function filingOutcome(deliveries) {
  const written = deliveries.reduce((sum, delivery) => sum + (delivery.written ?? 0), 0);
  const unfiled = deliveries.filter((delivery) => delivery.outcome === "unfiled");
  const outcome = unfiled.length > 0 ? "unfiled"
    : deliveries.some((delivery) => delivery.outcome === "filed") ? "filed"
      : deliveries.length > 0 && deliveries.every((delivery) => delivery.outcome === "discarded") ? "discarded"
        : "nothing-to-file";
  return {
    outcome, written,
    ...(unfiled.length > 0 ? { reason: unfiled.map((delivery) => delivery.reason).join(" ") } : {}),
    deliveries,
  };
}
