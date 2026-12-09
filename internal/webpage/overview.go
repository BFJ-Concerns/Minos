package webpage

import (
	"errors"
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
	Attention            []attentionItem
	RejectedRepositories int
	Unchecked            []string
	// RecentRunsCovered says which runs the all-clear checked: every run of
	// the window, or only the newest recentLimit where the listing stopped
	// at its limit and earlier runs of the window may have failed.
	RecentRunsCovered  string
	RecentProblemCount int
	// Optional live telemetry populated when Status / Sweep readings are wired.
	HasStatus              bool
	ActiveRuns             []shell.StatusRun
	SlotPercent            int
	ReceiverRecordedAt     string
	ReceiverActivity       string
	ReceiverBind           string
	HasSweep               bool
	SweepCompletedAt       string
	SweepPartial           bool
	WaitingCount           int
	AdmissionDeferredCount int
}

type overviewRepository struct {
	shell.RepoConfig
	BotLogin    string
	ReviewMode  string
	ReviewDepth string
}

func showOverview(r *http.Request, read Readings) (any, error) {
	cfg, repos, err := read.Configuration()
	view := overview{MaxConcurrent: cfg.MaxConcurrentRuns()}
	if err != nil {
		var partial *shell.RepositoryConfigurationErrors
		if !errors.As(err, &partial) {
			return nil, err
		}
		view.RejectedRepositories = len(partial.Files)
		for _, fileErr := range partial.Files {
			view.Attention = append(view.Attention, attentionItem{
				Kind:        "Configuration",
				Tone:        "danger",
				Title:       "Repository configuration rejected",
				Detail:      "New reviews are paused for every repository until all invalid repository files are fixed or removed. " + fileErr.Error(),
				Href:        "/settings",
				ActionLabel: "Open settings",
			})
		}
	}

	for _, repo := range repos {
		view.Repositories = append(view.Repositories, overviewRepository{
			RepoConfig:  repo,
			BotLogin:    cfg.BotLogin(repo.Forge),
			ReviewMode:  choiceLabel("review.mode", repo.Review.Mode),
			ReviewDepth: choiceLabel("review.depth", repo.Review.Depth),
		})
	}

	var sweep *shell.SweepDeferralDocument
	if read.Status == nil {
		view.Unchecked = append(view.Unchecked, "Live status is unavailable.")
	} else {
		status, err := read.Status(r.Context())
		if err != nil {
			view.Attention = append(view.Attention, attentionItem{
				Kind:        "Live status",
				Tone:        "warning",
				Title:       "Could not read live run status",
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
			if status.Error != "" && view.RejectedRepositories == 0 {
				view.Attention = append(view.Attention, attentionItem{
					Kind:        "Live status",
					Tone:        "warning",
					Title:       "Live status warning",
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
	var sweepErr error
	if sweep == nil && read.Sweep != nil {
		sweep, sweepErr = read.Sweep()
	}
	if sweepErr != nil {
		view.Attention = append(view.Attention, attentionItem{
			Kind: "Sweep", Tone: "warning", Title: "Could not read sweep status",
			Detail: sweepErr.Error(), Href: "/queue", ActionLabel: "View queue",
		})
	} else if sweep == nil {
		view.Unchecked = append(view.Unchecked, "No sweep record is available.")
	} else {
		view.HasSweep = true
		view.SweepPartial = sweep.Partial
		if moment(sweep.CompletedAt).IsZero() {
			view.Attention = append(view.Attention, attentionItem{
				Kind: "Sweep", Tone: "warning", Title: "Sweep timestamp missing",
				Detail: "The sweep record is missing a valid completion time.", Href: "/queue", ActionLabel: "View queue",
			})
		} else {
			view.SweepCompletedAt = sweep.CompletedAt
		}
		if sweepOverdue(sweep.CompletedAt) {
			view.Attention = append(view.Attention, attentionItem{
				Kind: "Sweep", Tone: "warning", Title: "Sweep overdue",
				Detail: "The last sweep finished more than 15 minutes ago (expected every 10–12 minutes).",
				When:   sweep.CompletedAt, Href: "/queue", ActionLabel: "View queue",
			})
		}
		if sweep.Partial && len(sweep.SkippedRepositories) == 0 {
			view.Unchecked = append(view.Unchecked, "The last sweep did not complete in full.")
		}

		skippedNames := make([]string, 0, len(sweep.SkippedRepositories))
		for name := range sweep.SkippedRepositories {
			skippedNames = append(skippedNames, name)
		}
		sort.Strings(skippedNames)
		for _, name := range skippedNames {
			view.Attention = append(view.Attention, attentionItem{
				Kind:        "Sweep",
				Tone:        "danger",
				Title:       "Could not reach " + name,
				Detail:      sweep.SkippedRepositories[name],
				Href:        "/queue#unreadable",
				ActionLabel: "View queue",
			})
		}

		for _, row := range sweep.Deferrals {
			reason := displayedDeferralReason(row.Reason, row.Reasons)
			category, tone, _, needsAttention := classifyDeferral(reason)
			switch {
			case needsAttention:
				details := append([]string{deferralLabel(reason)}, otherDeferralLabels(reason, row.Reason, row.Reasons)...)
				view.Attention = append(view.Attention, attentionItem{
					Kind: category, Tone: tone, Title: row.Owner + "/" + row.Repo + " #" + row.PR,
					Detail: strings.Join(details, " · "), Href: "/queue#attention", ActionLabel: "View queue",
				})
			case reason != shell.CompletedMarkerReason:
				view.AdmissionDeferredCount++
			}
		}

		for _, row := range sweep.Suppressed {
			if row.Detail != "" {
				view.WaitingCount++
			}
		}
	}

	if read.RecentRuns == nil {
		view.Unchecked = append(view.Unchecked, "Recent run history is not configured.")
	} else {
		runs, takenAt, err := read.RecentRuns(r.Context(), recentHours, recentLimit)
		if err != nil {
			view.Attention = append(view.Attention, attentionItem{
				Kind:        "Recent runs",
				Tone:        "warning",
				Title:       "Could not load recent runs",
				Detail:      err.Error(),
				Href:        "/recent",
				ActionLabel: "Recent runs",
			})
		} else if takenAt.IsZero() {
			view.Unchecked = append(view.Unchecked, "Recent run history is not configured.")
		} else {
			view.RecentRunsCovered = fmt.Sprintf("in the last %d hours", recentHours)
			if len(runs) >= recentLimit {
				view.RecentRunsCovered = fmt.Sprintf("among the latest %d runs in the last %d hours (earlier runs are not checked)", recentLimit, recentHours)
			}
			const maxShownProblems = 6
			shown, unknown := 0, 0
			for _, run := range runs {
				described := describeArchivedRun(run)
				if described.Outcome == "Unknown" {
					unknown++
				}
				if described.FilterKey != "problem" {
					continue
				}
				view.RecentProblemCount++
				if shown < maxShownProblems {
					detail := described.Failure
					if detail == "" {
						detail = "Ended " + strings.ToLower(described.Outcome) + " with no reason recorded."
					}
					view.Attention = append(view.Attention, attentionItem{
						Kind:        described.Outcome,
						Tone:        "danger",
						Title:       described.DisplayName,
						Detail:      detail,
						When:        run.ArchivedAt,
						Href:        runDetailURL(described.DetailID),
						ActionLabel: "View run",
					})
					shown++
				}
			}
			if unknown > 0 {
				view.Unchecked = append(view.Unchecked, fmt.Sprintf("%d recent %s had an unknown outcome.", unknown, plural(unknown, "run", "runs")))
			}
			if extra := view.RecentProblemCount - shown; extra > 0 {
				view.Attention = append(view.Attention, attentionItem{
					Kind:        "Recent runs",
					Tone:        "danger",
					Title:       fmt.Sprintf("%d more %s with problems in the last %d hours", extra, plural(extra, "run", "runs"), recentHours),
					Detail:      "Check recent runs or the failure ledger for details.",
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
