package webpage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/forge"
	"github.com/BFJ-Concerns/Minos/internal/shell"
)

func TestOperatorQueueShowsSweepReasons(t *testing.T) {
	var sweep shell.SweepDeferralDocument
	if err := json.Unmarshal([]byte(`{
		"completed_at":"2026-11-27T04:45:00Z","partial":true,
		"deferrals":[
			{"forge":"forgejo","owner":"acme","repo":"widget","pr":"1","reason":"draft","reasons":["draft","open dependencies: acme/other#8"]},
			{"forge":"forgejo","owner":"acme","repo":"widget","pr":"2","reason":"pull request snapshot unavailable"},
			{"forge":"forgejo","owner":"acme","repo":"widget","pr":"8","reason":"open dependencies: acme/error-handling#8"},
			{"forge":"forgejo","owner":"acme","repo":"widget","pr":"5","reason":"completed-marker"},
			{"forge":"forgejo","owner":"acme","repo":"widget","pr":"6","reason":"stopped-head"}
		],
		"suppressed":[
			{"owner":"acme","repo":"widget","pr":"3","detail":"all 2/2 run slots are occupied"},
			{"owner":"acme","repo":"widget","pr":"4","blocking_unit":"minos-run-widget-pr4.service"}
		],
		"skipped_repositories":{"acme/offline":"forge unavailable","forgejo/acme/widget":"Forgejo unavailable","github/acme/widget":"GitHub unavailable"}
	}`), &sweep); err != nil {
		t.Fatal(err)
	}
	reading := &sweep
	site, _ := testSite(t, Readings{Sweep: func() (*shell.SweepDeferralDocument, error) { return reading, nil }}, Settings{})
	if response := visit(site, "/queue", nil); response.Code != http.StatusSeeOther {
		t.Fatalf("queue without session returned %d", response.Code)
	}
	session := signIn(t, site)
	response := visit(site, "/queue", session)
	assertMarkup(t, response.Body.String(), `datetime="2026-11-27T04:45:00Z"`)
	assertMonitoringPage(t, response.Code, response.Body.String(),
		"Partial", "Draft pull request", "open dependencies: acme/other#8",
		"acme/widget #2", "Could not read pull request details from the forge", "all 2/2 run slots are occupied",
		"Already running", "acme/offline", "forge unavailable",
		"forgejo/acme/widget", "Forgejo unavailable", "github/acme/widget", "GitHub unavailable",
		"Minos already recorded an outcome for the latest commit", "Review stalled without making progress and was stopped.",
		"Other pull requests (4)", "Waiting for a slot (1)")
	dependency := tableRow(t, response.Body.String(), "acme/widget #8")
	if dependency["State"] != "Dependency" || dependency["Reason"] != "open dependencies: acme/error-handling#8" {
		t.Errorf("dependency row = %v", dependency)
	}
	sweep.CompletedAt = "invalid"
	response = visit(site, "/queue", session)
	assertMonitoringPage(t, response.Code, response.Body.String(), "The sweep record has no valid completion time.", "Other pull requests (4)")
	reading = nil
	response = visit(site, "/queue", session)
	assertMonitoringPage(t, response.Code, response.Body.String(), "No sweep record available")
}

