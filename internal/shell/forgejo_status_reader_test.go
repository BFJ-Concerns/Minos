package shell

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/BFJ-Concerns/Minos/internal/forge"
	"github.com/BFJ-Concerns/Minos/internal/product"
)

// The fixture serves raw forge responses and records actual branch reads;
// all projections and refusal decisions come from the shipped scripts.
type statusReaderFixture struct {
	runner       forge.ScriptRunner
	mu           sync.Mutex
	branches     []string
	refuseSource bool
}

func newStatusReaderFixture(t *testing.T, pages []string, repeat bool, refuseSource bool) *statusReaderFixture {
	t.Helper()
	f := &statusReaderFixture{refuseSource: refuseSource}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		response := "[]"
		switch r.URL.Path {
		case "/api/v1/user":
			response = `{"login":"Minos"}`
		case "/api/v1/repos/owner/repo":
			response = `{"full_name":"owner/repo"}`
		case "/api/v1/repos/owner/repo/pulls/17":
			response = `{"number":17,"state":"open","merged":false,"user":{"login":"author"},"head":{"sha":"head","ref":"topic","repo":{"full_name":"owner/repo"}},"base":{"ref":"main","repo":{"full_name":"owner/repo"}}}`
		case "/api/v1/repos/owner/repo/branches/main", "/api/v1/repos/owner/repo/branches/topic":
			f.mu.Lock()
			f.branches = append(f.branches, r.URL.Path)
			f.mu.Unlock()
			if f.refuseSource && strings.HasSuffix(r.URL.Path, "/topic") {
				http.Error(w, "source branch unavailable", http.StatusForbidden)
				return
			}
			response = `{"commit":{"id":"target"}}`
		case "/api/v1/repos/owner/repo/commits/head/statuses":
			page, _ := strconv.Atoi(r.URL.Query().Get("page"))
			if repeat && page > len(pages) {
				page = len(pages)
			}
			if page > 0 && page <= len(pages) {
				response = pages[page-1]
			}
		case "/api/v1/repos/owner/repo/issues/17/dependencies", "/api/v1/repos/owner/repo/pulls/17/reviews",
			"/api/v1/repos/owner/repo/issues/17/comments":
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.String())
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(response))
	}))
	t.Cleanup(server.Close)
	directory, err := filepath.Abs(filepath.Join("..", "..", "scripts", "adaptations", "forgejo"))
	if err != nil {
		t.Fatal(err)
	}
	f.runner = forge.ScriptRunner{Directory: directory, APIBase: server.URL, Credential: "fixture-token"}
	return f
}

func TestForgejoStatusReaderProjectsBothEntrypoints(t *testing.T) {
	pages := []string{
		`[{"id":2,"context":"ci","status":"failure","creator":{"username":"legacy"}},{"id":9,"context":"lint","state":"success","creator":{"login":"bot"},"description":"checked","target_url":"https://ci.invalid/9"}]`,
		`[{"id":4,"context":"build","status":"pending"},{"id":11,"context":"Minos","status":"failure","creator":{"login":"Minos"},"description":"Changes need attention","target_url":"https://forge.invalid/owner/repo/pulls/17#issuecomment-3","created_at":"2026-11-27T10:05:00Z"}]`,
	}
	want := []forge.Status{
		{ID: 11, Provider: "forgejo", Context: "Minos", State: "failure", Creator: "Minos", Description: "Changes need attention", TargetURL: "https://forge.invalid/owner/repo/pulls/17#issuecomment-3", PullRequest: 17, CreatedAt: "2026-11-27T10:05:00Z"},
		{ID: 9, Provider: "forgejo", Context: "lint", State: "success", Creator: "bot", Description: "checked", TargetURL: "https://ci.invalid/9"},
		{ID: 4, Provider: "forgejo", Context: "build", State: "pending"},
		{ID: 2, Provider: "forgejo", Context: "ci", State: "failure", Creator: "legacy"},
	}
	for _, test := range []struct {
		name   string
		pages  []string
		repeat bool
		want   []forge.Status
	}{
		{"paged", pages, false, want}, {"repeated", pages, true, want}, {"empty", nil, false, []forge.Status{}},
	} {
		t.Run(test.name, func(t *testing.T) {
			f := newStatusReaderFixture(t, test.pages, test.repeat, false)
			adapter, err := forge.NewAdapter(f.runner, "Minos", "Minos")
			if err != nil {
				t.Fatal(err)
			}
			repo := forge.Repository{Owner: "owner", Name: "repo"}
			snapshot, err := adapter.Snapshot(t.Context(), repo, 17)
			if err != nil {
				t.Fatal(err)
			}
			statuses, err := adapter.CommitStatuses(t.Context(), repo, "head")
			if err != nil {
				t.Fatal(err)
			}
			for name, got := range map[string][]forge.Status{"snapshot": snapshot.Statuses, "commit-statuses": statuses} {
				t.Run(name, func(t *testing.T) {
					if !reflect.DeepEqual(got, test.want) {
						t.Fatalf("projection = %#v, want %#v", got, test.want)
					}
				})
			}
		})
	}
}

