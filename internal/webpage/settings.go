package webpage

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strings"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// The settings pages show every setting with the value that applies and
// where it comes from, and change one at a time. The service's page holds
// service.toml: the service's own settings, each forge's, and the
// service-wide defaults for every per-repository setting. A repository's page
// holds that repository's file, each per-repository setting shown over the
// service-wide value it overrides or inherits. Every change is written to the
// same TOML file edited by hand, and the sweep, webhooks and runs read it
// afresh.
var serviceSettingsPage = Page{
	Path:     "/settings",
	Title:    "Settings",
	NavGroup: NavConfiguration,
	NavIcon:  "settings",
	Template: "settings.html",
	Show:     showServiceSettings,
	Change:   changeServiceSetting,
}

var repositorySettingsPage = Page{
	Path:     "/repositories/{forge}/{owner}/{repo}/settings",
	Title:    "Repository settings",
	NavKey:   "/repositories",
	Template: "settings.html",
	Show:     showRepositorySettings,
	Change:   changeRepositorySetting,
}

type settingsView struct {
	// Workspace is set on a repository's settings page so it shares the
	// repository header and tab bar; nil on the service's settings page.
	Workspace *repoWorkspace
	// Repository is the repository whose settings are shown, nil on the
	// service's page, which lists Repositories instead.
	Repository         *shell.RepoConfig
	Repositories       []shell.RepoConfig
	Unavailable        []string
	ConfigurationError string
	Path               string
	Saved              string
	HasRefusedRow      bool
	TotalCount         int
	OwnCount           int
	InheritedCount     int
	DefaultCount       int
	Sections           []settingsSection
}

type settingsSection struct {
	ID            string
	Title         string
	Description   string
	ShowRepoLinks bool
	Groups        []settingsGroup
}

type settingsGroup struct {
	Key         string
	ID          string
	Title       string
	Description string
	Settings    []settingRow
}

type settingRow struct {
	shell.SettingState
	Title         string
	Source        string
	ProvenanceKey string // "own", "service", or "default"
	Own           bool
	Fallback      string
	ResetLabel    string
	FileBase      string

	// Display values shown on the collapsed summary and detail header.
	DisplayValue       string
	DisplayIsCode      bool
	DefaultDisplay     string
	DefaultIsCode      bool
	ServiceWideDisplay string
	ServiceWideIsCode  bool

	// Editor state.
	EditorKind    string // "bool", "choice", "number", "text", "push-outcomes", "string-list", "routing", "filing", "filing-rules", "admission", "markers", "guidance", "toml"
	Field         string
	Unit          string
	Placeholder   string
	ChoiceOptions []choiceOption
	ValueProblem  string
	RawTOMLReason string
	PushOutcomes  *pushOutcomesForm
	Routing       *routingForm
	Filing        *filingForm
	FilingRules   *filingRulesForm
	Admission     *admissionForm
	Markers       *markersForm
	Guidance      *guidanceForm

	Refused      bool
	Editing      bool
	Saved        bool
	SavedMessage string
}

// Anchor is the row's fragment, which a saved change or deep link jumps to.
func (row settingRow) Anchor() string { return "setting-" + row.Name() }

type groupSpec struct {
	key         string
	title       string
	description string
}

