---
description: Turn on the operator's web page, read each of its screens, and change settings from it
---
# The operator's web page

The receiver serves a web page for the operator at the root of its listener
(`http://BOX:8919/` with the shipped `bind`), behind one sign-in. It shows
what needs the operator's attention, the runs in progress and those that
have finished, what the sweep left waiting and why, the failures and
crash evidence the service recorded, and each repository's findings,
walkthroughs and description; and it shows and changes the configuration.
Nothing Minos does depends on the page: a deployment that never opens it
reviews exactly the same.

## Turning the page on

The page is served once the deployment holds an operator credential. Create
one, or write a passphrase of your own into the file:

```sh
umask 077 && head -c 24 /dev/urandom | base64 > /etc/minos/page.credential
```

The shipped `service.toml` already names that file; restart the receiver
after adding the key to a configuration that lacks it:

```toml
[listener]
bind = ":8919"
page-credential-file = "/etc/minos/page.credential"
```

Open the listener's address in a browser and sign in with the file's content.
The credential is the whole gate, so keep it as you would the forge token: it
opens every screen and every enrolled repository's settings. The sidebar's
**Owner access** entry opens an inactive preview of sign-in for
individual repository owners: none can be granted yet. The example grants
name fictional owners and repositories, and the disabled picker lists up to
six repositories from the deployment's configuration. If a repository file
is rejected, the screen shows the error and counts only repositories with
valid configuration.

The sign-in screen draws an animated figure behind the sign-in form. It
pauses while the tab is hidden, and a browser set to reduce motion gets a
still picture.

- A browser stays signed in for 30 days, and each visit in the second half
  of that time renews it. **Sign out** ends the session in that browser.
- Replacing the file's content changes the credential at once, with no
  restart, and signs every browser out. That is also how to end a session
  on a browser you no longer hold.
- The receiver checks at most one sign-in attempt a second, however many
  arrive.
- The listener speaks plain HTTP, so the credential crosses the network in
  the clear at sign-in. Keep the listener to a network you trust, or put a
  TLS-terminating proxy in front of it; behind a proxy that sends
  `X-Forwarded-Proto: https`, the session cookie is marked for TLS only.
- The page shares the listener with the webhook route. Where a forge reaches
  the listener from the internet, have the proxy forward `/hooks/` alone
  unless you mean the sign-in page to be public too.

Without the key the receiver serves no page, and its root answers 404.

## The screens

