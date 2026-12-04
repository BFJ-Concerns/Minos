// Package webpage is the web page the service serves its operator: every
// screen of it, the one sign-in in front of them, the shared app shell,
// design tokens, components, motion and progressive-enhancement script.
//
// The page shows state the service already keeps and writes settings to the
// configuration the deployer edits by hand. It imports the service and the
// service does not import it: nothing a review does waits on, reads or
// depends on anything here.
//
// A screen is a Page: one Go file declaring it, one template under
// templates/, and one line in pages. A Page reads through the Readings it is
// handed and writes through the Settings, and reaches for nothing else, so
// its test hands it both and needs no systemd, forge or archive host.
// overview.go is the example to copy.
package webpage

import (
	"errors"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// NavGroup places a screen in one of the sidebar's sections.
type NavGroup string

const (
	NavMonitor       NavGroup = "Monitor"
	NavHistory       NavGroup = "History & Insights"
	NavReliability   NavGroup = "Reliability"
	NavConfiguration NavGroup = "Configuration"
)

var navGroupOrder = []NavGroup{
	NavMonitor,
	NavHistory,
	NavReliability,
	NavConfiguration,
}

// A Page is one screen of the web page.
type Page struct {
	// Path is where the page is served, as a ServeMux pattern without its
	// method: "/queue", "/repositories/{forge}/{owner}/{repo}/findings". The
	// overview holds "/{$}". The listener's own routes (/hooks/, /status,
	// /runs/recent) are taken.
	Path string
	// Title names the page in the browser tab, header and navigation.
	Title string
	// NavGroup places the screen in the sidebar when non-empty. Contextual
	// screens reached from another screen (repository sub-views, run detail)
	// leave NavGroup empty and set NavKey to highlight their parent section.
	NavGroup NavGroup
	// NavIcon selects an icon from templates/partials/icons.html.
	NavIcon string
	// NavKey identifies which sidebar entry highlights while this page is
	// shown. Defaults to Path when empty.
	NavKey string
	// Later marks a screen whose capability is deferred under Later: in the
	// project contract.
	Later bool
	// Template is the page's file under templates/. The layout passes Show's
	// value to "content". A template can define "page" to receive the full
	// frame, including the value in Data and any form error in Refusal.
	Template string
	// Refresh, when set, keeps a live screen current at that interval via
	// background DOM swap (with a <noscript> meta-refresh fallback).
	Refresh time.Duration
	// Show gathers what the page shows for one request.
	Show func(r *http.Request, read Readings) (any, error)
	// Change is set by a page with a form and carries out a submitted one.
	// It returns the path to show next, which the browser is redirected to
	// so that reloading it repeats nothing. A Refused error shows the page
	// again, by Show with the submitted form still on the request, and its
	// message alongside it.
	Change func(r *http.Request, read Readings, write Settings) (next string, err error)
}

func (page Page) activeNavKey() string {
	if page.NavKey != "" {
		return page.NavKey
	}
	return strings.TrimSuffix(page.Path, "{$}")
}

// pages lists every screen of the operator interface. Sidebar items appear
// in the order listed within their NavGroup.
var pages = []Page{
	// Monitor
	overviewPage,
	livePage,
	queuePage,
	repositoriesPage,
	// History & Insights
	recentPage,
	walkthroughsPage,
	archivesPage,
	timingsPage,
	// Reliability
	failuresPage,
	salvagePage,
	// Configuration
	serviceSettingsPage,
	ownerAccessPage,
	// Contextual screens (reached from repositories, live runs, recent runs, archives)
	runDetailPage,
	findingsPage,
	repositoryDescriptionPage,
	repositoryWalkthroughsPage,
	repositorySettingsPage,
}

// ErrNotFound, wrapped by a Show or Change, answers 404: the path names a
// repository or a run that is not there.
var ErrNotFound = errors.New("not found")

// Refused is why a submitted change was not made, in words for the operator:
// a value the form cannot take, or the configuration loader's own refusal.
type Refused string

func (refusal Refused) Error() string { return string(refusal) }

// Routes mounts the page at the root of the receiver's listener when the
// deployment names an operator credential, and nothing otherwise. The
// listener's own routes are more specific patterns and keep their paths.
func Routes(mux *http.ServeMux, cfg shell.ServiceConfig, state *shell.StateReader) {
	if cfg.Listener.PageCredentialFile == "" {
		return
	}
	mux.Handle("/", newSite(cfg.Listener.PageCredentialFile, readingsFrom(state), SettingsAt(cfg.Root), pages))
}

type site struct {
	credentialFile string
	read           Readings
	write          Settings
	views          map[string]*template.Template
	navGroups      []navGroup
	keys           sessionKeys
	attempts       attemptThrottle
	// now is the clock the sign-in throttle reads.
	now     func() time.Time
	handler http.Handler
}

func (site *site) ServeHTTP(w http.ResponseWriter, r *http.Request) { site.handler.ServeHTTP(w, r) }

// newSite serves pages behind the credential held in credentialFile.
func newSite(credentialFile string, read Readings, write Settings, pages []Page) *site {
	site := &site{credentialFile: credentialFile, read: read, write: write, views: map[string]*template.Template{}, now: time.Now}
	mux := http.NewServeMux()
	mux.Handle("GET /static/", http.FileServerFS(files))
	mux.HandleFunc("GET /sign-in", site.showSignIn)
	mux.HandleFunc("POST /sign-in", site.signIn)
	mux.HandleFunc("POST /sign-out", site.signOut)

	grouped := map[NavGroup][]navigationEntry{}
	for _, page := range append([]Page{signInPage, failurePage}, pages...) {
		site.views[page.Template] = parseView(page.Template)
		if page.Show == nil {
			continue
		}
		if page.NavGroup != "" {
			path := strings.TrimSuffix(page.Path, "{$}")
			grouped[page.NavGroup] = append(grouped[page.NavGroup], navigationEntry{
				Path:  path,
				Key:   page.activeNavKey(),
				Title: page.Title,
				Icon:  page.NavIcon,
				Later: page.Later,
			})
		}
		mux.Handle("GET "+page.Path, site.signedIn(site.show(page)))
		if page.Change != nil {
			mux.Handle("POST "+page.Path, site.signedIn(site.change(page)))
		}
	}
	// Any other address is answered with the page's own failure screen, in
	// its frame, once the visitor is signed in.
	mux.Handle("/", site.signedIn(http.HandlerFunc(site.unknownAddress)))
	for _, group := range navGroupOrder {
		if entries := grouped[group]; len(entries) > 0 {
			site.navGroups = append(site.navGroups, navGroup{Label: string(group), Entries: entries})
		}
	}
	// A form posted from another site is refused before it reaches a page,
	// so a form needs no token and a page cannot forget one.
	site.handler = guarded(http.NewCrossOriginProtection().Handler(mux))
	return site
}

// guarded sets what every response of the page carries: a strict same-origin
// content policy that fetches nothing from any external host, allows only
// embedded stylesheets, scripts and images, and frames the page nowhere,
// plus a size bound on posted forms.
func guarded(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := w.Header()
		header.Set("Content-Security-Policy", "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
		header.Set("X-Content-Type-Options", "nosniff")
		header.Set("Referrer-Policy", "same-origin")
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		next.ServeHTTP(w, r)
	})
}

