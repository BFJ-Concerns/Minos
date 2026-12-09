package shell

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/BurntSushi/toml"
)

// The settings catalogue names every key an operator can set in
// service.toml or a repository's file, says what each does and what applies
// when nothing sets it, and reads where each one's value comes from. The web
// page lists settings from it and writes only the keys it names. A test holds
// it to the configuration's own struct tags, so a key the loader accepts and
// the catalogue does not describe turns the suite red: a new knob joins the
// catalogue as one entry beside its struct field.

// SettingScope says which files a setting is written in.
type SettingScope string

const (
	// ServiceScope: service.toml alone.
	ServiceScope SettingScope = "service"
	// RepositoryScope: a repository's own file, over a service-wide value in
	// service.toml at the setting's ServiceWideKey.
	RepositoryScope SettingScope = "repository"
	// RepositoryFileScope: a repository's own file alone.
	RepositoryFileScope SettingScope = "repository-file"
)

// SettingForm is how a value is typed in: the field a page offers and how
// ParseSettingValue reads what was typed.
type SettingForm string

const (
	// TextForm: the value is the text as typed.
	TextForm SettingForm = "text"
	// NumberForm: a whole number.
	NumberForm SettingForm = "number"
	// ChoiceForm: one of the setting's Choices.
	ChoiceForm SettingForm = "choice"
	// BoolForm: true or false.
	BoolForm SettingForm = "bool"
	// TOMLForm: any value, written as it would follow "key =" in the file:
	// a quoted string, a list, an inline table, a list of inline tables.
	TOMLForm SettingForm = "toml"
)

// When a setting written to the file takes effect. The sweep, a webhook
// delivery and each run read the configuration afresh, so most settings
// apply from the next run; these do not.
const (
	fromNextRun        = ""
	whenReceiverStarts = "Restart the receiver service for this change to take effect."
	whenUnitsInstalled = "Run minos install-units and reload systemd for this change to take effect."
)

// Setting describes one key.
type Setting struct {
	// Key is the key path in the file the setting is written to; for a
	// RepositoryScope setting, in a repository's own file.
	Key   []string
	Scope SettingScope
	// Title is a plain-English name for the setting, shown instead of the raw TOML key.
	Title string
	// About says what the setting does, in plain English for the operator.
	About string
	// Default is what applies when no file sets the key; empty for a key the
	// loader requires.
	Default string
	Form    SettingForm
	// Choices are the values a ChoiceForm or BoolForm setting takes.
	Choices []string
	// TakesEffect, when set, says when a change applies where that is not
	// the next run.
	TakesEffect string
}

// Name is the setting's dotted key, as the file spells it.
func (setting Setting) Name() string { return dottedTOMLKey(setting.Key) }

// Required reports whether the loader refuses a file without the key.
func (setting Setting) Required() bool { return setting.Default == "" }

// RoutingEngines returns the supported routing engine names.
func RoutingEngines() []string { return slices.Clone(routingEngines) }

// RoutingEfforts returns the supported routing effort levels.
func RoutingEfforts() []string { return slices.Clone(routingEfforts) }

func serviceSetting(key, title, about, fallback string, form SettingForm) Setting {
	return Setting{Key: strings.Split(key, "."), Scope: ServiceScope, Title: title, About: about, Default: fallback, Form: form}
}

func repositorySetting(key, title, about, fallback string, form SettingForm) Setting {
	return Setting{Key: strings.Split(key, "."), Scope: RepositoryScope, Title: title, About: about, Default: fallback, Form: form}
}

func (setting Setting) restartsWith(when string) Setting {
	setting.TakesEffect = when
	return setting
}

func (setting Setting) choosing(choices ...string) Setting {
	if setting.Form != BoolForm {
		setting.Form = ChoiceForm
	}
	setting.Choices = choices
	return setting
}

