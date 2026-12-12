# Minos

Minos is a pull-request review service. An authenticated webhook or the
periodic sweep starts a run. The `run-body` supervisor starts the scripted
driver and records a configuration failure if the driver or a required
judgement module is missing.

## Layout

- `cmd/minos` — the service binary.
- `internal/shell/` — the Go service: webhook receiver, sweep, run
  lifecycle, configuration and the `minos forge` commands a run uses.
- `internal/webpage/` — the web page the service serves its operator: the
  one sign-in, the layout, the stylesheets, scripts and fonts under
  `static/`, and a Go file and a template for each kind of screen, listed
  in `pages` in `webpage.go`; the service's settings page and a
  repository's share `settings.go` and `settings.html`, and the
  walkthroughs screen and a repository's share `walkthroughs.go` and
  `walkthroughs.html`. A page reads through `shell.StateReader`
  (`internal/shell/state_reader.go`) and changes a setting through the
  configuration writer (`internal/shell/settings_write.go`), and the
  service never imports it.
- `internal/forge/` — the forge protocol: the adapter that runs a forge's
  adaptation scripts and the write guards and markers built on it.
- `internal/product/` — the status vocabulary Minos writes on a pull
  request, the head-and-target record a review body carries and the
  summary comment's record, which binds a state to a head.
- `workflows/` — the Ensemble review workflows, their Node modules and tests.
- `workflows/review-briefs/` — the Markdown prompts the review legs
  receive; its `README.md` maps each file to its stage and slots.
- `workflows/run-driver.mjs` and `workflows/run-steps/` — the scripted run
  driver and its steps, one module each. The driver carries the run from
  claim to close, asking one-shot stages for judgements. A run
  ends `clean`, `changes-requested`, `incomplete`, `superseded` or
  `continuation` (`workflows/run-endings.mjs`) and writes the ending to
  the run directory's `lead-complete` by the completion rule below.
- `workflows/judgements/` — the one-shot judgement stages, each a prompt
  and a definition of one name; its `README.md` says what a stage is, how
  one runs and how one is replayed on a recorded input.
- `workflows/publication-templates/` and `workflows/publication-layout.mjs`
  — the templates that lay out the summary comment, the review body and
  the finding comments, and how a repository's `[output]` settings replace
  a template or switch a part off. The parts themselves are composed in
  `workflows/summary-comment.mjs` and `workflows/finding-presentation.mjs`;
  the directory's `README.md` maps each template to its composer, slots and
  the parts every layout must show.
- `workflows/compose-summary.mjs` — the same composer for the service,
  which writes the summary comment itself where no run holds the head:
  `composeSummaryText` (`internal/shell/summary_compose.go`) asks it
  through `scripts/run-body/compose-summary`, and its caller keeps plain
  words of its own for when no text comes back.
- `runtime/` — the vendored Ensemble runtime (below).
- `scripts/adaptations/` — one directory of forge scripts per forge
  (`forgejo`, `github`).
- `scripts/` — provisioning, the runtime installer and the on-box per-run
  driver (`run-body/`).
- `deploy/` — the shipped systemd units and configuration.

## Run completion

The driver writes its ending to the run directory's `lead-complete`
(`recordCompletion` in `workflows/run-driver.mjs`) after the `recordFailure`
and `withdraw` closing duties and before `writeWalkthrough`:

- `clean` or `changes-requested`: always written, whatever the closing
  duties did.
- `continuation`: always written. `recordFailure` and `withdraw` both
  return at once for it, recording and withdrawing nothing.
- `incomplete` or `superseded`: written only where `recordFailure` and
  `withdraw` both returned without throwing.

`on_exit` in `scripts/run-body/run-body` reads it and decides the run's
exit status and its entry in the failure log `MINOS_FAILURE_LOG` names
(`docs/deployment.md`). In the usual case a
run that wrote `clean` or `changes-requested` exits 0, even where the
driver exited non-zero, and one that wrote no ending and recorded no
failure of its own is logged at `run-driver`; `on_exit` decides every
other case, archiving included.

## Product boundary

- Minos reviews; it does not repair and it does not merge. A run never
  builds or tests the reviewed change, never syncs the branch with its
  target, never writes to the pull-request branch, and dispatches no agent
  to modify the reviewed code. Fixing and landing belong to the author,
  and the forge's own CI is the build evidence.
