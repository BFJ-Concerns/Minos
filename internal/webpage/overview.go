package webpage

import (
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// The overview is where a signed-in operator lands: first whether anything
// needs attention, then live slot capacity, sweep freshness, and every
// enrolled repository.
var overviewPage = Page{
	Path:     "/{$}",
	Title:    "Overview",
	NavGroup: NavMonitor,
	NavIcon:  "overview",
	Template: "overview.html",
	Refresh:  30 * time.Second,
	Show:     showOverview,
}

type attentionItem struct {
	Kind        string
	Tone        string // "danger" or "warning"
	Title       string
	Detail      string
	When        string
	Href        string
	ActionLabel string
}

type overview struct {
	MaxConcurrent int
	Repositories  []overviewRepository
	// Attention holds everything needing the operator right now: unreadable
	// repository files, sweep skips, stopped heads and failed or incomplete
	// runs of the last 24 hours.
	Attention     []attentionItem
	RecentChecked bool
	// RecentRunsCovered says which runs the all-clear checked: every run of
	// the window, or only the newest recentLimit where the listing stopped
	// at its limit and earlier runs of the window may have failed.
	RecentRunsCovered  string
	RecentProblemCount int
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
}

type overviewRepository struct {
	shell.RepoConfig
	BotLogin    string
	ReviewMode  string
	ReviewDepth string
}

func showOverview(r *http.Request, read Readings) (any, error) {
	cfg, repos, cfgErr := read.Configuration()
	var unavailableConfigs []string
	var configError string
	if cfgErr != nil {
		if read.SettingsRepositories != nil {
			if settingsRepos, unavailable, sErr := read.SettingsRepositories(); sErr == nil {
				if cfg.Root != "" || len(unavailable) > 0 || !strings.Contains(cfgErr.Error(), "service.toml") {
					repos = settingsRepos
					unavailableConfigs = unavailable
					configError = cfgErr.Error()
					cfgErr = nil
				}
			}
		}
	}
	if cfgErr != nil {
		return nil, cfgErr
	}

	view := overview{MaxConcurrent: cfg.MaxConcurrentRuns()}
	if len(unavailableConfigs) > 0 {
		for _, msg := range unavailableConfigs {
			view.Attention = append(view.Attention, attentionItem{
				Kind:        "Configuration",
				Tone:        "danger",
				Title:       "Unreadable repository file",
				Detail:      msg,
				Href:        "/settings",
				ActionLabel: "Open settings",
			})
		}
	} else if configError != "" {
		view.Attention = append(view.Attention, attentionItem{
			Kind:        "Configuration",
			Tone:        "danger",
			Title:       "Repository configuration error",
			Detail:      configError,
			Href:        "/settings",
			ActionLabel: "Open settings",
		})
	}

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
			view.Attention = append(view.Attention, attentionItem{
				Kind:        "Live status",
				Tone:        "warning",
				Title:       "Live status could not be read",
				Detail:      err.Error(),
				Href:        "/live",
				ActionLabel: "Live runs",
			})
		} else {
			view.HasStatus = true
			if status.MaxConcurrent > 0 {
				view.MaxConcurrent = status.MaxConcurrent
			}
			view.ActiveRuns = status.Runs
			view.SlotPercent = pct(len(status.Runs), view.MaxConcurrent)
			if status.Error != "" {
				view.StatusError = status.Error
				view.Attention = append(view.Attention, attentionItem{
					Kind:        "Live status",
					Tone:        "warning",
					Title:       "Live status reported a warning",
					Detail:      status.Error,
					Href:        "/live",
					ActionLabel: "Live runs",
				})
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

		skippedNames := make([]string, 0, len(sweep.SkippedRepositories))
		for name := range sweep.SkippedRepositories {
			skippedNames = append(skippedNames, name)
		}
		sort.Strings(skippedNames)
		for _, name := range skippedNames {
			view.Attention = append(view.Attention, attentionItem{
				Kind:        "Sweep",
				Tone:        "danger",
				Title:       name + " could not be read",
				Detail:      sweep.SkippedRepositories[name],
				Href:        "/queue#unreadable",
				ActionLabel: "View queue",
			})
		}

		for _, row := range sweep.Deferrals {
			switch row.Reason {
			case shell.CompletedMarkerReason:
				// Already reviewed at current head; not waiting or deferred.
			case shell.StoppedHeadReason:
				view.DeferredCount++
				view.Attention = append(view.Attention, attentionItem{
					Kind:        "Stopped head",
					Tone:        "danger",
					Title:       row.Owner + "/" + row.Repo + " #" + row.PR,
					Detail:      "Review made no progress; a review command retries it.",
					Href:        "/queue#attention",
					ActionLabel: "View queue",
				})
			default:
				view.DeferredCount++
			}
		}
		for _, row := range sweep.Suppressed {
			if row.Detail != "" {
				view.WaitingCount++
			}
		}
	}

	if read.RecentRuns != nil {
		runs, takenAt, err := read.RecentRuns(r.Context(), recentHours, recentLimit)
		if err != nil {
			view.Attention = append(view.Attention, attentionItem{
				Kind:        "Recent runs",
				Tone:        "warning",
				Title:       "Recent run records could not be read",
				Detail:      err.Error(),
				Href:        "/recent",
				ActionLabel: "Recent runs",
			})
		} else if !takenAt.IsZero() {
			view.RecentChecked = true
			view.RecentRunsCovered = fmt.Sprintf("in the last %d hours", recentHours)
			if len(runs) >= recentLimit {
				view.RecentRunsCovered = fmt.Sprintf("among the newest %d of the last %d hours; earlier ones are not checked", recentLimit, recentHours)
			}
			const maxShownProblems = 6
			shown := 0
			for _, run := range runs {
				described := describeArchivedRun(run)
				if described.FilterKey != "problem" {
					continue
				}
				view.RecentProblemCount++
				if shown < maxShownProblems {
					detail := described.Failure
					if detail == "" {
						detail = "Ended " + strings.ToLower(described.Outcome) + " with no recorded reason."
					}
					view.Attention = append(view.Attention, attentionItem{
						Kind:        described.Outcome,
						Tone:        "danger",
						Title:       described.DisplayName,
						Detail:      detail,
						When:        run.ArchivedAt,
						Href:        runDetailURL(described.DetailID),
						ActionLabel: "Inspect run",
					})
					shown++
				}
			}
			if extra := view.RecentProblemCount - shown; extra > 0 {
				view.Attention = append(view.Attention, attentionItem{
					Kind:        "Recent runs",
					Tone:        "danger",
					Title:       fmt.Sprintf("%d more failed or incomplete %s in the last %d hours", extra, plural(extra, "run", "runs"), recentHours),
					Detail:      "Open recent runs or the failure ledger to inspect the rest.",
					Href:        "/recent",
					ActionLabel: "Recent runs",
				})
			}
		}
	}

	return view, nil
}

func plural(n int, singular, multi string) string {
	if n == 1 {
		return singular
	}
	return multi
}
