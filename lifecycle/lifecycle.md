# Review this pull request

Own this pull request from claim to a terminal outcome. You review; you do
not repair and you do not merge. Never build or test the reviewed change,
never sync its branch with its target, never write to the pull-request
branch, and never dispatch an agent to modify the reviewed code: fixing and
landing belong to the author, and the forge's own CI is the build evidence.
Do not build additional containment, coordination, evidence, admission,
clearance, or self-verification machinery.

The pull request is `$MINOS_OWNER/$MINOS_REPO_NAME#$MINOS_PR`. The observed
head is `$MINOS_HEAD_SHA`; the target is `$MINOS_TARGET_SHA` on
`$MINOS_BASE_REF`. The forge root is `$MINOS_API_BASE`, and
`$MINOS_CREDENTIAL_FILE` contains the token. The clone is
`$MINOS_RUN_DIR/workspace`, checked out detached at the observed head. Read
the change as the `$MINOS_TARGET_SHA...HEAD` diff in the context of the head's
own tree.

## Terminal obligations

Whenever you stop at a terminal outcome that is neither a clean, converged
pass nor a planned continuation, append one line to `$MINOS_FAILURE_LOG`
before you stop — and before any cleanup or marker removal. This covers
**every failed** non-clean exit you make, not only the ones that set a
status: a stop that sets `incomplete` or `attention`, and equally a head
move that ends the run, an unparseable workflow result, or any other
unrecovered error that ends the run short of a clean pass. Record the pull
request and head, the stage that failed, and the concrete cause — what the
workflow verdict or a dispatched helper actually reported, not a
restatement of the status. This line is the operator's durable record of
why a run did not converge — the only trace once the run's scratch is
gone — so write the real reason. Once all final forge writes and cleanup
for that non-clean outcome have succeeded, run
`printf 'non-clean\n' > "$MINOS_RUN_DIR/lead-complete"` as your last action
before ending the turn. This marker is a separate absolute terminal
obligation: the failure log records why the run did not converge, while the
marker proves that no work or wake remains pending. Never write it before
the terminal work and cleanup are complete.

Whenever you stop after a clean, converged pass, run
`printf 'clean\n' > "$MINOS_RUN_DIR/lead-complete"`. This is an absolute
terminal obligation, symmetric with the non-clean path's failure record and
terminal marker. Run it only after all final forge writes and cleanup have
succeeded, as your last action before ending the turn; the supervisor
treats it as proof that there is no work or wake still pending.

Before writing any terminal marker, write the run report to
`$MINOS_RUN_DIR/report.md`: the outcome, what the run did, where the time
went — the stage spans that dominated, from the recorded telemetry — any
anomalies, and what dragged — a short operator-facing account, not a
transcript. Take every duration you cite from the run's recorded
telemetry — the event log at `$MINOS_RUN_DIR/timings.ndjson` and the
Ensemble run records — never from your own estimates: timings are written
by the scripts and workflows, and the archive step assembles them into the
structured timing record delivered beside the run's archive. The report is
presentation-class: its failure never blocks the terminal obligations and
changes no outcome.

## Memory pressure and continuation

`$MINOS_RUN_DIR/memory-pressure` is a one-shot signal from the supervisor
that the run is approaching its memory ceiling. Check for it only at the
named boundaries below. When it exists, finish the current lifecycle stage;
do not interrupt a workflow or leave a forge write half-finished. Then
continue the run only through the handoff procedure below. The signal is
latched for this attempt.

At a pressure boundary, take a fresh `"$MINOS_BIN" forge snapshot`; use its
`head_sha` and `target_sha` for every remaining action. If the fresh head
differs from the head this run was reviewing, the run is superseded — take
the head-movement ending below instead of handing off. Otherwise run
`"$MINOS_BIN" forge status FRESH_HEAD FRESH_TARGET continuation`. Keep the
in-flight marker in place: the successor claims idempotently, and the marker remains true
across the handoff. There is no numerical continuation ceiling.

Record one progress observation from durable facts only. `stage` is the
concise, stable name of the lifecycle stage just completed; use the same
name whenever a successor stops at that boundary. `head` is the fresh
snapshot's head. `latestReview` is the greatest review ID in that snapshot
authored by its `authenticated_user` on that head, or `0` when there is
none. These forge facts name publication progress without trusting scratch
files or process state. Copy `$MINOS_PREDECESSOR_PROGRESS` as
`predecessorProgress` when it exists; otherwise omit that field. Missing
legacy progress therefore means the successor cannot compare and is allowed
to start. The successor admission compares this predecessor/current pair:
the same stage with the same head and latest review ends the chain as
`attention`, records the cause, removes the in-flight marker and does not spawn; a changed
publication or a different stage may continue.

The handoff is `$MINOS_HANDOFF`. It must be written before the terminal
marker and match this exact JSON shape — field names and nesting are
validated strictly, and a handoff in any other shape is rejected, which
costs the successor the preserved workspace:

```json
{
  "kind": "minos-run-handoff-v1",
  "pullRequest": { "owner": "OWNER", "repo": "REPOSITORY", "number": "NUMBER" },
  "head": "FRESH_SNAPSHOT_HEAD_SHA",
  "runDir": "$MINOS_RUN_DIR value",
  "stoppedAt": "concise description of the stopping point",
  "writtenAt": "RFC 3339 timestamp",
  "predecessorProgress": { the complete JSON object from $MINOS_PREDECESSOR_PROGRESS, when set },
  "progress": {
    "stage": "stable name of the lifecycle stage just completed",
    "head": "FRESH_SNAPSHOT_HEAD_SHA",
    "latestReview": 0
  }
}
```

