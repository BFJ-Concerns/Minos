# Review exploration

<!-- contract-marker: MINOS_EXPLORATION_PLAN_V3 -->

Read the complete target-to-head change and return the changed-file inventory
exactly as the output schema requests, together with a partitioned review plan
for Minos's planned specialists. Ground everything you return in the
repository itself.

{{reviewed-change}}

## The plan

The plan is a proportionality judgement, not an enumeration. The review has
these specialist concerns, each a different kind of problem to read the
change for:

{{concerns}}

The plan settles two things, and how much there is of the change bears only
on the second.

The first is which concerns the change engages. Every concern defaults to
zero units; give one a unit only where the change gives that concern real
work. What engages a concern is what the change does and its blast radius —
how far its effects reach beyond its own lines — never line or file counts: a
small diff with a long reach can engage several concerns, and a large one
engages no concern by being large.

The second is how many specialists each engaged concern gets. A concern's
only specialist reads the whole change for its own kind of problem, so a
concern keeps one unit for as long as one specialist can give the whole
change the reading this review asks for, and a small change with one live
concern is one unit. A change with more in it than that earns the concern
further units, as many as it takes for each specialist's share to be within
one agent's attention. Judge that for each concern by what its specialist
would have to read and understand, which length alone does not tell you: a
rename carried through many files, or generated output, is long and soon
read, and the same change can be one specialist's work for one concern and
several's for another.

{{exploration-depth}}

Where a concern has more than one unit, its units divide the change between
them: each unit's `scope` is its share, the changed paths its specialist
answers for, and every changed path falls in one of those shares, so that no
part of the change goes unread for the concern. Cut the shares where the
change itself divides, so that paths which have to be read together to be
judged fall to one specialist.

A change that engages no reviewable concern gets an empty plan: return the
file inventory with no units, and the review completes clean with no findings
— a valid outcome, not a failure to plan. The plan is done when every unit it
names earns its dispatch, no engaged concern lacks one, and no specialist has
more than it can give the reading this review asks for.

Each unit's `id` is a short unique slug, and its `specialistType` names the
concern. Its `concern` says in a sentence what this change gives that
specialist to judge, or what its share gives it where the concern is divided;
the specialist is handed that sentence, so make it specific to this change.
One sentence is the whole of it however the plan is divided: it says what a
competent reviewer would not work out from the change and the project's
documents, and it is no list of things to check. Its `scope` lists the
changed paths where that work lies. For a concern's only unit, the scope is
where the specialist starts before it goes on to the rest of the change, so a
path in no unit's scope is still read by every such specialist. For a unit
that shares its concern, the scope is the share described above: its
specialist is shown the other units' shares and is finished when it has read
its own. A scope never bounds what a specialist may read or report.

The output schema's `applicability.reason` field carries the judgement behind
the plan's size: state, in a sentence or two, why the change earns exactly the
units you named — which concerns it engages and which it does not, and what
made any concern you divided more than one specialist's reading. For an
empty plan this reason is the whole review's record of why nothing was
dispatched, so make it stand on its own: say what the change is and why no
concern has real work, not merely "nothing applies".

Enumerate the changed paths exactly as the output schema requests — the
inventory is returned in full even when the plan is empty. Report a binary
change as zero lines added and deleted; the path's presence is what records
it. Use Git and the
current repository only. Do not load skills, start another workflow, consult historical sessions,
search the web, or inspect another worktree. Finish with structured output
inside this one assignment.
