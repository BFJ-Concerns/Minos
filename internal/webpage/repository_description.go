package webpage

import (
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
}

func showRepositoryDescription(r *http.Request, read Readings) (any, error) {
	repo, err := enrolledRepository(r, read)
	if err != nil {
		return nil, err
	}
	description, failure, err := read.RepositoryDescription(repo)
	if err != nil {
		return nil, err
	}
	return repositoryDescriptionView{
		Workspace: repoWorkspace{
			Repository: repo,
			ActiveTab:  "description",
			Subtitle:   "Maintained from the default branch whenever it moves and handed to reviewers as context.",
		},
		Repository:  repo,
		Description: description,
		Failure:     failure,
	}, nil
}
