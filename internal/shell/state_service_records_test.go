package shell

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestStateReaderArchiveInventoryUsesBundlesWithoutSidecars(t *testing.T) {
	cfg := statusTestConfig(t)
	bin, destination := t.TempDir(), t.TempDir()
	installArchiveReceiverSSH(t, bin, destination)
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("MINOS_ARCHIVE_CONFIG", "")
	writeTestFile(t, filepath.Join(cfg.Root, "identity"), "fixture")
	writeTestFile(t, filepath.Join(cfg.Root, "known-hosts"), "fixture")
	writeTestFile(t, filepath.Join(cfg.Root, "archive.env"), "MINOS_ARCHIVE_HOST=fixture\n"+
		"MINOS_ARCHIVE_IDENTITY_FILE="+filepath.Join(cfg.Root, "identity")+"\n"+
		"MINOS_ARCHIVE_KNOWN_HOSTS="+filepath.Join(cfg.Root, "known-hosts")+"\n")

	command, err := filepath.Abs("../../scripts/run-body/list-recent-timings")
	if err != nil {
		t.Fatal(err)
	}
	cfg.Runs.RecentTimingsCommand = command
	writeMonitoringConfig(t, cfg)
	now := time.Now().UTC()
	name := now.Format(archiveTimestampLayout) + "-" + statusRunUnit + "-scratch"
	older := now.Add(-time.Hour).Format(archiveTimestampLayout) + "-" + statusRunUnit + "-older"
	missing := now.Add(-2*time.Hour).Format(archiveTimestampLayout) + "-no-bundle"
	writeTestFile(t, filepath.Join(destination, name+".tar.zst"), "stored archive")
	writeTestFile(t, filepath.Join(destination, name+".timings.json"), `{"pull_request":{"owner":"example","repository":"Relay","number":"96"}}`)
	writeTestFile(t, filepath.Join(destination, older+".tar.zst"), "other archive")
	writeTestFile(t, filepath.Join(destination, missing+".tar.zst.partial"), "in progress")
	writeTestFile(t, filepath.Join(destination, missing+".timings.json"), "{}")

	got, err := NewStateReader(cfg.Root).ArchiveInventory(t.Context(), "", 10)
	if err != nil || len(got.Bundles) != 2 {
		t.Fatalf("inventory = %+v, %v", got, err)
	}
	first, second := got.Bundles[0], got.Bundles[1]
	if first.Name != name+".tar.zst" || first.SizeBytes != int64(len("stored archive")) || !first.HasSidecar || first.Run.PR != "96" {
		t.Errorf("first bundle = %+v", first)
	}
	if second.Name != older+".tar.zst" || second.HasSidecar || second.Run.Unit != statusRunUnit || second.Run.ArchivedAt == "" {
		t.Errorf("bundle without sidecar = %+v", second)
	}
	reader := NewStateReader(cfg.Root)
	next, err := reader.ArchiveInventory(t.Context(), first.Name, 1)
	if err != nil || len(next.Bundles) != 1 || next.Bundles[0].Name != second.Name {
		t.Fatalf("next archive page = %+v, %v", next, err)
	}
}

func TestStateReaderSeparatesFailureLinesFromSalvageDigests(t *testing.T) {
	cfg := statusTestConfig(t)
	log := filepath.Join(cfg.Root, "failures.log")
	checkout := filepath.Join(cfg.Root, "ledger")
	addRecordConfig(t, cfg, `failure-log = "`+log+`"
failures-repo = "`+checkout+`"
`)
	writeTestFile(t, log, "timestamp=2026-12-04T14:00:00.123Z pull_request=example/Relay#96 head=abcdef stage=review cause=worker quit cause=timeout\n"+
		"\n## 2026-12-04T15:00:00Z — "+statusRunUnit+"-local\n\n### failure.log\n\n"+
		"    timestamp=2026-12-04T11:00:00Z pull_request=example/Relay#95 head=123 stage=setup cause=excerpt\n\n"+
		"timestamp=unknown pull_request=example/Relay#97 head=unknown stage=setup cause=early failure\n")
	if err := os.Mkdir(checkout, 0o700); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(checkout, "FAILURES.md"), "# Failures\n\n## 2026-12-04T16:00:00Z — "+statusRunUnit+"-repo\n\n### report.md\n\n    worker quit\n")
	reader := NewStateReader(cfg.Root)
	ledger, err := reader.FailureLedger()
	if err != nil || len(ledger.Sources) != 2 || len(ledger.Entries) != 2 {
		t.Fatalf("ledger = %+v, %v", ledger, err)
	}
	if first := ledger.Entries[0]; first.Cause != "worker quit cause=timeout" || first.RecordedAt.Nanosecond() != 123_000_000 || first.PullRequest != "example/Relay#96" {
		t.Errorf("first ledger entry = %+v", first)
	}
	if last := ledger.Entries[1]; !last.RecordedAt.IsZero() || last.Stage != "setup" {
		t.Errorf("untimed entry = %+v", last)
	}
	digests, err := reader.SalvageDigests(2)
	if err != nil || len(digests) != 2 || digests[0].Directory != statusRunUnit+"-repo" ||
		!strings.Contains(digests[0].Evidence, "    worker quit") ||
		!strings.Contains(digests[1].Evidence, "cause=excerpt") || strings.Contains(digests[1].Evidence, "early failure") {
		t.Fatalf("digests = %+v, %v", digests, err)
	}
	limited, err := reader.SalvageDigests(1)
	if err != nil || !slices.Equal(limited, digests[:1]) {
		t.Fatalf("limited digests = %+v, %v", limited, err)
	}
}