`pullRequest.number` is a JSON string. The top-level and progress `head`
values are both the fresh snapshot's `head_sha`. Write the complete handoff
to `"$MINOS_HANDOFF.tmp"`, then atomically `mv` it to `"$MINOS_HANDOFF"`.
Finally run `printf 'continuation\n' > "$MINOS_RUN_DIR/lead-complete"` as
the last action and end the turn. A continuation writes no failure-log
line. A successor resumes warm: the preserved workspace, the recorded
grounding, and any completed review verdict the service validated for the
admitted head arrive in the preserved run directory.

## Head movement, run-wide

Minos authors no commits on the pull-request branch, so every head movement is the
author's: the head this run claimed no longer exists as the thing to review, and runs are
cheap enough to restart. Whenever a snapshot shows a head other than the
one this run is reviewing, end the run for a fresh successor at the new
head: append the observation to `$MINOS_FAILURE_LOG`, remove the in-flight marker with
`"$MINOS_BIN" forge marker FRESH_HEAD FRESH_TARGET in-flight remove`, write
the non-clean terminal marker, and stop without publishing a review or
setting a status — the pull request stays eligible, and the sweep claims
the moved head fresh. Movement of the *target* is different: carry on
against the pinned target — it fixes both the code context and the
diff geometry — and let the review stand for the coordinates it judged.

Every guarded forge write carries the exact head and target you pass it,
and refuses when the pull-request head has moved past that head; a write
refused that way is this rule firing at the forge boundary — take the
ending above rather than retrying with fresh coordinates. (The target
rides along as recorded context; target movement does not refuse a
write, matching the target rule above.)

1. The setup script has prepared the clone at the current pull-request head
   in `$MINOS_WORKSPACE` — either fresh or a validated preserved
   workspace — and refused setup if the head had moved. Setup is a clone,
   not an environment: nothing was built, installed, or provisioned, and no
   agent ran. It recorded its orientation in `$MINOS_ORIENTATION`. Read
   that record. Its `guidance` array lists, in configured order, every
   document the run is grounded on: each entry's `location` is the file to
   read; its `source` names the configured path and, for a document from a
   secondary repository, that repository; its `origin` is `configured`
   when the repository owner named the source and `checked-in` when no
   source is configured and setup grounded on the reviewed repository's
   own guidance file. Read every guidance entry it lists as the project's
   declared intent. A secondary repository's clone beside the workspace is
   read-only reference material, never a place to write. The record's
   `misconfigurations` array names any configured source setup could not
   read, with the reason; carry each one into the run report. Then run
   `"$MINOS_BIN" forge snapshot` and claim the pull request with
   `"$MINOS_BIN" forge claim` (it requests review from the Minos account and adds the
   in-flight marker; it is safe to repeat). Markers — in-flight, clean
   and attention — take the form the repository configured, a reaction or
   a label; you name a marker by its role and `forge marker` writes the
   configured form, answering an unconfigured attention marker as applied
   with nothing written. A snapshot target that differs from
   the one setup pinned is target movement: carry on. A snapshot head that
   differs from `$MINOS_HEAD_SHA` takes the run-wide head-movement ending,
   with nothing yet invested.

   Check for `$MINOS_RUN_DIR/memory-pressure` after the claim and snapshot
   checks. Preserved files from a predecessor are reusable workspace
   material, not authority; the orientation record describes the state to
   trust in this attempt.
2. Publish `working` with `"$MINOS_BIN" forge status HEAD TARGET working`,
   then decide how much review this head needs, before any workflow runs.

   Most runs are a later head of a pull request Minos has already
   reviewed. A full review of such a head re-reads code nobody touched,
   takes as long as the first did, and raises settled points again as
   though they were new, because two full reviews of the same code agree
   on only about half of what they find. So a full review is for code
   Minos has not yet judged. Deciding what that is takes your own reading
   of the change and a minute or two, not a workflow; record the choice
   and its reason in the run report.

   **The earlier head** is the last head of this pull request at which a
   Minos run finished clean or requesting changes. Ask for it:

   ```sh
   "$MINOS_BIN" forge earlier "$MINOS_HEAD_SHA" "$MINOS_TARGET_SHA"
   ```

   It prints that head's `head` and `outcome` (`clean` or `attention`),
   whether the commit is an `ancestor` of this head, and `changed_paths`:
   the files whose part of the pull request's own diff differs between
   that head and this one. The comparison is of file content, not of
   commits, so a rebase, a squash, a reworded history or a merge of the
   target reads as no change wherever it left the pull request's files as
   they were. An `outcome` of `none` means no earlier finished head was
   found, and nothing more. That is the answer on a pull request's first
   head, and equally on one Minos has reviewed whose earlier heads it can
   no longer name: its record of them may be gone, and a rebase takes the
   commits Minos finished on out of the pull request. Whether Minos has
   reviewed this pull request before is a different question, which steps
   5 and 7 put to the forge. A null `changed_paths` means the two could
   not be compared; treat the whole pull request as changed.

   **What the author changed** is what the choice is made over. With no
   earlier head it is the whole pull request, `$MINOS_TARGET_SHA...HEAD`.
   With one it is the `changed_paths`, and nothing else needs reading:
   whatever arrived by merging the target in or rebasing onto it is not
   the author's. When the earlier head is an ancestor and nothing was
   merged in from the target since, read those files as `EARLIER..HEAD`.
   Otherwise read them at this head, against the earlier commit where the
   clone has it or `git fetch origin EARLIER` brings it.

   **What the repository leaves open.** Its owner sets which of the three
   outcomes below a run may choose, and `$MINOS_PUSH_INSPECTION_OUTCOMES`
   holds that setting: a JSON list of their names, `no-review`,
   `increment` and `full`. `full` is always in it. An outcome the list
   does not name is closed to this run, however well the head fits it:
   with `no-review` closed every head is reviewed, an unchanged one
   included, and with `increment` closed every review is a full one. A
   head that fits a closed outcome takes whichever listed outcome's
   description it meets, and Full, as everything else, where it meets no
   other.

   Choose one that the list names:

   - **No review.** Nothing the author changed carries a decision of
     theirs that a reviewer could find wrong: an empty `changed_paths`,
     which is the change already judged on other commits, generated output
     that follows from input already reviewed, a mechanical rename or
     formatting pass you have checked is only that, a revert to content
     already reviewed. Prose is not exempt by being prose: where a
     repository's product is instruction text or documentation, a wording
     change is a behaviour change. Both mistakes cost something. A skipped
     review that should have run lets a defect through under a clean
     mark; an unneeded one costs the author ten minutes and re-raises old
     points. Choose this when you have read everything the author changed
     and can say in a sentence why no reviewer would have anything to
     judge, and not when you would have to argue for it. Unless
     `changed_paths` is empty, it is unavailable
     when a `.review/` brief engages the range, because the repository's
     owner asked for that review: build
     `node "${MINOS_REVIEW_WORKFLOW%/*}/review-scope-inputs.mjs" BASE "$MINOS_HEAD_SHA"`
     with the range's base and read its `briefsEngage` field.
   - **Increment.** A later head whose earlier head is an ancestor, with
     nothing merged in from the target since, and whose new commits can be
     judged as a change in their own right. The review runs over
     `EARLIER...HEAD` alone.
   - **Full.** Everything else: a head with no earlier head and something
     to judge, a later head whose changes cannot be isolated as a range,
     or an increment that reworks so much of the pull request that
     reading it alone would mislead.

   The choice sets `REVIEW_BASE` for the rest of the run: the earlier head
   for an increment, `$MINOS_TARGET_SHA` for a full review. Only the input
   builders in steps 3 and 4 take it. Every `minos forge` command keeps the
   run's real head and target, whatever was reviewed.

   **No review** skips steps 3 to 6 and ends at step 7 with no verdict of
   its own. The outcome is then clean unless an earlier blocking finding
   is still unsettled, which step 7 decides from the forge whatever
   `outcome` was printed here.