// forgeSettings are the keys of each configured forge's table, under
// forges.<name>. The catalogue lists them once for each forge service.toml
// configures.
var forgeSettings = []Setting{
	serviceSetting("api-base", "API base URL", "Base URL for this forge's API.", "", TextForm),
	serviceSetting("web-base", "Web base URL", "Base URL for web pages on this forge, used when linking from commit statuses.", "Derived from the API base URL", TextForm),
	serviceSetting("bot-login", "Bot username override", "Account username Minos posts under on this forge, when different from the service-wide bot username.", "Uses the service-wide bot username", TextForm),
	serviceSetting("credential-file", "Forge credential file", "Path to the file containing the token or credential Minos uses to authenticate with this forge.", "", TextForm),
	serviceSetting("webhook-secret-file", "Webhook secret file", "Path to the file containing the shared secret used to verify incoming webhooks from this forge.", "", TextForm),
	serviceSetting("signature-header", "Webhook signature header", "HTTP header that carries this forge's webhook signature.", "X-Forgejo-Signature", TextForm),
	serviceSetting("adaptation", "Forge adapter scripts directory", "Directory containing the integration scripts for this forge.", "", TextForm),
}

// routingRoleRoute is the route role-routing.mjs gives an unset role on
// engine.
func routingRoleRoute(role, engine string) string {
	model := map[string]string{"claude": "claude-opus-5-5", "codex": "gpt-6.1-sol", "agy": "gemini-4-neon"}[engine]
	if role == "proposer" && engine == "codex" {
		model = "gpt-6.2-sol"
	}
	effort := "medium"
	switch role {
	case "exploration", "brief-planner":
		effort = "high"
	case "walkthrough", "walkthrough-diagrams":
		effort = "xhigh"
	}
	return fmt.Sprintf("%s · %s · %s", EngineTitle(engine), model, effort)
}

// routingRolePairedEngine is the engine role-routing.mjs pairs role with
// when Claude and Codex are both provisioned.
func routingRolePairedEngine(role string) string {
	switch role {
	case "exploration", "proposer", "brief-planner", "walkthrough-diagrams":
		return "codex"
	default:
		return "claude"
	}
}

// routingRolePreferredEngine is the engine role-routing.mjs gives role
// ahead of the pairing wherever that engine is provisioned, or "" where
// the role has none.
func routingRolePreferredEngine(role string) string {
	if role == "walkthrough-diagrams" {
		return "agy"
	}
	return ""
}

// routingRoleEngine is the engine an unset role takes on a deployment
// provisioning engines, as defaultEngine in workflows/role-routing.mjs
// decides it: the role's preferred engine where provisioned, the pairing
// where Claude and Codex both are, and otherwise the first provisioned
// engine in routingEngines order.
func routingRoleEngine(role string, engines []string) string {
	if preferred := routingRolePreferredEngine(role); preferred != "" && slices.Contains(engines, preferred) {
		return preferred
	}
	if slices.Contains(engines, "claude") && slices.Contains(engines, "codex") {
		return routingRolePairedEngine(role)
	}
	for _, engine := range routingEngines {
		if slices.Contains(engines, engine) {
			return engine
		}
	}
	return ""
}

// EngineTitle is engine as the settings name it.
func EngineTitle(engine string) string {
	switch engine {
	case "claude":
		return "Claude"
	case "codex":
		return "Codex"
	case "agy":
		return "Antigravity"
	default:
		return engine
	}
}

// routingRoleDefault is the route an unset role takes on a deployment
// provisioning the given engines, or the routes it can take where which
// engines are provisioned is not known.
func routingRoleDefault(role string, provisioning engineProvisioning) string {
	if !provisioning.Known {
		paired := routingRolePairedEngine(role)
		other := "claude"
		if paired == "claude" {
			other = "codex"
		}
		routes := fmt.Sprintf("%s with Claude and Codex provisioned, or %s with %s and not %s",
			routingRoleRoute(role, paired), routingRoleRoute(role, other), EngineTitle(other), EngineTitle(paired))
		if preferred := routingRolePreferredEngine(role); preferred != "" {
			return fmt.Sprintf("%s with %s provisioned; otherwise %s",
				routingRoleRoute(role, preferred), EngineTitle(preferred), routes)
		}
		return routes
	}
	route := routingRoleRoute(role, routingRoleEngine(role, provisioning.Engines))
	if len(provisioning.Engines) == 1 {
		return route + ", the one engine run-body.env provisions"
	}
	return route
}

