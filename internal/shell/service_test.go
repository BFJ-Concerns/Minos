package shell

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/BFJ-Concerns/Minos/internal/forge"
	"github.com/BFJ-Concerns/Minos/internal/product"
)

func TestTerminalCurrentReviewMarksCompletion(t *testing.T) {
	tests := []struct {
		name    string
		reviews []forge.Review
		want    bool
	}{
		{
			name:    "approved review on the current head",
			reviews: []forge.Review{{User: "Minos", CommitID: "head", State: "APPROVED"}},
			want:    true,
		},
		{
			name:    "comment review on the current head is not terminal",
			reviews: []forge.Review{{User: "Minos", CommitID: "head", State: "COMMENT"}},
		},
		{
			name:    "review from another account does not block",
			reviews: []forge.Review{{User: "reviewer", CommitID: "head", State: "APPROVED"}},
		},
		{
			name:    "review of an older head does not block",
			reviews: []forge.Review{{User: "Minos", CommitID: "old-head", State: "APPROVED"}},
		},
		{
			name: "a later comment review leaves the request for changes standing",
			reviews: []forge.Review{
				{ID: 1, User: "Minos", CommitID: "head", State: "REQUEST_CHANGES"},
				{ID: 2, User: "Minos", CommitID: "head", State: "COMMENT"},
			},
			want: true,
		},
		{name: "no reviews"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			snapshot := forge.Snapshot{HeadSHA: "head", Reviews: test.reviews}
			if _, got := currentTerminalReview(snapshot, "Minos", ""); got != test.want {
				t.Fatalf("current terminal review = %t, want %t", got, test.want)
			}
		})
	}
}

func TestContinuationPriorityPrefersAnUnfinishedMinosRun(t *testing.T) {
	tests := []struct {
		name        string
		statuses    []forge.Status
		summary     product.SummaryState
		summaryHead string
		want        int
	}{
		{
			name: "incomplete current head",
			statuses: []forge.Status{{
				Provider: "forgejo", Context: "Minos",
				Creator: "Minos", Description: product.Incomplete().Description(), PullRequest: 7,
			}},
			want: 0,
		},
		{
			name: "working current head",
			statuses: []forge.Status{{
				Provider: "forgejo", Context: "Minos",
				Creator: "Minos", Description: product.Working().Description(), PullRequest: 7,
			}},
			want: 0,
		},
		{
			name: "continued current head",
			statuses: []forge.Status{{
				Provider: "forgejo", Context: "Minos",
				Creator: "Minos", Description: product.Continuation().Description(), PullRequest: 7,
			}},
			want: 0,
		},
		{
			name: "another pull request's status on the shared commit",
			statuses: []forge.Status{{
				Provider: "forgejo", Context: "Minos",
				Creator: "Minos", Description: product.Incomplete().Description(), PullRequest: 8,
			}},
			want: 1,
		},
		{name: "a summary record reviewing the head", summary: product.SummaryReviewing, want: 0},
		{name: "a summary record incomplete on the head", summary: product.SummaryIncomplete, want: 0},
		{name: "a summary record that stopped the head", summary: product.SummaryStopped, want: 1},
		{name: "a summary record that judged the head", summary: product.SummaryClean, want: 1},
		{name: "a summary record reviewing another head", summary: product.SummaryReviewing, summaryHead: "earlier", want: 1},
		{
			name: "other account does not claim continuation",
			statuses: []forge.Status{{
				Provider: "forgejo", Context: "Minos",
				Creator: "SomeBot", Description: product.Incomplete().Description(), PullRequest: 7,
			}},
			want: 1,
		},
		{
			name: "clean terminal status is not unfinished",
			statuses: []forge.Status{{
				Provider: "forgejo", Context: "Minos",
				Creator: "Minos", Description: product.Clean().Description(), PullRequest: 7,
			}},
			want: 1,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			snapshot := forge.Snapshot{HeadSHA: "head", PullRequest: 7, Statuses: test.statuses}
			if test.summary != "" {
				head := test.summaryHead
				if head == "" {
					head = "head"
				}
				body, err := product.ComposeSummary(product.SummaryRecord{Head: head, Target: "target", State: test.summary}, "Text.")
				if err != nil {
					t.Fatal(err)
				}
				snapshot.Summary = &forge.SummaryComment{ID: 9, Body: body}
			}
			if got := continuationPriority(snapshot, "Minos", "Minos"); got != test.want {
				t.Fatalf("continuationPriority() = %d, want %d", got, test.want)
			}
		})
	}
}