func TestOperatorLiveRunsShowStatusWithoutOpeningRunDirectories(t *testing.T) {
	var status shell.StatusDocument
	if err := json.Unmarshal([]byte(`{
		"timings_configured":true,"max_concurrent":2,"runs":[
			{"unit":"run-1","run_dir":"/nonexistent","owner":"acme","repo":"widget","pr":"3","head":"abcdef",
			"stage":"review","stages":[{"name":"review","attempt":2,"state":"running"}],
			"timings":{"workers":[{"label":"Explore","phase":"explore","engine":"codex","status":"running"}]}},
			{"unit":"run-2","run_dir":"/nonexistent","stage":"starting","error":"timings command failed","timings":null}
		]
	}`), &status); err != nil {
		t.Fatal(err)
	}
	site, _ := testSite(t, Readings{Status: func(context.Context) (shell.StatusDocument, error) {
		return status, nil
	}}, Settings{})
	session := signIn(t, site)
	response := visit(site, "/live", session)
	assertMonitoringPage(t, response.Code, response.Body.String(), "2 of 2 slots in use",
		"acme/widget #3", "abcdef", "review (attempt 2)", "Explore", "explore codex",
		"run-2", "starting", "timings command failed", "Could not read worker timings.",
		// One run's timings could not be read, so the total is not known.
		"Workers Unknown")
	status.Runs = status.Runs[:1]
	response = visit(site, "/live", session)
	assertMonitoringPage(t, response.Code, response.Body.String())
	capacity := visibleText(enclosing(t, response.Body.String(), `aria-label="Live capacity"`, "section"))
	if !strings.Contains(capacity, "Workers 1 Across active runs") {
		t.Errorf("live capacity did not show the known worker total: %s", capacity)
	}

	// A run whose directory the service could not settle has workers
	// nobody can count, though it carries no timings to fail on.
	unsettled := status
	unsettled.Runs = []shell.StatusRun{{Unit: "minos-run-forgejo-acme-widget-pr3.service", Stage: "starting",
		Stages: []shell.StatusStage{}, Error: "2 run directories for minos-run-forgejo-acme-widget-pr3"}}
	status = unsettled
	response = visit(site, "/live", session)
	assertMonitoringPage(t, response.Code, response.Body.String(), "Workers Unknown")
	card := enclosing(t, response.Body.String(), `data-live-key="live-run-`+unsettled.Runs[0].Unit+`"`, "section")
	assertMonitoringPage(t, response.Code, card, "Stages unknown", "Could not read worker timings.")
	if strings.Contains(visibleText(card), "No stages yet") {
		t.Error("an unresolved run directory was shown as having recorded no stages")
	}
	if strings.Contains(response.Body.String(), "No workers started yet.") {
		t.Error("a run whose directory could not be settled was shown as having recorded no workers")
	}
	status.Runs[0] = shell.StatusRun{Unit: "starting", Stage: "starting", Stages: []shell.StatusStage{}}
	response = visit(site, "/live", session)
	assertMonitoringPage(t, response.Code, response.Body.String(), "Workers 0", "No stages yet",
		"No workers started yet.")

	status.Runs[0] = shell.StatusRun{Unit: "partial", Stage: "starting", RunDir: "/example",
		Stages: []shell.StatusStage{}, Timings: json.RawMessage(`{"commands":[]}`)}
	response = visit(site, "/live", session)
	assertMonitoringPage(t, response.Code, response.Body.String(), "Workers Unknown", "No stages yet",
		"Could not read worker timings.")

	status.TimingsConfigured = false
	response = visit(site, "/live", session)
	assertMonitoringPage(t, response.Code, response.Body.String(), "Live worker timings are off.",
		"Workers Unknown Live worker timings are off")
	if strings.Contains(response.Body.String(), "No workers started yet.") {
		t.Error("disabled worker timings were shown as a pending recording")
	}
}

