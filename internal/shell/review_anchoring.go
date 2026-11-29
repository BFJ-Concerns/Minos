package shell

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/BFJ-Concerns/Minos/internal/forge"
)

// requestedReviewComment is the finding location workflows know before the
// Forgejo-specific review boundary decides whether that line can be inline.
type requestedReviewComment struct {
	Path string `json:"path"`
	Line int64  `json:"line"`
	// EndLine is the last line a finding about a range concerns. Zero means
	// the finding concerns Line alone.
	EndLine int64  `json:"end_line,omitempty"`
	Body    string `json:"body"`
	// Removed marks a finding about code the change deleted. Its Path and
	// Line are then the deleted line's place in the file at the merge base
	// of ReviewTarget and the head: the old side of the range the review
	// read, which for an increment is the earlier head and not the pull
	// request's target.
	Removed      bool   `json:"removed,omitempty"`
	ReviewTarget string `json:"review_target,omitempty"`
	// numberedAt is that merge base, the commit in which an author finds a
	// removed line at its number; numberRemovedLines resolves it, and it
	// stays empty where the workspace cannot.
	numberedAt string
}

func validRequestedReviewComment(comment requestedReviewComment) bool {
	return comment.Path != "" && comment.Body != "" && comment.Line > 0 &&
		(comment.EndLine == 0 || comment.EndLine >= comment.Line) &&
		comment.Removed == (comment.ReviewTarget != "")
}

// extraLines is the count Forgejo's review-comment schema wants: the lines
// after the anchored one that the comment covers.
func (comment requestedReviewComment) extraLines() int64 {
	if comment.EndLine <= comment.Line {
		return 0
	}
	return comment.EndLine - comment.Line
}

// location names the lines a finding concerns for prose that has to say so.
func (comment requestedReviewComment) location() string {
	place := fmt.Sprintf("line %d", comment.Line)
	if comment.EndLine > comment.Line {
		place = fmt.Sprintf("lines %d-%d", comment.Line, comment.EndLine)
	}
	switch {
	case comment.Removed && comment.numberedAt != "":
		return fmt.Sprintf("removed %s, numbered as at %s", place, shortCommit(comment.numberedAt))
	case comment.Removed:
		return fmt.Sprintf("removed %s, numbered as at the merge base of %s and the head", place, shortCommit(comment.ReviewTarget))
	}
	return place
}

func shortCommit(commit string) string {
	if len(commit) > 12 {
		return commit[:12]
	}
	return commit
}

// anchoringCapabilities are the anchoring freedoms an adaptation declares its
// forge can carry, read from `capabilities.json` beside the adaptation
// scripts. An adaptation that declares nothing keeps the strict geometry: a
// finding it cannot place inside a diff hunk folds into the review body.
type anchoringCapabilities struct {
	ReviewComments struct {
		OutOfHunkAnchoring bool `json:"out-of-hunk-anchoring"`
	} `json:"review-comments"`
}

func readAnchoringCapabilities(adaptationDir string) anchoringCapabilities {
	var declared anchoringCapabilities
	if adaptationDir == "" {
		return declared
	}
	data, err := os.ReadFile(filepath.Join(adaptationDir, "capabilities.json"))
	if err != nil {
		return declared
	}
	if err := json.Unmarshal(data, &declared); err != nil {
		return anchoringCapabilities{}
	}
	return declared
}

func readRequestedComments(path string) ([]requestedReviewComment, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()

	decoder := json.NewDecoder(file)
	decoder.DisallowUnknownFields()
	var comments []requestedReviewComment
	if err := decoder.Decode(&comments); err != nil {
		return nil, fmt.Errorf("decode review comments: %w", err)
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		return nil, fmt.Errorf("decode review comments: trailing JSON content")
	}
	for index, comment := range comments {
		if !validRequestedReviewComment(comment) {
			return nil, fmt.Errorf("review comment %d needs path, body, a positive line, an end line no earlier than it, and a review target exactly when it is about removed code", index+1)
		}
	}
	return comments, nil
}