func TestAdmissionCompletionStatuses(t *testing.T) {
	ownedStatus := func(id int64, state forge.StatusState, description string) forge.Status {
		return forge.Status{
			ID: id, Provider: "forgejo", Context: "Minos",
			Creator: "Minos", State: state, Description: description,
			PullRequest: 7,
		}
	}
	tests := []struct {
		name     string
		statuses []forge.Status
		want     bool
	}{
		{name: "clean status completes the run", statuses: []forge.Status{ownedStatus(1, forge.StatusSuccess, product.Clean().Description())}, want: true},
		{name: "attention status completes the run", statuses: []forge.Status{ownedStatus(1, forge.StatusFailure, product.Attention().Description())}, want: true},
		{name: "clean description with failure state leaves the head eligible", statuses: []forge.Status{ownedStatus(1, forge.StatusFailure, product.Clean().Description())}},
		{name: "attention description with success state leaves the head eligible", statuses: []forge.Status{ownedStatus(1, forge.StatusSuccess, product.Attention().Description())}},
		{name: "incomplete status leaves the head eligible", statuses: []forge.Status{ownedStatus(1, forge.StatusError, product.Incomplete().Description())}},
		{name: "working status leaves the head eligible", statuses: []forge.Status{ownedStatus(1, forge.StatusPending, product.Working().Description())}},
		{name: "continuation status leaves the head eligible", statuses: []forge.Status{ownedStatus(1, forge.StatusPending, product.Continuation().Description())}},
		{
			name: "later working status supersedes an older clean marker",
			statuses: []forge.Status{
				ownedStatus(11, forge.StatusSuccess, product.Clean().Description()),
				ownedStatus(12, forge.StatusPending, product.Working().Description()),
			},
		},
		{
			name: "another account's clean status is not a marker",
			statuses: []forge.Status{{
				Provider: "forgejo", Context: "Minos",
				Creator: "SomeBot", State: forge.StatusSuccess, Description: product.Clean().Description(), PullRequest: 7,
			}},
		},
		{name: "no statuses"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			snapshot := forge.Snapshot{Repository: "owner/repo", PullRequest: 7, Statuses: test.statuses, DependenciesAvailable: true}
			cfg := ServiceConfig{}
			cfg.Service.BotLogin = "Minos"
			cfg.Service.StatusContext = "Minos"
			var repo RepoConfig
			repo.Review.CommitStatus = true
			got := assessPullRequestAdmission(cfg, repo, snapshot)
			if got.completedRun != test.want {
				t.Fatalf("admission completedRun = %t, want %t", got.completedRun, test.want)
			}
		})
	}
}

func TestContinuationSuccessorSetupDeathKeepsSweepPriority(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg, _, facts := state.service(t)
	writeServiceConfig(t, cfg)
	t.Setenv("MINOS_CONFIG", cfg.Root)
	t.Setenv("MINOS_COMMIT_STATUS", "true")
	t.Setenv("MINOS_FORGE", facts.Forge)
	t.Setenv("MINOS_OWNER", facts.Owner)
	t.Setenv("MINOS_REPO_NAME", facts.Repo)
	t.Setenv("MINOS_PR", facts.PR)
	facts.HeadSHA, facts.BaseSHA = state.headSHA(), state.targetSHA()
	// A pending status may still be present from a run before outcomes
	// were the only statuses published.
	adapter, err := newBehaviouralForge(cfg, facts.Forge)
	if err != nil {
		t.Fatal(err)
	}
	guard := forge.Guard{Repository: forge.Repository{Owner: facts.Owner, Name: facts.Repo}, PullRequest: 1,
		HeadSHA: facts.HeadSHA, TargetSHA: facts.BaseSHA}
	if result := adapter.SetProductStatus(t.Context(), guard, product.Continuation()); result.Outcome != forge.WriteApplied {
		t.Fatalf("seed continuation status: %#v", result)
	}
	if priority, err := currentContinuationPriority(t.Context(), cfg, facts, true); err != nil || priority != 0 {
		t.Fatalf("predecessor continuation priority = %d, err=%v", priority, err)
	}

	// Drive the real setup failure. The stand-in transports the command's
	// arguments; only ForgeCommand and the real adaptation write forge state.
	fixture := newRunBodyFixture(t)
	calls := filepath.Join(fixture.root, "setup-status-command")
	writer := filepath.Join(fixture.root, "record-forge-command")
	writeScript(t, writer, fmt.Sprintf("#!/usr/bin/env sh\nfor argument do printf '%%s\\n' \"$argument\"; done >%s\n", strconv.Quote(calls)))
	setup := filepath.Join(fixture.root, "failing-setup")
	writeScript(t, setup, "#!/usr/bin/env sh\nexit 19\n")
	fixture.appendConfig(t, map[string]string{"MINOS_BIN": writer, "MINOS_SETUP_WORKSPACE": setup})
	copyFixtureFile(t, filepath.Join(cfg.Root, "service.toml"), filepath.Join(fixture.configRoot, "service.toml"), 0o600)
	output, err := fixture.execute(map[string]string{
		"MINOS_FORGE": facts.Forge, "MINOS_OWNER": facts.Owner,
		"MINOS_REPO_NAME": facts.Repo, "MINOS_PR": facts.PR,
		"MINOS_HEAD_SHA": facts.HeadSHA, "MINOS_TARGET_SHA": facts.BaseSHA,
	})
	exit, ok := err.(*exec.ExitError)
	if !ok || exit.ExitCode() != 19 {
		t.Fatalf("setup successor exit = %v, want 19\n%s", err, output)
	}
	if recorded, err := os.ReadFile(calls); !os.IsNotExist(err) {
		t.Fatalf("setup death wrote a forge command: %q (%v)", recorded, err)
	}
	if posts := state.statusPostFacts(); len(posts) != 1 {
		t.Fatalf("status posts = %#v, want only predecessor continuation", posts)
	}
	priority, err := currentContinuationPriority(t.Context(), cfg, facts, true)
	if err != nil {
		t.Fatal(err)
	}
	if priority != 0 {
		t.Errorf("setup-dead continuation successor priority = %d, want 0", priority)
	}
	fresh := Facts{Owner: facts.Owner, Repo: "fresh", PR: facts.PR}
	ordered := orderSweepCandidates([]sweepCandidate{{facts: fresh, priority: 1}, {facts: facts, priority: priority}}, nil)
	if ordered[0].facts != facts {
		t.Errorf("front of sweep queue = %s, want setup-dead successor %s", ordered[0].facts.RepoSlug(), facts.RepoSlug())
	}
}

