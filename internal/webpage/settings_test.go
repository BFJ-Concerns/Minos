package webpage

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// configurationRoot is a configuration directory as a deployer keeps one,
// with one enrolled repository, read and written through the service's own
// loader and settings writer.
func configurationRoot(t *testing.T) (string, Readings, Settings) {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "repos"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		"service.toml": `[service]
bot-login = "minos"

[listener]
bind = ":8919"

[forges.forgejo]
adaptation = "/opt/minos/adaptations/forgejo"
api-base = "https://forge.example"
webhook-secret-file = "/etc/minos/webhook.secret"
credential-file = "/etc/minos/forgejo.token"

# Long-lived branches everywhere.
[repositories]
work-in-progress-branch-prefixes = ["structural/"]

[runs]
dir = "/var/lib/minos/runs"
`,
		"repos/estate.toml": `forge = "forgejo"
owner = "bfj"
repo = "estate"

[review]
threshold = "Low" # the team want everything

[adaptation]
run-body = "/opt/minos/run-body/run-body"
`,
	} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root, readingsFrom(shell.NewStateReader(root)), SettingsAt(root)
}

// followed is where a redirect sends the browser, as the browser asks for it:
// without the fragment, which stays in the browser.
func followed(response *httptest.ResponseRecorder) string {
	location, _, _ := strings.Cut(response.Header().Get("Location"), "#")
	return location
}

func fileText(t *testing.T, path string) string {
	t.Helper()
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(content)
}

// settingRowHTML is the part of a settings page that shows the named setting.
func settingRowHTML(t *testing.T, body, name string) string {
	t.Helper()
	start := strings.Index(body, `id="setting-`+name+`"`)
	if start < 0 {
		t.Fatalf("the page shows no setting %s:\n%s", name, body)
	}
	end := strings.Index(body[start:], "</details>")
	return body[start : start+end]
}

// settingSummary is what a setting shows while folded: its name, where its
// value comes from and, last, the value that applies.
func settingSummary(t *testing.T, row string) string {
	t.Helper()
	return visibleText(enclosing(t, row, "</summary>", "summary"))
}

func TestSettingsPagesShowWhereEachValueComesFrom(t *testing.T) {
	_, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)

	service := visit(site, "/settings", session)
	if service.Code != http.StatusOK {
		t.Fatalf("the service's settings answered %d:\n%s", service.Code, service.Body)
	}
	body := service.Body.String()
	if shown := currentPage(t, body); shown != "Settings" {
		t.Errorf("the navigation marks %q as the page shown, want the settings", shown)
	}
	for name, shows := range map[string][]string{
		"service.bot-login":                {"Configured", `value="minos"`, "Bot username"},
		"service.status-context":           {">Default<", "Minos", "Commit status name"},
		"forges.forgejo.api-base":          {"https://forge.example", "API base URL"},
		"work-in-progress-branch-prefixes": {"Service default", "structural/", "Ignored branch prefixes"},
		"listener.bind":                    {"Restart the receiver service"},
	} {
		row := settingRowHTML(t, body, name)
		for _, want := range shows {
			if !strings.Contains(row, want) {
				t.Errorf("service %s does not show %q:\n%s", name, want, row)
			}
		}
	}
	if !strings.Contains(body, `href="/repositories/forgejo/bfj/estate/settings"`) {
		t.Error("the service's settings do not lead to the repository's")
	}

	repository := visit(site, "/repositories/forgejo/bfj/estate/settings", session)
	if repository.Code != http.StatusOK {
		t.Fatalf("the repository's settings answered %d:\n%s", repository.Code, repository.Body)
	}
	body = repository.Body.String()
	for name, shows := range map[string][]string{
		"review.threshold":                 {"Overridden", `value="Low" checked`, "Reset to default"},
		"work-in-progress-branch-prefixes": {"From service", "structural/", "Ignored branch prefixes"},
		"filing-destination":               {">Default<", "Pull request comment"},
	} {
		row := settingRowHTML(t, body, name)
		for _, want := range shows {
			if !strings.Contains(row, want) {
				t.Errorf("repository %s does not show %q:\n%s", name, want, row)
			}
		}
	}
	if strings.Contains(settingRowHTML(t, body, "adaptation.run-body"), `value="remove"`) {
		t.Error("a required setting offers to be removed")
	}
	if missing := visit(site, "/repositories/forgejo/bfj/elsewhere/settings", session); missing.Code != http.StatusNotFound {
		t.Errorf("an unenrolled repository's settings answered %d, want 404", missing.Code)
	}
}

func TestServiceSettingsDescribeBothArchiveListings(t *testing.T) {
	_, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	service := visit(site, "/settings", session)
	assertMonitoringPage(t, service.Code, service.Body.String())
	recentTimings := visibleText(settingRowHTML(t, service.Body.String(), "runs.recent-timings-command"))
	for _, want := range []string{"archived timing records since a cutoff", "inventory mode to list stored run bundles"} {
		if !strings.Contains(recentTimings, want) {
			t.Errorf("archive listing command help does not say %q: %s", want, recentTimings)
		}
	}
}

