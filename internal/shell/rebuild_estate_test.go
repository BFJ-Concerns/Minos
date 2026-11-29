package shell

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/forge"
)

// fixtureStatusDetailsURL mirrors the Details link guarded-set-status writes
// when Minos has left no review on the head: the pull request's web URL.
func fixtureStatusDetailsURL(apiBase string, facts Facts) string {
	webBase := strings.TrimSuffix(strings.TrimSuffix(apiBase, "/"), "/api/v1")
	return fmt.Sprintf("%s/%s/%s/pulls/%s", webBase, facts.Owner, facts.Repo, facts.PR)
}

func TestRebuildEstateAdmissionBootstrapsGroundedLead(t *testing.T) {
	codeRepository, head := createGitRepository(t, "code.txt", "estate reviewed head\n")
	secondaryRepository := createGitRepositoryAtHead(t, "README.md", "# Estate commission\n\nDistinctive grounding value: cinnabar-orbit-719.\n")
	state := newForgejoFixtureState(t)
	state.changePullRequest(func(pullRequest map[string]any) {
		pullRequest["head"].(map[string]any)["sha"] = head
		pullRequest["base"].(map[string]any)["sha"] = head
	})
	state.setRepositoryCloneURL(codeRepository)
	state.setSecondaryCloneURL(secondaryRepository)

	cfg, repo, facts := state.service(t)
	runBody, err := filepath.Abs(filepath.Join("..", "..", "scripts", "run-body", "run-body"))
	if err != nil {
		t.Fatal(err)
	}
	repo.Adaptation.RunBody = runBody
	repo.GuidanceSources = []GuidanceSource{{Repository: "minos-e2e-owner/subject-plans", Path: "README.md"}}
	record := writeEstateRunBodyConfig(t, cfg.Root)
	writeServiceConfig(t, cfg)

	t.Setenv("MINOS_CONFIG", cfg.Root)
	t.Setenv("MINOS_FORGE", facts.Forge)
	t.Setenv("MINOS_OWNER", facts.Owner)
	t.Setenv("MINOS_REPO_NAME", facts.Repo)
	t.Setenv("MINOS_PR", facts.PR)
	t.Setenv("MINOS_MARKERS", defaultMarkersJSON)
	for attempt := 1; attempt <= 2; attempt++ {
		if err := ForgeCommand(t.Context(), []string{"claim"}, &strings.Builder{}); err != nil {
			t.Fatalf("claim attempt %d: %v", attempt, err)
		}
	}
	state.mu.Lock()
	reviewRequestWrites := state.reviewRequestWrites
	obsoleteAssignmentWrites := state.obsoleteAssignmentWrites
	reactionWrites := state.reactionWrites
	requestedReviewers := append([]string(nil), state.requestedReviewers...)
	reactions := append([]string(nil), state.reactions...)
	state.mu.Unlock()
	if reviewRequestWrites != 1 || obsoleteAssignmentWrites != 0 || reactionWrites != 1 ||
		!slices.Equal(requestedReviewers, []string{"Minos"}) || !slices.Contains(reactions, "eyes") {
		t.Fatalf("claim facts = review request:%d assignee:%d reaction:%d requested:%v reactions:%v",
			reviewRequestWrites, obsoleteAssignmentWrites, reactionWrites, requestedReviewers, reactions)
	}

	original := commandCombinedOutput
	t.Cleanup(func() { commandCombinedOutput = original })
	var activeUnit string
	var starts [][]string
	commandCombinedOutput = func(_ context.Context, name string, args ...string) ([]byte, error) {
		switch name {
		case "systemctl":
			if activeUnit == "" {
				return nil, nil
			}
			return []byte(activeUnit + " loaded active running Minos lead\n"), nil
		case "systemd-run":
			unitAt := slices.Index(args, "--unit")
			if unitAt < 0 || unitAt+1 >= len(args) {
				t.Fatalf("systemd-run arguments omit unit: %v", args)
			}
			activeUnit = args[unitAt+1]
			starts = append(starts, append([]string(nil), args...))
			return nil, nil
		default:
			t.Fatalf("unexpected command %q", name)
			return nil, nil
		}
	}

	result, err := reconcilePullRequest(t.Context(), cfg, repo, facts)
	if err != nil {
		t.Fatal(err)
	}
	if result.Decision != "started" || len(starts) != 1 {
		t.Fatalf("first admission = %q, starts = %d; want one start", result, len(starts))
	}
	firstEnvironment := systemdEnvironment(t, starts[0])
	runRecordedBody(t, runBody, firstEnvironment)
	assertContainsFile(t, filepath.Join(firstEnvironment["MINOS_RUN_DIR"], "lead-complete"), "clean")

	workspace := firstEnvironment["MINOS_WORKSPACE"]
	orientationPath := firstEnvironment["MINOS_ORIENTATION"]
	if got := gitOutput(t, workspace, "rev-parse", "HEAD"); got != head {
		t.Fatalf("workspace head = %q, want admitted head %q", got, head)
	}
	orientation := readOrientation(t, orientationPath)
	if orientation.Repository != workspace || orientation.Head != head || len(orientation.Guidance) != 1 {
		t.Fatalf("orientation = %+v, want admitted workspace, head and one configured guidance source", orientation)
	}
	guidance := orientation.Guidance[0]
	if guidance.Origin != "configured" || guidance.Source.Repository != "minos-e2e-owner/subject-plans" ||
		guidance.Location != filepath.Join(firstEnvironment["MINOS_RUN_DIR"], "guidance", "minos-e2e-owner", "subject-plans", "README.md") {
		t.Fatalf("orientation guidance = %+v, want the configured secondary README cloned beside the workspace", guidance)
	}
	assertContainsFile(t, guidance.Location, "cinnabar-orbit-719")
	assertContainsFile(t, record+".grounding", "cinnabar-orbit-719")
	assertContainsFile(t, record+".acceptance", `"hasCompletedOnboarding":true`)
	assertContainsFile(t, record+".acceptance", `"bypassPermissionsModeAccepted":true`)
	assertContainsFile(t, record+".auth", "claude-auth-present")
	assertContainsFile(t, record+".auth", "codex-auth-present")
	assertContainsFile(t, record+".argv", "Read every guidance entry it lists")
	runHome := filepath.Join(firstEnvironment["MINOS_RUN_DIR"], "home")
	for _, value := range []string{
		"HOME=" + runHome,
		"CLAUDE_CONFIG_DIR=" + filepath.Join(runHome, ".claude"),
		"CODEX_HOME=" + filepath.Join(runHome, ".codex"),
	} {
		assertContainsFile(t, record+".env", value)
	}
	assertContainsFile(t, record+".argv", "claude-opus-5-5")

	state.changePullRequest(func(pullRequest map[string]any) { pullRequest["number"] = float64(2) })
	secondFacts := facts
	secondFacts.PR = "2"
	result, err = reconcilePullRequest(t.Context(), cfg, repo, secondFacts)
	if err != nil {
		t.Fatal(err)
	}
	if result.Decision != "suppressed" || len(starts) != 1 {
		t.Fatalf("second admission while active = %q, starts = %d; want suppression", result, len(starts))
	}
	activeUnit = ""
	result, err = reconcilePullRequest(t.Context(), cfg, repo, secondFacts)
	if err != nil {
		t.Fatal(err)
	}
	if result.Decision != "started" || len(starts) != 2 || !strings.Contains(activeUnit, "pr2") {
		t.Fatalf("second admission after release = %q, active = %q, starts = %d", result, activeUnit, len(starts))
	}
}

