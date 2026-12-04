package webpage

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// archivedTimings is a timing record as archive-run delivers it: commands,
// workers, phases and the run's summary.
const archivedTimings = `{
	"kind":"minos-timing-record-v1",
	"commands":[
		{"name":"setup-workspace","attempt":1,"started_at":"2026-11-27T04:00:00Z","ended_at":"2026-11-27T04:00:20Z","duration_ms":20000,"exit_status":0},
		{"name":"review","attempt":2,"started_at":"2026-11-27T04:00:20Z","ended_at":"2026-11-27T04:10:00Z","duration_ms":580000,"exit_status":3}
	],
	"workers":[
		{"label":"Explore","phase":"explore","engine":"codex","model":"gpt-6.2-sol","status":"completed","queued_ms":1500,"execution_ms":120000,
		 "started_at":"2026-11-27T04:00:30Z","ended_at":"2026-11-27T04:02:30Z"},
		{"label":"Verify finding 1","phase":"verify","engine":"claude","model":"claude-opus-5-5","status":"failed","execution_ms":300000,
		 "started_at":"2026-11-27T04:03:00Z","ended_at":"2026-11-27T04:08:00Z"}
	],
	"phases":[
		{"phase":"verify","arms":2,"wall_ms":300000,"median_arm_ms":60000,"longest_arm":{"label":"Verify finding 1","ms":300000},"straggler":true}
	],
	"run_summary":{"outcome":"incomplete","duration_seconds":600,"failure_reason":"stage=review cause=verifier stopped","report_excerpt":"Verification did not finish."}
}`

func runReadings(status shell.StatusDocument, archived []shell.RecentRun) Readings {
	return Readings{
		Status: func(context.Context) (shell.StatusDocument, error) { return status, nil },
		RecentRuns: func(context.Context, int, int) ([]shell.RecentRun, time.Time, error) {
			return archived, time.Date(2026, 11, 27, 5, 0, 0, 0, time.UTC), nil
		},
	}
}

func TestRunDetailShowsAnArchivedRunsStagesWorkersAndEnding(t *testing.T) {
	site, _ := testSite(t, runReadings(shell.StatusDocument{}, []shell.RecentRun{
		{Archive: "minos-run-widget-4-later.tar.zst", Unit: "minos-run-widget-4", Owner: "acme", Repo: "widget", PR: "4",
			Timings: json.RawMessage(`{"run_summary":{"outcome":"clean"}}`)},
		{Archive: "minos-run-widget-4-first.tar.zst", Unit: "minos-run-widget-4", Owner: "acme", Repo: "widget", PR: "4", Timings: json.RawMessage(archivedTimings)},
	}), Settings{})
	session := signIn(t, site)
	// Every run of one pull request shares its unit; the archive names the run.
	response := visit(site, "/runs/minos-run-widget-4-first.tar.zst", session)
	body := response.Body.String()
	assertMonitoringPage(t, response.Code, body,
		"acme/widget #4", "Incomplete", "During review — verifier stopped", "10m 00s",
		"setup-workspace", "review (attempt 2)", "Exit 3",
		"Explore", "gpt-6.2-sol", "Verify finding 1", "claude-opus-5-5", "claude 1 · codex 1",
		"Straggler", "Verify finding 1 · 5m 00s", "Verification did not finish.", "Timing waterfall")
	if !strings.Contains(body, `class="gantt-bar gantt-bar--danger"`) {
		t.Error("the failed worker's bar was not drawn in the danger tone")
	}
	if strings.Contains(body, "skeleton") {
		t.Error("the run detail still shows its skeleton")
	}
}