The sidebar groups the screens under **Monitor**, **History**,
**Reliability** and **Configuration**. A screen holds no state of its own:
it reads what it shows each time it is opened, from the configuration, the
runs directory, the archive host or the forge, so it shows what those say
at that moment. The one exception is the listing of timing sidecars on the
archive host. A timing sidecar is a run's timing record (its stages,
workers, outcome and length), which archiving sends to the archive host
as a `.timings.json` file beside the run's bundle, so it can be read
without unpacking the bundle; [Set up run
archiving](deployment.md#set-up-run-archiving) says how to turn archiving
on. The listing sits behind **Recent runs**, **Timings**, **Run detail** and the
overview's check of recent runs: it is cached for two minutes by default,
and **Recent runs** says when the archive host was last listed. Several screens have nothing to show until the deployment
sets the setting or reaches the host they read:

| Screen | Address | What it reads | What it needs to show anything |
|---|---|---|---|
| Overview | `/` | The configuration, the live runs, the sweep's record, the recent-runs listing | Nothing; its check of recent runs needs `runs.recent-timings-command` |
| Live runs | `/live` | The `minos-run-*` units of the receiver's systemd user manager and their directories under `runs.dir` | A run in progress; `runs.timings-command` for its dispatched workers |
| Queue | `/queue` | `.sweep-deferrals.json` under `runs.dir` | One completed sweep pass |
| Repositories | `/repositories` | The files under `repos/` and the kept descriptions | An enrolled repository |
| Recent runs | `/recent` | The timing sidecars on the archive host | `runs.recent-timings-command` and an archive host |
| Walkthroughs | `/walkthroughs` | The walkthrough records under `<runs.dir>/.walkthroughs/` | A repository with `walkthrough.enabled` on |
| Archives | `/archives` | The bundles on the archive host, and `runs.dir` for retries | `runs.recent-timings-command`, an archive host and a current `archive-receiver` on it |
| Timings | `/timings` | The timing sidecars on the archive host | `runs.recent-timings-command` and an archive host |
| Failure ledger | `/failures` | `runs.failure-log` and `FAILURES.md` in the `runs.failures-repo` checkout | Either of those set |
| Crash salvage | `/salvage` | `runs.dir`, the run units, and the same two failure records | Nothing |
| Settings | `/settings` | `service.toml` and `repos/` | Nothing; changes need write access |
| Owner access | `/access` | `service.toml` and `repos/` | Nothing; it is a preview |

The shipped `service.toml` sets neither `runs.timings-command` nor
`runs.recent-timings-command`; [serving run
status](deployment.md#serving-run-status-to-an-operator-surface) shows how to set both.
The listing behind **Recent runs**, **Timings** and **Archives** reaches the
archive host over SSH through the command `runs.recent-timings-command`
names, and [the archive listing command](deployment.md#the-archive-listing-command) says
what that command is called with and must print.

When a screen cannot read what it is built on, it shows the page's failure
screen in its place, with the error as the service reported it:

- **Overview** and **Repositories** when `service.toml` cannot be loaded
  or the `repos/` directory cannot be read;
- **Queue** when `service.toml` cannot be loaded;
- **Walkthroughs** and **Owner access** when `service.toml` cannot be
  loaded or the `repos/` directory cannot be read;
- **Settings**, and a repository's **Settings** tab, when `service.toml`
  cannot be read as TOML or the `repos/` directory cannot be read. A
  repository whose own file is not valid TOML, or lacks `forge`, `owner`
  or `repo`, shows the not-found screen on its **Settings**,
  **Description** and **Walkthroughs** tabs and the failure screen on its
  **Findings** tab, as below, and **Settings** lists the file as
  unavailable with its error;
- a repository's **Findings** when the configuration cannot be read at
  all, when that repository's own file is rejected, or when the forge
  cannot list the repository's pull requests;
- a repository's **Description** tab when the `repos/` directory cannot
  be read. Where `service.toml` cannot be loaded or the kept record cannot
  be read, the tab shows the error in place of the description;
- a repository's **Walkthroughs** tab when the `repos/` directory cannot
  be read, `service.toml` cannot be loaded, or the directory of kept
  walkthroughs cannot be read. A single kept walkthrough that cannot be
  read is listed as unreadable, with the reason, among the others;
- **Live runs** when `service.toml` cannot be loaded or the live runs
  cannot be read;
- **Recent runs** and **Timings** when `service.toml` cannot be loaded or
  the archive listing fails;
- **Run detail** when both the live runs and the archive listing fail.

Where the error is the configuration's, the failure screen links to
**Settings**, except on **Settings** and a repository's **Settings** tab
themselves, and on a repository's **Walkthroughs** tab when `service.toml`
cannot be loaded there: those show the error with no link. **Settings**
itself fails while `service.toml` cannot be read as
TOML or `repos/` cannot be read; the error the failure screen shows says
which. A screen built on several readings keeps the ones it has and
says which one failed. A rejected repository file leaves **Overview**,
**Repositories**, **Walkthroughs**, **Owner access** and the other
repositories' **Findings** working. The service-wide screens list the
rejected file with the loader's error and use the repositories whose files
are valid. **Findings** shows its own repository's threads. New reviews
are paused for every repository while any file is rejected. See
[Overview](#overview).

**Overview**, **Live runs** and **Queue** keep themselves current while the
browser tab is visible: **Live runs** every 15 seconds, the other two every
30 seconds. The **Auto-refresh** control in the page header pauses the
updates or asks for one at once, and its hover text says how long ago the
screen was last refreshed, kept current while paused. An automatic update
waits while a field on the screen, such as a search box, has the focus.
A failed update leaves the last reading on the screen, and the control
then says the update failed and how old the reading shown is; its hover
text says whether the next automatic try is waiting for the tab to be
visible or for the field to be left. A reading still unanswered after two
minutes counts as failed. A screen that opened on the failure screen tries
again at its interval and shows the screen once a reading succeeds.
Without scripts, the browser reloads those screens at the same intervals.

### Overview

The page opens here. **Needs attention** lists what the operator should
act on, each item with a link to the screen that has the detail:

- a repository file the loader rejected, with the loader's error. While
  any file is rejected, no new review starts for any repository: the sweep
  and each webhook delivery whose event Minos acts on refuse the whole
  configuration, and only reviews already running carry on (see
  [Install and configure](deployment.md#install-and-configure)). The
  repositories whose files are valid are still listed below, and the
  **Queue** keeps the last pass the sweep completed, which soon shows as
  overdue. Repair the file on its settings page where the fault is a
  value the page shows, or by editing it (see
  [Changing settings](#changing-settings)), or remove it;
- live runs that could not be read, or that the service read with a
  warning;
- a sweep record that could not be read, a record with no valid
  completion time, or a last completed sweep more than 15 minutes old,
  which is overdue against the shipped timer;
- a repository the last sweep could not read;
- a pull request whose head admission stopped, or whose state the sweep
  could not read, with any other reasons the sweep recorded for it;
- a run whose timing sidecar was archived in the last 24 hours and that
  failed, ended incomplete or ended non-clean. Six are listed and the rest
  are counted.

With nothing to list, the overview says so and names which runs that
covers: those whose timing sidecars were archived in the last 24 hours, or
only the newest 60 of them where the listing stopped at its limit. A run
whose sidecar was not delivered is not among them; **Archives** lists its
bundle with the sidecar missing. Where a check could not be made
it does not say all is clear: a notice lists what went unchecked, such as
an unavailable sweep record, a partial sweep, no archive listing
configured, or recent runs whose outcome is unknown.

Below that are the run slots in use against `runs.max-concurrent`, how
many pull requests were waiting for a slot when the sweep reached them,
when the sweep completed, the receiver's last recorded event, the
reviews in progress, and the enrolled repositories. The admission
deferral count covers the pull requests admission deferred for reasons
that need no action, such as a draft, a work-in-progress branch, an
admission rule or an open dependency. It leaves out a pull request listed
under **Needs attention**, which any one of its recorded reasons can put
there, and one deferred because Minos already recorded an outcome for its
head.

### Live runs

One card for each run in progress: its pull request, the head it reviews,
how long it has run, every stage with its state, and the workers it has
dispatched with their engine, model, status and time taken. A running
worker's time counts up. Each card links to the run in detail.

The workers come from the run's timing record, which `runs.timings-command`
assembles. Without that setting the card says live worker timings are
off and links to the setting. Where a run's record cannot be read, or the service cannot
settle which directory is the run's, its card says so and the screen's
worker total says how many runs it could not count. With no run in
progress the screen says every slot is idle.

### Queue

What the last completed sweep pass decided about each open pull request it
did not start, and when it completed. The screen lists the repositories
the sweep could not read, the pull requests that need the operator (a
stopped head, or a pull request whose state could not be read), those
waiting for a run slot, and other pull requests that got no new run. The
last group includes heads with a recorded outcome, runs already in
progress, and deferrals such as drafts, work-in-progress branches,
admission rules and open dependencies. Waiting describes the sweep's
reading of the available slots. A search box filters the lists.

A stopped head is one where a review continuation made no progress beyond
the run before it, so admission stopped the attempt without a new
verdict. The screen says so, and that a
[review command](deployment.md#comment-commands) on the pull request
clears the stop; the pull request's other admission rules still apply to
the run that command asks for.
The screen says when no sweep record is available. A missing, unreadable
or malformed record can all produce that message. A readable record with
an invalid completion time still shows the recorded queue.

### Repositories and a repository's screens

**Repositories** lists every enrolled repository with its review mode,
depth, threshold and filing destination, with how many filing path rules
come before it, whether walkthroughs and commit
statuses are on, and the state of its description: off, awaiting the
sweep, written at a commit, failed or unreadable. A repository file the
loader rejects is listed above them with the loader's error, and the
repositories whose files are valid are still listed; while it stands no
repository is reviewed (see [Overview](#overview)). Each listed repository
has four tabs:

- **Findings**: the inline review threads Minos opened on each pull
  request, open, closed and merged alike, ten pull requests to a page, each
  counted as open, resolved, or rejected by the author. A reply counts as
  a rejection by the rule in the [README](../README.md#rejecting-a-finding).
  Totals cover the inline threads the forge returned for that page.
  The screen asks the forge on each visit, through the repository's
  adaptation, and marks a pull request whose threads it could not read.
- **Description**: the [description](deployment.md#repository-descriptions) Minos keeps
  of the repository, with the default-branch commit it describes and when
  it was recorded. It says where `description.enabled` is off, where no
  description has been written yet, where the last attempt failed, and
  where the kept record cannot be read. With scripts on, a component map
  beside the description draws the first seven components it names in
  code spans: paths, which hold a `/` and are up to 36 characters with no
  space, and names of 3 to 27 letters, digits, `.`, `_` and `-` beginning
  with a letter, a bare file name such as `server.go` among them, that it
  mentions at least twice. Connections join only components on the map. Its
  connections are the map's reading of the description's prose, not
  connections the description declares. Under **How the components
  connect**, a paragraph or list item such as "`server` calls `store`" draws an
  arrow, and one naming components without such wording joins them
  without a direction; under **Layout**, an entry such as "`server.go`: `handleHook`"
  joins the two. Pointing at or clicking a paragraph picks out the
  components it names on the map, and the map's components and
  connections pick out their paragraphs. A
  description that names fewer than two such components has no map.
- **Walkthroughs**: the repository's part of the **Walkthroughs** screen.
  Where the repository's records cannot be read, the tab shows the
  failure screen.
- **Settings**: the repository's settings, as under
  [Changing settings](#changing-settings).

### Recent runs

Every run whose timing sidecar was archived in the last 24 hours, up to
60, newest first, with its
outcome, how long it took and, where the run recorded one, why its review
was skipped or why it failed, with an excerpt of its report. Buttons filter
by outcome: clean, changes requested, failed or incomplete, superseded or
other, and review skipped. A run whose review push inspection skipped
counts as skipped whether it ended clean or with changes requested. A
sidecar written without a duration shows the span of the activity it
recorded instead. The sidecar is sent after the run's bundle and only on a
best effort, so a run whose sidecar was not delivered is missing here and
in **Timings**, while **Archives** lists its bundle. The screen says when
the archive host was last listed: the listing is cached as
`/runs/recent`'s is, and the same cache serves **Timings**, **Run detail**
and the overview's check, so a screen opened again within the cache's
time shows the same answer, or the same error. Without
`runs.recent-timings-command`, the screen says run history is not
configured and links to the setting.

### Run detail

Reached from a live or recent run, at `/runs/<unit or archive name>`. It
shows the run's stages, every worker it dispatched with engine and model,
a waterfall of those across the run, the phases the workers fall into,
and, for a finished run, how it ended and its report. It finds a run only
while it is live or among the newest 60 whose timing sidecars were
archived in the last 24 hours; an older one is out of view, and the screen
says so. Where the live reading failed but the archive listing holds the
run, the screen shows the archived run with the live reading's error above
it. Where a reading failed or the archive listing is not configured, and
the readings it has do not hold the run, it says the run's location is
unknown and why. Where both readings failed, the failure screen shows both
errors.

### Kept walkthroughs

The walkthroughs kept for the pull requests of every enrolled repository,
listed newest first. The screen opens on the newest; choose another from
the list to read it. A walkthrough shows its overview, the range the review
read, the groups of what changed with the files each touched, and its
sequence diagrams, with the models that wrote them. Without scripts a
diagram is a numbered list of steps. With scripts on, a diagram of two or
more participants is drawn in the list's place. Where the diagram's
frame is wide enough, it is a sequence chart: clicking an arrow or using
the previous and next buttons picks out one step, and clicking a
participant picks out its exchanges, with the other exchanges dimmed but
still shown. Where the frame is narrower than 520 pixels, or than 104
pixels for each participant, it is a numbered list of the exchanges, each
naming its two ends; clicking one or using the buttons picks out one
step, and there are no participants to choose. A walkthrough is kept
only while the pull request is open (see
[Walkthroughs](deployment.md#walkthroughs)). With none kept, the screen
says how many repositories with valid configuration have
`walkthrough.enabled` on. It reports rejected configuration files and
repositories whose records cannot be read, and shows the records it has.

### Archives

The run bundles the archive host holds, 100 to a page, newest first, each
with its pull request where the timing sidecar names it, its outcome,
whether its sidecar is there, when it was archived and its size; older
pages follow. Beside them, whether an archive command is configured and
how many run directories under `runs.dir` wait for an archive retry.

The bundles are listed by the `inventory` request of
`scripts/archive-receiver` on the archive host. Where the listing fails,
the screen says the bundle listing could not be read, with the error. A
refusal by the archive host carries its reason after
`archive-receiver: refused:`. `unknown request inventory` comes from an
`archive-receiver` older than the one in this release:
[install the current one](deployment.md#install-and-configure) on the
host. `destination is not a directory` means the destination its
`authorized_keys` line names is missing or is not a directory, and
`could not enumerate destination` that it could not be listed. Its
`inventory` request uses GNU `find -printf` and `stat -c`. Without
`runs.recent-timings-command`, the screen says the archive listing is not
configured and links to the setting.

### Timings

The timing records of the runs **Recent runs** lists, compared: the median
and 95th-percentile run length (of runs that recorded one), each phase's
median and longest wall time, each engine and model's worker count,
median and longest time and failures, and each run's slowest worker with
a link to its waterfall. The straggler count covers phase records where
the slowest worker took at least twice the phase's middle worker time and
at least a minute longer. With an even number of timed workers the
middle time is the upper of the two middle values, so a phase of two
workers is never counted. A run without a recorded duration may show the
span of its recorded activity and is excluded from the run duration
percentiles. The screen uses the same listing as **Recent runs**, and
without `runs.recent-timings-command` it too says run history is not
configured and links to the setting.

### Failure ledger

The failure entries recorded as `timestamp=… pull_request=… head=…
stage=… cause=…` lines in `runs.failure-log` and in `FAILURES.md` of the
`runs.failures-repo` checkout, newest first, with counts for the last day
and week and the stage that failed most this week. Filters narrow by stage
and a search box by text. The run body writes its entries to the file
`MINOS_FAILURE_LOG` names, so the screen shows them only while that and
`runs.failure-log` are the same file, as shipped. With neither setting,
the screen says failure logging is not configured and links to
`runs.failure-log`.

### Crash salvage

The run directories under `runs.dir` that no live unit or pending
continuation holds, which the next sweep will pick up: each with its pull
request and whether it waits for an archive retry, for salvage, or for
cleanup after salvage. The pull request comes from the run's own record
or, where that names none, from matching the unit's name to an enrolled
repository. Only where both fail is it read from the unit's name alone,
and then it is marked so, with the owner and repository joined by a hyphen
as the name spells them. Below them, the 20 newest crash digests the
sweep recorded in the failure log or the ledger checkout, including any
not yet pushed. The reading can be out of date as soon as a sweep starts.

## Changing settings

**Settings** organises `service.toml` into two sections of named groups.
**Service configuration** holds the identity and bot account, the web
server and authentication, each forge, capacity and concurrency, and
storage, logs and archiving. **Default settings for all repositories**
holds what every enrolled repository inherits: review behaviour, pull
request filtering, feedback and filing, walkthroughs and context, output
and formatting, model routing and specialist overrides. Each enrolled
repository has a settings page of its own,
reached from **Repositories** or from the repository-specific settings
links on **Settings**, showing whether each setting is overridden in the
repository's file, inherited from `service.toml`, or at its built-in
default. Open a setting to change it with structured controls — toggles,
described options, checklists, and labelled fields — or to reset it so the
next level out applies again. Each expanded setting also shows the key
and file a hand edit would change — a repository default on **Settings**
sits under `repositories.` in `service.toml`, except the model routing,
which sits at the top level — and the search box matches plain-English
names, descriptions, and keys alike. Buttons beside it narrow the list to
the settings a file sets, those at their default, or, on a repository's
page, those it takes from `service.toml`. A repository's page also has an
**Execution** group for the supervisor script its runs start with. A model
routing role left unset shows
the route it takes on this deployment, read from the engine seeds
`run-body.env` in the configuration directory sets; where that file names
neither, the card gives the route with both engines and the route with one.

- A setting shows the value in force. A value the loader reads as the
  default, such as a review mode set to the empty string, is shown as that
  default and not as invalid. A value its control cannot show, such as a
  switch set to something other than `true` or `false`, is named in a
  warning with no choice made for it, so saving the card unchanged is
  refused rather than written as a choice you did not make.
- A change is written to the same file you would edit by hand, `service.toml`
  or the repository's file under `repos/`. The surrounding comments and
  layout stay where they are. Replacing or removing a multiline value can
  discard comments inside it. The receiver needs write access to the
  configuration directory and `repos/` and reports a refusal if it lacks access.
- The service's loader validates the edited file before saving it. The
  setting stays open with the reason if the loader refuses the change.
  A fault the loader finds in another file does not block the change, so
  a file the loader refuses for a value its page shows can be repaired on
  that page. The settings page shows where the loader stopped if the
  current configuration fails to load. Some faults have to be mended by
  editing the file:
  - a key the loader does not know, outside a table the page edits whole,
    which no page lists, so the page cannot remove it and every change to
    that file is refused while it stands;
  - a `service.toml` that is missing, unreadable or not valid TOML: until
    it is mended, no settings page shows anything;
  - a repository file that is not valid TOML, or that lacks `forge`,
    `owner` or `repo`, which has no settings page and is listed on the
    settings page as unavailable.

  An unknown key inside a structured table, such as `admission`, can still
  be repaired on the page: when a structured setting holds unrecognised
  keys or unexpected types, it opens automatically in raw TOML mode showing
  the whole table as the file has it so you can delete the bad key and save.
- A change applies to the next review run, since the sweep, each webhook
  and each run read the files afresh. The page says where a setting requires
  restarting the receiver service, or sizes the runs slice and needs
  `minos install-units` and a systemd reload.
