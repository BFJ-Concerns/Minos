package shell

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/forge"
)

func TestWalkthroughsReadsEachPullRequestsKeptRecordNewestFirst(t *testing.T) {
	var cfg ServiceConfig
	cfg.Runs.Dir = t.TempDir()
	repo := RepoConfig{Forge: "forgejo", Owner: "acme", Repo: "widget"}
	guard := func(owner, name string, number int64) forge.Guard {
		return forge.Guard{Repository: forge.Repository{Owner: owner, Name: name}, PullRequest: number}
	}
	older := walkthroughRecordPath(cfg, "forgejo", guard("acme", "widget", 7))
	writeTestFile(t, older, `{"kind":"minos-walkthrough-v1","head":"`+strings.Repeat("a", 40)+`",
		"overview":"Adds a widget.","groups":[{"title":"Widget","summary":"New type.","files":["widget.go"]}],
		"diagrams":[{"title":"Build","participants":["A","B"],"steps":[{"from":"A","to":"B","message":"make","reply":false}]}],
		"models":{"walkthrough":"m1","diagrams":"m2"}}`)
	newer := walkthroughRecordPath(cfg, "forgejo", guard("acme", "widget", 3))
	writeTestFile(t, newer, `{"kind":"something-else"}`)
	writeTestFile(t, newer+".partial", `{"kind":"minos-walkthrough-v1"}`)
	writeTestFile(t, walkthroughRecordPath(cfg, "forgejo", guard("acme", "other", 9)), `{}`)
	writeTestFile(t, walkthroughRecordPath(cfg, "github", guard("acme", "widget", 4)), `{}`)
	past := time.Now().Add(-time.Hour)
	if err := os.Chtimes(older, past, past); err != nil {
		t.Fatal(err)
	}

	kept, err := readWalkthroughs(cfg, repo)
	if err != nil {
		t.Fatal(err)
	}
	if len(kept) != 2 || kept[0].PullRequest != 3 || kept[1].PullRequest != 7 {
		t.Fatalf("read %+v, want pull requests 3 then 7 of acme/widget on forgejo alone", kept)
	}
	if !strings.Contains(kept[0].Problem, "not a minos-walkthrough-v1 record") {
		t.Errorf("a record of another kind read with problem %q", kept[0].Problem)
	}
	record := kept[1].Record
	if kept[1].Problem != "" || record.Overview != "Adds a widget." || record.Groups[0].Files[0] != "widget.go" ||
		record.Diagrams[0].Steps[0].To != "B" || record.Models.Diagrams != "m2" {
		t.Errorf("kept walkthrough read as %+v (problem %q)", record, kept[1].Problem)
	}

	var none ServiceConfig
	none.Runs.Dir = t.TempDir()
	if kept, err := readWalkthroughs(none, repo); err != nil || kept != nil {
		t.Errorf("with no walkthroughs kept, read %v, %v", kept, err)
	}
}