func (site *site) show(page Page) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, err := page.Show(r, site.read)
		if err != nil {
			site.fail(w, r, page, err)
			return
		}
		site.render(w, http.StatusOK, page, data, "")
	})
}

func (site *site) change(page Page) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next, err := page.Change(r, site.read, site.write)
		var refusal Refused
		switch {
		case errors.As(err, &refusal):
			data, err := page.Show(r, site.read)
			if err != nil {
				site.fail(w, r, page, err)
				return
			}
			site.render(w, http.StatusUnprocessableEntity, page, data, string(refusal))
		case err != nil:
			site.fail(w, r, page, err)
		default:
			http.Redirect(w, r, next, http.StatusSeeOther)
		}
	})
}

type failureView struct {
	PageTitle  string
	Status     int
	IsNotFound bool
	// UnknownAddress marks a path no screen is served at, as against a
	// screen that could not find the record it names.
	UnknownAddress bool
	IsOverview     bool
	IsSettings     bool
	IsConfigErr    bool
	LiveRetry      bool
	RetrySec       int
	RequestPath    string
	Detail         string
}

// fail shows a signed-in operator why a page could not be shown, in the
// error's own words: a configuration file that will not load says which key.
// It keeps the failing screen's title, navigation highlight and live retry
// interval (for non-404 failures) so a live screen keeps retrying in place.
func (site *site) fail(w http.ResponseWriter, r *http.Request, page Page, err error) {
	status := http.StatusInternalServerError
	if errors.Is(err, ErrNotFound) {
		status = http.StatusNotFound
	} else {
		log.Printf("web page %s: %v", r.URL.Path, err)
	}
	lowerErr := strings.ToLower(err.Error())
	isConfigErr := strings.Contains(lowerErr, "toml") ||
		strings.Contains(lowerErr, "config") ||
		strings.Contains(lowerErr, "setting") ||
		strings.Contains(lowerErr, "repos/")

	unknownAddress := page.Path == "" && status == http.StatusNotFound
	failed := failurePage
	if page.Title != "" {
		failed.Title = page.Title
	} else if unknownAddress {
		failed.Title = "No screen at this address"
	}
	failed.NavKey = page.activeNavKey()
	liveRetry := page.Refresh > 0 && status != http.StatusNotFound
	if liveRetry {
		failed.Refresh = page.Refresh
	}
	view := failureView{
		PageTitle:      page.Title,
		Status:         status,
		IsNotFound:     status == http.StatusNotFound,
		UnknownAddress: unknownAddress,
		IsOverview:     page.Path == "/{$}",
		IsSettings:     page.Path == "/settings" || strings.HasSuffix(page.Path, "/settings"),
		IsConfigErr:    isConfigErr,
		LiveRetry:      liveRetry,
		RetrySec:       int(page.Refresh / time.Second),
		RequestPath:    r.URL.RequestURI(),
		Detail:         err.Error(),
	}
	site.render(w, status, failed, view, "")
}

// unknownAddress answers a path no screen is served at.
func (site *site) unknownAddress(w http.ResponseWriter, r *http.Request) {
	site.fail(w, r, Page{}, fmt.Errorf("no screen is served at %s: %w", r.URL.Path, ErrNotFound))
}
