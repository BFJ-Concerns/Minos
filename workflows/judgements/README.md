# Judgement stages

A run's driver is a script and judges nothing. Wherever a run's course or
its published result turns on reading the change, a finding or an author's
reply, the driver asks a judgement stage and carries out its usable
answer. Each attempt asks one agent. Verdict classification can make a
second attempt when its validator refuses the first answer.

| Stage | Decides | Driver step |
|---|---|---|
| `push-inspection` | how much review a head needs: none, the increment since the head Minos last finished on, or the whole pull request; it is shown the blocking findings of earlier heads and may check a small change itself before answering none | `run-steps/inspect-push.mjs` |
| `review-mode` | which review a head gets, specialist or quick, where the repository's `review.mode` is `automatic` | `run-steps/choose-review-mode.mjs` |
| `verdict-classification` | which confirmed findings of the main and brief verdicts gate, take a never-gating class or are advisory | `run-steps/classify.mjs` |
| `earlier-findings` | whether each blocking finding of an earlier Minos review still stands: answered by the author, gone from the code, or not; and where the defect of one that stands is at this head | `run-steps/settle-earlier-findings.mjs` |
| `filing-repeats` | which of the round's unverified entries repeat a problem the filing destination already holds, or one an entry before them in the round describes, and so are not filed | `run-steps/settle-filing-repeats.mjs` |

One stage serves no run and decides nothing about one:

| Stage | Writes |
|---|---|
| `repository-description` | the description Minos keeps of a repository: its layout, its components and how they connect, as the default branch stands at one commit |

It is defined as the others are, in the same two files, and runs through
the same workflow and runner, so a record of its input replays it as one
replays theirs. *A stage asked outside a run* below says what differs.

Two stages are asked by a run and decide nothing about it. They write the
walkthrough the summary comment carries where a repository enables one:

| Stage | Writes | Closing duty |
|---|---|---|
| `walkthrough` | the overview of a pull request's change, the groups it falls into with the files each touched, and the flows worth drawing | `run-steps/write-walkthrough.mjs` |
| `walkthrough-diagrams` | each of those flows as a sequence: its participants and the steps between them | `run-steps/write-walkthrough.mjs` |

*Stages that write for a run* below says what differs for them.

## A stage's files

A stage is two files here, both named for it.

`NAME.md` is the prompt. It may include the sections the review prompts
share (`{{reviewed-change}}`, `{{writing-a-finding}}`, `{{severity-scale}}`,
from `workflows/review-briefs/`); every other `{{slot}}` is a run slot the
definition fills. File slots are filled first and run slots after, in one
pass, so a value is never itself read for slots. A passage between
`{{#name}}` and `{{/name}}` is dropped where the run value `name` is empty,
as that directory's `README.md` says under *Slots*: the reviewed-change
section and the walkthrough prompts use it for the repository description
and the author's description, which a run may have been set up without.

`NAME.mjs` exports the definition as `stage`:

| Part | What it is |
|---|---|
| `name` | the stage's name: lower-case words joined by hyphens, the same as the files |
| `role` | the routing role the stage runs on (`workflows/role-routing.mjs`); a definition that names none runs on `judgement` |
| `slots` | the run slots the prompt carries; a prompt with any other slot is refused before dispatch |
| `inputProblem(input)` | what is wrong with an input, or `null` |
| `promptValues(input)` | the text of each run slot |
| `answerSchema(input)` | the JSON schema of the answer, which may narrow with the input |
| `answerProblem(answer, input)` | what is wrong with an answer that the schema cannot say, or `null` |

A definition reads no forge and no clock, and nothing of the run but its
input. The input is a plain JSON value holding everything the stage is
told, and the stage's agent works in the clone, where it reads the code
for itself. The definition's comment on `inputProblem` gives the input's
fields.

## Repository settings

A stage's prompt is the same text for every repository. It takes no passage
chosen by a repository's setting, and its definition reads no environment.
A setting reaches a stage in one of two ways, by what it changes.

A setting that changes what the stage should decide is a field of its
input. The driver step reads the setting and puts it there, the definition
checks it in `inputProblem` and gives it to the prompt as a run slot, and
the record then holds it, so a replay answers under the value the run had.
`verdict-classification` takes `review.threshold` this way, as
`{{threshold}}`.

A setting that changes only what the driver does with an answer is not
given to the stage. The prompt says what the answer leads to under each
value, in one wording that is true whichever holds, and says that the
stage's decision is the same under all of them.
`verdict-classification` does this for `review.file-safeguard-requests`:
a finding takes the `speculative-hardening` class for what it asks for,
and the publication composer alone decides whether a finding of that class
is then filed.

## How a stage runs

The driver step gathers the input by mechanical means and calls
`run.judge(stage, input)` (`workflows/run-driver.mjs`). That builds the
workflow's arguments (`judgementArgs` in `workflows/judgement-stage.mjs`),
writes them to `NAME-args.json` in the run directory and dispatches
`judgement.js` through `dispatch-stage` with the runner `run-judgement`.
Every stage goes through that one workflow. A stage is therefore a stage
like the reviews are: its span is in the run's timings, its diagnostics are
in `NAME.log`, and the status page shows it.

