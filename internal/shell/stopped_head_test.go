package shell

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/BFJ-Concerns/Minos/internal/forge"
	"github.com/BFJ-Concerns/Minos/internal/product"
)

// stallHere writes a handoff whose successor got no further than its
// predecessor, and returns the run directory it names.
func (j *commandJourney) stallHere(t *testing.T) string {
	t.Helper()
	facts := j.facts
	facts.HeadSHA = j.state.guard().HeadSHA
	progress := handoffProgress{Stage: "review", Head: facts.HeadSHA}
	runDir, _ := writeProgressHandoff(t, j.cfg, facts, progress, &progress)
	return runDir
}

func (j *commandJourney) summaryRecord(t *testing.T) product.SummaryRecord {
	t.Helper()
	guard := j.state.guard()
	snapshot, err := j.adapter.Snapshot(t.Context(), guard.Repository, guard.PullRequest)
	if err != nil {
		t.Fatal(err)
	}
	record, found := snapshot.SummaryRecord()
	if !found {
		t.Fatal("the pull request has no summary record")
	}
	return record
}

func (j *commandJourney) statusWrites() int {
	return len(slices.DeleteFunc(j.state.operationWrites(), func(write githubFixtureWrite) bool {
		return !strings.Contains(write.path, "/statuses/")
	}))
}

// A continuation that made no progress is stopped on the summary record,
// which holds the head with the commit status on as with it off, and a
// plain review command starts one run on it, given every outcome push
// inspection has but skipping the head, since nobody judged it; that run
// is stopped in its turn and the command answered.
func TestStalledContinuationStaysStopped(t *testing.T) {
	for _, commitStatus := range []bool{false, true} {
		t.Run(fmt.Sprintf("commit-status=%t", commitStatus), func(t *testing.T) {
			journey := newCommandJourney(t)
			journey.repo.Review.CommitStatus = commitStatus
			guard := journey.state.guard()
			stall := func() {
				t.Helper()
				journey.stallHere(t)
				if result := journey.reconcile(t); result.Decision != SpawnAttention {
					t.Fatalf("stalled continuation reconciliation = %#v", result)
				}
				if record := journey.summaryRecord(t); record.Head != guard.HeadSHA || record.State != product.SummaryStopped {
					t.Fatalf("summary record after the stop = %#v", record)
				}
				if _, err := os.Stat(handoffPath(journey.cfg.Runs.Dir, UnitName(journey.facts))); !os.IsNotExist(err) {
					t.Fatalf("the stop left its handoff: %v", err)
				}
			}
			held := func(launches int) {
				t.Helper()
				for range 2 {
					if result := journey.reconcile(t); result.DeferralReason != StoppedHeadReason || result.TerminalOutcome != product.Attention().Name() || len(journey.launches) != launches {
						t.Fatalf("reconciliation of the stopped head = %#v after %d launches, want %d", result, len(journey.launches), launches)
					}
				}
			}
			stall()
			held(0)
			if writes := journey.statusWrites(); (writes > 0) != commitStatus {
				t.Fatalf("the stop wrote %d statuses with the setting %t", writes, commitStatus)
			}
			journey.comment("maintainer", "@minos-review review")
			if result := journey.reconcile(t); result.Decision != SpawnStarted || len(journey.launches) != 1 {
				t.Fatalf("commanded reconciliation of the stopped head = %#v after %d launches", result, len(journey.launches))
			}
			if outcomes := journey.launchedOutcomes(t); outcomes != `["increment","full"]` {
				t.Fatalf("a review command on a head nobody judged gave the run %s", outcomes)
			}
			result, err := writeSummary(t.Context(), journey.adapter, guard, product.SummaryReviewing, "Summary.")
			if err != nil {
				t.Fatal(err)
			}
			githubApplied(t, result)
			stall()
			held(1)
		})
	}
}