// anchorReviewComments places each finding on the line it concerns, reading
// the merge-base-to-head diff for the geometry: a line the head still carries
// anchors on the new side, and a finding about a range covers it. A finding
// not marked removed is a line of the head, so it is never tried against
// the old side, where a removed line that happens to share its number
// would take it. A finding marked removed is only ever anchored on the old
// side, where the entire range can be carried from the review's merge base
// and the pull request removed all of it. Other removed ranges fold into
// the review body. How far past the diff hunks a finding
// may still be anchored is the adaptation's declaration, not this module's
// assumption. Geometry failures degrade every remaining finding into the
// review body: anchoring is presentation, while losing the finding would be a
// publication failure.
func anchorReviewComments(
	ctx context.Context,
	workspace string,
	target string,
	head string,
	requested []requestedReviewComment,
	capabilities anchoringCapabilities,
) (inline []forge.ReviewComment, bodyAddendum string, diagnostic string) {
	if len(requested) == 0 {
		return nil, "", ""
	}
	requested, problems := numberRemovedLines(ctx, workspace, head, requested)
	diff, pullBase, err := mergeBaseDiff(ctx, workspace, target, head)
	if err != nil {
		return nil, foldedReviewComments(requested), strings.Join(append(problems, err.Error()), "; ")
	}
	newSide, oldSide := sideIntervals(diff)
	var removedSide map[string][][2]int64
	if slices.ContainsFunc(requested, func(comment requestedReviewComment) bool { return comment.Removed }) {
		removedDiff, err := reviewDiff(ctx, workspace, pullBase, head, 0)
		if err != nil {
			problems = append(problems, fmt.Sprintf("anchoring unavailable for removed lines: %v", err))
		} else {
			removedSide = removedIntervals(removedDiff)
		}
	}
	var folded []requestedReviewComment
	for _, comment := range requested {
		anchored := forge.ReviewComment{
			Path:            comment.Path,
			Body:            comment.Body,
			ExtraLinesCount: comment.extraLines(),
		}
		if comment.Removed {
			path, line, placed, err := removedPlace(ctx, workspace, pullBase, comment)
			if err != nil {
				problems = append(problems, fmt.Sprintf("folded the finding at removed %s:%d: %v", comment.Path, comment.Line, err))
			}
			if !placed || !rangeInIntervals(line, comment.extraLines(), removedSide[path]) {
				folded = append(folded, comment)
				continue
			}
			anchored.Path, anchored.OldPosition = path, line
			inline = append(inline, anchored)
			continue
		}
		switch {
		case lineInIntervals(comment.Line, newSide[comment.Path]):
			anchored.NewPosition = comment.Line
		case capabilities.ReviewComments.OutOfHunkAnchoring && pathInDiff(comment.Path, newSide, oldSide):
			anchored.NewPosition = comment.Line
		default:
			folded = append(folded, comment)
			continue
		}
		inline = append(inline, anchored)
	}
	return inline, foldedReviewComments(folded), strings.Join(problems, "; ")
}

// removedPlace carries the whole cited range from the review's merge base
// to the pull request's. Every cited line must have a counterpart there,
// and those counterparts must be consecutive to form one inline range. A
// line with no numbering commit is not placed, and the reason is
// numberRemovedLines' to give; Git's failure to diff the two bases is
// returned.
func removedPlace(ctx context.Context, workspace, pullBase string, comment requestedReviewComment) (string, int64, bool, error) {
	if comment.numberedAt == "" {
		return "", 0, false, nil
	}
	if comment.numberedAt == pullBase {
		return comment.Path, comment.Line, true, nil
	}
	diff, err := reviewDiff(ctx, workspace, comment.numberedAt, pullBase, 0)
	if err != nil {
		return "", 0, false, fmt.Errorf("carry its line from %s to the pull request's merge base: %w", shortCommit(comment.numberedAt), err)
	}
	path, line, placed := carryRange(diff, comment.Path, comment.Line, comment.Line+comment.extraLines())
	return path, line, placed, nil
}

// removedIntervals uses the old side of a zero-context diff, where every
// old-side line was removed and each hunk is one consecutive range.
func removedIntervals(diff []byte) map[string][][2]int64 {
	intervals := make(map[string][][2]int64)
	for _, file := range diffFiles(diff) {
		if file.oldPath == "" {
			continue
		}
		for _, hunk := range file.hunks {
			if start, count := hunk[0], hunk[1]; count > 0 {
				intervals[file.oldPath] = append(intervals[file.oldPath], [2]int64{start, start + count - 1})
			}
		}
	}
	return intervals
}

// numberRemovedLines returns the comments with each removed one's
// numberedAt resolved: the merge base of its review's target and the head,
// the commit its line is numbered in. Where Git cannot resolve it, the
// comment keeps no numberedAt and folds, and Git's reason is among the
// problems returned. Without a workspace nothing is resolved, which the
// anchoring's own diagnostic reports.
func numberRemovedLines(ctx context.Context, workspace, head string, requested []requestedReviewComment) ([]requestedReviewComment, []string) {
	numbered := make([]requestedReviewComment, len(requested))
	var problems []string
	for index, comment := range requested {
		if comment.Removed && workspace != "" {
			base, err := reviewGitOutput(ctx, workspace, "merge-base", "--", comment.ReviewTarget, head)
			if err != nil {
				problems = append(problems, fmt.Sprintf("folded the finding at removed %s:%d: number its line at the merge base of %s and the head: %v",
					comment.Path, comment.Line, shortCommit(comment.ReviewTarget), err))
			} else {
				comment.numberedAt = strings.TrimSpace(string(base))
			}
		}
		numbered[index] = comment
	}
	return numbered, problems
}