func TestOperatorRecentRunsShowArchivedEvidenceAndLegacyTimings(t *testing.T) {
	now := time.Date(2026, 11, 27, 4, 45, 0, 0, time.UTC)
	site, _ := testSite(t, Readings{RecentRuns: func(_ context.Context, hours, limit int) ([]shell.RecentRun, time.Time, error) {
		if hours != 24 || limit != 60 {
			t.Fatalf("requested %d hours and %d records", hours, limit)
		}
		return []shell.RecentRun{
			{Owner: "acme", Repo: "widget", PR: "4", Timings: json.RawMessage(`{
				"run_summary":{"outcome":"clean","duration_seconds":10,"review_skipped":true,"skip_reason":"Only generated output changed."}
			}`)},
			{Unit: "failed-unit", Timings: json.RawMessage(`{
				"run_summary":{"outcome":"failed","duration_seconds":75,"failure_reason":"stage=setup cause=failed to clone","report_excerpt":"<script>archive text</script>"}
			}`)},
			{Unit: "legacy-unit", Timings: json.RawMessage(`{
				"commands":[{"started_at":"2026-11-27T04:00:00Z","ended_at":"2026-11-27T04:00:45Z"}]
			}`)},
			{Unit: "changes-unit", Timings: json.RawMessage(`{
				"run_summary":{"outcome":"changes-requested","failure_reason":"stage=conclude cause=blocking findings stand"}
			}`)},
			{Unit: "incomplete-unit", Timings: json.RawMessage(`{
				"run_summary":{"outcome":"incomplete","failure_reason":"stage=review cause=model_providers.gateway: provider name must not be empty"}
			}`)},
			{Unit: "superseded-unit", Timings: json.RawMessage(`{
				"run_summary":{"outcome":"superseded","failure_reason":"stage=review cause=the pull request head changed"}
			}`)},
			{Unit: "recovered-unit", Timings: json.RawMessage(`{
				"run_summary":{"outcome":"failed","salvaged":true,"report_excerpt":"Predecessor report","review_skipped":true,"skip_reason":"Predecessor reason"},
				"commands":[{"started_at":"2026-11-27T04:00:00Z","ended_at":"2026-11-27T04:00:29Z"}],
				"workers":[{"started_at":"2026-11-27T04:00:00Z","ended_at":"2026-11-27T04:00:31Z"}]
			}`)},
		}, now, nil
	}}, Settings{})
	response := visit(site, "/recent", signIn(t, site))
	body := response.Body.String()
	assertMarkup(t, body, `datetime="2026-11-27T04:45:00Z"`, "&lt;script&gt;archive text&lt;/script&gt;")
	assertMonitoringPage(t, response.Code, body, "Last 24 hours", "acme/widget #4", "Clean",
		"10s", "Only generated output changed.", "failed-unit", "Failed", "1m 15s", "During setup — failed to clone",
		"<script>archive text</script>", "legacy-unit", "Unknown", "45s (recorded steps)",
		// The skipped clean run is counted as skipped and not as Clean.
		"All 7", "Clean 0", "Changes requested 1", "Failed / incomplete 3", "Superseded / other 2", "Review skipped 1")
	summary := visibleText(enclosing(t, body, `aria-label="Recent run outcomes"`, "section"))
	for _, want := range []string{"Total 7", "Clean 0", "Changes requested 1", "Failed / incomplete 3", "Superseded / other 2", "Review skipped 1"} {
		if !strings.Contains(summary, want) {
			t.Errorf("the summary for scripts-off readers omits %q: %s", want, summary)
		}
	}

	for unit, shows := range map[string][]string{
		"acme/widget #4":  {"Clean", "Review skipped", "10s", "Only generated output changed."},
		"changes-unit":    {"Changes requested", "Reason: During conclude — blocking findings stand"},
		"incomplete-unit": {"Incomplete", "Failure: During review — model_providers.gateway: provider name must not be empty"},
		"superseded-unit": {"Superseded", "Reason: During review — the pull request head changed"},
		"recovered-unit":  {"Failed", "No duration", "No failure reason recorded."},
	} {
		card := visibleText(enclosing(t, body, unit, "article"))
		for _, want := range shows {
			if !strings.Contains(card, want) {
				t.Errorf("the %s card does not read %q: %s", unit, want, card)
			}
		}
	}
	if recovered := enclosing(t, body, "recovered-unit", "article"); strings.Contains(recovered, "Predecessor") {
		t.Errorf("recovered run showed evidence from its predecessor:\n%s", recovered)
	}
}

