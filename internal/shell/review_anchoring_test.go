package shell

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestNewSideIntervalsReadsForgejoHunkGeometry(t *testing.T) {
	diff := []byte(`diff --git a/src/main.go b/src/main.go
--- a/src/main.go
+++ b/src/main.go
@@ -7,3 +7,4 @@
diff --git a/new.txt b/new.txt
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,3 @@
diff --git a/old.txt b/renamed.txt
similarity index 80%
rename from old.txt
rename to renamed.txt
--- a/old.txt
+++ b/renamed.txt
@@ -20 +22 @@
diff --git "a/tab\tname.txt" "b/tab\tname.txt"
--- "a/tab\tname.txt"
+++ "b/tab\tname.txt"
@@ -1 +1 @@
diff --git a/deleted.txt b/deleted.txt
--- a/deleted.txt
+++ /dev/null
@@ -1,2 +0,0 @@
`)

	got := newSideIntervals(diff)
	assertIntervals(t, got["src/main.go"], [][2]int64{{7, 10}})
	assertIntervals(t, got["new.txt"], [][2]int64{{1, 3}})
	assertIntervals(t, got["renamed.txt"], [][2]int64{{22, 22}})
	assertIntervals(t, got["tab\tname.txt"], [][2]int64{{1, 1}})
	if _, exists := got["deleted.txt"]; exists {
		t.Fatalf("deleted file unexpectedly has new-side intervals: %#v", got["deleted.txt"])
	}
}

func TestNewSideIntervalsDistinguishesAddedContentFromHeaders(t *testing.T) {
	workspace := t.TempDir()
	runGit(t, workspace, "init", "-q")
	runGit(t, workspace, "config", "user.name", "Minos Test")
	runGit(t, workspace, "config", "user.email", "minos@example.invalid")

	lines := make([]string, 20)
	for index := range lines {
		lines[index] = "unchanged"
	}
	writeReviewFixtureFile(t, workspace, "src/content.txt", strings.Join(lines, "\n")+"\n")
	runGit(t, workspace, "add", ".")
	runGit(t, workspace, "commit", "-q", "-m", "target")
	target := strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))

	lines = append(lines[:2], append([]string{"++ payload"}, lines[2:]...)...)
	lines[15] = "changed later"
	writeReviewFixtureFile(t, workspace, "src/content.txt", strings.Join(lines, "\n")+"\n")
	runGit(t, workspace, "add", ".")
	runGit(t, workspace, "commit", "-q", "-m", "head")
	head := strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))

	diff, _, err := mergeBaseDiff(t.Context(), workspace, target, head)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(diff), "\n+++ payload\n") {
		t.Fatalf("real diff did not expose the ambiguous content line:\n%s", diff)
	}
	intervals := newSideIntervals(diff)
	if len(intervals["src/content.txt"]) != 2 {
		t.Fatalf("real path intervals = %#v, all intervals = %#v", intervals["src/content.txt"], intervals)
	}
	if _, exists := intervals["payload"]; exists {
		t.Fatalf("added content became a file path: %#v", intervals)
	}
}

