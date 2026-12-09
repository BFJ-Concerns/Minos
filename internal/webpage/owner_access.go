package webpage

import (
	"errors"
	"net/http"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// Owner access is the future view for managing per-repository owner access,
// where individual repository owners sign in to see and change only their
// own repositories' settings. Deferred under Later: in the project contract.
//
// While the capability is not yet built, the screen renders the full layout
// of the finished operator workflow — who has access, which repositories each
// owner is scoped to, and the grant/withdraw controls — with every control
// disabled and plainly marked as an inactive preview.
var ownerAccessPage = Page{
	Path:     "/access",
	Title:    "Owner access",
	NavGroup: NavConfiguration,
	NavIcon:  "access",
	Later:    true,
	Template: "owner-access.html",
	Show:     showOwnerAccess,
}

type ownerAccessExample struct {
	Owner      string
	Repository string
}

type ownerAccessView struct {
	TotalRepos int
	RepoPicker []shell.RepoConfig
	ExtraRepos int
	Rejected   []error
}

func (ownerAccessView) Examples() []ownerAccessExample {
	return []ownerAccessExample{
		{Owner: "river", Repository: "example/parcel-router"},
		{Owner: "marta", Repository: "example/warehouse-connector"},
	}
}

func showOwnerAccess(_ *http.Request, read Readings) (any, error) {
	_, repos, err := read.Configuration()
	view := ownerAccessView{TotalRepos: len(repos)}
	if err != nil {
		var partial *shell.RepositoryConfigurationErrors
		if !errors.As(err, &partial) {
			return nil, err
		}
		view.Rejected = partial.Files
	}

	const maxPicker = 6
	limit := min(len(repos), maxPicker)
	view.RepoPicker = repos[:limit]
	view.ExtraRepos = len(repos) - limit
	return view, nil
}