func TestStateReaderResidueExcludesLiveAndOwnedDirectories(t *testing.T) {
	cfg := statusTestConfig(t)
	original := commandCombinedOutput
	t.Cleanup(func() { commandCombinedOutput = original })
	commandCombinedOutput = func(context.Context, string, ...string) ([]byte, error) {
		return []byte(statusRunUnit + ".service loaded active running\n"), nil
	}
	active := filepath.Join(cfg.Runs.Dir, statusRunUnit+"-active")
	owned := filepath.Join(cfg.Runs.Dir, "minos-run-forgejo-example-Relay-pr97-owned")
	dead := filepath.Join(cfg.Runs.Dir, "minos-run-forgejo-example-Relay-pr98-dead")
	for _, dir := range []string{active, owned, dead} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, filepath.Join(dir, archivePendingFile), "archive")
	}
	writeTestFile(t, filepath.Join(owned, runOwnerMarker), "owner")
	writeTestFile(t, filepath.Join(dead, salvageRecordedFile), "checked")
	residue, err := NewStateReader(cfg.Root).RunResidue(t.Context())
	if err != nil || len(residue) != 1 || !residue[0].ArchivePending || !residue[0].FailureChecked ||
		residue[0].Directory != filepath.Base(dead) || residue[0].PullRequest != "example/Relay #98" {
		t.Fatalf("residue = %+v, %v", residue, err)
	}
}

func TestStateReaderResidueNamesAPullRequestFromItsUnit(t *testing.T) {
	cfg := statusTestConfig(t)
	original := commandCombinedOutput
	t.Cleanup(func() { commandCombinedOutput = original })
	commandCombinedOutput = func(context.Context, string, ...string) ([]byte, error) { return nil, nil }
	// No record of the run and no enrolled repository names it.
	dead := filepath.Join(cfg.Runs.Dir, "minos-run-forgejo-harbour-works-parcel-router-pr12-dead")
	writeTestFile(t, filepath.Join(dead, archivePendingFile), "archive")
	residue, err := NewStateReader(cfg.Root).RunResidue(t.Context())
	if err != nil || len(residue) != 1 || residue[0].PullRequest != "harbour-works-parcel-router #12" || !residue[0].PullRequestFromUnit {
		t.Fatalf("residue = %+v, %v", residue, err)
	}
}

func TestStateReaderResidueDoesNotLogRejectedHandoffs(t *testing.T) {
	cfg := statusTestConfig(t)
	original := commandCombinedOutput
	t.Cleanup(func() { commandCombinedOutput = original })
	commandCombinedOutput = func(context.Context, string, ...string) ([]byte, error) { return nil, nil }
	handoffs := filepath.Join(cfg.Runs.Dir, ".handoffs")
	if err := os.MkdirAll(handoffs, 0o700); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(handoffs, "minos-run-forgejo-example-Relay-pr98.json"), "not a handoff")
	output := qualityLog(t)
	reader := NewStateReader(cfg.Root)
	for range 2 {
		if _, err := reader.RunResidue(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if output.Len() != 0 {
		t.Errorf("reading the residue logged %q; the sweep reports rejected handoffs", output.String())
	}
	validHandoffRunDirs(cfg, nil)
	if !strings.Contains(output.String(), "reject preservation handoff") {
		t.Errorf("the sweep's reading did not log the rejected handoff: %q", output.String())
	}
}

func addRecordConfig(t *testing.T, cfg ServiceConfig, settings string) {
	t.Helper()
	path := filepath.Join(cfg.Root, "service.toml")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, path, strings.Replace(string(data), "[runs]\n", "[runs]\n"+settings, 1))
}

// Recent runs, like the archive inventory, reads the archive through the
// transport configuration under the root the service was started on.
func TestStateReaderRecentRunsUseTheConfigurationRootsArchiveSettings(t *testing.T) {
	cfg := statusTestConfig(t)
	t.Setenv("MINOS_ARCHIVE_CONFIG", "")
	t.Setenv("EXPECTED_ARCHIVE_CONFIG", filepath.Join(cfg.Root, "archive.env"))
	listing := filepath.Join(t.TempDir(), "list")
	name := "20261204T164500Z-" + statusRunUnit + "-listed.timings.json"
	record := base64.StdEncoding.EncodeToString([]byte(`{"pull_request":{"owner":"example","repository":"Relay","number":"96"}}`))
	writeScript(t, listing, `#!/bin/sh
test "$MINOS_ARCHIVE_CONFIG" = "$EXPECTED_ARCHIVE_CONFIG" || { echo "read $MINOS_ARCHIVE_CONFIG" >&2; exit 1; }
printf '%s\t%s\n' '`+name+`' '`+record+`'
`)
	cfg.Runs.RecentTimingsCommand = listing
	writeMonitoringConfig(t, cfg)
	runs, listedAt, err := NewStateReader(cfg.Root).RecentRuns(t.Context(), 24, 60)
	if err != nil || listedAt.IsZero() || len(runs) != 1 || runs[0].Archive != name || runs[0].PR != "96" {
		t.Fatalf("recent runs = %+v, listed at %v, error %v", runs, listedAt, err)
	}
}
