// Workflow tests spawn the adjudication wrapper, the Ensemble launcher and
// helper scripts for real, and build child environments from process.env.
// Inside a live Minos run that inherited environment points at the run's own
// record directory and the long-term archive, so a fixture would write into
// live operational state. Import this module first in every workflow test
// file: it strips the whole MINOS_*/ENSEMBLE_* namespace, and each test sets
// the values it needs explicitly.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("MINOS_") || name.startsWith("ENSEMBLE_")) delete process.env[name];
}

// The repositories fixtures make, and the Git every helper script runs in
// them, read no settings of the machine's: a user's or the system's
// configuration (a default branch, a diff algorithm, a commit signing key)
// would otherwise change what a test sees from one machine to another.
// Fixtures that commit give their identity themselves.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("GIT_CONFIG")) delete process.env[name];
}
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
