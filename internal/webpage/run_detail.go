package webpage

import (
	"net/http"
)

// Run detail shows one live or archived run in full: its stages, every
// dispatched worker with engine and model, a timing waterfall across stages
// and workers, the run report, brief diagnostics and archive contents.
//
// Skeleton: waiting on shell.StateReader to expose a single run's full
// timing record, stage list, worker spans and run report by run or unit ID
// (live or archived). To fill this screen in, add that reading to
// shell.StateReader and Readings, replace showRunDetail, remove Skeleton:
// true, and swap the placeholder blocks in templates/run-detail.html.
var runDetailPage = Page{
	Path:        "/runs/{id}",
	Title:       "Run detail",
	Description: "Stages, dispatched workers, timing waterfall, and run report for one run.",
	NavKey:      "/recent",
	Skeleton:    true,
	Template:    "run-detail.html",
	Show:        showRunDetail,
}

type runDetailView struct {
	RunID  string
	Notice skeletonNotice
}

func showRunDetail(r *http.Request, _ Readings) (any, error) {
	return runDetailView{
		RunID: r.PathValue("id"),
		Notice: skeletonNotice{
			Title:     "Run detail view is not built yet",
			Summary:   "This screen will show one run's stage timeline, every dispatched worker (engine, model, status and span), the full timing waterfall, brief diagnostics, and the run report.",
			WaitingOn: "a StateReader reading for a single run's full timing record and report by run ID (live or archived)",
		},
	}, nil
}
