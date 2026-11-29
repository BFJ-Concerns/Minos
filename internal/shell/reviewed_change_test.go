package shell

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/BFJ-Concerns/Minos/internal/forge"
)

func TestReconcilePrunesOnlyRetiredReviewedChanges(t *testing.T) {
	for _, test := range []struct {
		state      string
		wantPruned bool
	}{
		{state: "open"},
		{state: "closed", wantPruned: true},
		{state: "merged", wantPruned: true},
	} {
		t.Run(test.state, func(t *testing.T) {
			var cfg ServiceConfig
			cfg.Runs.Dir = t.TempDir()
			facts := Facts{Forge: "forgejo", Owner: "owner", Repo: "repo", PR: "1"}
			guard := forge.Guard{Repository: forge.Repository{Owner: facts.Owner, Name: facts.Repo}, PullRequest: 1}
			path := reviewedChangePath(cfg, facts.Forge, guard)
			writeTestFile(t, path, "{}\n")
			walkthrough := walkthroughRecordPath(cfg, facts.Forge, guard)
			writeTestFile(t, walkthrough, "{}\n")
			writeTestFile(t, walkthrough+".partial", "incomplete")
			guard.PullRequest = 2
			other := reviewedChangePath(cfg, facts.Forge, guard)
			writeTestFile(t, other, "{}\n")

			snapshot := forge.Snapshot{State: test.state, PullRequest: 1, Draft: true}
			result, err := reconcilePullRequestSnapshot(t.Context(), cfg, RepoConfig{}, facts, nil, snapshot)
			if err != nil || result.Decision != ReconcileNothing {
				t.Fatalf("reconcile %s = %v, %v", test.state, result, err)
			}
			if _, err := os.Stat(path); (test.wantPruned && !os.IsNotExist(err)) || (!test.wantPruned && err != nil) {
				t.Fatalf("stat reviewed record: %v, want pruned = %t", err, test.wantPruned)
			}
			for _, record := range []string{walkthrough, walkthrough + ".partial"} {
				if _, err := os.Stat(record); (test.wantPruned && !os.IsNotExist(err)) || (!test.wantPruned && err != nil) {
					t.Fatalf("stat walkthrough record %s: %v, want pruned = %t", record, err, test.wantPruned)
				}
			}
			if _, err := os.Stat(other); err != nil {
				t.Fatalf("another pull request lost its record: %v", err)
			}
		})
	}
}

func TestPruneReviewedChangeChecksTheForgeWhenMissingFromOpenList(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg := writeSweepFixtureConfig(t, state)
	repo := RepoConfig{Forge: "forgejo", Owner: "minos-e2e-owner", Repo: "subject"}
	guard := forge.Guard{Repository: forge.Repository{Owner: repo.Owner, Name: repo.Repo}, PullRequest: 1}
	path := reviewedChangePath(cfg, repo.Forge, guard)
	writeTestFile(t, path, "{}\n")
	pruneRetiredRecords(t.Context(), cfg, repo, []int64{guard.PullRequest}, nil)
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("open pull request missing from the list lost its record: %v", err)
	}
	state.changePullRequest(func(pr map[string]any) { pr["state"] = "closed" })
	pruneRetiredRecords(t.Context(), cfg, repo, []int64{guard.PullRequest}, nil)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("closed record survived the sweep: %v", err)
	}
}

// A close the service missed leaves the pull request's records behind; the
// sweep's retirement check removes each of them, a command record or a
// walkthrough kept alone included.
func TestSweepPrunesPullRequestRecordsAfterMissedCloseDelivery(t *testing.T) {
	type recordPath func(ServiceConfig, string, forge.Guard) string
	partialWalkthrough := func(cfg ServiceConfig, forgeName string, guard forge.Guard) string {
		return walkthroughRecordPath(cfg, forgeName, guard) + ".partial"
	}
	for name, kept := range map[string][]recordPath{
		"all":                 {reviewedChangePath, commandRecordPath, walkthroughRecordPath},
		"command":             {commandRecordPath},
		"walkthrough":         {walkthroughRecordPath},
		"partial walkthrough": {partialWalkthrough},
	} {
		t.Run(name, func(t *testing.T) {
			state := newForgejoFixtureState(t)
			cfg := writeSweepFixtureConfig(t, state)
			guard := forge.Guard{Repository: forge.Repository{Owner: "minos-e2e-owner", Name: "subject"}, PullRequest: 1}
			var paths []string
			for _, path := range kept {
				paths = append(paths, path(cfg, "forgejo", guard))
			}
			for _, path := range paths {
				writeTestFile(t, path, "{}\n")
			}
			state.changePullRequest(func(pr map[string]any) { pr["state"] = "closed" })
			original := commandCombinedOutput
			t.Cleanup(func() { commandCombinedOutput = original })
			commandCombinedOutput = func(context.Context, string, ...string) ([]byte, error) { return nil, nil }
			if err := SweepCommand(t.Context(), []string{"--config", cfg.Root}); err != nil {
				t.Fatal(err)
			}
			for _, path := range paths {
				if _, err := os.Stat(path); !os.IsNotExist(err) {
					t.Fatalf("closed record %s survived the sweep: %v", path, err)
				}
			}
		})
	}
}

