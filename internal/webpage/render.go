package webpage

import (
	"bytes"
	"embed"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/shell"
)

// Every page is the one layout around its own template, styled by the embedded
// stylesheets and enhanced by the embedded script: the binary carries
// everything the UI needs and fetches nothing from any external host.
//
//go:embed templates static
var files embed.FS

var failurePage = Page{
	Title:       "This page could not be shown",
	Description: "The service could not complete this request.",
	Template:    "failure.html",
}

// frame is what layout.html receives. Most templates define "content" and
// receive Data directly; templates needing access to Refusal define "page".
type frame struct {
	Title       string
	Description string
	ActiveNav   string
	NavGroups   []navGroup
	Refresh     int
	LiveFailed  bool
	Skeleton    bool
	Later       bool
	// Refusal is why the form just submitted was not acted on.
	Refusal string
	Data    any
	// Auth marks the unauthenticated sign-in layout (no app sidebar/topbar).
	Auth bool
}

// navOverride lets a contextual screen pick which sidebar entry highlights
// based on the record it actually loaded (for example, Run detail lighting
// Live runs for an active run and Recent runs for an archived one).
type navOverride interface {
	ActiveNavKey() string
}

type navGroup struct {
	Label   string
	Entries []navigationEntry
}

type navigationEntry struct {
	Path     string
	Key      string
	Title    string
	Icon     string
	Skeleton bool
	Later    bool
}

// repoWorkspace is passed to templates/partials/repo-header.html so every
// per-repository screen shares one header and tab bar.
type repoWorkspace struct {
	Repository shell.RepoConfig
	ActiveTab  string // "findings", "description", "walkthroughs", "settings"
	Subtitle   string
}

func (ws repoWorkspace) BasePath() string {
	return "/repositories/" + url.PathEscape(ws.Repository.Forge) + "/" + url.PathEscape(ws.Repository.Owner) + "/" + url.PathEscape(ws.Repository.Repo)
}

// parseView panics on a template that does not parse, which is at start-up
// and in any test that builds the site, never in front of the operator.
func parseView(name string) *template.Template {
	return template.Must(template.New("layout.html").Funcs(template.FuncMap{
		"ago":          ago,
		"duration":     duration,
		"shortSHA":     shortSHA,
		"pct":          pct,
		"lower":        strings.ToLower,
		"join":         strings.Join,
		"outcomeTone":  outcomeTone,
		"stageTone":    stageTone,
		"runDetailURL": runDetailURL,
		"repoBasePath": repoBasePath,
		"markdown":     renderMarkdown,
		"add":          func(a, b int) int { return a + b },
		"seq":          seq,
	}).ParseFS(files,
		"templates/layout.html",
		"templates/partials/*.html",
		"templates/"+name,
	))
}

