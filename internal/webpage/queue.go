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
	Path:     "/queue",
	Title:    "Queue",
	NavGroup: NavMonitor,
	NavIcon:  "queue",
	Template: "queue.html",
	Show:     showQueue,
	Refresh:  30 * time.Second,
}

type queueEntry struct {
	Name      string
	Forge     string
	Category  string
	Tone      string
	Highlight bool // true when Category merits a status badge rather than plain text
	Reason    string
	Reasons   []string
	Finished  bool
}

type queueView struct {
	CompletedAt       string
	HasCompletionTime bool
	SweepStale        bool
	Partial           bool
	Skipped           []queueEntry
	Attention         []queueEntry
	Waiting           []queueEntry
	Deferred          []queueEntry
	Readied           int
	Terminal          int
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
		CompletedAt:       sweep.CompletedAt,
		HasCompletionTime: !moment(sweep.CompletedAt).IsZero(),
		Partial:           sweep.Partial,
		Readied:           len(sweep.Readied),
		Terminal:          len(sweep.Terminal),
	}
	view.SweepStale = sweepOverdue(sweep.CompletedAt)

	var routine, finished []queueEntry
	for _, row := range sweep.Deferrals {
		reason := displayedDeferralReason(row.Reason, row.Reasons)
		cat, tone, highlight, needsAttention := classifyDeferral(reason)
		entry := queueEntry{
			Name:      row.Owner + "/" + row.Repo + " #" + row.PR,
			Forge:     row.Forge,
			Category:  cat,
			Tone:      tone,
			Highlight: highlight,
			Reason:    deferralLabel(reason),
			Finished:  reason == shell.CompletedMarkerReason,
		}
		entry.Reasons = otherDeferralLabels(reason, row.Reason, row.Reasons)
		switch {
		case needsAttention:
			view.Attention = append(view.Attention, entry)
		case entry.Finished:
			finished = append(finished, entry)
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
	view.Deferred = append(routine, finished...)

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

func sweepOverdue(stamp string) bool {
	completed := moment(stamp)
	return !completed.IsZero() && time.Since(completed) > shippedSweepStaleAfter
}

const deferralUnavailable = "Unavailable"

// Surface failed readings even when admission had another reason to defer.
func displayedDeferralReason(primary string, reasons []string) string {
	displayed := primary
	primaryCategory, _, _, attention := classifyDeferral(primary)
	if primaryCategory == deferralUnavailable {
		return primary
	}
	for _, reason := range reasons {
		category, _, _, needsAttention := classifyDeferral(reason)
		if category == deferralUnavailable {
			return reason
		}
		if needsAttention && !attention {
			displayed, attention = reason, true
		}
	}
	return displayed
}

func otherDeferralLabels(displayed, primary string, reasons []string) []string {
	mainLabel := deferralLabel(displayed)
	var labels []string
	for _, reason := range append([]string{primary}, reasons...) {
		if label := deferralLabel(reason); label != "" && label != mainLabel && !slices.Contains(labels, label) {
			labels = append(labels, label)
		}
	}
	return labels
}

func classifyDeferral(reason string) (category, tone string, highlight, needsAttention bool) {
	switch {
	case reason == shell.StoppedHeadReason,
		strings.HasPrefix(reason, "successor made no progress beyond stage ") && strings.HasSuffix(reason, " and published no new head or review"):
		// Older sweep records used the continuation's cause as the reason.
		return "Stopped", "danger", true, true
	case strings.HasPrefix(reason, "dependency state unavailable: "):
		return deferralUnavailable, "danger", true, true
	case strings.HasPrefix(reason, "open dependencies: "):
		return "Dependency", "warning", true, false
	case reason == shell.CompletedMarkerReason:
		return "Finished", "neutral", false, false
	case reason == "draft":
		return "Draft", "neutral", false, false
	case strings.HasPrefix(reason, "work-in-progress branch "):
		return "WIP branch", "neutral", false, false
	}
	switch reason {
	case "pull request snapshot unavailable", "comment commands unavailable",
		"admission source repository unavailable", "admission changed paths unavailable",
		"pull request reconciliation failed":
		return deferralUnavailable, "danger", true, true
	}
	if strings.HasPrefix(reason, "admission ") {
		return "Admission rule", "neutral", false, false
	}
	return "Deferred", "neutral", false, false
}

func deferralLabel(reason string) string {
	switch reason {
	case shell.CompletedMarkerReason:
		return "Minos already recorded an outcome for the latest commit"
	case shell.StoppedHeadReason:
		return "Review stalled without making progress and was stopped. Post a review command on the pull request to clear the stop (other admission rules still apply)."
	case "draft":
		return "Draft pull request"
	case "admission requires a draft":
		return "Only draft pull requests are reviewed"
	case "admission excludes forks":
		return "Pull request is from a fork"
	case "admission excludes a pull request label":
		return "Has an excluded label"
	case "admission label did not match":
		return "Missing a required label"
	case "admission author did not match":
		return "Author not in allowed list"
	case "admission base branch did not match":
		return "Target branch not in allowed list"
	case "admission title did not match":
		return "Title does not match required pattern"
	case "pull request snapshot unavailable":
		return "Could not read pull request details from the forge"
	case "comment commands unavailable":
		return "Could not read pull request comments from the forge"
	case "admission source repository unavailable":
		return "Could not determine source repository"
	case "admission changed paths unavailable":
		return "Could not list changed files"
	case "pull request reconciliation failed":
		return "Failed to check pull request state"
	default:
		return reason
	}
}
