package webpage

import (
	"html"
	"regexp"
	"strings"
	"testing"
)

// These helpers read a rendered page as its operator does, by the words it
// shows and the table columns they sit under, so a test states what the page
// tells the operator without fixing the markup that lays it out.

var (
	hiddenContent = regexp.MustCompile(`(?is)<(script|style|svg)\b.*?</(script|style|svg)>`)
	anyTag        = regexp.MustCompile(`(?s)<[^>]*>`)
	tableCell     = regexp.MustCompile(`(?is)<(td|th)\b[^>]*>(.*?)</(?:td|th)>`)
	quotedValue   = regexp.MustCompile(`="[^"]*"`)
)

// visibleText is the text a reader of the fragment sees, with the whitespace
// between words collapsed to single spaces.
func visibleText(fragment string) string {
	fragment = hiddenContent.ReplaceAllString(fragment, " ")
	fragment = anyTag.ReplaceAllString(fragment, " ")
	return strings.Join(strings.Fields(html.UnescapeString(fragment)), " ")
}

// enclosing returns the innermost element named tag that holds the first
// occurrence of marker, from its opening tag to its closing one. Elements of
// that name are not expected to nest.
func enclosing(t *testing.T, body, marker, tag string) string {
	t.Helper()
	at := strings.Index(body, marker)
	if at < 0 {
		t.Fatalf("the page shows no %q:\n%s", marker, body)
	}
	opening := regexp.MustCompile(`(?i)<` + tag + `[\s>]`)
	starts := opening.FindAllStringIndex(body[:at], -1)
	if len(starts) == 0 {
		t.Fatalf("%q sits in no <%s>:\n%s", marker, tag, body)
	}
	start := starts[len(starts)-1][0]
	end := strings.Index(body[at:], "</"+tag+">")
	if end < 0 {
		t.Fatalf("the <%s> holding %q is never closed:\n%s", tag, marker, body)
	}
	return body[start : at+end+len("</"+tag+">")]
}

// tableRow reads the table row holding marker as its operator does: each
// cell's visible text under the heading of its column.
func tableRow(t *testing.T, body, marker string) map[string]string {
	t.Helper()
	table := enclosing(t, body, marker, "table")
	head, _, found := strings.Cut(table, "</thead>")
	if !found {
		t.Fatalf("the table holding %q has no column headings:\n%s", marker, table)
	}
	headings := cellTexts(head)
	cells := cellTexts(enclosing(t, table, marker, "tr"))
	if len(cells) != len(headings) {
		t.Fatalf("the row holding %q has %d cells under %d headings %q: %q", marker, len(cells), len(headings), headings, cells)
	}
	row := make(map[string]string, len(cells))
	for i, heading := range headings {
		row[heading] = cells[i]
	}
	return row
}

func cellTexts(fragment string) []string {
	var texts []string
	for _, cell := range tableCell.FindAllStringSubmatch(fragment, -1) {
		texts = append(texts, visibleText(cell[2]))
	}
	return texts
}

// currentPage is the label of the navigation link marked as the page shown.
func currentPage(t *testing.T, body string) string {
	t.Helper()
	return visibleText(enclosing(t, body, `aria-current="page"`, "a"))
}

// hasAttribute reports whether an element's opening tag, given from any point
// inside it, carries the named attribute.
func hasAttribute(element, name string) bool {
	tag, _, _ := strings.Cut(element, ">")
	for _, field := range strings.Fields(quotedValue.ReplaceAllString(tag, "")) {
		if field == name {
			return true
		}
	}
	return false
}