func TestDeployedSetupFailureKeepsSweepPriority(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg, repo, facts := state.service(t)
	facts.HeadSHA = state.headSHA()
	state.setStatuses([]map[string]any{{
		"id": 9, "context": "Minos", "status": "error",
		"description": "Review incomplete: setup failed at workspace-setup",
		"target_url":  "https://forge.invalid/minos-e2e-owner/subject/pulls/1",
		"creator":     map[string]any{"login": "Minos"},
	}})
	snapshot, err := currentSnapshot(t.Context(), cfg, facts)
	if err != nil {
		t.Fatal(err)
	}
	admission := assessPullRequestAdmission(cfg, repo, snapshot)
	if admission.completedRun || admission.workInProgress || admission.dependencyDeferred {
		t.Fatalf("deployed setup failure changed admission: %#v", admission)
	}
	priority, err := currentContinuationPriority(t.Context(), cfg, facts, true)
	if err != nil || priority != 0 {
		t.Fatalf("deployed setup failure priority = %d, err=%v, want 0", priority, err)
	}
	fresh := Facts{Forge: facts.Forge, Owner: facts.Owner, Repo: "fresh", PR: facts.PR}
	ordered := orderSweepCandidates([]sweepCandidate{{facts: fresh, priority: 1}, {facts: facts, priority: priority}}, nil)
	if ordered[0].facts != facts {
		t.Fatalf("front of sweep queue = %s, want deployed setup failure %s", ordered[0].facts.RepoSlug(), facts.RepoSlug())
	}
}

// With the commit status off, the predecessor's unsettled summary record
// is what keeps a continuation whose successor died in setup at the head
// of the sweep, and no status is read for it.
func TestContinuationSuccessorSetupDeathKeepsSweepPriorityWithoutAStatus(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg, _, facts := state.service(t)
	facts.HeadSHA, facts.BaseSHA = state.headSHA(), state.targetSHA()
	adapter, err := newBehaviouralForge(cfg, facts.Forge)
	if err != nil {
		t.Fatal(err)
	}
	guard := forge.Guard{Repository: forge.Repository{Owner: facts.Owner, Name: facts.Repo}, PullRequest: 1,
		HeadSHA: facts.HeadSHA, TargetSHA: facts.BaseSHA}
	for _, test := range []struct {
		state product.SummaryState
		want  int
	}{
		{product.SummaryReviewing, 0},
		{product.SummaryIncomplete, 0},
		{product.SummaryStopped, 1},
		{product.SummaryClean, 1},
	} {
		result, err := writeSummary(t.Context(), adapter, guard, test.state, "Summary.")
		if err != nil || result.Outcome != forge.WriteApplied {
			t.Fatalf("write %s summary = %#v, %v", test.state, result, err)
		}
		priority, err := currentContinuationPriority(t.Context(), cfg, facts, false)
		if err != nil || priority != test.want {
			t.Fatalf("priority under a %s summary = %d, %v, want %d", test.state, priority, err, test.want)
		}
	}
	if reads := state.statusReadFacts(); len(reads) != 0 {
		t.Fatalf("status reads with the setting off = %v", reads)
	}
}
