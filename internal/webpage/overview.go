package webpage

import (
	"net/http"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// The overview is where a signed-in operator lands: service health, live slot
// capacity, sweep freshness, and every enrolled repository.
var overviewPage = Page{
	Path:        "/{$}",
	Title:       "Overview",
	Description: "Service capacity, live review activity, and enrolled repositories.",
	NavGroup:    NavMonitor,
	NavIcon:     "overview",
	Template:    "overview.html",
	Refresh:     30 * time.Second,
	Show:        showOverview,
}

type overview struct {
	MaxConcurrent int
	Repositories  []overviewRepository
	// Optional live telemetry populated when Status / Sweep readings are wired.
	HasStatus          bool
	StatusError        string
	ActiveRuns         []shell.StatusRun
	SlotPercent        int
	ReceiverRecordedAt string
	ReceiverActivity   string
	ReceiverBind       string
	HasSweep           bool
	SweepCompletedAt   string
	SweepPartial       bool
	WaitingCount       int
	DeferredCount      int
	SkippedRepoCount   int
}

type overviewRepository struct {
	shell.RepoConfig
	BotLogin    string
	ReviewMode  string
	ReviewDepth string
}

func showOverview(r *http.Request, read Readings) (any, error) {
	cfg, repos, err := read.Configuration()
	if err != nil {
		return nil, err
	}
	view := overview{MaxConcurrent: cfg.MaxConcurrentRuns()}
	for _, repo := range repos {
		mode := repo.Review.Mode
		if mode == "" {
			mode = "specialist"
		}
		depth := repo.Review.Depth
		if depth == "" {
			depth = "standard"
		}
		view.Repositories = append(view.Repositories, overviewRepository{
			RepoConfig:  repo,
			BotLogin:    cfg.BotLogin(repo.Forge),
			ReviewMode:  mode,
			ReviewDepth: depth,
		})
	}
	var sweep *shell.SweepDeferralDocument
	if read.Status != nil {
		status, err := read.Status(r.Context())
		if err != nil {
			view.StatusError = err.Error()
		} else {
			view.HasStatus = true
			if status.MaxConcurrent > 0 {
				view.MaxConcurrent = status.MaxConcurrent
			}
			view.ActiveRuns = status.Runs
			view.SlotPercent = pct(len(status.Runs), view.MaxConcurrent)
			if status.Error != "" {
				view.StatusError = status.Error
			}
			if status.Receiver != nil {
				view.ReceiverRecordedAt = status.Receiver.RecordedAt
				view.ReceiverActivity = status.Receiver.Activity
				view.ReceiverBind = status.Receiver.Bind
			}
			sweep = status.Sweep
		}
	}
	if sweep == nil && read.Sweep != nil {
		if s, err := read.Sweep(); err == nil && s != nil {
			sweep = s
		}
	}
	if sweep != nil {
		view.HasSweep = true
		view.SweepCompletedAt = sweep.CompletedAt
		view.SweepPartial = sweep.Partial
		view.DeferredCount = len(sweep.Deferrals)
		view.SkippedRepoCount = len(sweep.SkippedRepositories)
		for _, row := range sweep.Suppressed {
			if row.Detail != "" {
				view.WaitingCount++
			} else {
				view.DeferredCount++
			}
		}
	}
	return view, nil
}