func TestOperatorFindingsUseAuthorRepliesAndCurrentThreadState(t *testing.T) {
	repo := shell.RepoConfig{Forge: "forgejo", Owner: "acme", Repo: "widget"}
	const url = "/repositories/forgejo/acme/widget/findings"
	site, _ := testSite(t, Readings{
		Configuration: func() (shell.ServiceConfig, []shell.RepoConfig, error) {
			return shell.ServiceConfig{}, []shell.RepoConfig{repo}, nil
		},
		FindingHistoryPullRequests: func(_ context.Context, selected shell.RepoConfig, page int) ([]shell.FindingHistoryPullRequest, bool, error) {
			if selected.Repo != repo.Repo || page != 2 {
				t.Fatalf("incorrect history query for %v, page %d", selected.Repo, page)
			}
			return []shell.FindingHistoryPullRequest{{Number: 9, Author: "Author"}, {Number: 8}}, true, nil
		},
		ReviewThreads: func(_ context.Context, _ shell.RepoConfig, number int64) ([]forge.ReviewThread, error) {
			if number == 8 {
				return nil, errors.New("temporary forge error")
			}
			opening := forge.ReviewThreadComment{User: "Minos", Body: "Finding"}
			return []forge.ReviewThread{
				{Resolved: true, Comments: []forge.ReviewThreadComment{opening}},
				{Resolved: true, Comments: []forge.ReviewThreadComment{opening, {User: "author", Body: "Rejected: documented behaviour."}}},
				{Outdated: true, Comments: []forge.ReviewThreadComment{opening, {User: "other", Body: "Rejected"}}},
				{Comments: []forge.ReviewThreadComment{opening, {User: "Author", Body: "I disagree with one detail. Looking into it."}}},
			}, nil
		},
	}, Settings{})
	session := signIn(t, site)
	home := visit(site, "/", session)
	assertMonitoringPage(t, home.Code, home.Body.String())
	assertMarkup(t, home.Body.String(), `href="`+url+`"`)
	page := visit(site, url+"?page=2", session)
	assertMonitoringPage(t, page.Code, page.Body.String(), "Finding responses for acme/widget", "#9", "#8",
		"Findings in review bodies are not counted.", "Rejected",
		"Could not load threads", "Newer pull requests", "Older pull requests",
		"Threads loaded for 1 of 2 pull requests", "the first line of the pull request author’s reply reads", "in any capitalisation")
	assertMarkup(t, page.Body.String(), "?page=3")
	counts := tableRow(t, page.Body.String(), ">#9")
	if counts["Resolved"] != "1" || counts["Rejected"] != "1" || counts["Open"] != "2" {
		t.Errorf("pull request #9 does not count one resolved, one rejected and two open threads: %q", counts)
	}
	if missing := visit(site, "/repositories/forgejo/acme/other/findings", session); missing.Code != http.StatusNotFound {
		t.Fatalf("unenrolled repository returned %d", missing.Code)
	}
}

func assertMonitoringPage(t *testing.T, code int, body string, want ...string) {
	t.Helper()
	if code != http.StatusOK {
		t.Fatalf("want successful page, got %d\n%s", code, body)
	}
	shown := visibleText(body)
	for _, value := range want {
		if !strings.Contains(shown, value) {
			t.Errorf("page does not show %q\n%s", value, shown)
		}
	}
}

// assertMarkup checks the page's markup for what no reader sees as text: a
// link's target, a form's action, a time's machine-readable value.
func assertMarkup(t *testing.T, body string, want ...string) {
	t.Helper()
	for _, value := range want {
		if !strings.Contains(body, value) {
			t.Errorf("page markup lacks %q\n%s", value, body)
		}
	}
}

func TestOverviewShowsTheReviewerForEachForge(t *testing.T) {
	site, _ := testSite(t, Readings{Configuration: func() (shell.ServiceConfig, []shell.RepoConfig, error) {
		var cfg shell.ServiceConfig
		cfg.Service.BotLogin = "default-bot"
		cfg.Forges = map[string]shell.ForgeConfig{"github": {BotLogin: "github-reviewer"}}
		return cfg, []shell.RepoConfig{
			{Forge: "github", Owner: "acme", Repo: "github-project"},
			{Forge: "forgejo", Owner: "acme", Repo: "forgejo-project"},
		}, nil
	}}, Settings{})
	response := visit(site, "/", signIn(t, site))
	if response.Code != http.StatusOK {
		t.Fatalf("overview answered %d:\n%s", response.Code, response.Body)
	}
	for _, want := range []struct{ repository, forge, reviewer string }{
		{"acme/github-project", "github", "github-reviewer"},
		{"acme/forgejo-project", "forgejo", "default-bot"},
	} {
		row := tableRow(t, response.Body.String(), ">"+want.repository+"</a>")
		if row["Forge"] != want.forge || row["Reviewer"] != want.reviewer {
			t.Errorf("%s is shown on %q reviewed by %q, want %s reviewed by %s", want.repository, row["Forge"], row["Reviewer"], want.forge, want.reviewer)
		}
	}
}