func TestRunDetailShowsALiveRunAndSaysWhenARunIsOutOfView(t *testing.T) {
	var status shell.StatusDocument
	if err := json.Unmarshal([]byte(`{"timings_configured":true,"max_concurrent":2,"runs":[
		{"unit":"","run_dir":"/example","owner":"acme","repo":"widget","pr":"3","head":"abcdef0123","started_at":"2026-11-27T04:00:00Z",
		 "stage":"review","stages":[{"name":"push-inspection","attempt":1,"state":"passed"},{"name":"review","attempt":1,"state":"running","started_at":"2026-11-27T04:00:30Z"}],
		 "timings":{"workers":[{"label":"Explore","phase":"explore","engine":"codex","status":"running","started_at":"2026-11-27T04:01:00Z"},
		   {"label":"Verify finding 2","phase":"verify","engine":"claude","status":"abandoned","started_at":"2026-11-27T04:02:00Z"}]}}
	]}`), &status); err != nil {
		t.Fatal(err)
	}
	site, _ := testSite(t, runReadings(status, nil), Settings{})
	session := signIn(t, site)
	response := visit(site, "/runs/acme-widget-pr3", session)
	body := response.Body.String()
	assertMonitoringPage(t, response.Code, body,
		"acme/widget #3", "In progress", "abcdef0123", "push-inspection", "Current stage", "Explore", "Live runs")
	// The stage now running is on the waterfall, drawn up to now, though the
	// timing record holds no stage until one ends.
	waterfall := visibleText(enclosing(t, body, "Timing waterfall", "section"))
	if !strings.Contains(waterfall, "review Stage") {
		t.Errorf("the waterfall does not show the running stage: %s", waterfall)
	}
	// A running worker counts up; one the runtime abandoned does not.
	workers := visibleText(enclosing(t, body, `cell-primary">Verify finding 2<`, "tr"))
	if strings.Contains(workers, "so far") {
		t.Errorf("the abandoned worker is still counting: %s", workers)
	}
	if explore := visibleText(enclosing(t, body, `cell-primary">Explore<`, "tr")); !strings.Contains(explore, "so far") {
		t.Errorf("the running worker shows no running time: %s", explore)
	}

	missing := visit(site, "/runs/minos-run-gone", session)
	assertMonitoringPage(t, missing.Code, missing.Body.String(), "This run is not in view", "minos-run-gone", "last 24 hours, up to 60 runs")
}

func TestRunDetailSaysWhichReadingFailed(t *testing.T) {
	read := runReadings(shell.StatusDocument{}, []shell.RecentRun{{Archive: "minos-run-widget-4-first.tar.zst", Unit: "minos-run-widget-4", Timings: json.RawMessage(archivedTimings)}})
	read.Status = func(context.Context) (shell.StatusDocument, error) {
		return shell.StatusDocument{}, errors.New("service.toml unreadable")
	}
	site, _ := testSite(t, read, Settings{})
	session := signIn(t, site)
	response := visit(site, "/runs/minos-run-widget-4-first.tar.zst", session)
	assertMonitoringPage(t, response.Code, response.Body.String(),
		"Live runs could not be read: service.toml unreadable", "Verify finding 1")
}

func TestRunDetailDistinguishesUnknownCountsFromZero(t *testing.T) {
	status := shell.StatusDocument{TimingsConfigured: true, Runs: []shell.StatusRun{
		{Unit: "unreadable", Stage: "starting", Stages: []shell.StatusStage{}, Error: "Could not read the run directory"},
		{Unit: "starting", Stage: "starting", Stages: []shell.StatusStage{}},
		{Unit: "partial-live", RunDir: "/example", Stage: "starting", Stages: []shell.StatusStage{}, Timings: json.RawMessage(`{"commands":[]}`)},
		{Unit: "known-empty", RunDir: "/example", Stage: "starting", Stages: []shell.StatusStage{}, Timings: json.RawMessage(`{"workers":[]}`)},
	}}
	read := runReadings(status, []shell.RecentRun{
		{Archive: "partial", Timings: json.RawMessage(`{"commands":[],"workers":null}`)},
		{Archive: "no-record"},
	})
	site, _ := testSite(t, read, Settings{})
	session := signIn(t, site)
	for _, example := range []struct{ id, workers, stages string }{
		{"unreadable", "Unknown", "Stage count unknown"},
		{"starting", "0", "0 stages recorded"},
		{"partial-live", "Unknown", "0 stages recorded"},
		{"known-empty", "0", "0 stages recorded"},
		{"partial", "Unknown", "0 stages recorded"},
		{"no-record", "Unknown", "Stage count unknown"},
	} {
		response := visit(site, "/runs/"+example.id, session)
		assertMonitoringPage(t, response.Code, response.Body.String(), "Dispatched workers "+example.workers, example.stages)
	}
}

