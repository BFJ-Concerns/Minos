package webpage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/forge"
	"github.com/BFJ-Concerns/Minos/internal/shell"
)

const (
	previewOwner    = "harbour-works"
	previewLongRepo = "international-parcel-routing-and-delivery-service-with-legacy-customs-declaration-import"
)

func previewConfig(t *testing.T, root, repo string, count int) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, "repos"), 0o700); err != nil {
		t.Fatal(err)
	}
	previewFile(t, filepath.Join(root, "service.toml"), `[service]
bot-login = "minos-preview"

[listener]
bind = "127.0.0.1:8919"

[forges.forgejo]
adaptation = "/example/minos/adaptations/forgejo"
api-base = "https://forge.example.invalid"
webhook-secret-file = "/example/minos/webhook.secret"
credential-file = "/example/minos/forgejo.token"

[runs]
dir = "/example/minos/runs"
max-concurrent = 4
`)
	for i := range count {
		name := fmt.Sprintf("warehouse-connector-%02d", i)
		if i == 0 {
			name = repo
		}
		file := name
		if name == previewLongRepo {
			file += "-production-enrolment-with-inherited-review-and-archive-settings-for-regional-operations"
		}
		previewFile(t, filepath.Join(root, "repos", file+".toml"), fmt.Sprintf(`forge = "forgejo"
owner = %q
repo = %q

[adaptation]
run-body = "/example/minos/run-body"
`, previewOwner, name))
	}
	return root
}

func previewFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

type previewData struct {
	now       time.Time
	repo      string
	status    shell.StatusDocument
	runs      []shell.RecentRun
	bundles   []shell.ArchiveBundle
	failures  []shell.FailureEntry
	readError bool
}

func newPreviewData(t *testing.T, now time.Time, repo string, rows int) previewData {
	t.Helper()
	data := previewData{now: now, repo: repo}
	// The receiver and sweep documents contain package-private row types.
	// Decode the example in the same shape as the service's on-disk records.
	err := json.Unmarshal([]byte(fmt.Sprintf(`{
		"generated_at":%q,
		"receiver":{"recorded_at":%q,"activity":"webhook","bind":"127.0.0.1:8919"},
		"sweep":{
			"completed_at":%q,
			"deferrals":[{"forge":"forgejo","owner":%q,"repo":%q,"pr":"50","reason":"draft","reasons":["draft","open dependencies: harbour-works/manifest#4"]}],
			"suppressed":[{"forge":"forgejo","owner":%q,"repo":%q,"pr":"51","detail":"Waiting for a review slot"}]
		}
	}`, now.Format(time.RFC3339), now.Format(time.RFC3339), now.Add(-2*time.Minute).Format(time.RFC3339),
		previewOwner, repo, previewOwner, repo)), &data.status)
	if err != nil {
		t.Fatal(err)
	}
	start := now.Add(-8 * time.Minute).Format(time.RFC3339)
	data.status.Runs = []shell.StatusRun{
		{
			Unit: "minos-run-parcels-pr52.service", RunDir: "/example/minos/runs/minos-run-parcels-pr52",
			Forge: "forgejo", Owner: previewOwner, Repo: repo, PR: "52", StartedAt: start,
			Head: strings.Repeat("a4", 20), Stage: "review",
			Stages: []shell.StatusStage{
				{Name: "setup-workspace", Attempt: 1, State: "passed", StartedAt: start},
				{Name: "review", Attempt: 1, State: "running", StartedAt: now.Add(-7 * time.Minute).Format(time.RFC3339)},
			},
			Timings: json.RawMessage(fmt.Sprintf(`{"workers":[{"label":"Inspect changed files","phase":"explore","engine":"codex","status":"completed"},
				{"label":"Review forwarding rules","phase":"verify","engine":"claude","status":"running","started_at":%q}]}`,
				now.Add(-time.Minute).Format(time.RFC3339))),
		},
		{
			Unit: "minos-run-parcels-pr53.service", RunDir: "/example/minos/runs/minos-run-parcels-pr53",
			Forge: "forgejo", Owner: previewOwner, Repo: repo, PR: "53", Stage: "starting",
			Timings: json.RawMessage("null"), Error: "Worker timings are temporarily unreadable",
		},
	}

	for i := range rows {
		ended := now.Add(-time.Duration(i+15) * time.Minute)
		number := 59 + i
		unit := fmt.Sprintf("minos-run-parcels-pr%d.service", number)
		stem := ended.Format("20060102T150405Z") + "-" + unit
		run := shell.RecentRun{
			Archive: stem + ".timings.json", ArchivedAt: ended.Format(time.RFC3339),
			Unit: unit, Owner: previewOwner, Repo: repo, PR: strconv.Itoa(number),
			Timings: previewTimings(ended, i),
		}
		bundle := shell.ArchiveBundle{Name: stem + ".tar.zst", SizeBytes: int64(8+i) << 20, HasSidecar: i%5 != 3}
		switch i % 5 {
		case 3, 4:
			bundle.Run = shell.RecentRun{Unit: unit, ArchivedAt: run.ArchivedAt}
		default:
			bundle.Run = run
			data.runs = append(data.runs, run)
		}
		bundle.Run.Archive = bundle.Name
		data.bundles = append(data.bundles, bundle)
		failure := shell.FailureEntry{
			RecordedAt: ended, PullRequest: previewOwner + "/" + repo + "#" + run.PR,
			Head: strings.Repeat("e3", 20), Stage: "archive", Cause: "Archive host did not acknowledge the bundle",
		}
		if i%5 == 1 {
			// A stage spelt with a capital, as the run driver names its steps.
			failure.Stage, failure.Cause = "inspectPush", "Push inspection gave no usable answer"
		}
		data.failures = append(data.failures, failure)
	}
	return data
}