// carryRange follows unchanged lines through a zero-context diff. Hunks
// above the range shift it. An edit within the range either removes a
// cited line or inserts a gap, so the range cannot be carried as one.
func carryRange(diff []byte, path string, start, end int64) (string, int64, bool) {
	for _, file := range diffFiles(diff) {
		if file.oldPath != path {
			continue
		}
		if file.newPath == "" {
			return "", 0, false
		}
		shift := int64(0)
		for _, hunk := range file.hunks {
			oldStart, oldCount, newCount := hunk[0], hunk[1], hunk[3]
			if oldCount == 0 {
				// Insertion-only hunks name the preceding old-side line.
				oldStart++
			}
			if end < oldStart {
				break
			}
			if start < oldStart+oldCount {
				return "", 0, false
			}
			shift += newCount - oldCount
		}
		return file.newPath, start + shift, true
	}
	return path, start, true
}

// diffFile is one file of a diff: its path on each side, empty where the
// file is absent there, and each hunk's old start, old count, new start
// and new count.
type diffFile struct {
	oldPath, newPath string
	hunks            [][4]int64
}

// diffFiles reads a diff file by file, with or without context lines. It
// skips each hunk's content by the hunk's own counts, so no content line is
// read as a header.
func diffFiles(diff []byte) []diffFile {
	var files []diffFile
	lines := strings.Split(string(diff), "\n")
	for index := 0; index < len(lines); index++ {
		line := lines[index]
		switch {
		case strings.HasPrefix(line, "diff --git "):
			files = append(files, diffFile{})
		case len(files) == 0:
		case strings.HasPrefix(line, "rename from "):
			files[len(files)-1].oldPath = diffSidePath(strings.TrimPrefix(line, "rename from "), "")
		case strings.HasPrefix(line, "rename to "):
			files[len(files)-1].newPath = diffSidePath(strings.TrimPrefix(line, "rename to "), "")
		case strings.HasPrefix(line, "--- "):
			files[len(files)-1].oldPath = diffSidePath(strings.TrimPrefix(line, "--- "), "a/")
		case strings.HasPrefix(line, "+++ "):
			files[len(files)-1].newPath = diffSidePath(strings.TrimPrefix(line, "+++ "), "b/")
		default:
			match := hunkHeader.FindStringSubmatch(line)
			if match == nil {
				continue
			}
			hunk := [4]int64{}
			for part, raw := range []string{match[1], match[2], match[3], match[4]} {
				hunk[part] = 1
				if raw != "" {
					hunk[part], _ = strconv.ParseInt(raw, 10, 64)
				}
			}
			files[len(files)-1].hunks = append(files[len(files)-1].hunks, hunk)
			// A removed line counts on the old side, an added one on the
			// new, and a context line on both; a "\\ No newline" note on
			// neither. Every content line opens with one of those four
			// characters, so a line that does not ends a hunk its counts
			// overstate.
			for oldLeft, newLeft := hunk[1], hunk[3]; (oldLeft > 0 || newLeft > 0) && index+1 < len(lines); {
				content := lines[index+1]
				if content == "" || !strings.ContainsRune(" +-\\", rune(content[0])) {
					break
				}
				index++
				switch {
				case strings.HasPrefix(content, "\\"):
				case strings.HasPrefix(content, "-"):
					oldLeft--
				case strings.HasPrefix(content, "+"):
					newLeft--
				default:
					oldLeft--
					newLeft--
				}
			}
		}
	}
	return files
}

// pathInDiff reports whether the change touched the file at all. A finding
// about an untouched file has no anchor on this pull request under any
// capability, so it folds rather than landing on a file the author did not
// change.
func pathInDiff(path string, newSide, oldSide map[string][][2]int64) bool {
	_, changedHead := newSide[path]
	_, changedBase := oldSide[path]
	return changedHead || changedBase
}

