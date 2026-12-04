package webpage

import (
	"net/http"
	"net/url"
	"sort"
	"strconv"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// Walkthroughs shows the walkthrough kept for each pull request: the last
// one a run published into the pull request's summary comment, while
// walkthrough.enabled is on. One list holds every pull request with a kept
// walkthrough, the newest first, and beside it the one chosen, with its
// overview, the groups of what changed and the files each touched, what the
// review of its head read, and its sequence diagrams as steps.
var walkthroughsPage = Page{
	Path:        "/walkthroughs",
	Title:       "Walkthroughs",
	Description: "Kept pull-request change summaries, touched files, and sequence diagrams.",
	NavGroup:    NavHistory,
	NavIcon:     "walkthroughs",
	Template:    "walkthroughs.html",
	Show:        showWalkthroughs,
}

var repositoryWalkthroughsPage = Page{
	Path:        "/repositories/{forge}/{owner}/{repo}/walkthroughs",
	Title:       "Walkthroughs",
	Description: "Kept pull-request walkthroughs and sequence diagrams for this repository.",
	NavKey:      "/repositories",
	Template:    "walkthroughs.html",
	Show:        showRepositoryWalkthroughs,
}

type walkthroughsView struct {
	Workspace *repoWorkspace
	Items     []walkthroughItem
	Selected  *walkthroughItem
	// Problems names each repository whose walkthroughs could not be read.
	Problems []string
	// Enabled counts the repositories with walkthrough.enabled on, of
	// Repositories enrolled; the repository tab leaves both zero.
	Enabled      int
	Repositories int
}

type walkthroughItem struct {
	shell.KeptWalkthrough
	Title    string
	Href     string
	Selected bool
}

// WholeChange says whether the review of the walkthrough's head read the
// whole change or only what changed since an earlier head.
func (item walkthroughItem) WholeChange() bool {
	return item.Record.ReviewBase == item.Record.Target
}

// foldedFiles is how many files a group lists before folding them under
// their count, as the summary comment does.
const foldedFiles = 8

// Folded says whether a group's files are many enough to fold away.
func (walkthroughItem) Folded(group shell.WalkthroughGroup) bool {
	return len(group.Files) > foldedFiles
}

func showWalkthroughs(r *http.Request, read Readings) (any, error) {
	_, repos, err := read.Configuration()
	if err != nil {
		return nil, err
	}
	view := walkthroughsView{Repositories: len(repos)}
	for _, repo := range repos {
		if repo.Walkthrough.Enabled {
			view.Enabled++
		}
		kept, err := read.Walkthroughs(repo)
		if err != nil {
			view.Problems = append(view.Problems, repo.Owner+"/"+repo.Repo+": "+err.Error())
			continue
		}
		for _, walkthrough := range kept {
			key := repo.Forge + "/" + repo.Owner + "/" + repo.Repo + "/" + strconv.FormatInt(walkthrough.PullRequest, 10)
			view.Items = append(view.Items, walkthroughItem{
				KeptWalkthrough: walkthrough,
				Title:           repo.Owner + "/" + repo.Repo + " #" + strconv.FormatInt(walkthrough.PullRequest, 10),
				Href:            "/walkthroughs?show=" + url.QueryEscape(key) + "#walkthrough-detail",
				Selected:        r.URL.Query().Get("show") == key,
			})
		}
	}
	// Several repositories' walkthroughs, ordered as the reading orders one's.
	sort.SliceStable(view.Items, func(i, j int) bool { return view.Items[i].KeptAt.After(view.Items[j].KeptAt) })
	selectWalkthrough(&view)
	return view, nil
}

func showRepositoryWalkthroughs(r *http.Request, read Readings) (any, error) {
	repo, err := enrolledRepository(r, read)
	if err != nil {
		return nil, err
	}
	ws := repoWorkspace{
		Repository: repo,
		ActiveTab:  "walkthroughs",
		Subtitle:   "The walkthrough kept for each pull request, while walkthrough.enabled is on.",
	}
	view := walkthroughsView{Workspace: &ws}
	kept, err := read.Walkthroughs(repo)
	if err != nil {
		return nil, err
	}
	for _, walkthrough := range kept {
		number := strconv.FormatInt(walkthrough.PullRequest, 10)
		view.Items = append(view.Items, walkthroughItem{
			KeptWalkthrough: walkthrough,
			Title:           "#" + number,
			Href:            ws.BasePath() + "/walkthroughs?show=" + number + "#walkthrough-detail",
			Selected:        r.URL.Query().Get("show") == number,
		})
	}
	selectWalkthrough(&view)
	return view, nil
}

// selectWalkthrough shows the one the address names, or the newest.
func selectWalkthrough(view *walkthroughsView) {
	if len(view.Items) == 0 {
		return
	}
	chosen := 0
	for i, item := range view.Items {
		if item.Selected {
			chosen = i
			break
		}
	}
	view.Items[chosen].Selected = true
	view.Selected = &view.Items[chosen]
}