// A stop that exits once its summary is confirmed is carried through by
// the next pass: the handoff goes, with the workspace it reserved marked
// terminal, and the status where the repository writes one, once. A review
// command then starts a run rather than being stopped on the old progress.
func TestInterruptedStopIsCarriedThroughAndAnsweredByAReviewCommand(t *testing.T) {
	for _, commitStatus := range []bool{false, true} {
		t.Run(fmt.Sprintf("commit-status=%t", commitStatus), func(t *testing.T) {
			journey := newCommandJourney(t)
			journey.repo.Review.CommitStatus = commitStatus
			guard := journey.state.guard()
			runDir := journey.stallHere(t)
			result, err := writeSummary(t.Context(), journey.adapter, guard, product.SummaryStopped, stoppedSummaryText)
			if err != nil {
				t.Fatal(err)
			}
			githubApplied(t, result)

			// The pull request's own run being live, the handoff is its.
			journey.live = true
			if result := journey.reconcile(t); result.DeferralReason != StoppedHeadReason {
				t.Fatalf("reconciliation beside a live run = %#v", result)
			}
			handoff := handoffPath(journey.cfg.Runs.Dir, UnitName(journey.facts))
			if _, err := os.Stat(handoff); err != nil {
				t.Fatalf("the handoff of a live run was consumed: %v", err)
			}
			journey.live = false

			for range 2 {
				if result := journey.reconcile(t); result.DeferralReason != StoppedHeadReason || len(journey.launches) != 0 {
					t.Fatalf("reconciliation of the interrupted stop = %#v after %d launches", result, len(journey.launches))
				}
			}
			if _, err := os.Stat(handoff); !os.IsNotExist(err) {
				t.Fatalf("the interrupted stop's handoff stayed: %v", err)
			}
			assertContainsFile(t, filepath.Join(runDir, "lead-complete"), "incomplete")
			want := 0
			if commitStatus {
				want = 1
			}
			if writes := journey.statusWrites(); writes != want {
				t.Fatalf("carrying the stop through wrote %d statuses, want %d", writes, want)
			}

			journey.comment("maintainer", "@minos-review review")
			if result := journey.reconcile(t); result.Decision != SpawnStarted || len(journey.launches) != 1 {
				t.Fatalf("commanded reconciliation after the interrupted stop = %#v after %d launches", result, len(journey.launches))
			}
		})
	}
}

// A stop whose attention status cannot be written still removes the
// in-flight marker and says so in the failure log; later passes try the
// status again, and a review command starts its run while the write keeps
// failing. A handoff the stop could not consume holds that run back, since
// it would hand the run the stalled progress to be stopped on again.
func TestStopsFailedStatusHoldsBackOnlyWhatItsHandoffDoes(t *testing.T) {
	journey := newCommandJourney(t)
	journey.cfg.Runs.FailureLog = filepath.Join(t.TempDir(), "failures.log")
	journey.repo.Markers.InFlight = &forge.Marker{Reaction: "eyes"}
	journey.state.refuseStatuses = true
	guard := journey.state.guard()
	githubApplied(t, journey.adapter.AddMarker(t.Context(), guard, *journey.repo.Markers.InFlight))
	failures := func() int {
		t.Helper()
		content, err := os.ReadFile(journey.cfg.Runs.FailureLog)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Count(string(content), "stage=stop-status")
	}

	journey.stallHere(t)
	if result := journey.reconcile(t); result.Decision != SpawnAttention {
		t.Fatalf("stop with the status refused = %#v", result)
	}
	journey.state.mu.Lock()
	reactions := len(journey.state.reactions)
	journey.state.mu.Unlock()
	if reactions != 0 {
		t.Fatalf("the stop left %d reactions, want the in-flight marker removed", reactions)
	}
	if got := failures(); got != 1 {
		t.Fatalf("the failure log says the status failed %d times, want 1", got)
	}
	if result := journey.reconcile(t); result.DeferralReason != StoppedHeadReason || len(journey.launches) != 0 {
		t.Fatalf("reconciliation of the stopped head = %#v", result)
	}
	if writes, got := journey.statusWrites(), failures(); writes != 2 || got != 2 {
		t.Fatalf("the next pass tried the status %d times and logged %d failures, want 2 of each", writes, got)
	}
	journey.comment("maintainer", "@minos-review review")
	if result := journey.reconcile(t); result.Decision != SpawnStarted || len(journey.launches) != 1 {
		t.Fatalf("commanded reconciliation with the status refused = %#v after %d launches", result, len(journey.launches))
	}

	// Stopped again, the next stop is interrupted before its handoff goes,
	// and the handoff cannot be removed.
	result, err := writeSummary(t.Context(), journey.adapter, guard, product.SummaryStopped, stoppedSummaryText)
	if err != nil {
		t.Fatal(err)
	}
	githubApplied(t, result)
	journey.stallHere(t)
	handoffs := filepath.Dir(handoffPath(journey.cfg.Runs.Dir, UnitName(journey.facts)))
	if err := os.Chmod(handoffs, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(handoffs, 0o700) })
	journey.comment("maintainer", "@minos-review review")
	if _, err := reconcilePullRequest(t.Context(), journey.cfg, journey.repo, journey.facts); err == nil || len(journey.launches) != 1 {
		t.Fatalf("a review command beside an unconsumed handoff gave error %v after %d launches, want it held", err, len(journey.launches))
	}
	if err := os.Chmod(handoffs, 0o700); err != nil {
		t.Fatal(err)
	}
	if result := journey.reconcile(t); result.Decision != SpawnStarted || len(journey.launches) != 2 {
		t.Fatalf("commanded reconciliation once the handoff could go = %#v after %d launches", result, len(journey.launches))
	}
}

