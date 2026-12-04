package webpage

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// Run detail shows one run in full: a live run as the status reading has
// it, or one archived within the recent-runs window as its timing record
// has it. Both show the run's stages, every worker it dispatched with
// engine and model, a waterfall of those across the run's span, the phases
// the workers fall into, and how the run ended where it has.
//
// A live run is named by its unit and an archived one by its archive's name
// (the links the live and recent-runs screens make).
var runDetailPage = Page{
	Path:     "/runs/{id}",
	Title:    "Run detail",
	NavKey:   "/recent",
	Template: "run-detail.html",
	Show:     showRunDetail,
}

type runDetailView struct {
	RunID        string
	Found        bool
	Live         bool
	Title        string
	Forge        string
	Unit         string
	Archive      string
	Head         string
	StartedAt    string
	ArchivedAt   string
	Stage        string
	Stages       []shell.StatusStage
	Outcome      string
	Tone         string
	Duration     string
	Skipped      bool
	SkipReason   string
	Failure      string
	Report       string
	Error        string
	NoTimings    bool
	Commands     []detailCommand
	Workers      []detailWorker
	Engines      string
	Phases       []detailPhase
	Waterfall    []waterfallRow
	WindowSpan   string
	ReadProblems []string
	Hours        int
	Limit        int
	StagesKnown  bool
	WorkersKnown bool
}

func (v runDetailView) ActiveNavKey() string {
	if v.Live {
		return "/live"
	}
	return "/recent"
}

type detailCommand struct {
	Name     string
	Tone     string
	State    string
	Started  string
	Duration string
}

type detailWorker struct {
	Label    string
	Phase    string
	Engine   string
	Model    string
	Status   string
	Tone     string
	Queued   string
	Duration string
}

type detailPhase struct {
	Phase     string
	Arms      int
	Wall      string
	Median    string
	Longest   string
	Straggler bool
}

// waterfallRow is one bar of the waterfall: X and Width place it on a
// track 1000 units wide spanning the run's recorded activity.
type waterfallRow struct {
	Label    string
	Kind     string
	Tone     string
	X        float64
	Width    float64
	Duration string
}

func showRunDetail(r *http.Request, read Readings) (any, error) {
	view := runDetailView{RunID: r.PathValue("id"), Hours: recentHours, Limit: recentLimit}
	status, statusErr := read.Status(r.Context())
	if statusErr == nil {
		for _, run := range status.Runs {
			if run.Unit == view.RunID || liveDetailID(run) == view.RunID {
				describeLiveRun(&view, run, status.TimingsConfigured)
				return view, nil
			}
		}
	} else {
		view.ReadProblems = append(view.ReadProblems, "Live runs could not be read: "+statusErr.Error())
	}
	runs, takenAt, archiveErr := read.RecentRuns(r.Context(), recentHours, recentLimit)
	switch {
	case archiveErr != nil:
		view.ReadProblems = append(view.ReadProblems, "Archived runs could not be read: "+archiveErr.Error())
	case takenAt.IsZero():
		view.ReadProblems = append(view.ReadProblems, "Archived run listings are disabled.")
	default:
		for _, run := range runs {
			if archivedDetailID(run) == view.RunID {
				describeArchivedRunDetail(&view, run)
				return view, nil
			}
		}
	}
	if statusErr != nil && archiveErr != nil {
		return nil, errors.Join(statusErr, archiveErr)
	}
	return view, nil
}

// liveDetailID is the name the live screen links a run by.
func liveDetailID(run shell.StatusRun) string {
	if run.Unit == "" && run.Owner != "" && run.Repo != "" && run.PR != "" {
		return run.Owner + "-" + run.Repo + "-pr" + run.PR
	}
	return run.Unit
}

// archivedDetailID is the name the recent-runs screen links a run by: its
// archive's, which is the run's own, where a unit name is shared by every
// run of one pull request.
func archivedDetailID(run shell.RecentRun) string {
	if run.Archive == "" {
		return run.Unit
	}
	return run.Archive
}

func pullRequestTitle(owner, repo, pr, fallback string) string {
	if owner != "" && repo != "" && pr != "" {
		return owner + "/" + repo + " #" + pr
	}
	return fallback
}

