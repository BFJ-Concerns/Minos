package webpage

import (
	"context"
	"flag"
	"fmt"
	"html"
	"html/template"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

const (
	previewPath       = "/__preview"
	previewCredential = "minos-preview"
)

var servePreview = flag.Bool("preview", false, "serve the operator page with sample data until interrupted")

func TestServeOperatorPreview(t *testing.T) {
	if !*servePreview {
		t.Skip("pass -preview to serve the operator page")
	}
	handler := operatorPreview(t)
	server := httptest.NewUnstartedServer(handler)
	server.Config.ReadHeaderTimeout = 5 * time.Second
	server.Start()
	defer server.Close()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	fmt.Printf("\nOperator page preview: %s%s\nSign-in credential: %s\n", server.URL, previewPath, previewCredential)
	<-ctx.Done()
}

func TestOperatorPreviewChangesReadingsWithinTheSameSession(t *testing.T) {
	handler := operatorPreview(t)
	login := submit(handler, "/sign-in", url.Values{"credential": {previewCredential}}, nil)
	cookies := login.Result().Cookies()
	if login.Code != http.StatusSeeOther || len(cookies) != 1 {
		t.Fatalf("preview sign-in answered %d with %d cookies", login.Code, len(cookies))
	}
	session := cookies[0]
	for _, example := range []struct {
		scenario string
		status   int
		marker   string
	}{
		{"Sample", http.StatusOK, "Review forwarding rules"},
		{"Progressed", http.StatusOK, "Classify the verdict"},
		{"Unavailable", http.StatusInternalServerError, "preview: live status could not be read"},
		{"Empty", http.StatusOK, "No runs are active"},
		{"Sample", http.StatusOK, "Review forwarding rules"},
	} {
		set := submit(handler, previewPath, url.Values{"scenario": {example.scenario}}, nil)
		if set.Code != http.StatusSeeOther || set.Header().Get("Location") != previewPath {
			t.Fatalf("switch to %s answered %d and redirected to %q", example.scenario, set.Code, set.Header().Get("Location"))
		}
		live := visit(handler, "/live", session)
		if live.Code != example.status || !strings.Contains(live.Body.String(), example.marker) {
			t.Errorf("%s live page answered %d, want %d and %q", example.scenario, live.Code, example.status, example.marker)
		}
	}
}

// Every screen renders in every scenario of the preview, so a template that
// names a field a screen no longer has fails here, and the preview's
// samples cannot go stale as the screens change.
func TestPreviewOverviewNamesTheUnavailableReadings(t *testing.T) {
	handler := operatorPreview(t)
	login := submit(handler, "/sign-in", url.Values{"credential": {previewCredential}}, nil)
	session := login.Result().Cookies()[0]
	set := submit(handler, previewPath, url.Values{"scenario": {"Unavailable"}}, nil)
	if set.Code != http.StatusSeeOther {
		t.Fatalf("switching the preview to Unavailable returned %d", set.Code)
	}
	response := visit(handler, "/", session)
	assertMonitoringPage(t, response.Code, response.Body.String(),
		"Needs attention (3)", "Live status could not be read", "preview: live status could not be read",
		"Sweep record could not be read", "preview: sweep record is unreadable",
		"Recent run records could not be read", "preview: archive host did not respond")
}

func TestEveryPreviewScreenRendersInEveryScenario(t *testing.T) {
	handler := operatorPreview(t)
	login := submit(handler, "/sign-in", url.Values{"credential": {previewCredential}}, nil)
	session := login.Result().Cookies()[0]
	for _, scenario := range []string{"Sample", "Empty", "Crowded", "Progressed", "Unavailable"} {
		set := submit(handler, previewPath, url.Values{"scenario": {scenario}}, nil)
		if set.Code != http.StatusSeeOther || set.Header().Get("Location") != previewPath {
			t.Fatalf("switch to %s answered %d and redirected to %q", scenario, set.Code, set.Header().Get("Location"))
		}
		controls := visit(handler, previewPath, nil).Body.String()
		if !strings.Contains(controls, `value="`+scenario+`" disabled>`) {
			t.Fatalf("%s is not the active preview scenario", scenario)
		}
		links := regexp.MustCompile(`<a href="([^"]+)" target="_blank"`).FindAllStringSubmatch(controls, -1)
		if len(links) < 10 {
			t.Fatalf("%s lists only %d screens", scenario, len(links))
		}
		for _, link := range links {
			path := html.UnescapeString(link[1])
			visitor, frame := session, `id="main-content"`
			if path == "/sign-in" {
				visitor, frame = nil, `name="credential"`
			}
			status, diagnostic := http.StatusOK, ""
			if path == "/repositories/forgejo/harbour-works/unknown/settings" {
				status, diagnostic = http.StatusNotFound, "repository is not enrolled"
			} else if scenario == "Unavailable" {
				switch {
				case path == "/live", strings.HasPrefix(path, "/runs/"):
					status, diagnostic = http.StatusInternalServerError, "preview: live status could not be read"
				case path == "/queue":
					status, diagnostic = http.StatusInternalServerError, "preview: sweep record is unreadable"
				case path == "/recent", path == "/timings":
					status, diagnostic = http.StatusInternalServerError, "preview: archive host did not respond"
				case strings.HasSuffix(path, "/findings"):
					status, diagnostic = http.StatusInternalServerError, "preview: forge did not list pull requests"
				case strings.HasPrefix(path, "/repositories/") && strings.HasSuffix(path, "/walkthroughs"):
					status, diagnostic = http.StatusInternalServerError, "preview: kept walkthrough is unreadable"
				}
			}
			response := visit(handler, path, visitor)
			body := response.Body.String()
			if response.Code != status || !strings.Contains(body, frame) ||
				(diagnostic != "" && !strings.Contains(visibleText(body), diagnostic)) {
				t.Errorf("%s %s answered %d, want %d and %q in the page frame:\n%s",
					scenario, path, response.Code, status, diagnostic, visibleText(body))
			}
		}
	}
}

type previewScenario struct {
	Label, Description string
	handler            http.Handler
	links              []previewLink
}

type previewLink struct{ Title, Path string }

func operatorPreview(t *testing.T) http.Handler {
	t.Helper()
	dir := t.TempDir()
	credentialFile := filepath.Join(dir, "credential")
	previewFile(t, credentialFile, previewCredential+"\n")

	now := time.Now().UTC().Truncate(time.Second)
	sample := newPreviewData(t, now, "parcel-router", 4)
	crowded := newPreviewData(t, now, previewLongRepo, 125)
	sampleRoot := previewConfig(t, filepath.Join(dir, "sample"), sample.repo, 2)
	emptyRoot := previewConfig(t, filepath.Join(dir, "empty"), "", 0)
	crowdedRoot := previewConfig(t, filepath.Join(dir, "crowded"), crowded.repo, 24)

	scenario := func(label, description, root string, data previewData) previewScenario {
		return previewScenario{
			Label: label, Description: description,
			handler: newSite(credentialFile, data.readings(root), SettingsAt(root), pages),
			links:   previewLinks(data),
		}
	}
	scenarios := []previewScenario{
		scenario("Sample", "Live and archived reviews, queue decisions, findings and settings.", sampleRoot, sample),
		scenario("Empty", "No enrolled repositories or run records.", emptyRoot, previewData{now: now}),
		scenario("Crowded", "Long repository names and configuration paths, with paginated archives and findings.", crowdedRoot, crowded),
		scenario("Progressed", "The sample live run has moved from review to classification, and nothing waits for a slot.", sampleRoot, sample.progressed()),
		scenario("Unavailable", "Failed status, sweep, archive and ledger readings, plus an unreadable description.", sampleRoot, sample.unavailable()),
	}

	// Choose a site at the start of each request so every reading used to
	// render it belongs to the same scenario, even when tabs act concurrently.
	var current atomic.Int32
	controls := http.NewServeMux()
	controls.HandleFunc("GET "+previewPath, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		index := int(current.Load())
		if err := previewControls.Execute(w, struct {
			Scenarios  []previewScenario
			Current    int
			Links      []previewLink
			Credential string
		}{scenarios, index, scenarios[index].links, previewCredential}); err != nil {
			t.Logf("render preview controls: %v", err)
		}
	})
	controls.HandleFunc("POST "+previewPath, func(w http.ResponseWriter, r *http.Request) {
		for i, scenario := range scenarios {
			if r.PostFormValue("scenario") == scenario.Label {
				current.Store(int32(i))
				http.Redirect(w, r, previewPath, http.StatusSeeOther)
				return
			}
		}
		http.Error(w, "Unknown preview scenario", http.StatusBadRequest)
	})
	mux := http.NewServeMux()
	mux.Handle(previewPath, guarded(http.NewCrossOriginProtection().Handler(controls)))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		scenarios[current.Load()].handler.ServeHTTP(w, r)
	})
	return mux
}

