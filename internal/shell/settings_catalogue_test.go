package shell

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"
)

// wholeSettings are the struct types the catalogue describes as one setting
// each, written whole, rather than field by field.
var wholeSettings = []reflect.Type{
	reflect.TypeFor[AdmissionRules](),
	reflect.TypeFor[Markers](),
	reflect.TypeFor[FilingDestination](),
	reflect.TypeFor[RoleRouting](),
}

// tomlKeys lists the dotted keys a configuration struct decodes, a map's
// entries under "*".
func tomlKeys(t reflect.Type, prefix string) []string {
	var keys []string
	for field := range t.Fields() {
		name, _, _ := strings.Cut(field.Tag.Get("toml"), ",")
		if name == "-" {
			continue
		}
		key := prefix + name
		if field.Anonymous {
			key = strings.TrimSuffix(prefix, ".")
		}
		switch {
		case field.Type.Kind() == reflect.Struct && !slices.Contains(wholeSettings, field.Type):
			inner := key + "."
			if key == "" {
				inner = ""
			}
			keys = append(keys, tomlKeys(field.Type, inner)...)
		case field.Type.Kind() == reflect.Map && field.Type.Elem().Kind() == reflect.Struct && !slices.Contains(wholeSettings, field.Type.Elem()):
			keys = append(keys, tomlKeys(field.Type.Elem(), key+".*.")...)
		case field.Type.Kind() == reflect.Map:
			keys = append(keys, key+".*")
		default:
			keys = append(keys, key)
		}
	}
	return keys
}

func TestSettingsCatalogueDescribesEveryKeyTheLoaderAccepts(t *testing.T) {
	serviceKeys := tomlKeys(reflect.TypeFor[ServiceConfig](), "")
	var repoKeys []string
	for _, key := range tomlKeys(reflect.TypeFor[RepoConfig](), "") {
		switch key {
		case "forge", "owner", "repo":
			// Repository identity names the page and is edited by hand.
		default:
			repoKeys = append(repoKeys, key)
		}
	}
	var serviceCatalogue, repoCatalogue []string
	for _, setting := range settingsCatalogue(engineProvisioning{}) {
		switch setting.Scope {
		case ServiceScope:
			serviceCatalogue = append(serviceCatalogue, setting.Name())
		case RepositoryScope:
			serviceCatalogue = append(serviceCatalogue, dottedTOMLKey(ServiceWideKey(setting.Key)))
			repoCatalogue = append(repoCatalogue, setting.Name())
		case RepositoryFileScope:
			repoCatalogue = append(repoCatalogue, setting.Name())
		}
	}
	for _, setting := range forgeSettings {
		serviceCatalogue = append(serviceCatalogue, "forges.*."+setting.Name())
	}
	for _, file := range []struct {
		name      string
		got, keys []string
	}{
		{"service.toml", serviceCatalogue, serviceKeys},
		{"repository file", repoCatalogue, repoKeys},
	} {
		var want []string
		for _, key := range file.keys {
			if key == "routing.concerns.*" {
				for _, concern := range specialistConcerns {
					want = append(want, "routing.concerns."+concern)
				}
			} else {
				want = append(want, key)
			}
		}
		sort.Strings(file.got)
		sort.Strings(want)
		if !slices.Equal(file.got, want) {
			t.Errorf("%s catalogue and loader disagree\ncatalogue: %v\nloader:    %v", file.name, file.got, want)
		}
	}
}

func TestEveryChoiceDefaultIsOneOfItsChoices(t *testing.T) {
	for _, setting := range settingsCatalogue(engineProvisioning{}) {
		if len(setting.Choices) > 0 && !slices.Contains(setting.Choices, setting.Default) {
			t.Errorf("%s defaults to %q, which is not among %v", setting.Name(), setting.Default, setting.Choices)
		}
	}
}

