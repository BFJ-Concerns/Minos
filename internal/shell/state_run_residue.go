package shell

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type RunResidue struct {
	Directory      string
	PullRequest    string
	ArchivePending bool
	FailureChecked bool
}

// RunResidue reports the directories a salvage pass could pick up, using
// the sweep's liveness and handoff rules without taking the admission lock
// or changing run state. The reading can age as soon as a sweep starts.
func (reader *StateReader) RunResidue(ctx context.Context) ([]RunResidue, error) {
	cfg, err := LoadServiceConfig(reader.root)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(cfg.Runs.Dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read runs directory: %w", err)
	}
	active, err := activeRunUnits(ctx)
	if err != nil {
		return nil, err
	}
	preserved := validHandoffRunDirs(cfg, nil)
	var residue []RunResidue
	var readErrors []error
	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() || !strings.HasPrefix(name, "minos-run-") {
			continue
		}
		dir := filepath.Join(cfg.Runs.Dir, name)
		pending, pendingErr := residueMarker(dir, archivePendingFile)
		checked, checkedErr := residueMarker(dir, salvageRecordedFile)
		if err := errors.Join(pendingErr, checkedErr); err != nil {
			readErrors = append(readErrors, err)
			continue
		}
		dead, err := unownedRunDirectory(dir, name, active, preserved)
		if err != nil {
			readErrors = append(readErrors, err)
			continue
		}
		if !dead {
			continue
		}
		if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			readErrors = append(readErrors, err)
			continue
		}
		record := RunResidue{Directory: name, ArchivePending: pending, FailureChecked: checked}
		if owner, repo, pr := archivePullRequest(cfg, dir); validPullRequestIdentity(owner, repo, pr) {
			record.PullRequest = owner + "/" + repo + " #" + pr
		}
		residue = append(residue, record)
	}
	return residue, errors.Join(readErrors...)
}

func residueMarker(dir, marker string) (bool, error) {
	path := filepath.Join(dir, marker)
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		return err == nil, err
	}
	return false, nil
}