func TestSettingsPagesShowEachRoutingRolesOwnDefault(t *testing.T) {
	_, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	for _, path := range []string{"/settings", "/repositories/forgejo/bfj/estate/settings"} {
		response := visit(site, path, session)
		assertMonitoringPage(t, response.Code, response.Body.String())
		for role, want := range map[string]string{
			"exploration":          "Codex · gpt-6.1-sol · high with Claude and Codex provisioned, or Claude · claude-opus-5-5 · high with Claude and not Codex",
			"proposer":             "Codex · gpt-6.2-sol · medium with Claude and Codex provisioned, or Claude · claude-opus-5-5 · medium with Claude and not Codex",
			"verifier":             "Claude · claude-opus-5-5 · medium with Claude and Codex provisioned, or Codex · gpt-6.1-sol · medium with Codex and not Claude",
			"brief-planner":        "Codex · gpt-6.1-sol · high with Claude and Codex provisioned, or Claude · claude-opus-5-5 · high with Claude and not Codex",
			"judgement":            "Claude · claude-opus-5-5 · medium with Claude and Codex provisioned, or Codex · gpt-6.1-sol · medium with Codex and not Claude",
			"description":          "Claude · claude-opus-5-5 · medium with Claude and Codex provisioned, or Codex · gpt-6.1-sol · medium with Codex and not Claude",
			"walkthrough":          "Claude · claude-opus-5-5 · xhigh with Claude and Codex provisioned, or Codex · gpt-6.1-sol · xhigh with Codex and not Claude",
			"walkthrough-diagrams": "Antigravity · gemini-4-neon · xhigh with Antigravity provisioned; otherwise Codex · gpt-6.1-sol · xhigh with Claude and Codex provisioned, or Claude · claude-opus-5-5 · xhigh with Claude and not Codex",
		} {
			row := settingRowHTML(t, response.Body.String(), "routing."+role)
			if summary := settingSummary(t, row); !strings.HasSuffix(summary, " "+want) {
				t.Errorf("%s routing.%s summary = %q, want suffix %q", path, role, summary, want)
			}
			for _, option := range []string{`<option value="claude">Claude</option>`, `<option value="codex">Codex</option>`, `<option value="agy">Antigravity</option>`} {
				if !strings.Contains(row, option) {
					t.Errorf("%s routing.%s engine choices lack %s", path, role, option)
				}
			}
		}
	}
}

func TestRepositorySettingChangedOnThePageIsWrittenToItsFile(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	page := "/repositories/forgejo/bfj/estate/settings"
	path := filepath.Join(root, "repos", "estate.toml")

	saved := submit(site, page, url.Values{"setting": {"review.threshold"}, "value": {"Medium"}, "action": {"set"}}, session)
	if saved.Code != http.StatusSeeOther || saved.Header().Get("Location") != page+"?saved=review.threshold#setting-review.threshold" {
		t.Fatalf("a saved change answered %d to %q:\n%s", saved.Code, saved.Header().Get("Location"), saved.Body)
	}
	if got := fileText(t, path); !strings.Contains(got, `threshold = "Medium" # the team want everything`) {
		t.Errorf("the repository file does not hold the change beside the deployer's comment:\n%s", got)
	}
	shown := visit(site, followed(saved), session).Body.String()
	row := settingRowHTML(t, shown, "review.threshold")
	tag, _, _ := strings.Cut(row, ">")
	if !strings.HasSuffix(tag, " open") || !strings.Contains(row, "Saved Blocking severity to estate.toml. Applies to the next review run.") {
		t.Errorf("the saved confirmation is not visible in the setting's open panel:\n%s", row)
	}

	override := submit(site, page, url.Values{"setting": {"work-in-progress-branch-prefixes"}, "value": {`["wip/"]`}, "action": {"set"}}, session)
	if override.Code != http.StatusSeeOther {
		t.Fatalf("an override answered %d:\n%s", override.Code, override.Body)
	}
	row = settingRowHTML(t, visit(site, page, session).Body.String(), "work-in-progress-branch-prefixes")
	if !strings.Contains(row, "Overridden") || !strings.Contains(row, "Service default:") || !strings.Contains(row, "structural/") {
		t.Errorf("the override is not shown over the service-wide value:\n%s", row)
	}

	removed := submit(site, page, url.Values{"setting": {"work-in-progress-branch-prefixes"}, "action": {"remove"}}, session)
	if removed.Code != http.StatusSeeOther {
		t.Fatalf("a removal answered %d:\n%s", removed.Code, removed.Body)
	}
	if got := fileText(t, path); strings.Contains(got, "wip/") {
		t.Errorf("the removed override is still in the file:\n%s", got)
	}
	if shown := visit(site, followed(removed), session).Body.String(); !strings.Contains(shown, "now using the service default") {
		t.Errorf("the page does not say what applies after the removal:\n%s", shown)
	}
}

func TestSettingTheLoaderRefusesIsShownBackAndNothingWritten(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	service := filepath.Join(root, "service.toml")
	before := fileText(t, service)

	for _, refused := range []struct {
		form url.Values
		says string
	}{
		{url.Values{"setting": {"runs.max-concurrent"}, "value": {"64"}, "action": {"set"}}, "max-concurrent must be between 1 and 8"},
		{url.Values{"setting": {"runs.max-concurrent"}, "value": {"several"}, "action": {"set"}}, "runs.max-concurrent takes a whole number"},
		{url.Values{"setting": {"service.bot-login"}, "action": {"remove"}}, "Bot username is required"},
		{url.Values{"setting": {"filing-destination"}, "value": {`{kind = "file"`}, "action": {"set"}}, "is not a TOML value"},
		{url.Values{"setting": {"runs.unknown"}, "value": {"1"}, "action": {"set"}}, "Unknown setting"},
	} {
		response := submit(site, "/settings", refused.form, session)
		body := response.Body.String()
		if response.Code != http.StatusUnprocessableEntity || !strings.Contains(body, refused.says) {
			t.Errorf("%v answered %d, want the refusal %q:\n%s", refused.form, response.Code, refused.says, body)
			continue
		}
		name := refused.form.Get("setting")
		if name == "runs.unknown" {
			if !strings.Contains(refusalText(body), refused.says) {
				t.Errorf("unknown setting has no page-level refusal: %s", body)
			}
			continue
		}
		row := settingRowHTML(t, body, name)
		if !strings.Contains(row, refused.says) || strings.Count(body, `role="alert"`) != 1 ||
			!strings.Contains(row, `aria-describedby="refusal-`+name+`"`) {
			t.Errorf("the refusal is not shown once and associated with %s: %s", name, row)
		}
		if name == "runs.max-concurrent" {
			if !hasAttribute(row, "open") || !strings.Contains(row, `aria-invalid="true"`) {
				t.Errorf("the refused setting is not shown open with what was typed:\n%s", row)
			}
			if !strings.Contains(row, `value="`+refused.form.Get("value")+`"`) {
				t.Errorf("the refused value is not kept in its field:\n%s", row)
			}
		}
	}
	if after := fileText(t, service); after != before {
		t.Errorf("a refused change reached service.toml:\n%s", after)
	}
}

