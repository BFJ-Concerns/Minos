package webpage

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

var livePage = Page{
	Path:        "/live",
	Title:       "Live runs",
	Description: "Active review units, stage progress, and dispatched agent workers.",
	NavGroup:    NavMonitor,
	NavIcon:     "live",
	Template:    "live.html",
	Show:        showLive,
	Refresh:     15 * time.Second,
}

type liveRun struct {
	shell.StatusRun
	Workers       []liveWorker
	ActiveWorkers int
	TimingsError  bool
	DetailID      string
}

type liveWorker struct {
	Label     string
	Phase     string
	Engine    string
	Model     string
	Status    string
	StartedAt string `json:"started_at"`
}

type liveView struct {
	Status       shell.StatusDocument
	Runs         []liveRun
	SlotPercent  int
	TotalWorkers int
}

func showLive(r *http.Request, read Readings) (any, error) {
	status, err := read.Status(r.Context())
	if err != nil {
		return nil, err
	}
	view := liveView{
		Status:      status,
		SlotPercent: pct(len(status.Runs), status.MaxConcurrent),
	}
	for _, run := range status.Runs {
		var timing struct{ Workers []liveWorker }
		err := json.Unmarshal(run.Timings, &timing)
		active := 0
		for _, w := range timing.Workers {
			if stageTone(w.Status) == "active" {
				active++
			}
		}
		detailID := run.Unit
		if detailID == "" && run.Owner != "" && run.Repo != "" && run.PR != "" {
			detailID = run.Owner + "-" + run.Repo + "-pr" + run.PR
		}
		view.TotalWorkers += len(timing.Workers)
		view.Runs = append(view.Runs, liveRun{
			StatusRun:     run,
			Workers:       timing.Workers,
			ActiveWorkers: active,
			TimingsError:  run.RunDir != "" && (err != nil || string(run.Timings) == "null"),
			DetailID:      detailID,
		})
	}
	return view, nil
}