func previewLinks(data previewData) []previewLink {
	links := []previewLink{{"Sign in", "/sign-in"}, {"Failure screen", "/repositories/forgejo/harbour-works/unknown/settings"}}
	for _, page := range pages {
		path := strings.TrimSuffix(page.Path, "{$}")
		switch {
		case strings.Contains(path, "{id}"):
			if len(data.status.Runs) == 0 {
				links = append(links, previewLink{"Missing run detail", "/runs/missing-preview-run"})
			} else {
				links = append(links, previewLink{"Live run detail", "/runs/" + data.status.Runs[0].Unit})
			}
			if len(data.runs) > 0 {
				links = append(links, previewLink{"Archived run detail", "/runs/" + data.runs[0].Archive})
			}
		case strings.Contains(path, "{repo}"):
			if data.repo != "" {
				path = strings.NewReplacer("{forge}", "forgejo", "{owner}", previewOwner, "{repo}", data.repo).Replace(path)
				title := page.Title
				if page.Path == repositoryWalkthroughsPage.Path {
					title = "Repository walkthroughs"
				}
				links = append(links, previewLink{title, path})
			}
		default:
			links = append(links, previewLink{page.Title, path})
		}
	}
	return links
}

var previewControls = template.Must(template.New("preview").Parse(`<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Minos operator page preview</title>
<link rel="icon" href="/static/favicon.svg">
</head>
<body>
<main>
<h1>Minos operator page preview</h1>
<p>Sign in with <code>{{.Credential}}</code>. Each screen link opens a new tab.</p>
<h2>Sample data</h2>
<p>Switching the scenario changes what every open preview tab reads on its next refresh.</p>
<form method="post">
<ul>
{{range $i, $scenario := .Scenarios}}
<li>
<button name="scenario" value="{{$scenario.Label}}" {{if eq $i $.Current}}disabled{{end}}>{{$scenario.Label}}</button>
{{if eq $i $.Current}}(current){{end}}
{{$scenario.Description}}
</li>
{{end}}
</ul>
</form>
<h2>Screens</h2>
<ul>
{{range .Links}}<li><a href="{{.Path}}" target="_blank" rel="noopener">{{.Title}}</a></li>{{end}}
</ul>
</main>
</body>
</html>
`))
