package webpage

import (
	"errors"
	"net/http"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// The repositories directory lists every enrolled repository with its
// effective review profile, enabled extras, description status and direct
// links into its findings, description, walkthroughs and settings.
var repositoriesPage = Page{
	Path:     "/repositories",
	Title:    "Repositories",
	NavGroup: NavMonitor,
	NavIcon:  "repositories",
	Template: "repositories.html",
	Show:     showRepositories,
}

type repositoriesView struct {
	Repositories []repositoryDirectoryEntry
	ForgeCount   int
	Rejected     []error
}

type repositoryDirectoryEntry struct {
	shell.RepoConfig
	BotLogin              string
	ReviewMode            string
	ReviewDepth           string
	Threshold             string
	FilingKind            string
	DescriptionCommit     string
	DescriptionAt         string
	DescriptionFailed     bool
	DescriptionUnreadable bool
	DescriptionError      string
}

func showRepositories(_ *http.Request, read Readings) (any, error) {
	cfg, repos, err := read.Configuration()
	view := repositoriesView{}
	if err != nil {
		var partial *shell.RepositoryConfigurationErrors
		if !errors.As(err, &partial) {
			return nil, err
		}
		view.Rejected = partial.Files
	}
	forges := map[string]struct{}{}
	for _, repo := range repos {
		forges[repo.Forge] = struct{}{}
		entry := repositoryDirectoryEntry{
			RepoConfig:  repo,
			BotLogin:    cfg.BotLogin(repo.Forge),
			ReviewMode:  choiceLabel("review.mode", defaultString(repo.Review.Mode, "specialist")),
			ReviewDepth: choiceLabel("review.depth", defaultString(repo.Review.Depth, "standard")),
			Threshold:   defaultString(repo.Review.Threshold, "High"),
			FilingKind:  filingKindLabel(defaultString(repo.FilingDestination.Kind, shell.FilingKindPullRequestComment)),
		}
		if read.RepositoryDescription != nil {
			desc, failure, err := read.RepositoryDescription(repo)
			if err != nil {
				entry.DescriptionUnreadable = true
				entry.DescriptionError = err.Error()
			} else {
				if desc != nil {
					entry.DescriptionCommit = desc.Commit
					entry.DescriptionAt = desc.WrittenAt
				}
				if failure != nil {
					entry.DescriptionFailed = true
				}
			}
		}
		view.Repositories = append(view.Repositories, entry)
	}
	view.ForgeCount = len(forges)
	return view, nil
}

func defaultString(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func filingKindLabel(kind string) string {
	switch kind {
	case shell.FilingKindPullRequestComment:
		return "PR comment"
	case shell.FilingKindFile:
		return "Repository file"
	case shell.FilingKindIssue:
		return "Repository issue"
	case shell.FilingKindNone:
		return "None"
	default:
		return kind
	}
}
