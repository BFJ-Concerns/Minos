package shell

import (
	"bytes"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/BFJ-Concerns/Minos/internal/forge"
	"github.com/BFJ-Concerns/Minos/internal/product"
)

const (
	composedHead   = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	composedTarget = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
)

// shippedSummaryComposer gives a test the composer as an installed box has
// it, from this repository's own scripts and workflows: a configuration
// root whose run-body.env names the workflows, a runs directory, and a
// repository whose run body stands beside compose-summary. A test of a
// write the service composes starts here; one that wants the caller's
// plain words instead leaves the run body where no composer stands.
func shippedSummaryComposer(t *testing.T) (ServiceConfig, RepoConfig, forge.Guard) {
	t.Helper()
	scripts, err := filepath.Abs(filepath.Join("..", "..", "scripts", "run-body"))
	if err != nil {
		t.Fatal(err)
	}
	workflows, err := filepath.Abs(filepath.Join("..", "..", "workflows"))
	if err != nil {
		t.Fatal(err)
	}
	var cfg ServiceConfig
	cfg.Root = t.TempDir()
	cfg.Runs.Dir = t.TempDir()
	writeTestFile(t, filepath.Join(cfg.Root, "run-body.env"),
		"MINOS_REVIEW_WORKFLOW='"+filepath.Join(workflows, "adjudicated-review")+"'\n")
	repo := RepoConfig{Forge: "local", Owner: "owner", Repo: "repository"}
	repo.Adaptation.RunBody = filepath.Join(scripts, "run-body")
	guard := forge.Guard{
		Repository:  forge.Repository{Owner: repo.Owner, Name: repo.Repo},
		PullRequest: 7, HeadSHA: composedHead, TargetSHA: composedTarget,
	}
	return cfg, repo, guard
}

// standInComposer puts body where the repository's composer is looked for.
func standInComposer(t *testing.T, repo *RepoConfig, body string) {
	t.Helper()
	scripts := t.TempDir()
	repo.Adaptation.RunBody = filepath.Join(scripts, "run-body")
	writeScript(t, repo.shippedScript(summaryComposerName), body)
}

func TestComposeSummaryTextIsTheTextARunWouldWrite(t *testing.T) {
	cfg, repo, guard := shippedSummaryComposer(t)

	text, err := composeSummaryText(t.Context(), cfg, repo, guard, product.SummaryIncomplete,
		summaryFacts{Condition: "the review was stopped"})
	if err != nil {
		t.Fatal(err)
	}
	want := "**Review incomplete.**\n\nHead `aaaaaaa` against target `bbbbbbb`.\n\nThis head has not been judged: the review was stopped."
	if text != want {
		t.Fatalf("composed %q, want %q", text, want)
	}
}

func TestComposeSummaryTextCarriesTheKeptWalkthroughAndTheRepositorysLayout(t *testing.T) {
	cfg, repo, guard := shippedSummaryComposer(t)
	repo.Walkthrough.Enabled = true
	writeTestFile(t, walkthroughRecordPath(cfg, repo.Forge, guard), `{
  "kind": "minos-walkthrough-v1",
  "head": "cccccccccccccccccccccccccccccccccccccccc",
  "target": "`+composedTarget+`",
  "reviewBase": "`+composedTarget+`",
  "overview": "The parser learns to read empty tokens.",
  "groups": [{ "title": "Parsing", "summary": "Empty tokens are kept.", "files": ["parser.go"] }],
  "diagrams": [],
  "models": { "walkthrough": "claude-opus-5-5" }
}`)
	// A templates directory is named against the configuration root, as in
	// the repository's file.
	repo.Output.Templates = "templates"
	writeTestFile(t, filepath.Join(cfg.Root, "templates", "summary-comment.md"),
		"{{state}}\n\n---\n\n{{outstanding}}\n\n{{walkthrough}}\n")

	text, err := composeSummaryText(t.Context(), cfg, repo, guard, product.SummaryIncomplete, summaryFacts{})
	if err != nil {
		t.Fatal(err)
	}
	want := "This head has not been judged.\n\n---\n\n### Walkthrough of `ccccccc`\n\nThe parser learns to read empty tokens."
	if !strings.Contains(text, want) {
		t.Fatalf("composed %q, want it to hold %q", text, want)
	}

	// With the walkthrough off, the kept record is not shown.
	repo.Walkthrough.Enabled = false
	text, err = composeSummaryText(t.Context(), cfg, repo, guard, product.SummaryIncomplete, summaryFacts{})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(text, "Walkthrough") {
		t.Fatalf("composed %q with the walkthrough off", text)
	}
}

func TestComposeSummaryTextLogsWhatTheLayoutGaveWayOn(t *testing.T) {
	cfg, repo, guard := shippedSummaryComposer(t)
	repo.Output.Templates = "no-such-directory"
	var logged bytes.Buffer
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	text, err := composeSummaryText(t.Context(), cfg, repo, guard, product.SummaryIncomplete, summaryFacts{})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(text, "**Review incomplete.**") {
		t.Fatalf("composed %q", text)
	}
	if want := "local/owner/repository#7: summary comment: The summary comment was laid out by the shipped template"; !strings.Contains(logged.String(), want) {
		t.Fatalf("logged %q, want %q", logged.String(), want)
	}
}

func TestComposeSummaryTextReturnsAnErrorWhereThereIsNoTextToPost(t *testing.T) {
	for name, test := range map[string]struct {
		arrange func(t *testing.T, cfg *ServiceConfig, repo *RepoConfig)
		state   product.SummaryState
		want    string
	}{
		"no composer beside the run body": {
			arrange: func(t *testing.T, _ *ServiceConfig, repo *RepoConfig) {
				repo.Adaptation.RunBody = filepath.Join(t.TempDir(), "run-body")
			},
			state: product.SummaryIncomplete,
			want:  "no such file or directory",
		},
		"run-body.env names no workflows": {
			arrange: func(t *testing.T, cfg *ServiceConfig, _ *RepoConfig) {
				writeTestFile(t, filepath.Join(cfg.Root, "run-body.env"), "")
			},
			state: product.SummaryIncomplete,
			want:  "MINOS_REVIEW_WORKFLOW is required",
		},
		"a state the composer does not have": {
			arrange: func(*testing.T, *ServiceConfig, *RepoConfig) {},
			state:   product.SummaryState("judged"),
			want:    `compose-summary: the summary comment has no state "judged"`,
		},
		"an answer that is not the composer's": {
			arrange: func(t *testing.T, _ *ServiceConfig, repo *RepoConfig) {
				standInComposer(t, repo, "#!/bin/sh\necho 'Review incomplete.'\n")
			},
			state: product.SummaryIncomplete,
			want:  "read the composed summary comment",
		},
		"an answer with no text": {
			arrange: func(t *testing.T, _ *ServiceConfig, repo *RepoConfig) {
				standInComposer(t, repo, "#!/bin/sh\necho '{\"text\":\" \"}'\n")
			},
			state: product.SummaryIncomplete,
			want:  "the composed summary comment has no text",
		},
	} {
		t.Run(name, func(t *testing.T) {
			cfg, repo, guard := shippedSummaryComposer(t)
			test.arrange(t, &cfg, &repo)

			text, err := composeSummaryText(t.Context(), cfg, repo, guard, test.state, summaryFacts{})
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("error %v, want one holding %q", err, test.want)
			}
			if text != "" {
				t.Fatalf("returned %q beside the error", text)
			}
		})
	}
}