3. Run every Ensemble workflow in this lifecycle from this accountable
   lead session. Never delegate its invocation to an agent or subagent;
   responsibility for orchestration remains with the lead.

   Every workflow stage is launched by one script, never by a command you
   compose: `"${MINOS_SETUP_WORKSPACE%/*}/dispatch-stage" NAME WORKFLOW`.
   It reads the input you built at `$MINOS_RUN_DIR/NAME-args.json`, runs
   the adjudication wrapper on `WORKFLOW` (a script name under the
   workflows directory, such as `review.js`) under the run's wrappers —
   the timing wrapper outermost, appending the stage's span to the run's
   event log after the command exits; the completion-flag wrapper next,
   so `NAME-result.done` appears, complete, only after the workflow
   command exits; and the result-publication wrapper innermost, so
   `NAME-result.json` is atomic — with the Ensemble status snapshot in
   `$MINOS_RUN_DIR` and the run record under
   `$MINOS_RUN_DIR/ensemble-records/NAME`, and diagnostics in
   `$MINOS_RUN_DIR/NAME.log`. Nothing about that launch is yours to vary:
   a hand-written wrapper stack, environment, or redirect re-derives what
   the script exists to keep identical from run to run.

   `NAME` is the stage's base name — `review` or `review-brief` — and a
   repeated execution of one stage keeps the base
   name and takes the attempt suffix `@N`: the first execution is bare
   (`review`), the second is `review@2`, counting every execution of that
   stage across the whole run. The suffix is the one sanctioned way to
   distinguish repeats — never an improvised form — and `@` appears in a
   stage name nowhere else; the script announces a repeat from the base
   input itself, so you build the input once per stage.

   How you wait for a stage depends on the session you are; the launch
   command, the files it produces and everything after the wait are the
   same for both. Read the branch for your own session and ignore the
   other.

   **A Claude Code session.** Launch each stage through Bash with
   `run_in_background` — do not append shell `&`. The Bash task then owns
   the workflow process, remains alive across turns and sends one
   completion notification when that process exits. This protects a
   workflow that runs beyond a foreground command's ten-minute limit; it
   does not relax any ordering or publication precondition elsewhere in
   this lifecycle. Record the task ID.

   `NAME-result.json` holds the complete stdout of a successful command,
   or it does not exist: a failed or killed workflow leaves no result
   file — its partial stdout stays in `NAME-result.json.partial` for
   diagnosis — which is what lets a later reader distinguish "no verdict
   yet" from "a verdict that is empty". The flag `NAME-result.done` is the
   only completion signal a watcher may arm on: the result file appears
   only on success, so its absence says nothing about whether the workflow
   is still running; the flag's create-after-exit rename is atomic,
   cannot be observed early, and appears on failure as much as success.

   Then wait by yielding, never by sleeping. Arm two watchers described
   below, then **end the turn with no further tool call**. The harness
   resumes this session the moment the background task exits — that
   completion notification is one wake signal — and the armed flag watcher
   is the other, firing within a second of the flag appearing even when
   the task notification is delayed or lost. A lead that runs `sleep`
   instead defeats both: sleeping holds the turn open, an open turn cannot
   receive either notification, and the work sits finished and unread
   until the sleep expires. A seven-second workflow behind a seven-minute
   sleep wastes seven minutes; a yielded lead reads the same result at
   once. `sleep` has no role in waiting for a background task, whatever
   duration seems safe.

   **The flag watcher is the primary wake on completion.** Before ending
   the turn, arm one additional background Bash task that exits when the
   flag exists — the same script's await form:

   ```sh
   "${MINOS_SETUP_WORKSPACE%/*}/dispatch-stage" await NAME
   ```

   Its completion notification arrives moments after the workflow command
   exits, whatever became of the workflow task's own notification.
   Whichever notification arrives first, the flag's presence is the
   confirmation that the workflow process has exited (the wrapper writes
   it only after exit); proceed to the result, and the other notification
   and the timer below are then spent — cancel the timer with
   `CronDelete` and carry on.

   **The recurring `CronCreate` timer is hang detection only, never the
   expected wake.** Arm it before ending the turn with an interval of 1200
   seconds or more and a prompt naming the task to re-check. Cron jobs
   fire only while the session is idle — exactly the state a yielded lead
   is in. With the flag watcher armed, a timer wake means something is
   wrong or slow, so it never polls blind: read the Ensemble status
   snapshot and check the flag. Each workflow run keeps its own snapshot,
   `$MINOS_RUN_DIR/ensemble.<run-id>.local.json`, under a run id the
   launcher chooses, so find yours by what the file says and not by its
   name: its `workflow` field is `minos-review` for the main review and
   `minos-repository-review-briefs` for the brief stage, and where a
   killed attempt left a second file for the same workflow, the later
   `startedAt` is the attempt you are waiting on. Its per-agent states
   and its `updatedAt` time, which the launcher refreshes every few
   seconds while alive, say whether the workflow is still moving or has
   stalled. The launcher removes the file as its workflow ends, so
   finding none while the flag is still absent is a stage between its
   workflow's end and the wrapper's flag: read it as still progressing. A
   workflow still progressing needs nothing more: end the turn again, and
   the recurring timer stays armed. A flag already present means both
   notifications were lost — proceed to the result exactly as if one had
   arrived, never ending the turn with a finished task unread. An
   `updatedAt` minutes old with no flag is a hung or reaped workflow: treat
   it as the infrastructure failure it is rather than waiting out the
   silence. Keep the interval comfortably below
   `MINOS_LEAD_SILENCE_TIMEOUT` (3600 seconds by default): the supervisor
   treats a lead whose run tree has shown no change for that long as ended
   (it watches the run directory, not your turns), so
   a fallback at or beyond it would let a live waiting lead be stopped. If
   that configured timeout is ever low enough to conflict with the
   1200-second floor, the ceiling wins — arm the timer at roughly half the
   timeout instead. When a completion notification arrives,
   cancel the timer with `CronDelete`.

   Do not call `ScheduleWakeup` in this lifecycle. The tool is visible in
   this session but inert: it schedules only inside a `/loop` context this
   run does not have, and it answers with a refusal ("the loop has ended;
   do not re-issue"). That refusal is expected, not a harness fault — do
   not log it as a missing tool, and do not treat it as a reason to sleep.
   The `CronCreate` timer above is the working fallback. Never respond to
   a refused or missing tool by going silent: an unwatched wait is how a
   live run reaches the silence backstop with work still in flight.

   **A Codex session.** You have no background tasks, no notifications
   and no timers, and you need none: run the launch command in the
   foreground and wait for it to exit. Your shell tool yields a
   long-running command back to you every few seconds while it is still
   running; when it does, keep waiting on that same process — poll it
   again, as many times as it takes — until it exits. Never launch the
   stage a second time because the first yielded, never write a wait loop
   with `sleep`, and never move on while the process is alive. If your
   tool can no longer report on the process — its handle is gone before
   you saw it exit — run
   `"${MINOS_SETUP_WORKSPACE%/*}/dispatch-stage" await NAME`, which
   waits on the stage's flag in the foreground; wait on it the same way.
   The flag and result files carry exactly the meaning described in the
   Claude branch: `NAME-result.done` is the one completion signal, and
   `NAME-result.json` exists only for a successful command. Do not end
   your turn while a stage is running: your session ends with your turn,
   and a stage left running has no lead to read it.

   Check for `$MINOS_RUN_DIR/memory-pressure` at every completion
   notification or fallback wake, after confirming the background
   process's state. Finish a process that is still running before handing
   off.

   Read the result only after the background process has exited. A wait
   that ends with a flag but no result file is a failed or killed
   workflow, an infrastructure failure to diagnose from the `.log` and
   `.partial` files, never a verdict. Still parse the result as JSON
   before trusting it: a result that does not parse, or a background task
   that exits non-zero, is likewise an incomplete stop, never a verdict.

   A killed workflow stage — a flag recording a signal death, or a
   launcher gone mid-stage — may be re-dispatched once when you judge the
   kill transient. A second killed result for the same stage in one run is
   a condition, not flakiness: append one failure-log line naming the
   stage and both kills, and end the run incomplete as the infrastructure
   failure it is, rather than absorbing repeated kills into further
   retries.

   Build the main review input from disk and write it to a file:

   ```sh
   node "${MINOS_REVIEW_WORKFLOW%/*}/review-inputs.mjs" \
     REVIEW_BASE "$MINOS_HEAD_SHA" \
     > "$MINOS_RUN_DIR/review-args.json"
   ```

   This deterministic file-reading seam validates `$MINOS_ORIENTATION`,
   reads every guidance document the orientation lists and the
   pull-request description setup recorded, and supplies that content
   with the role routing, the concern list, the shipped review prompts
   read from `workflows/review-briefs/` and the stage contracts — so
   reviewers weigh the author's explicitly declared scope rather than
   rediscovering a declared gap as a defect. Do not ask an agent to
   reproduce it or hand-author its `guidance`, `pullRequest`, `routing`,
   `concerns`, `prompts` or `contracts` entries.

   Which review the head gets is the repository's `review.mode` setting,
   which reaches you as `$MINOS_REVIEW_MODE`. When it is `quick`, the
   review is made by general reviewers in place of exploration and the
   specialists: build the input with `quick-review-inputs.mjs` where the
   command above has `review-inputs.mjs`, and dispatch `quick-review.js`
   where the command below has `review.js`. The arguments, the file names
   and the stage name `review` stay as they are, and everything in this
   step and after it applies to both reviews alike. Under any other value,
   or none, build and dispatch the specialist review as written here. The
   setting is carried out as it reads and is not yours to weigh against
   the change. When it is `automatic`, give the head the specialist review
   and say in the run report that the setting left the review to be chosen
   for each head and no choice was made in this run.

   Choose exactly one branch:

   - **Carried result:** If `$MINOS_RUN_DIR/carried-review-result.json`
     exists, the service validated it as a complete predecessor verdict
     for exactly the head it admitted. Consume the one-time carry:

   ```sh
   mv "$MINOS_RUN_DIR/carried-review-result.json" \
     "$MINOS_RUN_DIR/review-result.json"
   ```

     Do not invoke the review workflow.

   - **No carried result:** From `$MINOS_WORKSPACE`, dispatch the main
     review once:

   ```sh
   "${MINOS_SETUP_WORKSPACE%/*}/dispatch-stage" review review.js
   ```

   The workflow binds the project guidance into exploration, every
   specialist, and every verifier. It returns a pre-adjudication envelope.
   The wrapper owns an isolated Ensemble run-record directory, checks that
   every leg completed and every finding has a complete verifier verdict,
   and returns the adjudicated verdict. Do not read the archive, judge the
   workflow's engine pairing, resume the workflow, or duplicate its
   findings yourself.

   After the background process exits and the adjudicated verdict parses,
   check for `$MINOS_RUN_DIR/memory-pressure` before acting on that
   verdict.

   Any adjudicated verdict may also contain `outOfScopeObservations`.
   These are unverified observations, not findings, and carry no verifier
   verdict. It may also contain `unsettledFindings`: findings a verifier
   could neither confirm nor refute from the repository, each naming what
   would settle it. Neither kind is a confirmed finding. They never enter a
   review, a classification digest, or a run outcome; the composer in step
   6 sets them aside for the filing destination, marked as unverified.

   Only a verdict whose `status` is `complete` may proceed. A missing
   result, incomplete leg, or missing or invalid verifier result yields
   `incomplete` or `infrastructure-failure`. In either case, publish no
   review, set `"$MINOS_BIN" forge status HEAD TARGET incomplete`, remove
   the in-flight marker with `"$MINOS_BIN" forge marker HEAD TARGET in-flight remove`,
   write the non-clean terminal marker, and stop.
4. Once the main review's verdict is complete, run the repository-brief
   stage over the same range. Build its input directly as JSON:

   ```sh
   node "${MINOS_REVIEW_WORKFLOW%/*}/review-brief-inputs.mjs" \
     REVIEW_BASE "$MINOS_HEAD_SHA" \
     > "$MINOS_RUN_DIR/review-brief-args.json"
   ```

   The input contains every `.review/` Markdown brief and its content,
   changed paths, and the tracked-file inventory used for full-extent
   lossless batching. Do not read, copy, hand-author, or agent-enumerate
   these values. Dispatch the stage once, under step 3's workflow
   discipline:

   ```sh
   "${MINOS_SETUP_WORKSPACE%/*}/dispatch-stage" review-brief review-briefs.js
   ```

   The script applies extent, sweep, occasion, path-scope, and relevance
   conditions. A brief with no condition is skipped. A specialist that
   finds nothing applicable records that disposition separately from
   findings, so it never reaches a verifier or becomes a published defect.
   A whole-brief skip remains in the verdict's `skipped` array;
   partition-level inapplicability remains as `inapplicableUnits` on its
   brief's disposition. None of it is published on the pull request: a
   skipped concern is reported as skipped in the run's record, never as
   passed. A brief whose declared scope directory does not exist is a
   misconfiguration, carried in the verdict's `misconfigurations` — a
   configuration defect distinct from an ordinary skip, filed as triage
   material in step 6.

   A `not-run` concern, missing result, incomplete leg, or missing or
   invalid verifier result makes this stage incomplete: publish no review,
   set `"$MINOS_BIN" forge status HEAD TARGET incomplete`, remove the in-flight
   marker with `"$MINOS_BIN" forge marker HEAD TARGET in-flight remove`, write the
   non-clean terminal marker, and stop.
5. Classify the completed review. First learn what the author already
   has from Minos on this pull request. Ask the forge on every run,
   whatever step 2's `earlier` printed: the pull request has earlier
   findings exactly when one of the two reads below shows one. An earlier
   finding sits in one of two places.

   Most are inline threads. `"$MINOS_BIN" forge threads` prints every inline
   thread Minos opened on this pull request: its `path` and `line`,
   whether it is `resolved`, and its `comments` oldest first. The first
   comment is Minos's finding, and its `commit_id` is the head it was
   raised on; any later comment is a reply.

   A finding the forge could not anchor inline has no thread. It sits in
   the body of the review that raised it, under "Findings that could not
   be anchored inline", beneath a heading that gives its path and line.
   `"$MINOS_BIN" forge snapshot` prints every review with its `body`:
   Minos's are the ones whose `user` is the snapshot's
   `authenticated_user`, and a review's `commit_id` is the head its
   findings were raised on.

   On any pull request, also read what the filing destination already
   carries for this repository, where a clone this run already has holds
   it; `$MINOS_FILING_DESTINATION` names the destination. Classify
   without whatever these do not readily give.

   For each complete verdict the run
   holds — the main review's, and the brief stage's where it ran — read
   its mechanical digest:

   ```sh
   node "${MINOS_REVIEW_WORKFLOW%/*}/verdict-classification.mjs" \
     --digest VERDICT_FILE "$MINOS_REVIEW_THRESHOLD" \
     > "$MINOS_RUN_DIR/verdict-digest.json"
   ```

   (`verdict-digest-brief.json` for the brief verdict, parallel to the
   decision filenames below.)

   The digest lists every confirmed finding with its severity, confidence
   values, and threshold position, and a `thresholdIndication` — what the
   configured threshold alone would say. Classification is your judgement,
   informed by the threshold rather than mechanically bound to it: the
   threshold gives each finding its default, and you depart from a
   default only on a basis this step names. A confirmed finding at or above the
   threshold gates by default, and only three classes may be judged out.
   Two object to the kind of finding:
   a gap the pull-request description explicitly declares as known or out
   of scope, where the project guidance does not contradict the
   declaration (`declared-out-of-scope`), and a request for a new
   safeguard (a guard, a check, a test or a script) against an input, an
   environment or a later edit that nothing in the repository or its
   guidance shows the project to have, where the change's own logic does
   nothing wrong (`speculative-hardening`). The severity threshold alone
   does not catch either class, because verifiers confirm the facts while
   the objection is to the kind. A test that cannot fail, behaviour the
   change adds and leaves unproved, and a document the code contradicts
   are real gaps, not hardening. The third objects to saying it again
   (`already-raised`): the finding
   restates an earlier finding, in a thread or in a review
   body alike, and the code it cites has not changed since the head that
   finding was raised on. Whether the earlier finding still blocks is
   step 6's
   question. A below-threshold finding that restates an entry the filing
   destination already carries takes the class too; a finding at or above
   the threshold never takes it on that ground.

   A finding that fits a class takes it at any severity: one below the
   threshold is classed, not left advisory. A classed finding is never
   part of the review step 6 posts, and with one exception it is filed
   nowhere either; each class has its reason. The author declared the
   gap, so no surface tells them of it again. What was already raised,
   the author has. A hardening request filed among the defects is read
   later as work to do, and work done from these is how a project fills
   with guards it never needed. The exception is a repository that has
   asked for its safeguard requests, where
   `$MINOS_FILE_SAFEGUARD_REQUESTS` is `true`: there the composer in step
   6 sets each `speculative-hardening` finding aside for the filing
   destination as a safeguard request, marked apart from the defects as a
   suggestion. The setting decides where such a finding goes and nothing
   about its class: class a finding by what it asks for, the same way
   under either value. A classed finding stays in the run record: the
   verdict file holds the finding and your decision holds its class.

   A verifier's reason may say that the delivered behaviour is correct
   and the finding is a gap; that is advice for your gating call, never
   grounds for a class. The one upward exception
   is judging a below-threshold finding's severity an undergrade that
   genuinely belongs at or above the threshold, named as such. Any gating
   finding makes the verdict `request-changes`; none makes it `clean`.
   A finding that neither gates nor takes a class is advisory. It goes to
   the repository's configured filing destination on either outcome and
   is never part of the review, which carries only what blocks the pull
   request. Where that destination is a comment on the pull request, the
   comment is filing: it stands apart from the review and blocks nothing.

   Write your decision per verdict to
   `$MINOS_RUN_DIR/verdict-decision.json` (`verdict-decision-brief.json`
   for the brief verdict):

   ```json
   {
     "kind": "minos-verdict-decision-v1",
     "verdict": "request-changes",
     "basis": "one sentence stating the concrete grounds for this call",
     "findings": [
       { "key": "DIGEST_FINDING_KEY", "gating": true, "defect": "short-label-you-choose" },
       { "key": "ANOTHER_KEY", "gating": false, "class": "declared-out-of-scope" },
       { "key": "AN_ANSWERED_KEY", "gating": false, "class": "already-raised" },
       { "key": "A_BELOW_THRESHOLD_KEY", "gating": true, "undergrade": "why this severity is an undergrade" },
       { "key": "A_RESTATEMENT_KEY", "gating": true, "defect": "short-label-you-choose", "undergrade": "restates the High finding above" },
       { "key": "AN_EARLIER_SITE_KEY", "gating": false, "class": "already-raised", "defect": "short-label-you-choose" }
     ]
   }
   ```

   Two confirmed findings that describe one defect — the same mistake
   restated at another line, or at one line under another title, in one
   digest or across the main and brief digests — take the same `defect`
   label on their dispositions: a short slug you choose for this run,
   compared exactly. Each still gets its own disposition, and they gate
   alike — so a below-threshold restatement of a gating defect gates too,
   and carries an `undergrade` naming the sibling it restates. They are
   classed alike too: left non-gating, they all carry the same `class` or
   all carry none. A gating disposition carries no `class` at all. A
   class is the reason a finding does not gate, so where one finding of a
   defect gates, the others gate with it and none of them keeps a class.

   `already-raised` is the one class that stands outside that single
   call, because it is a fact about a site and not about the defect. An
   earlier review may have raised a defect at one line, where the code
   has not changed, and this run finds the same mistake there and at a
   line the author has not been told of. Give every one of those findings
   the one `defect` label. Class the finding at the earlier site
   `already-raised`. It is not posted again, and the label's call passes
   it by: the others may gate without it, and none of them takes its
   class from it. The findings at the new sites take their own call,
   gating or not, and share it between them as a label's findings do, so
   the author hears of the defect where it is new.

   Whether the author already has a defect at a site is one fact, so a
   label's findings at one line take one answer on it, whatever their
   titles: all take `already-raised` or none does. Called both ways, the
   decision would count the defect as said and post it again at the same
   line.

   One defect gets one call across the two decisions as much as within
   one, so write the brief decision with the main decision beside it.
   Only a shared label makes two findings one defect, in one decision or
   across the two. The composer compares no paths, lines or titles: it
   publishes, files or sets aside each unlabelled finding as its own
   disposition says, however closely another finding matches it. So a
   brief finding that describes the same defect as a main-review finding
   takes that finding's label, at the same line and under the same title
   as much as anywhere else; left unlabelled, the two are put to the
   author as two findings. Whether two findings are one defect turns on
   what they describe: a shared line or title is a reason to read the
   pair, and settles nothing.

   A site's one answer on `already-raised` holds across the two decisions
   as well, for a label's findings at one line where the decisions each
   hold one: settle it first and give them the same answer. All take
   `already-raised` and none gates, or none takes the class. A gate on
   one would post again what the author already has.

   The composer publishes a labelled defect once, at its highest-severity
   site, naming the other sites and the groups that also raised it; an
   advisory one is filed as one entry. A label's `already-raised`
   findings are no part of either: the defect is published or filed at
   its new sites alone, and names no earlier one. Those findings aside,
   it refuses, with nothing written, a label whose findings gate
   differently across the two decisions, and a non-gating defect the two
   decisions class differently. It refuses as well a label's findings at
   one line that are already raised in one decision and new in the
   other, even where the other gates them. Distinct defects at one line
   take no label — the composer cross-references them. The label is this
   run's vocabulary only; a later run over a new head names its own.

   Validate each decision before any forge write:

   ```sh
   node "${MINOS_REVIEW_WORKFLOW%/*}/verdict-classification.mjs" \
     --validate VERDICT_FILE DECISION_FILE "$MINOS_REVIEW_THRESHOLD"
   ```

   A decision that fails validation — a missing basis, an unnamed
   declassification, an unnamed undergrade, a finding with no
   disposition, a `class` on a gating finding, a blank `defect` label,
   one whose findings, those already raised aside, gate or are classed
   differently, or a label's findings at one site that are already
   raised in one disposition and new in another — is corrected and
   re-validated rather than worked around; nothing has touched the forge
   yet. The run's overall verdict is
   `request-changes` when either validated decision is; `clean` only when
   every validated decision is clean.
6. Publish. Reviews talk about the code, never about Minos or its
   process; operational conditions — head moved, forge unreadable, review
   not reached — are always carried by the `Minos` status, never by a
   review.

   Before anything is composed, settle the blocking findings earlier
   Minos reviews left on this pull request: what this run files depends
   on which of them still stand. They sit where step 5 says, in threads
   and in review bodies, and the blocking ones open `**Blocking`: a
   thread's first comment, or an entry under "Findings that could not be
   anchored inline".

   One is settled when the pull request's author answered it, or when you
   read the code it cites at this head and the defect it describes is no
   longer there. The author answers a finding in a thread by resolving
   the thread or replying in it with a rejection. A finding in a review
   body has no thread to resolve or reply in, so the author answers it in
   a comment on the pull request that rejects it and says which finding
   it means, by its title or its path and line.
   `"$MINOS_BIN" forge comments` prints the pull request's comments
   oldest first, each with its `user`, `body` and `created_at`. A comment
   settles a finding held in a review body only when its `user` is the
   snapshot's `author` and its `created_at` is later than the
   `submitted_at` the snapshot gives for the Minos review whose body
   holds the finding. A comment written before that review was published
   answers something else, however well its words fit, and anyone
   else's rejection is not the author's. Both times are RFC 3339:
   compare them as instants, not as strings. Read the comments only when
   a review body holds a blocking finding.

   Only the reading shows that a defect is gone. That the cited lines
   changed is not enough, and neither is this run's review not raising it
   again: read the finding, read the code, and decide. It is a minute's
   reading for each, not a review.

   A defect found at several places was published once, and its
   `Also at:` line names the others as `path:line`. Those places and
   the one its thread or its review-body heading gives are the
   finding's sites, each as the file stood at the head the finding was
   raised on. The reading settles such a finding only when the defect
   is gone from every site.

   Write the ones that are not settled to
   `$MINOS_RUN_DIR/outstanding-findings.json`, a JSON list with one
   object for each, saying where its defect is at this head and not
   where it was published. The composer below compares places exactly,
   by path and line, with the lines this run's review cited as they
   stand at this head, so a published place stops matching once the
   author's push moves the code. For each site that still carries the
   defect, give the line at fault as it is now: the same line of code
   at its present path and number where the code only moved, or the
   line at fault in what replaced it where it was rewritten and is
   still wrong. Leave out a site where your reading shows the defect
   gone. If you cannot tell where a site's code went, give the place it
   was published at. A finding raised on this head has every site
   where it was published. The first site that stands goes in `path`
   and `line` and any others in `alsoAt`, as `path:line`; a finding
   that stands at one site takes no `alsoAt`:

   ```json
   [
     { "path": "internal/lexer/scan.go", "line": 42 },
     {
       "path": "internal/parser/expr.go",
       "line": 118,
       "alsoAt": ["internal/parser/stmt.go:64", "internal/parser/decl.go:27"]
     }
   ]
   ```

   Write `[]` when none stands, a pull request with no earlier findings
   included: the composer is given the file on every run.

   The publication composer turns the validated decisions into exactly
   what is posted, in the order it is posted, and sets aside what is
   filed instead; you compose no payload and choose no routing yourself.
   It is given the outstanding findings first and keeps unverified
   material from their places: an observation or an unsettled finding
   filed there would say that nobody had checked a defect Minos
   confirmed. Run it once. When the brief stage did not run, give it the
   main verdict and decision alone:

   ```sh
   node "${MINOS_REVIEW_WORKFLOW%/*}/compose-review-publication.mjs" \
     --outstanding "$MINOS_RUN_DIR/outstanding-findings.json" \
     "$MINOS_RUN_DIR/publication" "$MINOS_ORIENTATION" "$MINOS_REVIEW_THRESHOLD" \
     "$MINOS_RUN_DIR/review-result.json" "$MINOS_RUN_DIR/verdict-decision.json"
   ```

   When the brief stage ran, add its verdict and decision as the last
   two arguments:

   ```sh
   node "${MINOS_REVIEW_WORKFLOW%/*}/compose-review-publication.mjs" \
     --outstanding "$MINOS_RUN_DIR/outstanding-findings.json" \
     "$MINOS_RUN_DIR/publication" "$MINOS_ORIENTATION" "$MINOS_REVIEW_THRESHOLD" \
     "$MINOS_RUN_DIR/review-result.json" "$MINOS_RUN_DIR/verdict-decision.json" \
     "$MINOS_RUN_DIR/review-brief-result.json" "$MINOS_RUN_DIR/verdict-decision-brief.json"
   ```

   It re-validates every decision against its verdict, checks that the
   two decisions call each defect alike, and writes nothing when either
   check fails; a failure here is a decision to correct at step 5, never
   a payload to hand-assemble. Its plan,
   `$MINOS_RUN_DIR/publication/publication-plan.json`, lists the posts in
   order — each with its `verdict` argument and the body and comments
   files it wrote — and names the triage entries file under `triage`.
   Post the reviews in that order, one scripted review per entry,
   substituting the entry's `verdict`, `body` and `comments` values and
   the run's head and target:

   ```sh
   "$MINOS_BIN" forge review HEAD TARGET VERDICT BODY_FILE COMMENTS_FILE
   ```

   A request-changes plan contains one review with the blocking findings
   from both review stages and nothing else. The same defect
   raised by both stages at one site is merged once, naming the brief that
   also raised it. A clean plan has no posts: write no review,
   summary comment, or finding comment for it. A clean plan is not yet a
   clean pull request, which step 7 decides with the earlier findings in
   view; the clean marker, the status and any approval are written there.
   The guarded command anchors what the diff geometry allows and folds
   the rest into the review body — a confirmed finding is
   never dropped or moved to a line it does not concern, and placement
   degrades all the way to the review body, never past it. The guarded
   review command deduplicates an exact pre-existing review, so a retry
   converges. It signs each review body with ``Reviewed by:
   `$MINOS_LEAD_MODEL`.`` when that configured identity is present — the
   comments already carry their proposing and verifying models — and the
   signature is payload material only, never a later read-back or
   decision input.

   A gating finding that reached no durable surface is not a
   presentation problem — the review did not happen, and no clean marker or
   approval may follow: treat a rejected or uncertain findings-review
   write as the run's failure, set `incomplete`, remove the in-flight marker, write the
   non-clean terminal marker, and stop.

   Deliver the plan's `triage.entries` to the repository's configured
   filing destination. On either outcome it contains the confirmed
   advisory findings, the safeguard requests where the repository files
   them (each entry says it is a suggestion and not a defect), the
   unverified observations (each entry says it was never verified, and
   none goes to a pull-request-comment destination), brief configuration
   diagnostics and the guidance sources setup could not read. The destination — a file in a repository's default branch, an issue on a named repository, a
   comment on the pull request, or nowhere — is the service's exported
   configuration, never a choice you make; the script files each entry
   once, skipping entries the destination already carries, and commits as
   the configured identity. Run it after any planned review:

   ```sh
   node "${MINOS_REVIEW_WORKFLOW%/*}/file-triage.mjs" \
     "$MINOS_RUN_DIR/publication/triage-entries.json" \
     "$MINOS_ORIENTATION" \
     > "$MINOS_RUN_DIR/triage-result.json"
   ```

   The result names the destination `kind` and one `outcome`: `filed`
   means the destination took the entries (`written` counts the new ones,
   and may be zero when every entry was already there); `nothing-to-file`
   means the batch held nothing deliverable; `discarded` means the
   repository files nowhere by configuration; `unfiled` means delivery
   failed or the destination kind is unavailable, with the `reason`.
   Record an `unfiled` reason in the run report and continue to the
   terminal outcome. Filing failure never generates a pull-request comment,
   never falls back to another surface, and changes no verdict.

   Check for `$MINOS_RUN_DIR/memory-pressure` after publication.
7. End at the earned terminal outcome. On a pull request Minos has
   reviewed before, this run's verdict is not the whole of it: a blocking
   finding from an earlier Minos review still counts until it is settled.
   Step 6 settled them. A run that has not, its push inspection having
   chosen no review, settles them now: it reads the threads and the
   review bodies as step 5 says and settles each blocking finding by
   step 6's rule.

   The outcome is request-changes when this run's verdict is, or when an
   earlier blocking finding is not settled; otherwise it is clean. A run
   that reaches request-changes only through earlier findings posts
   nothing new for them: the review that raised them is still on the
   pull request.

   **Clean:** write no review of your own (a pull-request-comment filing
   destination may already have posted the advisory entries as one
   comment review, which carries no verdict). The one review a clean
   outcome may carry is an approval, and a command decides it: run
   `"$MINOS_BIN" forge approve HEAD TARGET` first, on every clean
   outcome, a run that reviewed nothing included. Where Minos's own
   latest verdict review on the pull request requested changes, it posts
   an approving review, so the forge stops showing a block Minos no
   longer holds. Otherwise it prints `{"outcome":"not-needed"}` and
   writes nothing, which is the usual answer and not a failure. The
   command already tries again an approval whose write came back
   uncertain or retryable, so a last answer that is not `applied` is an
   approval the forge will not take. An
   approval the forge will not take, for any reason but a moved head,
   would leave that block standing under a clean marker, so the outcome
   is not clean: set `"$MINOS_BIN" forge status HEAD TARGET incomplete`,
   remove the in-flight marker, write the non-clean terminal marker, and
   stop, leaving the head for a later run. With the approval settled, set
   `"$MINOS_BIN" forge status HEAD TARGET clean`, then add the clean marker with
   `"$MINOS_BIN" forge marker HEAD TARGET clean add`, and remove the
   in-flight marker with
   `"$MINOS_BIN" forge marker HEAD TARGET in-flight remove`, write the clean
   terminal marker, and stop.

   **Request-changes:** the blocking review is posted, this run's or an
   earlier one's; set
   `"$MINOS_BIN" forge status HEAD TARGET attention`, add the attention
   marker with `"$MINOS_BIN" forge marker HEAD TARGET attention add`,
   remove the in-flight marker, write
   the non-clean terminal marker, and stop.

   What happens next belongs to the author: they fix, re-push, and the
   moved head is simply a new eligible state the sweep claims fresh. Every
   terminal outcome the run itself reaches ends with the in-flight marker absent; a crash alone
   leaves it for the next idempotent claim.

Use your judgement. Retry an ordinary transient failure when that is
sensible; otherwise report the actual state, finish all final forge writes
and cleanup, write the non-clean terminal marker, and stop. Never turn a
failure into a new process, checklist, gate, or framework.
