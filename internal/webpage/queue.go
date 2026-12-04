package webpage

import (
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

var queuePage = Page{
	Path:        "/queue",
	Title:       "Queue",
	Description: "Sweep freshness, pull requests waiting for a slot, and every recorded deferral.",
	NavGroup:    NavMonitor,
	NavIcon:     "queue",
	Template:    "queue.html",
	Show:        showQueue,
	Refresh:     30 * time.Second,
}

type queueEntry struct {
	Name     string
	Forge    string
	Category string
	Tone     string
	Reason   string
	Reasons  []string
}

type queueView struct {
	CompletedAt string
	Partial     bool
	Waiting     []queueEntry
	Deferred    []queueEntry
	Skipped     []queueEntry
	Readied     int
	Terminal    int
}

func showQueue(_ *http.Request, read Readings) (any, error) {
	sweep, err := read.Sweep()
	if err != nil {
		return nil, err
	}
	if sweep == nil {
		return nil, nil
	}
	view := queueView{
		CompletedAt: sweep.CompletedAt,
		Partial:     sweep.Partial,
		Readied:     len(sweep.Readied),
		Terminal:    len(sweep.Terminal),
	}
	for _, row := range sweep.Deferrals {
		cat, tone := deferralBadge(row.Reason)
		entry := queueEntry{
			Name:     row.Owner + "/" + row.Repo + " #" + row.PR,
			Forge:    row.Forge,
			Category: cat,
			Tone:     tone,
			Reason:   deferralLabel(row.Reason),
		}
		for _, reason := range row.Reasons {
			if label := deferralLabel(reason); label != entry.Reason && !slices.Contains(entry.Reasons, label) {
				entry.Reasons = append(entry.Reasons, label)
			}
		}
		view.Deferred = append(view.Deferred, entry)
	}
	for _, row := range sweep.Suppressed {
		entry := queueEntry{Name: row.Owner + "/" + row.Repo + " #" + row.PR, Forge: row.Forge}
		if row.Detail != "" {
			entry.Category = "Waiting for slot"
			entry.Tone = "warning"
			entry.Reason = row.Detail
			view.Waiting = append(view.Waiting, entry)
		} else {
			entry.Category = "In flight"
			entry.Tone = "info"
			entry.Reason = "Already running (" + row.BlockingUnit + ")"
			view.Deferred = append(view.Deferred, entry)
		}
	}
	for name, reason := range sweep.SkippedRepositories {
		view.Skipped = append(view.Skipped, queueEntry{
			Name:     name,
			Category: "Unreadable",
			Tone:     "danger",
			Reason:   reason,
		})
	}
	sort.Slice(view.Skipped, func(i, j int) bool { return view.Skipped[i].Name < view.Skipped[j].Name })
	return view, nil
}

func deferralBadge(reason string) (string, string) {
	lower := strings.ToLower(reason)
	switch {
	case reason == shell.CompletedMarkerReason:
		return "Reviewed", "clean"
	case reason == shell.StoppedHeadReason:
		return "Stopped", "danger"
	case lower == "draft":
		return "Draft", "neutral"
	case strings.Contains(lower, "dependenc"):
		return "Dependency", "warning"
	case strings.Contains(lower, "work-in-progress") || strings.Contains(lower, "wip"):
		return "WIP branch", "neutral"
	case strings.Contains(lower, "rule") || strings.Contains(lower, "fork") || strings.Contains(lower, "label"):
		return "Admission rule", "neutral"
	case strings.Contains(lower, "unavailable") || strings.Contains(lower, "error"):
		return "Unavailable", "danger"
	default:
		return "Deferred", "neutral"
	}
}

func deferralLabel(reason string) string {
	switch reason {
	case shell.CompletedMarkerReason:
		return "Current head already reviewed"
	case shell.StoppedHeadReason:
		return "Current head stopped unjudged: its review made no progress; a review command retries it"
	case "draft":
		return "Draft pull request"
	default:
		return reason
	}
}
