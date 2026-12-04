package webpage

import (
	"net/http"
)

// Timings summarises structured timing records across recent runs: stage
// durations, per-worker latencies by engine and model, and links into each
// run's detailed waterfall.
//
// Skeleton: waiting on shell.StateReader to expose structured stage and
// worker timing summaries across archived runs.
var timingsPage = Page{
	Path:        "/timings",
	Title:       "Timings",
	Description: "Stage and worker timing records across runs, engines, and review phases.",
	NavGroup:    NavHistory,
	NavIcon:     "timings",
	Skeleton:    true,
	Template:    "timings.html",
	Show:        showTimings,
}

type timingsView struct {
	Notice skeletonNotice
}

func showTimings(_ *http.Request, _ Readings) (any, error) {
	return timingsView{
		Notice: skeletonNotice{
			Title:     "Timing records view is not built yet",
			Summary:   "This screen will break down stage and dispatched-worker timings across runs — comparing exploration, specialist proposers, brief legs, verification and publication by engine and model.",
			WaitingOn: "a StateReader reading that decodes structured stage and worker timing spans across recent archived runs",
		},
	}, nil
}
