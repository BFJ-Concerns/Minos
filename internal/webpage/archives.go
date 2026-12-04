package webpage

import (
	"net/http"
)

// Archives lists compressed terminal run bundles at the configured archive
// destination — agent transcripts, rollouts, Ensemble run records, run
// reports and timing records — along with any archive-pending directories
// awaiting retry.
//
// Skeleton: waiting on shell.StateReader to expose archive destination
// status, compressed bundle listings, and archive-pending markers.
var archivesPage = Page{
	Path:        "/archives",
	Title:       "Archives",
	Description: "Compressed terminal run bundles: transcripts, rollouts, Ensemble records, and reports.",
	NavGroup:    NavHistory,
	NavIcon:     "archives",
	Skeleton:    true,
	Template:    "archives.html",
	Show:        showArchives,
}

type archivesView struct {
	Notice skeletonNotice
}

func showArchives(_ *http.Request, _ Readings) (any, error) {
	return archivesView{
		Notice: skeletonNotice{
			Title:     "Run archives browser is not built yet",
			Summary:   "This screen will list compressed terminal run bundles from the configured archive destination (transcripts, rollouts, Ensemble run records, run reports and timing records) and highlight any refused archives held for salvage.",
			WaitingOn: "a StateReader reading for archive destination configuration, archived bundle inventory, and archive-pending markers",
		},
	}, nil
}
