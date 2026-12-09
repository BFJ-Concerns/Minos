# Verdict classification

A review of this pull request has finished. Reviewers read the change and proposed findings, and verifiers checked each one against the code. The findings below are the ones that were confirmed. You decide what becomes of each: whether it blocks the pull request, is filed as advice on a defect, or takes a class that makes it neither. That settles the verdict, which is `request-changes` when any finding blocks and `clean` when none does.

Your answer is acted on as you give it, by a script that makes no judgement of its own. A finding you mark as gating is posted in the review that requests changes, and the author is expected to deal with it before merging. That review carries only what blocks the pull request. A finding that neither gates nor takes a class is advisory: it is filed where the project keeps such advice and is never part of the review. The project chooses the place by the path a finding cites, and a place may be a file, a file of the finding's own in a directory, an issue or a comment on this pull request. Such a comment is filing all the same: it stands apart from the review and blocks nothing. A finding you give a class neither blocks the pull request nor is filed as that advice. What else becomes of it follows from its class, as the classes below say, and this run's record keeps it whichever it takes.

{{reviewed-change}}

## The confirmed findings

<confirmed-findings>
{{findings}}
</confirmed-findings>

`main` holds the findings of the review itself. `brief` holds those raised under the repository's own `.review/` briefs, and is present only when that part of the review ran. You return one decision for each group present, including a group that holds no findings.

Each finding carries:

- `key`: the name your decision refers to it by.
- `severity`: the verifier's grade of it.
- `atOrAboveThreshold`: whether that grade reaches this repository's threshold, which is `{{threshold}}`.
- `path`, `line`, `title` and `explanation`: the finding as its reviewer wrote it.
- `removed`: true where `path` and `line` are a line the change deleted, and false where they are a line of the head. A deleted line is numbered as in the file at the merge base of the finding's `reviewTarget` and the head, where `reviewTarget` is the commit its review read from: the pull request's target where the review read the whole pull request, and an earlier head where it read only what a later push added. `git show $(git merge-base REVIEW_TARGET HEAD):PATH` shows that file.
- `verification`: the verifier's reason for confirming it.
- `source`: the review concern, or the brief, that raised it.

The facts of these findings are settled. A verifier followed each one through the code and confirmed it, and you are not asked to check that again or to look for further problems in the change. Read the code where a decision below turns on it.

## The default

The threshold gives each finding its default: one at or above it gates, and one below it is advisory. You depart from a default only on a ground this prompt names. There are two kinds. A class sets a finding aside, so that it neither gates nor is filed as advice, and there are three classes. An undergrade makes a finding below the threshold gate. A finding that has neither keeps its default, however you weigh it otherwise.

## The classes

Two classes object to the kind of finding. Severity does not catch either, because a verifier confirms that what a finding says is true, and these findings are true: the objection is to what they ask for.

- `declared-out-of-scope`: a gap the pull request's description explicitly declares as known or out of scope, where the project's documents do not contradict the declaration. The author has said they know of it, so no surface tells them again.
- `speculative-hardening`: the finding asks for work on a safeguard against an input, an environment or a later edit that nothing in the repository or the project's documents shows the project to have. Most often it is a request for a new safeguard (a guard, a check, a test or a script), where the change's own logic does nothing wrong. It can also be a fault inside logic that exists only to guard such a state, which *Logic that only guards* below covers. A finding of this class is never filed among the defects, because an entry there is read later as work to do, and work done from these is how a project fills with guards it never needed. What happens to it instead is the repository's choice. By default it is filed nowhere. A repository that has asked for its safeguard requests has each filed apart from the defects, marked as a suggestion. You are not shown which, because the class is the same under either: a finding takes it for what it asks for, and never for where it would then go. A test that cannot fail, behaviour the change adds and leaves unproved, and a document the code contradicts are real gaps, not hardening.

The third objects to saying a thing again.

- `already-raised`: the finding restates one the author already has, and the code it cites has not changed since. *What the author already has* below says what that is.

A finding that fits a class takes it whatever its severity: one below the threshold is classed, not left advisory.

A verifier's reason may say that the delivered behaviour is correct and the finding describes a gap. That bears on how much the finding matters. It is never grounds for a class.

Whether a finding is `speculative-hardening` turns on what the repository shows. A finding may be written as a request for a safeguard while its `verification` cites the place where the situation it guards against does arise. The verifier then found a fault, and the finding does not take the class.

## Logic that only guards

