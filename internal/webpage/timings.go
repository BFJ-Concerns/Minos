package webpage

import (
	"net/http"
	"sort"
	"time"
)

// Timings compares the timing records of the runs archived within the
// recent-runs window: how long runs took, how long each phase of the review
// took across them, how each engine and model's workers ran, and each run's
// slowest worker, with a link into the run's own waterfall.
var timingsPage = Page{
	Path:        "/timings",
	Title:       "Timings",
	Description: "Stage and worker timing records across runs, engines, and review phases.",
	NavGroup:    NavHistory,
	NavIcon:     "timings",
	Template:    "timings.html",
	Show:        showTimings,
}

type timingsView struct {
	TakenAt        time.Time
	Hours          int
	Limit          int
	ListedRuns     int
	MedianRun      string
	SlowRun        string
	TimedRuns      int
	WorkerCount    int
	StragglerCount int
	Phases         []phaseTiming
	Engines        []engineTiming
	Runs           []runTiming
}

// phaseTiming is one phase across the window's runs. Bar is its median wall
// time on a track 1000 units wide, scaled to the slowest phase's median.
type phaseTiming struct {
	Phase      string
	Runs       int
	Arms       int
	Median     string
	Longest    string
	Stragglers int
	Bar        float64
	median     time.Duration
}

type engineTiming struct {
	Engine  string
	Model   string
	Legs    int
	Median  string
	Longest string
	Failed  int
}

type runTiming struct {
	DisplayName string
	DetailID    string
	Outcome     string
	Tone        string
	Workers     int
	Slowest     string
	SlowestTime string
	Total       string
}

func showTimings(r *http.Request, read Readings) (any, error) {
	runs, takenAt, err := read.RecentRuns(r.Context(), recentHours, recentLimit)
	if err != nil {
		return nil, err
	}
	view := timingsView{TakenAt: takenAt, Hours: recentHours, Limit: recentLimit, ListedRuns: len(runs)}
	var totals []time.Duration
	phaseWalls := map[string][]time.Duration{}
	phases := map[string]*phaseTiming{}
	type engineModel struct{ engine, model string }
	legs := map[engineModel][]time.Duration{}
	engines := map[engineModel]*engineTiming{}
	for _, run := range runs {
		described := describeArchivedRun(run)
		record := decodeTimingRecord(run.Timings)
		row := runTiming{
			DisplayName: described.DisplayName, DetailID: described.DetailID,
			Outcome: described.Outcome, Tone: described.Tone, Workers: len(record.Workers),
			Slowest: "—", SlowestTime: "—", Total: "—",
		}
		if total := runDuration(record); total > 0 {
			totals = append(totals, total)
			row.Total = shownDuration(total)
		}
		var slowest time.Duration
		for _, worker := range record.Workers {
			took := worker.duration()
			if took > slowest {
				slowest, row.Slowest = took, worker.Label
				if row.Slowest == "" {
					row.Slowest = "Worker"
				}
				row.SlowestTime = shownDuration(took)
			}
			key := engineModel{worker.Engine, worker.Model}
			entry := engines[key]
			if entry == nil {
				entry = &engineTiming{Engine: orDash(worker.Engine), Model: orDash(worker.Model)}
				engines[key] = entry
			}
			entry.Legs++
			if stageTone(worker.Status) == "danger" {
				entry.Failed++
			}
			if took > 0 {
				legs[key] = append(legs[key], took)
			}
		}
		seen := map[string]bool{}
		for _, phase := range record.Phases {
			name := phase.Phase
			if name == "" {
				name = "Unnamed phase"
			}
			entry := phases[name]
			if entry == nil {
				entry = &phaseTiming{Phase: name}
				phases[name] = entry
			}
			if !seen[name] {
				seen[name] = true
				entry.Runs++
			}
			entry.Arms += phase.Arms
			if phase.Straggler {
				entry.Stragglers++
			}
			if phase.WallMs != nil && *phase.WallMs > 0 {
				phaseWalls[name] = append(phaseWalls[name], milliseconds(*phase.WallMs))
			}
		}
		if len(record.Workers) > 0 || len(record.Commands) > 0 {
			view.TimedRuns++
		}
		view.WorkerCount += len(record.Workers)
		view.Runs = append(view.Runs, row)
	}
	view.MedianRun = shownDuration(percentile(totals, 50))
	view.SlowRun = shownDuration(percentile(totals, 95))

	var slowestMedian time.Duration
	for name, entry := range phases {
		entry.median = percentile(phaseWalls[name], 50)
		entry.Median = shownDuration(entry.median)
		entry.Longest = shownDuration(percentile(phaseWalls[name], 100))
		slowestMedian = max(slowestMedian, entry.median)
		view.StragglerCount += entry.Stragglers
		view.Phases = append(view.Phases, *entry)
	}
	for i := range view.Phases {
		if slowestMedian > 0 {
			view.Phases[i].Bar = max(1000*float64(view.Phases[i].median)/float64(slowestMedian), 6)
		}
	}
	sort.SliceStable(view.Phases, func(i, j int) bool {
		if view.Phases[i].median != view.Phases[j].median {
			return view.Phases[i].median > view.Phases[j].median
		}
		return view.Phases[i].Phase < view.Phases[j].Phase
	})
	for key, entry := range engines {
		entry.Median = shownDuration(percentile(legs[key], 50))
		entry.Longest = shownDuration(percentile(legs[key], 100))
		view.Engines = append(view.Engines, *entry)
	}
	sort.SliceStable(view.Engines, func(i, j int) bool {
		if view.Engines[i].Legs != view.Engines[j].Legs {
			return view.Engines[i].Legs > view.Engines[j].Legs
		}
		return view.Engines[i].Engine+view.Engines[i].Model < view.Engines[j].Engine+view.Engines[j].Model
	})
	return view, nil
}

// runDuration is how long a run took: the duration its summary records, or
// else the span its commands and workers cover.
func runDuration(record timingRecord) time.Duration {
	if summary := record.Summary; summary != nil && summary.DurationSeconds != nil && *summary.DurationSeconds > 0 {
		return time.Duration(min(*summary.DurationSeconds, int64((1<<63-1)/time.Second))) * time.Second
	}
	var first, last time.Time
	stretch := func(startedAt, endedAt string) {
		start, end := moment(startedAt), moment(endedAt)
		if start.IsZero() || end.IsZero() || end.Before(start) {
			return
		}
		if first.IsZero() || start.Before(first) {
			first = start
		}
		if end.After(last) {
			last = end
		}
	}
	for _, command := range record.Commands {
		stretch(command.StartedAt, command.EndedAt)
	}
	for _, worker := range record.Workers {
		stretch(worker.StartedAt, worker.EndedAt)
	}
	return last.Sub(first)
}

// percentile is the nearest-rank percentile of the durations, zero for
// none.
func percentile(durations []time.Duration, rank int) time.Duration {
	if len(durations) == 0 {
		return 0
	}
	sorted := append([]time.Duration(nil), durations...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	index := (rank*len(sorted)+99)/100 - 1
	return sorted[min(max(index, 0), len(sorted)-1)]
}

func orDash(text string) string {
	if text == "" {
		return "—"
	}
	return text
}