func TestForgejoStatusReaderRejectsInvalidIDsOnBothEntrypoints(t *testing.T) {
	for _, test := range []struct{ name, status string }{
		{"missing", `{"context":"ci","status":"success"}`},
		{"zero", `{"id":0,"context":"ci","status":"success"}`},
		{"negative", `{"id":-1,"context":"ci","status":"success"}`},
		{"string", `{"id":"3","context":"ci","status":"success"}`},
	} {
		for _, operation := range []string{"snapshot", "commit-statuses"} {
			t.Run(test.name+"/"+operation, func(t *testing.T) {
				f := newStatusReaderFixture(t, []string{"[" + test.status + "]"}, false, false)
				args := []string{"owner", "repo", "head"}
				if operation == "snapshot" {
					args[2] = "17"
				}
				_, err := f.runner.Run(t.Context(), forge.RunRequest{Operation: operation, Arguments: args})
				if err == nil || !strings.Contains(err.Error(), "Forgejo status is missing a positive id") {
					t.Fatalf("%s accepted invalid status id or returned wrong error: %v", operation, err)
				}
			})
		}
	}
}

func TestForgejoStatusReadBackFindsAnExistingStatusOnALaterPage(t *testing.T) {
	fixture := newStatusReaderFixture(t, []string{
		`[{"id":40,"context":"ci","state":"success"}]`,
		`[{"id":12,"context":"Minos","status":"success","creator":{"login":"Minos"},"description":"review complete","target_url":"https://web.example/owner/repo/pulls/17"}]`,
	}, false, false)
	fixture.runner.WebBase = "https://web.example"
	adapter, err := forge.NewAdapter(fixture.runner, "Minos", "Minos")
	if err != nil {
		t.Fatal(err)
	}
	guard := forge.Guard{Repository: forge.Repository{Owner: "owner", Name: "repo"}, PullRequest: 17, HeadSHA: "head", TargetSHA: "target"}
	result := adapter.SetProductStatusWithDescription(t.Context(), guard, product.Clean(), "review complete")
	if result.Outcome != forge.WriteApplied || result.Reason != "status already present" {
		t.Fatalf("status read-back = %#v, want existing status", result)
	}
}

// Each adaptation reads which pull request of the repository a status was
// written for from the address its status writer gives it, and no other
// address names one.
func TestStatusProjectionsNameThePullRequestOfTheirAddress(t *testing.T) {
	addresses := func(owner, repo, route string) map[string]int64 {
		base := "https://forge.invalid/" + owner + "/" + repo + "/"
		return map[string]int64{
			base + route + "/17":                                        17,
			strings.ToUpper(base) + route + "/17/":                      17,
			base + route + "/17#issuecomment-3":                         17,
			base + route + "/170":                                       170,
			"https://forge.invalid/" + owner + "/fork/" + route + "/17": 0,
			base + route + "/17/files":                                  0,
			base + "issues/17":                                          0,
			"https://ci.invalid/" + owner + "/" + repo + "/build/17":    0,
			"": 0,
		}
	}
	read := func(t *testing.T, statuses []forge.Status, want map[string]int64) {
		t.Helper()
		if len(statuses) != len(want) {
			t.Fatalf("projected %d statuses, want %d: %#v", len(statuses), len(want), statuses)
		}
		for _, status := range statuses {
			if status.PullRequest != want[status.TargetURL] {
				t.Errorf("status addressed %q names pull request %d, want %d", status.TargetURL, status.PullRequest, want[status.TargetURL])
			}
		}
	}
	t.Run("forgejo", func(t *testing.T) {
		want := addresses("owner", "repo", "pulls")
		var records []string
		id := 1
		for address := range want {
			records = append(records, fmt.Sprintf(`{"id":%d,"context":"Minos","status":"success","target_url":%q}`, id, address))
			id++
		}
		f := newStatusReaderFixture(t, []string{"[" + strings.Join(records, ",") + "]"}, false, false)
		adapter, err := forge.NewAdapter(f.runner, "Minos", "Minos")
		if err != nil {
			t.Fatal(err)
		}
		statuses, err := adapter.CommitStatuses(t.Context(), forge.Repository{Owner: "owner", Name: "repo"}, "head")
		if err != nil {
			t.Fatal(err)
		}
		read(t, statuses, want)
	})
	t.Run("github", func(t *testing.T) {
		state := newGitHubFixtureState(t)
		want := addresses("acme", "widgets", "pull")
		state.mu.Lock()
		state.statuses = nil
		id := 1
		for address := range want {
			state.statuses = append(state.statuses, map[string]any{"id": id, "context": "Minos", "state": "success", "target_url": address})
			id++
		}
		state.mu.Unlock()
		guard := state.guard()
		statuses, err := state.adapter(t).CommitStatuses(t.Context(), guard.Repository, guard.HeadSHA)
		if err != nil {
			t.Fatal(err)
		}
		read(t, statuses, want)
	})
}