func mergeBaseDiff(ctx context.Context, workspace, target, head string) ([]byte, string, error) {
	if workspace == "" {
		return nil, "", fmt.Errorf("anchoring unavailable: MINOS_WORKSPACE is not set")
	}
	mergeBase, err := reviewGitOutput(ctx, workspace, "merge-base", "--", target, head)
	if err != nil {
		return nil, "", fmt.Errorf("anchoring unavailable: determine merge base: %w", err)
	}
	base := strings.TrimSpace(string(mergeBase))
	diff, err := reviewDiff(ctx, workspace, base, head, 3)
	if err != nil {
		return nil, "", fmt.Errorf("anchoring unavailable: read pull-request diff: %w", err)
	}
	return diff, base, nil
}

func reviewDiff(ctx context.Context, workspace, from, to string, contextLines int) ([]byte, error) {
	// The hunk reader counts blank context lines by their space prefix.
	return reviewGitOutput(ctx, workspace, "-c", "diff.suppressBlankEmpty=false", "diff",
		"--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--no-relative",
		"--diff-algorithm=myers", "--indent-heuristic", "--inter-hunk-context=0",
		fmt.Sprintf("--unified=%d", contextLines), "-M", "-l1000", from, to, "--")
}

func reviewGitOutput(ctx context.Context, workspace string, args ...string) ([]byte, error) {
	commandArgs := append([]string{"-C", workspace}, args...)
	output, err := exec.CommandContext(ctx, "git", commandArgs...).CombinedOutput()
	if err != nil {
		detail := strings.TrimSpace(string(output))
		if detail == "" {
			return nil, err
		}
		return nil, fmt.Errorf("%w: %s", err, detail)
	}
	return output, nil
}

var hunkHeader = regexp.MustCompile(`^@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@`)

// newSideIntervals returns the new-file lines present in each diff hunk.
// Forgejo accepts file line numbers, then decides inline membership from this
// same hunk geometry; it may independently rewrite the stored blame position.
func newSideIntervals(diff []byte) map[string][][2]int64 {
	newSide, _ := sideIntervals(diff)
	return newSide
}

// sideIntervals returns the lines each diff hunk covers on both sides of the
// change: the new-file lines the head still carries, keyed by the head path,
// and the old-file lines the change rewrote or removed, keyed by the base
// path. A finding about deleted code has no new-side line, so the old side is
// the only anchor it can have. Each hunk is read by its own counts
// (diffFiles), so changed content that looks like a file's header is never
// taken for one.
func sideIntervals(diff []byte) (newSide, oldSide map[string][][2]int64) {
	newSide = make(map[string][][2]int64)
	oldSide = make(map[string][][2]int64)
	for _, file := range diffFiles(diff) {
		for _, hunk := range file.hunks {
			appendInterval(oldSide, file.oldPath, hunk[0], hunk[1])
			appendInterval(newSide, file.newPath, hunk[2], hunk[3])
		}
	}
	return newSide, oldSide
}

func appendInterval(intervals map[string][][2]int64, path string, start, count int64) {
	if path != "" && count > 0 {
		intervals[path] = append(intervals[path], [2]int64{start, start + count - 1})
	}
}

func diffSidePath(label, prefix string) string {
	if prefix != "" {
		// Git terminates an unquoted patch path containing spaces with a tab.
		label = strings.TrimSuffix(label, "\t")
	}
	if label == "/dev/null" {
		return ""
	}
	if strings.HasPrefix(label, `"`) {
		unquoted, err := strconv.Unquote(label)
		if err != nil {
			return ""
		}
		label = unquoted
	}
	return strings.TrimPrefix(label, prefix)
}

func lineInIntervals(line int64, intervals [][2]int64) bool {
	return rangeInIntervals(line, 0, intervals)
}

func rangeInIntervals(start, extraLines int64, intervals [][2]int64) bool {
	for _, interval := range intervals {
		if start >= interval[0] && start <= interval[1] && extraLines <= interval[1]-start {
			return true
		}
	}
	return false
}

// foldedReviewHeading opens the review-body section that holds findings
// with no line to anchor to. A finding there has no thread to resolve or
// reply in, so the section tells the author where an answer goes: a
// comment from the pull request's author naming the finding, which a
// later round reads as settling it.
const foldedReviewHeading = "\n\n---\n\nFindings that could not be anchored inline:\n" +
	"\nThese have no thread to resolve. The pull request's author can reject one with a comment on the pull request that names it by its title or by its path and line.\n"

func foldedReviewComments(comments []requestedReviewComment) string {
	if len(comments) == 0 {
		return ""
	}
	var addendum strings.Builder
	addendum.WriteString(foldedReviewHeading)
	for _, comment := range comments {
		fmt.Fprintf(&addendum, "\n#### `%s` %s\n\n%s\n", comment.Path, comment.location(), comment.Body)
	}
	return addendum.String()
}