// The overview's all-clear claims only the runs it checked: where the
// listing stops at its limit, earlier runs of the day may have failed.
func TestOverviewAllClearSaysWhichRunsItChecked(t *testing.T) {
	for _, example := range []struct {
		runs int
		want string
	}{
		{2, "failed, incomplete or non-clean runs in the last 24 hours."},
		{recentLimit, "failed, incomplete or non-clean runs among the latest 60 runs in the last 24 hours (earlier runs are not checked)."},
	} {
		clean := make([]shell.RecentRun, example.runs)
		for i := range clean {
			clean[i] = shell.RecentRun{Unit: fmt.Sprintf("run-%d", i), Timings: json.RawMessage(`{"run_summary":{"outcome":"clean"}}`)}
		}
		site, _ := testSite(t, Readings{
			Status: func(context.Context) (shell.StatusDocument, error) { return shell.StatusDocument{}, nil },
			Sweep: func() (*shell.SweepDeferralDocument, error) {
				return &shell.SweepDeferralDocument{CompletedAt: time.Now().Format(time.RFC3339)}, nil
			},
			Configuration: func() (shell.ServiceConfig, []shell.RepoConfig, error) { return shell.ServiceConfig{}, nil, nil },
			RecentRuns: func(context.Context, int, int) ([]shell.RecentRun, time.Time, error) {
				return clean, time.Now(), nil
			},
		}, Settings{})
		response := visit(site, "/", signIn(t, site))
		assertMonitoringPage(t, response.Code, response.Body.String(), "Nothing needs attention", example.want)
	}
}

func TestOverviewAgreesWithQueueAboutSweepAttention(t *testing.T) {
	for _, tc := range []struct {
		label, reason, warning, state, routineReason string
		reasons, attentionReasons                    []string
		age                                          time.Duration
	}{
		{label: "healthy"},
		{label: "draft", reason: "draft", state: "Draft", routineReason: "Draft pull request"},
		{label: "work-in-progress branch", reason: `work-in-progress branch "wip/test"`, state: "WIP branch",
			reasons:       []string{`work-in-progress branch "wip/test"`, "open dependencies: acme/other#8"},
			routineReason: `work-in-progress branch "wip/test" open dependencies: acme/other#8`},
		{label: "unavailable snapshot", reason: "pull request snapshot unavailable", warning: "Could not read pull request details from the forge", state: "Unavailable"},
		{label: "unavailable dependency on a WIP branch", reason: `work-in-progress branch "wip/test"`,
			reasons: []string{`work-in-progress branch "wip/test"`, "dependency state unavailable: forge timed out"},
			warning: "dependency state unavailable: forge timed out", state: "Unavailable",
			attentionReasons: []string{`work-in-progress branch "wip/test"`}},
		{label: "stopped", reason: shell.StoppedHeadReason, warning: "Review stalled without making progress and was stopped.", state: "Stopped",
			attentionReasons: []string{"Post a review command on the pull request to clear the stop", "other admission rules still apply"}},
		{label: "stopped and draft", reason: "draft", reasons: []string{"draft", shell.StoppedHeadReason},
			warning: "Review stalled without making progress and was stopped.", state: "Stopped", attentionReasons: []string{"Draft pull request"}},
		{label: "unavailable state on a newly stopped head", reason: shell.StoppedHeadReason,
			reasons: []string{shell.StoppedHeadReason, "dependency state unavailable: forge timed out",
				`successor made no progress beyond stage "review" and published no new head or review`},
			warning: "dependency state unavailable: forge timed out", state: "Unavailable",
			attentionReasons: []string{"Review stalled without making progress and was stopped.",
				`successor made no progress beyond stage "review" and published no new head or review`}},
		{label: "stop recorded as a cause", reason: `successor made no progress beyond stage "review" and published no new head or review`,
			warning: "successor made no progress", state: "Stopped"},
		{label: "overdue", age: 20 * time.Minute, warning: "Sweep overdue"},
	} {
		t.Run(tc.label, func(t *testing.T) {
			sweep := shell.SweepDeferralDocument{CompletedAt: time.Now().Add(-tc.age).Format(time.RFC3339)}
			if tc.reason != "" {
				reasons, err := json.Marshal(tc.reasons)
				if err != nil {
					t.Fatal(err)
				}
				deferral := fmt.Sprintf(`{"deferrals":[{"owner":"acme","repo":"widget","pr":"3","reason":%q,"reasons":%s}]}`, tc.reason, reasons)
				if err := json.Unmarshal([]byte(deferral), &sweep); err != nil {
					t.Fatal(err)
				}
			}
			read := enrolled()
			read.Status = func(context.Context) (shell.StatusDocument, error) {
				return shell.StatusDocument{Sweep: &sweep}, nil
			}
			read.Sweep = func() (*shell.SweepDeferralDocument, error) { return &sweep, nil }
			read.RecentRuns = func(context.Context, int, int) ([]shell.RecentRun, time.Time, error) {
				return nil, time.Now(), nil
			}
			site, _ := testSite(t, read, Settings{})
			session := signIn(t, site)
			home, queue := visit(site, "/", session), visit(site, "/queue", session)
			if tc.warning == "" {
				assertMonitoringPage(t, home.Code, home.Body.String(), "Nothing needs attention")
				if strings.Contains(home.Body.String(), `aria-label="Needs attention"`) {
					t.Fatal("healthy overview showed an attention card")
				}
				assertMonitoringPage(t, queue.Code, queue.Body.String())
				if strings.Contains(queue.Body.String(), `id="attention"`) {
					t.Fatal("Queue showed an attention section without a failed reading or stopped head")
				}
				if tc.routineReason != "" {
					summary := visibleText(enclosing(t, home.Body.String(), "Queue &amp; sweep", "section"))
					if !strings.Contains(summary, "1 deferred") {
						t.Errorf("Overview did not count the routine deferral: %s", summary)
					}
					deferrals := enclosing(t, queue.Body.String(), `id="deferrals"`, "section")
					row := tableRow(t, deferrals, "acme/widget #3")
					if row["State"] != tc.state || row["Reason"] != tc.routineReason {
						t.Errorf("Queue other deferrals row = %v, want %q and %q", row, tc.state, tc.routineReason)
					}
				}
				return
			}
			assertMonitoringPage(t, home.Code, home.Body.String(), "Needs attention (1)", tc.warning)
			assertMonitoringPage(t, queue.Code, queue.Body.String())
			if tc.state != "" {
				attention := enclosing(t, queue.Body.String(), `id="attention"`, "section")
				row := tableRow(t, attention, "acme/widget #3")
				if row["Status"] != tc.state {
					t.Errorf("Queue attention status = %q, want %q", row["Status"], tc.state)
				}
				item := visibleText(enclosing(t, home.Body.String(), `>acme/widget #3`, "li"))
				for _, reason := range append([]string{tc.warning}, tc.attentionReasons...) {
					if !strings.Contains(row["Reason"], reason) {
						t.Errorf("Queue attention row is missing %q: %v", reason, row)
					}
					if !strings.Contains(item, reason) {
						t.Errorf("Overview attention item is missing %q: %s", reason, item)
					}
				}
				if tc.state == "Stopped" && strings.Contains(item, "a review command retries it") {
					t.Errorf("Overview promised a retry: %s", item)
				}
			} else if !strings.Contains(visibleText(queue.Body.String()), tc.warning) {
				t.Errorf("Queue did not show %q", tc.warning)
			}
			if strings.Contains(home.Body.String(), "Nothing needs attention") {
				t.Fatal("overview showed an all-clear beside a warning")
			}
			if tc.reason != "" && strings.Contains(visibleText(home.Body.String()), "1 deferred by admission") {
				t.Fatal("overview counted a pull request needing attention as a routine deferral")
			}
		})
	}
}

