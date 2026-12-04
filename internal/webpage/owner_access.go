package webpage

import (
	"net/http"
)

// Owner access is the future view for managing per-repository owner access,
// where individual repository owners sign in to see and change only their
// own repositories' settings. Deferred under Later: in the project contract.
var ownerAccessPage = Page{
	Path:        "/access",
	Title:       "Owner access",
	Description: "Scoped web-page access for individual repository owners.",
	NavGroup:    NavConfiguration,
	NavIcon:     "access",
	Later:       true,
	Template:    "owner-access.html",
	Show:        showOwnerAccess,
}

type ownerAccessView struct {
	Heading string
	Summary string
}

func showOwnerAccess(_ *http.Request, _ Readings) (any, error) {
	return ownerAccessView{
		Heading: "Not yet available",
		Summary: "Today the web page uses one operator credential with access to every enrolled repository. Per-owner access is planned so individual repository owners can sign in to view and change settings for their own repositories alone.",
	}, nil
}