func routingRoleCopy(role string) (title, about string) {
	switch role {
	case "exploration":
		return "Exploration", "Maps the pull request and plans what specialist reviewers should examine."
	case "proposer":
		return "Reviewers (default)", "Default engine and model used by reviewers proposing findings."
	case "verifier":
		return "Verification", "Checks each proposed finding against the code to confirm or refute it."
	case "brief-planner":
		return "Brief planner", "Selects which repository .review/ briefs apply to a change and splits up the work."
	case "judgement":
		return "Judgement", "Handles push inspection, review mode selection, verdict classification, and deduplication."
	case "description":
		return "Repository description writer", "Generates and refreshes the repository's structural overview."
	case "walkthrough":
		return "Walkthrough writer", "Writes the pull request summary walkthrough."
	case "walkthrough-diagrams":
		return "Walkthrough diagrammer", "Traces affected code flows to build sequence diagrams for walkthroughs."
	default:
		return role, "Engine, model, and reasoning effort for the " + role + " workflow role."
	}
}

func specialistConcernCopy(concern string) (title, about string) {
	switch concern {
	case "failure":
		return "Failure & resilience", "Overrides the reviewer model for error handling, retries, timeouts, and failure-path checks."
	case "fit":
		return "Architecture & fit", "Overrides the reviewer model for codebase conventions, structure, and project guidance checks."
	case "logic":
		return "Correctness & logic", "Overrides the reviewer model for bugs, edge cases, state handling, and logic errors."
	case "security":
		return "Security", "Overrides the reviewer model for vulnerabilities, auth boundaries, and data exposure checks."
	case "tests":
		return "Tests", "Overrides the reviewer model for test coverage, brittle assertions, and missing edge-case tests."
	default:
		return concern, "Overrides the reviewer model for the " + concern + " specialist."
	}
}