func previewTimings(ended time.Time, index int) json.RawMessage {
	start := ended.Add(-2 * time.Minute).Format(time.RFC3339)
	finish := ended.Format(time.RFC3339)
	if index%4 == 3 {
		// Push inspection skipped the review: the run dispatched no review
		// and its report says why.
		inspected := ended.Add(-20 * time.Second).Format(time.RFC3339)
		return json.RawMessage(fmt.Sprintf(`{
		"commands":[{"name":"push-inspection","attempt":1,"started_at":%q,"ended_at":%q,"duration_ms":20000,"exit_status":0}],
		"run_summary":{"outcome":"clean","duration_seconds":20,"review_skipped":true,
			"skip_reason":"Only generated routing tables changed.",
			"report_excerpt":"Push inspection found only regenerated routing tables since the last reviewed head."}
	}`, inspected, finish))
	}
	outcome, reason := "clean", ""
	switch index % 4 {
	case 1:
		outcome, reason = "changes-requested", "stage=conclude cause=One blocking finding stands"
	case 2:
		outcome, reason = "incomplete", "stage=review cause=Verification did not finish"
	}
	return json.RawMessage(fmt.Sprintf(`{
		"commands":[{"name":"review","attempt":1,"started_at":%q,"ended_at":%q,"duration_ms":120000,"exit_status":0}],
		"workers":[{"label":"Review forwarding rules","phase":"verify","engine":"claude","status":"completed",
			"queued_ms":1500,"execution_ms":95000,"started_at":%q,"ended_at":%q}],
		"phases":[{"phase":"verify","arms":1,"wall_ms":95000,"median_arm_ms":95000,"longest_arm":{"label":"Review forwarding rules","ms":95000}}],
		"run_summary":{"outcome":%q,"duration_seconds":120,"failure_reason":%q,
			"report_excerpt":"Checked routing, label formatting and the dispatch queue."}
	}`, start, finish, start, finish, outcome, reason))
}

func (data previewData) progressed() previewData {
	data.status.Runs = slices.Clone(data.status.Runs)
	run := &data.status.Runs[0]
	run.Stage = "classify"
	run.Stages = slices.Clone(run.Stages)
	run.Stages[1].State = "passed"
	run.Stages[1].EndedAt = data.now.Format(time.RFC3339)
	run.Stages = append(run.Stages, shell.StatusStage{
		Name: "classify", Attempt: 1, State: "running", StartedAt: data.now.Format(time.RFC3339),
	})
	// The run keeps the workers it dispatched before it moved on.
	var timings struct {
		Workers []map[string]any `json:"workers"`
	}
	if err := json.Unmarshal(run.Timings, &timings); err != nil {
		panic(err)
	}
	for _, worker := range timings.Workers {
		if worker["status"] == "running" {
			worker["status"] = "completed"
		}
	}
	timings.Workers = append(timings.Workers, map[string]any{
		"label": "Classify the verdict", "phase": "classify", "engine": "codex", "status": "running",
		"started_at": data.now.Format(time.RFC3339),
	})
	run.Timings, _ = json.Marshal(timings)
	// The pull request that waited for a slot has been claimed, so the queue
	// has nothing waiting.
	if data.status.Sweep != nil {
		sweep := *data.status.Sweep
		sweep.Suppressed = nil
		data.status.Sweep = &sweep
	}
	return data
}