func showServiceSettings(r *http.Request, read Readings) (any, error) {
	repos, unavailable, err := read.SettingsRepositories()
	if err != nil {
		return nil, err
	}
	states, err := read.ServiceSettings()
	if err != nil {
		return nil, err
	}
	view := settingsView{
		Repositories: repos,
		Unavailable:  unavailable,
		Sections: []settingsSection{
			{
				ID:          "scope-service",
				Title:       "Service configuration",
				Description: "Settings in service.toml controlling how the Minos server connects, runs, and stores data.",
			},
			{
				ID:            "scope-repositories",
				Title:         "Default settings for all repositories",
				Description:   "Inherited by every enrolled repository unless overridden in its own settings.",
				ShowRepoLinks: true,
			},
		},
	}
	// Report what blocks the service's loader while keeping the editors usable.
	if _, _, err := read.Configuration(); err != nil {
		view.ConfigurationError = err.Error()
		var partial *shell.RepositoryConfigurationErrors
		if errors.As(err, &partial) {
			view.Unavailable = slices.DeleteFunc(view.Unavailable, func(message string) bool {
				return slices.ContainsFunc(partial.Files, func(fileErr error) bool { return fileErr.Error() == message })
			})
		}
	}
	for _, state := range states {
		row := settingRow{
			SettingState: state,
			Own:          state.Level == shell.SetServiceWide,
			Fallback:     "the built-in default",
			ResetLabel:   "Reset to default",
			FileBase:     filepath.Base(state.File),
		}
		switch {
		case state.Level == shell.SetNowhere:
			row.Source = "Default"
			row.ProvenanceKey = "default"
			view.DefaultCount++
		case state.Scope == shell.RepositoryScope:
			row.Source = "Service default"
			row.ProvenanceKey = "own"
			view.OwnCount++
		default:
			row.Source = "Configured"
			row.ProvenanceKey = "own"
			view.OwnCount++
		}
		view.TotalCount++
		sectionIdx, spec := serviceGroupSpec(state)
		view.addToSection(sectionIdx, spec, row)
	}
	return view.finish(r), nil
}

func showRepositorySettings(r *http.Request, read Readings) (any, error) {
	repo, err := enrolledRepository(r, read)
	if err != nil {
		return nil, err
	}
	states, err := read.RepositorySettings(repo)
	if err != nil {
		return nil, err
	}
	file := filepath.Base(repo.Path)
	ws := repoWorkspace{
		Repository: repo,
		ActiveTab:  "settings",
		Subtitle:   "Overrides service-wide defaults for this repository. Saved to " + file + ".",
	}
	view := settingsView{
		Workspace:  &ws,
		Repository: &repo,
		Sections:   []settingsSection{{ID: "scope-repository"}},
	}
	for _, state := range states {
		row := settingRow{
			SettingState: state,
			Own:          state.Level == shell.SetForRepository,
			Fallback:     "the service default",
			ResetLabel:   "Reset to service default",
			FileBase:     file,
		}
		if state.ServiceWide == nil {
			row.Fallback = "the built-in default"
			row.ResetLabel = "Reset to default"
		}
		switch state.Level {
		case shell.SetForRepository:
			row.Source = "Overridden"
			row.ProvenanceKey = "own"
			view.OwnCount++
		case shell.SetServiceWide:
			row.Source = "From service"
			row.ProvenanceKey = "service"
			view.InheritedCount++
		default:
			row.Source = "Default"
			row.ProvenanceKey = "default"
			view.DefaultCount++
		}
		view.TotalCount++
		view.addToSection(0, repositoryGroupSpec(state), row)
	}
	return view.finish(r), nil
}

func serviceGroupSpec(state shell.SettingState) (int, groupSpec) {
	if state.Scope == shell.RepositoryScope {
		return 1, repositoryGroupSpec(state)
	}
	name := state.Name()
	switch {
	case state.Key[0] == "service":
		return 0, groupSpec{
			key:         "identity",
			title:       "Identity & bot account",
			description: "Account username and git commit identity used when Minos posts or commits.",
		}
	case state.Key[0] == "listener":
		return 0, groupSpec{
			key:         "server",
			title:       "Web server & authentication",
			description: "HTTP listen address, web sign-in credential, and status API token.",
		}
	case state.Key[0] == "forges":
		forgeName := state.Key[1]
		return 0, groupSpec{
			key:         "forge-" + forgeName,
			title:       "Forge: " + forgeName,
			description: "API URLs, credentials, and webhook settings for " + forgeName + ".",
		}
	case state.Key[0] == "ensemble",
		name == "runs.max-concurrent",
		name == "runs.memory-envelope-gib",
		name == "runs.pressure-threshold-percent",
		name == "runs.duration-ceiling":
		return 0, groupSpec{
			key:         "capacity",
			title:       "Capacity & concurrency",
			description: "Run concurrency, memory limits, timeouts, and per-engine agent caps.",
		}
	default:
		return 0, groupSpec{
			key:         "storage",
			title:       "Storage, logs & archiving",
			description: "Run working directory, failure logging, run archiving, and timing commands.",
		}
	}
}