func describeLiveRun(view *runDetailView, run shell.StatusRun, timingsConfigured bool) {
	view.Found, view.Live = true, true
	view.Title = pullRequestTitle(run.Owner, run.Repo, run.PR, run.Unit)
	view.Forge, view.Unit, view.Head = run.Forge, run.Unit, run.Head
	view.StartedAt, view.Stage, view.Stages, view.Error = run.StartedAt, run.Stage, run.Stages, run.Error
	view.StagesKnown = liveStagesKnown(run)
	view.Outcome, view.Tone = "In progress", "active"
	if started := moment(run.StartedAt); !started.IsZero() {
		view.Duration = duration(time.Since(started)) + " so far"
	}
	if !timingsConfigured || len(run.Timings) == 0 || string(run.Timings) == "null" {
		view.WorkersKnown = timingsConfigured && run.RunDir == "" && run.Error == ""
		view.NoTimings = !view.WorkersKnown
		return
	}
	var running []runningStage
	for _, stage := range run.Stages {
		if stage.EndedAt == "" && stageTone(stage.State) == "active" {
			running = append(running, runningStage{Name: stage.Name, Attempt: stage.Attempt, StartedAt: stage.StartedAt})
		}
	}
	describeTimings(view, decodeTimingRecord(run.Timings), time.Now(), running...)
}

// runningStage is a stage of a live run that has started and not ended. The
// timing record holds a stage once it ends, so the waterfall draws a
// running one from the run directory's own record of it.
type runningStage struct {
	Name      string
	Attempt   int
	StartedAt string
}

func describeArchivedRunDetail(view *runDetailView, run shell.RecentRun) {
	summary := describeArchivedRun(run)
	view.Found = true
	view.Title = pullRequestTitle(run.Owner, run.Repo, run.PR, summary.DisplayName)
	view.Unit, view.Archive, view.ArchivedAt = run.Unit, run.Archive, run.ArchivedAt
	view.Outcome, view.Tone = summary.Outcome, summary.Tone
	view.Skipped, view.SkipReason, view.Failure, view.Report = summary.Skipped, summary.SkipReason, summary.Failure, summary.Report
	view.Duration = summary.Duration
	if view.Duration == "" && summary.RecordedSpan != "" {
		view.Duration = summary.RecordedSpan + " of recorded activity"
	}
	if len(run.Timings) == 0 || string(run.Timings) == "null" {
		view.NoTimings = true
		return
	}
	record := decodeTimingRecord(run.Timings)
	view.StagesKnown = record.Commands != nil
	describeTimings(view, record, time.Time{})
}

// describeTimings lays a timing record out for the screen. now closes the
// bar of anything still running on a live run, running among them; an
// archived run passes the zero time, and a step without an end is drawn
// without a bar.
func describeTimings(view *runDetailView, record timingRecord, now time.Time, running ...runningStage) {
	view.WorkersKnown = record.Workers != nil
	for _, command := range record.Commands {
		name := command.Name
		if command.Attempt > 1 {
			name = fmt.Sprintf("%s (attempt %d)", name, command.Attempt)
		}
		tone, state := command.outcome()
		view.Commands = append(view.Commands, detailCommand{Name: name, Started: command.StartedAt, Duration: shownDuration(command.duration()), Tone: tone, State: state})
	}
	engines := map[string]int{}
	for _, worker := range record.Workers {
		row := detailWorker{
			Label: worker.Label, Phase: worker.Phase, Engine: worker.Engine, Model: worker.Model,
			Status: worker.Status, Tone: stageTone(worker.Status), Duration: shownDuration(worker.duration()), Queued: "—",
		}
		// A worker still running on a live run has run since it started; one
		// the runtime abandoned without an end has no duration to show.
		if started := moment(worker.StartedAt); worker.duration() == 0 && worker.EndedAt == "" && row.Tone == "active" && !now.IsZero() && !started.IsZero() {
			row.Duration = duration(now.Sub(started)) + " so far"
		}
		if row.Label == "" {
			row.Label = "Worker"
		}
		if worker.QueuedMs != nil && *worker.QueuedMs >= 0 {
			row.Queued = shownDuration(milliseconds(*worker.QueuedMs))
		}
		if worker.Engine != "" {
			engines[worker.Engine]++
		}
		view.Workers = append(view.Workers, row)
	}
	view.Engines = engineCounts(engines)
	for _, phase := range record.Phases {
		row := detailPhase{Phase: phase.Phase, Arms: phase.Arms, Wall: shownMs(phase.WallMs), Median: shownMs(phase.MedianArmMs), Longest: "—", Straggler: phase.Straggler}
		if row.Phase == "" {
			row.Phase = "Unnamed phase"
		}
		if longest := phase.LongestArm; longest != nil {
			row.Longest = shownMs(longest.Ms)
			if longest.Label != "" {
				row.Longest = longest.Label + " · " + row.Longest
			}
		}
		view.Phases = append(view.Phases, row)
	}
	view.Waterfall, view.WindowSpan = waterfall(record, now, running)
}