func TestRebuildEstateStopsNonCleanLead(t *testing.T) {
	runBody, record, environment := startEstateRunBody(t)
	environment["MINOS_TEST_NON_CLEAN_FINISH"] = "1"
	environment["MINOS_LEAD_SILENCE_TIMEOUT"] = "1"
	environment["MINOS_FAILURE_LOG"] = filepath.Join(environment["MINOS_RUN_DIR"], "failures.log")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, runBody)
	cmd.Env = environmentWithOverrides(environment)
	output, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("non-clean run body reached the outer timeout: %v\n%s", ctx.Err(), output)
	}
	// An incomplete verdict leaves the head eligible, so the unit must not
	// succeed: exit 75 keeps its OnSuccess= hook from re-claiming the head.
	if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 75 {
		t.Fatalf("non-clean run body exit = %v, want 75 (head not spent)\n%s", err, output)
	}
	if !strings.Contains(string(output), "stays eligible") {
		t.Fatalf("a non-spent head exits without saying so:\n%s", output)
	}

	assertContainsFile(t, filepath.Join(environment["MINOS_RUN_DIR"], "lead-complete"), "non-clean")
	assertContainsFile(t, environment["MINOS_FAILURE_LOG"], "stage=review cause=verdict-incomplete")
	assertContainsFile(t, record+".terminal", `"state":"done"`)
	assertContainsFile(t, record+".calls", "stop abcdef12")
	attemptsData, err := os.ReadFile(record + ".attempts")
	if err != nil {
		t.Fatal(err)
	}
	attempts, err := strconv.Atoi(strings.TrimSpace(string(attemptsData)))
	if err != nil {
		t.Fatal(err)
	}
	if attempts != 1 {
		t.Fatalf("agent terminal observations = %d, want one before stopping the non-clean lead", attempts)
	}
}

func TestRebuildEstateSupervisesTerminalLeadWithoutCompletionMarker(t *testing.T) {
	runBody, record, environment := startEstateRunBody(t)
	environment["MINOS_TEST_UNMARKED_FINISH"] = "1"
	environment["MINOS_LEAD_SILENCE_TIMEOUT"] = "2"
	environment["MINOS_LEAD_POLL_SECONDS"] = "0.1"
	environment["MINOS_FAILURE_LOG"] = filepath.Join(environment["MINOS_RUN_DIR"], "failures.log")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, runBody)
	cmd.Env = environmentWithOverrides(environment)
	output, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("unmarked run body reached the outer timeout instead of its supervision timeout: %v\n%s", ctx.Err(), output)
	}
	if err == nil {
		t.Fatalf("unmarked terminal lead succeeded without a completion marker\n%s", output)
	}

	if _, statErr := os.Stat(filepath.Join(environment["MINOS_RUN_DIR"], "lead-complete")); !os.IsNotExist(statErr) {
		t.Fatalf("unmarked terminal lead wrote a completion marker or stat failed: %v", statErr)
	}
	assertContainsFile(t, environment["MINOS_FAILURE_LOG"], "stage=lead-supervision cause=claude lead produced no run activity for 2 seconds (last state: unknown)")
	assertContainsFile(t, record+".terminal", `"state":"done"`)
	assertContainsFile(t, record+".calls", "stop abcdef12")
}

func startEstateRunBody(t *testing.T) (string, string, map[string]string) {
	t.Helper()
	codeRepository, head := createGitRepository(t, "AGENTS.md", "NON_CLEAN_TERMINAL_SENTINEL_719\n")
	secondaryRepository := createGitRepositoryAtHead(t, "README.md", "# Estate commission\n")
	state := newForgejoFixtureState(t)
	state.changePullRequest(func(pullRequest map[string]any) {
		pullRequest["head"].(map[string]any)["sha"] = head
		pullRequest["base"].(map[string]any)["sha"] = head
	})
	state.setRepositoryCloneURL(codeRepository)
	state.setSecondaryCloneURL(secondaryRepository)

	cfg, repo, facts := state.service(t)
	runBody, err := filepath.Abs(filepath.Join("..", "..", "scripts", "run-body", "run-body"))
	if err != nil {
		t.Fatal(err)
	}
	repo.Adaptation.RunBody = runBody
	repo.GuidanceSources = []GuidanceSource{{Repository: "minos-e2e-owner/subject-plans", Path: "README.md"}}
	record := writeEstateRunBodyConfig(t, cfg.Root)
	writeServiceConfig(t, cfg)

	original := commandCombinedOutput
	t.Cleanup(func() { commandCombinedOutput = original })
	var startArguments []string
	commandCombinedOutput = func(_ context.Context, name string, arguments ...string) ([]byte, error) {
		switch name {
		case "systemctl":
			return nil, nil
		case "systemd-run":
			startArguments = append([]string(nil), arguments...)
			return nil, nil
		default:
			t.Fatalf("unexpected command %q", name)
			return nil, nil
		}
	}

	result, err := reconcilePullRequest(t.Context(), cfg, repo, facts)
	if err != nil {
		t.Fatal(err)
	}
	if result.Decision != "started" || len(startArguments) == 0 {
		t.Fatalf("admission = %q, systemd arguments = %v; want recorded start", result, startArguments)
	}
	return runBody, record, systemdEnvironment(t, startArguments)
}