func TestSettingsSayWhereEachValueComesFrom(t *testing.T) {
	root, repo := settingsRoot(t)
	if err := WriteServiceSetting(root, ServiceWideKey([]string{"routing", "verifier"}), map[string]any{"engine": "claude"}); err != nil {
		t.Fatal(err)
	}
	service, err := ServiceSettings(root)
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]struct {
		level SettingLevel
		typed string
	}{
		"service.bot-login":                {SetServiceWide, "minos"},
		"service.status-context":           {SetNowhere, ""},
		"forges.forgejo.api-base":          {SetServiceWide, "https://forge.example"},
		"work-in-progress-branch-prefixes": {SetServiceWide, `["structural/"]`},
		"routing.verifier":                 {SetServiceWide, `{engine = "claude"}`},
		"review.threshold":                 {SetNowhere, ""},
	} {
		state, found := FindSetting(service, name)
		if !found || state.Level != want.level || state.Typed != want.typed {
			t.Errorf("service %s = %+v (found %v), want %s %q", name, state, found, want.level, want.typed)
		}
	}
	if _, found := FindSetting(service, "admission"); !found {
		t.Error("the service-wide admission rules are not listed")
	}
	if _, found := FindSetting(service, "adaptation.run-body"); found {
		t.Error("a repository file's own setting is listed for the service")
	}

	repository, err := RepositorySettings(root, repo)
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]struct {
		level       SettingLevel
		typed       string
		serviceWide string
		file        string
	}{
		"admission":                        {SetForRepository, `{labels = ["Ready"], title-pattern = "^(feat|fix)\\b"}`, "", repo.Path},
		"adaptation.run-body":              {SetForRepository, "/opt/minos/run-body/run-body", "", repo.Path},
		"work-in-progress-branch-prefixes": {SetServiceWide, `["structural/"]`, `["structural/"]`, repo.Path},
		"routing.verifier":                 {SetServiceWide, `{engine = "claude"}`, `{engine = "claude"}`, repo.Path},
		"review.threshold":                 {SetNowhere, "", "", repo.Path},
	} {
		state, found := FindSetting(repository, name)
		if !found || state.Level != want.level || state.Typed != want.typed || serviceWideSpelled(state) != want.serviceWide || state.File != want.file {
			t.Errorf("repository %s = %+v (found %v), want %s %q over %q in %s", name, state, found, want.level, want.typed, want.serviceWide, want.file)
		}
	}
	if level, err := RepositorySettingLevel(root, repo, []string{"routing", "verifier"}); err != nil || level != SetServiceWide {
		t.Errorf("verifier level = %q (%v), want service-wide", level, err)
	}
}

func TestTypedSettingValuesAreReadByTheirForm(t *testing.T) {
	catalogue := settingsCatalogue(engineProvisioning{})
	setting := func(name string) Setting {
		index := slices.IndexFunc(catalogue, func(setting Setting) bool { return setting.Name() == name })
		if index < 0 {
			t.Fatalf("no setting %s", name)
		}
		return catalogue[index]
	}
	for _, test := range []struct {
		setting string
		typed   string
		want    any
		refused bool
	}{
		{"service.bot-login", "minos bot", "minos bot", false},
		{"runs.max-concurrent", " 4 ", int64(4), false},
		{"runs.max-concurrent", "four", nil, true},
		{"review.threshold", "Medium", "Medium", false},
		{"review.threshold", "Urgent", nil, true},
		{"review.file-safeguard-requests", "true", true, false},
		{"review.file-safeguard-requests", "yes please", nil, true},
		{"work-in-progress-branch-prefixes", `["wip/", 'draft/']`, []any{"wip/", "draft/"}, false},
		{"filing-destination", `{kind = "none"}`, map[string]any{"kind": "none"}, false},
		{"guidance-sources", `[{path = "AGENTS.md"}]`, []any{map[string]any{"path": "AGENTS.md"}}, false},
		{"markers", `{clean = `, nil, true},
		{"filing-destination", "{kind = \"file\"}\npath = \"notes.md\"", nil, true},
	} {
		got, err := ParseSettingValue(setting(test.setting), test.typed)
		if test.refused {
			if err == nil || !strings.Contains(err.Error(), test.setting) {
				t.Errorf("%s %q: error = %v, want a refusal naming the setting", test.setting, test.typed, err)
			}
			continue
		}
		if err != nil || !reflect.DeepEqual(got, test.want) {
			t.Errorf("%s %q = %#v (%v), want %#v", test.setting, test.typed, got, err, test.want)
		}
	}
}

func TestTypedListOfTablesIsWrittenAsTheLoaderReadsIt(t *testing.T) {
	root, repo := settingsRoot(t)
	value, err := ParseSettingValue(Setting{Key: []string{"guidance-sources"}, Form: TOMLForm}, `[{path = "AGENTS.md"}, {repository = "bfj/annexe", path = "README.md"}]`)
	if err != nil {
		t.Fatal(err)
	}
	if err := WriteRepositorySetting(root, repo, []string{"guidance-sources"}, value); err != nil {
		t.Fatal(err)
	}
	if got := loadSettingsRepo(t, root).GuidanceSources; len(got) != 2 || got[1] != (GuidanceSource{Repository: "bfj/annexe", Path: "README.md"}) {
		t.Fatalf("guidance sources = %+v", got)
	}
}

