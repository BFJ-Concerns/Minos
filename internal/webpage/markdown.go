package webpage

import (
	"html"
	"html/template"
	"regexp"
	"strings"
)

var (
	mdOrderedItem = regexp.MustCompile(`^\d+\.\s+(.*)$`)
	mdBold        = regexp.MustCompile(`\*\*([^*\n]+)\*\*`)
	mdItalic      = regexp.MustCompile(`\*([^*\n]+)\*`)
)

// renderMarkdown formats the Markdown subset written by the
// repository-description stage (headings, paragraphs, bullet and numbered
// lists, fenced code blocks, backtick code spans and emphasis) into safe HTML.
// All raw text is HTML-escaped before any inline formatting is applied, so
// untrusted text can never inject markup.
func renderMarkdown(src string) template.HTML {
	src = strings.ReplaceAll(src, "\r\n", "\n")
	lines := strings.Split(src, "\n")

	var out strings.Builder
	var para []string
	var listTag string // "ul" or "ol"
	var listItems []string
	var inFence bool
	var fenceLines []string

	flushPara := func() {
		if len(para) == 0 {
			return
		}
		out.WriteString("<p>")
		out.WriteString(renderInlineMarkdown(strings.Join(para, " ")))
		out.WriteString("</p>\n")
		para = para[:0]
	}

	flushList := func() {
		if listTag == "" {
			return
		}
		out.WriteString("<" + listTag + ">\n")
		for _, item := range listItems {
			out.WriteString("<li>")
			out.WriteString(renderInlineMarkdown(item))
			out.WriteString("</li>\n")
		}
		out.WriteString("</" + listTag + ">\n")
		listTag = ""
		listItems = listItems[:0]
	}

	flushFence := func() {
		out.WriteString("<pre><code>")
		out.WriteString(html.EscapeString(strings.Join(fenceLines, "\n")))
		out.WriteString("</code></pre>\n")
		fenceLines = fenceLines[:0]
		inFence = false
	}

	for _, raw := range lines {
		trimmed := strings.TrimSpace(raw)

		if inFence {
			if strings.HasPrefix(trimmed, "```") {
				flushFence()
			} else {
				fenceLines = append(fenceLines, raw)
			}
			continue
		}

		if strings.HasPrefix(trimmed, "```") {
			flushPara()
			flushList()
			inFence = true
			continue
		}

		if trimmed == "" {
			flushPara()
			flushList()
			continue
		}

		if level, heading, ok := parseMarkdownHeading(trimmed); ok {
			flushPara()
			flushList()
			// Map # and ## to <h3>, ### and deeper to <h4> so the document
			// nests cleanly beneath the card's <h2> heading.
			tag := "h3"
			if level >= 3 {
				tag = "h4"
			}
			out.WriteString("<" + tag + ">")
			out.WriteString(renderInlineMarkdown(heading))
			out.WriteString("</" + tag + ">\n")
			continue
		}

		if item, ok := parseUnorderedItem(raw); ok {
			flushPara()
			if listTag != "" && listTag != "ul" {
				flushList()
			}
			listTag = "ul"
			listItems = append(listItems, item)
			continue
		}

		if m := mdOrderedItem.FindStringSubmatch(trimmed); m != nil {
			flushPara()
			if listTag != "" && listTag != "ol" {
				flushList()
			}
			listTag = "ol"
			listItems = append(listItems, strings.TrimSpace(m[1]))
			continue
		}

		// Continuation line of an open list item (indented).
		if listTag != "" && (strings.HasPrefix(raw, "  ") || strings.HasPrefix(raw, "\t")) {
			listItems[len(listItems)-1] += " " + trimmed
			continue
		}

		flushList()
		para = append(para, trimmed)
	}

	if inFence {
		flushFence()
	}
	flushPara()
	flushList()

	return template.HTML(out.String())
}

func parseMarkdownHeading(trimmed string) (int, string, bool) {
	level := 0
	for level < len(trimmed) && trimmed[level] == '#' {
		level++
	}
	if level == 0 || level > 6 || level >= len(trimmed) || trimmed[level] != ' ' {
		return 0, "", false
	}
	text := trimmed[level:]
	withoutHashes := strings.TrimRight(text, "#")
	if strings.HasSuffix(withoutHashes, " ") || strings.HasSuffix(withoutHashes, "\t") {
		text = withoutHashes
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return 0, "", false
	}
	return level, text, true
}

func parseUnorderedItem(raw string) (string, bool) {
	trimmed := strings.TrimLeft(raw, " \t")
	if strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "* ") {
		return strings.TrimSpace(trimmed[2:]), true
	}
	return "", false
}

// renderInlineMarkdown escapes raw text and formats backtick code spans, bold
// and italic runs. Code spans are extracted first so punctuation inside code
// is never interpreted as emphasis.
func renderInlineMarkdown(text string) string {
	var out strings.Builder
	for len(text) > 0 {
		tick := strings.IndexByte(text, '`')
		if tick < 0 {
			out.WriteString(formatEmphasis(html.EscapeString(text)))
			break
		}
		// Count consecutive opening backticks.
		n := 0
		for tick+n < len(text) && text[tick+n] == '`' {
			n++
		}
		opener := text[tick : tick+n]
		rest := text[tick+n:]
		closeIdx := strings.Index(rest, opener)
		if closeIdx < 0 {
			out.WriteString(formatEmphasis(html.EscapeString(text[:tick+n])))
			text = rest
			continue
		}
		out.WriteString(formatEmphasis(html.EscapeString(text[:tick])))
		code := rest[:closeIdx]
		if len(code) >= 2 && code[0] == ' ' && code[len(code)-1] == ' ' && strings.TrimSpace(code) != "" {
			code = code[1 : len(code)-1]
		}
		out.WriteString("<code>")
		out.WriteString(html.EscapeString(code))
		out.WriteString("</code>")
		text = rest[closeIdx+n:]
	}
	return out.String()
}

func formatEmphasis(escaped string) string {
	escaped = mdBold.ReplaceAllString(escaped, "<strong>$1</strong>")
	escaped = mdItalic.ReplaceAllString(escaped, "<em>$1</em>")
	return escaped
}