- The driver invokes the Ensemble review workflows through the
  installed launcher and adjudication wrapper (`workflows/review.js`, then
  `workflows/review-briefs.js` for the reviewed repository's `.review/`
  briefs). In the main review an exploration leg plans the review and
  concern specialists propose findings over the selected range; a
  repository whose `review.mode` is `quick` gets `workflows/quick-review.js`
  in its place, where general reviewers with no concern propose, divided
  into shares only when the reviewer given the whole change judges it too
  large for one (`workflows/review-mode.mjs`). Under `automatic` the
  scripted driver asks the `review-mode` judgement stage which of the two
  a head gets, except where a carried verdict already settles it. A stage
  that gives no usable answer leads to the specialist review. If the
  supervisor stops the stage, the run ends incomplete.
  In the brief stage a planner selects the briefs the change gives work to and
  divides them into units, each proposed on by its own leg.
  Both then merge, where one leg groups the findings one fix would
  resolve, and verify, where verifier legs give each merged finding one
  verdict — `confirmed`, `refuted` or `unsettled`. A verdict whose
  `outsideFact` names a fact from outside the repository is `unsettled`
  whatever its `verdict` field says (`findingDisposition`). Only a confirmed
  finding is a defect; a refuted one reaches no surface; an unsettled one
  is never a defect and is filed as an open question to a `file`,
  `directory` or `issue` destination only, the pull-request-comment and `none` kinds
  dropping it (`workflows/finding-disposition.mjs`,
  `workflows/filing-destination.mjs`). The brief stage reports a skipped
  concern as skipped, never as passed.
- A finding's `removed` (`findingShape` in `workflows/review-contracts.mjs`)
  says whether its `path` and `line` are a line of the head (`false`) or a
  line the change deleted (`true`), numbered in the file at the merge base
  of the reviewed range's target and head. Publication places a removed
  line only on the old side of the pull request's diff, or folds the
  finding into the review body naming the commit that numbers the line
  (`anchorReviewComments` in `internal/shell/review_anchoring.go`).
  Every other place a finding names is text in the grammar of
  `workflows/finding-places.mjs`: `path:line` for a line of the head,
  `path:line (removed)` for a removed one, and an unmarked place reads as
  a line of the head. A filed entry on a removed line has `"removed"` as
  the last part of its marker's identity (`filingMarker`).
- The workflow dispatches every leg on the engine its role's routing
  names, and a specialist on its concern's where `[routing.concerns]` sets
  one (`workflows/concern-routing.mjs`). With both engines provisioned, the
  default routing (`workflows/role-routing.mjs`) proposes on Codex
  (`gpt-6.2-sol`) and verifies on Claude (`claude-opus-5-5`), both at medium
  effort, so a finding is verified by the family that did not
  propose it, a verifier's own new finding and a finding from a concern
  routed to the verifier's engine included. `[routing]` can put the
  proposer and verifier on one engine, and then that pairing no longer
  holds. A repository's own `[routing]` replaces each role or concern it
  sets. An unfinished required leg or a missing verdict on an assigned
  finding makes the run incomplete. No review is published and no clean
  status is set. Discoveries inherit a brief only under its rule and
  within its directory. The merge compares discoveries with confirmed
  and unsettled findings in earlier rounds and the main review. If this
  comparison fails, each discovery proceeds separately. New claims in
  the final round remain unverified observations (`verificationObservations`).
