package webpage

import (
	"html"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// A settings form is checked as a browser without the page's script would
// send it: each control as the page rendered it, changed only where a test
// changes it, and submitted with the Save button.

var (
	formTemplate  = regexp.MustCompile(`(?s)<template\b[^>]*>.*?</template>`)
	formControl   = regexp.MustCompile(`(?s)<(input|textarea|select)\b([^>]*)>`)
	formOption    = regexp.MustCompile(`(?s)<option\b([^>]*)>(.*?)</option>`)
	formAttribute = regexp.MustCompile(`([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)")?`)
	settingAnchor = regexp.MustCompile(`id="setting-([^"]+)"`)
)

// renderedForm is what the form in row submits as rendered, Save pressed.
func renderedForm(t *testing.T, row string) url.Values {
	t.Helper()
	start := strings.Index(row, "<form")
	end := strings.Index(row, "</form>")
	if start < 0 || end < start {
		t.Fatalf("the setting has no form:\n%s", row)
	}
	// Controls in an inert HTML template are never submitted.
	form := formTemplate.ReplaceAllString(row[start:end], "")
	values := url.Values{}
	for _, match := range formControl.FindAllStringSubmatchIndex(form, -1) {
		tag := form[match[2]:match[3]]
		attributes := map[string]string{}
		for _, attribute := range formAttribute.FindAllStringSubmatch(form[match[4]:match[5]], -1) {
			attributes[attribute[1]] = html.UnescapeString(attribute[2])
		}
		name, named := attributes["name"]
		if _, disabled := attributes["disabled"]; !named || disabled {
			continue
		}
		switch tag {
		case "input":
			switch attributes["type"] {
			case "radio", "checkbox":
				if _, checked := attributes["checked"]; checked {
					value, ok := attributes["value"]
					if !ok {
						value = "on"
					}
					values.Add(name, value)
				}
			case "submit", "button":
			default:
				values.Add(name, attributes["value"])
			}
		case "textarea":
			content := form[match[1]:]
			content = content[:strings.Index(content, "</textarea>")]
			// An HTML parser drops the newline that opens a textarea.
			values.Add(name, strings.TrimPrefix(html.UnescapeString(content), "\n"))
		case "select":
			content := form[match[1]:]
			content = content[:strings.Index(content, "</select>")]
			var chosen string
			for index, option := range formOption.FindAllStringSubmatch(content, -1) {
				value := html.UnescapeString(option[2])
				if v, ok := formAttribute.FindAllStringSubmatch(option[1], -1), true; ok {
					for _, attribute := range v {
						if attribute[1] == "value" {
							value = html.UnescapeString(attribute[2])
						}
					}
				}
				if index == 0 || strings.Contains(option[1], "selected") {
					chosen = value
				}
				if strings.Contains(option[1], "selected") {
					break
				}
			}
			values.Add(name, chosen)
		}
	}
	values.Set("action", "set")
	return values
}

// settingNames are the settings a page lists, in its order.
func settingNames(body string) []string {
	var names []string
	for _, match := range settingAnchor.FindAllStringSubmatch(body, -1) {
		names = append(names, html.UnescapeString(match[1]))
	}
	return names
}

// variedConfiguration is configurationRoot with values set at each level for
// most kinds of editor: structured tables, lists, switches, choices and
// numbers, some of them spelled as the loader accepts but the page would not
// write.
func variedConfiguration(t *testing.T) (string, Readings, Settings) {
	t.Helper()
	root, read, write := configurationRoot(t)
	servicePath := filepath.Join(root, "service.toml")
	if err := os.WriteFile(servicePath, []byte(fileText(t, servicePath)+`max-concurrent = 2
pressure-threshold-percent = 70

[ensemble]
concurrency-claude = 3

[repositories.review]
mode = "quick"
commit-status = true

[repositories.admission]
drafts = "any"
labels = ["ready"]

[repositories.markers]
attention = {label = "minos-attention"}

[routing.verifier]
engine = "claude"
effort = "high"
`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "repos", "estate.toml"), []byte(`forge = "forgejo"
owner = "bfj"
repo = "estate"
work-in-progress-branch-prefixes = ["wip/"]
guidance-sources = [{path = "AGENTS.md"}, {repository = "bfj/handbook", path = "STYLE.md"}]

[review]
threshold = "Low"
mode = ""
depth = ""
file-safeguard-requests = true
request-changes-rounds = 5

[push-inspection]
outcomes = ["full", "increment"]

[admission]
drafts = "ready"
allow-forks = false
authors = ["alice", "bob"]
title-pattern = "^(feat|fix)\\b"
paths = ["src/"]

[markers]
in-flight = {label = "reviewing"}

[walkthrough]
enabled = true

[output]
summary-sections = false

[routing.proposer]
engine = "codex"
effort = "high"

[routing.concerns.security]
engine = "claude"

[adaptation]
run-body = "/opt/minos/run-body/run-body"
`), 0o644); err != nil {
		t.Fatal(err)
	}
	return root, read, write
}

// loadedConfiguration is the configuration as a run is given it: the
// service's own settings, and each repository's settings resolved over the
// service-wide values.
type loadedConfiguration struct {
	Service      shell.ServiceConfig
	Repositories []shell.RepoConfig
}

// loaded is the configuration as it loads now, each value read as the
// service and a run read it: an unset number or switch by the default it
// stands for, a list empty or absent alike, push inspection's outcomes as
// the set they are, and a routing role or concern set to nothing as unset.
func loaded(t *testing.T, read Readings) loadedConfiguration {
	t.Helper()
	service, repos, err := read.Configuration()
	if err != nil {
		t.Fatalf("the configuration does not load: %v", err)
	}
	// Each repository carries the service-wide values as it resolves them.
	service.Repositories = shell.RepositoryKnobs{}
	service.Routing = shell.Routing{}
	service.Runs.RecentTimingsCacheSeconds = int(service.RecentTimingsCacheTTL() / time.Second)
	service.Runs.MaxConcurrent = service.MaxConcurrentRuns()
	for index := range repos {
		repo := &repos[index]
		slices.Sort(repo.PushInspection.Outcomes)
		if repo.Admission.Drafts == "" {
			repo.Admission.Drafts = "ready"
		}
		for _, shown := range []**bool{&repo.Output.SummarySections, &repo.Output.ReviewBriefs} {
			if *shown == nil {
				on := true
				*shown = &on
			}
		}
		roles, concerns := repo.Routing.Roles(), repo.Routing.ConcernRoutes()
		repo.Routing = shell.Routing{Concerns: concerns}
		for name, routing := range roles {
			repo.Routing.Concerns["role "+name] = routing
		}
	}
	configuration := loadedConfiguration{service, repos}
	emptyForNil(reflect.ValueOf(&configuration).Elem())
	return configuration
}

// emptyForNil replaces every nil slice and map within value by an empty one.
func emptyForNil(value reflect.Value) {
	switch value.Kind() {
	case reflect.Pointer:
		if !value.IsNil() {
			emptyForNil(value.Elem())
		}
	case reflect.Struct:
		for index := range value.NumField() {
			if field := value.Field(index); field.CanSet() {
				emptyForNil(field)
			}
		}
	case reflect.Slice:
		if value.IsNil() {
			value.Set(reflect.MakeSlice(value.Type(), 0, 0))
		}
		for index := range value.Len() {
			emptyForNil(value.Index(index))
		}
	case reflect.Map:
		if value.IsNil() {
			value.Set(reflect.MakeMap(value.Type()))
		}
	}
}

func TestEverySettingSavedAsShownLeavesTheConfigurationAsItWas(t *testing.T) {
	root, read, write := variedConfiguration(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	before := loaded(t, read)
	files := []string{filepath.Join(root, "service.toml"), filepath.Join(root, "repos", "estate.toml")}

	var refused []string
	for _, page := range []string{"/settings", "/repositories/forgejo/bfj/estate/settings"} {
		names := settingNames(visit(site, page, session).Body.String())
		if len(names) < 20 {
			t.Fatalf("%s lists only %d settings", page, len(names))
		}
		for _, name := range names {
			form := renderedForm(t, settingRowHTML(t, visit(site, page, session).Body.String(), name))
			written := map[string]string{}
			for _, file := range files {
				written[file] = fileText(t, file)
			}
			response := submit(site, page, form, session)
			switch response.Code {
			case http.StatusSeeOther:
				if after := loaded(t, read); !reflect.DeepEqual(after, before) {
					t.Errorf("%s %s saved as shown changed the configuration\nform: %v\nbefore: %+v\nafter:  %+v", page, name, form, before, after)
					before = after
				}
			case http.StatusUnprocessableEntity:
				refused = append(refused, page+" "+name)
				for _, file := range files {
					if fileText(t, file) != written[file] {
						t.Errorf("%s %s was refused but %s changed", page, name, filepath.Base(file))
					}
				}
			default:
				t.Fatalf("%s %s saved as shown answered %d:\n%s", page, name, response.Code, response.Body)
			}
		}
	}
	// A setting left unset whose default the field cannot spell opens
	// empty, and saving it empty is refused rather than written.
	want := []string{
		"/settings service.status-context",
		"/settings runs.duration-ceiling",
		"/settings ensemble.agent-ceiling",
	}
	slices.Sort(refused)
	slices.Sort(want)
	if !slices.Equal(refused, want) {
		t.Errorf("saved as shown, these were refused:\n%s\nwant:\n%s", strings.Join(refused, "\n"), strings.Join(want, "\n"))
	}
}

func TestFilingRuleButtonsEditTheDraftBeforeSaving(t *testing.T) {
	for _, test := range []struct{ page, file string }{
		{"/settings", "service.toml"},
		{repositoryPage, "repos/estate.toml"},
	} {
		t.Run(test.page, func(t *testing.T) {
			root, read, write := configurationRoot(t)
			site, _ := testSite(t, read, write)
			session := signIn(t, site)
			file := filepath.Join(root, test.file)
			before := fileText(t, file)

			readDraft := func(body string) url.Values {
				editor := settingRowHTML(t, body, "filing-rules")
				return renderedForm(t, editor)
			}
			draft := readDraft(visit(site, test.page, session).Body.String())
			edit := func(action string) {
				t.Helper()
				draft.Del("action")
				draft.Set("filing_rule_edit", action)
				response := submit(site, test.page, draft, session)
				if response.Code != http.StatusOK {
					t.Fatalf("editing rule draft %q answered %d: %s", action, response.Code, response.Body)
				}
				row := settingRowHTML(t, response.Body.String(), "filing-rules")
				if !hasAttribute(row, "open") || strings.Contains(row, "Not saved") {
					t.Fatalf("editing must reopen the draft without a refusal: %s", row)
				}
				draft = readDraft(response.Body.String())
			}
			edit("add")
			draft["filing_rule_match"][0] = "docs/**"
			draft["filing_rule_kind"][0] = "none"
			edit("add")
			if got := draft["filing_rule_match"]; !slices.Equal(got, []string{"docs/**", ""}) {
				t.Fatalf("adding kept patterns %q, want the existing edit and a blank", got)
			}
			edit("1")
			if got := draft["filing_rule_kind"]; !slices.Equal(got, []string{"none"}) {
				t.Fatalf("removing the second row changed the first destination to %q", got)
			}
			if fileText(t, file) != before {
				t.Fatal("draft edits changed the configuration before Save")
			}
			if response := submit(site, test.page, draft, session); response.Code != http.StatusSeeOther {
				t.Fatalf("saving the draft answered %d: %s", response.Code, response.Body)
			}
			persisted := readDraft(visit(site, test.page, session).Body.String())
			if !slices.Equal(persisted["filing_rule_match"], []string{"docs/**"}) ||
				!slices.Equal(persisted["filing_rule_kind"], []string{"none"}) {
				t.Fatalf("the saved rule did not reload: %v", persisted)
			}

			saved := fileText(t, file)
			draft = persisted
			edit("0")
			if len(draft["filing_rule_match"]) != 0 || fileText(t, file) != saved {
				t.Fatal("removing the final rule must empty only the draft")
			}
			if response := submit(site, test.page, draft, session); response.Code != http.StatusSeeOther {
				t.Fatalf("saving an empty list answered %d: %s", response.Code, response.Body)
			}
			if got := readDraft(visit(site, test.page, session).Body.String())["filing_rule_match"]; len(got) != 0 {
				t.Fatalf("removed rule reappeared after Save: %q", got)
			}
		})
	}
}

func TestValueAControlCannotShowIsShownAndNeverSavedUnasked(t *testing.T) {
	for _, test := range []struct {
		file, setting, held, replace, typed, written string
		page                                         string
	}{
		{"repos/estate.toml", "review.commit-status", `"yes"`, "[review]\n", "false", "commit-status = false\n", repositoryPage},
		{"repos/estate.toml", "review.commit-status", `"false"`, "[review]\n", "true", "commit-status = true\n", repositoryPage},
		{"repos/estate.toml", "review.commit-status", `"true"`, "[review]\n", "true", "commit-status = true\n", repositoryPage},
		{"repos/estate.toml", "review.depth", `5`, "[review]\n", "light", "depth = \"light\"\n", repositoryPage},
		{"service.toml", "runs.max-concurrent", `"4"`, "[runs]\n", "4", "max-concurrent = 4\n", "/settings"},
		{"service.toml", "runs.failure-log", `123`, "[runs]\n", "123", "failure-log = \"123\"\n", "/settings"},
	} {
		t.Run(test.setting+"="+test.held, func(t *testing.T) {
			root, read, write := configurationRoot(t)
			path := filepath.Join(root, test.file)
			key := test.setting[strings.LastIndex(test.setting, ".")+1:]
			if err := os.WriteFile(path, []byte(strings.Replace(fileText(t, path), test.replace, test.replace+key+" = "+test.held+"\n", 1)), 0o644); err != nil {
				t.Fatal(err)
			}
			site, _ := testSite(t, read, write)
			session := signIn(t, site)
			row := settingRowHTML(t, visit(site, test.page, session).Body.String(), test.setting)
			form := renderedForm(t, row)
			if form.Get("value") != "" {
				t.Errorf("the card holding %s opens offering %q, a value the file does not hold:\n%s", test.held, form.Get("value"), row)
			}
			if text := visibleText(row); !strings.Contains(text, "The file holds "+test.held+", which") || !strings.HasSuffix(settingSummary(t, row), test.held) {
				t.Errorf("the card does not show what the file holds:\n%s", text)
			}

			written := fileText(t, path)
			if response := submit(site, test.page, form, session); response.Code != http.StatusUnprocessableEntity {
				t.Errorf("saving the card as shown answered %d, want a refusal", response.Code)
			}
			if fileText(t, path) != written {
				t.Errorf("saving the card as shown changed the file:\n%s", fileText(t, path))
			}

			form.Set("value", test.typed)
			if response := submit(site, test.page, form, session); response.Code != http.StatusSeeOther {
				t.Fatalf("entering %q answered %d:\n%s", test.typed, response.Code, response.Body)
			}
			if got := fileText(t, path); !strings.Contains(got, test.written) {
				t.Errorf("entering %q did not write %q:\n%s", test.typed, test.written, got)
			}
		})
	}
}

const repositoryPage = "/repositories/forgejo/bfj/estate/settings"

func TestReviewModeAndDepthSetEmptyShowTheDefaultInForce(t *testing.T) {
	_, read, write := variedConfiguration(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	body := visit(site, "/repositories/forgejo/bfj/estate/settings", session).Body.String()
	for name, want := range map[string]struct{ value, label string }{
		"review.mode":  {"specialist", "Specialist"},
		"review.depth": {"standard", "Standard"},
	} {
		row := settingRowHTML(t, body, name)
		if !strings.Contains(row, `value="`+want.value+`" checked`) || !strings.HasSuffix(settingSummary(t, row), " "+want.label) || strings.Contains(row, "Needs repair") {
			t.Errorf("%s set empty, which the loader reads as %s, is not shown as it:\n%s", name, want.value, row)
		}
	}
}

func TestChangingOneControlChangesOnlyWhatItSets(t *testing.T) {
	_, read, write := variedConfiguration(t)
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	const page = "/repositories/forgejo/bfj/estate/settings"
	for _, test := range []struct {
		setting, field, value string
		want                  func(*shell.RepoConfig)
	}{
		{"admission", "admission_labels", "ready\nurgent", func(repo *shell.RepoConfig) { repo.Admission.Labels = []string{"ready", "urgent"} }},
		{"markers", "marker_value_in-flight", "in-review", func(repo *shell.RepoConfig) { repo.Markers.InFlight.Label = "in-review" }},
		{"routing.proposer", "routing_effort", "low", func(repo *shell.RepoConfig) {
			repo.Routing.Concerns["role proposer"] = shell.RoleRouting{Engine: "codex", Effort: "low"}
		}},
	} {
		want := loaded(t, read)
		test.want(&want.Repositories[0])
		form := renderedForm(t, settingRowHTML(t, visit(site, page, session).Body.String(), test.setting))
		form.Set(test.field, test.value)
		if response := submit(site, page, form, session); response.Code != http.StatusSeeOther {
			t.Fatalf("changing %s answered %d:\n%s", test.field, response.Code, response.Body)
		}
		if got := loaded(t, read); !reflect.DeepEqual(got, want) {
			t.Errorf("changing %s of %s changed more than it\ngot:  %+v\nwant: %+v", test.field, test.setting, got.Repositories[0], want.Repositories[0])
		}
	}
}

func TestCardsNameTheKeyAndServiceValueAsTheLoaderReadsThem(t *testing.T) {
	root, read, write := configurationRoot(t)
	servicePath := filepath.Join(root, "service.toml")
	if err := os.WriteFile(servicePath, []byte(fileText(t, servicePath)+"\n[repositories.output]\ntemplates = 'team \"house\" templates'\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	repoPath := filepath.Join(root, "repos", "estate.toml")
	if err := os.WriteFile(repoPath, []byte(fileText(t, repoPath)+"\n[output]\ntemplates = \"mine\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	site, _ := testSite(t, read, write)
	session := signIn(t, site)

	service := visit(site, "/settings", session).Body.String()
	for name, key := range map[string]string{
		"review.threshold": "repositories.review.threshold",
		"output.templates": "repositories.output.templates",
		"routing.verifier": "routing.verifier",
		"runs.dir":         "runs.dir",
	} {
		if text := visibleText(settingRowHTML(t, service, name)); !strings.Contains(text, "Config key: "+key+" in service.toml") {
			t.Errorf("the service's %s card does not name %s:\n%s", name, key, text)
		}
	}

	repository := visit(site, "/repositories/forgejo/bfj/estate/settings", session).Body.String()
	row := settingRowHTML(t, repository, "output.templates")
	if text := visibleText(row); !strings.Contains(text, `Service default: team "house" templates`) || !strings.Contains(text, "Config key: output.templates in estate.toml") {
		t.Errorf("the repository's templates card does not show the service-wide value as the loader reads it:\n%s", text)
	}
}

func TestRoutingDefaultsSayWhatTheProvisionedEnginesGive(t *testing.T) {
	root, read, write := configurationRoot(t)
	if err := os.WriteFile(filepath.Join(root, "run-body.env"), []byte("MINOS_CLAUDE_CONFIG_SEED=\"/etc/minos/claude-config-seed\"\n# MINOS_CODEX_CONFIG_SEED=\"/etc/minos/codex-config-seed\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	site, _ := testSite(t, read, write)
	session := signIn(t, site)
	row := settingRowHTML(t, visit(site, "/settings", session).Body.String(), "routing.proposer")
	if want := "Claude · claude-opus-5-5 · medium, the one engine run-body.env provisions"; !strings.HasSuffix(settingSummary(t, row), " "+want) {
		t.Errorf("with only Claude provisioned the proposer's default is not shown as %q:\n%s", want, settingSummary(t, row))
	}
}
