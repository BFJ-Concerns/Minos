package webpage

import (
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// shippedSweepStaleAfter is the age beyond which a sweep stamp looks overdue
// against the shipped systemd timer (OnUnitActiveSec=10min + 2min jitter).
const shippedSweepStaleAfter = 15 * time.Minute

var queuePage = Page{
	Path:        "/queue",
	Title:       "Queue",
	Description: "Sweep freshness, items needing attention, concurrency waits, and deferrals.",
	NavGroup:    NavMonitor,
	NavIcon:     "queue",
	Template:    "queue.html",
	Show:        showQueue,
	Refresh:     30 * time.Second,
}

type queueEntry struct {
	Name      string
	Forge     string
	Category  string
	Tone      string
	Highlight bool // true when Category merits a status badge rather than plain text
	Reason    string
	Reasons   []string
	Reviewed  bool
}

type queueView struct {
	CompletedAt string
	SweepStale  bool
	Partial     bool
	Skipped     []queueEntry
	Attention   []queueEntry
	Waiting     []queueEntry
	Deferred    []queueEntry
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
	if completed := moment(sweep.CompletedAt); !completed.IsZero() && time.Since(completed) > shippedSweepStaleAfter {
		view.SweepStale = true
	}

	var routine, reviewed []queueEntry
	for _, row := range sweep.Deferrals {
		cat, tone, highlight, needsAttention := classifyDeferral(row.Reason)
		entry := queueEntry{
			Name:      row.Owner + "/" + row.Repo + " #" + row.PR,
			Forge:     row.Forge,
			Category:  cat,
			Tone:      tone,
			Highlight: highlight,
			Reason:    deferralLabel(row.Reason),
			Reviewed:  row.Reason == shell.CompletedMarkerReason,
		}
		for _, reason := range row.Reasons {
			if label := deferralLabel(reason); label != entry.Reason && !slices.Contains(entry.Reasons, label) {
				entry.Reasons = append(entry.Reasons, label)
			}
		}
		switch {
		case needsAttention:
			view.Attention = append(view.Attention, entry)
		case entry.Reviewed:
			reviewed = append(reviewed, entry)
		default:
			routine = append(routine, entry)
		}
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
			entry.Tone = "active"
			entry.Highlight = true
			entry.Reason = "Already running (" + row.BlockingUnit + ")"
			routine = append([]queueEntry{entry}, routine...)
		}
	}
	view.Deferred = append(routine, reviewed...)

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

func classifyDeferral(reason string) (category, tone string, highlight, needsAttention bool) {
	lower := strings.ToLower(reason)
	switch {
	case reason == shell.StoppedHeadReason:
		return "Stopped", "danger", true, true
	case strings.Contains(lower, "unavailable") || strings.Contains(lower, "error"):
		return "Unavailable", "danger", true, true
	case strings.Contains(lower, "dependenc"):
		return "Dependency", "warning", true, false
	case reason == shell.CompletedMarkerReason:
		return "Reviewed", "neutral", false, false
	case lower == "draft":
		return "Draft", "neutral", false, false
	case strings.Contains(lower, "work-in-progress") || strings.Contains(lower, "wip"):
		return "WIP branch", "neutral", false, false
	case strings.Contains(lower, "rule") || strings.Contains(lower, "fork") || strings.Contains(lower, "label"):
		return "Admission rule", "neutral", false, false
	default:
		return "Deferred", "neutral", false, false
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