// The walk for an earlier head takes no baseline from a clean status a
// shared commit carries for another pull request.
func TestForgeEarlierTakesNoBaselineFromAnotherPullRequestsStatus(t *testing.T) {
	f := newEarlierHeadFixture(t)
	first := f.commit("feature.txt", "one\n", "feature")
	f.status(first, "clean")
	f.state.mu.Lock()
	for _, status := range f.state.statusesByCommit[first] {
		if address, ok := status["target_url"].(string); ok && strings.HasSuffix(address, "/pulls/1") {
			status["target_url"] = strings.TrimSuffix(address, "/pulls/1") + "/pulls/2"
		}
	}
	f.state.mu.Unlock()
	if err := os.RemoveAll(filepath.Join(f.runsDir, ".reviewed")); err != nil {
		t.Fatal(err)
	}
	second := f.commit("feature.txt", "two\n", "extend the feature")
	if got := f.earlier(second); got.Head != "" || got.Outcome != "none" {
		t.Fatalf("another pull request's clean status supplied %#v", got)
	}
}

// Only admission stops a head: a run naming the state is refused, and the
// summary comment itself still says what it said before.
func TestForgeSummaryRefusesTheStoppedState(t *testing.T) {
	state := newForgejoFixtureState(t)
	configureForgeCommandFixture(t, state)
	text := filepath.Join(t.TempDir(), "summary.md")
	writeTestFile(t, text, "Reviewing.")
	if err := ForgeCommand(t.Context(), []string{"summary", state.headSHA(), state.targetSHA(), string(product.SummaryReviewing), text}, &bytes.Buffer{}); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, text, "Stopped.")
	if err := ForgeCommand(t.Context(), []string{"summary", state.headSHA(), state.targetSHA(), string(product.SummaryStopped), text}, &bytes.Buffer{}); err == nil {
		t.Fatal("a run wrote the stopped state")
	}
	cfg, _, facts := state.service(t)
	adapter, err := newBehaviouralForge(cfg, facts.Forge)
	if err != nil {
		t.Fatal(err)
	}
	comment, err := adapter.SummaryComment(t.Context(), forge.Repository{Owner: facts.Owner, Name: facts.Repo}, 1)
	if err != nil || comment == nil {
		t.Fatalf("summary comment = %#v, %v", comment, err)
	}
	record, _ := product.ParseSummary(comment.Body)
	if record.State != product.SummaryReviewing || !strings.Contains(comment.Body, "Reviewing.") || strings.Contains(comment.Body, "Stopped.") {
		t.Fatalf("the summary comment after the refusal reads %q", comment.Body)
	}
}

