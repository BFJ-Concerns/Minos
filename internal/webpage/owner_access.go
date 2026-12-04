package webpage

import (
	"net/http"
)

// Owner access is the future view for managing per-repository owner access,
// where individual repository owners sign in to see and change only their
// own repositories' settings. Deferred under Later: in the project contract.
//
// Skeleton: deferred under Later: in the contract; waits on multi-principal
// authentication and per-repository access scopes in the service.
var ownerAccessPage = Page{
	Path:        "/access",
	Title:       "Owner access",
	Description: "Scoped web-page access for individual repository owners.",
	NavGroup:    NavConfiguration,
	NavIcon:     "access",
	Skeleton:    true,
	Later:       true,
	Template:    "owner-access.html",
	Show:        showOwnerAccess,
}

type ownerAccessView struct {
	Notice skeletonNotice
}

func showOwnerAccess(_ *http.Request, _ Readings) (any, error) {
	return ownerAccessView{
		Notice: skeletonNotice{
			Title:     "Repository owner access is planned for later",
			Summary:   "The contract defers individual repository-owner access under Later: — today the web page uses one operator credential with full access. Once built, this screen will manage per-owner credentials scoped strictly to their own repositories.",
			WaitingOn: "multi-principal authentication and per-repository access scopes in the service (contract: Later)",
			Later:     true,
		},
	}, nil
}