func TestOverviewAndDirectoryKeepValidRepositoriesAvailable(t *testing.T) {
	const blockedReviews = "New reviews are paused for every repository until all invalid repository files are fixed or removed."
	for _, tc := range []struct {
		name, content, diagnostic string
	}{
		{"unknown key", "unknown-key = true\n", "unknown TOML keys: unknown-key"},
		{"malformed TOML", "[review\n", "toml: line"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root, read, _ := configurationRoot(t)
			broken := filepath.Join(root, "repos", "aaa-broken.toml")
			if err := os.WriteFile(broken, []byte(tc.content), 0o600); err != nil {
				t.Fatal(err)
			}
			repo := filepath.Join(root, "repos", "estate.toml")
			settings := strings.Replace(fileText(t, repo), "[review]", "[review]\nmode = \"quick\"\ndepth = \"thorough\"", 1)
			if err := os.WriteFile(repo, []byte(settings), 0o600); err != nil {
				t.Fatal(err)
			}
			// The real configuration reader is exercised without polling live systemd or an archive.
			read.Status, read.Sweep, read.RecentRuns = nil, nil, nil
			read.FindingHistoryPullRequests = func(_ context.Context, selected shell.RepoConfig, _ int) ([]shell.FindingHistoryPullRequest, bool, error) {
				if selected.Path != repo || selected.Review.Mode != "quick" {
					t.Fatalf("findings used the wrong repository configuration: %+v", selected)
				}
				return nil, false, nil
			}
			site, _ := testSite(t, read, Settings{})
			session := signIn(t, site)
			response := visit(site, "/", session)
			assertMonitoringPage(t, response.Code, response.Body.String(), "Repository configuration rejected", blockedReviews, broken, tc.diagnostic,
				"Valid configuration 1 repository", "Repositories with valid configuration (1)")
			if strings.Contains(strings.ToLower(visibleText(response.Body.String())), "enrolled") {
				t.Fatal("overview reported enrolment with a rejected configuration")
			}
			row := enclosing(t, response.Body.String(), ">bfj/estate</a>", "tr")
			if !strings.Contains(visibleText(row), "Quick · Thorough depth") || tableRow(t, response.Body.String(), ">bfj/estate</a>")["Blocking severity"] != "Low" {
				t.Fatalf("valid repository lost its configured settings: %s", row)
			}
			directory := visit(site, "/repositories", session)
			assertMonitoringPage(t, directory.Code, directory.Body.String(),
				"1 repository with valid configuration.", "Repository configuration rejected", blockedReviews, broken, tc.diagnostic, "bfj/estate", "Quick · Thorough")
			if strings.Contains(strings.ToLower(visibleText(directory.Body.String())), "enrolled") {
				t.Fatal("directory reported enrolment with a rejected configuration")
			}
			const findingsPath = "/repositories/forgejo/bfj/estate/findings"
			assertMarkup(t, directory.Body.String(), `href="`+findingsPath+`">bfj/estate</a>`)
			findings := visit(site, findingsPath, session)
			assertMonitoringPage(t, findings.Code, findings.Body.String(), "No pull requests on page 1", "Inline thread outcomes will appear here once pull requests are opened for bfj/estate.")
			if err := os.Remove(repo); err != nil {
				t.Fatal(err)
			}
			otherBroken := filepath.Join(root, "repos", "bbb-broken.toml")
			if err := os.WriteFile(otherBroken, []byte(tc.content), 0o600); err != nil {
				t.Fatal(err)
			}
			response = visit(site, "/", session)
			assertMonitoringPage(t, response.Code, response.Body.String(),
				"Repository configuration rejected", blockedReviews, broken, otherBroken,
				"Valid configuration 0 repositories", "Repositories with valid configuration (0)", "No repository configurations accepted")
			directory = visit(site, "/repositories", session)
			assertMonitoringPage(t, directory.Code, directory.Body.String(),
				"Repository configurations rejected", "0 repositories with valid configuration.", blockedReviews, broken, otherBroken)
			for _, screen := range []string{response.Body.String(), directory.Body.String()} {
				if strings.Contains(strings.ToLower(visibleText(screen)), "enrolled") {
					t.Fatal("rejected configuration was shown as an empty enrolment")
				}
			}
			findings = visit(site, findingsPath, session)
			if findings.Code != http.StatusInternalServerError || !strings.Contains(visibleText(findings.Body.String()), broken) {
				t.Errorf("findings for a repository absent from a partial configuration answered %d without its diagnostic", findings.Code)
			}

			if err := os.WriteFile(repo, []byte(settings), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(broken); err != nil {
				t.Fatal(err)
			}
			for _, path := range []string{"/", "/repositories"} {
				page := visit(site, path, session)
				assertMonitoringPage(t, page.Code, page.Body.String(), blockedReviews, otherBroken)
			}

			if err := os.Remove(otherBroken); err != nil {
				t.Fatal(err)
			}
			response = visit(site, "/", session)
			assertMonitoringPage(t, response.Code, response.Body.String(), "Enrolled 1 repository", "Enrolled repositories (1)")
			directory = visit(site, "/repositories", session)
			assertMonitoringPage(t, directory.Code, directory.Body.String(), "1 enrolled repository across 1 forge.")
			for _, screen := range []string{response.Body.String(), directory.Body.String()} {
				content := strings.ToLower(visibleText(screen))
				if strings.Contains(content, "new reviews are paused") || strings.Contains(content, "valid configuration") {
					t.Fatal("blocked review state remained after every rejected file was removed")
				}
			}
		})
	}
}

