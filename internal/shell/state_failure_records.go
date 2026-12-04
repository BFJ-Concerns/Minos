package shell

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"
)

type FailureEntry struct {
	RecordedAt  time.Time
	PullRequest string
	Head        string
	Stage       string
	Cause       string
}

type FailureLedger struct {
	Sources []string
	Entries []FailureEntry
}

type SalvageDigest struct {
	RecordedAt time.Time
	Directory  string
	Evidence   string
}

var (
	failureEntryPattern   = regexp.MustCompile(`^timestamp=(\S+) pull_request=(\S+) head=(\S+) stage=(\S+) cause=(.*)$`)
	salvageHeadingPattern = regexp.MustCompile(`^## (\S+) — (minos-run-[A-Za-z0-9_.-]+)$`)
)

// FailureLedger reads the driver's local log and the local ledger checkout
// when configured. A deployment can use both at once.
func (reader *StateReader) FailureLedger() (FailureLedger, error) {
	cfg, err := LoadServiceConfig(reader.root)
	if err != nil {
		return FailureLedger{}, err
	}
	var ledger FailureLedger
	var readErrors []error
	for _, source := range failureRecordSources(cfg) {
		ledger.Sources = append(ledger.Sources, source.path)
		err := readFailureRecords(source, func(entry FailureEntry) {
			ledger.Entries = append(ledger.Entries, entry)
		}, nil)
		readErrors = append(readErrors, err)
	}
	sort.SliceStable(ledger.Entries, func(i, j int) bool {
		return ledger.Entries[i].RecordedAt.After(ledger.Entries[j].RecordedAt)
	})
	return ledger, errors.Join(readErrors...)
}

// SalvageDigests returns the newest digests retained in the local failure
// log or ledger checkout, up to limit. It reads the checkout as it stands,
// including digests which could not be published to the forge.
func (reader *StateReader) SalvageDigests(limit int) ([]SalvageDigest, error) {
	cfg, err := LoadServiceConfig(reader.root)
	if err != nil {
		return nil, err
	}
	var digests []SalvageDigest
	var readErrors []error
	for _, source := range failureRecordSources(cfg) {
		err := readFailureRecords(source, nil, func(digest SalvageDigest) {
			i := sort.Search(len(digests), func(i int) bool { return !digests[i].RecordedAt.After(digest.RecordedAt) })
			if i >= limit {
				return
			}
			if len(digests) < limit {
				digests = append(digests, SalvageDigest{})
			}
			copy(digests[i+1:], digests[i:])
			digests[i] = digest
		})
		readErrors = append(readErrors, err)
	}
	return digests, errors.Join(readErrors...)
}

type failureRecordSource struct {
	path        string
	mayBeAbsent bool
}

func failureRecordSources(cfg ServiceConfig) []failureRecordSource {
	var sources []failureRecordSource
	if cfg.Runs.FailureLog != "" {
		sources = append(sources, failureRecordSource{path: filepath.Clean(cfg.Runs.FailureLog), mayBeAbsent: true})
	}
	if cfg.Runs.FailuresRepo != "" {
		path := filepath.Join(cfg.Runs.FailuresRepo, "FAILURES.md")
		source := failureRecordSource{path: path}
		if len(sources) != 0 && sources[0].path == path {
			sources[0] = source
		} else {
			sources = append(sources, source)
		}
	}
	return sources
}

func readFailureRecords(source failureRecordSource, entry func(FailureEntry), digest func(SalvageDigest)) error {
	path := source.path
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if source.mayBeAbsent && errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open failure records %s: %w", path, err)
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return fmt.Errorf("inspect failure records %s: %w", path, err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("failure records %s are not a regular file", path)
	}

	var current SalvageDigest
	var evidence strings.Builder
	flush := func() {
		if current.Directory != "" {
			current.Evidence = strings.Trim(evidence.String(), "\n")
			digest(current)
			current = SalvageDigest{}
			evidence.Reset()
		}
	}
	lines := bufio.NewReader(io.LimitReader(file, info.Size()))
	for {
		line, err := lines.ReadString('\n')
		if errors.Is(err, io.EOF) {
			flush()
			return nil
		}
		if err != nil {
			return fmt.Errorf("read failure records %s: %w", path, err)
		}
		record := strings.TrimRight(line, "\r\n")
		switch {
		case strings.HasPrefix(record, "timestamp="):
			flush()
			if fields := failureEntryPattern.FindStringSubmatch(record); entry != nil && fields != nil {
				when, _ := time.Parse(time.RFC3339Nano, fields[1])
				entry(FailureEntry{when, fields[2], fields[3], fields[4], fields[5]})
			}
		case strings.HasPrefix(record, "## "):
			flush()
			if fields := salvageHeadingPattern.FindStringSubmatch(record); digest != nil && fields != nil {
				if when, err := time.Parse(time.RFC3339, fields[1]); err == nil {
					current = SalvageDigest{RecordedAt: when, Directory: fields[2]}
				}
			}
		default:
			if current.Directory != "" && evidence.Len() < salvageDigestBytes {
				// Keep digest indentation in the operator's plain-text view.
				evidence.WriteString(line[:min(len(line), salvageDigestBytes-evidence.Len())])
			}
		}
	}
}