Each stage uses the routing role its definition names, defaulting to
`judgement` (`workflows/role-routing.mjs`). The driver step carries out
a usable answer. If a stage gives no answer or its `answerProblem`
refuses the answer, what follows depends on the stage.

- Push inspection, verdict classification and earlier findings settlement
  require a usable answer. Without one, the run ends incomplete.
  Verdict classification is asked once more where its `answerProblem`
  refuses the first answer, and the run ends incomplete only where the
  second is refused too or the stage fails.
- Review mode uses the specialist review when the stage gives no usable
  answer and records the reason in the report. The specialist review is
  the default and can review any change. If the run supervisor stops the
  stage, the run ends incomplete.
- Filing repeats decides nothing about the verdict, so a stage with no
  usable answer costs the head nothing but its unverified entries: none
  of the round's is filed, since a repeat nobody judged would be filed on
  a guess, and the report records the reason. The verdict and the
  verified entries go on. If the run supervisor stops the stage, the run
  ends incomplete.
- The walkthrough stages run after the run has settled its result. A
  failed stage is recorded as an anomaly and the head keeps its verdict.
  Each stage uses its own routing role.

## The record, and running a stage alone

`run.judge` keeps a record of each judgement in the run directory, as
`judgements/NAME.json`:

```json
{
  "kind": "minos-judgement-v1",
  "stage": "NAME",
  "input": {},
  "answer": {},
  "routing": { "engine": "", "model": "", "effort": "" },
  "answeredBy": ""
}
```

`routing` is what the stage was sent on and `answeredBy` the model that
answered, which differs where the runtime fell back to another; the
driver keeps the same name in `run.judgementModels` for a step that
credits the model, as the walkthrough does.

The run's archive carries the directory. A record's `input` is all a stage
needs to answer again, so a stage is run alone on a recorded head with:

```sh
node workflows/replay-judgement.mjs RECORD WORKSPACE
```

`WORKSPACE` is a clone of the repository checked out at the head the input
names. The command builds the prompt from this tree as it stands, runs the
same runner and workflow on the routing the environment resolves, and
prints the recorded answer beside the replayed one. It reads and writes no
forge.

The stage's definition in this tree checks the record's input before
anything is dispatched, so a record whose input lacks a field the stage
requires is refused, with exit status 2 and the definition's own words for
what is missing, until the record is given the field. A `push-inspection`
record with no `earlierFindings` is one: the stage is shown the blocking
findings Minos raised on earlier heads, and an input that does not say
what they were, as a list that is empty where there were none, is not
answered.

A record written by hand, holding the choice some other reader made
on a head as its `answer`, is replayed the same way; that is how a stage's
choices are compared with choices made before it existed.

## A stage asked outside a run

`repository-description` is asked for a repository, not for a pull request.
Its agent works in a clone of the repository's default branch at the commit
its input names, where the other stages' agents work in a pull request's
clone. Its input holds that commit and the description kept until now with
the commit that one was made from, or `null`, and its answer is the whole
description that replaces it. It runs on a role of its own, `description`,
so that a deployment can route the reading of a whole repository apart from
the judgements of a run.

Its answer is not carried out by a driver step. The service keeps the
description with the commit it was made from, one record for each
repository (`internal/shell/repository_description.go`), and a pull
request's run is shown the record it was set up with
(`workflows/repository-description.mjs`).

## Stages that write for a run

`walkthrough` and `walkthrough-diagrams` are asked once a head has been
judged, by a closing duty, so the verdict never waits for them. Each runs
on a role of its own under its own name, so a deployment routes the
writing of the walkthrough and the tracing of its diagrams apart from each
other and from the judgements of a run.

Their answers are published and gate nothing, so the rule that a stage
with no answer ends the run incomplete does not hold for them. The duty
records a stage that gave no usable answer as an anomaly in the run's
report and the head keeps the result it already has. What the two answers
are made into, where it is kept and how it reaches the summary comment are
in `workflows/walkthrough.mjs`.

The two settings reach them as the stages' rule for settings has it.
`walkthrough.diagrams` changes what `walkthrough` is asked for, the flows
worth drawing, so it is a field of that stage's input and a slot of its
prompt. `walkthrough.enabled` changes only whether the duty asks at all.

## Adding a stage

Write `NAME.md` and `NAME.mjs` here, the step that gathers its input and
carries out its answer under `workflows/run-steps/`, and a row in the
table above.

Add a sample to `judgementSamples` in
`workflows/runtime_bundle_compatibility_test.mjs`: an `input` and an
`answer` the stage could give to it. The input need hold only the fields
the stage's `answerSchema` reads. The compatibility check builds the
stage's answer schema from the input, compiles it under the installed
runtime, as given and as a Codex output schema, and validates the answer
against both, so a sample without an answer leaves the stage unchecked. A
stage whose schema narrows with the input can be given a sample for each shape
it can take.