// A deleted line that begins "-- " beside an added one that begins "++ "
// reads in the diff as a "--- " line over a "+++ " line, the shape of a
// file's headers. The hunk's counts say both are content, so the file's
// later hunks stay on its own path.
func TestSideIntervalsReadsHeaderShapedContentByTheHunkCounts(t *testing.T) {
	workspace := t.TempDir()
	runGit(t, workspace, "init", "-q")
	runGit(t, workspace, "config", "user.name", "Minos Test")
	runGit(t, workspace, "config", "user.email", "minos@example.invalid")

	lines := make([]string, 30)
	for index := range lines {
		lines[index] = "unchanged " + strconv.Itoa(index+1)
	}
	lines[1] = ""
	lines[2] = "-- a/old comment"
	writeReviewFixtureFile(t, workspace, "src/content.txt", strings.Join(lines, "\n")+"\n")
	runGit(t, workspace, "add", ".")
	runGit(t, workspace, "commit", "-q", "-m", "target")
	target := strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))

	lines[2] = "++ b/new comment"
	lines[24] = "changed later"
	writeReviewFixtureFile(t, workspace, "src/content.txt", strings.Join(lines, "\n")+"\n")
	runGit(t, workspace, "add", ".")
	runGit(t, workspace, "commit", "-q", "-m", "head")
	head := strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))

	diff, _, err := mergeBaseDiff(t.Context(), workspace, target, head)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(diff), "\n--- a/old comment\n+++ b/new comment\n") {
		t.Fatalf("real diff did not put the header-shaped content lines together:\n%s", diff)
	}
	runGit(t, workspace, "config", "diff.suppressBlankEmpty", "true")
	configuredDiff, _, err := mergeBaseDiff(t.Context(), workspace, target, head)
	if err != nil {
		t.Fatal(err)
	}
	if string(configuredDiff) != string(diff) {
		t.Fatalf("Git config changed the anchoring diff:\n%s", configuredDiff)
	}
	diff = configuredDiff
	newSide, oldSide := sideIntervals(diff)
	assertIntervals(t, newSide["src/content.txt"], [][2]int64{{1, 6}, {22, 28}})
	assertIntervals(t, oldSide["src/content.txt"], [][2]int64{{1, 6}, {22, 28}})
	for _, side := range []map[string][][2]int64{newSide, oldSide} {
		if len(side) != 1 {
			t.Fatalf("content became a file path: new side %#v, old side %#v", newSide, oldSide)
		}
	}

	inline, addendum, diagnostic := anchorReviewComments(t.Context(), workspace, target, head, []requestedReviewComment{
		{Path: "src/content.txt", Line: 25, Body: "Later hunk."},
	}, anchoringCapabilities{})
	if diagnostic != "" || len(inline) != 1 || inline[0].NewPosition != 25 || addendum != "" {
		t.Fatalf("a finding in the file's later hunk was not placed: inline=%#v addendum=%q diagnostic=%q", inline, addendum, diagnostic)
	}
}

func TestAnchorReviewCommentsSplitsInlineCommentsAndRendersTruthfulFallback(t *testing.T) {
	workspace, target, head := anchoredReviewRepository(t)
	requested := []requestedReviewComment{
		{Path: "src/code.txt", Line: 10, Body: "Anchored concern."},
		{Path: "src/code.txt", Line: 1, Body: "Untouched concern."},
		{Path: "missing.txt", Line: 4, Body: "Missing-path concern."},
	}

	inline, addendum, diagnostic := anchorReviewComments(
		context.Background(), workspace, target, head, requested, anchoringCapabilities{},
	)
	if diagnostic != "" {
		t.Fatalf("unexpected diagnostic: %s", diagnostic)
	}
	if len(inline) != 1 || inline[0].Path != "src/code.txt" ||
		inline[0].NewPosition != 10 || inline[0].Body != "Anchored concern." {
		t.Fatalf("unexpected inline comments: %#v", inline)
	}
	want := "\n\n---\n\nFindings that could not be anchored inline:\n" +
		"\nThese have no thread to resolve. The pull request's author can reject one with a comment on the pull request that names it by its title or by its path and line.\n" +
		"\n#### `src/code.txt` line 1\n\nUntouched concern.\n" +
		"\n#### `missing.txt` line 4\n\nMissing-path concern.\n"
	if addendum != want {
		t.Fatalf("fallback addendum mismatch\nwant: %q\n got: %q", want, addendum)
	}
}

func TestAnchorReviewCommentsFoldsAllWhenGeometryIsUnavailable(t *testing.T) {
	requested := []requestedReviewComment{{Path: "src/code.txt", Line: 10, Body: "Concern."}}
	inline, addendum, diagnostic := anchorReviewComments(
		context.Background(), "", "target", "head", requested, permissiveAnchoring(),
	)
	if len(inline) != 0 {
		t.Fatalf("unexpected inline comments: %#v", inline)
	}
	if !strings.Contains(addendum, "`src/code.txt` line 10") ||
		!strings.Contains(addendum, "Concern.") ||
		!strings.Contains(addendum, "could not be anchored inline") {
		t.Fatalf("fallback lost author-facing detail: %q", addendum)
	}
	if !strings.Contains(diagnostic, "MINOS_WORKSPACE is not set") {
		t.Fatalf("unexpected diagnostic: %q", diagnostic)
	}
}

