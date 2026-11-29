package shell

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/BFJ-Concerns/Minos/internal/forge"
)

func TestOpenIssuesAreReadWhoeverWroteThemAndFiledIssuesAreTheServicesOwn(t *testing.T) {
	const body = "Earlier advice at src/parse.go line 9.\n<!-- minos:ZmlsZWQ -->"
	issue := func(title, text, state, author string) map[string]any {
		return map[string]any{"title": title, "body": text, "state": state, "user": map[string]any{"login": author}}
	}
	fixtures := func(login string, pageSize int) []map[string]any {
		pull := issue("Pull request", body, "open", login)
		pull["pull_request"] = map[string]any{}
		issues := []map[string]any{
			pull,
			issue("Closed", body, "closed", login),
			issue("Copied marker", body, "open", "someone-else"),
			issue("Unmarked", "Ordinary issue", "open", login),
		}
		for i := range pageSize {
			issues = append(issues, issue(fmt.Sprintf("Ordinary issue %d", i), "", "open", login))
		}
		return append(issues, issue("Use the shared parser", body, "open", login))
	}
	want := forge.FiledIssue{Title: "Use the shared parser", Body: body}
	// Every open issue that is no pull request, whoever wrote it, oldest
	// first; only the service's own marked issue is one it filed.
	wantOpen := func(pageSize int) []forge.OpenIssue {
		open := []forge.OpenIssue{{Title: "Copied marker", Body: body}, {Title: "Unmarked", Body: "Ordinary issue"}}
		for i := range pageSize {
			open = append(open, forge.OpenIssue{Title: fmt.Sprintf("Ordinary issue %d", i)})
		}
		return append(open, forge.OpenIssue{Title: want.Title, Body: body, Filed: true})
	}

	t.Run("Forgejo command", func(t *testing.T) {
		state := newForgejoFixtureState(t)
		configureForgeCommandFixture(t, state)
		state.mu.Lock()
		state.filedIssues = fixtures("Minos", 50)
		state.mu.Unlock()

		t.Setenv("MINOS_PR", "")
		var stdout bytes.Buffer
		if err := ForgeCommand(t.Context(), []string{"filed-issues", "minos-e2e-owner/subject-plans"}, &stdout); err != nil {
			t.Fatal(err)
		}
		var issues []forge.FiledIssue
		if err := json.Unmarshal(stdout.Bytes(), &issues); err != nil {
			t.Fatal(err)
		}
		if len(issues) != 1 || issues[0] != want {
			t.Fatalf("filed issues = %#v, want only %#v", issues, want)
		}

		stdout.Reset()
		if err := ForgeCommand(t.Context(), []string{"open-issues", "minos-e2e-owner/subject-plans"}, &stdout); err != nil {
			t.Fatal(err)
		}
		var open []forge.OpenIssue
		if err := json.Unmarshal(stdout.Bytes(), &open); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(open, wantOpen(50)) {
			t.Fatalf("open issues = %#v, want %#v", open, wantOpen(50))
		}
		if err := ForgeCommand(t.Context(), []string{"open-issues"}, &stdout); err == nil || !strings.Contains(err.Error(), "usage: minos forge open-issues REPOSITORY") {
			t.Fatalf("open-issues with no repository gave %v, want its usage", err)
		}
	})

	t.Run("GitHub adaptation", func(t *testing.T) {
		state := newGitHubFixtureState(t)
		state.mu.Lock()
		state.issues = fixtures(githubFixtureBotLogin, 100)
		state.mu.Unlock()
		repo := forge.Repository{Owner: "acme", Name: "widgets"}
		issues, err := state.adapter(t).FiledIssues(t.Context(), repo)
		if err != nil || len(issues) != 1 || issues[0] != want {
			t.Fatalf("filed issues = %#v, error = %v, want only %#v", issues, err, want)
		}
		open, err := state.adapter(t).OpenIssues(t.Context(), repo)
		if err != nil || !slices.Equal(open, wantOpen(100)) {
			t.Fatalf("open issues = %#v, error = %v, want %#v", open, err, wantOpen(100))
		}
		repo.Name = "missing"
		if _, err := state.adapter(t).FiledIssues(t.Context(), repo); err == nil || !strings.Contains(err.Error(), "404") {
			t.Fatalf("missing repository gave %v, want a failed read", err)
		}
		if _, err := state.adapter(t).OpenIssues(t.Context(), repo); err == nil || !strings.Contains(err.Error(), "404") {
			t.Fatalf("missing repository gave %v, want a failed read of its open issues", err)
		}
	})
}