func TestServiceWideRoutingChangedOnThePageReachesEveryRepository(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	response := submit(site, "/settings", url.Values{"setting": {"routing.verifier"}, "value": {`{engine = "claude", effort = "high"}`}, "action": {"set"}}, session)
	if response.Code != http.StatusSeeOther {
		t.Fatalf("a service-wide route answered %d:\n%s", response.Code, response.Body)
	}
	if got := fileText(t, filepath.Join(root, "service.toml")); !strings.Contains(got, "[routing.verifier]\neffort = \"high\"\nengine = \"claude\"\n") || strings.Contains(got, "repositories.routing") {
		t.Errorf("service.toml does not hold the route at its root:\n%s", got)
	}
	_, repos, err := read.Configuration()
	if err != nil {
		t.Fatal(err)
	}
	if got := repos[0].Routing.Verifier; got != (shell.RoleRouting{Engine: "claude", Effort: "high"}) {
		t.Errorf("the repository's verifier routing = %+v, want the service-wide route", got)
	}
	row := settingRowHTML(t, visit(site, "/repositories/forgejo/bfj/estate/settings", session).Body.String(), "routing.verifier")
	if !strings.Contains(row, "From service") || !strings.Contains(row, "Claude · high effort") {
		t.Errorf("the repository does not show the route as inherited from service:\n%s", row)
	}
}

func TestChoiceAtItsDefaultOpensOnTheDefault(t *testing.T) {
	_, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	row := settingRowHTML(t, visit(site, "/settings", session).Body.String(), "review.threshold")
	if !strings.Contains(row, `value="High" checked`) || strings.Contains(row, `value="Critical" checked`) {
		t.Errorf("the threshold at its default does not open on High:\n%s", row)
	}
}

func TestChoiceSetEmptyOpensOnTheDefaultItResolvesTo(t *testing.T) {
	root, read, write := configurationRoot(t)
	path := filepath.Join(root, "repos", "estate.toml")
	if err := os.WriteFile(path, []byte(strings.Replace(fileText(t, path), `threshold = "Low"`, `threshold = ""`, 1)), 0o644); err != nil {
		t.Fatal(err)
	}
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	row := settingRowHTML(t, visit(site, "/repositories/forgejo/bfj/estate/settings", session).Body.String(), "review.threshold")
	if !strings.Contains(row, `value="High" checked`) || !strings.HasSuffix(settingSummary(t, row), " High") {
		t.Errorf("an empty threshold, which the loader resolves to High, does not open on High:\n%s", row)
	}
}

func TestSwitchSetOnThePageIsWrittenAsABoolean(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	page := "/repositories/forgejo/bfj/estate/settings"
	if row := settingRowHTML(t, visit(site, page, session).Body.String(), "review.file-safeguard-requests"); !strings.Contains(row, `value="false" checked`) {
		t.Errorf("the switch at its default does not open on Off (false):\n%s", row)
	}
	response := submit(site, page, url.Values{"setting": {"review.file-safeguard-requests"}, "value": {"true"}, "action": {"set"}}, session)
	if response.Code != http.StatusSeeOther {
		t.Fatalf("turning the switch on answered %d:\n%s", response.Code, response.Body)
	}
	if got := fileText(t, filepath.Join(root, "repos", "estate.toml")); !strings.Contains(got, "file-safeguard-requests = true\n") {
		t.Errorf("the repository file does not hold the switch as a boolean:\n%s", got)
	}
}

// The walkthrough's two switches are listed for a repository, each off at
// its default, and either set on the page is written to the repository's
// [walkthrough] table.
func TestWalkthroughSwitchesAreListedAndSaved(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	page := "/repositories/forgejo/bfj/estate/settings"
	body := visit(site, page, session).Body.String()
	for _, name := range []string{"walkthrough.enabled", "walkthrough.diagrams"} {
		if row := settingRowHTML(t, body, name); !strings.Contains(row, `value="false" checked`) {
			t.Errorf("%s at its default does not open on Off (false):\n%s", name, row)
		}
		response := submit(site, page, url.Values{"setting": {name}, "value": {"true"}, "action": {"set"}}, session)
		if response.Code != http.StatusSeeOther {
			t.Fatalf("turning %s on answered %d:\n%s", name, response.Code, response.Body)
		}
	}
	if got := fileText(t, filepath.Join(root, "repos", "estate.toml")); !strings.Contains(got, "[walkthrough]\n") || !strings.Contains(got, "enabled = true\n") || !strings.Contains(got, "diagrams = true\n") {
		t.Errorf("the repository file does not hold both walkthrough switches:\n%s", got)
	}
}