func TestSettingsCatalogueRoutingDefaultsMatchWorkflow(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node.js is required to read the workflow routing defaults")
	}
	// Every non-empty set of provisioned engines, keyed by its engines
	// joined in routingEngines order.
	var subsets [][]string
	for mask := 1; mask < 1<<len(routingEngines); mask++ {
		var subset []string
		for index, engine := range routingEngines {
			if mask&(1<<index) != 0 {
				subset = append(subset, engine)
			}
		}
		subsets = append(subsets, subset)
	}
	encoded, err := json.Marshal(subsets)
	if err != nil {
		t.Fatal(err)
	}
	out, err := exec.CommandContext(t.Context(), "node", "--input-type=module", "-e", `
import { ENGINES, resolveRouting } from "../../workflows/role-routing.mjs";
const subsets = JSON.parse(process.argv[1]);
console.log(JSON.stringify({
  engines: ENGINES,
  routes: Object.fromEntries(subsets.map((subset) => [subset.join(" "), resolveRouting({ provisioned: subset })])),
}));`, string(encoded)).CombinedOutput()
	if err != nil {
		t.Fatalf("read workflow routing defaults: %v\n%s", err, out)
	}
	var defaults struct {
		Engines []string
		Routes  map[string]map[string]RoleRouting
	}
	if err := json.Unmarshal(out, &defaults); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(defaults.Engines, routingEngines) {
		t.Fatalf("workflow engines = %v, service engines = %v", defaults.Engines, routingEngines)
	}
	route := func(routing RoleRouting) string {
		return fmt.Sprintf("%s · %s · %s", EngineTitle(routing.Engine), routing.Model, routing.Effort)
	}
	for _, role := range routingRoles {
		for _, subset := range subsets {
			want := route(defaults.Routes[strings.Join(subset, " ")][role])
			if len(subset) == 1 {
				want += ", the one engine run-body.env provisions"
			}
			if got := routingRoleDefault(role, engineProvisioning{Known: true, Engines: subset}); got != want {
				t.Errorf("%s default with %v provisioned is %q, want %q from the workflow", role, subset, got, want)
			}
		}
		// Unknown provisioning names the routes the role takes with Claude
		// and Codex, with the one of them it does not pair with, and first
		// with agy where agy takes the role ahead of the pairing.
		paired := defaults.Routes["claude codex"][role]
		other := defaults.Routes["claude"][role]
		if paired.Engine == "claude" {
			other = defaults.Routes["codex"][role]
		}
		want := fmt.Sprintf("%s with Claude and Codex provisioned, or %s with %s and not %s",
			route(paired), route(other), EngineTitle(other.Engine), EngineTitle(paired.Engine))
		if withAgy := defaults.Routes["claude codex agy"][role]; withAgy.Engine == "agy" {
			want = fmt.Sprintf("%s with Antigravity provisioned; otherwise %s", route(withAgy), want)
		}
		if got := routingRoleDefault(role, engineProvisioning{}); got != want {
			t.Errorf("%s default with unknown provisioning is %q, want %q from the workflow", role, got, want)
		}
	}
}

// serviceWideSpelled is the service-wide value a repository's setting
// overrides, in TOML, or empty where service.toml sets none.
func serviceWideSpelled(state SettingState) string {
	if state.ServiceWide == nil {
		return ""
	}
	return state.ServiceWide.Spelled()
}