func TestAnchorReviewCommentsHandlesAdversarialDiffSurfaces(t *testing.T) {
	workspace, target, head := anchoredReviewRepository(t)
	requested := []requestedReviewComment{
		{Path: "src/code.txt", Line: 10, Body: "inside"},
		{Path: "src/code.txt", Line: 1, Body: "outside"},
		{Path: "new.txt", Line: 2, Body: "new"},
		{Path: "deleted.txt", Line: 1, Body: "deleted", Removed: true, ReviewTarget: target},
		{Path: "binary.dat", Line: 1, Body: "binary"},
		{Path: "untouched.txt", Line: 1, Body: "untouched"},
		{Path: "does-not-exist.txt", Line: 1, Body: "missing"},
	}

	inline, addendum, diagnostic := anchorReviewComments(
		context.Background(), workspace, target, head, requested, anchoringCapabilities{},
	)
	if diagnostic != "" {
		t.Fatalf("unexpected diagnostic: %s", diagnostic)
	}
	if len(inline) != 3 || inline[0].Body != "inside" || inline[1].Body != "new" || inline[2].Body != "deleted" {
		t.Fatalf("unexpected inline split: %#v", inline)
	}
	if inline[2].OldPosition != 1 || inline[2].NewPosition != 0 {
		t.Fatalf("deleted-file finding did not anchor on the deletion side: %#v", inline[2])
	}
	for _, marker := range []string{"outside", "binary", "untouched", "missing"} {
		if !strings.Contains(addendum, marker) {
			t.Fatalf("fallback omitted %q: %q", marker, addendum)
		}
	}

	inline, addendum, diagnostic = anchorReviewComments(
		context.Background(), workspace, head, head, requested[:1], anchoringCapabilities{},
	)
	if diagnostic != "" || len(inline) != 0 || !strings.Contains(addendum, "inside") {
		t.Fatalf("empty diff did not fold the finding: inline=%#v addendum=%q diagnostic=%q", inline, addendum, diagnostic)
	}
}

// A finding outside every hunk is anchorable or not according to what the
// serving adaptation declares, so the same finding lands inline against a
// forge that carries it and folds into the body against one that does not.
func TestAnchorReviewCommentsFollowsTheDeclaredOutOfHunkCapability(t *testing.T) {
	workspace, target, head := anchoredReviewRepository(t)
	requested := []requestedReviewComment{
		{Path: "src/code.txt", Line: 1, Body: "Outside-hunk concern."},
		{Path: "untouched.txt", Line: 1, Body: "Untouched-file concern."},
	}

	inline, addendum, diagnostic := anchorReviewComments(
		context.Background(), workspace, target, head, requested, permissiveAnchoring(),
	)
	if diagnostic != "" {
		t.Fatalf("unexpected diagnostic: %s", diagnostic)
	}
	if len(inline) != 1 || inline[0].Path != "src/code.txt" || inline[0].NewPosition != 1 {
		t.Fatalf("declared capability did not anchor the out-of-hunk finding: %#v", inline)
	}
	if !strings.Contains(addendum, "Untouched-file concern.") {
		t.Fatalf("a finding about an untouched file must still fold: %q", addendum)
	}

	inline, addendum, diagnostic = anchorReviewComments(
		context.Background(), workspace, target, head, requested, anchoringCapabilities{},
	)
	if diagnostic != "" || len(inline) != 0 {
		t.Fatalf("undeclared capability anchored anyway: inline=%#v diagnostic=%q", inline, diagnostic)
	}
	for _, marker := range []string{"Outside-hunk concern.", "Untouched-file concern."} {
		if !strings.Contains(addendum, marker) {
			t.Fatalf("fallback omitted %q: %q", marker, addendum)
		}
	}
}

// A finding about several lines covers them, and says so in the fallback
// prose when it cannot be anchored at all.
func TestAnchorReviewCommentsCarryRangesAndNameThemWhenFolded(t *testing.T) {
	workspace, target, head := anchoredReviewRepository(t)
	inline, addendum, diagnostic := anchorReviewComments(
		context.Background(), workspace, target, head, []requestedReviewComment{
			{Path: "src/code.txt", Line: 10, EndLine: 12, Body: "Range concern."},
			{Path: "untouched.txt", Line: 3, EndLine: 5, Body: "Folded range concern."},
		}, anchoringCapabilities{},
	)
	if diagnostic != "" {
		t.Fatalf("unexpected diagnostic: %s", diagnostic)
	}
	if len(inline) != 1 || inline[0].NewPosition != 10 || inline[0].ExtraLinesCount != 2 {
		t.Fatalf("range finding did not cover its lines: %#v", inline)
	}
	if !strings.Contains(addendum, "`untouched.txt` lines 3-5") {
		t.Fatalf("folded range did not name its lines: %q", addendum)
	}
}

