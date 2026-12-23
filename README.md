# Minos

[![CI](https://github.com/BFJ-Concerns/Minos/actions/workflows/ci.yml/badge.svg)](https://github.com/BFJ-Concerns/Minos/actions/workflows/ci.yml)

Minos is a self-hosted pull-request review service for GitHub and Forgejo.
When a pull request opens or its head changes, Minos inspects the change
and decides what to review. A panel of model reviewers examines the
selected diff, and a verifier, by default from a different model family,
checks every finding they raise. Minos reports the result on the pull
request.

Minos only reviews. It never builds or tests the change, never pushes to the
pull-request branch and never merges. Fixing and landing stay with the
author, and the forge's own CI remains the build evidence.

## How a review runs

1. A signed webhook delivery, or the periodic sweep, finds an open, non-draft
   pull request that Minos has not yet finished reviewing at its current
   head. Pull requests on a work-in-progress branch, or on Forgejo blocked
   by an unresolved dependency, wait.
2. The run clones the pull request at its head. Minos marks it as in
   progress (on Forgejo it also requests a review from the bot account) and
   reads the project's guidance (the configured sources, or else the first
   of `AGENTS.md`, `CLAUDE.md` and `README.md` that is non-empty and lies
   inside the repository) along with the pull request's title and
   description.
3. Minos decides how much review this head needs, a step called push
   inspection. A pull request's first head is reviewed in full, unless
   nothing in it gives a reviewer anything to judge. A later head is
   usually reviewed only for what the author changed since the head Minos
   last finished on, or not at all when that is nothing. Where that
   change is small, push inspection checks it itself, against what it was
   meant to do: it is shown the blocking findings Minos raised on earlier
   heads, so a push that does what a finding asked for and gives a
   reviewer nothing to raise is not sent to a review. It publishes
   nothing of its own: where it finds a problem or cannot tell, the head
   is reviewed and the review finds and verifies the problem. The review
   covers the whole pull request when that change cannot be isolated or
   reworks so much of the pull request that reading it alone would mislead.
   The comparison is of the author's changes to the pull
   request's files, not its commits, so a rebase, squash, reworded history
   or merge of the target that leaves those changes as they were may be
   skipped, even where the target changed the same files, unless the repository's push-inspection
   outcomes leave out the skip or a review command asks for a review.
   Where a rebase or rewrite leaves the head Minos last finished on out of
   the new head's history, the change is reviewed in full or skipped
   rather than as an increment
   ([how a later head is compared](docs/deployment.md#comparing-a-later-head)).
   A head whose change engages one of the repository's
   [review briefs](#review-briefs) is always reviewed, unless
   nothing changed since the head Minos last finished on.
4. An exploration pass plans the review and dispatches the specialists the
   change gives work to: logic, failure handling, security, tests, and fit
   with the project. Which concerns a change engages follows from what it
   does and how far its effects reach, never from its size; a concern with
   more to read than one specialist can give the attention the review depth
   asks for is divided among several, each reading a share of the change.
   A repository set to the quick review
   (`review.mode = "quick"`) has no plan and no specialists: one general
   reviewer reads the change for every kind of problem, and divides it
   among several general reviewers only when it is too large for one. A
   repository set to `automatic` has an agent read each head's change
   first and choose: the specialist review where the change carries
   enough risk to justify it and the quick review otherwise. If the agent
   gives no usable answer, the head gets the specialist review. If the
   supervisor stops the choosing stage, the run ends incomplete. The
   run's report gives the choice and its reason when a review is chosen.
   Either way, findings that one fix would resolve are merged, and a
   verifier checks each of the rest against the code and finds it confirmed,
   refuted or unsettled. A verdict that rests on a fact from outside the
   repository, such as how a remote service or a third-party tool behaves,
   counts as unsettled whatever the verifier called it, because nobody can
   check it from the repository. Only a confirmed finding is treated as a
   defect; an unsettled one is filed as an open question where the filing destination
   is a file, a directory or an issue, and goes nowhere otherwise. The repository's own
   [review briefs](#review-briefs) then run the same way.
5. Minos classifies the verdict, guided by the repository's severity
   threshold, and publishes the result. A finding Minos has already posted
   on the pull request is not posted again while the code it cites is
   unchanged, and a finding below the threshold that restates an entry the
   filing destination already holds is not filed again. An earlier
   blocking finding still counts on a later head until its thread is
   resolved, the pull request's author
   [rejects it](#rejecting-a-finding), or the defect is gone from the
   code. A request for a safeguard against a failure the project
   gives no sign of having is recorded with the run and reported nowhere,
   unless the repository sets `review.file-safeguard-requests`: then it is
   filed as a safeguard request, marked apart from defects. So is a fault
   in logic that exists only to guard such a state, where classification,
   having weighed what the guard is relied on for, judges that mending it
   asks no more than a new safeguard would.

Verifiers can discover further problems while checking a finding.
Minos compares these with claims already confirmed or left unsettled,
including those in the main review when repository briefs run. A new
claim goes to another verifier. After three rounds, new discoveries
remain unverified observations and have no bearing on the verdict.

If any required reviewer fails to finish, or a finding sent for verification
lacks a complete verdict, the run is incomplete. Minos publishes no review, and the sweep
can pick the pull request up on a later pass.

A script, the run driver, carries each run from claim to close. Where the
run's course turns on reading the change, it asks a one-shot judgement
stage: push inspection, the choice of review under `automatic`, the
verdict, whether each earlier blocking finding still stands, and which
unverified entries repeat one already on file.

With both engines available, specialists propose findings on Codex
(`gpt-6.2-sol`) and the verifier checks them on Claude (`claude-opus-5-6`),
both at medium effort, so every finding is checked by the family that did
not propose it. Minos pairs the families because a verifier from the
proposer's own family measurably prefers that family's proposals. The
planning roles run on Codex too, on the same model.
`[routing]` in `service.toml` moves any role, or any one specialist
concern, to another engine, model or effort, and a repository's own
`[routing]` replaces any role or concern it sets; a box with only one
engine runs every role on it. Such a box gives up the cross-family check:
no finding there is checked by a family other than the one that proposed
it, so the verifier's lean towards its own family's findings goes
uncorrected.

## What the author sees

On a scripted installation, Minos posts one summary comment when it first
claims the pull request and edits it in place for subsequent updates and
heads. The comment names the head and target, and shows whether Minos is
inspecting, reviewing, finished clean, requesting changes, incomplete or
stopped. For an incomplete run it says which part of the run stopped,
where the run names one, and otherwise that the review stopped before
recording a result.
A stopped head is one whose continued review made no progress; the
comment says so and gives the review command that asks for another try.

The summary comment's section table gives one row for each dispatched
specialist concern and each repository review brief; a quick review's general reviewers share one row. A completed section counts the confirmed findings
it contributed, including advisory findings. If several write-ups merge
into one finding, it counts once per section that contributed a write-up.
Skipped sections give the reason they were skipped. If inspection finishes
the head without sending it to review, there is no section table.

Where the repository enables it, the comment also carries a walkthrough of
the pull request: what changed, grouped with the files each group touched,
with sequence diagrams of the flows it touches where those are enabled too.

The comment lists earlier blocking findings that still stand, each with
any title from the earlier review, one place it still stands at and the
head it was raised on. That place is a line of the current head, except
where the finding's code could not be traced there or is removed code
that is still gone, which is listed at the place it was raised at, a
removed line marked as one. A finding that stands at several places is
listed at the first. A finding raised on the
current head itself is listed at the place it was published. Those
findings can keep the result at changes requested even when inspection
called for no new review. A request-changes review carries the round's new
blocking findings. Starting with the third distinct head that receives a
request for changes, the review also states the round number and suggests
reconsidering the approach. Set `review.request-changes-rounds` to choose
another threshold.

Minos records the verdict in the summary comment and uses reactions or
labels as additional signals.
An optional commit status, under the context `Minos` by default, is off
until enabled with `review.commit-status = true` in the repository's
configuration or the service-wide review settings. It reports outcomes
only: Minos writes no status while a head is under review or continuing in
a fresh run. The status is informational. Keep it out of required
branch protection checks.

| Outcome | Status when enabled | On the pull request |
|---------|--------|---------------------|
| Under review | None | The in-flight marker (an `eyes` reaction by default) |
| Continuing | None | The in-flight marker stays while a fresh run carries on the review |
| Changes needed | `failure` — Changes need attention | New blockers go in a request-changes review, inline where they can be anchored to the diff and in the review body otherwise. Minos adds the attention marker if one is configured |
| Clean | `success` — Changes approved | The clean marker (a `+1` reaction by default), and an approving review where Minos's latest verdict on the pull request had requested changes |
| Incomplete | `error` — Review incomplete | The next sweep can retry an eligible head. A run that fails during setup writes no status |
| Stopped | `failure` — Changes need attention | The summary comment says the head is stopped and gives the review command that asks again; the in-flight marker is removed |

Each finding comment opens with **Blocking** and its severity, and closes
with the models that proposed and verified it (for example, *Proposed by
`gpt-6.2-sol`; verified by `claude-opus-5-6`.*). The review body names the
briefs it applied.

A finding can be about code the change deleted. Its comment then sits on
the deleted line, on the old side of the pull request's diff. Where that
line cannot be placed in the diff, the finding goes in the review body,
which says it is a removed line and which commit's copy of the file its
number counts in. A filed entry about removed code says the same of its
line, and a finding's other sites, in its "Also at" line or a filed
entry's "also at" list, each carry `(removed)` where they are removed
lines.

A repository's [output settings](docs/deployment.md#output-settings) can restyle the
summary comment, the review body and the finding comments, but never hide
a blocking finding or the list of those still standing.

On either outcome, confirmed findings that do not block go to the
[filing destination](#configuration) instead of the review, by default a
separate comment review. Observations from the last round or outside the change are
filed marked as unverified, but only to a file, directory or issue
destination: with the default comment-review destination they are not
posted anywhere. A round files at most one unverified entry, these
observations and unsettled findings alike, for each place, and none at a
place where a confirmed finding stands, where an earlier blocking finding still stands or where the
destination already holds an entry. A place is a path, a line and
whether that line is one the change removed, so a removed line and the
head's line of the same number are two places. A problem that is already on
file is not filed again under another line or in other words: a
judgement stage reads the round's unverified entries against what the
destination holds and holds back each one that repeats an entry there, or
an entry before it in the round
([filing deduplication](docs/deployment.md#filing-deduplication)).

### Rejecting a finding

The author rejects a finding by replying in its thread that it is wrong,
does not apply, is intended or will not be changed. A finding that could
not be anchored to a line sits in the review body with no thread; the
author rejects it in a comment, written after that review, that names it
by its title or its path and line.

The operator's Finding responses page counts a thread reply as a
rejection only where the author wrote it and its first line, up to any
colon, is `Rejected` or `I reject this finding`, in any capitalisation and
with or without a closing `.` or `!`; a reason may follow the colon, as in
`Rejected: the limit is checked by the caller`. A reply that opens that
way reads as a rejection in both places.

### Commands in a comment

Anyone the forge shows with write access to the repository (on Forgejo,
where the service account administers the repository) can steer Minos
from the pull request's conversation. The comment's first non-empty line
is the service's login as a mention, followed by the command and nothing
else; `<login>` below stands for that login, such as `@minos-bot review`
for an account named `minos-bot`. On GitHub the App's slug, without
`[bot]`, is enough:

| Comment | Effect |
|---------|--------|
| `@<login> review` | Reviews the current head again, even one Minos has already finished on, and never answers with no review |
| `@<login> full review` | Reviews the whole pull request rather than the increment since the last review |
| `@<login> skip` | Starts no review until a later review command; one already running carries on |

Minos reacts with `eyes` on each command it has read, and the newest takes
effect on the next pass: at once where a webhook delivers the comment, by
the next sweep otherwise. A command on a pull request outside the
repository's admission rules is ignored until the pull request is
admitted; under the default `admission.drafts`, that includes a draft.

Reviewers treat the pull request's description as the author's account of
the change. Where it explicitly puts something out of scope and the project
guidance doesn't contradict it, a finding about the missing piece is neither
posted nor filed; it stays in the run's own record. Incorrect behaviour in
the code the change does carry can still block.

## Requirements

- Linux with a systemd user manager (systemd 250 or later): each review runs
  as a transient user unit, started with `ExitType=main`, which systemd
  added in version 250. In a container, that means an image that runs
  systemd as its init.
- Claude Code or the Codex CLI (one is enough), Node.js 24.14.0 or later
  (26.12.0 or later recommended), Git, Bash, curl, jq, openssl, the
  OpenSSH client tools, tar, zstd, sha256sum, GNU find and `ps` (procps).
  Building the service binary from source also requires Go.
  [`scripts/expected-tool-versions`](scripts/expected-tool-versions) records
  recommended minimum version ranges. The installer accepts newer stable
  versions. For tools with a recommended minimum, older or unrecognised
  versions draw a warning. Failed required tool checks or no engine CLI stop
  installation, including when the review runtime refuses the installed Node.
- Model access: a Claude Code subscription or gateway credential, a Codex
  (ChatGPT) account or a gateway Codex can reach, or both. One engine is
  enough.
- Memory: concurrent runs share an 8 GiB envelope by default
  (`runs.memory-envelope-gib`); the [deployment guide](docs/deployment.md)
  covers sizing.
- On GitHub, a GitHub App installed on each reviewed repository. On Forgejo,
  a bot account and an access token.
- Project guidance in each reviewed repository: a configured source, or a
  non-empty `AGENTS.md`, `CLAUDE.md` or `README.md`. A run that finds none
  stops before reviewing.

The reviewed repositories' own toolchains are not needed, because Minos never
builds them.

Minos adds no sandbox of its own. A run holds the engine and forge
credentials while its agents read untrusted pull-request content, so run
Minos somewhere isolated — a dedicated container (Docker, for example) or
VM — rather than on a machine whose other data and access you would not
want a pull request's author to reach. This is a recommendation, not a
requirement: Minos runs anywhere the requirements above hold.

Every model provider that a run's routing sends work to receives the
source of the enrolled repositories, and so does the provider of the
`description` role wherever [repository descriptions](docs/deployment.md#repository-descriptions)
are enabled, since that stage reads the default branch outside any run.
With the default routing and both engines provisioned, that is both. The
review agents and judgement stages read the pull request's diff and the repository's files through their
engine, and the description stage the default branch's files, so Anthropic (for Claude Code), OpenAI (for
Codex) or the gateway in between sees that source.
With an archive host configured, each run's archive carries it too: the
agents' transcripts and run records hold the source they read. So does the
failure record: the digest of a crashed run holds the tails of its
transcripts, and the sweep appends it to `runs.failure-log` or, with
`runs.failures-repo` set, commits it to that repository and pushes it, which
may sit on another forge or be more widely readable than the repository
reviewed. Enrol a private repository only where its owner accepts all three.

## Installation

The [deployment guide](docs/deployment.md) covers every step in detail,
including the forge credentials and the archive host. On Linux amd64,
download `minos-linux-amd64` from the [GitHub releases page][releases] and
[check its SHA-256 digest](docs/deployment.md#check-the-release-binary) before
installing it with `sudo install -m 0755 minos-linux-amd64 /usr/local/bin/minos`.
If the release has no binary asset or you use a different architecture,
[build from source](#building-from-source) and install the resulting binary
with `sudo install -m 0755 ./minos /usr/local/bin/minos`.

Use the source files for the same tag to install the runtime and
configuration. The commands below are an outline: the
[deployment guide's install steps](docs/deployment.md#install-and-configure)
copy the forge adaptations and per-run scripts
under `/opt/minos` first, and fill in the configuration, before any of them
works.

[releases]: https://github.com/BFJ-Concerns/Minos/releases

```sh
# Outline only. After copying the scripts under /opt/minos as the guide
# describes, install the review runtime.
# The installer stops if a required tool is missing or Node is too old
# for the review runtime.
scripts/install-review-runtime /opt/minos

# Copy the example configuration and fill in the placeholders.
sudo cp -r deploy/etc/minos /etc/minos

# Install and start the systemd user units.
minos install-units --config /etc/minos ~/.config/systemd/user
systemctl --user daemon-reload
systemctl --user enable --now minos-receiver.service minos-sweep.timer
```

The shipped timer runs the sweep every 10 to 12 minutes, and the sweep finds
every pull request that needs a review on its own. A webhook is optional: it
starts a review as soon as a pull request changes instead of on the next
pass. To use one, point each forge's webhook at the receiver's
`/hooks/<forge key>` route (`/hooks/github` for a GitHub App) with the
matching secret; the shipped configuration listens on port 8919.

## Configuration

Configuration lives in `/etc/minos` by default (`--config` names another
root):

| File | Contents |
|------|----------|
| `service.toml` | Bot identity, forges, defaults for every repository, model routing and run limits |
| `repos/*.toml` | One file per reviewed repository, with any per-repository overrides |
| `run-body.env` | Engine credential seeds and installed paths |
| `archive.env` | SSH settings for archiving each run's transcripts |

A repository file needs only the repository's identity and the run script:

```toml
forge = "github"   # the key of a [forges.<key>] table in service.toml
owner = "your-org"
repo = "your-repository"

[adaptation]
run-body = "/opt/minos/run-body/run-body"
```

Per-repository settings take their defaults from `[repositories]` in
`service.toml`, and a repository's own file overrides any of them:

| Setting | Default | Effect |
|---------|---------|--------|
| `admission` | Ready pull requests from the same repository | Filters by labels, author, base branch, draft state, title, touched paths and fork source. [Admission settings](docs/deployment.md#pull-request-admission) |
| `review.threshold` | `High` | Severity threshold the verdict classification weighs: `Critical`, `High`, `Medium` or `Low` |
| `review.depth` | `standard` | How widely exploration plans, and how closely and how far around the change each reviewer reads, which decides when a concern is divided among several specialists: `light`, `standard` or `thorough`; it never bounds the findings a review returns |
| `review.mode` | `specialist` | Which review a head gets: `specialist`, planned by exploration with a specialist for each concern; `quick`, made by general reviewers with no concerns; or `automatic`, where an agent reads each head's change and chooses between the two by its risk. Both reviews merge and verify every finding alike |
| `review.commit-status` | `false` | Whether Minos writes an informational commit status with each head's outcome |
| `review.request-changes-rounds` | `3` | The distinct head with a request for changes from which a review also suggests reconsidering the approach |
| `review.file-safeguard-requests` | `false` | Whether a confirmed request for a safeguard against a failure nobody has observed goes to the filing destination, marked as a safeguard request; it never gates either way |
| `push-inspection.outcomes` | `["no-review", "increment", "full"]` | Which reviews push inspection may choose for a new head: none, only what changed since the head it last finished on, or the whole pull request; `full` is always among them |
| `filing-rules` | none | Ordered path rules sending findings that do not block on matching paths to a destination of their own; the first rule whose `match` glob matches a finding's path takes it |
| `filing-destination.kind` | `pull-request-comment` | Where findings that do not block and no filing rule takes go, with every configuration diagnostic whatever the rules match: committed to a `file` in a repository, written as one file per finding in a `directory`, filed as an `issue`, posted as a `pull-request-comment`, or `none` |
| `markers` | `eyes` in flight, `+1` clean | The reactions or labels Minos puts on a pull request |
| `work-in-progress-branch-prefixes` | none | Branch prefixes Minos leaves unreviewed |
| `guidance-sources` | the first of `AGENTS.md`, `CLAUDE.md`, `README.md` that is non-empty and resolves inside the repository | The documents a review is grounded on |
| `walkthrough.enabled` | `false` | Whether each reviewed head's summary comment carries a walkthrough of the pull request, grouped by what changed with the files each group touched. [Walkthroughs](docs/deployment.md#walkthroughs) |
| `walkthrough.diagrams` | `false` | Whether the walkthrough carries sequence diagrams of the flows the change touches |
| `output.templates` | the shipped templates | A directory of the repository's own templates for the summary comment, the review body and the finding comments. [Output settings](docs/deployment.md#output-settings) |
| `output.summary-sections` | `true` | Whether the summary comment shows the table of the review's sections |
| `output.review-briefs` | `true` | Whether a review requesting changes names the repository briefs it applied |
| `description.enabled` | `false` | Whether Minos keeps a description of the repository's structure, written again each time its default branch moves, and shows it to reviewers beside the guidance. [Repository descriptions](docs/deployment.md#repository-descriptions) |

`runs.max-concurrent` (default `1`) sets how many reviews run at once. The
shipped [`service.toml`](deploy/etc/minos/service.toml) explains the common
settings and their defaults, and the [deployment guide](docs/deployment.md)
covers the rest.

## Review briefs

A repository can tell Minos what to look for by adding Markdown briefs under
`.review/`:

```markdown
---
relevance: Changes to authentication or session handling
---
Check that every new endpoint requires an authenticated session and that
tokens never reach the logs.
```

A brief's directory scopes it: `.review/internal/security.md` covers
`internal/`. Briefs run after the main review with the same verification,
and the review names the briefs it applied. The deployment guide sets out the
[discovery and frontmatter rules](docs/deployment.md#repository-review-briefs).

## Operating

The receiver and the sweep run as systemd user units:

```sh
systemctl --user status minos-receiver.service minos-sweep.timer
journalctl --user -u minos-receiver.service -u minos-sweep.service
systemctl --user start minos-sweep.service   # run a sweep pass now
```

- The receiver serves a web page for the operator at the root of its
  listener, behind one sign-in. It shows what needs attention, live and
  recent runs, the sweep's queue, archives, timings, failures and crash
  salvage, and each repository's findings, walkthroughs and description,
  and it changes the configuration:
  [setup and screens](docs/web-page.md).
- `/status` reports live runs, the sweep's deferrals and the receiver's
  heartbeat, and `/runs/recent` lists recently finished runs. Both are
  optional, read-only and behind a bearer token:
  [setup](docs/deployment.md#serving-run-status-to-an-operator-surface).
- With an archive host configured, each run's transcripts and run records
  stream to it over SSH as a zstd tarball.
- A run that ends other than clean or in a continuation, a request for
  changes included, writes a line to the failure log `MINOS_FAILURE_LOG`
  names, and a driver that exits having recorded neither how the run
  ended nor its failure is logged there at `run-driver`. Where a run's
  directory is left behind, as when its unit was stopped or killed before
  the run removed it, the sweep writes a digest of the evidence it holds,
  unless the driver had already logged the run's ending, or the directory
  awaits an archive retry or an earlier pass handled it. The digest goes to the ledger's `FAILURES.md`
  where a failure ledger is configured and to `runs.failure-log`
  otherwise:
  [how runs and the sweep behave](docs/deployment.md#how-runs-and-the-sweep-behave).

## Building from source

The service binary needs only Go 1.27.2 or later:

```sh
go build -o minos ./cmd/minos
```

To check a build against Minos's own test suites as well, you also need
Node.js (26.12 or later recommended), jq and [just](https://github.com/casey/just):

```sh
just verify
```

### Preview the operator page

From the repository root, run:

```sh
just preview-webpage
```

Open the printed loopback URL and sign in with `minos-preview`. The preview
serves the repository's page with sample data and temporary configuration
files. It needs only the Go toolchain and a browser. If you do not have
`just`, run:

```sh
go test ./internal/webpage -run '^TestServeOperatorPreview$' -v -timeout=0 -args -preview
```

The first page is the preview's controls: keep it open in one tab, and
its links open the page's screens in new tabs. It offers five sets of
sample data:

- **Sample**: every screen populated.
- **Empty**: no repositories or runs recorded.
- **Crowded**: long names and paths, and enough rows to page through.
- **Progressed**: the sample with its live run moved on a stage.
- **Unavailable**: the sample with its live, sweep, archive and ledger
  readings failing.

A setting saved in the preview changes only the preview's temporary
files, and restarting it restores them. Press Ctrl+C to stop it.

## Licence

Copyright © 2026 BFJ Concerns.

Minos is free software: you can redistribute it and/or modify it under the
terms of the GNU Affero General Public License as published by the Free
Software Foundation, either version 3 of the License, or (at your option)
any later version. See [`LICENSE`](LICENSE) for the full text.