func TestRebuildEstateBootstrapRefusesHeadMoveBeforeLeadLaunch(t *testing.T) {
	codeRepository, admittedHead := createGitRepository(t, "code.txt", "admitted head\n")
	if err := os.WriteFile(filepath.Join(codeRepository, "code.txt"), []byte("moved head\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, codeRepository, "add", "code.txt")
	runGit(t, codeRepository, "commit", "-m", "move fixture head")
	movedHead := gitOutput(t, codeRepository, "rev-parse", "HEAD")

	state := newForgejoFixtureState(t)
	state.changePullRequest(func(pullRequest map[string]any) {
		pullRequest["head"].(map[string]any)["sha"] = admittedHead
	})
	state.setRepositoryCloneURL(codeRepository)
	cfg, repo, facts := state.service(t)
	runBody, err := filepath.Abs(filepath.Join("..", "..", "scripts", "run-body", "run-body"))
	if err != nil {
		t.Fatal(err)
	}
	repo.Adaptation.RunBody = runBody
	record := writeEstateRunBodyConfig(t, cfg.Root)
	writeServiceConfig(t, cfg)

	original := commandCombinedOutput
	t.Cleanup(func() { commandCombinedOutput = original })
	var startArguments []string
	commandCombinedOutput = func(_ context.Context, name string, arguments ...string) ([]byte, error) {
		switch name {
		case "systemctl":
			return nil, nil
		case "systemd-run":
			startArguments = append([]string(nil), arguments...)
			return nil, nil
		default:
			t.Fatalf("unexpected command %q", name)
			return nil, nil
		}
	}
	result, err := reconcilePullRequest(t.Context(), cfg, repo, facts)
	if err != nil {
		t.Fatal(err)
	}
	if result.Decision != "started" || len(startArguments) == 0 {
		t.Fatalf("admission = %q, systemd arguments = %v; want recorded start", result, startArguments)
	}

	state.changePullRequest(func(pullRequest map[string]any) {
		pullRequest["head"].(map[string]any)["sha"] = movedHead
	})
	environment := systemdEnvironment(t, startArguments)
	cmd := exec.Command(runBody)
	cmd.Env = environmentWithOverrides(environment)
	output, err := cmd.CombinedOutput()
	if err == nil {
		t.Fatalf("run body accepted moved head:\n%s", output)
	}
	want := fmt.Sprintf("head moved from %s to %s", admittedHead, movedHead)
	if !strings.Contains(string(output), want) {
		t.Fatalf("run body failure = %q, want %q", output, want)
	}
	if _, err := os.Stat(record + ".argv"); !os.IsNotExist(err) {
		t.Fatalf("lead recorder was invoked after moved head: %v", err)
	}
	if _, err := os.Stat(environment["MINOS_WORKSPACE"]); !os.IsNotExist(err) {
		t.Fatalf("workspace exists after moved-head refusal: %v", err)
	}
}

func TestRebuildEstateIncompleteStatusBindsTheHeadNotTheTarget(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg, _, facts := state.service(t)
	writeServiceConfig(t, cfg)
	t.Setenv("MINOS_CONFIG", cfg.Root)
	t.Setenv("MINOS_COMMIT_STATUS", "true")
	t.Setenv("MINOS_FORGE", facts.Forge)
	t.Setenv("MINOS_OWNER", facts.Owner)
	t.Setenv("MINOS_REPO_NAME", facts.Repo)
	t.Setenv("MINOS_PR", facts.PR)

	head := state.headSHA()
	target := state.targetSHA()
	var stdout strings.Builder
	if err := ForgeCommand(t.Context(), []string{"status", head, target, "incomplete"}, &stdout); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(stdout.String(), `"outcome":"applied"`) {
		t.Fatalf("incomplete status output = %q, want applied", stdout.String())
	}

	state.mu.Lock()
	writes := state.statusWrites
	if len(state.statuses) == 0 {
		state.mu.Unlock()
		t.Fatal("incomplete status write was not recorded")
	}
	written := make(map[string]any, len(state.statuses[0]))
	for key, value := range state.statuses[0] {
		written[key] = value
	}
	state.mu.Unlock()
	if writes != 1 || written["state"] != "error" || written["context"] != "Minos" ||
		written["description"] != "Review incomplete" ||
		written["target_url"] != fixtureStatusDetailsURL(cfg.Forges[facts.Forge].APIBase, facts) {
		t.Fatalf("incomplete status writes = %d, payload = %#v", writes, written)
	}
	creator, ok := written["creator"].(map[string]any)
	if !ok || creator["login"] != "Minos" {
		t.Fatalf("incomplete status creator = %#v, want Minos", written["creator"])
	}

	// A status is a head-bound statement: a pinned target the branch has
	// since left behind still publishes, so a mid-run target push cannot end
	// the round — and the target is no part of the status, so the write
	// converges on the one already there.
	stdout.Reset()
	if err := ForgeCommand(t.Context(), []string{"status", head, target + "-stale", "incomplete"}, &stdout); err != nil {
		t.Fatalf("pinned-target status after target moved: %v\n%s", err, stdout.String())
	}
	if !strings.Contains(stdout.String(), `"outcome":"applied"`) {
		t.Fatalf("pinned-target status output = %q, want applied", stdout.String())
	}
	state.mu.Lock()
	writesAfterMove := state.statusWrites
	state.mu.Unlock()
	if writesAfterMove != 1 {
		t.Fatalf("status write count after the target moved = %d, want the one write", writesAfterMove)
	}
}

// earlierHeadFixture is a pull request with real commits behind it: a clone
// with a target branch and a topic branch, and a forge whose pull-request
// head follows the topic.
type earlierHeadFixture struct {
	t         *testing.T
	state     *forgejoFixtureState
	workspace string
	runsDir   string
}

func newEarlierHeadFixture(t *testing.T) *earlierHeadFixture {
	t.Helper()
	state := newForgejoFixtureState(t)
	cfg, _, facts := state.service(t)
	writeServiceConfig(t, cfg)
	workspace := t.TempDir()
	runGit(t, workspace, "init", "--quiet", "--initial-branch=main")
	runGit(t, workspace, "config", "user.name", "Author")
	runGit(t, workspace, "config", "user.email", "author@example.invalid")
	runGit(t, workspace, "config", "commit.gpgsign", "false")
	f := &earlierHeadFixture{t: t, state: state, workspace: workspace, runsDir: cfg.Runs.Dir}
	f.commit("base.txt", "base\n", "base")
	runGit(t, workspace, "checkout", "--quiet", "-b", "topic")
	t.Setenv("MINOS_CONFIG", cfg.Root)
	t.Setenv("MINOS_COMMIT_STATUS", "true")
	t.Setenv("MINOS_FORGE", facts.Forge)
	t.Setenv("MINOS_PR", facts.PR)
	t.Setenv("MINOS_OWNER", facts.Owner)
	t.Setenv("MINOS_REPO_NAME", facts.Repo)
	t.Setenv("MINOS_WORKSPACE", workspace)
	t.Setenv("MINOS_RUN_DIR", t.TempDir())
	return f
}

// commit writes one file on the checked-out branch, commits it, and makes
// the result the pull request's head.
func (f *earlierHeadFixture) commit(name, content, message string) string {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.workspace, name), []byte(content), 0o644); err != nil {
		f.t.Fatal(err)
	}
	runGit(f.t, f.workspace, "add", name)
	runGit(f.t, f.workspace, "commit", "--quiet", "-m", message)
	return f.follow()
}