// render writes a whole page or, when its template fails, a plain error:
// the template runs into a buffer first, so no half page is ever sent.
func (site *site) render(w http.ResponseWriter, status int, page Page, data any, refusal string) {
	activeNav := page.activeNavKey()
	if override, ok := data.(navOverride); ok {
		if key := override.ActiveNavKey(); key != "" {
			activeNav = key
		}
	}
	shown := frame{
		Title:       page.Title,
		Description: page.Description,
		ActiveNav:   activeNav,
		Refresh:     int(page.Refresh / time.Second),
		LiveFailed:  page.Template == failurePage.Template && page.Refresh > 0,
		Skeleton:    page.Skeleton,
		Later:       page.Later,
		Refusal:     refusal,
		Data:        data,
		Auth:        page.Template == signInPage.Template,
	}
	// Sign-in is the one page shown to a visitor who is not signed in, and
	// it names no other page.
	if !shown.Auth {
		shown.NavGroups = site.navGroups
	}
	var body bytes.Buffer
	if err := site.views[page.Template].Execute(&body, shown); err != nil {
		log.Printf("web page: render %s: %v", page.Template, err)
		http.Error(w, "this page could not be rendered; the service log says why", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body.Bytes())
}

// ago shows a moment as how long ago it was, with the moment itself a hover
// away. It takes a time.Time or the RFC 3339 text the service's records
// carry; a moment that is missing or unreadable shows as a dash.
func ago(moment any) template.HTML {
	var when time.Time
	switch moment := moment.(type) {
	case time.Time:
		when = moment
	case string:
		when, _ = time.Parse(time.RFC3339, moment)
		if when.IsZero() {
			when, _ = time.Parse(time.RFC3339Nano, moment)
		}
	}
	if when.IsZero() {
		return "—"
	}
	elapsed := time.Since(when)
	phrase := "just now"
	switch {
	case elapsed < 0:
		phrase = "in " + roughly(-elapsed)
	case elapsed >= time.Minute:
		phrase = roughly(elapsed) + " ago"
	}
	return template.HTML(fmt.Sprintf(`<time datetime="%s" title="%s">%s</time>`,
		when.UTC().Format(time.RFC3339), when.UTC().Format("2 January 2006, 15:04 UTC"), phrase))
}

func roughly(elapsed time.Duration) string {
	for _, unit := range []struct {
		span time.Duration
		name string
	}{{24 * time.Hour, "day"}, {time.Hour, "hour"}, {time.Minute, "minute"}} {
		if count := int(elapsed / unit.span); count > 1 {
			return fmt.Sprintf("%d %ss", count, unit.name)
		} else if count == 1 {
			return "1 " + unit.name
		}
	}
	return "a moment"
}

// duration shows how long something took: "42s", "3m 20s", "1h 04m".
func duration(elapsed time.Duration) string {
	elapsed = elapsed.Round(time.Second)
	hours, minutes, seconds := int(elapsed/time.Hour), int(elapsed/time.Minute)%60, int(elapsed/time.Second)%60
	switch {
	case hours > 0:
		return fmt.Sprintf("%dh %02dm", hours, minutes)
	case minutes > 0:
		return fmt.Sprintf("%dm %02ds", minutes, seconds)
	default:
		return fmt.Sprintf("%ds", seconds)
	}
}

func shortSHA(sha string) string {
	if len(sha) > 7 {
		return sha[:7]
	}
	return sha
}

func pct(part, total int) int {
	if total <= 0 || part <= 0 {
		return 0
	}
	if part >= total {
		return 100
	}
	return (part * 100) / total
}

func outcomeTone(outcome string) string {
	switch strings.ToLower(strings.TrimSpace(outcome)) {
	case "clean", "approved", "passed":
		return "clean"
	case "changes requested", "changes-requested", "changes need attention", "attention", "partial":
		return "warning"
	case "failed", "incomplete", "non-clean", "error":
		return "danger"
	case "superseded", "continued in another run", "continuation", "running", "active":
		return "info"
	default:
		return "neutral"
	}
}

func stageTone(state string) string {
	switch strings.ToLower(strings.TrimSpace(state)) {
	case "running", "active", "in-progress", "inspecting", "reviewing":
		return "active"
	case "passed", "completed", "complete", "done", "clean", "ok":
		return "clean"
	case "failed", "error", "timed-out", "incomplete":
		return "danger"
	case "queued", "waiting", "pending", "starting":
		return "warning"
	default:
		return "neutral"
	}
}

func runDetailURL(id string) string {
	id = strings.TrimSpace(id)
	if id == "" {
		return "/runs/inspect"
	}
	return "/runs/" + url.PathEscape(id)
}

func repoBasePath(forge, owner, repo string) string {
	return "/repositories/" + url.PathEscape(forge) + "/" + url.PathEscape(owner) + "/" + url.PathEscape(repo)
}

func seq(n int) []int {
	out := make([]int, n)
	for i := range out {
		out[i] = i
	}
	return out
}
