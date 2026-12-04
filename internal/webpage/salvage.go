package webpage

import (
	"net/http"
)

// Crash salvage shows dead predecessor run directories awaiting sweep,
// refused archives held for retry, and digests of crashed runs recovered by
// recent salvage passes.
//
// Skeleton: waiting on shell.StateReader to expose dead-residue directory
// inspection under runs.dir and recorded salvage digests.
var salvagePage = Page{
	Path:        "/salvage",
	Title:       "Crash salvage",
	Description: "Dead predecessor residue sweeps, failure digests, and refused archives.",
	NavGroup:    NavReliability,
	NavIcon:     "salvage",
	Skeleton:    true,
	Template:    "salvage.html",
	Show:        showSalvage,
}

type salvageView struct {
	Notice skeletonNotice
}

func showSalvage(_ *http.Request, _ Readings) (any, error) {
	return salvageView{
		Notice: skeletonNotice{
			Title:     "Crash salvage view is not built yet",
			Summary:   "This screen will show dead predecessor run directories awaiting sweep, refused archives retained for retry, and the failure digests salvaged before cleanup.",
			WaitingOn: "a StateReader reading for pending run residue under runs.dir and recent salvage recovery records",
		},
	}, nil
}