func (f *earlierHeadFixture) follow() string {
	f.t.Helper()
	head := gitOutput(f.t, f.workspace, "rev-parse", "HEAD")
	f.state.changePullRequest(func(pullRequest map[string]any) { pullRequest["head"].(map[string]any)["sha"] = head })
	return head
}

func (f *earlierHeadFixture) target() string {
	f.t.Helper()
	return gitOutput(f.t, f.workspace, "rev-parse", "main")
}

func (f *earlierHeadFixture) finish(head, outcome string) {
	f.t.Helper()
	if err := ForgeCommand(f.t.Context(), []string{"status", head, f.target(), outcome}, &strings.Builder{}); err != nil {
		f.t.Fatalf("status %s: %v", outcome, err)
	}
}

func (f *earlierHeadFixture) earlier(head string) earlierHead {
	f.t.Helper()
	var stdout strings.Builder
	if err := ForgeCommand(f.t.Context(), []string{"earlier", head, f.target()}, &stdout); err != nil {
		f.t.Fatalf("earlier: %v\n%s", err, stdout.String())
	}
	var answer earlierHead
	if err := json.Unmarshal([]byte(stdout.String()), &answer); err != nil {
		f.t.Fatalf("earlier answer %q: %v", stdout.String(), err)
	}
	return answer
}

func TestForgeEarlierRecognisesAReviewedChangeAcrossARebase(t *testing.T) {
	f := newEarlierHeadFixture(t)
	first := f.commit("feature.txt", "one\n", "feature")
	if got := f.earlier(first); got.Head != "" || got.Outcome != "none" {
		t.Fatalf("a first head has an earlier head: %#v", got)
	}
	f.finish(first, "clean")

	// The target moves in a file the pull request does not touch, and the
	// author rebases onto it with a reworded commit: new commits, same files.
	runGit(t, f.workspace, "checkout", "--quiet", "main")
	f.commit("elsewhere.txt", "target work\n", "target moves")
	runGit(t, f.workspace, "checkout", "--quiet", "topic")
	runGit(t, f.workspace, "rebase", "--quiet", "main")
	runGit(t, f.workspace, "commit", "--quiet", "--amend", "-m", "feature, reworded")
	rebased := f.follow()
	if rebased == first {
		t.Fatal("the rebase left the head where it was")
	}
	got := f.earlier(rebased)
	if got.Head != first || got.Outcome != "clean" || got.Ancestor || got.ChangedPaths == nil || len(got.ChangedPaths) != 0 {
		t.Fatalf("a rebase that left the files alone reads %#v", got)
	}

	// A real change on top is named by path, and the earlier head is still
	// the one a run finished on, not the rebased head nobody finished.
	second := f.commit("feature.txt", "one\ntwo\n", "extend the feature")
	got = f.earlier(second)
	if got.Head != first || !reflect.DeepEqual(got.ChangedPaths, []string{"feature.txt"}) {
		t.Fatalf("a changed file reads %#v", got)
	}
	f.finish(second, "attention")
	third := f.commit("added.txt", "new\n", "add a file")
	got = f.earlier(third)
	if got.Head != second || got.Outcome != "attention" || !got.Ancestor || !reflect.DeepEqual(got.ChangedPaths, []string{"added.txt"}) {
		t.Fatalf("an added file after a finished head reads %#v", got)
	}

	// A file the author takes back out of the pull request is a change too,
	// though the new head's diff no longer names it.
	f.finish(third, "clean")
	runGit(t, f.workspace, "rm", "--quiet", "added.txt")
	runGit(t, f.workspace, "commit", "--quiet", "-m", "drop the added file")
	fourth := f.follow()
	got = f.earlier(fourth)
	if got.Head != third || !reflect.DeepEqual(got.ChangedPaths, []string{"added.txt"}) {
		t.Fatalf("a file dropped from the pull request reads %#v", got)
	}
}

// sharedLines is a file both the target and the pull request change, long
// enough that a change at its top and one at its foot share no context.
func sharedLines(top, foot string) string {
	return top + "\n2\n3\n4\n5\n6\n7\n8\n9\n10\n" + foot
}