func TestSweepPrunesGoneAndUnenrolledReviewedChanges(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg := writeSweepFixtureConfig(t, state)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/repos/minos-e2e-owner/subject/pulls/2":
			w.WriteHeader(http.StatusNotFound)
		case "/api/v1/repos/minos-e2e-owner/subject/pulls/3":
			w.WriteHeader(http.StatusServiceUnavailable)
		case "/api/v1/repos/minos-e2e-owner/subject/pulls/4":
			w.WriteHeader(http.StatusGone)
		default:
			state.server.Config.Handler.ServeHTTP(w, r)
		}
	}))
	t.Cleanup(server.Close)
	configuration := cfg.Forges["forgejo"]
	configuration.APIBase = server.URL
	cfg.Forges["forgejo"] = configuration
	writeServiceConfig(t, cfg)
	state.changePullRequest(func(pr map[string]any) { pr["state"] = "closed" })
	repo := forge.Repository{Owner: "minos-e2e-owner", Name: "subject"}
	unenrolled := forge.Repository{Owner: repo.Owner, Name: "old-subject"}
	partial := walkthroughRecordPath(cfg, "forgejo", forge.Guard{Repository: unenrolled, PullRequest: 1}) + ".partial"
	writeTestFile(t, partial, "incomplete")
	writeTestFile(t, reviewedChangePath(cfg, "forgejo", forge.Guard{Repository: unenrolled, PullRequest: 1}), "{}\n")
	writeTestFile(t, reviewedChangePath(cfg, "former-forge", forge.Guard{Repository: repo, PullRequest: 1}), "{}\n")
	for _, number := range []int64{1, 2, 3, 4} {
		path := reviewedChangePath(cfg, "forgejo", forge.Guard{Repository: repo, PullRequest: number})
		writeTestFile(t, path, "{}\n")
	}
	other := filepath.Join(cfg.Runs.Dir, ".reviewed", "unrelated-4.json")
	writeTestFile(t, other, "{}\n")
	original := commandCombinedOutput
	t.Cleanup(func() { commandCombinedOutput = original })
	commandCombinedOutput = func(context.Context, string, ...string) ([]byte, error) { return nil, nil }

	if err := SweepCommand(t.Context(), []string{"--config", cfg.Root}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(partial); !os.IsNotExist(err) {
		t.Fatalf("partial walkthrough of an unenrolled repository survived: %v", err)
	}
	entries, err := os.ReadDir(filepath.Dir(other))
	if err != nil {
		t.Fatal(err)
	}
	keep := reviewedChangePath(cfg, "forgejo", forge.Guard{Repository: repo, PullRequest: 3})
	if len(entries) != 2 || entries[0].Name() != filepath.Base(keep) || entries[1].Name() != filepath.Base(other) {
		t.Fatalf("remaining reviewed directory entries = %v, want %s and %s", entries, filepath.Base(keep), filepath.Base(other))
	}
}

func TestSweepKeepsReviewedChangeWhenOpenListingFails(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg := writeSweepFixtureConfig(t, state)
	var lookups atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/repos/minos-e2e-owner/subject/pulls":
			w.WriteHeader(http.StatusServiceUnavailable)
		case "/api/v1/repos/minos-e2e-owner/subject/pulls/1":
			lookups.Add(1)
			w.WriteHeader(http.StatusNotFound)
		default:
			state.server.Config.Handler.ServeHTTP(w, r)
		}
	}))
	t.Cleanup(server.Close)
	forgeConfig := cfg.Forges["forgejo"]
	forgeConfig.APIBase = server.URL
	cfg.Forges["forgejo"] = forgeConfig
	writeServiceConfig(t, cfg)
	path := reviewedChangePath(cfg, "forgejo", forge.Guard{
		Repository: forge.Repository{Owner: "minos-e2e-owner", Name: "subject"}, PullRequest: 1,
	})
	writeTestFile(t, path, "{}\n")
	original := commandCombinedOutput
	t.Cleanup(func() { commandCombinedOutput = original })
	commandCombinedOutput = func(context.Context, string, ...string) ([]byte, error) { return nil, nil }

	if err := SweepCommand(t.Context(), []string{"--config", cfg.Root}); err == nil {
		t.Fatal("sweep accepted an unreadable open listing")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("reviewed record lost after the listing failed: %v", err)
	}
	if got := lookups.Load(); got != 0 {
		t.Fatalf("pull request retirement lookups = %d after listing failure, want 0", got)
	}
}

