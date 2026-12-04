package shell

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/forge"
)

// walkthroughRecordKind is the kind workflows/walkthrough.mjs gives the
// record it keeps (RECORD_KIND there).
const walkthroughRecordKind = "minos-walkthrough-v1"

// WalkthroughRecord is the walkthrough a run kept for a pull request, in the
// shape workflows/walkthrough.mjs writes it: the overview of target...head,
// the groups of what changed with the files each touched, the sequence
// diagrams traced through the code, the range the review of the head read
// (ReviewBase is the target for a whole review, an earlier head for an
// increment) and the models that wrote it.
type WalkthroughRecord struct {
	Kind       string               `json:"kind"`
	Head       string               `json:"head"`
	Target     string               `json:"target"`
	ReviewBase string               `json:"reviewBase"`
	Overview   string               `json:"overview"`
	Groups     []WalkthroughGroup   `json:"groups"`
	Diagrams   []WalkthroughDiagram `json:"diagrams"`
	Models     struct {
		Walkthrough string `json:"walkthrough"`
		Diagrams    string `json:"diagrams"`
	} `json:"models"`
}

// WalkthroughGroup is one part of what changed and the files it touched.
type WalkthroughGroup struct {
	Title   string   `json:"title"`
	Summary string   `json:"summary"`
	Files   []string `json:"files"`
}

// WalkthroughDiagram is a sequence diagram as data: its participants and
// the steps between them, a reply being a step that answers an earlier one.
type WalkthroughDiagram struct {
	Title        string            `json:"title"`
	Participants []string          `json:"participants"`
	Steps        []WalkthroughStep `json:"steps"`
}

// WalkthroughStep is one message passed between two participants.
type WalkthroughStep struct {
	From    string `json:"from"`
	To      string `json:"to"`
	Message string `json:"message"`
	Reply   bool   `json:"reply"`
}

// KeptWalkthrough is the walkthrough kept for one pull request, when its
// file was last written, and Problem, set in place of Record when the file
// is there but cannot be read as a walkthrough.
type KeptWalkthrough struct {
	PullRequest int64
	KeptAt      time.Time
	Record      WalkthroughRecord
	Problem     string
}

// Walkthroughs reads the walkthrough kept for each pull request of one
// enrolled repository, the newest first. A repository with walkthrough.enabled
// off keeps none, and a pull request's record goes when the pull request
// does, so what comes back is the last walkthrough published for each pull
// request the service still holds records of.
func (reader *StateReader) Walkthroughs(repo RepoConfig) ([]KeptWalkthrough, error) {
	cfg, err := LoadServiceConfig(reader.root)
	if err != nil {
		return nil, err
	}
	return readWalkthroughs(cfg, repo)
}

func readWalkthroughs(cfg ServiceConfig, repo RepoConfig) ([]KeptWalkthrough, error) {
	dir := walkthroughRecordDir(cfg)
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read kept walkthroughs: %w", err)
	}
	prefix := reviewedChangePrefix(repo.Forge, forge.Repository{Owner: repo.Owner, Name: repo.Repo})
	var kept []KeptWalkthrough
	for _, entry := range entries {
		// A name is the prefix, the number and ".json"; the run's
		// ".json.partial" is a write in progress and never read.
		number, ok := strings.CutSuffix(strings.TrimPrefix(entry.Name(), prefix), ".json")
		if entry.IsDir() || !ok || !strings.HasPrefix(entry.Name(), prefix) {
			continue
		}
		pullRequest, err := strconv.ParseInt(number, 10, 64)
		if err != nil || pullRequest <= 0 || strconv.FormatInt(pullRequest, 10) != number {
			continue
		}
		kept = append(kept, readKeptWalkthrough(filepath.Join(dir, entry.Name()), pullRequest))
	}
	sort.SliceStable(kept, func(i, j int) bool {
		if !kept[i].KeptAt.Equal(kept[j].KeptAt) {
			return kept[i].KeptAt.After(kept[j].KeptAt)
		}
		return kept[i].PullRequest > kept[j].PullRequest
	})
	return kept, nil
}

func readKeptWalkthrough(path string, pullRequest int64) KeptWalkthrough {
	kept := KeptWalkthrough{PullRequest: pullRequest}
	if info, err := os.Stat(path); err == nil {
		kept.KeptAt = info.ModTime().UTC()
	}
	content, err := os.ReadFile(path)
	if err != nil {
		kept.Problem = fmt.Sprintf("the kept walkthrough could not be read: %v", err)
		return kept
	}
	var record WalkthroughRecord
	switch err := json.Unmarshal(content, &record); {
	case err != nil:
		kept.Problem = fmt.Sprintf("the kept walkthrough is not valid JSON: %v", err)
	case record.Kind != walkthroughRecordKind:
		kept.Problem = fmt.Sprintf("the kept file is not a %s record", walkthroughRecordKind)
	default:
		kept.Record = record
	}
	return kept
}