// With the commit status off, a continuation whose summary record is
// unsettled is taken first by the sweep, ahead of an ordinary pull request
// that would otherwise come first by its lower number, when there is one
// run place.
func TestSweepTakesAContinuationFirstWithoutAStatus(t *testing.T) {
	ordinary := newForgejoFixtureState(t)
	cfg := writeSweepFixtureConfigWithKnobs(t, ordinary, "[review]\ncommit-status = false\n")
	continuing := newGitHubFixtureState(t)
	continuing.pullRequest["draft"] = false
	continuing.pullRequests = []map[string]any{continuing.pullRequest}
	continuing.statuses, continuing.reviews = nil, nil
	service, err := os.ReadFile(filepath.Join(cfg.Root, "service.toml"))
	if err != nil {
		t.Fatal(err)
	}
	body := strings.Replace(string(service), "[runs]\n", fmt.Sprintf(`[forges.github]
bot-login = %q
adaptation = %q
api-base = %q
credential-file = %q
webhook-secret-file = %q
[runs]
max-concurrent = 1
`, githubFixtureBotLogin, continuing.adaptationPath, continuing.server.URL, continuing.credentialPath, continuing.credentialPath), 1)
	writeTestFile(t, filepath.Join(cfg.Root, "service.toml"), body)
	writeRepoConfig(t, cfg.Root, "widgets.toml", `forge = "github"
owner = "acme"
repo = "widgets"
[adaptation]
run-body = "/opt/minos/run-body/run-body"
[review]
commit-status = false
`)
	cfg.Forges["github"] = ForgeConfig{BotLogin: githubFixtureBotLogin, Adaptation: continuing.adaptationPath, APIBase: continuing.server.URL, CredentialFile: continuing.credentialPath}
	adapter, err := newBehaviouralForge(cfg, "github")
	if err != nil {
		t.Fatal(err)
	}
	if result, err := writeSummary(t.Context(), adapter, continuing.guard(), product.SummaryReviewing, "Reviewing."); err != nil || result.Outcome != forge.WriteApplied {
		t.Fatalf("seed the continuation's summary: %#v, %v", result, err)
	}

	var launched []string
	original := commandCombinedOutput
	t.Cleanup(func() { commandCombinedOutput = original })
	commandCombinedOutput = func(_ context.Context, name string, args ...string) ([]byte, error) {
		switch {
		case name == "systemd-run":
			if index := slices.Index(args, "--unit"); index >= 0 && index+1 < len(args) {
				launched = append(launched, args[index+1])
			}
		case name == "systemctl" && slices.Contains(args, "list-units"):
			var live strings.Builder
			for _, unit := range launched {
				fmt.Fprintf(&live, "%s.service loaded active running Minos run\n", strings.TrimSuffix(unit, ".service"))
			}
			return []byte(live.String()), nil
		}
		return nil, nil
	}
	if err := SweepCommand(t.Context(), []string{"-config", cfg.Root}); err != nil {
		t.Fatal(err)
	}
	want := UnitName(Facts{Forge: "github", Owner: "acme", Repo: "widgets", PR: "7"})
	if len(launched) != 1 || strings.TrimSuffix(launched[0], ".service") != want {
		t.Fatalf("the sweep launched %v, want the continuation %s alone", launched, want)
	}
	continuing.mu.Lock()
	reads := continuing.statusReads
	continuing.mu.Unlock()
	if reads != 0 || len(ordinary.statusReadFacts()) != 0 {
		t.Fatalf("statuses were read with the setting off")
	}
}

// A head is judged where a terminal Minos result names it, a status newer
// than an unfinished summary included; a stop on the record judges
// nothing, whatever status it wrote beside it, unless the record's last
// finished head or a Minos review names the head.
func TestHeadJudgedSetsAStopApart(t *testing.T) {
	head, earlier, target := strings.Repeat("a", 40), strings.Repeat("b", 40), strings.Repeat("c", 40)
	stoppedStatus := []terminalResult{{Token: "status:1", Head: head}}
	for _, test := range []struct {
		name    string
		record  product.SummaryRecord
		results []terminalResult
		want    bool
	}{
		{"finished", product.SummaryRecord{Head: head, State: product.SummaryClean}, []terminalResult{{Token: "summary:" + head, Head: head}}, true},
		{"stopped unjudged", product.SummaryRecord{Head: head, State: product.SummaryStopped, FinishedHead: earlier, FinishedState: product.SummaryClean}, stoppedStatus, false},
		{"stopped after a judgement", product.SummaryRecord{Head: head, State: product.SummaryStopped, FinishedHead: head, FinishedState: product.SummaryChangesRequested}, stoppedStatus, true},
		{"record of another head", product.SummaryRecord{Head: earlier, State: product.SummaryClean}, stoppedStatus, true},
		{"status after an unfinished record", product.SummaryRecord{Head: head, State: product.SummaryReviewing}, stoppedStatus, true},
		{"unfinished with nothing on the head", product.SummaryRecord{Head: head, State: product.SummaryIncomplete}, nil, false},
		{"stopped after a review", product.SummaryRecord{Head: head, State: product.SummaryStopped}, []terminalResult{{Token: "review:4", Head: head}}, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			test.record.Target = target
			body, err := product.ComposeSummary(test.record, "Summary.")
			if err != nil {
				t.Fatal(err)
			}
			snapshot := forge.Snapshot{HeadSHA: head, Summary: &forge.SummaryComment{Body: body}}
			if got := headJudged(snapshot, test.results); got != test.want {
				t.Fatalf("headJudged = %t, want %t", got, test.want)
			}
		})
	}
}