// The target changing a file the pull request also changes moves the merge
// base under the author's change. A rebase or a merge of the target that
// carries the author's change over as it was is no change to that file;
// an edit of the author's own lines, or the same lines put elsewhere, is.
func TestForgeEarlierReadsAnAuthorsChangeCarriedOverATargetEditAsNoChange(t *testing.T) {
	f := newEarlierHeadFixture(t)
	runGit(t, f.workspace, "checkout", "--quiet", "main")
	f.commit("shared notes.txt", sharedLines("1", ""), "shared file")
	runGit(t, f.workspace, "checkout", "--quiet", "topic")
	runGit(t, f.workspace, "rebase", "--quiet", "main")
	f.commit("feature.txt", "one\n", "feature")
	first := f.commit("shared notes.txt", sharedLines("1", "author\n"), "author's line")
	f.finish(first, "clean")

	runGit(t, f.workspace, "checkout", "--quiet", "main")
	f.commit("shared notes.txt", sharedLines("target", ""), "target edits the shared file")
	runGit(t, f.workspace, "checkout", "--quiet", "topic")
	runGit(t, f.workspace, "rebase", "--quiet", "main")
	rebased := f.follow()
	got := f.earlier(rebased)
	if got.Head != first || got.Ancestor || got.ChangedPaths == nil || len(got.ChangedPaths) != 0 {
		t.Fatalf("a rebase over a target edit of a changed file reads %#v", got)
	}

	edited := f.commit("shared notes.txt", sharedLines("target", "author, revised\n"), "revise the author's line")
	if got := f.earlier(edited); got.Head != first || !reflect.DeepEqual(got.ChangedPaths, []string{"shared notes.txt"}) {
		t.Fatalf("an edit of the author's own line after a rebase reads %#v", got)
	}
	runGit(t, f.workspace, "reset", "--quiet", "--hard", rebased)
	moved := f.commit("shared notes.txt", "author\n"+sharedLines("target", ""), "move the author's line")
	if got := f.earlier(moved); got.Head != first || !reflect.DeepEqual(got.ChangedPaths, []string{"shared notes.txt"}) {
		t.Fatalf("the author's line put elsewhere reads %#v", got)
	}

	// A merge of the target keeps the earlier head in the history, and
	// with no record kept the change is read from that head in the clone.
	runGit(t, f.workspace, "reset", "--quiet", "--hard", rebased)
	f.follow()
	f.finish(rebased, "clean")
	runGit(t, f.workspace, "checkout", "--quiet", "main")
	f.commit("shared notes.txt", sharedLines("target again", ""), "target edits it again")
	runGit(t, f.workspace, "checkout", "--quiet", "topic")
	runGit(t, f.workspace, "merge", "--quiet", "--no-edit", "main")
	merged := f.follow()
	got = f.earlier(merged)
	if got.Head != rebased || !got.Ancestor || got.ChangedPaths == nil || len(got.ChangedPaths) != 0 {
		t.Fatalf("a merge of a target edit of a changed file reads %#v", got)
	}
	if err := os.RemoveAll(filepath.Join(f.runsDir, ".reviewed")); err != nil {
		t.Fatal(err)
	}
	got = f.earlier(merged)
	if got.Head != rebased || !got.Ancestor || got.ChangedPaths == nil || len(got.ChangedPaths) != 0 {
		t.Fatalf("a merge of a target edit with no record kept reads %#v", got)
	}
}

// The author's change reads as carried over when the target's edit is on
// the very next line, when the target changes only the file's mode, and
// when the author's change is large, as well as where both insert at one
// place, where a binary file's mode is the target's only change, and where
// the author's text is not UTF-8. The author takes the change onto the
// moved target as one commit, resolving it by hand where git cannot.
func TestForgeEarlierCarriesAChangeOverAnyTargetEditBesideIt(t *testing.T) {
	large := strings.Repeat("author line\n", 25000)
	for _, test := range []struct {
		name                       string
		base, author, tip, carried string
		targetMode                 os.FileMode
	}{
		{name: "adjacent line", base: "one\ntwo\nthree\nfour\nfive\n", author: "one\ntwo\nAUTHOR\nfour\nfive\n", tip: "one\nTARGET\nthree\nfour\nfive\n", carried: "one\nTARGET\nAUTHOR\nfour\nfive\n"},
		{name: "mode only", base: sharedLines("1", "last\n"), author: sharedLines("1", "AUTHOR\n"), carried: sharedLines("1", "AUTHOR\n"), targetMode: 0o755},
		{name: "insertions at one place", base: "one\n", author: "one\nAUTHOR\n", tip: "one\nTARGET\n", carried: "one\nTARGET\nAUTHOR\n"},
		{name: "binary file, mode only", base: "\x00base", author: "\x00author", carried: "\x00author", targetMode: 0o755},
		{name: "text that is not UTF-8", base: sharedLines("1", "last\n"), author: sharedLines("1", "caf\xe9\n"), tip: sharedLines("TARGET", "last\n"), carried: sharedLines("TARGET", "caf\xe9\n")},
		{name: "large change", base: sharedLines("1", "last\n"), author: sharedLines("1", large), tip: sharedLines("TARGET", "last\n"), carried: sharedLines("TARGET", large)},
	} {
		t.Run(test.name, func(t *testing.T) {
			f := newEarlierHeadFixture(t)
			runGit(t, f.workspace, "checkout", "--quiet", "main")
			f.commit("shared.txt", test.base, "shared file")
			runGit(t, f.workspace, "checkout", "--quiet", "topic")
			runGit(t, f.workspace, "rebase", "--quiet", "main")
			first := f.commit("shared.txt", test.author, "author's change")
			f.finish(first, "clean")

			runGit(t, f.workspace, "checkout", "--quiet", "main")
			if test.tip != "" {
				f.commit("shared.txt", test.tip, "target edits the shared file")
			}
			if test.targetMode != 0 {
				if err := os.Chmod(filepath.Join(f.workspace, "shared.txt"), test.targetMode); err != nil {
					t.Fatal(err)
				}
				runGit(t, f.workspace, "commit", "--quiet", "-am", "target changes the mode")
			}
			runGit(t, f.workspace, "checkout", "--quiet", "-B", "topic", "main")
			rebased := f.commit("shared.txt", test.carried, "author's change, onto the moved target")
			if got := f.earlier(rebased); got.Head != first || got.ChangedPaths == nil || len(got.ChangedPaths) != 0 {
				t.Fatalf("the author's change carried over reads %#v", got)
			}
		})
	}
}