func TestRunDetailDoesNotClaimAbsenceFromAReadingItCouldNotTake(t *testing.T) {
	for _, source := range []string{"live", "archive", "disabled archive"} {
		t.Run(source, func(t *testing.T) {
			read := runReadings(shell.StatusDocument{}, nil)
			want := "Archived run listings are disabled."
			switch source {
			case "live":
				read.Status = func(context.Context) (shell.StatusDocument, error) {
					return shell.StatusDocument{}, errors.New("no status connection")
				}
				want = "Live runs could not be read: no status connection"
			case "archive":
				read.RecentRuns = func(context.Context, int, int) ([]shell.RecentRun, time.Time, error) {
					return nil, time.Time{}, errors.New("no archive connection")
				}
				want = "Archived runs could not be read: no archive connection"
			default:
				read.RecentRuns = func(context.Context, int, int) ([]shell.RecentRun, time.Time, error) {
					return nil, time.Time{}, nil
				}
			}
			site, _ := testSite(t, read, Settings{})
			response := visit(site, "/runs/run-to-find", signIn(t, site))
			assertMonitoringPage(t, response.Code, response.Body.String(), "Run location unknown", "The available readings did not show run-to-find", want)
			if strings.Contains(visibleText(response.Body.String()), "No run named") {
				t.Fatal("run detail claimed absence from an unread source")
			}
		})
	}
}

func TestTimingsCompareTheWindowsRunsByPhaseAndEngine(t *testing.T) {
	quick := `{"workers":[{"label":"Explore","phase":"explore","engine":"codex","model":"gpt-6.2-sol","status":"completed","execution_ms":60000}],
		"phases":[{"phase":"explore","arms":1,"wall_ms":60000}],"run_summary":{"outcome":"clean","duration_seconds":90}}`
	site, _ := testSite(t, runReadings(shell.StatusDocument{}, []shell.RecentRun{
		{Archive: "minos-run-widget-4-first.tar.zst", Unit: "minos-run-widget-4", Owner: "acme", Repo: "widget", PR: "4", Timings: json.RawMessage(archivedTimings)},
		{Unit: "minos-run-widget-5", Owner: "acme", Repo: "widget", PR: "5", Timings: json.RawMessage(quick)},
		// No recorded duration: its five hours of activity are no run's length.
		{Unit: "minos-run-widget-6", Owner: "acme", Repo: "widget", PR: "6", Timings: json.RawMessage(`{"commands":[
			{"name":"review","started_at":"2026-11-27T00:00:00Z","ended_at":"2026-11-27T05:00:00Z"}]}`)},
	}), Settings{})
	session := signIn(t, site)
	response := visit(site, "/timings", session)
	body := response.Body.String()
	assertMonitoringPage(t, response.Code, body,
		"Median run", "1m 30s", "10m 00s", "Straggling phases",
		"verify", "explore", "1 straggling",
		"gpt-6.2-sol", "claude-opus-5-5", "acme/widget #5", "Verify finding 1",
		"Median run 1m 30s From 2 of 3 archived runs recording a duration",
		"95th percentile 10m 00s From the same 2 runs", "5h 00m of recorded activity")
	assertMarkup(t, body, `href="/runs/minos-run-widget-4-first.tar.zst"`)
	if strings.Index(body, ">verify<") > strings.Index(body, ">explore<") {
		t.Error("phases were not listed slowest first")
	}

	disabled, _ := testSite(t, Readings{RecentRuns: func(context.Context, int, int) ([]shell.RecentRun, time.Time, error) {
		return nil, time.Time{}, nil
	}}, Settings{})
	response = visit(disabled, "/timings", signIn(t, disabled))
	assertMonitoringPage(t, response.Code, response.Body.String(), "Archived run listings are disabled")
}