func TestWalkthroughsAndOwnerAccessKeepValidRepositories(t *testing.T) {
	root, read, _ := configurationRoot(t)
	broken := filepath.Join(root, "repos", "broken.toml")
	if err := os.WriteFile(broken, []byte("unknown-key = true"), 0o600); err != nil {
		t.Fatal(err)
	}
	read.Walkthroughs = func(repo shell.RepoConfig) ([]shell.KeptWalkthrough, error) {
		if repo.Owner != "bfj" || repo.Repo != "estate" {
			t.Fatalf("read walkthroughs for an unexpected repository: %+v", repo)
		}
		return []shell.KeptWalkthrough{keptWalkthrough(12, time.Now(), "Kept walkthrough overview")}, nil
	}
	site, _ := testSite(t, read, Settings{})
	session := signIn(t, site)

	page := visit(site, "/walkthroughs", session)
	assertMonitoringPage(t, page.Code, page.Body.String(), "Repository configuration rejected", broken,
		"bfj/estate #12", "Kept walkthrough overview")
	page = visit(site, "/repositories/forgejo/bfj/estate/walkthroughs", session)
	assertMonitoringPage(t, page.Code, page.Body.String(), "Kept walkthrough overview")

	page = visit(site, "/access", session)
	body := page.Body.String()
	assertMonitoringPage(t, page.Code, body, "Repository configuration rejected", broken,
		"Repositories with valid configuration 1", "Active owner grants 0",
		"Example entries use fictional owners and repositories.")
	grants := enclosing(t, body, "Repository owner grants", "section")
	if strings.Contains(grants, "bfj/estate") || !strings.Contains(grants, "example/parcel-router") {
		t.Errorf("preview grants used the live enrolment: %s", grants)
	}
	picker := enclosing(t, body, "bfj/estate", "fieldset")
	assertMarkup(t, picker, "<fieldset", "disabled", "bfj/estate")
	if strings.Contains(picker, " checked") {
		t.Errorf("preview selected a live repository: %s", picker)
	}

	if err := os.Remove(filepath.Join(root, "repos", "estate.toml")); err != nil {
		t.Fatal(err)
	}
	page = visit(site, "/walkthroughs", session)
	assertMonitoringPage(t, page.Code, page.Body.String(), broken, "No repository configurations accepted.")
	page = visit(site, "/access", session)
	assertMonitoringPage(t, page.Code, page.Body.String(), broken, "Repositories with valid configuration 0")
}