// An author's change that is no content edit is carried over a target that
// changed the file: a mode change over a target that edited the content,
// a binary one included, and a deletion over a target that changed only
// the file's mode. A line both the author and the target edited is one
// the author wrote anew in resolving them, and reads as a change.
func TestForgeEarlierCarriesAModeChangeOrDeletionOverTheTarget(t *testing.T) {
	chmod := func(f *earlierHeadFixture, mode os.FileMode) {
		t.Helper()
		if err := os.Chmod(filepath.Join(f.workspace, "shared.txt"), mode); err != nil {
			t.Fatal(err)
		}
	}
	commitAll := func(f *earlierHeadFixture, message string) string {
		t.Helper()
		runGit(t, f.workspace, "commit", "--quiet", "-am", message)
		return f.follow()
	}
	remove := func(f *earlierHeadFixture) string {
		t.Helper()
		runGit(t, f.workspace, "rm", "--quiet", "shared.txt")
		runGit(t, f.workspace, "commit", "--quiet", "-m", "delete the shared file")
		return f.follow()
	}
	for _, test := range []struct {
		name        string
		base        string
		author      func(*earlierHeadFixture) string
		target      func(*earlierHeadFixture)
		wantChanged bool
	}{
		{name: "author mode change, binary target edit", base: "\x00old",
			author: func(f *earlierHeadFixture) string { chmod(f, 0o755); return commitAll(f, "make it executable") },
			target: func(f *earlierHeadFixture) { f.commit("shared.txt", "\x00new", "target edits the content") }},
		{name: "author mode change, text target edit", base: "old\n",
			author: func(f *earlierHeadFixture) string { chmod(f, 0o755); return commitAll(f, "make it executable") },
			target: func(f *earlierHeadFixture) { f.commit("shared.txt", "new\n", "target edits the content") }},
		{name: "author deletion, target mode change", base: "file\n",
			author: remove,
			target: func(f *earlierHeadFixture) { chmod(f, 0o755); commitAll(f, "target changes the mode") }},
		{name: "one line edited by both", base: "a=old; b=old\n", wantChanged: true,
			author: func(f *earlierHeadFixture) string {
				return f.commit("shared.txt", "a=AUTHOR; b=old\n", "author's edit")
			},
			target: func(f *earlierHeadFixture) { f.commit("shared.txt", "a=old; b=TARGET\n", "target's edit") }},
	} {
		t.Run(test.name, func(t *testing.T) {
			f := newEarlierHeadFixture(t)
			runGit(t, f.workspace, "checkout", "--quiet", "main")
			f.commit("shared.txt", test.base, "shared file")
			runGit(t, f.workspace, "checkout", "--quiet", "topic")
			runGit(t, f.workspace, "rebase", "--quiet", "main")
			first := test.author(f)
			f.finish(first, "clean")

			runGit(t, f.workspace, "checkout", "--quiet", "main")
			test.target(f)
			runGit(t, f.workspace, "checkout", "--quiet", "-B", "topic", "main")
			var carried string
			if test.wantChanged {
				carried = f.commit("shared.txt", "a=AUTHOR; b=TARGET\n", "author's edit, resolved onto the target")
			} else {
				carried = test.author(f)
			}
			got := f.earlier(carried)
			if test.wantChanged {
				if got.Head != first || !reflect.DeepEqual(got.ChangedPaths, []string{"shared.txt"}) {
					t.Fatalf("a line both edited reads %#v", got)
				}
				return
			}
			if got.Head != first || got.ChangedPaths == nil || len(got.ChangedPaths) != 0 {
				t.Fatalf("the author's change carried over reads %#v", got)
			}
		})
	}
}

// The hunks the replay reads do not depend on the clone's diff settings:
// with diff.interHunkContext set, two author edits around a target edit
// still read as carried over by a rebase.
func TestForgeEarlierCarriesAChangeOverWhateverTheDiffSettings(t *testing.T) {
	f := newEarlierHeadFixture(t)
	runGit(t, f.workspace, "config", "diff.interHunkContext", "10")
	runGit(t, f.workspace, "checkout", "--quiet", "main")
	f.commit("shared.txt", "1\n2\n3\n4\n5\n6\n7\n", "shared file")
	runGit(t, f.workspace, "checkout", "--quiet", "topic")
	runGit(t, f.workspace, "rebase", "--quiet", "main")
	first := f.commit("shared.txt", "1\nA\n3\n4\n5\nB\n7\n", "author's edits")
	f.finish(first, "clean")

	runGit(t, f.workspace, "checkout", "--quiet", "main")
	f.commit("shared.txt", "1\n2\n3\nT\n5\n6\n7\n", "target edits between them")
	runGit(t, f.workspace, "checkout", "--quiet", "topic")
	runGit(t, f.workspace, "rebase", "--quiet", "main")
	rebased := f.follow()
	if got := f.earlier(rebased); got.Head != first || got.ChangedPaths == nil || len(got.ChangedPaths) != 0 {
		t.Fatalf("a rebase under diff.interHunkContext reads %#v", got)
	}
	edited := f.commit("shared.txt", "1\nA\n3\nT\n5\nC\n7\n", "revise an author edit")
	if got := f.earlier(edited); got.Head != first || !reflect.DeepEqual(got.ChangedPaths, []string{"shared.txt"}) {
		t.Fatalf("an author edit revised under diff.interHunkContext reads %#v", got)
	}
}

func TestForgeEarlierWithoutARecordAsksThePullRequestsOwnCommits(t *testing.T) {
	f := newEarlierHeadFixture(t)
	first := f.commit("feature.txt", "one\n", "feature")
	f.finish(first, "attention")
	if err := os.RemoveAll(filepath.Join(f.runsDir, ".reviewed")); err != nil {
		t.Fatal(err)
	}
	second := f.commit("feature.txt", "one\ntwo\n", "extend the feature")
	// The service sets attention on a head whose review never completed, so
	// that status alone names no finished review.
	if got := f.earlier(second); got.Head != "" || got.Outcome != "none" {
		t.Fatalf("an attention status with no review reads %#v", got)
	}
	f.state.setReviews([]map[string]any{{"id": float64(4), "state": "REQUEST_CHANGES", "commit_id": first, "body": "", "user": map[string]any{"login": "Minos"}}})
	got := f.earlier(second)
	if got.Head != first || got.Outcome != "attention" || !got.Ancestor || !reflect.DeepEqual(got.ChangedPaths, []string{"feature.txt"}) {
		t.Fatalf("a head Minos requested changes on reads %#v", got)
	}

	f.finish(second, "clean")
	if err := os.RemoveAll(filepath.Join(f.runsDir, ".reviewed")); err != nil {
		t.Fatal(err)
	}
	third := f.commit("added.txt", "new\n", "add a file")
	got = f.earlier(third)
	if got.Head != second || got.Outcome != "clean" || !reflect.DeepEqual(got.ChangedPaths, []string{"added.txt"}) {
		t.Fatalf("a head with a clean status reads %#v", got)
	}
}

func (f *earlierHeadFixture) summary(head, state string) {
	f.t.Helper()
	text := filepath.Join(f.t.TempDir(), "summary.md")
	if err := os.WriteFile(text, []byte("Summary.\n"), 0o600); err != nil {
		f.t.Fatal(err)
	}
	var stdout strings.Builder
	if err := ForgeCommand(f.t.Context(), []string{"summary", head, f.target(), state, text}, &stdout); err != nil {
		f.t.Fatalf("summary %s: %v\n%s", state, err, stdout.String())
	}
}

