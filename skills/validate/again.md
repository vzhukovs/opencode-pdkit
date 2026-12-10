# /pd:validate — Validating again, after the code moved

The validation on record stands for the tree it ran on, and the branch stands
on another one now: a round of fixes in `/pd:exec`, an amendment's tasks, a
commit made after `finish`. Its evidence describes code the branch no longer
holds, and `pdkit state <n> --to audited` refuses the move until a validation
of the tree the branch is on is recorded. Or no validation on record names a
tree at all: finished before finishes recorded one, or never finished.

The record keeps every step earlier runs attached, and they still count
towards the outcome. This run adds what shows the code as it is now:

1. **What moved.** The `Ran on` line of `validation.md` names the commit the
   last validation ran on. `git log --oneline <that commit>..HEAD` and
   `git diff --stat <that commit>..HEAD` say what changed since — read to
   choose the steps below, not to judge the code. Where no finish names a
   commit, nothing says what the steps on record were captured on: the
   validation runs whole, as from `implemented`, steps 1 to 4 of the skill.
2. **The codified e2e, and its stability**, whatever moved:
   `pdkit validate run --issue <n>`, then `pdkit e2e stability --issue <n>`.
   The run is what PASS rests on, and a series of green runs on the old tree
   is a series of other code. Where the plan decided no e2e, there is none to
   run, and the steps below carry this run.
3. **Each step whose scenario the change touched**, driven again and attached
   as a new step, as in steps 2 and 3 of the skill. One the change did not
   touch is not driven again; when you show the person the outcome, say which
   steps those are, and what makes the change miss them.
4. **A step that failed on an earlier tree and passes now** is set aside for
   the step that shows it, `pdkit validate supersede V<k> --issue <n> --by V<m>
   --reason "<what the fix changed>"`. It stays in `validation.md` with its run
   and the reason. A failed step nobody sets aside holds the outcome at `fail`.
5. **Close it out**, as step 5 of the skill: commit what this run wrote into
   the branch, if anything, then `pdkit validate finish --issue <n>` from the
   issue's tree. From `validated`
   it records the run on the tree the branch stands on and moves nothing;
   `validation.md` lists each finish, its tree, and the steps it attached.

A run that attached nothing — no e2e, no step the change touched — finishes on
what earlier trees showed and nothing of this one. The finish lists it as
attaching nothing; say so to the person rather than finish quietly, and say why
nothing needed driving.

A failure is a finding about the change: the issue stays `validated`, and
`pdkit next` names a round of fixes in `/pd:exec`, then this section again on
the fixed tree.