func TestOverviewReportsUnavailableReadingsWithoutAnAllClear(t *testing.T) {
	read := enrolled()
	read.Status = func(context.Context) (shell.StatusDocument, error) { return shell.StatusDocument{}, nil }
	read.Sweep = func() (*shell.SweepDeferralDocument, error) { return nil, nil }
	read.RecentRuns = func(context.Context, int, int) ([]shell.RecentRun, time.Time, error) { return nil, time.Time{}, nil }
	site, _ := testSite(t, read, Settings{})
	response := visit(site, "/", signIn(t, site))
	assertMonitoringPage(t, response.Code, response.Body.String(), "Some checks could not be completed",
		"No sweep record is available.", "Recent run history is not configured.")
	if strings.Contains(response.Body.String(), "Nothing needs attention") {
		t.Fatal("overview reported an all-clear without a sweep or archive reading")
	}
}

func TestOverviewReportsUnknownArchivedOutcome(t *testing.T) {
	read := enrolled()
	read.Status = func(context.Context) (shell.StatusDocument, error) { return shell.StatusDocument{}, nil }
	read.Sweep = func() (*shell.SweepDeferralDocument, error) {
		return &shell.SweepDeferralDocument{CompletedAt: time.Now().Format(time.RFC3339)}, nil
	}
	read.RecentRuns = func(context.Context, int, int) ([]shell.RecentRun, time.Time, error) {
		return []shell.RecentRun{{Unit: "older-run", Timings: json.RawMessage(`{"commands":[]}`)}}, time.Now(), nil
	}
	site, _ := testSite(t, read, Settings{})
	response := visit(site, "/", signIn(t, site))
	assertMonitoringPage(t, response.Code, response.Body.String(), "1 recent run had an unknown outcome.")
	if strings.Contains(response.Body.String(), "Nothing needs attention") {
		t.Fatal("overview reported an all-clear without knowing every listed run's outcome")
	}
}
