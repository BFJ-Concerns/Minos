package webpage

import (
	"net/http"
)

// Failure ledger shows every non-clean run ending recorded in the failure
// ledger (configured ledger repository or local failure log), including
// stage, cause, pull request and timestamp.
//
// Skeleton: waiting on shell.StateReader to expose parsed failure-ledger
// entries from the configured failure log or ledger repository.
var failuresPage = Page{
	Path:        "/failures",
	Title:       "Failure ledger",
	Description: "Every non-clean run ending and stop-status record written by the driver.",
	NavGroup:    NavReliability,
	NavIcon:     "failures",
	Skeleton:    true,
	Template:    "failures.html",
	Show:        showFailures,
}

type failuresView struct {
	Notice skeletonNotice
}

func showFailures(_ *http.Request, _ Readings) (any, error) {
	return failuresView{
		Notice: skeletonNotice{
			Title:     "Failure ledger is not built yet",
			Summary:   "This screen will display every non-clean run line recorded in the failure ledger — filterable by stage (setup, push-inspection, review, classify, conclude, stop-status, run-driver) and repository.",
			WaitingOn: "a StateReader reading for the configured failure-ledger repository or local runs.failure-log file",
		},
	}, nil
}
