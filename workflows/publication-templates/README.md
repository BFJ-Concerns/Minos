# Publication templates

What Minos posts to the author of a pull request — the summary comment, a
review's body and its finding comments — is laid out by the Markdown files
here. Each is a default nobody has to touch. The approving review's one
sentence and the entries filed to a filing destination have no template. A repository's
`output.templates` setting names a directory of its own; a file there with
one of these names lays that text out in place of the shipped one
(`workflows/publication-layout.mjs`).

A template is plain Markdown with slots, written `{{name}}`. Each slot
names one part of the published text. The module that composes the text
defines the parts, renders each from what the run holds and puts it where
its slot stands. Anything else in the file is posted as written. A part
with nothing to say leaves no gap: a line holding only its slot goes with
it.

Every template must place its required parts outside HTML comments.
These parts show what blocks the pull request, where findings occur and
who found them. The shipped template takes over when a repository
template omits a required part, places it only in an HTML comment,
has an unclosed HTML comment, uses an unknown slot, cannot be read or
still produces text beyond the forge's limit after any earlier steps
described below. The run report records the reason.

| File | Composed by | Slots | Required |
|---|---|---|---|
| `summary-comment.md` | `workflows/summary-comment.mjs` | `state`, `sections`, `outstanding`, `walkthrough` | `state`, `outstanding` |
| `review-body.md` | `workflows/finding-presentation.mjs` (`reviewBody`) | `headline`, `reviewed`, `briefs`, `findings`, `scope` | `findings` |
| `finding-comment.md` | `workflows/finding-presentation.mjs` (`findingComment`) | `explanation`, `also-raised`, `also-at`, `see-also`, `attribution` | `explanation`, `attribution`, `also-at` when the finding has other sites |

Each toggle among the output settings switches one part off; a required
part has none:

| Setting | Part |
|---|---|
| `output.summary-sections` | the summary comment's `sections` |
| `output.review-briefs` | the review body's `briefs` |

What a template does not lay out is written by a fixed rule, because
something reads it back:

- The summary comment's first line, the record that binds its state to a
  head: `minos forge summary` writes it above whatever the template
  produces.
- A finding comment's first line, `**Blocking · Severity: Title**` or
  `**Advisory · …**`: the composer writes it above the template's text, and
  later runs read whether a finding blocks, and its title, from it
  (`readFindingOpening`).
- What the service adds below the review body when it posts the review:
  the sentence suggesting the author step back from the configured
  request-changes round on, the findings it could not anchor inline under
  their `#### path line N` headings, the signing model and the
  head-and-target record.

A summary comment longer than the forge takes (64,000 characters, inside
GitHub's 65,536) gives way in this order until it fits: its walkthrough,
its sections table, a repository's own template for the shipped one, and
then the listing of outstanding findings, which keeps their count and lists
as many as fit; each finding stays open where it was raised. A text that
still does not fit is cut at the limit. The run report names each step.