// outcome is a command's tone and the words for how it exited.
func (command timingCommand) outcome() (tone, state string) {
	switch {
	case command.ExitStatus == nil:
		return "neutral", "Recorded"
	case *command.ExitStatus == 0:
		return "clean", "Exit 0"
	default:
		return "danger", fmt.Sprintf("Exit %d", *command.ExitStatus)
	}
}

func shownMs(ms *int64) string {
	if ms == nil || *ms < 0 {
		return "—"
	}
	return shownDuration(milliseconds(*ms))
}

func engineCounts(engines map[string]int) string {
	names := make([]string, 0, len(engines))
	for name := range engines {
		names = append(names, name)
	}
	sort.Strings(names)
	parts := make([]string, 0, len(names))
	for _, name := range names {
		parts = append(parts, fmt.Sprintf("%s %d", name, engines[name]))
	}
	return strings.Join(parts, " · ")
}

// waterfall places the run's commands, its running stages and its workers on
// one track, in the order they started, and says how long the track spans.
// Only what is still running is drawn up to now.
func waterfall(record timingRecord, now time.Time, running []runningStage) ([]waterfallRow, string) {
	type bar struct {
		row        waterfallRow
		start, end time.Time
	}
	var bars []bar
	add := func(label, kind, tone, startedAt, endedAt string, recorded time.Duration) {
		start, end := moment(startedAt), moment(endedAt)
		if end.IsZero() && !start.IsZero() && !now.IsZero() && tone == "active" {
			end = now
		}
		if start.IsZero() || end.Before(start) {
			return
		}
		if recorded <= 0 {
			recorded = end.Sub(start)
		}
		bars = append(bars, bar{waterfallRow{Label: label, Kind: kind, Tone: tone, Duration: shownDuration(recorded)}, start, end})
	}
	for _, command := range record.Commands {
		tone, _ := command.outcome()
		if command.EndedAt == "" && command.ExitStatus == nil {
			tone = "active"
		}
		add(command.Name, "Stage", tone, command.StartedAt, command.EndedAt, command.duration())
	}
	for _, stage := range running {
		recorded := slices.ContainsFunc(record.Commands, func(command timingCommand) bool {
			return command.Name == stage.Name && max(command.Attempt, 1) == max(stage.Attempt, 1)
		})
		if !recorded {
			label := stage.Name
			if stage.Attempt > 1 {
				label = fmt.Sprintf("%s (attempt %d)", label, stage.Attempt)
			}
			add(label, "Stage", "active", stage.StartedAt, "", 0)
		}
	}
	for _, worker := range record.Workers {
		label := worker.Label
		if label == "" {
			label = "Worker"
		}
		kind := strings.TrimSpace(strings.Join([]string{worker.Phase, worker.Engine}, " "))
		if kind == "" {
			kind = "Worker"
		}
		add(label, kind, stageTone(worker.Status), worker.StartedAt, worker.EndedAt, worker.duration())
	}
	if len(bars) == 0 {
		return nil, ""
	}
	sort.SliceStable(bars, func(i, j int) bool { return bars[i].start.Before(bars[j].start) })
	first, last := bars[0].start, bars[0].end
	for _, b := range bars {
		if b.end.After(last) {
			last = b.end
		}
	}
	window := last.Sub(first)
	rows := make([]waterfallRow, len(bars))
	for i, b := range bars {
		row := b.row
		if window > 0 {
			row.X = 1000 * float64(b.start.Sub(first)) / float64(window)
			row.Width = 1000 * float64(b.end.Sub(b.start)) / float64(window)
		} else {
			row.Width = 1000
		}
		// The shortest bar still shows as a mark on the track.
		row.Width = max(row.Width, 6)
		row.X = min(row.X, 1000-row.Width)
		rows[i] = row
	}
	return rows, shownDuration(window)
}
