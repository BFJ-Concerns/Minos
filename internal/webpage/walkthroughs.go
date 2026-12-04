package webpage

import (
	"net/http"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// Walkthroughs shows the kept pull-request walkthroughs (grouped changes,
// touched files, review scope and sequence diagrams) kept beside each pull
// request's records when walkthrough.enabled is on.
//
// Skeleton: waiting on shell.StateReader to expose kept walkthrough records
// per pull request (the record named in MINOS_WALKTHROUGH_RECORD).
var walkthroughsPage = Page{
	Path:        "/walkthroughs",
	Title:       "Walkthroughs",
	Description: "Kept pull-request change summaries, touched files, and sequence diagrams.",
	NavGroup:    NavHistory,
	NavIcon:     "walkthroughs",
	Skeleton:    true,
	Template:    "walkthroughs.html",
	Show:        showWalkthroughs,
}

var repositoryWalkthroughsPage = Page{
	Path:        "/repositories/{forge}/{owner}/{repo}/walkthroughs",
	Title:       "Walkthroughs",
	Description: "Kept pull-request walkthroughs and sequence diagrams for this repository.",
	NavKey:      "/repositories",
	Skeleton:    true,
	Template:    "walkthroughs.html",
	Show:        showRepositoryWalkthroughs,
}

type walkthroughsView struct {
	Workspace  *repoWorkspace
	Repository *shell.RepoConfig
	Notice     skeletonNotice
}

func showWalkthroughs(_ *http.Request, _ Readings) (any, error) {
	return walkthroughsView{
		Notice: skeletonNotice{
			Title:     "Pull-request walkthroughs view is not built yet",
			Summary:   "This screen will display the walkthrough kept for each reviewed pull request — grouped by what changed, listing touched files, showing what the review read, and rendering sequence diagrams when enabled.",
			WaitingOn: "a StateReader reading for kept walkthrough records per repository and pull request (MINOS_WALKTHROUGH_RECORD)",
		},
	}, nil
}

func showRepositoryWalkthroughs(r *http.Request, read Readings) (any, error) {
	repo, err := enrolledRepository(r, read)
	if err != nil {
		return nil, err
	}
	ws := repoWorkspace{
		Repository: repo,
		ActiveTab:  "walkthroughs",
		Subtitle:   "Generated overview and sequence diagrams kept for each reviewed head when walkthrough.enabled is on.",
	}
	return walkthroughsView{
		Workspace:  &ws,
		Repository: &repo,
		Notice: skeletonNotice{
			Title:     "Walkthroughs for " + repo.Owner + "/" + repo.Repo + " are not built yet",
			Summary:   "This tab will list kept pull-request walkthroughs for this repository, showing grouped file changes, review coverage and sequence diagrams.",
			WaitingOn: "a StateReader reading for kept walkthrough records per repository and pull request (MINOS_WALKTHROUGH_RECORD)",
		},
	}, nil
}