func repositoryGroupSpec(state shell.SettingState) groupSpec {
	name := state.Name()
	switch {
	case state.Scope == shell.RepositoryFileScope:
		return groupSpec{
			key:         "execution",
			title:       "Execution",
			description: "Supervisor script launched for each review run of this repository.",
		}
	case name == "review.mode",
		name == "review.depth",
		name == "review.threshold",
		name == "review.request-changes-rounds",
		name == "push-inspection.outcomes":
		return groupSpec{
			key:         "review",
			title:       "Review behaviour",
			description: "How thoroughly and strictly Minos reviews pull requests.",
		}
	case name == "admission", name == "work-in-progress-branch-prefixes":
		return groupSpec{
			key:         "filtering",
			title:       "Pull request filtering",
			description: "Rules deciding which open pull requests are reviewed.",
		}
	case name == "filing-destination",
		name == "filing-rules",
		name == "review.file-safeguard-requests",
		name == "markers",
		name == "review.commit-status":
		return groupSpec{
			key:         "feedback",
			title:       "Feedback & filing",
			description: "Where non-blocking findings go and how Minos marks pull requests.",
		}
	case name == "description.enabled",
		name == "walkthrough.enabled",
		name == "walkthrough.diagrams",
		name == "guidance-sources":
		return groupSpec{
			key:         "context",
			title:       "Walkthroughs & context",
			description: "Repository descriptions, pull request walkthroughs, and project guidance files.",
		}
	case state.Key[0] == "output":
		return groupSpec{
			key:         "output",
			title:       "Output & formatting",
			description: "Summary layout options and custom Markdown templates.",
		}
	case strings.HasPrefix(name, "routing.concerns."):
		return groupSpec{
			key:         "concerns",
			title:       "Specialist overrides",
			description: "Override the reviewer model for individual specialist concerns.",
		}
	default:
		return groupSpec{
			key:         "routing",
			title:       "Model routing",
			description: "Choose the AI engine, model, and reasoning effort for each workflow role.",
		}
	}
}

func (view *settingsView) addToSection(sectionIdx int, spec groupSpec, row settingRow) {
	sec := &view.Sections[sectionIdx]
	for i := range sec.Groups {
		if sec.Groups[i].Key == spec.key {
			sec.Groups[i].Settings = append(sec.Groups[i].Settings, row)
			return
		}
	}
	sec.Groups = append(sec.Groups, settingsGroup{
		Key:         spec.key,
		ID:          "group-" + spec.key,
		Title:       spec.title,
		Description: spec.description,
		Settings:    []settingRow{row},
	})
}

// finish fills each form from the saved value or the submitted draft.
func (view settingsView) finish(r *http.Request) settingsView {
	view.Path = r.URL.EscapedPath()
	submitted := r.PostFormValue("setting")
	for secIdx := range view.Sections {
		for g := range view.Sections[secIdx].Groups {
			for s := range view.Sections[secIdx].Groups[g].Settings {
				row := &view.Sections[secIdx].Groups[g].Settings[s]
				row.Field = row.Typed
				if submitted != "" && row.Name() == submitted {
					if submitted == "filing-rules" {
						row.FilingRules, _ = editFilingRules(r)
						row.Editing = row.FilingRules != nil
					}
					if !row.Editing {
						row.Field, row.Refused = r.PostFormValue("value"), true
						view.HasRefusedRow = true
					}
				}
				populateSettingPresentation(row, r)
				if r.Method != http.MethodGet {
					continue
				}
				if name := r.URL.Query().Get("saved"); name == row.Name() {
					msg := fmt.Sprintf("Saved %s to %s. %s", row.Title, row.FileBase, takesEffect(row.Setting))
					view.Saved = msg
					row.Saved = true
					row.SavedMessage = msg
				}
				if name := r.URL.Query().Get("removed"); name == row.Name() {
					msg := fmt.Sprintf("Reset %s in %s — now using %s. %s", row.Title, row.FileBase, row.Fallback, takesEffect(row.Setting))
					view.Saved = msg
					row.Saved = true
					row.SavedMessage = msg
				}
			}
		}
	}
	return view
}

