package webpage

import (
	"fmt"
	"net/http"
	"net/url"
	"strconv"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

const archivePageSize = 100

var archivesPage = Page{
	Path:        "/archives",
	Title:       "Archives",
	Description: "Compressed terminal run bundles and archive retries.",
	NavGroup:    NavHistory,
	NavIcon:     "archives",
	Template:    "archives.html",
	Show:        showArchives,
}

type archiveBundleView struct {
	shell.ArchiveBundle
	RunView archivedRunView
	Size    string
}

type archivesView struct {
	shell.ArchiveInventory
	Rows           []archiveBundleView
	Footprint      string
	Pending        int
	Older          string
	Paged          bool
	InventoryError error
	ResidueError   error
}

func showArchives(r *http.Request, read Readings) (any, error) {
	before := r.URL.Query().Get("before")
	inventory, inventoryErr := read.ArchiveInventory(r.Context(), before, archivePageSize+1)
	var older string
	if len(inventory.Bundles) > archivePageSize {
		inventory.Bundles = inventory.Bundles[:archivePageSize]
		older = "/archives?" + url.Values{"before": {inventory.Bundles[archivePageSize-1].Name}}.Encode()
	}
	residue, residueErr := read.RunResidue(r.Context())
	view := archivesView{
		ArchiveInventory: inventory, Older: older, Paged: before != "",
		InventoryError: inventoryErr, ResidueError: residueErr,
	}
	var bytes int64
	for _, bundle := range inventory.Bundles {
		run := describeArchivedRun(bundle.Run)
		view.Rows = append(view.Rows, archiveBundleView{bundle, run, archiveBytes(bundle.SizeBytes)})
		bytes += bundle.SizeBytes
	}
	view.Footprint = archiveBytes(bytes)
	for _, run := range residue {
		if run.ArchivePending {
			view.Pending++
		}
	}
	return view, nil
}

func archiveBytes(bytes int64) string {
	const kib = 1024
	switch {
	case bytes >= kib*kib*kib:
		return fmt.Sprintf("%.1f GiB", float64(bytes)/(kib*kib*kib))
	case bytes >= kib*kib:
		return fmt.Sprintf("%.1f MiB", float64(bytes)/(kib*kib))
	case bytes >= kib:
		return fmt.Sprintf("%.1f KiB", float64(bytes)/kib)
	default:
		return strconv.FormatInt(bytes, 10) + " B"
	}
}