func (data previewData) unavailable() previewData {
	data.readError = true
	return data
}

func (data previewData) readings(root string) Readings {
	// Only the configuration readers use StateReader. The remaining
	// readings return samples and never inspect a running deployment.
	config := shell.NewStateReader(root)
	status := data.status
	status.TimingsConfigured = true
	var statusErr, sweepErr, archiveErr, ledgerErr, residueErr, descriptionErr error
	if data.readError {
		statusErr = errors.New("preview: live status could not be read")
		sweepErr = errors.New("preview: sweep record is unreadable")
		archiveErr = errors.New("preview: archive host did not respond")
		ledgerErr = errors.New("preview: failure ledger is unreadable")
		residueErr = errors.New("preview: run directory could not be read in full")
		descriptionErr = errors.New("preview: repository description is unreadable")
	}
	ledger := shell.FailureLedger{Entries: data.failures}
	var residue []shell.RunResidue
	var digests []shell.SalvageDigest
	if data.repo != "" {
		ledger.Sources = []string{"/example/minos/failures.log"}
		residue = []shell.RunResidue{{Directory: "minos-run-parcels-pr47", PullRequest: previewOwner + "/" + data.repo + " #47", ArchivePending: true}}
		digests = []shell.SalvageDigest{{Directory: "minos-run-parcels-pr48", RecordedAt: data.now.Add(-25 * time.Minute),
			Evidence: "The previous run stopped during workspace setup. The next sweep recovered its run report."}}
	}
	return Readings{
		Configuration:        config.Configuration,
		SettingsRepositories: config.SettingsRepositories,
		ServiceSettings:      config.ServiceSettings,
		RepositorySettings:   config.RepositorySettings,
		Status: func(context.Context) (shell.StatusDocument, error) {
			if statusErr != nil {
				return shell.StatusDocument{}, statusErr
			}
			cfg, err := shell.LoadServiceConfig(root)
			if err != nil {
				return shell.StatusDocument{}, err
			}
			snapshot := status
			snapshot.MaxConcurrent = cfg.MaxConcurrentRuns()
			return snapshot, nil
		},
		Sweep: func() (*shell.SweepDeferralDocument, error) { return status.Sweep, sweepErr },
		RecentRuns: func(_ context.Context, hours, limit int) ([]shell.RecentRun, time.Time, error) {
			if archiveErr != nil {
				return nil, time.Time{}, archiveErr
			}
			since := data.now.Add(-time.Duration(hours) * time.Hour).Format(time.RFC3339)
			end := min(len(data.runs), limit)
			for i, run := range data.runs[:end] {
				if run.ArchivedAt < since {
					end = i
					break
				}
			}
			return data.runs[:end], data.now, nil
		},
		ArchiveInventory: func(_ context.Context, before string, limit int) (shell.ArchiveInventory, error) {
			inventory := shell.ArchiveInventory{ArchiveRetryConfigured: true, ListingConfigured: true}
			if archiveErr != nil {
				return inventory, archiveErr
			}
			bundles := data.bundles
			if before != "" {
				cursor := slices.IndexFunc(bundles, func(bundle shell.ArchiveBundle) bool { return bundle.Name == before })
				if cursor < 0 {
					return inventory, errors.New("preview: archive page cursor is unavailable")
				}
				bundles = bundles[cursor+1:]
			}
			inventory.Bundles = slices.Clone(bundles[:min(len(bundles), limit)])
			return inventory, nil
		},
		FailureLedger:              func() (shell.FailureLedger, error) { return ledger, ledgerErr },
		RunResidue:                 func(context.Context) ([]shell.RunResidue, error) { return residue, residueErr },
		SalvageDigests:             func(limit int) ([]shell.SalvageDigest, error) { return digests[:min(len(digests), limit)], nil },
		FindingHistoryPullRequests: data.pulls,
		ReviewThreads:              previewThreads,
		RepositoryDescription: func(repo shell.RepoConfig) (*shell.RepositoryDescription, *shell.DescriptionFailure, error) {
			if repo.Repo != data.repo {
				return nil, nil, nil
			}
			if descriptionErr != nil {
				return nil, nil, descriptionErr
			}
			return &shell.RepositoryDescription{
				Commit: strings.Repeat("d6", 20), WrittenAt: data.now.Add(-time.Hour).Format(time.RFC3339),
				Description: "Parcel Router is a Go service that accepts incoming parcel manifests, assigns each parcel to a regional depot by destination and live capacity, persists the assignment and prints dispatch labels.\n\n" +
					"## Layout\n\n" +
					"- `intake/` receives signed webhook manifests and validates parcel weights and postcodes.\n" +
					"- `routes/` resolves destination zones and checks live depot capacity before picking a fallback hub.\n" +
					"- `manifests/` owns the append-only assignment log and idempotent lookup by parcel identifier.\n" +
					"- `dispatch/` renders carrier labels, preserves accepted depot codes on reprint and queues printer jobs.\n" +
					"- `customs/` attaches declaration fields for cross-border destinations.\n\n" +
					"## Components\n\n" +
					"- **Intake receiver** (`intake/`): verifies incoming manifest payloads and normalises destination postcodes before handing parcels to `routes/`.\n" +
					"- **Route table** (`routes/`): maps normalised zones to primary and overflow depots, consulting capacity snapshots before returning an assignment.\n" +
					"- **Manifest store** (`manifests/`): records each accepted depot assignment so reprints and retries read the committed depot instead of re-routing.\n" +
					"- **Label dispatcher** (`dispatch/`): builds printable ZPL labels from the stored assignment and submits them to the warehouse printer queue.\n" +
					"- **Customs enricher** (`customs/`): supplies tariff and origin codes whenever a parcel crosses a customs boundary.\n\n" +
					"## How the components connect\n\n" +
					"- `intake/` validates each incoming parcel and calls `routes/` to choose a primary or overflow depot.\n" +
					"- `routes/` writes the accepted depot assignment into `manifests/` so later retries remain idempotent.\n" +
					"- `manifests/` supplies the committed depot record to `dispatch/` whenever a label is printed or reprinted.\n" +
					"- `dispatch/` requests cross-border declaration lines from `customs/` before submitting the final label payload.\n" +
					"- `customs/` reads destination zone codes defined in `routes/` so tariff tables and routing rules stay aligned.",
			}, nil, nil
		},
		Walkthroughs: data.walkthroughs,
	}
}

