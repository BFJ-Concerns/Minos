package shell

import (
	"context"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// carriedOver reports whether the author's change to one file at an
// earlier head, recorded as its fingerprint and zero-context patch, is the
// change the current head makes to that file, though the target changed
// the file in between. The file must be modified on both heads, the author
// must make the same mode change (or none) on both, and the earlier patch,
// carried onto the current merge base's version of the file through the
// target's own change to it (carryOver), must give the current head's
// version exactly. Anything that cannot be read or replayed reads as a
// change, which costs a full review and never a missed one.
func carriedOver(ctx context.Context, workspace, earlier, patch, current string) bool {
	before, beforeOK := parseRawFingerprint(earlier)
	after, afterOK := parseRawFingerprint(current)
	if patch == "" || !beforeOK || !afterOK || before.status != "M" || after.status != "M" {
		return false
	}
	sameMode := (before.oldMode == before.newMode && after.oldMode == after.newMode) ||
		(before.oldMode == after.oldMode && before.newMode == after.newMode)
	if !sameMode {
		return false
	}
	git := func(args ...string) (string, error) {
		out, err := exec.CommandContext(ctx, "git", append([]string{"-C", workspace}, args...)...).Output()
		return string(out), err
	}
	targetPatch, err := git("diff", "--unified=0", "--no-color", "--no-ext-diff", "--no-textconv", before.oldBlob, after.oldBlob)
	if err != nil {
		return false
	}
	base, err := git("cat-file", "blob", after.oldBlob)
	if err != nil {
		return false
	}
	head, err := git("cat-file", "blob", after.newBlob)
	if err != nil {
		return false
	}
	carried, ok := carryOver(base, patch, targetPatch)
	return ok && carried == head
}

// rawFingerprint is one `git diff --raw` record's metadata.
type rawFingerprint struct {
	oldMode, newMode, oldBlob, newBlob, status string
}

func parseRawFingerprint(fingerprint string) (rawFingerprint, bool) {
	fields := strings.Fields(strings.TrimPrefix(fingerprint, ":"))
	if len(fields) != 5 {
		return rawFingerprint{}, false
	}
	return rawFingerprint{oldMode: fields[0], newMode: fields[1], oldBlob: fields[2], newBlob: fields[3], status: fields[4]}, true
}

// hunk is one hunk of a zero-context patch: the lines [start, end) of the
// old file, by index from 0, replaced by added. A pure insertion has start
// equal to end, the boundary it inserts at.
type hunk struct {
	start, end int
	removed    []string
	added      []string
}

var zeroContextHunkHeader = regexp.MustCompile(`^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@`)

// parseHunks reads the hunks of one file's patch, each line kept with its
// newline unless the patch marks it as having none. A binary patch has
// no hunks to replay and is refused.
func parseHunks(patch string) ([]hunk, bool) {
	if strings.Contains(patch, "\nBinary files ") || strings.Contains(patch, "\nGIT binary patch\n") {
		return nil, false
	}
	hunks := []hunk{}
	var last *[]string
	for _, line := range splitLines(patch) {
		if match := zeroContextHunkHeader.FindStringSubmatch(line); match != nil {
			start, _ := strconv.Atoi(match[1])
			count := 1
			if match[2] != "" {
				count, _ = strconv.Atoi(match[2])
			}
			if count > 0 {
				start--
			}
			hunks = append(hunks, hunk{start: start, end: start + count})
			last = nil
			continue
		}
		if len(hunks) == 0 || line == "" {
			continue
		}
		current := &hunks[len(hunks)-1]
		switch line[0] {
		case '-':
			current.removed = append(current.removed, line[1:])
			last = &current.removed
		case '+':
			current.added = append(current.added, line[1:])
			last = &current.added
		case ' ':
			current.removed = append(current.removed, line[1:])
			current.added = append(current.added, line[1:])
			last = nil
		case '\\':
			if last != nil && len(*last) > 0 {
				(*last)[len(*last)-1] = strings.TrimSuffix((*last)[len(*last)-1], "\n")
			}
		}
	}
	for _, h := range hunks {
		if len(h.removed) != h.end-h.start {
			return nil, false
		}
	}
	return hunks, true
}

// carryOver applies the author's hunks, written against the old merge base,
// to base, the new merge base, which the target's hunks made from the old
// one. Each author hunk moves by what the target added or removed above it,
// and the replay is refused where an author hunk and a target hunk touch
// the same lines or insert at the same place, or where the lines the
// author's hunk removes are not in base where it lands.
func carryOver(base, authorPatch, targetPatch string) (string, bool) {
	author, ok := parseHunks(authorPatch)
	if !ok {
		return "", false
	}
	target, ok := parseHunks(targetPatch)
	if !ok {
		return "", false
	}
	lines := splitLines(base)
	result := []string{}
	next := 0
	for _, a := range author {
		shift := 0
		for _, t := range target {
			if overlaps(a, t) {
				return "", false
			}
			if t.end <= a.start {
				shift += len(t.added) - (t.end - t.start)
			}
		}
		start := a.start + shift
		end := start + len(a.removed)
		if start < next || end > len(lines) || !slices.Equal(lines[start:end], a.removed) {
			return "", false
		}
		result = append(append(result, lines[next:start]...), a.added...)
		next = end
	}
	return strings.Join(append(result, lines[next:]...), ""), true
}

// overlaps reports whether two hunks against the same file touch the same
// lines, or one inserts where the other changes or inserts.
func overlaps(a, b hunk) bool {
	switch {
	case a.start == a.end && b.start == b.end:
		return a.start == b.start
	case a.start == a.end:
		return b.start < a.start && a.start < b.end
	case b.start == b.end:
		return a.start < b.start && b.start < a.end
	default:
		return max(a.start, b.start) < min(a.end, b.end)
	}
}

// splitLines divides text into lines, each keeping its newline; a last
// line without one is kept as it is.
func splitLines(text string) []string {
	lines := strings.SplitAfter(text, "\n")
	if lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines
}