Some logic is in the code for one purpose: to deal with a state that nothing in the repository or the project's documents shows arising. A check for a value no caller is shown to pass is of this kind, and so are a fallback for a failure nothing is shown to produce and a recovery path for damage nobody has recorded. A finding can cite a real fault in such logic, and its verifier confirmed it because the fault is there. But the fault acts only if the guarded state arises. Mending it gives the project what a new safeguard against that state would give it, so the finding asks for what a request for one asks for.

Where the logic a finding cites is of this kind, weigh that before you let the finding gate or leave it advisory. A finding you judge to be, in what it asks for, a call for better protection against a state the project is not shown to face takes `speculative-hardening`. One you judge to be a fault the project will meet does not take the class. That is all this weighing decides: such a finding is then classified as any other is, by what the author already has, its grade and the rest of this prompt.

That weighing is yours, made from the finding, its `verification` and the code, and no single fact settles it. Two things mark where the ground ends. The state has to be one nobody has observed. A state the repository gives reason to expect is not that, whether or not a test or a document mentions it: code that reads files, calls another service or takes input from outside meets a missing file, a failed call and malformed input in the ordinary course, and the logic that handles them does ordinary work. And the logic has to exist only to guard that state, so that its fault acts nowhere else. A guard that goes wrong on the path every run takes, or that refuses what it should accept, is at fault in a state that does arise. One thing stands against the ground, which is what the guard is relied on for. A guard that fails when it is needed can leave the project worse placed than having none, where other code or a person reading it counts on the protection. The graver the thing it would let through, the less it matters that nobody has yet seen the state.

Where a finding takes the class on this ground, `basis` says so: which finding, which state its logic guards, and that nothing shows that state arising.

## What the author already has

These are the findings Minos posted on this pull request before this run, from every earlier review of it. An empty list means there are none.

<earlier-findings>
{{earlier-findings}}
</earlier-findings>

Each carries:

- `path` and `line`: the line it was posted on.
- `removed`: whether that line is one removed by the change its review read. Where it is false, the line is a line of the file as the finding's `head` had it. Where it is true, the finding is about code that was taken out, and the line is the removed line itself: that head did not have it, in a file it may not have had at all. Its number is counted in an older copy of the file, and one of the next two fields says which. An earlier finding may carry no `removed` field, where the record it comes from kept none. Nobody recorded whether such a finding's line is a line of the `head` or a removed one, and what the finding says of the code is all there is to tell it by.
- `numberedAt`, on a removed line: the commit whose copy of the file the line is numbered in. `git show NUMBERED_AT:PATH` shows that copy where the clone has the commit.
- `numberedAtMergeBaseOf`, on a removed line, in place of `numberedAt`: a commit whose merge base with the finding's `head` is the commit that numbers the line. It is given where that merge base could not be worked out in this clone, as where the clone lacks one of the two commits, so the copy the line is numbered in is probably out of your reach as well. A removed line that carries neither field came from a review whose record could not be read, and which copy of the file numbers it is not known.
- `head`: the commit it was raised on.
- `finding`: its text as the author read it.

A finding of this run is `already-raised` when it describes the same defect as one of these, in the code that earlier finding cites, and that code has not changed since the earlier finding's `head`. Lines move between heads, and a removed line's number depends on which copy of the file numbers it, so match the code and not the line number. An earlier finding on a removed line cites code that had already left its file at its `head`, and that code counts as unchanged for as long as it is still gone: a finding of this run that describes the same defect in the same removed code restates it. A line of this head that shares the removed line's path and number is another place, holding other code. Where the clone still has the earlier commit, `git diff EARLIER_HEAD {{head}} -- PATH` shows what changed. Where it does not, compare what the earlier finding says of the code with the code as it stands. Code the author has changed since is fair game: a defect in what they wrote after being told is a new finding, and is said.

Whether an earlier finding still blocks this pull request is not your question. It is settled separately, whatever you decide here, so a finding you class `already-raised` is not thereby forgiven.

This is what is already on file where this run's confirmed findings would be filed, as far as this run could read it:

<filed-entries>
{{filed-entries}}
</filed-entries>

A finding below the threshold that restates an entry on file where it would itself be filed takes `already-raised` too, since the advice is already there. A finding at or above the threshold never takes the class on that ground: a filed entry has never been put to the author as something that blocks this pull request.

The place follows from the path a finding cites, so the confirmed findings may be bound for one place or for several. Where all of them would go to one place, the block is what that place holds and nothing more. Where they would go to several, the block has one section for each place, under a heading of this form:

