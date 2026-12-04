package webpage

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

var livePage = Page{
	Path:     "/live",
	Title:    "Live runs",
	NavGroup: NavMonitor,
	NavIcon:  "live",
	Template: "live.html",
	Show:     showLive,
	Refresh:  15 * time.Second,
}

type liveRun struct {
	shell.StatusRun
	Workers       []liveWorker
	ActiveWorkers int
	TimingsError  bool
	StagesKnown   bool
	DetailID      string
	Elapsed       string
}

type liveWorker struct {
	Label       string `json:"label"`
	Phase       string `json:"phase"`
	Engine      string `json:"engine"`
	Model       string `json:"model"`
	Status      string `json:"status"`
	StartedAt   string `json:"started_at"`
	EndedAt     string `json:"ended_at"`
	ExecutionMs *int64 `json:"execution_ms"`
	Elapsed     string `json:"-"`
	Running     bool   `json:"-"`
}

type liveView struct {
	Status      shell.StatusDocument
	Runs        []liveRun
	SlotPercent int
	// TotalWorkers sums the workers the readable timing records hold; it is
	// the count only while UnreadTimings is zero and timings are configured.
	TotalWorkers  int
	UnreadTimings int
}

func showLive(r *http.Request, read Readings) (any, error) {
	status, err := read.Status(r.Context())
	if err != nil {
		return nil, err
	}
	now := time.Now()
	view := liveView{
		Status:      status,
		SlotPercent: pct(len(status.Runs), status.MaxConcurrent),
	}
	for _, run := range status.Runs {
		var timing struct{ Workers []liveWorker }
		err := json.Unmarshal(run.Timings, &timing)
		active := 0
		for i := range timing.Workers {
			w := &timing.Workers[i]
			tone := stageTone(w.Status)
			if tone == "active" {
				active++
				w.Running = true
			}
			w.Elapsed = liveWorkerElapsed(*w, now)
		}
		runElapsed := ""
		if started := moment(run.StartedAt); !started.IsZero() && !now.Before(started) {
			runElapsed = duration(now.Sub(started))
		}
		view.TotalWorkers += len(timing.Workers)
		// A run with no directory has recorded no workers yet, unless the
		// service could not settle its directory, which it reports as an
		// error; then its workers, like unreadable timings, are not known.
		timingsError := run.RunDir != "" && (err != nil || timing.Workers == nil) ||
			run.RunDir == "" && run.Error != ""
		if timingsError {
			view.UnreadTimings++
		}
		view.Runs = append(view.Runs, liveRun{
			StatusRun:     run,
			Workers:       timing.Workers,
			ActiveWorkers: active,
			TimingsError:  timingsError,
			StagesKnown:   liveStagesKnown(run),
			DetailID:      liveDetailID(run),
			Elapsed:       runElapsed,
		})
	}
	return view, nil
}

// A run waiting for its directory has no stages yet. An error settling
// the directory leaves both counts unknown.
func liveStagesKnown(run shell.StatusRun) bool {
	return len(run.Stages) > 0 || (run.RunDir == "" && run.Error == "") ||
		(run.RunDir != "" && run.Stages != nil)
}

func liveWorkerElapsed(w liveWorker, now time.Time) string {
	if w.ExecutionMs != nil && *w.ExecutionMs >= 0 {
		return shownDuration(milliseconds(*w.ExecutionMs))
	}
	if w.EndedAt != "" {
		if d := span(w.StartedAt, w.EndedAt); d > 0 {
			return shownDuration(d)
		}
	}
	// Only a running worker counts up; one the runtime abandoned without an
	// end has no duration to show.
	if started := moment(w.StartedAt); w.Running && !started.IsZero() && !now.Before(started) {
		return duration(now.Sub(started)) + " so far"
	}
	return ""
}