// settingsCatalogue is every setting, each routing role's default given for
// a deployment provisioning the engines provisioning names.
func settingsCatalogue(provisioning engineProvisioning) []Setting {
	settings := []Setting{
		serviceSetting("service.bot-login", "Bot username", "Default forge account username that Minos reviews under.", "", TextForm),
		serviceSetting("service.commit-author-name", "Git commit author name", "Author name used when Minos commits files (such as filed findings or failure logs).", "Same as the bot username", TextForm),
		serviceSetting("service.commit-author-email", "Git commit author email", "Author email address used when Minos commits files.", "<bot-login>@minos.invalid", TextForm),
		serviceSetting("service.status-context", "Commit status name", "Name of the commit status Minos posts and checks to tell whether a commit was already reviewed.", defaultStatusContext, TextForm),
		serviceSetting("listener.bind", "Listen address", "Host and port the Minos HTTP server binds to for webhooks, status endpoints, and this web interface.", "", TextForm).restartsWith(whenReceiverStarts),
		serviceSetting("listener.page-credential-file", "Web sign-in credential file", "Path to the file containing the operator credential for this web interface. Replacing its contents updates the credential immediately and signs out existing sessions.", "Not set (web interface is disabled).", TextForm).restartsWith(whenReceiverStarts),
		serviceSetting("listener.status-token-file", "Status API token file", "Path to the file containing the bearer token required to access the JSON status endpoints.", "Not set (status endpoints are disabled).", TextForm).restartsWith(whenReceiverStarts),
		serviceSetting("runs.max-concurrent", "Concurrent review runs", "Maximum number of review runs allowed to execute at the same time.", "1", NumberForm),
		serviceSetting("runs.memory-envelope-gib", "Shared run memory limit (GiB)", "Total memory, in GiB, shared across all active review runs through systemd.", strconv.Itoa(defaultRunMemoryEnvelopeGiB), NumberForm).restartsWith(whenUnitsInstalled),
		serviceSetting("runs.pressure-threshold-percent", "Memory wind-down threshold (%)", "When one run's own anonymous memory plus swap reaches this share of its memory ceiling, which is the whole shared run memory limit, on two samples in a row, the run finishes its current stage and hands off to a fresh run.", strconv.Itoa(defaultRunPressureThresholdPercent), NumberForm),
		serviceSetting("runs.duration-ceiling", "Maximum run duration", "Time limit before an active run is stopped, written as a Go duration (for example 12h or 90m).", defaultRunDurationCeiling, TextForm),
		serviceSetting("ensemble.concurrency-claude", "Concurrent Claude agents", "Maximum number of Claude agents a single review workflow may run at the same time.", strconv.Itoa(defaultEngineConcurrency), NumberForm),
		serviceSetting("ensemble.concurrency-codex", "Concurrent Codex agents", "Maximum number of Codex agents a single review workflow may run at the same time.", strconv.Itoa(defaultEngineConcurrency), NumberForm),
		serviceSetting("ensemble.concurrency-agy", "Concurrent Antigravity agents", "Maximum number of Antigravity (Gemini) agents a single review workflow may run at the same time.", strconv.Itoa(defaultEngineConcurrency), NumberForm),
		serviceSetting("ensemble.agent-ceiling", "Total concurrent agents per workflow", "Maximum number of agents a review workflow may run at once across all engines combined.", "Uses the runtime's default limit", NumberForm),
		serviceSetting("runs.dir", "Run working directory", "Directory where each active review run stores its working files.", "", TextForm),
		serviceSetting("runs.failure-log", "Local failure log", "File outside the run directory where the service records a stalled continuation it stops and an attention status it could not write, and where the sweep records a crashed run when no failures repository is set. A run's own failures go to the file MINOS_FAILURE_LOG names in run-body.env, which the shipped files set to the same path.", "Not set: the service keeps no record of stops, and without a failures repository the sweep keeps the directory of a crashed run that left failure evidence rather than delete it unrecorded.", TextForm),
		serviceSetting("runs.failures-repo", "Failures repository checkout", "Local checkout of a repository whose FAILURES.md file receives recorded run failures.", "Not set (failures go to the local failure log instead).", TextForm),
		serviceSetting("runs.failures-forge", "Failures repository forge", "Configured forge that hosts the failures repository.", "The configured forge, when only one forge is set up.", TextForm),
		serviceSetting("runs.failures-credential-file", "Failures repository credential file", "Path to the credential file used to push updates to the failures repository.", "Not set (failures stay in the local checkout without pushing).", TextForm),
		serviceSetting("runs.archive-command", "Run archive command", "Command the sweep runs to archive a crashed run's directory before deleting it. A run that finishes archives itself through run-body, with MINOS_ARCHIVE_RUN in run-body.env or archive-run where archive.env is readable, whatever this says.", "Not set: the sweep deletes a crashed run's directory once its failure is recorded, without archiving it.", TextForm),
		serviceSetting("runs.timings-command", "Live worker timings command", "Command used to inspect active workers and timings for runs in progress.", "Not set (live worker timings are off; archived runs still record timings).", TextForm),
		serviceSetting("runs.recent-timings-command", "Recent runs & archive listing command", "Command used to fetch archived timing records since a cutoff, and called in inventory mode to list stored run bundles on the Archives screen.", "Not set (Recent runs, Timings, and Archives screens are unavailable).", TextForm),
		serviceSetting("runs.recent-timings-cache-seconds", "Archive listing cache duration (seconds)", "Seconds to cache the recent runs listing in memory before querying the archive host again.", strconv.Itoa(defaultRecentTimingsCacheSeconds), NumberForm),

		repositorySetting("review.mode", "Review mode", "How Minos reviews each head: dedicated concern specialists, general reviewers, or a choice between the two made for each head. Findings are verified the same way in all modes.", defaultReviewMode, ChoiceForm).choosing(slices.Clone(reviewModes)...),
		repositorySetting("review.depth", "Review depth", "How widely reviewers read surrounding code beyond the changed lines.", defaultReviewDepth, ChoiceForm).choosing(slices.Clone(reviewDepths)...),
		repositorySetting("review.threshold", "Blocking severity", "Gives each confirmed finding its default: at or above this severity it blocks the pull request, below it is advice sent to the filing destination. The verdict stage makes a finding below it block where its severity was graded too low or it restates a blocking defect, and sets aside, whatever its severity, a finding the description declares out of scope, one the author already has, and a request for a safeguard the project is not shown to need.", "High", ChoiceForm).choosing("Critical", "High", "Medium", "Low"),
		repositorySetting("review.request-changes-rounds", "Reconsider-approach reminder", "Number of rounds requesting changes on a pull request before Minos suggests stepping back to reconsider the overall approach.", strconv.Itoa(defaultRequestChangesRounds), NumberForm),
		repositorySetting("push-inspection.outcomes", "Push inspection options", "What push inspection may choose for a new head: skip review, review only what changed since the last head Minos finished reviewing, compared by the content of the files, or review the whole pull request (always allowed).", `["no-review", "increment", "full"]`, TOMLForm),

		repositorySetting("admission", "Pull request filters", "Rules deciding which open pull requests Minos reviews, based on drafts, forks, labels, authors, base branches, title, and changed files.", "Ready pull requests from the same repository (skips drafts and forks).", TOMLForm),
		repositorySetting("work-in-progress-branch-prefixes", "Ignored branch prefixes", "Pull requests from branches starting with any of these prefixes are skipped.", "None", TOMLForm),

		repositorySetting("filing-destination", "Advisory findings destination", "Where non-blocking findings no path rule takes are sent: a separate comment on the pull request, a file in a repository, a directory taking one file per finding, a repository issue, or discarded.", `{kind = "pull-request-comment"}`, TOMLForm),
		repositorySetting("filing-rules", "Advisory findings by path", "Ordered rules sending non-blocking findings on matching paths somewhere other than the main destination. The first rule whose path pattern matches the file a finding is about takes it; findings no rule takes go to the main destination.", "None (every finding goes to the main destination).", TOMLForm),
		repositorySetting("review.file-safeguard-requests", "File speculative hardening suggestions", "Send suggestions for extra safeguards against unobserved failures to the advisory filing destination instead of discarding them. They never block a pull request.", "false", BoolForm).choosing("false", "true"),
		repositorySetting("markers", "Pull request status markers", "Reactions or labels Minos sets on a pull request while reviewing, when clean, and when attention is needed.", `Eyes reaction while reviewing, thumbs-up when clean, none for attention.`, TOMLForm),
		repositorySetting("review.commit-status", "Publish commit status", "Post an informational commit status on each reviewed head. When off, the verdict stays on record in the summary comment, and in Minos's review wherever it requests changes.", "false", BoolForm).choosing("false", "true"),

		repositorySetting("description.enabled", "Repository description", "Maintain a generated overview of the repository's structure, updated when the default branch moves and provided to reviewers as background context.", "false", BoolForm).choosing("false", "true"),
		repositorySetting("walkthrough.enabled", "Pull request walkthroughs", "Add a summary walkthrough of what changed (grouped by topic and touched files) to the pull request summary comment once a review finishes.", "false", BoolForm).choosing("false", "true"),
		repositorySetting("walkthrough.diagrams", "Walkthrough sequence diagrams", "Include sequence diagrams tracing affected code flows inside the walkthrough. Only applies when pull request walkthroughs are enabled.", "false", BoolForm).choosing("false", "true"),
		repositorySetting("guidance-sources", "Project guidance documents", "Ordered list of files describing project conventions and intent, given to reviewers. Entries may point to files in this repository or another repository on the same forge.", "First found of AGENTS.md, CLAUDE.md, or README.md in the repository.", TOMLForm),

		repositorySetting("output.summary-sections", "Show review sections table", "Include the breakdown table of review sections and finding counts inside the summary comment.", "true", BoolForm).choosing("true", "false"),
		repositorySetting("output.review-briefs", "List applied review briefs", "Name which repository review briefs were applied when requesting changes.", "true", BoolForm).choosing("true", "false"),
		repositorySetting("output.templates", "Custom comment templates directory", "Directory containing custom Markdown templates (summary-comment.md, review-body.md, or finding-comment.md) to override the built-in layouts. Relative paths resolve from the configuration directory.", "Built-in templates", TextForm),
	}
	for _, role := range routingRoles {
		title, about := routingRoleCopy(role)
		settings = append(settings, repositorySetting("routing."+role, title, about, routingRoleDefault(role, provisioning), TOMLForm))
	}
	for _, concern := range specialistConcerns {
		title, about := specialistConcernCopy(concern)
		settings = append(settings, repositorySetting("routing.concerns."+concern, title, about, "Uses the default reviewers routing", TOMLForm))
	}
	settings = append(settings, Setting{
		Key:   []string{"adaptation", "run-body"},
		Scope: RepositoryFileScope,
		Title: "Run supervisor script",
		About: "Path to the executable launched for each review run of this repository.",
		Form:  TextForm,
	})
	return settings
}