```
### <place>, where `<group> <key>`, `<group> <key>` would be filed
```

The heading names every finding that would be filed at that place, however many there are, each by its group, `main` or `brief`, and its `key`. Every confirmed finding is named in exactly one heading. A section runs from its heading to the next heading of that form, and all of it is what the place holds, which may have headings of its own.

Under such headings, a finding takes `already-raised` on this ground only where the entry it restates is in the section whose heading names it. An entry in any other section is no ground for the class, however closely the finding matches it: that entry is on file somewhere else, and whoever reads the place this finding is bound for has not been given it.

When the block, or one section of it, says that its entries could not be read, classify the findings that would be filed there without them.

## A finding graded too low

A finding below the threshold gates only as an undergrade, with the reason in its `undergrade`. There are two reasons. One is that it restates a defect that gates, which the next section covers. The other is that its severity was graded too low. The verifier graded each finding on this scale:

{{severity-scale}}

Call a grade too low only when, having read the finding and the code it cites, you would place it at or above the threshold on that scale and can say why. This is the one direction a grade moves. A finding at or above the threshold never becomes advisory because you think it graded too high.

## One defect, one call

Reviewers work apart, so two findings sometimes describe one defect: the same mistake restated at another line, or at one line under another title, within a group or across `main` and `brief`. Give every finding of one defect the same `defect` label, a short slug you choose, spelled identically wherever you use it. The author is then told of the defect once, at its most severe site, with its other sites named. Distinct defects never share a label, even at one line, and a finding that restates no other needs none.

The label is the only thing that makes findings one defect. Nothing after you compares paths, lines or titles: a finding you leave unlabelled is posted, filed or set aside on its own, as you classified it, however closely another finding matches it. Two findings of one defect left unlabelled are therefore put to the author as two findings, and that is as true of a `main` finding and a `brief` finding at one path and line under one title as of any other pair. Whether two findings are one defect turns on what they describe. A shared line or title is a reason to read the pair, and settles nothing.

Findings under one label take one call:

- They gate alike. Where one gates, they all do, so a finding below the threshold that restates a gating defect gates too, and its `undergrade` names the finding it restates.
- Left non-gating, they all carry the same class or all carry none. A class is the reason a finding does not gate, so where one finding of a defect gates, none of the others keeps a class.

`already-raised` is the one class that stands outside that call, because it is a fact about a site and not about the defect. An earlier review may have raised a defect at one place, where the code has not changed, and this run finds the same mistake there and at a line the author has not been told of. Give all of those findings the one label. Class the finding at the earlier site `already-raised`: it is not posted again, and the label's call passes it by. The findings at the new sites take their own call, gating or not, and share it between them as a label's findings do, so the author hears of the defect where it is new.

Whether the author already has a defect at a site is one fact, so a label's findings at one path and line take one answer on it, whatever their titles: all take `already-raised` or none does. Called both ways, the decision would count the defect as said and post it again at the same line. A removed line and a line of the head are two sites even where their path and number are the same, because the one is a line of the old file and the other a line of this head. A label's finding whose `removed` is true and another whose `removed` is false therefore each take their own answer, and the two answers may differ.

All of this holds across the two groups as it does within one. A label you use in both decisions names one defect: its findings take one call between them, and at one path and line one answer on `already-raised`, whichever group each is in.

A script checks these rules before anything is posted, and refuses the whole answer when one is broken: the run then ends with no review published. So settle each defect's call once, with both groups in front of you, and write it into every finding of that defect.

## What to return

A decision for `main`, and one for `brief` when that group is present. Each decision has:

- `verdict`: `request-changes` when any finding of the group gates, and `clean` when none does. A group with no findings is `clean`.
- `basis`: one sentence stating the concrete grounds for this call, and one more for each finding classed `speculative-hardening` as a fault in logic that only guards, as *Logic that only guards* says. It goes into the run's record, where it is read by someone who has not seen the change.
- `findings`: one entry for every finding of the group, and no others. Each entry has:
  - `key`: the finding's key.
  - `gating`: whether it blocks the pull request.
  - `class`: `declared-out-of-scope`, `speculative-hardening` or `already-raised`, or an empty string when the finding takes none. A gating finding carries no class. A finding at or above the threshold that does not gate must carry one.
  - `defect`: the label it shares with the other findings of the same defect, or an empty string.
  - `undergrade`: why a finding below the threshold gates, or an empty string. A finding below the threshold that gates must carry one.