// The scripted run marks a finished head with the summary comment, which
// keeps the reviewed change as a status does; without that record the
// comment's own record names the last finished head, which it carries
// while a later head is under way and after the earlier one is rewritten
// away.
func TestForgeEarlierReadsTheSummaryComment(t *testing.T) {
	f := newEarlierHeadFixture(t)
	first := f.commit("feature.txt", "one\n", "feature")
	f.summary(first, "clean")
	second := f.commit("feature.txt", "one\ntwo\n", "extend the feature")
	got := f.earlier(second)
	if got.Head != first || got.Outcome != "clean" || !got.Ancestor || !reflect.DeepEqual(got.ChangedPaths, []string{"feature.txt"}) {
		t.Fatalf("a head after a clean summary reads %#v", got)
	}
	if err := os.RemoveAll(filepath.Join(f.runsDir, ".reviewed")); err != nil {
		t.Fatal(err)
	}
	f.summary(second, "inspecting")
	got = f.earlier(second)
	if got.Head != first || got.Outcome != "clean" || !got.Ancestor || !reflect.DeepEqual(got.ChangedPaths, []string{"feature.txt"}) {
		t.Fatalf("the summary's last finished head reads %#v", got)
	}

	f.summary(second, "changes-requested")
	if err := os.RemoveAll(filepath.Join(f.runsDir, ".reviewed")); err != nil {
		t.Fatal(err)
	}
	runGit(t, f.workspace, "commit", "--quiet", "--amend", "-m", "extend the feature, reworded")
	rewritten := f.follow()
	got = f.earlier(rewritten)
	if got.Head != second || got.Outcome != "attention" || got.Ancestor || got.ChangedPaths == nil || len(got.ChangedPaths) != 0 {
		t.Fatalf("a rewritten head after a changes-requested summary reads %#v", got)
	}
}

// A finished head whose reviewed change cannot be recorded leaves no older
// record behind to answer for it: the summary comment names it instead.
func TestForgeEarlierIsNotAnsweredByARecordThatFailedToMoveOn(t *testing.T) {
	f := newEarlierHeadFixture(t)
	first := f.commit("feature.txt", "one\n", "feature")
	f.summary(first, "clean")
	second := f.commit("feature.txt", "one\ntwo\n", "extend the feature")
	var cfg ServiceConfig
	cfg.Runs.Dir = f.runsDir
	number, err := strconv.ParseInt(os.Getenv("MINOS_PR"), 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	path := reviewedChangePath(cfg, os.Getenv("MINOS_FORGE"), forge.Guard{
		Repository: forge.Repository{Owner: os.Getenv("MINOS_OWNER"), Name: os.Getenv("MINOS_REPO_NAME")}, PullRequest: number,
	})
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("no reviewed change at %s after the clean summary: %v", path, err)
	}
	if err := os.Mkdir(path+".next", 0o700); err != nil {
		t.Fatal(err)
	}
	f.summary(second, "changes-requested")
	if err := os.Remove(path + ".next"); err != nil {
		t.Fatal(err)
	}
	third := f.commit("feature.txt", "one\n", "take the extension back")
	got := f.earlier(third)
	if got.Head != second || got.Outcome != "attention" || !reflect.DeepEqual(got.ChangedPaths, []string{"feature.txt"}) {
		t.Fatalf("after a record that failed to move on, earlier reads %#v", got)
	}
}

