package webpage

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

func TestOperatorServiceRecords(t *testing.T) {
	now := time.Now().UTC().Add(-time.Minute)
	reading := Readings{
		ArchiveInventory: func(context.Context, string, int) (shell.ArchiveInventory, error) {
			return shell.ArchiveInventory{ArchiveRetryConfigured: true, ListingConfigured: true, Bundles: []shell.ArchiveBundle{
				{Name: "terminal.tar.zst", SizeBytes: 2048, HasSidecar: true, Run: shell.RecentRun{
					Owner: "acme", Repo: "widget", PR: "7", Timings: json.RawMessage(`{"run_summary":{"outcome":"clean"}}`),
				}},
				{Name: "legacy.tar.zst", SizeBytes: 512, Run: shell.RecentRun{Unit: "legacy"}},
			}}, nil
		},
		FailureLedger: func() (shell.FailureLedger, error) {
			return shell.FailureLedger{Sources: []string{"/records/failure.log"}, Entries: []shell.FailureEntry{
				{RecordedAt: now, PullRequest: "acme/widget#7", Stage: "stop-status", Cause: "forge returned <error>"},
			}}, nil
		},
		RunResidue: func(context.Context) ([]shell.RunResidue, error) {
			return []shell.RunResidue{
				{Directory: "minos-run-widget-dead", ArchivePending: true, PullRequest: "acme/widget #7"},
				{Directory: "minos-run-forgejo-gone-repo-pr9-dead", PullRequest: "gone-repo #9", PullRequestFromUnit: true},
			}, nil
		},
		SalvageDigests: func(int) ([]shell.SalvageDigest, error) {
			return []shell.SalvageDigest{{RecordedAt: now, Directory: "minos-run-widget-crashed", Evidence: "<script>plain text</script>"}}, nil
		},
	}
	site, _ := testSite(t, reading, Settings{})
	session := signIn(t, site)
	for _, test := range []struct {
		path string
		want []string
	}{
		{"/archives", []string{"terminal.tar.zst", "legacy.tar.zst", "acme/widget #7", "Clean", "2.5 KiB", "Missing", "Waiting for archive retry"}},
		{"/failures", []string{"acme/widget#7", "stop-status", "forge returned <error>", "Ledger source paths", "/records/failure.log"}},
		{"/salvage", []string{"minos-run-widget-dead", "Archive retry", "gone-repo #9 (from the unit name)", "minos-run-widget-crashed", "<script>plain text</script>"}},
	} {
		t.Run(test.path, func(t *testing.T) {
			reply := visit(site, test.path, session)
			body := reply.Body.String()
			assertMonitoringPage(t, reply.Code, body, test.want...)
			if strings.Contains(body, "<script>plain") || strings.Contains(body, "<error>") {
				t.Errorf("%s rendered a record's text as markup", test.path)
			}
		})
	}
}

func TestOperatorServiceRecordsDistinguishEmptyAndUnavailable(t *testing.T) {
	err := errors.New("fixture source unavailable")
	site, _ := testSite(t, Readings{
		ArchiveInventory: func(context.Context, string, int) (shell.ArchiveInventory, error) {
			return shell.ArchiveInventory{}, nil
		},
		FailureLedger:  func() (shell.FailureLedger, error) { return shell.FailureLedger{}, nil },
		RunResidue:     func(context.Context) ([]shell.RunResidue, error) { return nil, err },
		SalvageDigests: func(int) ([]shell.SalvageDigest, error) { return nil, nil },
	}, Settings{})
	session := signIn(t, site)
	for path, wants := range map[string][]string{
		"/archives": {"Archive listing is disabled", "Archive retries could not be counted"},
		"/failures": {"No failure ledger is configured"},
		"/salvage":  {"Pending run directories could not be read in full", "No crash digests have been recorded"},
	} {
		reply := visit(site, path, session)
		assertMonitoringPage(t, reply.Code, reply.Body.String(), wants...)
	}
}