func TestRoutingDefaultsFollowTheEnginesRunBodyEnvProvisions(t *testing.T) {
	root, _ := settingsRoot(t)
	verifierDefault := func() string {
		t.Helper()
		states, err := ServiceSettings(root)
		if err != nil {
			t.Fatal(err)
		}
		state, _ := FindSetting(states, "routing.verifier")
		return state.Default
	}
	if got := verifierDefault(); !strings.Contains(got, "with Claude and Codex provisioned, or") {
		t.Errorf("without run-body.env the verifier default = %q, want both routes it can take", got)
	}
	for _, test := range []struct {
		env  string
		want string
	}{
		{"MINOS_CLAUDE_CONFIG_SEED=\"/etc/minos/claude-config-seed\"\nexport MINOS_CODEX_CONFIG_SEED='/etc/minos/codex-config-seed'\n", "Claude · claude-opus-5-5 · medium"},
		{"MINOS_CLAUDE_CONFIG_SEED=\"\"\nMINOS_CODEX_CONFIG_SEED=\"/etc/minos/codex-config-seed\"\n# MINOS_CLAUDE_CONFIG_SEED=\"/etc/minos/claude-config-seed\"\n", "Codex · gpt-6.1-sol · medium, the one engine run-body.env provisions"},
		{"MINOS_CLAUDE_CONFIG_SEED=\"/etc/minos/claude-config-seed\"\nMINOS_CODEX_CONFIG_SEED=\"/etc/minos/codex-config-seed\"\nMINOS_CODEX_CONFIG_SEED=\n", "Claude · claude-opus-5-5 · medium, the one engine run-body.env provisions"},
		{"MINOS_CLAUDE_CONFIG_SEED=\nMINOS_CODEX_CONFIG_SEED=\n", "Claude · claude-opus-5-5 · medium with Claude and Codex provisioned, or Codex · gpt-6.1-sol · medium with Codex and not Claude"},
		{"MINOS_CLAUDE_CONFIG_SEED=\"/seed\"\nMINOS_CODEX_CONFIG_SEED=\"\" # disabled\n", "Claude · claude-opus-5-5 · medium, the one engine run-body.env provisions"},
		{"MINOS_CLAUDE_CONFIG_SEED='' # disabled\nMINOS_CODEX_CONFIG_SEED=/seed # set\n", "Codex · gpt-6.1-sol · medium, the one engine run-body.env provisions"},
		{"MINOS_CLAUDE_CONFIG_SEED=; MINOS_CODEX_CONFIG_SEED=/seed\nMINOS_CODEX_CONFIG_SEED=/seed\n", "Codex · gpt-6.1-sol · medium, the one engine run-body.env provisions"},
		{"MINOS_CLAUDE_CONFIG_SEED=\"/etc/minos/\"'claude seed'\nMINOS_CODEX_CONFIG_SEED=\"\"\n", "Claude · claude-opus-5-5 · medium, the one engine run-body.env provisions"},
		{"MINOS_CLAUDE_CONFIG_SEED=/seed\nMINOS_CODEX_CONFIG_SEED=/seed\nMINOS_AGY_CONFIG_SEED=/seed/.gemini\n", "Claude · claude-opus-5-5 · medium"},
		{"MINOS_CLAUDE_CONFIG_SEED=\nMINOS_CODEX_CONFIG_SEED=\nMINOS_AGY_CONFIG_SEED=/seed/.gemini\n", "Antigravity · gemini-4-neon · medium, the one engine run-body.env provisions"},
		{"MINOS_CLAUDE_CONFIG_SEED=\"$SEEDS/claude\"\nMINOS_CODEX_CONFIG_SEED=\"\"\n", "Claude · claude-opus-5-5 · medium with Claude and Codex provisioned, or Codex · gpt-6.1-sol · medium with Codex and not Claude"},
		{"MINOS_CLAUDE_CONFIG_SEED=\"/seed\nMINOS_CODEX_CONFIG_SEED=\"\"\n", "Claude · claude-opus-5-5 · medium with Claude and Codex provisioned, or Codex · gpt-6.1-sol · medium with Codex and not Claude"},
	} {
		if err := os.WriteFile(filepath.Join(root, "run-body.env"), []byte(test.env), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := verifierDefault(); got != test.want {
			t.Errorf("with run-body.env\n%s\nthe verifier default = %q, want %q", test.env, got, test.want)
		}
	}
}

func TestEachSettingNamesTheKeyAHandEditChanges(t *testing.T) {
	root, repo := settingsRoot(t)
	service, err := ServiceSettings(root)
	if err != nil {
		t.Fatal(err)
	}
	repository, err := RepositorySettings(root, repo)
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		states []SettingState
		name   string
		want   string
	}{
		{service, "review.threshold", "repositories.review.threshold"},
		{service, "routing.verifier", "routing.verifier"},
		{service, "runs.dir", "runs.dir"},
		{repository, "review.threshold", "review.threshold"},
		{repository, "work-in-progress-branch-prefixes", "work-in-progress-branch-prefixes"},
	} {
		if state, _ := FindSetting(test.states, test.name); state.FileKey != test.want {
			t.Errorf("%s in %s is changed at %q, want %q", test.name, filepath.Base(state.File), state.FileKey, test.want)
		}
	}
}

func TestSettingsTheLoaderReadsAsUnsetUseTheirDefault(t *testing.T) {
	catalogue := settingsCatalogue(engineProvisioning{})
	for _, test := range []struct {
		name  string
		value any
		want  bool
	}{
		{"review.mode", "", true},
		{"review.depth", "", true},
		{"review.threshold", "", true},
		{"review.mode", "quick", false},
		{"ensemble.agent-ceiling", int64(0), true},
		{"service.commit-author-name", "", true},
		{"runs.archive-command", "", true},
		{"service.status-context", "", false},
		{"runs.duration-ceiling", "", false},
		{"service.bot-login", "", false},
	} {
		index := slices.IndexFunc(catalogue, func(setting Setting) bool { return setting.Name() == test.name })
		state := SettingState{Setting: catalogue[index], Level: SetServiceWide, Value: test.value}
		if got := state.UsesDefault(); got != test.want {
			t.Errorf("%s = %#v uses the default: %v, want %v", test.name, test.value, got, test.want)
		}
	}
}
