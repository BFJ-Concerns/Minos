package webpage

import (
	"net/http"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

const salvageDigestLimit = 20

var salvagePage = Page{
	Path:     "/salvage",
	Title:    "Crash salvage",
	NavGroup: NavReliability,
	NavIcon:  "salvage",
	Template: "salvage.html",
	Show:     showSalvage,
}

type salvageView struct {
	Residue      []shell.RunResidue
	Digests      []shell.SalvageDigest
	RetryCount   int
	DigestLimit  int
	ResidueError error
	DigestError  error
}

func showSalvage(r *http.Request, read Readings) (any, error) {
	residue, residueErr := read.RunResidue(r.Context())
	digests, digestErr := read.SalvageDigests(salvageDigestLimit)
	view := salvageView{
		Residue: residue, Digests: digests, DigestLimit: salvageDigestLimit,
		ResidueError: residueErr, DigestError: digestErr,
	}
	for _, run := range residue {
		if run.ArchivePending {
			view.RetryCount++
		}
	}
	return view, nil
}
