package shell

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestArchiveRunSummaryBindsFailureToTheInvocation(t *testing.T) {
	root := t.TempDir()
	ledger := filepath.Join(root, "ledger")
	started := time.Now().UTC().Add(-3 * time.Minute).Truncate(time.Second)
	stamp := func(offset time.Duration) string {
		return started.Add(offset).Format("2006-01-02T15:04:05.000Z")
	}
	writeTestFile(t, ledger, fmt.Sprintf(
		"timestamp=%s pull_request=owner/repo#5 head=abc stage=old cause=old failure\n"+
			"timestamp=%s pull_request=owner/repo#5 head=abc stage=review cause=workflow returned no verdict\n"+
			"timestamp=%s pull_request=owner/repo#5 head=def stage=other cause=another head\n",
		stamp(-time.Second), stamp(time.Millisecond), stamp(time.Second)))
	t.Setenv("MINOS_RUN_STARTED_AT", strconv.FormatInt(started.Unix(), 10))
	t.Setenv("MINOS_FAILURE_LOG", ledger)
	t.Setenv("MINOS_OWNER", "owner")
	t.Setenv("MINOS_REPO_NAME", "repo")
	t.Setenv("MINOS_PR", "5")
	t.Setenv("MINOS_HEAD_SHA", "abc")
	writeTestFile(t, filepath.Join(root, "lead-complete"), "non-clean\n")
	writeTestFile(t, filepath.Join(root, "forge-status"), "incomplete\n")
	summary := runArchiveSummary(t, root, false)
	if summary["outcome"] != "incomplete" || summary["failure_reason"] != "stage=review cause=workflow returned no verdict" {
		t.Fatalf("unexpected outcome or failure reason: %#v", summary)
	}
	if elapsed, _ := summary["duration_seconds"].(float64); elapsed < 180 || elapsed > 240 {
		t.Fatalf("unexpected elapsed seconds: %#v", summary)
	}
}

func TestArchiveRunSummaryUsesTheRecordedOutcome(t *testing.T) {
	t.Setenv("MINOS_RUN_STARTED_AT", "")
	for _, tc := range []struct {
		marker, status, want string
	}{
		{"changes-requested", "", "changes-requested"},
		{"incomplete", "", "incomplete"},
		{"superseded", "", "superseded"},
		{"changes-requested", "incomplete", "changes-requested"},
		{"incomplete", "attention", "incomplete"},
		{"non-clean", "attention", "attention"},
		{"non-clean", "", "non-clean"},
	} {
		t.Run(tc.marker+"/"+tc.status, func(t *testing.T) {
			root := t.TempDir()
			writeTestFile(t, filepath.Join(root, "lead-complete"), tc.marker+"\n")
			if tc.status != "" {
				writeTestFile(t, filepath.Join(root, "forge-status"), tc.status+"\n")
			}
			if summary := runArchiveSummary(t, root, false); summary["outcome"] != tc.want {
				t.Fatalf("outcome = %v, want %s", summary["outcome"], tc.want)
			}
		})
	}
}

func TestArchiveRunSummaryKeepsSkipEvidence(t *testing.T) {
	root := t.TempDir()
	t.Setenv("MINOS_RUN_STARTED_AT", "")
	writeTestFile(t, filepath.Join(root, "lead-complete"), "clean\n")
	writeTestFile(t, filepath.Join(root, "report.md"), "Only the target changed.\n")
	summary := runArchiveSummary(t, root, false)
	if summary["outcome"] != "clean" || summary["review_skipped"] != true || summary["report_excerpt"] != "Only the target changed." {
		t.Fatalf("legacy lead skip evidence: %#v", summary)
	}
	writeTestFile(t, filepath.Join(root, "push-inspection-args.json"), "{}")
	writeTestFile(t, filepath.Join(root, "judgements", "push-inspection.json"), `{"answer":{"outcome":"no-review","reason":"Generated content only."}}`)
	writeTestFile(t, filepath.Join(root, "review-args.json"), "{}")
	summary = runArchiveSummary(t, root, false)
	if summary["review_skipped"] != true || summary["skip_reason"] != "Generated content only." {
		t.Fatalf("scripted skip evidence: %#v", summary)
	}
}