// A closing summary write the forge did not keep reads as uncertain, and
// the reviewed change stays the one the forge last confirmed: the next
// head is compared with that, not with a head nothing records as finished.
func TestForgeSummaryKeepsTheReviewedChangeOnlyForAWriteItConfirmed(t *testing.T) {
	f := newEarlierHeadFixture(t)
	first := f.commit("feature.txt", "one\n", "feature")
	f.summary(first, "clean")
	second := f.commit("feature.txt", "one\ntwo\n", "extend the feature")
	var cfg ServiceConfig
	cfg.Runs.Dir = f.runsDir
	number, err := strconv.ParseInt(os.Getenv("MINOS_PR"), 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	path := reviewedChangePath(cfg, os.Getenv("MINOS_FORGE"), forge.Guard{
		Repository: forge.Repository{Owner: os.Getenv("MINOS_OWNER"), Name: os.Getenv("MINOS_REPO_NAME")}, PullRequest: number,
	})
	f.state.summaryWrites = summaryWriteDropped
	text := filepath.Join(t.TempDir(), "summary.md")
	if err := os.WriteFile(text, []byte("Summary.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var stdout strings.Builder
	if err := ForgeCommand(t.Context(), []string{"summary", second, f.target(), "changes-requested", text}, &stdout); err == nil || !strings.Contains(stdout.String(), `"uncertain"`) {
		t.Fatalf("closing write the forge did not keep = %v\n%s, want uncertain", err, stdout.String())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var kept reviewedChange
	if err := json.Unmarshal(raw, &kept); err != nil {
		t.Fatal(err)
	}
	if kept.Head != first || kept.Outcome != "clean" {
		t.Fatalf("after an uncertain closing write the reviewed change is %s %s, want %s clean", kept.Head, kept.Outcome, first)
	}
}

func TestForgeStatusSkipsOnlyAnIdenticalDesiredStatus(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg, _, facts := state.service(t)
	writeServiceConfig(t, cfg)
	t.Setenv("MINOS_CONFIG", cfg.Root)
	t.Setenv("MINOS_COMMIT_STATUS", "true")
	t.Setenv("MINOS_FORGE", facts.Forge)
	t.Setenv("MINOS_PR", facts.PR)
	t.Setenv("MINOS_OWNER", facts.Owner)
	t.Setenv("MINOS_REPO_NAME", facts.Repo)

	head := state.headSHA()
	target := state.targetSHA()
	for _, desired := range []string{"incomplete", "incomplete", "attention"} {
		var stdout strings.Builder
		if err := ForgeCommand(t.Context(), []string{"status", head, target, desired}, &stdout); err != nil {
			t.Fatalf("status %q: %v\n%s", desired, err, stdout.String())
		}
	}
	state.changePullRequest(func(pullRequest map[string]any) {
		pullRequest["base"].(map[string]any)["sha"] = "new-target"
	})
	newTarget := state.targetSHA()
	var stdout strings.Builder
	if err := ForgeCommand(t.Context(), []string{"status", head, newTarget, "attention"}, &stdout); err != nil {
		t.Fatalf("status with new target: %v\n%s", err, stdout.String())
	}
	state.changePullRequest(func(pullRequest map[string]any) {
		pullRequest["head"].(map[string]any)["sha"] = "new-head"
	})
	newHead := state.headSHA()
	state.setStatuses(nil)
	stdout.Reset()
	if err := ForgeCommand(t.Context(), []string{"status", newHead, newTarget, "attention"}, &stdout); err != nil {
		t.Fatalf("status with new head: %v\n%s", err, stdout.String())
	}

	// The repeated `incomplete` and the `attention` re-pinned to the new target
	// are identical desired statuses on the same head, so neither posts; the
	// moved head is a fresh commit with no status, so its write posts.
	posts := state.statusPostFacts()
	if len(posts) != 3 {
		t.Fatalf("forge received %d status posts, want exactly three: %#v", len(posts), posts)
	}
	details := fixtureStatusDetailsURL(cfg.Forges[facts.Forge].APIBase, facts)
	for index, want := range []struct {
		head        string
		target      string
		state       string
		description string
	}{
		{head: head, target: details, state: "error", description: "Review incomplete"},
		{head: head, target: details, state: "failure", description: "Changes need attention"},
		{head: newHead, target: details, state: "failure", description: "Changes need attention"},
	} {
		post := posts[index]
		if post.Head != want.head || post.Payload["state"] != want.state || post.Payload["description"] != want.description ||
			post.Payload["context"] != "Minos" || post.Payload["target_url"] != want.target {
			t.Fatalf("forge status post %d = %#v, want %#v", index+1, post, want)
		}
	}
}

func TestRebuildEstateCleanReviewAddsCompletionReaction(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg, _, facts := state.service(t)
	writeServiceConfig(t, cfg)
	t.Setenv("MINOS_CONFIG", cfg.Root)
	t.Setenv("MINOS_FORGE", facts.Forge)
	t.Setenv("MINOS_OWNER", facts.Owner)
	t.Setenv("MINOS_REPO_NAME", facts.Repo)
	t.Setenv("MINOS_PR", facts.PR)
	t.Setenv("MINOS_MARKERS", defaultMarkersJSON)

	for attempt := 1; attempt <= 2; attempt++ {
		if err := ForgeCommand(t.Context(), []string{"marker", state.headSHA(), state.targetSHA(), "clean", "add"}, &bytes.Buffer{}); err != nil {
			t.Fatalf("reaction attempt %d: %v", attempt, err)
		}
	}

	state.mu.Lock()
	defer state.mu.Unlock()
	if state.reactionWrites != 1 || !slices.Contains(state.reactions, "+1") {
		t.Fatalf("reactions = %v, writes = %d, want one +1 write", state.reactions, state.reactionWrites)
	}
}

func writeEstateRunBodyConfig(t *testing.T, configRoot string) string {
	t.Helper()
	root := t.TempDir()
	record := filepath.Join(root, "lead-record")
	claude := filepath.Join(root, "claude")
	writeScript(t, claude, `#!/usr/bin/env sh
set -eu
record="${MINOS_TEST_RECORD:?}"
case "$1" in
  --bg)
    : >"$record.argv"
    for argument in "$@"; do printf '%s\n' "$argument" >>"$record.argv"; done
    env | sort >"$record.env"
    cp "$CLAUDE_CONFIG_DIR/.claude.json" "$record.acceptance"
    test -f "$CLAUDE_CONFIG_DIR/.credentials.json"
    test -f "$CODEX_HOME/auth.json"
    printf '%s\n%s\n' 'claude-auth-present' 'codex-auth-present' >"$record.auth"
    guidance="$(jq -r '.guidance[0].location' "$MINOS_ORIENTATION")"
    cat "$guidance" >"$record.grounding"
    if [ "${MINOS_TEST_NON_CLEAN_FINISH:-}" = "1" ]; then
      printf 'timestamp=fixture pull_request=owner/repository#1 head=fixture stage=review cause=verdict-incomplete\n' \
        >>"$MINOS_FAILURE_LOG"
      printf 'non-clean\n' >"$MINOS_RUN_DIR/lead-complete"
    elif [ "${MINOS_TEST_UNMARKED_FINISH:-}" = "1" ]; then
      :
    else
      printf 'clean\n' >"$MINOS_RUN_DIR/lead-complete"
    fi
    printf 'Agent backgrounded: abcdef12\n'
    ;;
  agents)
    attempts=0
    [ ! -f "$record.attempts" ] || IFS= read -r attempts <"$record.attempts"
    attempts=$((attempts + 1))
    printf '%s\n' "$attempts" >"$record.attempts"
    printf '%s\n' '[{"id":"abcdef12","state":"done"}]' | tee "$record.terminal"
    ;;
  stop)
    printf 'stop %s\n' "$2" >>"$record.calls"
    ;;
  *)
    printf 'unexpected command: %s\n' "$*" >&2
    exit 1
    ;;
esac
`)
	claudeSeed := filepath.Join(root, "claude-seed")
	codexSeed := filepath.Join(root, "codex-seed")
	if err := os.MkdirAll(claudeSeed, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(codexSeed, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(claudeSeed, ".credentials.json"), []byte("fixture Claude subscription state\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(codexSeed, "auth.json"), []byte("fixture Codex ChatGPT state\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	setup, err := filepath.Abs(filepath.Join("..", "..", "scripts", "run-body", "setup-workspace"))
	if err != nil {
		t.Fatal(err)
	}
	instruction, err := filepath.Abs(filepath.Join("..", "..", "lifecycle", "lifecycle.md"))
	if err != nil {
		t.Fatal(err)
	}
	values := map[string]string{
		"MINOS_CLAUDE":                claude,
		"MINOS_LEAD_MODEL":            "claude-opus-5-5",
		"MINOS_CLAUDE_CONFIG_SEED":    claudeSeed,
		"MINOS_CODEX_CONFIG_SEED":     codexSeed,
		"MINOS_LIFECYCLE_INSTRUCTION": instruction,
		"MINOS_REVIEW_WORKFLOW":       "/opt/minos/workflows/adjudicated-review",
		"MINOS_SETUP_WORKSPACE":       setup,
		"MINOS_BIN":                   buildMinos(t),
		"MINOS_LEAD_POLL_SECONDS":     "0",
		"MINOS_TEST_RECORD":           record,
	}
	var config strings.Builder
	for name, value := range values {
		fmt.Fprintf(&config, "%s=%s\n", name, strconv.Quote(value))
	}
	if err := os.WriteFile(filepath.Join(configRoot, "run-body.env"), []byte(config.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	return record
}

func runRecordedBody(t *testing.T, runBody string, overrides map[string]string) {
	t.Helper()
	cmd := exec.Command(runBody)
	cmd.Env = environmentWithOverrides(overrides)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("recorded run body failed: %v\n%s", err, output)
	}
}

func environmentWithOverrides(overrides map[string]string) []string {
	environment := make([]string, 0, len(os.Environ())+len(overrides))
	for _, value := range os.Environ() {
		name, _, _ := strings.Cut(value, "=")
		if _, replaced := overrides[name]; !replaced {
			environment = append(environment, value)
		}
	}
	for name, value := range overrides {
		environment = append(environment, name+"="+value)
	}
	return environment
}