// ParseSettingValue reads a value typed for setting into what the writer
// takes.
func ParseSettingValue(setting Setting, typed string) (any, error) {
	switch setting.Form {
	case TextForm:
		return typed, nil
	case NumberForm:
		number, err := strconv.ParseInt(strings.TrimSpace(typed), 10, 64)
		if err != nil {
			return nil, fmt.Errorf("%s takes a whole number", setting.Name())
		}
		return number, nil
	case BoolForm:
		value, err := strconv.ParseBool(typed)
		if err != nil {
			return nil, fmt.Errorf("%s takes true or false", setting.Name())
		}
		return value, nil
	case ChoiceForm:
		if !slices.Contains(setting.Choices, typed) {
			return nil, fmt.Errorf("%s takes one of %s", setting.Name(), strings.Join(setting.Choices, ", "))
		}
		return typed, nil
	}
	var decoded map[string]any
	if _, err := toml.Decode("value = "+typed, &decoded); err != nil {
		return nil, fmt.Errorf("%s: %q is not a TOML value as the file would hold it: %v", setting.Name(), typed, err)
	}
	if len(decoded) != 1 {
		// Lines after the value decode as keys of their own, which would be
		// dropped unwritten.
		return nil, fmt.Errorf("%s takes one value: %q holds more than one statement", setting.Name(), typed)
	}
	return copyTOMLValue(decoded["value"]), nil
}