func takesEffect(setting shell.Setting) string {
	if setting.TakesEffect != "" {
		return setting.TakesEffect
	}
	return "Applies to the next review run."
}

func changeServiceSetting(r *http.Request, read Readings, write Settings) (string, error) {
	states, err := read.ServiceSettings()
	if err != nil {
		return "", err
	}
	return changeSetting(r, states, "/settings", func(state shell.SettingState, value any) error {
		key := state.Key
		if state.Scope == shell.RepositoryScope {
			key = shell.ServiceWideKey(key)
		}
		return write.Service(key, value)
	})
}

func changeRepositorySetting(r *http.Request, read Readings, write Settings) (string, error) {
	repo, err := enrolledRepository(r, read)
	if err != nil {
		return "", err
	}
	states, err := read.RepositorySettings(repo)
	if err != nil {
		return "", err
	}
	return changeSetting(r, states, r.URL.EscapedPath(), func(state shell.SettingState, value any) error {
		return write.Repository(repo, state.Key, value)
	})
}

// changeSetting carries out a submitted form: the setting it names set to
// the submitted value, or removed. Anything the writer refuses, the loader's
// refusal among it, is shown in the setting's row.
func changeSetting(r *http.Request, states []shell.SettingState, page string, write func(shell.SettingState, any) error) (string, error) {
	name := r.PostFormValue("setting")
	state, found := shell.FindSetting(states, name)
	if !found {
		return "", Refused(fmt.Sprintf("Unknown setting %q.", name))
	}
	if name == "filing-rules" {
		form, err := editFilingRules(r)
		if err != nil {
			return "", Refused(err.Error())
		}
		if form != nil {
			return "", nil
		}
	}
	var value any
	outcome := "saved"
	if r.PostFormValue("action") == "remove" {
		if state.Required() {
			return "", Refused(fmt.Sprintf("%s is required and cannot be reset.", state.Title))
		}
		outcome = "removed"
	} else {
		var (
			parsed any
			err    error
		)
		if r.PostFormValue("format") == "structured" {
			parsed, err = parseStructuredSettingForm(state.Setting, r)
		} else {
			typed := r.PostFormValue("value")
			if problem := unshownValueProblem(state); problem != "" && typed == "" {
				return "", Refused(problem)
			}
			parsed, err = shell.ParseSettingValue(state.Setting, typed)
		}
		if err != nil {
			return "", Refused(err.Error())
		}
		value = parsed
	}
	if err := write(state, value); err != nil {
		return "", Refused(err.Error())
	}
	return page + "?" + outcome + "=" + url.QueryEscape(name) + "#setting-" + url.PathEscape(name), nil
}

// enrolledRepository is the enrolled repository the request's path names.
func enrolledRepository(r *http.Request, read Readings) (shell.RepoConfig, error) {
	repos, _, err := read.SettingsRepositories()
	if err != nil {
		return shell.RepoConfig{}, err
	}
	for _, repo := range repos {
		if repo.Forge == r.PathValue("forge") && repo.Owner == r.PathValue("owner") && repo.Repo == r.PathValue("repo") {
			return repo, nil
		}
	}
	return shell.RepoConfig{}, fmt.Errorf("repository is not enrolled: %w", ErrNotFound)
}