func (data previewData) pulls(_ context.Context, repo shell.RepoConfig, page int) ([]shell.FindingHistoryPullRequest, bool, error) {
	if data.readError {
		return nil, false, errors.New("preview: forge did not list pull requests")
	}
	if repo.Repo != data.repo {
		return nil, false, nil
	}
	const size = 10
	if page < 1 || page > (len(data.bundles)+size-1)/size {
		return nil, false, nil
	}
	start := (page - 1) * size
	end := min(start+size, len(data.bundles))
	pulls := make([]shell.FindingHistoryPullRequest, 0, end-start)
	for i := start; i < end; i++ {
		pulls = append(pulls, shell.FindingHistoryPullRequest{Number: int64(59 + i), Author: "river"})
	}
	return pulls, end < len(data.bundles), nil
}

func previewThreads(_ context.Context, _ shell.RepoConfig, number int64) ([]forge.ReviewThread, error) {
	if number%4 == 0 {
		return nil, errors.New("preview: this pull request's threads could not be read")
	}
	opening := forge.ReviewThreadComment{User: "minos-preview", Body: "Keep the depot identifier when a label is reprinted."}
	return []forge.ReviewThread{
		{Path: "dispatch/labels.go", Line: 43, Comments: []forge.ReviewThreadComment{opening}},
		{Path: "dispatch/labels.go", Line: 81, Resolved: true, Comments: []forge.ReviewThreadComment{opening}},
		{Path: "routes/lookup.go", Line: 29, Comments: []forge.ReviewThreadComment{opening,
			{User: "river", Body: "Rejected: the source manifest already supplies this value."}}},
	}, nil
}

