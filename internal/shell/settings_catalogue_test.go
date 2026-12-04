package shell

import (
	"encoding/json"
	"fmt"
	"os/exec"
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
	for _, setting := range settingsCatalogue() {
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
	for _, setting := range settingsCatalogue() {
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
		if !found || state.Level != want.level || state.Typed != want.typed || state.ServiceWide != want.serviceWide || state.File != want.file {
			t.Errorf("repository %s = %+v (found %v), want %s %q over %q in %s", name, state, found, want.level, want.typed, want.serviceWide, want.file)
		}
	}
	if level, err := RepositorySettingLevel(root, repo, []string{"routing", "verifier"}); err != nil || level != SetServiceWide {
		t.Errorf("verifier level = %q (%v), want service-wide", level, err)
	}
}

func TestTypedSettingValuesAreReadByTheirForm(t *testing.T) {
	catalogue := settingsCatalogue()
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
	out, err := exec.CommandContext(t.Context(), "node", "--input-type=module", "-e", `
import { ENGINES, resolveRouting } from "../../workflows/role-routing.mjs";
console.log(JSON.stringify({
  paired: resolveRouting({ provisioned: ENGINES }),
  claude: resolveRouting({ provisioned: ["claude"] }),
  codex: resolveRouting({ provisioned: ["codex"] }),
}));`).CombinedOutput()
	if err != nil {
		t.Fatalf("read workflow routing defaults: %v\n%s", err, out)
	}
	var defaults map[string]map[string]RoleRouting
	if err := json.Unmarshal(out, &defaults); err != nil {
		t.Fatal(err)
	}
	engineNames := map[string]string{"claude": "Claude", "codex": "Codex"}
	for _, role := range routingRoles {
		paired := defaults["paired"][role]
		if sole := defaults[paired.Engine][role]; paired != sole {
			t.Errorf("%s needs distinct defaults for paired and %s-only deployments", role, paired.Engine)
		}
		other := defaults["claude"][role]
		if paired.Engine == "claude" {
			other = defaults["codex"][role]
		}
		want := fmt.Sprintf("%s · %s · %s. With only %s provisioned, this role uses %s · %s.",
			engineNames[paired.Engine], paired.Model, paired.Effort,
			engineNames[other.Engine], other.Model, other.Effort)
		if got := routingRoleDefault(role); got != want {
			t.Errorf("%s default is %q, want %q from the workflow", role, got, want)
		}
	}
}