func TestSweepKeepsReviewedChangesWhenEnrolmentCannotBeRead(t *testing.T) {
	state := newForgejoFixtureState(t)
	cfg := writeSweepFixtureConfig(t, state)
	path := reviewedChangePath(cfg, "forgejo", forge.Guard{
		Repository: forge.Repository{Owner: "minos-e2e-owner", Name: "subject"}, PullRequest: 1,
	})
	writeTestFile(t, path, "{}\n")
	repoDir := filepath.Join(cfg.Root, "repos")
	if err := os.Rename(repoDir, filepath.Join(cfg.Root, "saved-repos")); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, repoDir, "not a directory")
	if err := SweepCommand(t.Context(), []string{"--config", cfg.Root}); err == nil {
		t.Fatal("sweep accepted unreadable enrolment")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("reviewed record lost after enrolment could not be read: %v", err)
	}
}

func TestGitHubReviewedChangeLookupRequiresEvidenceOfRetirement(t *testing.T) {
	state := newGitHubFixtureState(t)
	var anonymousLookups atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/acme/widgets/pulls/9":
			if r.Header.Get("Authorization") == "" {
				t.Error("authenticated lookup reached the forge without credentials")
			}
			w.WriteHeader(http.StatusForbidden)
		case "/repos/acme/widgets/pulls/10":
			w.WriteHeader(http.StatusGone)
		case "/repos/acme/absent/pulls/7":
			anonymousLookups.Add(1)
			w.WriteHeader(http.StatusNotFound)
		default:
			state.server.Config.Handler.ServeHTTP(w, r)
		}
	}))
	t.Cleanup(server.Close)
	runner := state.runner()
	runner.APIBase = server.URL
	adapter, err := forge.NewAdapter(runner, githubFixtureBotLogin, "Minos")
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name        string
		repo        string
		number      int64
		wantRetired bool
		wantError   bool
	}{
		{name: "open", repo: "widgets", number: 7},
		{name: "missing", repo: "widgets", number: 8, wantRetired: true},
		{name: "forbidden", repo: "widgets", number: 9, wantError: true},
		{name: "gone", repo: "widgets", number: 10, wantRetired: true},
		{name: "no installation", repo: "absent", number: 7, wantError: true},
		{name: "closed", repo: "widgets", number: 7, wantRetired: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			if test.name == "closed" {
				state.mu.Lock()
				state.pullRequest["state"] = "closed"
				state.mu.Unlock()
			}
			retired, err := adapter.PullRequestRetired(t.Context(), forge.Repository{Owner: "acme", Name: test.repo}, test.number)
			if retired != test.wantRetired || (err != nil) != test.wantError {
				t.Fatalf("retired = %t, error = %v, want retired = %t, error present = %t", retired, err, test.wantRetired, test.wantError)
			}
		})
	}
	if got := anonymousLookups.Load(); got != 0 {
		t.Fatalf("pull request lookups without an installation = %d, want 0", got)
	}
}

