package webpage

import (
	"net/http"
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

type ownerAccessGrant struct {
	Owner        string
	Role         string
	Repositories []string
	Scope        string
	Credential   string
}

type ownerAccessRepoOption struct {
	Name    string
	Forge   string
	Checked bool
}

type ownerAccessView struct {
	TotalRepos int
	Grants     []ownerAccessGrant
	RepoPicker []ownerAccessRepoOption
	ExtraRepos int
}

func showOwnerAccess(_ *http.Request, read Readings) (any, error) {
	var enrolled []ownerAccessRepoOption
	if read.Configuration != nil {
		if _, repos, err := read.Configuration(); err == nil {
			for _, repo := range repos {
				enrolled = append(enrolled, ownerAccessRepoOption{
					Name:  repo.Owner + "/" + repo.Repo,
					Forge: repo.Forge,
				})
			}
		}
	}

	view := ownerAccessView{TotalRepos: len(enrolled)}

	// Ground illustrative rows in the deployment's enrolled repositories when
	// present, falling back to plain example names when none are enrolled yet.
	firstRepo := "harbour-works/parcel-router"
	secondRepo := "harbour-works/warehouse-connector-01"
	if len(enrolled) >= 1 {
		firstRepo = enrolled[0].Name
	}
	if len(enrolled) >= 2 {
		secondRepo = enrolled[1].Name
	}

	secondGrantRepos := []string{secondRepo}
	if len(enrolled) == 1 {
		secondGrantRepos = []string{firstRepo}
	}

	view.Grants = []ownerAccessGrant{
		{
			Owner:        "river",
			Role:         "Repository owner",
			Repositories: []string{firstRepo},
			Scope:        "Repository settings",
			Credential:   "Scoped token · example",
		},
		{
			Owner:        "marta",
			Role:         "Repository owner",
			Repositories: secondGrantRepos,
			Scope:        "Repository settings",
			Credential:   "Scoped token · example",
		},
	}

	if len(enrolled) > 0 {
		const maxPicker = 6
		limit := min(len(enrolled), maxPicker)
		view.RepoPicker = make([]ownerAccessRepoOption, limit)
		copy(view.RepoPicker, enrolled[:limit])
		view.RepoPicker[0].Checked = true
		if len(enrolled) > maxPicker {
			view.ExtraRepos = len(enrolled) - maxPicker
		}
	} else {
		view.RepoPicker = []ownerAccessRepoOption{
			{Name: firstRepo, Forge: "example", Checked: true},
			{Name: secondRepo, Forge: "example"},
		}
	}

	return view, nil
}