func (data previewData) walkthroughs(repo shell.RepoConfig) ([]shell.KeptWalkthrough, error) {
	if repo.Repo != data.repo {
		return nil, nil
	}
	if data.readError {
		return nil, errors.New("preview: kept walkthrough is unreadable")
	}
	first := shell.KeptWalkthrough{
		PullRequest: 59, KeptAt: data.now.Add(-30 * time.Minute),
		Record: shell.WalkthroughRecord{
			Head: strings.Repeat("b8", 20), Target: strings.Repeat("c7", 20), ReviewBase: strings.Repeat("c7", 20),
			Overview: "Preserves the last accepted depot assignment when reprinting a parcel label, falls back to an overflow hub only when the primary route is saturated, and records each reprint in the manifest audit log.",
			Groups: []shell.WalkthroughGroup{
				{
					Title:   "Label reprint preservation",
					Summary: "Read the accepted depot already committed on the manifest before rendering a reprinted ZPL label, instead of re-evaluating route rules.",
					Files:   []string{"dispatch/labels.go", "dispatch/labels_test.go", "dispatch/printer_queue.go"},
				},
				{
					Title:   "Route capacity guard",
					Summary: "Check live depot capacity in the route table before assigning new parcels, diverting saturated hubs to the regional overflow depot.",
					Files:   []string{"routes/lookup.go", "routes/capacity.go", "routes/capacity_test.go"},
				},
				{
					Title:   "Manifest audit logging",
					Summary: "Append an immutable reprint entry to the manifest store whenever the dispatcher reuses a previously accepted depot code.",
					Files:   []string{"manifests/store.go", "manifests/audit.go"},
				},
			},
			Diagrams: []shell.WalkthroughDiagram{
				{
					Title:        "Reprint a parcel label",
					Participants: []string{"Operator API", "Dispatcher", "ManifestStore", "RouteTable", "LabelPrinter"},
					Steps: []shell.WalkthroughStep{
						{From: "Operator API", To: "Dispatcher", Message: "Request label reprint for parcel ID"},
						{From: "Dispatcher", To: "ManifestStore", Message: "Load committed depot assignment from manifest"},
						{From: "ManifestStore", To: "Dispatcher", Message: "Return accepted depot code and version", Reply: true},
						{From: "Dispatcher", To: "RouteTable", Message: "Verify depot formatting metadata without re-routing"},
						{From: "Dispatcher", To: "ManifestStore", Message: "Append reprint entry to manifest audit log"},
						{From: "Dispatcher", To: "LabelPrinter", Message: "Enqueue rendered ZPL label with preserved depot"},
					},
				},
				{
					Title:        "Capacity fallback on depot saturation",
					Participants: []string{"Intake", "RouteTable", "CapacitySnapshot", "ManifestStore"},
					Steps: []shell.WalkthroughStep{
						{From: "Intake", To: "RouteTable", Message: "Resolve destination depot for validated parcel"},
						{From: "RouteTable", To: "CapacitySnapshot", Message: "Check primary hub remaining capacity"},
						{From: "CapacitySnapshot", To: "RouteTable", Message: "Report primary hub saturated; overflow available", Reply: true},
						{From: "RouteTable", To: "ManifestStore", Message: "Commit overflow depot assignment to manifest"},
						{From: "ManifestStore", To: "Intake", Message: "Confirm persisted depot assignment", Reply: true},
					},
				},
			},
		},
	}
	first.Record.Models.Walkthrough = "claude-opus-4-6"
	first.Record.Models.Diagrams = "gpt-5.4"

	second := shell.KeptWalkthrough{
		PullRequest: 58, KeptAt: data.now.Add(-3 * time.Hour),
		Record: shell.WalkthroughRecord{
			Head: strings.Repeat("d4", 20), Target: strings.Repeat("a1", 20), ReviewBase: strings.Repeat("e9", 20),
			Overview: "Adds cross-border tariff code validation during intake so incomplete customs declarations fail before label dispatch.",
			Groups: []shell.WalkthroughGroup{
				{
					Title:   "Customs tariff validation",
					Summary: "Validate HS tariff prefixes and origin country codes against the regional table at intake.",
					Files:   []string{"customs/tariff.go", "customs/tariff_test.go", "customs/origin.go"},
				},
				{
					Title:   "Intake rejection handling",
					Summary: "Reject manifests missing declaration fields with structured error codes before routing begins.",
					Files: []string{
						"intake/webhook.go", "intake/validate.go", "intake/validate_test.go",
						"intake/errors.go", "intake/postcode.go", "intake/schema.go",
						"intake/metrics.go", "intake/replay.go", "intake/replay_test.go",
					},
				},
			},
			Diagrams: []shell.WalkthroughDiagram{{
				Title:        "Validate cross-border intake",
				Participants: []string{"Webhook", "IntakeValidator", "CustomsTable", "RouteTable"},
				Steps: []shell.WalkthroughStep{
					{From: "Webhook", To: "IntakeValidator", Message: "Submit signed cross-border parcel manifest"},
					{From: "IntakeValidator", To: "CustomsTable", Message: "Validate HS tariff code and country of origin"},
					{From: "CustomsTable", To: "IntakeValidator", Message: "Return validated tariff schedule", Reply: true},
					{From: "IntakeValidator", To: "RouteTable", Message: "Forward validated parcel for depot assignment"},
				},
			}},
		},
	}
	second.Record.Models.Walkthrough = "claude-opus-4-6"
	second.Record.Models.Diagrams = "gpt-5.4"

	return []shell.KeptWalkthrough{first, second}, nil
}