// The deployed adaptation is the declaration's own consumer: what
// scripts/adaptations/forgejo ships decides how far Minos anchors against it.
func TestReadAnchoringCapabilitiesReadsTheShippedDeclaration(t *testing.T) {
	declared := readAnchoringCapabilities(filepath.Join("..", "..", "scripts", "adaptations", "forgejo"))
	if !declared.ReviewComments.OutOfHunkAnchoring {
		t.Fatal("the Forgejo adaptation no longer declares out-of-hunk anchoring")
	}
	if readAnchoringCapabilities(t.TempDir()).ReviewComments.OutOfHunkAnchoring {
		t.Fatal("an adaptation declaring nothing was read as permissive")
	}
}

func TestReadRequestedCommentsAcceptsRangesAndRejectsInvertedOnes(t *testing.T) {
	directory := t.TempDir()
	valid := filepath.Join(directory, "range.json")
	if err := os.WriteFile(valid, []byte(`[{"path":"src/code.txt","body":"Concern.","line":10,"end_line":12}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	comments, err := readRequestedComments(valid)
	if err != nil {
		t.Fatal(err)
	}
	if len(comments) != 1 || comments[0].EndLine != 12 || comments[0].extraLines() != 2 {
		t.Fatalf("range comment = %#v", comments)
	}

	inverted := filepath.Join(directory, "inverted.json")
	if err := os.WriteFile(inverted, []byte(`[{"path":"src/code.txt","body":"Concern.","line":10,"end_line":4}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readRequestedComments(inverted); err == nil || !strings.Contains(err.Error(), "end line") {
		t.Fatalf("inverted range was not rejected: %v", err)
	}
}

func permissiveAnchoring() anchoringCapabilities {
	var capabilities anchoringCapabilities
	capabilities.ReviewComments.OutOfHunkAnchoring = true
	return capabilities
}

func TestReadRequestedCommentsRejectsLegacyWireShape(t *testing.T) {
	path := filepath.Join(t.TempDir(), "comments.json")
	if err := os.WriteFile(path, []byte(`[{"path":"src/code.txt","body":"Concern.","new_position":10}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readRequestedComments(path); err == nil || !strings.Contains(err.Error(), "unknown field") {
		t.Fatalf("legacy shape was not rejected: %v", err)
	}
}

func anchoredReviewRepository(t *testing.T) (workspace, target, head string) {
	t.Helper()
	workspace = t.TempDir()
	runGit(t, workspace, "init", "-q")
	runGit(t, workspace, "config", "user.name", "Minos Test")
	runGit(t, workspace, "config", "user.email", "minos@example.invalid")

	if err := os.MkdirAll(filepath.Join(workspace, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	lines := make([]string, 20)
	for index := range lines {
		lines[index] = "unchanged"
	}
	writeReviewFixtureFile(t, workspace, "src/code.txt", strings.Join(lines, "\n")+"\n")
	writeReviewFixtureFile(t, workspace, "deleted.txt", "deleted\n")
	writeReviewFixtureFile(t, workspace, "untouched.txt", "untouched\n")
	if err := os.WriteFile(filepath.Join(workspace, "binary.dat"), []byte{0, 1, 2, 3}, 0o600); err != nil {
		t.Fatal(err)
	}
	runGit(t, workspace, "add", ".")
	runGit(t, workspace, "commit", "-q", "-m", "target")
	target = strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))

	lines[9] = "changed"
	writeReviewFixtureFile(t, workspace, "src/code.txt", strings.Join(lines, "\n")+"\n")
	writeReviewFixtureFile(t, workspace, "new.txt", "one\ntwo\nthree\n")
	if err := os.Remove(filepath.Join(workspace, "deleted.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workspace, "binary.dat"), []byte{0, 1, 9, 3}, 0o600); err != nil {
		t.Fatal(err)
	}
	runGit(t, workspace, "add", "-A")
	runGit(t, workspace, "commit", "-q", "-m", "head")
	head = strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))
	return workspace, target, head
}

func writeReviewFixtureFile(t *testing.T, root, path, contents string) {
	t.Helper()
	fullPath := filepath.Join(root, path)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
}

func assertIntervals(t *testing.T, got, want [][2]int64) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("interval count mismatch: got %#v want %#v", got, want)
	}
	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("interval mismatch: got %#v want %#v", got, want)
		}
	}
}

// A finding about code the change removed cites the line as the reviewed
// range's merge base numbered it. Each lands on the old side of the pull
// request's diff at that line, whichever range the review read, and never
// on the head line that happens to share its number.
func TestAnchorReviewCommentsPlaceRemovedLinesByTheRangeTheReviewRead(t *testing.T) {
	workspace := t.TempDir()
	runGit(t, workspace, "init", "-q")
	runGit(t, workspace, "config", "user.name", "Minos Test")
	runGit(t, workspace, "config", "user.email", "minos@example.invalid")
	numbered := func(prefix string, count int) []string {
		lines := make([]string, count)
		for index := range lines {
			lines[index] = prefix + strconv.Itoa(index+1)
		}
		return lines
	}
	commit := func(lines []string, message string) string {
		writeReviewFixtureFile(t, workspace, "src/code.txt", strings.Join(lines, "\n")+"\n")
		runGit(t, workspace, "add", "-A")
		runGit(t, workspace, "commit", "-q", "-m", message)
		return strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))
	}

	base := numbered("base ", 20)
	target := commit(base, "target")

	// The earlier head puts three lines on top and one of its own after
	// base line 6, so base line 15 is its line 19 and its own line is 10.
	earlier := append(append(append([]string{"top 1", "top 2", "top 3"}, base[:6]...), "earlier only"), base[6:]...)
	earlierHead := commit(earlier, "earlier head")

	// The head removes base line 15 and the earlier head's own line, and
	// rewrites the line that is now its 19th.
	var headLines []string
	for _, line := range earlier {
		if line != "base 15" && line != "earlier only" {
			headLines = append(headLines, line)
		}
	}
	headLines[18] = "rewritten"
	head := commit(headLines, "head")

	inline, addendum, diagnostic := anchorReviewComments(
		context.Background(), workspace, target, head, []requestedReviewComment{
			{Path: "src/code.txt", Line: 15, Body: "Full review: removed check.", Removed: true, ReviewTarget: target},
			{Path: "src/code.txt", Line: 19, Body: "Increment: removed check.", Removed: true, ReviewTarget: earlierHead},
			{Path: "src/code.txt", Line: 10, Body: "Increment: removed line the target never had.", Removed: true, ReviewTarget: earlierHead},
		}, permissiveAnchoring(),
	)
	if diagnostic != "" {
		t.Fatalf("unexpected diagnostic: %s", diagnostic)
	}
	if len(inline) != 2 {
		t.Fatalf("inline = %#v, addendum = %q", inline, addendum)
	}
	for _, comment := range inline {
		if comment.Path != "src/code.txt" || comment.OldPosition != 15 || comment.NewPosition != 0 {
			t.Fatalf("removed line was not placed on base line 15's old side: %#v", comment)
		}
	}
	if !strings.Contains(addendum, "Increment: removed line the target never had.") ||
		!strings.Contains(addendum, "removed line 10, numbered as at "+earlierHead[:12]) {
		t.Fatalf("a removed line the pull request's base never had did not fold with its place: %q", addendum)
	}

	// A finding not marked removed is about the head's line 12, which lies
	// outside every new-side hunk. Base line 12 lies inside the old side of
	// the hunk that removed base line 15, shares its number and must not
	// take it.
	inline, addendum, diagnostic = anchorReviewComments(
		context.Background(), workspace, target, head, []requestedReviewComment{
			{Path: "src/code.txt", Line: 12, Body: "Head line outside the hunks."},
		}, anchoringCapabilities{},
	)
	if diagnostic != "" || len(inline) != 0 || !strings.Contains(addendum, "`src/code.txt` line 12\n") {
		t.Fatalf("a head-line finding landed on a removed line: inline=%#v addendum=%q diagnostic=%q", inline, addendum, diagnostic)
	}
}

func TestAnchorReviewCommentsRequiresEveryCitedLineToBeRemoved(t *testing.T) {
	workspace := t.TempDir()
	runGit(t, workspace, "init", "-q")
	runGit(t, workspace, "config", "user.name", "Minos Test")
	runGit(t, workspace, "config", "user.email", "minos@example.invalid")
	const path = "src/code sample.txt"
	commit := func(lines []string, message string) string {
		writeReviewFixtureFile(t, workspace, path, strings.Join(lines, "\n")+"\n")
		runGit(t, workspace, "add", "-A")
		runGit(t, workspace, "commit", "-q", "-m", message)
		return strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))
	}

	var baseLines, earlierLines, headLines []string
	for line := 1; line <= 30; line++ {
		value := "base " + strconv.Itoa(line)
		baseLines = append(baseLines, value)
		earlierLines = append(earlierLines, value)
		if line == 5 || line == 12 {
			earlierLines = append(earlierLines, "earlier insertion after "+value)
		}
		switch line {
		case 5, 6, 8, 10, 11, 16, 18:
		default:
			headLines = append(headLines, value)
		}
	}
	target := commit(baseLines, "target")
	earlier := commit(earlierLines, "earlier head")
	head := commit(headLines, "head")

	requested := []requestedReviewComment{
		{Path: path, Line: 11, EndLine: 12, Body: "Shifted range.", Removed: true, ReviewTarget: earlier},
		{Path: path, Line: 9, Body: "Between nearby changes.", Removed: true, ReviewTarget: earlier},
		{Path: path, Line: 5, EndLine: 7, Body: "Contains an earlier insertion.", Removed: true, ReviewTarget: earlier},
		{Path: path, Line: 10, EndLine: 12, Body: "Extends past a removal.", Removed: true, ReviewTarget: target},
		{Path: path, Line: 16, EndLine: 18, Body: "Spans an unchanged line.", Removed: true, ReviewTarget: target},
		{Path: path, Line: 9, Body: "Unchanged context.", Removed: true, ReviewTarget: target},
	}
	check := func(t *testing.T) {
		t.Helper()
		inline, addendum, diagnostic := anchorReviewComments(t.Context(), workspace, target, head, requested, permissiveAnchoring())
		if diagnostic != "" || len(inline) != 2 {
			t.Fatalf("inline = %#v, addendum = %q, diagnostic = %q", inline, addendum, diagnostic)
		}
		for index, want := range []struct{ line, extra int64 }{{10, 1}, {8, 0}} {
			got := inline[index]
			if got.Path != path || got.Body != requested[index].Body ||
				got.NewPosition != 0 || got.OldPosition != want.line || got.ExtraLinesCount != want.extra {
				t.Errorf("inline[%d] = %#v, want old position %d and %d extra lines", index, got, want.line, want.extra)
			}
		}
		for _, comment := range requested[2:] {
			if !strings.Contains(addendum, comment.Body) {
				t.Errorf("folded findings omitted %q: %s", comment.Body, addendum)
			}
		}
		if !strings.Contains(addendum, "removed lines 5-7, numbered as at "+earlier[:12]) {
			t.Errorf("folded range lost its original coordinates: %s", addendum)
		}
	}
	t.Run("defaults", check)
	t.Run("configured diff", func(t *testing.T) {
		runGit(t, workspace, "config", "diff.interHunkContext", "10")
		runGit(t, workspace, "config", "diff.noprefix", "true")
		runGit(t, workspace, "config", "diff.algorithm", "histogram")
		check(t)
	})
}

// A removed line is numbered at the merge base of its review's target and
// the head. Once the target has moved on since the branch left it, that
// base is not the target, and a folded finding names the base, where an
// author opening the commit finds the line at its number.
func TestFoldedRemovedLineNamesTheCommitItIsNumberedIn(t *testing.T) {
	workspace := t.TempDir()
	runGit(t, workspace, "init", "-q", "-b", "main")
	runGit(t, workspace, "config", "user.name", "Minos Test")
	runGit(t, workspace, "config", "user.email", "minos@example.invalid")
	commit := func(content, message string) string {
		writeReviewFixtureFile(t, workspace, "src/code.txt", content)
		runGit(t, workspace, "add", "-A")
		runGit(t, workspace, "commit", "-q", "-m", message)
		return strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))
	}
	base := commit("one\ntwo\nthree\n", "base")
	runGit(t, workspace, "checkout", "-q", "-b", "change")
	head := commit("one\nthree\n", "head")
	runGit(t, workspace, "checkout", "-q", "main")
	writeReviewFixtureFile(t, workspace, "other.txt", "moved on\n")
	runGit(t, workspace, "add", "-A")
	runGit(t, workspace, "commit", "-q", "-m", "target moves on")
	target := strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))

	_, addendum, diagnostic := anchorReviewComments(
		context.Background(), workspace, target, head, []requestedReviewComment{
			{Path: "src/code.txt", Line: 9, Body: "Removed line past the hunks.", Removed: true, ReviewTarget: target},
		}, permissiveAnchoring(),
	)
	if diagnostic != "" {
		t.Fatalf("unexpected diagnostic: %s", diagnostic)
	}
	if !strings.Contains(addendum, "removed line 9, numbered as at "+base[:12]+"\n") {
		t.Fatalf("folded heading did not name the merge base %s: %q", base[:12], addendum)
	}

	_, addendum, _ = anchorReviewComments(
		context.Background(), "", target, head, []requestedReviewComment{
			{Path: "src/code.txt", Line: 2, Body: "Removed line.", Removed: true, ReviewTarget: target},
		}, permissiveAnchoring(),
	)
	if !strings.Contains(addendum, "removed line 2, numbered as at the merge base of "+target[:12]+" and the head\n") {
		t.Fatalf("a heading with no workspace to resolve the base did not say how the line is numbered: %q", addendum)
	}
}

// A removed line Git cannot number folds, and the review's diagnostic
// gives Git's reason, which the run's report carries.
func TestFoldedRemovedLineReportsWhyGitCouldNotNumberIt(t *testing.T) {
	workspace, target, head := anchoredReviewRepository(t)
	missing := strings.Repeat("5", 40)
	_, addendum, diagnostic := anchorReviewComments(t.Context(), workspace, target, head, []requestedReviewComment{
		{Path: "deleted.txt", Line: 1, Body: "Unnumbered removal.", Removed: true, ReviewTarget: missing},
		{Path: "deleted.txt", Line: 1, Body: "Numbered removal.", Removed: true, ReviewTarget: target},
	}, permissiveAnchoring())
	if !strings.Contains(addendum, "Unnumbered removal.") ||
		!strings.Contains(addendum, "removed line 1, numbered as at the merge base of "+missing[:12]+" and the head") {
		t.Fatalf("the unnumbered removal did not fold with its place: %q", addendum)
	}
	if !strings.Contains(diagnostic, "folded the finding at removed deleted.txt:1: number its line at the merge base of "+missing[:12]+" and the head: ") ||
		strings.Count(diagnostic, "folded the finding") != 1 {
		t.Fatalf("diagnostic = %q, want Git's reason for the one fold it caused", diagnostic)
	}
}

// A pull request's target that moved on apart from the branch is not its
// merge base. A removed range from a review of the whole pull request and
// one from a review of an increment are both numbered at a commit of the
// branch's history, and each is carried to the merge base and placed
// inline there, never at the target tip's numbering.
func TestAnchorReviewCommentsPlaceRemovedRangesWhereTheTargetMovedOn(t *testing.T) {
	workspace := t.TempDir()
	runGit(t, workspace, "init", "-q", "-b", "main")
	runGit(t, workspace, "config", "user.name", "Minos Test")
	runGit(t, workspace, "config", "user.email", "minos@example.invalid")
	const path = "src/code.txt"
	commit := func(lines []string, message string) string {
		writeReviewFixtureFile(t, workspace, path, strings.Join(lines, "\n")+"\n")
		runGit(t, workspace, "add", "-A")
		runGit(t, workspace, "commit", "-q", "-m", message)
		return strings.TrimSpace(gitOutput(t, workspace, "rev-parse", "HEAD"))
	}
	var baseLines []string
	for line := 1; line <= 30; line++ {
		baseLines = append(baseLines, "base "+strconv.Itoa(line))
	}
	base := commit(baseLines, "base")

	// The branch's earlier head puts two lines on top, so base lines 10-12
	// are its lines 12-14; the head then removes them.
	runGit(t, workspace, "checkout", "-q", "-b", "change")
	earlierLines := append([]string{"top 1", "top 2"}, baseLines...)
	earlier := commit(earlierLines, "earlier head")
	headLines := append(append([]string{}, earlierLines[:11]...), earlierLines[14:]...)
	head := commit(headLines, "head")

	// The target moves on with five lines on top of the same file, so its
	// tip numbers base line 10 as 15.
	runGit(t, workspace, "checkout", "-q", "main")
	target := commit(append([]string{"main 1", "main 2", "main 3", "main 4", "main 5"}, baseLines...), "target moves on")
	if pullBase := strings.TrimSpace(gitOutput(t, workspace, "merge-base", target, head)); pullBase != base || pullBase == target {
		t.Fatalf("fixture merge base = %s, want the branch point %s apart from the target %s", pullBase, base, target)
	}

	requested := []requestedReviewComment{
		{Path: path, Line: 10, EndLine: 12, Body: "Whole pull request: removed range.", Removed: true, ReviewTarget: target},
		{Path: path, Line: 12, EndLine: 14, Body: "Increment: removed range.", Removed: true, ReviewTarget: earlier},
		{Path: path, Line: 15, EndLine: 17, Body: "Numbered as the target tip would number it.", Removed: true, ReviewTarget: target},
	}
	inline, addendum, diagnostic := anchorReviewComments(t.Context(), workspace, target, head, requested, permissiveAnchoring())
	if diagnostic != "" || len(inline) != 2 {
		t.Fatalf("inline = %#v, addendum = %q, diagnostic = %q", inline, addendum, diagnostic)
	}
	for index, got := range inline {
		if got.Path != path || got.Body != requested[index].Body || got.NewPosition != 0 || got.OldPosition != 10 || got.ExtraLinesCount != 2 {
			t.Errorf("inline[%d] = %#v, want base lines 10-12 on the old side", index, got)
		}
	}
	if !strings.Contains(addendum, "Numbered as the target tip would number it.") ||
		!strings.Contains(addendum, "removed lines 15-17, numbered as at "+base[:12]) {
		t.Errorf("a range numbered as at the target tip did not fold with the commit that numbers it: %q", addendum)
	}
}

func TestCarryRangeFollowsRenamesAndRefusesChangedLines(t *testing.T) {
	diff := []byte(`diff --git a/old.txt b/new.txt
similarity index 90%
rename from old.txt
rename to new.txt
--- a/old.txt
+++ b/new.txt
@@ -3,2 +3,0 @@
--- a/old.txt
-+++ b/new.txt
@@ -10,0 +9,4 @@
+one
+two
+three
+four
diff --git a/moved.txt b/elsewhere.txt
similarity index 100%
rename from moved.txt
rename to elsewhere.txt
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-gone
`)
	cases := []struct {
		path     string
		line     int64
		end      int64
		wantPath string
		wantLine int64
		placed   bool
	}{
		{"old.txt", 2, 2, "new.txt", 2, true},
		{"old.txt", 3, 3, "", 0, false},
		{"old.txt", 10, 10, "new.txt", 8, true},
		{"old.txt", 11, 11, "new.txt", 13, true},
		{"old.txt", 2, 5, "", 0, false},
		{"old.txt", 9, 11, "", 0, false},
		{"old.txt", 9, 10, "new.txt", 7, true},
		{"moved.txt", 7, 7, "elsewhere.txt", 7, true},
		{"gone.txt", 1, 1, "", 0, false},
		{"untouched.txt", 5, 5, "untouched.txt", 5, true},
	}
	for _, tc := range cases {
		path, line, placed := carryRange(diff, tc.path, tc.line, tc.end)
		if path != tc.wantPath || line != tc.wantLine || placed != tc.placed {
			t.Errorf("carryRange(%s:%d-%d) = %s:%d %v, want %s:%d %v", tc.path, tc.line, tc.end, path, line, placed, tc.wantPath, tc.wantLine, tc.placed)
		}
	}
}

func TestReadRequestedCommentsRequiresAReviewTargetExactlyForRemovedCode(t *testing.T) {
	directory := t.TempDir()
	for name, payload := range map[string]string{
		"untargeted": `[{"path":"src/code.txt","body":"Concern.","line":10,"removed":true}]`,
		"stray":      `[{"path":"src/code.txt","body":"Concern.","line":10,"review_target":"abc"}]`,
	} {
		path := filepath.Join(directory, name+".json")
		if err := os.WriteFile(path, []byte(payload), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := readRequestedComments(path); err == nil || !strings.Contains(err.Error(), "review target") {
			t.Fatalf("%s comment was not rejected: %v", name, err)
		}
	}
	valid := filepath.Join(directory, "valid.json")
	if err := os.WriteFile(valid, []byte(`[{"path":"src/code.txt","body":"Concern.","line":10,"removed":true,"review_target":"abc"}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	if comments, err := readRequestedComments(valid); err != nil || !comments[0].Removed || comments[0].ReviewTarget != "abc" {
		t.Fatalf("removed comment = %#v, %v", comments, err)
	}
}
