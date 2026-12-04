package webpage

import (
	"net/http"
	"sort"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

var failuresPage = Page{
	Path:        "/failures",
	Title:       "Failure ledger",
	Description: "Recorded run failures and stopped-head status faults.",
	NavGroup:    NavReliability,
	NavIcon:     "failures",
	Template:    "failures.html",
	Show:        showFailures,
}

type failureStage struct {
	Name  string
	Count int
}

type failuresView struct {
	shell.FailureLedger
	ReadError error
	LastDay   int
	LastWeek  int
	Stages    []failureStage
	Busiest   string
}

func showFailures(_ *http.Request, read Readings) (any, error) {
	ledger, err := read.FailureLedger()
	view := failuresView{FailureLedger: ledger, ReadError: err}
	now := time.Now()
	dayAgo, weekAgo := now.Add(-24*time.Hour), now.Add(-7*24*time.Hour)
	counts, weekCounts := map[string]int{}, map[string]int{}
	for _, event := range ledger.Entries {
		counts[event.Stage]++
		if !event.RecordedAt.Before(dayAgo) && !event.RecordedAt.After(now) {
			view.LastDay++
		}
		if !event.RecordedAt.Before(weekAgo) && !event.RecordedAt.After(now) {
			view.LastWeek++
			weekCounts[event.Stage]++
		}
	}
	for stage, count := range counts {
		view.Stages = append(view.Stages, failureStage{stage, count})
	}
	sort.Slice(view.Stages, func(i, j int) bool { return view.Stages[i].Name < view.Stages[j].Name })
	for _, stage := range view.Stages {
		if weekCounts[stage.Name] > weekCounts[view.Busiest] {
			view.Busiest = stage.Name
		}
	}
	return view, nil
}