func (j *commandJourney) summaryBody(t *testing.T) string {
	t.Helper()
	comment, err := j.adapter.SummaryComment(t.Context(), j.state.guard().Repository, j.state.guard().PullRequest)
	if err != nil || comment == nil {
		t.Fatalf("summary comment = %#v, %v", comment, err)
	}
	return comment.Body
}

// The stopped comment is composed as a run's write is: it names its head
// and target, keeps the walkthrough kept for the pull request, and gives
// the review command as it has to be written. Where the composer cannot
// be run, the stop still says the head was stopped in plain words.
func TestStoppedCommentIsComposedAsARunsWriteIs(t *testing.T) {
	t.Run("composed", func(t *testing.T) {
		journey := newCommandJourney(t)
		journey.repo.Review.CommitStatus = false
		shipped, _, _ := shippedSummaryComposer(t)
		env, err := os.ReadFile(filepath.Join(shipped.Root, "run-body.env"))
		if err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, filepath.Join(journey.cfg.Root, "run-body.env"), string(env))
		scripts, err := filepath.Abs(filepath.Join("..", "..", "scripts", "run-body"))
		if err != nil {
			t.Fatal(err)
		}
		journey.repo.Adaptation.RunBody = filepath.Join(scripts, "run-body")
		journey.repo.Walkthrough.Enabled = true
		guard := journey.state.guard()
		described := strings.Repeat("c", 40)
		writeTestFile(t, walkthroughRecordPath(journey.cfg, journey.repo.Forge, guard), `{
  "kind": "minos-walkthrough-v1",
  "head": "`+described+`",
  "target": "`+guard.TargetSHA+`",
  "reviewBase": "`+guard.TargetSHA+`",
  "overview": "The parser learns to read empty tokens.",
  "groups": [{ "title": "Parsing", "summary": "Empty tokens are kept.", "files": ["parser.go"] }],
  "diagrams": [],
  "models": { "walkthrough": "claude-opus-5-5" }
}`)
		result, err := writeSummary(t.Context(), journey.adapter, guard, product.SummaryClean, "Review finished.")
		if err != nil {
			t.Fatal(err)
		}
		githubApplied(t, result)
		journey.comment("maintainer", "@minos-review review")
		if result := journey.reconcile(t); result.Decision != SpawnStarted {
			t.Fatalf("commanded review reconciliation = %#v", result)
		}
		result, err = writeSummary(t.Context(), journey.adapter, guard, product.SummaryReviewing, "Reviewing again.")
		if err != nil {
			t.Fatal(err)
		}
		githubApplied(t, result)
		journey.stallHere(t)
		if result := journey.reconcile(t); result.Decision != SpawnAttention {
			t.Fatalf("stalled continuation reconciliation = %#v", result)
		}
		body := journey.summaryBody(t)
		for _, want := range []string{
			"**Review stopped.**",
			"The continuation made no progress beyond the previous run.",
			fmt.Sprintf("Head `%s` against target `%s`.", guard.HeadSHA[:7], guard.TargetSHA[:7]),
			"comments `@" + githubFixtureAppSlug + " review` as the first line of a comment",
			"### Walkthrough of `ccccccc`",
		} {
			if !strings.Contains(body, want) {
				t.Fatalf("stopped comment %q lacks %q", body, want)
			}
		}
		if strings.Contains(body, "has not been judged") {
			t.Fatalf("stopped comment denies the head's verdict: %q", body)
		}
		if record, _ := product.ParseSummary(body); record.State != product.SummaryStopped ||
			record.FinishedHead != guard.HeadSHA || record.FinishedState != product.SummaryClean {
			t.Fatalf("stopped comment's record = %#v", record)
		}
	})
	t.Run("without the composer", func(t *testing.T) {
		journey := newCommandJourney(t)
		journey.repo.Review.CommitStatus = false
		journey.stallHere(t)
		if result := journey.reconcile(t); result.Decision != SpawnAttention {
			t.Fatalf("stalled continuation reconciliation = %#v", result)
		}
		want := "Review stopped. The continuation made no progress beyond the previous run."
		if body := journey.summaryBody(t); !strings.Contains(body, want) || strings.Contains(body, "has not been judged") {
			t.Fatalf("stopped comment without its composer reads %q", body)
		}
	})
}