// SettingState is one setting with where its value comes from.
type SettingState struct {
	Setting
	// Level is where the value that applies is set: the repository's file,
	// service.toml, or nowhere, when Default applies.
	Level SettingLevel
	// Value is the value at Level as the file holds it, spelled in TOML;
	// empty at SetNowhere.
	Value any
	// Typed is that value as the setting's form shows it for editing.
	Typed string
	// ServiceWide is, on a repository's page, the service-wide reading a
	// repository's own value overrides, or nil where service.toml sets none.
	ServiceWide *SettingState
	// File is the path a change to this setting is written to, and FileKey
	// the dotted key a hand edit of that file changes: the setting's Name in
	// a repository's file, its ServiceWideKey in service.toml.
	File    string
	FileKey string
}

// UsesDefault reports whether the value in force is the documented
// default, including explicit values the configuration treats as unset.
func (state SettingState) UsesDefault() bool {
	if state.Level == SetNowhere {
		return true
	}
	switch state.Name() {
	case "review.threshold", "review.mode", "review.depth":
		return state.Value == ""
	case "runs.max-concurrent", "ensemble.agent-ceiling":
		return state.Value == int64(0)
	case "runs.recent-timings-cache-seconds":
		seconds, ok := state.Value.(int64)
		return ok && seconds < 1
	case "service.status-context", "runs.duration-ceiling":
		// The loader refuses either set empty.
		return false
	}
	// Every other optional text setting set empty is unset to the loader.
	return state.Form == TextForm && !state.Required() && state.Value == ""
}

// Spelled is Value in TOML.
func (state SettingState) Spelled() string {
	if state.Level == SetNowhere {
		return ""
	}
	spelled, _ := inlineTOML(state.Value)
	return spelled
}

