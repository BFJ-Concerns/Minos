package webpage

import (
	"fmt"
	"net/http"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

var repositoryDescriptionPage = Page{
	Path:        "/repositories/{forge}/{owner}/{repo}/description",
	Title:       "Repository description",
	Description: "Maintained architectural summary handed to reviewers beside guidance sources.",
	NavKey:      "/repositories",
	Template:    "repository-description.html",
	Show:        showRepositoryDescription,
}

type repositoryDescriptionView struct {
	Workspace   repoWorkspace
	Repository  shell.RepoConfig
	Description *shell.RepositoryDescription
	Failure     *shell.DescriptionFailure
	ReadError   string
}

func showRepositoryDescription(r *http.Request, read Readings) (any, error) {
	repo, err := resolvedRepository(r, read)
	if err != nil {
		return nil, err
	}
	description, failure, readErr := read.RepositoryDescription(repo)
	view := repositoryDescriptionView{
		Workspace: repoWorkspace{
			Repository: repo,
			ActiveTab:  "description",
			Subtitle:   "Maintained from the default branch whenever it moves and handed to reviewers as context.",
		},
		Repository:  repo,
		Description: description,
		Failure:     failure,
	}
	if readErr != nil {
		view.ReadError = readErr.Error()
	}
	return view, nil
}

// resolvedRepository loads the repository's effective configuration (including
// inherited service-wide settings such as description.enabled) when available,
// falling back to its enrolment identity alone if full configuration cannot load.
func resolvedRepository(r *http.Request, read Readings) (shell.RepoConfig, error) {
	forgeName := r.PathValue("forge")
	owner := r.PathValue("owner")
	name := r.PathValue("repo")
	if read.Configuration != nil {
		if _, repos, err := read.Configuration(); err == nil {
			for _, repo := range repos {
				if repo.Forge == forgeName && repo.Owner == owner && repo.Repo == name {
					return repo, nil
				}
			}
			return shell.RepoConfig{}, fmt.Errorf("repository is not enrolled: %w", ErrNotFound)
		}
	}
	repo, err := enrolledRepository(r, read)
	if err != nil {
		return shell.RepoConfig{}, err
	}
	if read.RepositorySettings != nil {
		if states, sErr := read.RepositorySettings(repo); sErr == nil {
			if state, ok := shell.FindSetting(states, "description.enabled"); ok {
				if enabled, ok := state.Value.(bool); ok {
					repo.Description.Enabled = enabled
				}
			}
		}
	}
	return repo, nil
}