func TestOneEngineConcurrencySetFromTheDefaultsIsSaved(t *testing.T) {
	for _, engine := range []string{"claude", "codex"} {
		t.Run(engine, func(t *testing.T) {
			root, read, write := configurationRoot(t)
			site, _ := testSite(t, read, write)
			session := signIn(t, site)
			response := submit(site, "/settings", url.Values{"setting": {"ensemble.concurrency-" + engine}, "value": {"3"}, "action": {"set"}}, session)
			if response.Code != http.StatusSeeOther {
				t.Fatalf("setting %s's concurrency alone answered %d:\n%s", engine, response.Code, response.Body)
			}
			cfg, err := shell.LoadServiceConfig(root)
			wantClaude, wantCodex := 2, 3
			if engine == "claude" {
				wantClaude, wantCodex = 3, 2
			}
			if err != nil || cfg.Ensemble.ConcurrencyClaude != wantClaude || cfg.Ensemble.ConcurrencyCodex != wantCodex {
				t.Fatalf("concurrency = %d/%d (%v), want %d/%d", cfg.Ensemble.ConcurrencyClaude, cfg.Ensemble.ConcurrencyCodex, err, wantClaude, wantCodex)
			}
		})
	}
}

func TestSettingsPagesCanRepairInvalidConfiguration(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	servicePath := filepath.Join(root, "service.toml")
	repoPath := filepath.Join(root, "repos", "estate.toml")

	// Another file with unreadable enrolment must not block either editor.
	if err := os.WriteFile(filepath.Join(root, "repos", "broken.toml"), []byte("["), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(repoPath, []byte(strings.Replace(fileText(t, repoPath), `threshold = "Low"`, `threshold = "Hgh"`, 1)), 0o644); err != nil {
		t.Fatal(err)
	}
	const page = "/repositories/forgejo/bfj/estate/settings"
	service := visit(site, "/settings", session)
	assertMonitoringPage(t, service.Code, service.Body.String(), "broken.toml")
	assertMarkup(t, service.Body.String(), `href="`+page+`"`)
	repository := visit(site, page, session)
	assertMonitoringPage(t, repository.Code, repository.Body.String(), "not one of the options", "Hgh")
	saved := submit(site, page, url.Values{"setting": {"review.threshold"}, "value": {"High"}}, session)
	if saved.Code != http.StatusSeeOther || !strings.Contains(fileText(t, repoPath), `threshold = "High"`) {
		t.Fatalf("correcting the repository answered %d:\n%s", saved.Code, saved.Body)
	}

	if err := os.Remove(filepath.Join(root, "repos", "broken.toml")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(servicePath, []byte(fileText(t, servicePath)+"max-concurrent = -1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	service = visit(site, "/settings", session)
	assertMonitoringPage(t, service.Code, service.Body.String())
	assertMarkup(t, service.Body.String(), `value="-1"`)
	saved = submit(site, "/settings", url.Values{"setting": {"runs.max-concurrent"}, "value": {"0"}}, session)
	if saved.Code != http.StatusSeeOther {
		t.Fatalf("correcting the service answered %d:\n%s", saved.Code, saved.Body)
	}
	service = visit(site, followed(saved), session)
	row := settingRowHTML(t, service.Body.String(), "runs.max-concurrent")
	if !strings.HasSuffix(settingSummary(t, row), " 1") || !strings.Contains(row, `value="0"`) {
		t.Errorf("effective and written concurrency values were not both shown:\n%s", row)
	}
}

func TestSettingsRefusalHidesAPreviousSaveNotice(t *testing.T) {
	_, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	saved := submit(site, "/settings", url.Values{"setting": {"runs.max-concurrent"}, "value": {"2"}}, session)
	get := visit(site, followed(saved), session)
	assertMonitoringPage(t, get.Code, get.Body.String(), "Saved Concurrent review runs")
	assertMarkup(t, get.Body.String(), `action="/settings#setting-runs.max-concurrent"`)
	refused := submit(site, followed(saved), url.Values{"setting": {"runs.max-concurrent"}, "value": {"-1"}}, session)
	if refused.Code != http.StatusUnprocessableEntity ||
		!strings.Contains(refused.Body.String(), "runs max-concurrent must be between") ||
		strings.Contains(refused.Body.String(), "Saved Concurrent review runs") {
		t.Fatalf("refusal answered %d:\n%s", refused.Code, refused.Body)
	}
}

func TestSettingsPagesCanRepairTwoInvalidFilesInEitherOrder(t *testing.T) {
	for _, first := range []string{"service", "repository"} {
		t.Run(first+" first", func(t *testing.T) {
			root, read, write := configurationRoot(t)
			site, _ := testSite(t, read, write)
			session := signIn(t, site)
			servicePath := filepath.Join(root, "service.toml")
			repoPath := filepath.Join(root, "repos", "estate.toml")
			badService := fileText(t, servicePath) + "max-concurrent = -1\n"
			badRepo := strings.Replace(fileText(t, repoPath), `threshold = "Low"`, `threshold = "Hgh"`, 1)
			for path, content := range map[string]string{servicePath: badService, repoPath: badRepo} {
				if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
					t.Fatal(err)
				}
			}

			const repoPage = "/repositories/forgejo/bfj/estate/settings"
			// Each edited file still has to pass its own validation.
			bad := submit(site, "/settings", url.Values{"setting": {"runs.max-concurrent"}, "value": {"-2"}}, session)
			if bad.Code != http.StatusUnprocessableEntity || !strings.Contains(refusalText(bad.Body.String()), "runs max-concurrent") || fileText(t, servicePath) != badService {
				t.Fatalf("invalid service edit answered %d or reached the file", bad.Code)
			}
			bad = submit(site, repoPage, url.Values{"setting": {"adaptation.run-body"}, "value": {""}}, session)
			if bad.Code != http.StatusUnprocessableEntity || !strings.Contains(refusalText(bad.Body.String()), "adaptation.run-body are required") || fileText(t, repoPath) != badRepo {
				t.Fatalf("invalid repository edit answered %d or reached the file", bad.Code)
			}

			repairService := func() {
				response := submit(site, "/settings", url.Values{"setting": {"runs.max-concurrent"}, "value": {"2"}}, session)
				if response.Code != http.StatusSeeOther {
					t.Errorf("correcting service.toml answered %d: %s", response.Code, refusalText(response.Body.String()))
				}
			}
			repairRepo := func() {
				response := submit(site, repoPage, url.Values{"setting": {"review.threshold"}, "value": {"High"}}, session)
				if response.Code != http.StatusSeeOther {
					t.Errorf("correcting repository settings answered %d: %s", response.Code, refusalText(response.Body.String()))
				}
			}
			if first == "service" {
				repairService()
				repairRepo()
			} else {
				repairRepo()
				repairService()
			}
			cfg, err := shell.LoadServiceConfig(root)
			if err != nil || cfg.MaxConcurrentRuns() != 2 {
				t.Fatalf("service did not load the correction: %v", err)
			}
			repos, err := shell.LoadRepoConfigs(cfg)
			if err != nil || len(repos) != 1 || repos[0].Review.Threshold != "High" {
				t.Fatalf("repository did not load the correction: %v", err)
			}
		})
	}
}

// refusalText extracts the operator-facing loader error from the page.
func refusalText(body string) string {
	_, message, _ := strings.Cut(body, `role="alert">`)
	message, _, _ = strings.Cut(message, "</p>")
	return message
}

func TestSettingsIndexNamesLoaderRefusalAfterSavingAnotherFile(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	path := filepath.Join(root, "repos", "estate.toml")
	original := fileText(t, path)
	if err := os.WriteFile(path, []byte(strings.Replace(original, `threshold = "Low"`, `threshold = "Hgh"`, 1)), 0o644); err != nil {
		t.Fatal(err)
	}

	saved := submit(site, "/settings", url.Values{"setting": {"runs.max-concurrent"}, "value": {"2"}}, session)
	if saved.Code != http.StatusSeeOther {
		t.Fatalf("independent service setting answered %d: %s", saved.Code, saved.Body)
	}
	index := visit(site, followed(saved), session)
	const repoPage = "/repositories/forgejo/bfj/estate/settings"
	assertMonitoringPage(t, index.Code, index.Body.String(), "Saved Concurrent review runs", path+": review.threshold must be")
	assertMarkup(t, index.Body.String(), `href="`+repoPage+`"`)

	repaired := submit(site, repoPage, url.Values{"setting": {"review.threshold"}, "value": {"High"}}, session)
	if repaired.Code != http.StatusSeeOther {
		t.Fatalf("repository repair answered %d: %s", repaired.Code, repaired.Body)
	}
	index = visit(site, "/settings", session)
	if index.Code != http.StatusOK || strings.Contains(index.Body.String(), "Configuration problem") {
		t.Fatalf("index still reports a loader error after repair: %s", index.Body)
	}
}

func TestSettingsIndexShowsEachConfigurationFaultOnce(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	var paths []string
	for _, name := range []string{"first", "second"} {
		path := filepath.Join(root, "repos", name+".toml")
		if err := os.WriteFile(path, []byte("forge = \"forgejo\"\nrepo = \"missing-owner\"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		paths = append(paths, path)
	}
	index := visit(site, "/settings", session)
	for _, path := range paths {
		if count := strings.Count(index.Body.String(), path); index.Code != http.StatusOK || count != 1 {
			t.Fatalf("index answered %d and listed the repository fault for %s %d times", index.Code, path, count)
		}
	}

	servicePath := filepath.Join(root, "service.toml")
	if err := os.WriteFile(servicePath, []byte(fileText(t, servicePath)+"max-concurrent = -1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	refused := submit(site, "/settings", url.Values{"setting": {"runs.recent-timings-cache-seconds"}, "value": {"2"}}, session)
	page := refused.Body.String()
	row := settingRowHTML(t, page, "runs.recent-timings-cache-seconds")
	const fault = "runs max-concurrent must be"
	if count := strings.Count(page, fault); refused.Code != http.StatusUnprocessableEntity || count != 1 || !strings.Contains(row, fault) {
		t.Fatalf("settings refusal answered %d and listed the fault %d times, row %q", refused.Code, count, row)
	}
}

func TestSettingsPagesSaveAndInheritReviewPublicationSettings(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	const repository = "/repositories/forgejo/bfj/estate/settings"
	service := visit(site, "/settings", session)
	assertMonitoringPage(t, service.Code, service.Body.String(), "review.commit-status", "review.request-changes-rounds")

	for _, test := range []struct{ page, key, value string }{
		{"/settings", "review.commit-status", "true"},
		{"/settings", "review.request-changes-rounds", "5"},
		{repository, "review.commit-status", "false"},
	} {
		saved := submit(site, test.page, url.Values{"setting": {test.key}, "value": {test.value}}, session)
		if saved.Code != http.StatusSeeOther {
			t.Fatalf("saving %s answered %d: %s", test.key, saved.Code, saved.Body)
		}
	}
	cfg, err := shell.LoadServiceConfig(root)
	if err != nil {
		t.Fatal(err)
	}
	repo, err := shell.FindRepoConfig(cfg, shell.Facts{Forge: "forgejo", Owner: "bfj", Repo: "estate"})
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Repositories.Review.CommitStatus || repo.Review.CommitStatus || repo.Review.RequestChangesRounds == nil || *repo.Review.RequestChangesRounds != 5 {
		t.Fatalf("service and repository settings loaded as %#v and %#v", cfg.Repositories.Review, repo.Review)
	}
	bad := submit(site, repository, url.Values{"setting": {"review.request-changes-rounds"}, "value": {"0"}}, session)
	if bad.Code != http.StatusUnprocessableEntity || !strings.Contains(bad.Body.String(), "review.request-changes-rounds must be positive") {
		t.Fatalf("zero threshold answered %d: %s", bad.Code, bad.Body)
	}
}

func TestReviewModeIsChosenOnTheRepositoryPage(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	page := "/repositories/forgejo/bfj/estate/settings"
	row := settingRowHTML(t, visit(site, page, session).Body.String(), "review.mode")
	if !strings.Contains(row, `value="specialist" checked`) || !strings.Contains(row, `value="quick"`) || !strings.Contains(row, `value="automatic"`) {
		t.Errorf("the review mode does not open on the specialist review with quick and automatic offered:\n%s", row)
	}
	response := submit(site, page, url.Values{"setting": {"review.mode"}, "value": {"quick"}, "action": {"set"}}, session)
	if response.Code != http.StatusSeeOther {
		t.Fatalf("choosing the quick review answered %d:\n%s", response.Code, response.Body)
	}
	if got := fileText(t, filepath.Join(root, "repos", "estate.toml")); !strings.Contains(got, `mode = "quick"`) {
		t.Errorf("the repository file does not hold the quick review:\n%s", got)
	}
}

func TestSettingsShowAProseDefaultOnceInTheSummary(t *testing.T) {
	_, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	response := visit(site, "/settings", signIn(t, site))
	assertMonitoringPage(t, response.Code, response.Body.String())
	row := settingRowHTML(t, response.Body.String(), "listener.status-token-file")
	summary := settingSummary(t, row)
	if !strings.HasSuffix(summary, "Not set (status endpoints are disabled).") || strings.Contains(summary, "Default: Not set") {
		t.Errorf("prose default is shown as %q", summary)
	}
}

func TestStructuredSettingFormsSaveAndReloadCleanly(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	const page = "/repositories/forgejo/bfj/estate/settings"

	// 1. Push inspection outcomes checkboxes (full is always included).
	resp := submit(site, page, url.Values{
		"setting": {"push-inspection.outcomes"},
		"format":  {"structured"},
		"outcome": {"increment"},
	}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("push-inspection.outcomes answered %d: %s", resp.Code, resp.Body)
	}

	// 2. Ignored branch prefixes (one per line).
	resp = submit(site, page, url.Values{
		"setting": {"work-in-progress-branch-prefixes"},
		"format":  {"structured"},
		"lines":   {"wip/\n\n  draft/  \n"},
	}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("work-in-progress-branch-prefixes answered %d: %s", resp.Code, resp.Body)
	}

	// 3. Model routing structured fields.
	resp = submit(site, page, url.Values{
		"setting":        {"routing.verifier"},
		"format":         {"structured"},
		"routing_engine": {"claude"},
		"routing_model":  {"claude-opus-5-5"},
		"routing_effort": {"high"},
	}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("routing.verifier answered %d: %s", resp.Code, resp.Body)
	}

	// 4. Filing destination (file with repo and path, then switching to pull-request-comment ignores leftover repo/path).
	resp = submit(site, page, url.Values{
		"setting":           {"filing-destination"},
		"format":            {"structured"},
		"filing_kind":       {"file"},
		"filing_repository": {"bfj/estate-annexe"},
		"filing_path":       {"ISSUES.md"},
	}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("filing-destination file answered %d: %s", resp.Code, resp.Body)
	}

	// 5. Admission rules structured form.
	resp = submit(site, page, url.Values{
		"setting":                  {"admission"},
		"format":                   {"structured"},
		"admission_drafts":         {"any"},
		"admission_allow_forks":    {"true"},
		"admission_labels":         {"ready\nreview"},
		"admission_exclude_labels": {"skip"},
		"admission_authors":        {"alice"},
		"admission_base_branches":  {"main"},
		"admission_title_pattern":  {"^(feat|fix)"},
		"admission_paths":          {"internal/\n*.go"},
	}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("admission answered %d: %s", resp.Code, resp.Body)
	}

	// 6. Markers structured form.
	resp = submit(site, page, url.Values{
		"setting":                {"markers"},
		"format":                 {"structured"},
		"marker_kind_in-flight":  {"label"},
		"marker_value_in-flight": {"reviewing"},
		"marker_kind_clean":      {"reaction"},
		"marker_value_clean":     {"rocket"},
		"marker_kind_attention":  {"label"},
		"marker_value_attention": {"needs-attention"},
	}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("markers answered %d: %s", resp.Code, resp.Body)
	}

	// 7. Guidance sources structured form.
	resp = submit(site, page, url.Values{
		"setting":       {"guidance-sources"},
		"format":        {"structured"},
		"guidance_path": {"AGENTS.md", "docs/standards.md", ""},
		"guidance_repo": {"", "bfj/handbook", ""},
	}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("guidance-sources answered %d: %s", resp.Code, resp.Body)
	}

	// 8. Filing path rules: rows in order, one glob to a line with its
	// spaces and commas kept.
	resp = submit(site, page, url.Values{
		"setting":                {"filing-rules"},
		"format":                 {"structured"},
		"filing_rule_match":      {"docs/User Guide/**\r\n  data/a,b/** \n\n*.md", "internal/**"},
		"filing_rule_kind":       {"directory", "issue"},
		"filing_rule_repository": {"", "bfj/estate-annexe"},
		"filing_rule_path":       {"notes/findings", "ignored"},
	}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("filing-rules answered %d: %s", resp.Code, resp.Body)
	}

	cfg, err := shell.LoadServiceConfig(root)
	if err != nil {
		t.Fatal(err)
	}
	repo, err := shell.FindRepoConfig(cfg, shell.Facts{Forge: "forgejo", Owner: "bfj", Repo: "estate"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(repo.PushInspection.Outcomes, ",") != "increment,full" {
		t.Errorf("push-inspection.outcomes = %v, want [increment full]", repo.PushInspection.Outcomes)
	}
	if strings.Join(repo.WorkInProgressBranchPrefixes, ",") != "wip/,draft/" {
		t.Errorf("work-in-progress-branch-prefixes = %v, want [wip/ draft/]", repo.WorkInProgressBranchPrefixes)
	}
	if repo.Routing.Verifier != (shell.RoleRouting{Engine: "claude", Model: "claude-opus-5-5", Effort: "high"}) {
		t.Errorf("routing.verifier = %+v", repo.Routing.Verifier)
	}
	if repo.FilingDestination != (shell.FilingDestination{Kind: "file", Repository: "bfj/estate-annexe", Path: "ISSUES.md"}) {
		t.Errorf("filing-destination = %+v", repo.FilingDestination)
	}
	if repo.Admission.Drafts != "any" || !repo.Admission.AllowForks || len(repo.Admission.Labels) != 2 || repo.Admission.TitlePattern != "^(feat|fix)" || len(repo.Admission.Paths) != 2 {
		t.Errorf("admission = %+v", repo.Admission)
	}
	if repo.Markers.InFlight == nil || repo.Markers.InFlight.Label != "reviewing" || repo.Markers.Clean == nil || repo.Markers.Clean.Reaction != "rocket" || repo.Markers.Attention == nil || repo.Markers.Attention.Label != "needs-attention" {
		t.Errorf("markers = %+v", repo.Markers)
	}
	if len(repo.GuidanceSources) != 2 || repo.GuidanceSources[1] != (shell.GuidanceSource{Repository: "bfj/handbook", Path: "docs/standards.md"}) {
		t.Errorf("guidance-sources = %+v", repo.GuidanceSources)
	}
	if want := []shell.FilingRule{
		{Match: []string{"docs/User Guide/**", "data/a,b/**", "*.md"}, FilingDestination: shell.FilingDestination{Kind: "directory", Path: "notes/findings"}},
		{Match: []string{"internal/**"}, FilingDestination: shell.FilingDestination{Kind: "issue", Repository: "bfj/estate-annexe"}},
	}; !reflect.DeepEqual(repo.FilingRules, want) {
		t.Errorf("filing-rules = %+v, want %+v", repo.FilingRules, want)
	}

	// Verify human-readable summaries render on reload.
	rendered := visit(site, page, session).Body.String()
	for name, want := range map[string]string{
		"push-inspection.outcomes":         "Incremental · Full review",
		"work-in-progress-branch-prefixes": "wip/, draft/",
		"routing.verifier":                 "Claude · claude-opus-5-5 · high effort",
		"filing-destination":               "File: ISSUES.md (bfj/estate-annexe)",
		"admission":                        "Ready and draft PRs · Forks allowed · Labels: ready, review",
		"markers":                          `While reviewing: label "reviewing" · When clean: rocket reaction`,
		"guidance-sources":                 "AGENTS.md, bfj/handbook:docs/standards.md",
		"filing-rules":                     "docs/User Guide/**, data/a,b/**, *.md → Directory: notes/findings · internal/** → Issue on bfj/estate-annexe",
	} {
		summary := settingSummary(t, settingRowHTML(t, rendered, name))
		if !strings.Contains(summary, want) {
			t.Errorf("%s summary = %q, want %q", name, summary, want)
		}
	}

	// The saved rules come back into the editor one glob to a line, so
	// saving them again unchanged writes the same globs.
	editor := settingRowHTML(t, rendered, "filing-rules")
	if !strings.Contains(editor, ">docs/User Guide/**\ndata/a,b/**\n*.md</textarea>") {
		t.Errorf("the saved rule's globs are not one to a line in the editor:\n%s", editor)
	}

	// Switching filing-destination back to pull-request-comment ignores leftover repo/path inputs.
	resp = submit(site, page, url.Values{
		"setting":           {"filing-destination"},
		"format":            {"structured"},
		"filing_kind":       {"pull-request-comment"},
		"filing_repository": {"bfj/estate-annexe"},
		"filing_path":       {"ISSUES.md"},
	}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("switching filing-destination to pull-request-comment answered %d: %s", resp.Code, resp.Body)
	}
	repo, err = shell.FindRepoConfig(cfg, shell.Facts{Forge: "forgejo", Owner: "bfj", Repo: "estate"})
	if err != nil {
		t.Fatal(err)
	}
	if repo.FilingDestination != (shell.FilingDestination{Kind: "pull-request-comment"}) {
		t.Errorf("filing-destination after switch = %+v", repo.FilingDestination)
	}

	// A rule the loader refuses is not written, and the editor shows the
	// rows as they were typed.
	resp = submit(site, page, url.Values{
		"setting":                {"filing-rules"},
		"format":                 {"structured"},
		"filing_rule_match":      {"src/**"},
		"filing_rule_kind":       {"issue"},
		"filing_rule_repository": {""},
		"filing_rule_path":       {""},
	}, session)
	if resp.Code == http.StatusSeeOther {
		t.Fatal("a path rule sending issues to no repository was accepted")
	}
	refused := settingRowHTML(t, resp.Body.String(), "filing-rules")
	if !strings.Contains(refused, ">src/**</textarea>") || !strings.Contains(refused, `value="issue" selected`) {
		t.Errorf("the refused rule is not shown as typed:\n%s", refused)
	}
	repo, err = shell.FindRepoConfig(cfg, shell.Facts{Forge: "forgejo", Owner: "bfj", Repo: "estate"})
	if err != nil {
		t.Fatal(err)
	}
	if len(repo.FilingRules) != 2 {
		t.Errorf("filing-rules after a refused edit = %+v, want the two saved rules", repo.FilingRules)
	}
}

func TestFilingRulesEditorRefusesUnfinishedRules(t *testing.T) {
	root, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	const page = "/repositories/forgejo/bfj/estate/settings"

	form := url.Values{
		"setting":                {"filing-rules"},
		"format":                 {"structured"},
		"filing_rule_match":      {"docs/**"},
		"filing_rule_kind":       {"none"},
		"filing_rule_repository": {""},
		"filing_rule_path":       {""},
	}
	if resp := submit(site, page, form, session); resp.Code != http.StatusSeeOther {
		t.Fatalf("saving a complete rule answered %d: %s", resp.Code, resp.Body)
	}
	repoPath := filepath.Join(root, "repos", "estate.toml")
	saved := fileText(t, repoPath)

	form["filing_rule_match"][0] = " \r\n "
	for _, kind := range []string{"none", "pull-request-comment"} {
		form["filing_rule_kind"][0] = kind
		resp := submit(site, page, form, session)
		if resp.Code == http.StatusSeeOther || !strings.Contains(resp.Body.String(), "Enter at least one path pattern for filing rule 1") {
			t.Fatalf("unfinished %s rule answered %d without a refusal: %s", kind, resp.Code, resp.Body)
		}
		editor := settingRowHTML(t, resp.Body.String(), "filing-rules")
		if !strings.Contains(editor, `value="`+kind+`" selected`) || !strings.Contains(editor, `aria-invalid="true"></textarea>`) {
			t.Errorf("unfinished %s rule was not retained for correction: %s", kind, editor)
		}
		if fileText(t, repoPath) != saved {
			t.Fatalf("unfinished %s rule changed the saved configuration", kind)
		}
	}

	resp := submit(site, page, url.Values{"setting": {"filing-rules"}, "format": {"structured"}}, session)
	if resp.Code != http.StatusSeeOther {
		t.Fatalf("saving with no rows answered %d: %s", resp.Code, resp.Body)
	}
	cfg, err := shell.LoadServiceConfig(root)
	if err != nil {
		t.Fatal(err)
	}
	repo, err := shell.FindRepoConfig(cfg, shell.Facts{Forge: "forgejo", Owner: "bfj", Repo: "estate"})
	if err != nil {
		t.Fatal(err)
	}
	if len(repo.FilingRules) != 0 {
		t.Errorf("filing-rules after removing the last row = %+v, want none", repo.FilingRules)
	}
}

func TestStructuredSettingFallsBackToRawTOMLForUnknownKeysAndPreservesRefusedEdits(t *testing.T) {
	root, read, write := configurationRoot(t)
	repoPath := filepath.Join(root, "repos", "estate.toml")
	if err := os.WriteFile(repoPath, []byte(fileText(t, repoPath)+"\n[admission]\nunknown-knob = true\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	const page = "/repositories/forgejo/bfj/estate/settings"

	// Unknown key inside admission falls back to raw TOML repair mode and opens automatically.
	body := visit(site, page, session).Body.String()
	row := settingRowHTML(t, body, "admission")
	if !hasAttribute(row, "open") || !strings.Contains(row, "Raw TOML value") || !strings.Contains(row, "unknown-knob") {
		t.Errorf("broken admission table did not open in raw TOML repair mode:\n%s", row)
	}

	// Repair by saving clean TOML.
	repaired := submit(site, page, url.Values{"setting": {"admission"}, "value": {"{}"}, "action": {"set"}}, session)
	if repaired.Code != http.StatusSeeOther {
		t.Fatalf("repairing admission answered %d: %s", repaired.Code, repaired.Body)
	}

	// A refused structured submission preserves typed fields alongside the refusal alert.
	refused := submit(site, page, url.Values{
		"setting":        {"routing.verifier"},
		"format":         {"structured"},
		"routing_engine": {""},
		"routing_model":  {"claude-opus-5-5"},
		"routing_effort": {"high"},
	}, session)
	if refused.Code != http.StatusUnprocessableEntity {
		t.Fatalf("model without engine answered %d", refused.Code)
	}
	row = settingRowHTML(t, refused.Body.String(), "routing.verifier")
	if !hasAttribute(row, "open") || !strings.Contains(row, `value="claude-opus-5-5"`) || !strings.Contains(row, "needs routing.verifier.engine") {
		t.Errorf("refused structured routing edit did not preserve input and refusal:\n%s", row)
	}
}

func TestEverySettingUsesAPlainEnglishTitle(t *testing.T) {
	_, read, write := configurationRoot(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)

	for _, path := range []string{"/settings", "/repositories/forgejo/bfj/estate/settings"} {
		resp := visit(site, path, session)
		if resp.Code != http.StatusOK {
			t.Fatalf("%s answered %d", path, resp.Code)
		}
		body := resp.Body.String()
		if strings.Contains(body, `class="setting-key"`) {
			t.Errorf("%s still renders raw setting keys as primary headlines", path)
		}
		if !strings.Contains(body, "Review behaviour") || !strings.Contains(body, "Pull request filtering") {
			t.Errorf("%s missing expected logical setting groups", path)
		}
	}
}