func TestArchiveRunSummaryReadsTheSuccessorsOwnPushInspection(t *testing.T) {
	predecessor := func(t *testing.T) string {
		t.Helper()
		root := t.TempDir()
		t.Setenv("MINOS_RUN_STARTED_AT", "")
		writeTestFile(t, filepath.Join(root, "lead-complete"), "clean\n")
		writeTestFile(t, filepath.Join(root, "push-inspection-args.json"), "{}")
		writeTestFile(t, filepath.Join(root, "judgements", "push-inspection.json"), `{"answer":{"outcome":"no-review","reason":"Only the lockfile changed."}}`)
		return root
	}

	t.Run("a successor that reviewed in full", func(t *testing.T) {
		root := predecessor(t)
		for _, attempt := range []string{"push-inspection@2", "push-inspection@10"} {
			writeTestFile(t, filepath.Join(root, attempt+"-args.json"), "{}")
		}
		writeTestFile(t, filepath.Join(root, "judgements", "push-inspection@2.json"), `{"answer":{"outcome":"no-review","reason":"A stale answer."}}`)
		writeTestFile(t, filepath.Join(root, "judgements", "push-inspection@10.json"), `{"answer":{"outcome":"full","reason":"The source changed."}}`)
		writeTestFile(t, filepath.Join(root, "review@2-args.json"), "{}")
		summary := runArchiveSummary(t, root, false)
		if summary["review_skipped"] != false || summary["skip_reason"] != nil {
			t.Fatalf("successor's full review listed as skipped: %#v", summary)
		}
	})

	t.Run("a successor whose inspection answered nothing", func(t *testing.T) {
		root := predecessor(t)
		writeTestFile(t, filepath.Join(root, "push-inspection@2-args.json"), "{}")
		writeTestFile(t, filepath.Join(root, "review@2-args.json"), "{}")
		summary := runArchiveSummary(t, root, false)
		if summary["skip_reason"] != nil {
			t.Fatalf("predecessor's reason stood in for the successor's: %#v", summary)
		}
	})

	t.Run("a successor that also chose no review", func(t *testing.T) {
		root := predecessor(t)
		writeTestFile(t, filepath.Join(root, "push-inspection@2-args.json"), "{}")
		writeTestFile(t, filepath.Join(root, "judgements", "push-inspection@2.json"), `{"answer":{"outcome":"no-review","reason":"Still only the lockfile."}}`)
		summary := runArchiveSummary(t, root, false)
		if summary["review_skipped"] != true || summary["skip_reason"] != "Still only the lockfile." {
			t.Fatalf("successor's own skip: %#v", summary)
		}
	})
}

func TestArchiveRunSummaryReportsSalvageWithoutInventingADuration(t *testing.T) {
	root := t.TempDir()
	t.Setenv("MINOS_RUN_STARTED_AT", "")
	writeTestFile(t, filepath.Join(root, "failure.log"), "workspace unavailable\n")
	summary := runArchiveSummary(t, root, true)
	if summary["outcome"] != "failed" || summary["failure_reason"] != "workspace unavailable" || summary["duration_seconds"] != nil {
		t.Fatalf("salvage summary: %#v", summary)
	}
}

func runArchiveSummary(t *testing.T, root string, salvaged bool) map[string]any {
	t.Helper()
	command := filepath.Join("..", "..", "scripts", "run-body", "archive-run-summary")
	result, err := exec.CommandContext(t.Context(), command, root, strconv.FormatBool(salvaged)).CombinedOutput()
	if err != nil {
		t.Fatalf("summarise archive: %v\n%s", err, result)
	}
	var summary map[string]any
	if err := json.Unmarshal(result, &summary); err != nil {
		t.Fatalf("decode summary: %v, output %s", err, strings.TrimSpace(string(result)))
	}
	return summary
}