// Each kept patch is the one for its own path, whatever the paths are
// called and whether the change is to content, mode or a binary file.
func TestReadFileChangePairsEachPatchWithItsPath(t *testing.T) {
	workspace := t.TempDir()
	runGit(t, workspace, "init", "--quiet", "--initial-branch=main")
	runGit(t, workspace, "config", "user.name", "Author")
	runGit(t, workspace, "config", "user.email", "author@example.invalid")
	runGit(t, workspace, "config", "commit.gpgsign", "false")
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(workspace, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("mode.sh", "echo\n")
	write("text.txt", "one\n")
	runGit(t, workspace, "add", ".")
	runGit(t, workspace, "commit", "--quiet", "-m", "base")
	runGit(t, workspace, "checkout", "--quiet", "-b", "topic")
	if err := os.Chmod(filepath.Join(workspace, "mode.sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	write("binary.bin", "\x00\x01\x02")
	write("quote \"d\" name.txt", "q\n")
	write("text.txt", "one\ntwo\n")
	runGit(t, workspace, "add", ".")
	runGit(t, workspace, "commit", "--quiet", "-m", "change")

	change, err := readFileChange(t.Context(), workspace, "main", "topic")
	if err != nil {
		t.Fatal(err)
	}
	wantHeaders := map[string]string{
		"binary.bin":           "diff --git a/binary.bin b/binary.bin\n",
		"mode.sh":              "diff --git a/mode.sh b/mode.sh\nold mode 100644\n",
		"quote \"d\" name.txt": "diff --git \"a/quote \\\"d\\\" name.txt\" \"b/quote \\\"d\\\" name.txt\"\n",
		"text.txt":             "diff --git a/text.txt b/text.txt\n",
	}
	if len(change.files) != len(wantHeaders) || len(change.patches) != len(wantHeaders) {
		t.Fatalf("read %d paths and %d patches: %#v", len(change.files), len(change.patches), change.patches)
	}
	for path, header := range wantHeaders {
		patch := string(change.patches[path])
		if !strings.HasPrefix(patch, header) || strings.Count(patch, "diff --git ") != 1 {
			t.Errorf("patch for %q is %q", path, patch)
		}
	}
	if !strings.HasSuffix(string(change.patches["text.txt"]), "+two\n") {
		t.Errorf("text patch is %q", change.patches["text.txt"])
	}
}

func TestCarryOverMovesTheAuthorsHunksThroughTheTargetsChange(t *testing.T) {
	const header = "diff --git a/f b/f\n--- a/f\n+++ b/f\n"
	for _, test := range []struct {
		name, base, author, target, head string
		ok                               bool
	}{
		{name: "adjacent replacement", base: "1\nT\n3\n4\n",
			author: header + "@@ -3 +3 @@\n-3\n+A\n", target: "@@ -2 +2 @@\n-2\n+T\n", head: "1\nT\nA\n4\n", ok: true},
		{name: "insertion below target lines added above", base: "T\nT\n1\n2\n",
			author: header + "@@ -2,0 +3 @@\n+A\n", target: "@@ -0,0 +1,2 @@\n+T\n+T\n", head: "T\nT\n1\n2\nA\n", ok: true},
		{name: "removal below target lines removed above", base: "3\n4\n",
			author: header + "@@ -4 +3,0 @@\n-4\n", target: "@@ -1,2 +0,0 @@\n-1\n-2\n", head: "3\n", ok: true},
		{name: "last line without newline", base: "T\n2",
			author: header + "@@ -2 +2 @@\n-2\n\\ No newline at end of file\n+A\n\\ No newline at end of file\n", target: "@@ -1 +1 @@\n-1\n+T\n", head: "T\nA", ok: true},
		{name: "same line changed by both", base: "1\nT\n",
			author: header + "@@ -2 +2 @@\n-2\n+A\n", target: "@@ -2 +2 @@\n-2\n+T\n"},
		{name: "insertion inside a target change", base: "1\nT\nT\n",
			author: header + "@@ -2,0 +3 @@\n+A\n", target: "@@ -2,2 +2,2 @@\n-2\n-3\n+T\n+T\n"},
		{name: "both insert at one place, target first", base: "1\nT\n",
			author: header + "@@ -1,0 +2 @@\n+A\n", target: "@@ -1,0 +2 @@\n+T\n", head: "1\nT\nA\n", ok: true},
		{name: "both insert at one place, author first", base: "1\nT\n",
			author: header + "@@ -1,0 +2 @@\n+A\n", target: "@@ -1,0 +2 @@\n+T\n", head: "1\nA\nT\n", ok: true},
		{name: "target inserts where the author replaces", base: "T\n1\n",
			author: header + "@@ -1 +1 @@\n-1\n+A\n", target: "@@ -0,0 +1 @@\n+T\n", head: "A\nT\n", ok: true},
		{name: "head differs from the replay", base: "1\nT\n3\n4\n",
			author: header + "@@ -3 +3 @@\n-3\n+A\n", target: "@@ -2 +2 @@\n-2\n+T\n", head: "1\nT\nB\n4\n"},
		{name: "binary", base: "x", author: header + "Binary files a/f and b/f differ\n"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := carryOver(test.base, test.head, test.author, test.target); got != test.ok {
				t.Fatalf("carryOver onto %q = %v; want %v", test.head, got, test.ok)
			}
		})
	}
}
