package webpage

import (
	"encoding/json"
	"time"
)

// timingRecord is a run's timing record as scripts/run-body/collect-timings
// writes it, with the summary archive-run adds: the run's own commands from
// its event log, every worker its Ensemble records dispatched, the phases
// those workers are grouped into, and how the run ended. Each part decodes
// on its own, so one malformed part costs that part and leaves the rest.
type timingRecord struct {
	Commands []timingCommand
	Workers  []timingWorker
	Phases   []timingPhase
	Summary  *archivedSummary
}

type timingCommand struct {
	Name       string `json:"name"`
	Attempt    int    `json:"attempt"`
	StartedAt  string `json:"started_at"`
	EndedAt    string `json:"ended_at"`
	DurationMs *int64 `json:"duration_ms"`
	ExitStatus *int   `json:"exit_status"`
}

type timingWorker struct {
	Label       string `json:"label"`
	Phase       string `json:"phase"`
	Engine      string `json:"engine"`
	Model       string `json:"model"`
	Status      string `json:"status"`
	QueuedMs    *int64 `json:"queued_ms"`
	ExecutionMs *int64 `json:"execution_ms"`
	StartedAt   string `json:"started_at"`
	EndedAt     string `json:"ended_at"`
}

type timingPhase struct {
	Phase       string `json:"phase"`
	Arms        int    `json:"arms"`
	StartedAt   string `json:"started_at"`
	WallMs      *int64 `json:"wall_ms"`
	MedianArmMs *int64 `json:"median_arm_ms"`
	LongestArm  *struct {
		Label string `json:"label"`
		Ms    *int64 `json:"ms"`
	} `json:"longest_arm"`
	Straggler bool `json:"straggler"`
}

func decodeTimingRecord(raw json.RawMessage) timingRecord {
	var parts struct {
		Commands json.RawMessage `json:"commands"`
		Workers  json.RawMessage `json:"workers"`
		Phases   json.RawMessage `json:"phases"`
		Summary  json.RawMessage `json:"run_summary"`
	}
	var record timingRecord
	if json.Unmarshal(raw, &parts) != nil {
		return record
	}
	if json.Unmarshal(parts.Commands, &record.Commands) != nil {
		record.Commands = nil
	}
	if json.Unmarshal(parts.Workers, &record.Workers) != nil {
		record.Workers = nil
	}
	if json.Unmarshal(parts.Phases, &record.Phases) != nil {
		record.Phases = nil
	}
	var summary archivedSummary
	if len(parts.Summary) > 0 && json.Unmarshal(parts.Summary, &summary) == nil {
		record.Summary = &summary
	}
	return record
}

// moment reads an RFC 3339 stamp from a record; one missing or unreadable
// is the zero time.
func moment(stamp string) time.Time {
	when, err := time.Parse(time.RFC3339Nano, stamp)
	if err != nil {
		return time.Time{}
	}
	return when
}

// span is a worker's or command's time from its stamps, or zero where
// either is missing or they run backwards.
func span(startedAt, endedAt string) time.Duration {
	start, end := moment(startedAt), moment(endedAt)
	if start.IsZero() || end.IsZero() || end.Before(start) {
		return 0
	}
	return end.Sub(start)
}

// workerDuration is how long a worker ran: its own execution time where its
// record has one, else the span of its attempts.
func (worker timingWorker) duration() time.Duration {
	if worker.ExecutionMs != nil && *worker.ExecutionMs >= 0 {
		return milliseconds(*worker.ExecutionMs)
	}
	return span(worker.StartedAt, worker.EndedAt)
}

func (command timingCommand) duration() time.Duration {
	if command.DurationMs != nil && *command.DurationMs >= 0 {
		return milliseconds(*command.DurationMs)
	}
	return span(command.StartedAt, command.EndedAt)
}

// milliseconds bounds a recorded count so a corrupt value cannot overflow.
func milliseconds(ms int64) time.Duration {
	const most = int64((1<<63 - 1) / time.Millisecond)
	return time.Duration(min(ms, most)) * time.Millisecond
}

// shownDuration is a duration as the page writes it, a dash where nothing
// was recorded.
func shownDuration(elapsed time.Duration) string {
	if elapsed <= 0 {
		return "—"
	}
	if elapsed < time.Second {
		return "<1s"
	}
	return duration(elapsed)
}
