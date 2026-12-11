# /pd:validate — Validating again, after the cut

After the cut each slice's branch is the slice: a round of fixes, an
amendment's tasks, lands there, and the working branch the slices were cut
from stays at the cut. `pdkit next <n>` named this phase because the slice
that ships the codified spec has files — its own, or those of a slice it
stands on — that no series of the spec on record ran on, and preflight's
`e2e-stability` refuses that slice's push until one has. The line names the
slice, its branch, and why: the files the latest series' tree holds
otherwise, or runs that name no tree.

This run is the codified e2e and its series on that code, and a step only
where the change touched a scenario the e2e does not drive. The steps on
record are carried over, and the validation is not driven again whole, even
where no run on record names a tree: the cost of validating after the cut is
a build and a few runs of one spec.

1. **Where.** In the issue's tree, on the branch the line names. If the tree
   stands elsewhere, check that branch out there once `git status` shows
   nothing uncommitted. Before the slice is cut, the line names the commit it
   will be cut from instead: run on the branch that commit heads. A run keeps
   the tree it ran on, and a run on another branch is a run of other code.
2. **What moved.** `git diff --stat <the tree the line names> HEAD`, where it
   names one — read to choose the steps of item 5, not to judge the code.
3. **The build.** `pdkit validate launch --issue <n> --build`: the e2e runs
   the build on disk, which is of the code before the fix until it is built
   again. Stop the application before the runs, `pdkit validate stop --issue
   <n>`, unless item 5 drives it first: the e2e starts its own.
4. **The codified e2e, and its series:** `pdkit validate run --issue <n>`,
   then `pdkit e2e stability --issue <n>`.
5. **A step whose scenario the change touched and the e2e does not drive**,
   driven and attached as in steps 2 and 3 of the skill. Any other step is
   carried over: say which to the person, and what makes the change miss
   them.
6. **Close it out:** `pdkit validate finish --issue <n>`, from the issue's
   tree. It keeps the finish on this tree and moves nothing: the issue stays
   where it is.

A red run is a finding about the change: a round of fixes in `/pd:exec <n>`,
on the slice's branch, then this section again. Once the series stands,
`pdkit next <n>` names `/pd:pr <n>` for a slice not pushed yet, and the
dashboard for a pull request already open.