// ServiceSettings reads every setting service.toml holds: those of the service
// itself, each configured forge's, and the service-wide value of each
// per-repository setting, with where each value comes from.
func ServiceSettings(root string) ([]SettingState, error) {
	path := filepath.Join(root, "service.toml")
	service, err := decodeTOMLFile(path)
	if err != nil {
		return nil, err
	}
	var states []SettingState
	for _, setting := range settingsCatalogue(readEngineProvisioning(root)) {
		switch setting.Scope {
		case ServiceScope:
			states = append(states, readSetting(setting, path, setting.Key, service))
			if slices.Equal(setting.Key, []string{"listener", "status-token-file"}) {
				states = append(states, forgeStates(path, service)...)
			}
		case RepositoryScope:
			states = append(states, readSetting(setting, path, ServiceWideKey(setting.Key), service))
		}
	}
	return states, nil
}

// forgeStates reads the table of each forge service.toml configures, by
// forge name.
func forgeStates(path string, service map[string]any) []SettingState {
	forges, _ := service["forges"].(map[string]any)
	var states []SettingState
	for _, name := range sortedTOMLKeys(forges) {
		for _, setting := range forgeSettings {
			setting.Key = append([]string{"forges", name}, setting.Key...)
			states = append(states, readSetting(setting, path, setting.Key, service))
		}
	}
	return states
}

// RepositorySettings reads every setting of one enrolled repository: each
// per-repository setting where the repository's file, service.toml or
// neither sets it, by the rule the loader resolves it by, and the settings of
// the repository's file alone.
func RepositorySettings(root string, repo RepoConfig) ([]SettingState, error) {
	servicePath := filepath.Join(root, "service.toml")
	service, err := decodeTOMLFile(servicePath)
	if err != nil {
		return nil, err
	}
	own, err := decodeTOMLFile(repo.Path)
	if err != nil {
		return nil, err
	}
	var states []SettingState
	for _, setting := range settingsCatalogue(readEngineProvisioning(root)) {
		switch setting.Scope {
		case RepositoryFileScope:
			state := readSetting(setting, repo.Path, setting.Key, own)
			if state.Level != SetNowhere {
				state.Level = SetForRepository
			}
			states = append(states, state)
		case RepositoryScope:
			serviceWide := readSetting(setting, servicePath, ServiceWideKey(setting.Key), service)
			state := readSetting(setting, repo.Path, setting.Key, own)
			if state.Level == SetNowhere {
				// The service-wide value applies, and the field offers it as
				// the start of an override.
				state.Level, state.Value, state.Typed = serviceWide.Level, serviceWide.Value, serviceWide.Typed
			} else {
				state.Level = SetForRepository
			}
			if serviceWide.Level == SetServiceWide {
				state.ServiceWide = &serviceWide
			}
			states = append(states, state)
		}
	}
	return states, nil
}

// readSetting reads setting at key in the decoded file at path.
func readSetting(setting Setting, path string, key []string, decoded map[string]any) SettingState {
	state := SettingState{Setting: setting, Level: SetNowhere, File: path, FileKey: dottedTOMLKey(key)}
	value, defined := lookupTOMLPath(decoded, key)
	if !defined {
		return state
	}
	state.Level, state.Value = SetServiceWide, value
	switch typed := value.(type) {
	case string:
		if setting.Form != TOMLForm {
			state.Typed = typed
			return state
		}
	case bool:
		if setting.Form == BoolForm {
			state.Typed = strconv.FormatBool(typed)
			return state
		}
	case int64:
		if setting.Form == NumberForm {
			state.Typed = strconv.FormatInt(typed, 10)
			return state
		}
	}
	state.Typed, _ = inlineTOML(value)
	return state
}

func decodeTOMLFile(path string) (map[string]any, error) {
	content, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	decoded, err := decodeTOMLGeneric(string(content))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return decoded, nil
}

// FindSetting is the setting named name among states, as a submitted form
// names it.
func FindSetting(states []SettingState, name string) (SettingState, bool) {
	index := slices.IndexFunc(states, func(state SettingState) bool { return state.Name() == name })
	if index < 0 {
		return SettingState{}, false
	}
	return states[index], true
}
