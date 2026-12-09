package webpage

import (
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// choiceOption describes one selectable value for a choice setting with a
// plain-English label and explanation.
type choiceOption struct {
	Value       string
	Label       string
	Description string
}

// Structured editor view models for TOML-backed settings. Every model is
// populated from the current configuration value (or a refused POST so user
// edits survive validation errors) and falls back to raw TOML when an on-disk
// value contains unknown keys or unexpected types.

type pushOutcomesForm struct {
	AllowNoReview  bool
	AllowIncrement bool
}

type routingForm struct {
	Engine        string
	Model         string
	Effort        string
	EngineOptions []choiceOption
	EffortOptions []string
}

// routingEngineOptions are the engines a route may name, each labelled as
// the settings name it.
func routingEngineOptions() []choiceOption {
	var options []choiceOption
	for _, engine := range shell.RoutingEngines() {
		options = append(options, choiceOption{Value: engine, Label: shell.EngineTitle(engine)})
	}
	return options
}

type filingForm struct {
	Kind       string
	Repository string
	Path       string
}

// filingRuleRow is one path rule as the editor shows it: its globs one to
// a line, beside the destination it names. A glob may hold spaces and
// commas, so only a line break separates two.
type filingRuleRow struct {
	Match      string
	Kind       string
	Repository string
	Path       string
}

type filingRulesForm struct {
	Rows []filingRuleRow
}

// KindOptions are the destinations each rule's select offers.
func (filingRulesForm) KindOptions() []choiceOption { return filingKindOptions }

// TemplateRows ends with the inert row the Add rule button copies.
func (form filingRulesForm) TemplateRows() []filingRuleRow {
	return append(slices.Clone(form.Rows), filingRuleRow{Kind: shell.FilingKindPullRequestComment})
}

// filingKindOptions are the destinations a path rule may name, in the order
// the editor offers them.
var filingKindOptions = []choiceOption{
	{Value: shell.FilingKindPullRequestComment, Label: "Pull request comment"},
	{Value: shell.FilingKindFile, Label: "File in a repository"},
	{Value: shell.FilingKindDirectory, Label: "Directory, one file per finding"},
	{Value: shell.FilingKindIssue, Label: "Issue on a repository"},
	{Value: shell.FilingKindNone, Label: "Nowhere (discard)"},
}

type admissionForm struct {
	Drafts        string
	AllowForks    bool
	Labels        string
	ExcludeLabels string
	Authors       string
	BaseBranches  string
	TitlePattern  string
	Paths         string
}

type markerField struct {
	Key          string
	Title        string
	DefaultLabel string
	Kind         string // "", "reaction", "label"
	Value        string
}

type markersForm struct {
	Fields []markerField
}

type guidanceRow struct {
	Path       string
	Repository string
}

type guidanceForm struct {
	Rows []guidanceRow
}

// settingPresentation builds the human-friendly summary, defaults, editor kind,
// and structured form state for a single setting row.
func populateSettingPresentation(row *settingRow, r *http.Request) {
	name := row.Name()
	row.Title = row.Setting.Title
	if row.Title == "" {
		row.Title = name
	}
	row.Unit = settingUnit(name)
	row.Placeholder = settingPlaceholder(name)
	row.DefaultDisplay, row.DefaultIsCode = formatDefaultDisplay(row.Setting)
	if row.ServiceWide != nil {
		row.ServiceWideDisplay, row.ServiceWideIsCode = formatCurrentDisplay(*row.ServiceWide)
	}
	row.DisplayValue, row.DisplayIsCode = formatCurrentDisplay(row.SettingState)
	if !row.Refused {
		// A control offers nothing for a value it cannot show, so the
		// operator types or chooses the value that replaces it.
		if row.ValueProblem = unshownValueProblem(row.SettingState); row.ValueProblem != "" {
			row.Field = ""
		}
	}

	switch row.Form {
	case shell.BoolForm:
		row.EditorKind = "bool"
		if row.UsesDefault() && !row.Refused {
			row.Field = row.Default
		}
	case shell.ChoiceForm:
		row.EditorKind = "choice"
		row.ChoiceOptions = choiceOptionsFor(name, row.Choices)
		if row.UsesDefault() && !row.Refused {
			row.Field = row.Default
		}
	case shell.NumberForm:
		row.EditorKind = "number"
		// A number the file leaves unset opens on its default; one the file
		// sets opens on what it holds, even where the loader reads it as the
		// default.
		if _, err := strconv.ParseInt(row.Default, 10, 64); err == nil && row.Level == shell.SetNowhere && !row.Refused {
			row.Field = row.Default
		}
	case shell.TextForm:
		row.EditorKind = "text"
	case shell.TOMLForm:
		populateStructuredEditor(row, r)
	default:
		row.EditorKind = "text"
	}
}

// unshownValueProblem says why the value a file holds for a setting with a
// switch, a set of options, a number field or a text field is one that
// control cannot show, or is empty where it can. The control then offers no
// value of its own, and changeSetting refuses it saved empty, so nothing is
// written that the operator did not choose or type.
func unshownValueProblem(state shell.SettingState) string {
	if state.Level == shell.SetNowhere || state.UsesDefault() {
		return ""
	}
	spelled := state.Spelled()
	switch state.Form {
	case shell.BoolForm:
		if _, ok := state.Value.(bool); !ok {
			return fmt.Sprintf("The file holds %s, which is neither on nor off. Choose one to replace it, or reset the setting.", spelled)
		}
	case shell.ChoiceForm:
		if s, ok := state.Value.(string); !ok || !slices.Contains(state.Choices, s) {
			return fmt.Sprintf("The file holds %s, which is not one of the options. Choose one to replace it, or reset the setting.", spelled)
		}
	case shell.NumberForm:
		if _, ok := state.Value.(int64); !ok {
			return fmt.Sprintf("The file holds %s, which is not a whole number. Enter one to replace it, or reset the setting.", spelled)
		}
	case shell.TextForm:
		if _, ok := state.Value.(string); !ok {
			return fmt.Sprintf("The file holds %s, which is not text. Enter text to replace it, or reset the setting.", spelled)
		}
	}
	return ""
}

func settingUnit(name string) string {
	switch name {
	case "runs.memory-envelope-gib":
		return "GiB"
	case "runs.pressure-threshold-percent":
		return "%"
	case "runs.recent-timings-cache-seconds":
		return "seconds"
	case "runs.max-concurrent":
		return "concurrent runs"
	case "review.request-changes-rounds":
		return "rounds"
	case "ensemble.concurrency-claude", "ensemble.concurrency-codex", "ensemble.concurrency-agy", "ensemble.agent-ceiling":
		return "agents"
	default:
		return ""
	}
}

func settingPlaceholder(name string) string {
	switch name {
	case "service.bot-login":
		return "e.g. minos-bot"
	case "service.commit-author-name":
		return "Same as bot username"
	case "service.commit-author-email":
		return "e.g. minos@example.com"
	case "service.status-context":
		return "Minos"
	case "listener.bind":
		return "e.g. 127.0.0.1:8919 or :8919"
	case "listener.page-credential-file":
		return "/etc/minos/page.credential"
	case "listener.status-token-file":
		return "/etc/minos/status.token"
	case "runs.dir":
		return "/var/lib/minos/runs"
	case "runs.duration-ceiling":
		return "12h"
	case "output.templates":
		return "Path to custom template directory"
	default:
		return ""
	}
}

func choiceOptionsFor(name string, choices []string) []choiceOption {
	switch name {
	case "review.mode":
		return []choiceOption{
			{Value: "specialist", Label: "Specialist", Description: "Maps the change first, then assigns dedicated specialists for logic, security, failure paths, tests, and codebase fit."},
			{Value: "quick", Label: "Quick", Description: "One general reviewer looks for every kind of problem, joined by others only where the change is too large for one. Lighter, with the same verification step."},
			{Value: "automatic", Label: "Automatic", Description: "Before each review, a judgement stage reads the change and picks Quick where a defect in it would be cheap or hard to miss, and Specialist otherwise. Size does not decide it."},
		}
	case "review.depth":
		return []choiceOption{
			{Value: "light", Label: "Light", Description: "Stays close to the diff with focused context reads."},
			{Value: "standard", Label: "Standard", Description: "Explores surrounding callers, contracts, and related files."},
			{Value: "thorough", Label: "Thorough", Description: "Reads widely across affected subsystems and edge cases."},
		}
	case "review.threshold":
		return []choiceOption{
			{Value: "Critical", Label: "Critical", Description: "By default only critical findings block the pull request."},
			{Value: "High", Label: "High", Description: "By default critical and high-severity findings block the pull request."},
			{Value: "Medium", Label: "Medium", Description: "By default critical, high, and medium-severity findings block the pull request."},
			{Value: "Low", Label: "Low", Description: "By default every confirmed finding blocks the pull request."},
		}
	default:
		options := make([]choiceOption, 0, len(choices))
		for _, choice := range choices {
			options = append(options, choiceOption{Value: choice, Label: choice})
		}
		return options
	}
}

func choiceLabel(name, value string) string {
	for _, option := range choiceOptionsFor(name, nil) {
		if option.Value == value {
			return option.Label
		}
	}
	return value
}

func formatBoolLabel(v bool) string {
	if v {
		return "On"
	}
	return "Off"
}

func formatDefaultDisplay(setting shell.Setting) (text string, isCode bool) {
	if setting.Default == "" {
		return "Required — Minos will not start without this.", false
	}
	switch setting.Form {
	case shell.BoolForm:
		if setting.Default == "true" {
			return "On", false
		}
		return "Off", false
	case shell.ChoiceForm:
		return choiceLabel(setting.Name(), setting.Default), false
	case shell.NumberForm:
		return formatNumberWithUnit(setting.Name(), setting.Default), false
	case shell.TOMLForm:
		switch setting.Name() {
		case "push-inspection.outcomes":
			return "Skip review, incremental, or full", false
		case "filing-destination":
			return "Pull request comment", false
		case "filing-rules":
			return "None", false
		default:
			return setting.Default, false
		}
	default:
		if strings.HasPrefix(setting.Default, "/") || setting.Name() == "runs.duration-ceiling" || setting.Name() == "service.status-context" || strings.HasSuffix(setting.Name(), ".signature-header") {
			return setting.Default, true
		}
		return setting.Default, false
	}
}

func formatCurrentDisplay(state shell.SettingState) (string, bool) {
	name := state.Name()
	if state.UsesDefault() {
		if state.Default == "" {
			return "Not set (required)", false
		}
		switch state.Form {
		case shell.BoolForm:
			return formatBoolLabel(state.Default == "true"), false
		case shell.ChoiceForm:
			return choiceLabel(name, state.Default), false
		case shell.NumberForm:
			return formatNumberWithUnit(name, state.Default), false
		case shell.TOMLForm:
			switch {
			case name == "push-inspection.outcomes":
				return "Skip review, incremental, or full", false
			case name == "filing-destination":
				return "Pull request comment", false
			case name == "filing-rules":
				return "None", false
			case name == "admission":
				return "Ready PRs (skips drafts and forks)", false
			case name == "work-in-progress-branch-prefixes":
				return "None", false
			case name == "guidance-sources":
				return "Repository default (AGENTS.md, CLAUDE.md, or README.md)", false
			case name == "markers":
				return "Reviewing: eyes · Clean: +1", false
			case strings.HasPrefix(name, "routing.concerns."):
				return "Uses default reviewers routing", false
			default:
				return state.Default, false
			}
		default:
			if strings.HasPrefix(state.Default, "/") || name == "runs.duration-ceiling" || name == "service.status-context" || strings.HasSuffix(name, ".signature-header") {
				return state.Default, true
			}
			return state.Default, false
		}
	}

	switch state.Form {
	case shell.BoolForm:
		if b, ok := state.Value.(bool); ok {
			return formatBoolLabel(b), false
		}
		return state.Spelled(), true
	case shell.ChoiceForm:
		if s, ok := state.Value.(string); ok && slices.Contains(state.Choices, s) {
			return choiceLabel(name, s), false
		}
		return state.Spelled(), true
	case shell.NumberForm:
		if _, ok := state.Value.(int64); ok {
			return formatNumberWithUnit(name, state.Typed), false
		}
		return state.Spelled(), true
	case shell.TextForm:
		if s, ok := state.Value.(string); ok {
			return s, true
		}
		return state.Spelled(), true
	case shell.TOMLForm:
		return formatStructuredSummary(name, state.Value)
	default:
		return state.Spelled(), true
	}
}

func formatNumberWithUnit(name, raw string) string {
	switch name {
	case "runs.memory-envelope-gib":
		return raw + " GiB"
	case "runs.pressure-threshold-percent":
		return raw + "%"
	case "runs.recent-timings-cache-seconds":
		return raw + "s"
	default:
		return raw
	}
}

func formatStructuredSummary(name string, value any) (string, bool) {
	switch {
	case name == "push-inspection.outcomes":
		items, ok := stringSliceValue(value)
		if !ok {
			return fallbackSpelled(value), true
		}
		var parts []string
		for _, item := range items {
			switch item {
			case "no-review":
				parts = append(parts, "Skip review")
			case "increment":
				parts = append(parts, "Incremental")
			case "full":
				parts = append(parts, "Full review")
			default:
				parts = append(parts, item)
			}
		}
		if len(parts) == 0 {
			return "None (invalid)", false
		}
		return strings.Join(parts, " · "), false

	case name == "work-in-progress-branch-prefixes":
		items, ok := stringSliceValue(value)
		if !ok {
			return fallbackSpelled(value), true
		}
		if len(items) == 0 {
			return "None", false
		}
		return strings.Join(items, ", "), true

	case name == "filing-destination":
		form, ok := decodeFiling(value)
		if !ok {
			return fallbackSpelled(value), true
		}
		return filingDestinationSummary(form.Kind, form.Repository, form.Path), false

	case name == "filing-rules":
		form, ok := decodeFilingRules(value)
		if !ok {
			return fallbackSpelled(value), true
		}
		if len(form.Rows) == 0 {
			return "None", false
		}
		parts := make([]string, 0, len(form.Rows))
		for _, rule := range form.Rows {
			parts = append(parts, strings.Join(splitLines(rule.Match), ", ")+" → "+filingDestinationSummary(rule.Kind, rule.Repository, rule.Path))
		}
		return strings.Join(parts, " · "), false

	case name == "admission":
		form, ok := decodeAdmission(value)
		if !ok {
			return fallbackSpelled(value), true
		}
		var parts []string
		switch form.Drafts {
		case "", "ready":
			parts = append(parts, "Ready PRs")
		case "any":
			parts = append(parts, "Ready and draft PRs")
		case "only":
			parts = append(parts, "Draft PRs only")
		default:
			parts = append(parts, "Drafts: "+form.Drafts)
		}
		if form.AllowForks {
			parts = append(parts, "Forks allowed")
		} else {
			parts = append(parts, "No forks")
		}
		if labels := splitLines(form.Labels); len(labels) > 0 {
			parts = append(parts, "Labels: "+strings.Join(labels, ", "))
		}
		if excluded := splitLines(form.ExcludeLabels); len(excluded) > 0 {
			parts = append(parts, "Exclude: "+strings.Join(excluded, ", "))
		}
		if authors := splitLines(form.Authors); len(authors) > 0 {
			parts = append(parts, "Authors: "+strings.Join(authors, ", "))
		}
		if branches := splitLines(form.BaseBranches); len(branches) > 0 {
			parts = append(parts, "Branches: "+strings.Join(branches, ", "))
		}
		if form.TitlePattern != "" {
			parts = append(parts, "Title filter")
		}
		if paths := splitLines(form.Paths); len(paths) > 0 {
			parts = append(parts, fmt.Sprintf("%d path %s", len(paths), plural(len(paths), "rule", "rules")))
		}
		return strings.Join(parts, " · "), false

	case name == "markers":
		form, ok := decodeMarkers(value)
		if !ok {
			return fallbackSpelled(value), true
		}
		var parts []string
		for _, f := range form.Fields {
			switch f.Kind {
			case "reaction":
				parts = append(parts, fmt.Sprintf("%s: %s reaction", f.Title, f.Value))
			case "label":
				parts = append(parts, fmt.Sprintf("%s: label %q", f.Title, f.Value))
			default:
				if f.Key == "in-flight" {
					parts = append(parts, "While reviewing: eyes")
				} else if f.Key == "clean" {
					parts = append(parts, "When clean: +1")
				}
			}
		}
		return strings.Join(parts, " · "), false

	case name == "guidance-sources":
		form, ok := decodeGuidance(value)
		if !ok {
			return fallbackSpelled(value), true
		}
		if len(form.Rows) == 0 {
			return "Repository default (AGENTS.md, CLAUDE.md, or README.md)", false
		}
		var parts []string
		for _, g := range form.Rows {
			if g.Repository != "" {
				parts = append(parts, g.Repository+":"+g.Path)
			} else {
				parts = append(parts, g.Path)
			}
		}
		return strings.Join(parts, ", "), true

	case strings.HasPrefix(name, "routing."):
		form, ok := decodeRouting(value)
		if !ok {
			return fallbackSpelled(value), true
		}
		var parts []string
		if form.Engine != "" {
			parts = append(parts, shell.EngineTitle(form.Engine))
		}
		if form.Model != "" {
			parts = append(parts, form.Model)
		}
		if form.Effort != "" {
			parts = append(parts, form.Effort+" effort")
		}
		if len(parts) == 0 {
			return "Runtime default", false
		}
		return strings.Join(parts, " · "), false
	}
	return fallbackSpelled(value), true
}

func fallbackSpelled(value any) string {
	if value == nil {
		return ""
	}
	return fmt.Sprint(value)
}

// populateStructuredEditor picks the friendly structured editor for a TOMLForm
// setting, or falls back to raw TOML when an existing value on disk has unknown
// keys / unexpected types (or when a raw TOML submission was refused).
func populateStructuredEditor(row *settingRow, r *http.Request) {
	name := row.Name()
	if row.Refused && r.PostFormValue("format") != "structured" {
		row.EditorKind = "toml"
		return
	}

	switch {
	case name == "push-inspection.outcomes":
		if row.Refused {
			selected := r.PostForm["outcome"]
			row.EditorKind = "push-outcomes"
			row.PushOutcomes = &pushOutcomesForm{
				AllowNoReview:  slices.Contains(selected, "no-review"),
				AllowIncrement: slices.Contains(selected, "increment"),
			}
			return
		}
		if row.Level == shell.SetNowhere {
			row.EditorKind = "push-outcomes"
			row.PushOutcomes = &pushOutcomesForm{AllowNoReview: true, AllowIncrement: true}
			return
		}
		items, ok := stringSliceValue(row.Value)
		if !ok || !allKnownOutcomes(items) {
			row.EditorKind = "toml"
			row.RawTOMLReason = "This setting contains an unrecognised value. Edit the raw TOML below to repair it, or reset to default."
			return
		}
		row.EditorKind = "push-outcomes"
		row.PushOutcomes = &pushOutcomesForm{
			AllowNoReview:  slices.Contains(items, "no-review"),
			AllowIncrement: slices.Contains(items, "increment"),
		}

	case name == "work-in-progress-branch-prefixes":
		if row.Refused {
			row.EditorKind = "string-list"
			row.Field = r.PostFormValue("lines")
			return
		}
		if row.Level == shell.SetNowhere {
			row.EditorKind = "string-list"
			row.Field = ""
			return
		}
		items, ok := stringSliceValue(row.Value)
		if !ok {
			row.EditorKind = "toml"
			row.RawTOMLReason = "This setting is not a list of branch prefixes. Edit the raw TOML below to repair it, or reset to default."
			return
		}
		row.EditorKind = "string-list"
		row.Field = strings.Join(items, "\n")

	case strings.HasPrefix(name, "routing."):
		if row.Refused {
			row.EditorKind = "routing"
			row.Routing = &routingForm{
				Engine:        strings.TrimSpace(r.PostFormValue("routing_engine")),
				Model:         strings.TrimSpace(r.PostFormValue("routing_model")),
				Effort:        strings.TrimSpace(r.PostFormValue("routing_effort")),
				EngineOptions: routingEngineOptions(),
				EffortOptions: shell.RoutingEfforts(),
			}
			return
		}
		if row.Level == shell.SetNowhere {
			row.EditorKind = "routing"
			row.Routing = &routingForm{
				EngineOptions: routingEngineOptions(),
				EffortOptions: shell.RoutingEfforts(),
			}
			return
		}
		form, ok := decodeRouting(row.Value)
		if !ok {
			row.EditorKind = "toml"
			row.RawTOMLReason = "This routing table contains unrecognised keys or invalid values. Edit the raw TOML below to repair it, or reset to default."
			return
		}
		form.EngineOptions = routingEngineOptions()
		form.EffortOptions = shell.RoutingEfforts()
		row.EditorKind = "routing"
		row.Routing = &form

	case name == "filing-destination":
		if row.Refused {
			row.EditorKind = "filing"
			row.Filing = &filingForm{
				Kind:       strings.TrimSpace(r.PostFormValue("filing_kind")),
				Repository: strings.TrimSpace(r.PostFormValue("filing_repository")),
				Path:       strings.TrimSpace(r.PostFormValue("filing_path")),
			}
			return
		}
		if row.Level == shell.SetNowhere {
			row.EditorKind = "filing"
			row.Filing = &filingForm{Kind: shell.FilingKindPullRequestComment}
			return
		}
		form, ok := decodeFiling(row.Value)
		if !ok {
			row.EditorKind = "toml"
			row.RawTOMLReason = "This filing configuration contains unrecognised keys or invalid values. Edit the raw TOML below to repair it, or reset to default."
			return
		}
		row.EditorKind = "filing"
		row.Filing = &form

	case name == "filing-rules":
		row.EditorKind = "filing-rules"
		if row.Editing {
			return
		}
		if row.Refused {
			form := readFilingRulesPostForm(r)
			row.FilingRules = &form
			return
		}
		form := filingRulesForm{}
		if row.Level != shell.SetNowhere {
			decoded, ok := decodeFilingRules(row.Value)
			if !ok {
				row.EditorKind = "toml"
				row.RawTOMLReason = "These path rules contain unrecognised keys or invalid values. Edit the raw TOML below to repair them, or reset to default."
				return
			}
			form = decoded
		}
		row.FilingRules = &form

	case name == "admission":
		if row.Refused {
			row.EditorKind = "admission"
			row.Admission = &admissionForm{
				Drafts:        strings.TrimSpace(r.PostFormValue("admission_drafts")),
				AllowForks:    r.PostFormValue("admission_allow_forks") == "true",
				Labels:        r.PostFormValue("admission_labels"),
				ExcludeLabels: r.PostFormValue("admission_exclude_labels"),
				Authors:       r.PostFormValue("admission_authors"),
				BaseBranches:  r.PostFormValue("admission_base_branches"),
				TitlePattern:  r.PostFormValue("admission_title_pattern"),
				Paths:         r.PostFormValue("admission_paths"),
			}
			return
		}
		if row.Level == shell.SetNowhere {
			row.EditorKind = "admission"
			row.Admission = &admissionForm{}
			return
		}
		form, ok := decodeAdmission(row.Value)
		if !ok {
			row.EditorKind = "toml"
			row.RawTOMLReason = "These pull request filter rules contain unrecognised keys or invalid types. Edit the raw TOML below to repair them, or reset to default."
			return
		}
		row.EditorKind = "admission"
		row.Admission = &form

	case name == "markers":
		if row.Refused {
			row.EditorKind = "markers"
			row.Markers = readMarkersPostForm(r)
			return
		}
		if row.Level == shell.SetNowhere {
			row.EditorKind = "markers"
			row.Markers = defaultMarkersForm()
			return
		}
		form, ok := decodeMarkers(row.Value)
		if !ok {
			row.EditorKind = "toml"
			row.RawTOMLReason = "These marker rules contain unrecognised keys or invalid types. Edit the raw TOML below to repair them, or reset to default."
			return
		}
		row.EditorKind = "markers"
		row.Markers = &form

	case name == "guidance-sources":
		if row.Refused {
			row.EditorKind = "guidance"
			form := readGuidancePostForm(r)
			form.Rows = append(form.Rows, guidanceRow{})
			row.Guidance = &form
			return
		}
		if row.Level == shell.SetNowhere {
			row.EditorKind = "guidance"
			row.Guidance = &guidanceForm{Rows: []guidanceRow{{}}}
			return
		}
		form, ok := decodeGuidance(row.Value)
		if !ok {
			row.EditorKind = "toml"
			row.RawTOMLReason = "These guidance entries contain unrecognised keys or invalid types. Edit the raw TOML below to repair them, or reset to default."
			return
		}
		form.Rows = append(form.Rows, guidanceRow{})
		row.EditorKind = "guidance"
		row.Guidance = &form

	default:
		row.EditorKind = "toml"
	}
}

// parseStructuredSettingForm converts a structured HTML form submission into
// the Go value expected by WriteServiceSetting / WriteRepositorySetting.
func parseStructuredSettingForm(setting shell.Setting, r *http.Request) (any, error) {
	name := setting.Name()
	switch {
	case name == "push-inspection.outcomes":
		selected := r.PostForm["outcome"]
		var out []any
		if slices.Contains(selected, "no-review") {
			out = append(out, "no-review")
		}
		if slices.Contains(selected, "increment") {
			out = append(out, "increment")
		}
		out = append(out, "full")
		return out, nil

	case name == "work-in-progress-branch-prefixes":
		lines := splitLines(r.PostFormValue("lines"))
		out := make([]any, 0, len(lines))
		for _, line := range lines {
			out = append(out, line)
		}
		return out, nil

	case strings.HasPrefix(name, "routing."):
		engine := strings.TrimSpace(r.PostFormValue("routing_engine"))
		model := strings.TrimSpace(r.PostFormValue("routing_model"))
		effort := strings.TrimSpace(r.PostFormValue("routing_effort"))
		out := map[string]any{}
		if engine != "" {
			out["engine"] = engine
		}
		if model != "" {
			out["model"] = model
		}
		if effort != "" {
			out["effort"] = effort
		}
		return out, nil

	case name == "filing-destination":
		return filingDestinationValue(
			strings.TrimSpace(r.PostFormValue("filing_kind")),
			strings.TrimSpace(r.PostFormValue("filing_repository")),
			strings.TrimSpace(r.PostFormValue("filing_path")),
		), nil

	case name == "filing-rules":
		form := readFilingRulesPostForm(r)
		out := make([]any, 0, len(form.Rows))
		for index, rule := range form.Rows {
			if rule.Match == "" {
				return nil, fmt.Errorf("Enter at least one path pattern for filing rule %d, or remove the rule.", index+1)
			}
			entry := filingDestinationValue(rule.Kind, rule.Repository, rule.Path)
			globs := []any{}
			for _, glob := range splitLines(rule.Match) {
				globs = append(globs, glob)
			}
			entry["match"] = globs
			out = append(out, entry)
		}
		return out, nil

	case name == "admission":
		out := map[string]any{}
		if drafts := strings.TrimSpace(r.PostFormValue("admission_drafts")); drafts != "" && drafts != "ready" {
			out["drafts"] = drafts
		}
		if r.PostFormValue("admission_allow_forks") == "true" {
			out["allow-forks"] = true
		}
		for _, pair := range []struct{ key, field string }{
			{"labels", "admission_labels"},
			{"exclude-labels", "admission_exclude_labels"},
			{"authors", "admission_authors"},
			{"base-branches", "admission_base_branches"},
			{"paths", "admission_paths"},
		} {
			if items := splitLines(r.PostFormValue(pair.field)); len(items) > 0 {
				vals := make([]any, 0, len(items))
				for _, item := range items {
					vals = append(vals, item)
				}
				out[pair.key] = vals
			}
		}
		if pattern := r.PostFormValue("admission_title_pattern"); pattern != "" {
			out["title-pattern"] = pattern
		}
		return out, nil

	case name == "markers":
		form := readMarkersPostForm(r)
		out := map[string]any{}
		for _, f := range form.Fields {
			switch f.Kind {
			case "reaction":
				out[f.Key] = map[string]any{"reaction": f.Value}
			case "label":
				out[f.Key] = map[string]any{"label": f.Value}
			}
		}
		return out, nil

	case name == "guidance-sources":
		form := readGuidancePostForm(r)
		out := make([]any, 0, len(form.Rows))
		for _, row := range form.Rows {
			if row.Path == "" && row.Repository == "" {
				continue
			}
			entry := map[string]any{"path": row.Path}
			if row.Repository != "" {
				entry["repository"] = row.Repository
			}
			out = append(out, entry)
		}
		return out, nil
	}

	return shell.ParseSettingValue(setting, r.PostFormValue("value"))
}

func allKnownOutcomes(items []string) bool {
	for _, item := range items {
		switch item {
		case "no-review", "increment", "full":
		default:
			return false
		}
	}
	return true
}

func stringSliceValue(value any) ([]string, bool) {
	switch list := value.(type) {
	case []any:
		out := make([]string, 0, len(list))
		for _, elem := range list {
			s, ok := elem.(string)
			if !ok {
				return nil, false
			}
			out = append(out, s)
		}
		return out, true
	case []string:
		return slices.Clone(list), true
	default:
		return nil, false
	}
}

func decodeRouting(value any) (routingForm, bool) {
	m, ok := value.(map[string]any)
	if !ok {
		return routingForm{}, false
	}
	var form routingForm
	for key, val := range m {
		s, ok := val.(string)
		if !ok {
			return routingForm{}, false
		}
		switch key {
		case "engine":
			form.Engine = s
		case "model":
			form.Model = s
		case "effort":
			form.Effort = s
		default:
			return routingForm{}, false
		}
	}
	if form.Engine != "" && !slices.Contains(shell.RoutingEngines(), form.Engine) {
		return routingForm{}, false
	}
	if form.Effort != "" && !slices.Contains(shell.RoutingEfforts(), form.Effort) {
		return routingForm{}, false
	}
	return form, true
}

func decodeFiling(value any) (filingForm, bool) {
	m, ok := value.(map[string]any)
	if !ok {
		return filingForm{}, false
	}
	var form filingForm
	for key, val := range m {
		s, ok := val.(string)
		if !ok {
			return filingForm{}, false
		}
		switch key {
		case "kind":
			form.Kind = s
		case "repository":
			form.Repository = s
		case "path":
			form.Path = s
		default:
			return filingForm{}, false
		}
	}
	if form.Kind == "" {
		form.Kind = shell.FilingKindPullRequestComment
	}
	if !knownFilingKind(form.Kind) {
		return filingForm{}, false
	}
	return form, true
}

func knownFilingKind(kind string) bool {
	for _, option := range filingKindOptions {
		if option.Value == kind {
			return true
		}
	}
	return false
}

// filingDestinationSummary is a destination in the words the settings page
// shows it in.
func filingDestinationSummary(kind, repo, path string) string {
	switch kind {
	case shell.FilingKindPullRequestComment:
		return "Pull request comment"
	case shell.FilingKindFile, shell.FilingKindDirectory:
		noun := "File"
		if kind == shell.FilingKindDirectory {
			noun = "Directory"
		}
		switch {
		case repo != "" && path != "":
			return fmt.Sprintf("%s: %s (%s)", noun, path, repo)
		case path != "":
			return noun + ": " + path
		}
		return noun + " in repository"
	case shell.FilingKindIssue:
		if repo != "" {
			return "Issue on " + repo
		}
		return "Repository issue"
	case shell.FilingKindNone:
		return "Nowhere (discard)"
	}
	return kind
}

// filingDestinationValue is the configuration value a destination's fields
// write: only the fields its kind takes, and none left blank.
func filingDestinationValue(kind, repo, path string) map[string]any {
	out := map[string]any{"kind": kind}
	switch kind {
	case shell.FilingKindFile, shell.FilingKindDirectory:
		if repo != "" {
			out["repository"] = repo
		}
		if path != "" {
			out["path"] = path
		}
	case shell.FilingKindIssue:
		if repo != "" {
			out["repository"] = repo
		}
	}
	return out
}

func decodeFilingRules(value any) (filingRulesForm, bool) {
	list, ok := value.([]any)
	if !ok {
		return filingRulesForm{}, false
	}
	var form filingRulesForm
	for _, elem := range list {
		m, ok := elem.(map[string]any)
		if !ok {
			return filingRulesForm{}, false
		}
		globs, ok := stringSliceValue(m["match"])
		if !ok {
			return filingRulesForm{}, false
		}
		destination := map[string]any{}
		for key, val := range m {
			if key != "match" {
				destination[key] = val
			}
		}
		filing, ok := decodeFiling(destination)
		if !ok {
			return filingRulesForm{}, false
		}
		form.Rows = append(form.Rows, filingRuleRow{
			Match: strings.Join(globs, "\n"), Kind: filing.Kind, Repository: filing.Repository, Path: filing.Path,
		})
	}
	return form, true
}

// editFilingRules applies an Add or Remove button to the submitted draft.
func editFilingRules(r *http.Request) (*filingRulesForm, error) {
	action := r.PostFormValue("filing_rule_edit")
	if action == "" {
		return nil, nil
	}
	form := readFilingRulesPostForm(r)
	if action == "add" {
		form.Rows = form.TemplateRows()
	} else {
		index, err := strconv.Atoi(action)
		if err != nil || index < 0 || index >= len(form.Rows) {
			return nil, fmt.Errorf("Choose a filing rule to remove.")
		}
		form.Rows = slices.Delete(form.Rows, index, index+1)
	}
	return &form, nil
}

// readFilingRulesPostForm reads all the editor's submitted rows in order,
// including unfinished rows so the save can refuse them.
func readFilingRulesPostForm(r *http.Request) filingRulesForm {
	matches := r.PostForm["filing_rule_match"]
	kinds := r.PostForm["filing_rule_kind"]
	repos := r.PostForm["filing_rule_repository"]
	paths := r.PostForm["filing_rule_path"]
	field := func(values []string, i int) string {
		if i < len(values) {
			return strings.TrimSpace(values[i])
		}
		return ""
	}
	var form filingRulesForm
	for i := range max(len(matches), len(kinds), len(repos), len(paths)) {
		match := ""
		if i < len(matches) {
			match = strings.Join(splitLines(matches[i]), "\n")
		}
		form.Rows = append(form.Rows, filingRuleRow{Match: match, Kind: field(kinds, i), Repository: field(repos, i), Path: field(paths, i)})
	}
	return form
}

func decodeAdmission(value any) (admissionForm, bool) {
	m, ok := value.(map[string]any)
	if !ok {
		return admissionForm{}, false
	}
	var form admissionForm
	for key, val := range m {
		switch key {
		case "drafts":
			s, ok := val.(string)
			if !ok || (s != "" && s != "ready" && s != "any" && s != "only") {
				return admissionForm{}, false
			}
			form.Drafts = s
		case "allow-forks":
			b, ok := val.(bool)
			if !ok {
				return admissionForm{}, false
			}
			form.AllowForks = b
		case "title-pattern":
			s, ok := val.(string)
			if !ok {
				return admissionForm{}, false
			}
			form.TitlePattern = s
		case "labels":
			items, ok := stringSliceValue(val)
			if !ok {
				return admissionForm{}, false
			}
			form.Labels = strings.Join(items, "\n")
		case "exclude-labels":
			items, ok := stringSliceValue(val)
			if !ok {
				return admissionForm{}, false
			}
			form.ExcludeLabels = strings.Join(items, "\n")
		case "authors":
			items, ok := stringSliceValue(val)
			if !ok {
				return admissionForm{}, false
			}
			form.Authors = strings.Join(items, "\n")
		case "base-branches":
			items, ok := stringSliceValue(val)
			if !ok {
				return admissionForm{}, false
			}
			form.BaseBranches = strings.Join(items, "\n")
		case "paths":
			items, ok := stringSliceValue(val)
			if !ok {
				return admissionForm{}, false
			}
			form.Paths = strings.Join(items, "\n")
		default:
			return admissionForm{}, false
		}
	}
	return form, true
}

func defaultMarkersForm() *markersForm {
	return &markersForm{
		Fields: []markerField{
			{Key: "in-flight", Title: "While reviewing", DefaultLabel: "Default (eyes reaction)"},
			{Key: "clean", Title: "When clean", DefaultLabel: "Default (+1 reaction)"},
			{Key: "attention", Title: "When attention is needed", DefaultLabel: "None (disabled)"},
		},
	}
}

func decodeMarkers(value any) (markersForm, bool) {
	m, ok := value.(map[string]any)
	if !ok {
		return markersForm{}, false
	}
	form := *defaultMarkersForm()
	for key, raw := range m {
		idx := -1
		for i := range form.Fields {
			if form.Fields[i].Key == key {
				idx = i
				break
			}
		}
		if idx < 0 {
			return markersForm{}, false
		}
		entry, ok := raw.(map[string]any)
		if !ok {
			return markersForm{}, false
		}
		var reaction, label string
		for k, v := range entry {
			s, ok := v.(string)
			if !ok {
				return markersForm{}, false
			}
			switch k {
			case "reaction":
				reaction = s
			case "label":
				label = s
			default:
				return markersForm{}, false
			}
		}
		switch {
		case reaction != "" && label != "":
			return markersForm{}, false
		case reaction != "":
			form.Fields[idx].Kind = "reaction"
			form.Fields[idx].Value = reaction
		case label != "":
			form.Fields[idx].Kind = "label"
			form.Fields[idx].Value = label
		default:
			return markersForm{}, false
		}
	}
	return form, true
}

func readMarkersPostForm(r *http.Request) *markersForm {
	form := defaultMarkersForm()
	for i := range form.Fields {
		k := form.Fields[i].Key
		form.Fields[i].Kind = strings.TrimSpace(r.PostFormValue("marker_kind_" + k))
		form.Fields[i].Value = strings.TrimSpace(r.PostFormValue("marker_value_" + k))
	}
	return form
}

func decodeGuidance(value any) (guidanceForm, bool) {
	list, ok := value.([]any)
	if !ok {
		return guidanceForm{}, false
	}
	var form guidanceForm
	for _, elem := range list {
		m, ok := elem.(map[string]any)
		if !ok {
			return guidanceForm{}, false
		}
		var row guidanceRow
		for key, val := range m {
			s, ok := val.(string)
			if !ok {
				return guidanceForm{}, false
			}
			switch key {
			case "path":
				row.Path = s
			case "repository":
				row.Repository = s
			default:
				return guidanceForm{}, false
			}
		}
		form.Rows = append(form.Rows, row)
	}
	return form, true
}

func readGuidancePostForm(r *http.Request) guidanceForm {
	paths := r.PostForm["guidance_path"]
	repos := r.PostForm["guidance_repo"]
	count := max(len(paths), len(repos))
	var form guidanceForm
	for i := range count {
		var p, repo string
		if i < len(paths) {
			p = strings.TrimSpace(paths[i])
		}
		if i < len(repos) {
			repo = strings.TrimSpace(repos[i])
		}
		if p == "" && repo == "" {
			continue
		}
		form.Rows = append(form.Rows, guidanceRow{Path: p, Repository: repo})
	}
	return form
}

func splitLines(raw string) []string {
	var out []string
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
