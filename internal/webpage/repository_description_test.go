package webpage

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRepositoryDescriptionPageReadsKeptRecord(t *testing.T) {
	root, read, write := configurationRoot(t)
	servicePath := filepath.Join(root, "service.toml")
	runsDir := filepath.Join(root, "runs")
	service := strings.Replace(fileText(t, servicePath), "/var/lib/minos/runs", runsDir, 1)
	if err := os.WriteFile(servicePath, []byte(service), 0o644); err != nil {
		t.Fatal(err)
	}
	records := filepath.Join(runsDir, ".descriptions")
	if err := os.MkdirAll(records, 0o700); err != nil {
		t.Fatal(err)
	}
	const page = "/repositories/forgejo/bfj/estate/description"
	site, _ := testSite(t, read, write)
	if response := visit(site, page, nil); response.Code != http.StatusSeeOther {
		t.Fatalf("unauthenticated description answered %d", response.Code)
	}
	session := signIn(t, site)
	overview := visit(site, "/", session)
	assertMonitoringPage(t, overview.Code, overview.Body.String())
	assertMarkup(t, overview.Body.String(), `href="`+page+`"`)
	empty := visit(site, page, session)
	assertMonitoringPage(t, empty.Code, empty.Body.String(), "Repository description is off",
		"Enable repository descriptions in settings so Minos maintains a structural overview of bfj/estate for reviewers.")

	failure := filepath.Join(records, "forgejo%2Fbfj%2Festate.failed")
	if err := os.WriteFile(failure, []byte(`{"commit":"ddeeff","failed_at":"2026-11-27T09:00:00Z"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	failed := visit(site, page, session)
	assertMonitoringPage(t, failed.Code, failed.Body.String(), "Repository description is off",
		"Failed to regenerate the description", "ddeeff")
	assertMarkup(t, failed.Body.String(), `datetime="2026-11-27T09:00:00Z"`)

	path := filepath.Join(records, "forgejo%2Fbfj%2Festate.json")
	record, err := json.Marshal(map[string]string{
		"kind": "minos-repository-description-v1", "commit": "aabbcc", "written_at": "2026-11-27T08:40:00Z",
		"description": "## Components written in C#\n\n### Layout ###\n\n<script>alert('test')</script>\n\n" +
			"`**literal** <b>inline</b>`\n\n```txt\n# **literal** <b>fenced</b>\n```",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, record, 0o600); err != nil {
		t.Fatal(err)
	}
	kept := visit(site, page, session)
	assertMonitoringPage(t, kept.Code, kept.Body.String(), "Description of bfj/estate", "aabbcc",
		"Layout <script>alert('test')</script>", "ddeeff")
	assertMarkup(t, kept.Body.String(),
		"<h3>Components written in C#</h3>", "<h4>Layout</h4>",
		"<code>**literal** &lt;b&gt;inline&lt;/b&gt;</code>",
		"<pre><code># **literal** &lt;b&gt;fenced&lt;/b&gt;</code></pre>",
		`datetime="2026-11-27T08:40:00Z"`, `datetime="2026-11-27T09:00:00Z"`)
	if strings.Contains(visibleText(kept.Body.String()), "## Layout") {
		t.Error("the kept description is shown as Markdown source, not as a heading")
	}
	if strings.Contains(kept.Body.String(), "<script>") {
		t.Fatal("description rendered active HTML")
	}

	if err := os.Remove(failure); err != nil {
		t.Fatal(err)
	}
	recovered := visit(site, page, session)
	assertMonitoringPage(t, recovered.Code, recovered.Body.String(), "aabbcc")
	if strings.Contains(recovered.Body.String(), "Failed to regenerate the description") {
		t.Fatal("the cleared failure is still shown")
	}

	missing := visit(site, "/repositories/forgejo/bfj/unknown/description", session)
	if missing.Code != http.StatusNotFound {
		t.Fatalf("unknown repository answered %d", missing.Code)
	}
}