- Push inspection reads the change to choose whether to skip review,
  review the increment since the head Minos last finished on, or review
  the whole pull request. The scripted driver calls the push-inspection
  judgement stage, which chooses among the outcomes the repository's `push-inspection.outcomes` setting allows
  (`MINOS_PUSH_INSPECTION_OUTCOMES`; all three by default, `full` always
  among them). The driver's stage is also shown the blocking findings
  Minos raised on earlier heads of the pull request, resolved threads
  among them and none raised on the inspected head
  (`earlierBlockingFindings` in `workflows/run-steps/inspect-push.mjs`).
  It may check a small change itself, an earlier finding's remedy among
  the things it reads the change against, and answer `no-review` where it
  finds nothing a reviewer would raise; what counts as small is the
  stage's to judge and no script sets a threshold. Its answer is still
  only an outcome and a reason: it publishes no finding, and a problem it
  sees is found and verified by the review it sends the head to. That earlier head is known by the
  content of the pull request's files, not by its commits (`minos forge
  earlier`), from a record kept under the runs directory when a finished
  summary comment is written. The record
  is a cache: without it, `minos forge earlier` takes the last finished
  head the summary comment's record names, and where the record names
  none looks among the newest 20 of the pull request's commits, never the
  current head, for one
  carrying a terminal Minos review (approving or requesting changes) or,
  with commit statuses on, a clean Minos status. Where none qualifies
  there is no earlier head, and push inspection chooses between
  `no-review` and `full` (`availableOutcomes` in
  `workflows/run-steps/inspect-push.mjs`); `no-review` is closed where
  a `.review/` brief engages the author's change, unless nothing changed
  since the earlier head.
- The pull request's review carries only what blocks it. A confirmed
  finding that neither blocks nor takes a class is advisory and goes to
  a filing destination — by default `pull-request-comment`,
  a separate comment review on the pull request
  (`internal/shell/config.go`) — as do unverified observations from the last round
  or outside the change where that destination is a `file`, a `directory` or an `issue`.
  The repository's ordered `filing-rules` choose the destination: the
  first rule with a glob matching the finding's own `path` takes it, and
  `filing-destination` takes the rest and every configuration diagnostic
  (`workflows/filing-rules.mjs`, `MINOS_FILING_RULES`). Everything below
  about a destination holds for each destination on its own. Unverified
  material (observations and unsettled findings) is held back by place,
  an exact path, line and removed mark, so a removed line and the head's
  line of one number are two places (`placeKey` in
  `workflows/finding-places.mjs`): a round files at most one such entry for a
  place, unsettled ahead of observation, and none at any place a
  confirmed finding of the round names, at the present-head place of an
  earlier blocking finding that still stands (the `earlier-findings`
  stage's `standsAt`; a finding
  raised on this head keeps its published place), or at a place an entry
  already at the destination holds (`workflows/unverified-entries.mjs`,
  `compose-review-publication.mjs --outstanding`, `heldPlaces` in
  `workflows/filing-destination.mjs`). Place does not tell a problem whose
  lines moved or that two legs anchored a line apart, so the scripted
  driver puts the entries place leaves to the `filing-repeats` judgement
  stage with what the destination holds
  (`workflows/run-steps/settle-filing-repeats.mjs`), and one the stage
  calls a repeat, of an entry on file or of an entry before it in the
  round, is held back (`compose-review-publication.mjs --held-back`).
  Where a destination cannot be read or the stage gives no usable
  answer for it, none of the round's unverified material bound for that
  destination is filed and the report says why. The verdict is
  unaffected. Where the supervisor stops the stage, the step rethrows, and the run ends incomplete with no
  review published, never `superseded`: a supervisor stop is no
  head-moved error (`movedHead`).
  A finding in one of the three never-gating classes stays in the run
  record alone: a gap the pull-request description declares as known or out of scope
  (`declared-out-of-scope`),
  a request for a safeguard against something the project is not shown to
  face, or a fault in logic that exists only to guard such a thing, where
  the classification stage weighs that and judges the finding a call for
  the same protection (`speculative-hardening`), and a restatement of a
  finding the author already has or, for a finding below the threshold,
  of an entry the filing destination already holds (`already-raised`)
  (`workflows/compose-review-publication.mjs`). The classification stage
  is shown the entries for that at the destinations the round's findings
  would be filed to, each under a heading naming its findings where there
  are several, and a finding restates only an entry at its own
  (`filedEntries` in `workflows/run-steps/classify.mjs`). The one exception is a
  repository that sets `review.file-safeguard-requests`, off by default:
  its `speculative-hardening` findings go to the filing destination as
  safeguard requests, each marked as no defect.
- Classification determines the verdict. The scripted driver calls the
  verdict-classification judgement stage. The configured severity threshold
  informs the judgement. The stage uses the digest and fail-closed
  decision validation in `workflows/verdict-classification.mjs`. An answer
  that validation refuses is asked for once more on the same input; a
  second refusal or a failed stage ends the run incomplete
  (`workflows/run-steps/classify.mjs`).
- The forge carries the durable result through the current head's review,
  reactions and `Minos` status. The status is a best-effort write,
  informational only — it never serves as a required check. Scratch data
  may disappear with the run.
- A repository with `description.enabled` on has a description kept of
  it, written by the `repository-description` stage from its default
  branch. The sweep asks of current forge state whether one is due
  (`internal/shell/describe.go`) and starts a `minos-describe-` unit,
  which is no run and takes no run place; a run is handed a copy of the
  kept record, shown beside the guidance and never as the project's
  intent to the legs that plan, propose and verify and to the judgement
  and walkthrough stages. The merge
  leg and the `earlier-findings` and `filing-repeats` stages are shown
  none.
- A repository with `walkthrough.enabled` on gets a walkthrough of the
  pull request in the summary comment of each head the scripted driver
  reviewed and finished (`workflows/walkthrough.mjs`, the
  `write-walkthrough` closing duty), and sequence diagrams inside it with
  `walkthrough.diagrams` on too. The duty runs after `withdraw`; a fault
  in either stage is an anomaly in the report and never changes how the
  run ended. The service keeps the last one per pull request beside its
  other records and names it in `MINOS_WALKTHROUGH_RECORD`.
- Each pull request has one summary comment: a conversation comment the
  service creates at the first claim and edits in place ever after
  (`minos forge summary`, each adaptation's `guarded-write-summary`). Its
  first line is the summary record (`internal/product/summary.go`), which
  names a head and its state — inspecting, reviewing, clean, changes
  requested, incomplete or stopped — and, in any state but clean or
  changes requested, carries forward the last head a run finished on
  from the record it replaces, where that record names one (`Next`,
  `LastFinished`). A stopped record therefore names the head it stops as
  finished only where the record before it did. Only admission writes
  `stopped`, and a stop is no judgement: a review command counts a
  stopped head as judged only where the record's last finished head is it
  or a Minos review judged it (`headJudged` in
  `internal/shell/comment_commands.go`). The driver names the state and composes the text. The command writes the
  record and the text.
- Webhooks and the sweep both reconcile current forge state. The
  completion marker is head-bound — the summary record saying clean,
  changes requested or stopped of the current head; where the record
  names another head, or is unfinished and older than the evidence, a
  terminal Minos review of the head, or else the latest Minos status
  written on it for this pull request when that status is clean or
  attention and the repository writes commit statuses (`headCompletion`
  in `internal/shell/service.go`) — and any
  head movement is the author's, spending the marker. The run writes its
  own statuses. Admission stops a continuation that made no progress
  beyond its predecessor (`stopStalledContinuation` in
  `internal/shell/spawn.go`): the summary record says the head is
  stopped, which holds it with the commit status off as with it on, and
  carries the last judged head on as a later head's baseline; with the
  status on, admission writes `attention` as well. A stop whose summary
  is written is carried through on a later pass where it stopped short
  (`finishStoppedHead`), so its handoff never outlives it. A failed
  `attention` write is logged with `stage=stop-status` in
  `runs.failure-log` and tried again on a later pass while no run of the
  pull request is live; it holds back neither the in-flight marker's
  removal nor a run a review command asks for (`carryStopThrough`).
  Which pull request a
  status was written for is the adaptation's reading of its address
  (`forge.Status.PullRequest`), and every reader of a status keeps to its
  own pull request's.
  `runs.max-concurrent` caps how many runs are live at once.
- A conversation comment from a user with write access can ask for a
  review, a full review or a skip (`internal/shell/comment_commands.go`).
  Admission reads the commands from the forge on every pass, after the
  rules: a waiting review command spends the head's completion marker and
  narrows the run's `MINOS_PUSH_INSPECTION_OUTCOMES` so it never chooses
  `no-review`, and a newest skip defers the pull request.
- Minos carries no sandbox of its own: whatever isolates the deployment is
  the security boundary, and the docs recommend a dedicated container or
  VM without requiring one. Run-scoped containment layers, policy gates
  and health bookkeeping stay out by design. The continuation handoff,
  with the progress record that lets admission stop a stalled
  continuation, is the run-lifecycle state the service keeps.

## The vendored Ensemble runtime

`runtime/ensemble.mjs` is a vendored copy of the `ensemble-workflow`
skill's bundle, pinned by `runtime/ensemble.mjs.sha256` and described by
`runtime/ensemble.source-version`. It tracks that bundle: refresh it when
it drifts rather than letting it age, because the review workflow runs on
whatever is vendored here, not on whatever the skill ships.

A refresh moves every pin with the bundle — the checksum file, the
source-version, and the installed-digest pin in
`internal/shell/run_body_test.go` — and preserves the file's executable
mode, which refreshes have lost before. The repository gate is the check
that matters: the runtime load-checks each
workflow's free identifiers against Node globals plus the hook bindings,
and the divergence gate
(`workflows/runtime_bundle_compatibility_test.mjs`) drives the shipped
workflow shapes through the installed bundle's own validator surface, so a
bundle that renamed an agent option or changed the accepted schema shapes
turns it red.

## Commands

- `just verify` runs formatting, shell syntax, vet, tests and build. It is
  the gate: CI runs this same recipe, so a green run here means CI's checks
  passed.
- `go test ./internal/shell -run '<TestName>'` runs a focused shell-package
  test.
- `node --test workflows/review_test.mjs` drives the review workflow's
  decision logic against synthetic run results and fixture briefs.
- `just preview-webpage` serves the web page on loopback with sample data
  and temporary configuration until interrupted, and prints the address
  and the sign-in credential.
- `node --test internal/webpage/script-tests/*_test.mjs` runs the web
  page's scripts under `internal/webpage/static/js/` (`app.js`,
  `walkthrough-flow.js`, `motion-surfaces.js`) on screens the sample-data
  preview renders or on a page the test writes, inside a stand-in
  document (`page-document.mjs`) with a clock and a network the test
  drives. It builds the webpage package's test binary, so it
  needs the Go toolchain.