func keptWalkthrough(number int64, kept time.Time, overview string, files ...string) shell.KeptWalkthrough {
	walkthrough := shell.KeptWalkthrough{PullRequest: number, KeptAt: kept}
	walkthrough.Record = shell.WalkthroughRecord{
		Head: strings.Repeat("a", 40), Target: strings.Repeat("b", 40), ReviewBase: strings.Repeat("c", 40),
		Overview: overview,
		Groups:   []shell.WalkthroughGroup{{Title: "Parsing", Summary: "Reads the new header.", Files: files}},
		Diagrams: []shell.WalkthroughDiagram{{Title: "A request", Participants: []string{"Client", "Server"},
			Steps: []shell.WalkthroughStep{{From: "Client", To: "Server", Message: "GET /widget"}, {From: "Server", To: "Client", Message: "200", Reply: true}}}},
	}
	walkthrough.Record.Models.Walkthrough, walkthrough.Record.Models.Diagrams = "model-w", "model-d"
	return walkthrough
}

func TestWalkthroughsShowTheKeptWalkthroughOfEachPullRequest(t *testing.T) {
	widget := shell.RepoConfig{Forge: "forgejo", Owner: "acme", Repo: "widget"}
	widget.Walkthrough.Enabled = true
	other := shell.RepoConfig{Forge: "forgejo", Owner: "acme", Repo: "other"}
	read := enrolled(widget, other)
	read.SettingsRepositories = func() ([]shell.RepoConfig, []string, error) { return []shell.RepoConfig{widget, other}, nil, nil }
	now := time.Now()
	read.Walkthroughs = func(repo shell.RepoConfig) ([]shell.KeptWalkthrough, error) {
		if repo.Repo == "other" {
			return nil, errors.New("permission denied")
		}
		many := make([]string, 9)
		for i := range many {
			many[i] = "file" + string(rune('a'+i)) + ".go"
		}
		return []shell.KeptWalkthrough{
			keptWalkthrough(12, now.Add(-time.Minute), "Newest change.", "parse.go"),
			keptWalkthrough(9, now.Add(-time.Hour), "Older change.", many...),
			{PullRequest: 4, KeptAt: now.Add(-2 * time.Hour), Problem: "the kept walkthrough is not valid JSON"},
		}, nil
	}
	site, _ := testSite(t, read, Settings{})
	session := signIn(t, site)

	response := visit(site, "/walkthroughs", session)
	body := response.Body.String()
	assertMonitoringPage(t, response.Code, body,
		"acme/widget #12", "acme/widget #9", "Newest change.", "Parsing", "parse.go",
		"Client", "GET /widget", "model-w", "model-d", "read what changed since",
		"Walkthroughs could not be read for acme/other: permission denied", "Unreadable")
	if strings.Contains(body, "Older change.") {
		t.Error("an unchosen walkthrough was shown in full")
	}

	response = visit(site, "/walkthroughs?show=forgejo%2Facme%2Fwidget%2F9", session)
	assertMonitoringPage(t, response.Code, response.Body.String(), "Older change.", "9 files", "filei.go")

	response = visit(site, "/repositories/forgejo/acme/widget/walkthroughs?show=4", session)
	body = response.Body.String()
	assertMonitoringPage(t, response.Code, body, "#12", "the kept walkthrough is not valid JSON")
	if regexp.MustCompile(`Walkthroughs</span>\s*<span class="nav-pill">Soon`).MatchString(body) {
		t.Error("walkthroughs are still marked as coming")
	}
}

func TestWalkthroughsSayHowToKeepOneWhenNoneIsKept(t *testing.T) {
	read := enrolled(shell.RepoConfig{Forge: "forgejo", Owner: "acme", Repo: "widget"})
	read.Walkthroughs = func(shell.RepoConfig) ([]shell.KeptWalkthrough, error) { return nil, nil }
	site, _ := testSite(t, read, Settings{})
	response := visit(site, "/walkthroughs", signIn(t, site))
	assertMonitoringPage(t, response.Code, response.Body.String(), "No walkthrough is kept", "0 of 1 enrolled repository has it on")
}
