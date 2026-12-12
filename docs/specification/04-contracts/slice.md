# `/pd:slice <issue>` — the part no reference has

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:slice`

Works from a **finished diff**, in fresh context (`pd-slicer`). Input:
`git diff main...HEAD --stat`, `plan.md`, `package-map.json`.

**The requirement every cut serves: each slice, merged alone, leaves `main`
building and working.** A body that says "merge #A → #B → #C" is not a
substitute, because main is broken between those merges (podman-desktop#19831,
where upstream rejected three pull requests on exactly that).

**The plan's cut comes first.** `slice suggest` carries the plan's slice
hypothesis, count and reasoning, and `slice set` refuses more slices than it
names unless the proposal says why (`whyDeviates`). The reason is rendered into
`slices.md`. On a podman-desktop issue the plan said one slice, the slicer
never read it, and the draft by layer became three pull requests.

Three different graphs, not to be confused:

- **file independence** — slices do not share files. Checked mechanically.
- **symbol dependence** — slice B references a symbol slice A introduced, or
  changes one A's consumers read. Not visible in the file lists at all.
- **contract dependence** — the two ends of a contract no compiler sees across.
  An IPC channel is a string: the handler in main and the call in preload
  compile whatever the other side does. `lib/contracts.js` reads which channels
  a file's changed lines belong to, and `slice set` refuses an existing channel
  split across slices (`ipc-contract`). A new channel split across a stack is a
  warning; split across independent slices it is refused.

A criterion, not an opinion: `pdkit slice verify` raises a worktree from `main`,
applies **only this slice**, and runs the repository's **whole** typecheck, lint
and scoped tests there. **Green standalone → the slice is independent and
branches from `main`. Red → it needs a stack, and `base` is the preceding
slice.** Independence is preferred; a stack is the exception.

The three run in two parts at the same time: the typecheck and the tests chained
with `&&`, and lint beside them — `<typecheck> && <tests> & <lint>` in the
record. Lint needs neither of the others and takes as long as both together
(on podman-desktop 135 of 239 seconds), so one after the other they cost the sum
and side by side the longest: 175 seconds, the same checks, the whole of each.
One capture and one receipt still: each part's output under its own `$` line,
and the run is red when either part fails.

**A tree is built once.** Before the command, the build names its tree —
`git write-tree` after the slice is applied or the branch checked out. When the
slice's stored verification is green and of that tree, of the same kind
(standalone or stacked), the same command and the same
`slicing.verify.prepare`, and its receipt still validates with exit 0, the
command does not run: the record is written again for this build — its diff,
digest, base and the patch coming off — with the time, command and receipt of
the run that measured it, and `reusedAt`; the journal says
`slice-verify-reused`, and verify prints "the same tree as the run of …, not
built again". A red verification is never taken, and a record written before
trees were kept has none and is built again. On a podman-desktop issue three
builds of twelve had built a tree that had already passed: a slice nobody
changed, built again by `--all` after another was re-cut, and a branch
materialized from the change set just built.

The typecheck is the whole repository's because a type error lands in the
package that consumes a change. Scoped to the touched packages, it once cleared
a preload-only slice that upstream CI's typecheck then failed in the renderer,
and preflight cleared it the same way. `preflight.typecheck_scope: packages`
narrows both again, and says so in the result.

**There is a third verdict, and leaving it unsaid cost a run.** A red slice has
two possible causes and they are not the same finding: the slice broke something,
or the base does not pass that command either. The second is a false accusation —
the exact mirror of a false green — so it is measured rather than assumed:
`baselineFor` resets the same tree to the base, prepares it the same way, runs the
same command, and caches the answer per base commit — the one it measured, not
the slice branch it was asked from, so a fix on that branch does not measure the
same base again — command **and preparation**. The
verdict is then `inconclusive`, which `independenceProblems` excludes,
`slices.md` renders as `⚠️`, `slice-standalone` downgrades to a warning, and the
journal records as `slice-verify-inconclusive`.

Five places knew that word. `pdkit slice verify` — the one a person runs and
reads at the moment it happens — printed `RED`, and once that sent a session
into a half-hour investigation of a fact already sitting in `slices.json`,
ending in a judgment call made under uncertainty the machine did not have. The
verdict now has three words everywhere, and the inconclusive one names where to
look.

Where to look is nearly always the same place, which is why it is named rather
than left to be found. **The verification tree is cleaned back to what git holds
on every run**, deliberately — a green standalone built on a leftover file is the
failure the working-tree check exists for. The cost is that anything a command
needs and does not itself build is absent there and present in your own checkout.
`slicing.verify.prepare` is the list that closes that gap, and both entries in it
were found by walking into the same wall: `build:core-api` because `typecheck:main`
consumes `packages/api/dist`, and `build:ui` because `typecheck:renderer` consumes
`packages/ui/dist` while upstream's own `typecheck:ui` builds it first. Either one
missing turns **every slice of every issue** red for a reason that has nothing to
do with slicing.

**A slice is a base plus a set of files, not a set of commits** — but it can be
*published* as several. One concern across layers is one slice, and `commits`
partitions its files into an ordered list of `{subject, files}`: one pull
request, a commit per layer, so main never sees half of it and a reviewer still
reads each layer apart. `materialize` commits the groups in order;
`slice verify --commits` typechecks each intermediate commit and records it as
`commitChecks`, which gate nothing. Whether upstream wants every commit to build
is an open question (podman-desktop#19798), and that question is what a commit
check answers: the whole typecheck on each prefix, not lint or tests, which
belong to the slice as a whole — what preflight holds to green.

The form a slice is verified and materialized through is one and the same:

```
git diff --binary --find-renames <base>...<ref> -- <the slice's files>
```

The reason is ordering. `slice verify --all` is step 3 of `/pd:slice`, which runs
before `/pd:pr` — that is, **before** any branch exists and before any squash. The slice's commits do
not exist at that moment, and the only thing that does is the diff restricted to
its files. `--from-pr` follows from the same shape: somebody else's published diff
is substituted for the local one and the slicer is unchanged.

Materialization is the inverse of that diff: a branch from the base,
`git apply --index --binary`, one commit. **The original working branch is not
destroyed** — if the graph turns out to be wrong there is nothing to roll back.

**A branch is only the slice while it sits where the slice says.** Once a slice
branch exists, verification builds it rather than the change set — after
materialization the branch is the slice, and a review fix lands there. What makes
that safe is a base check, and its absence cost a full run: an issue with one
slice gets the same branch name from `branches.sliced` that `pdkit worktree
create` gave the working branch, so verify found a branch, built the working tree
on the commit it had been cut from, and wrote `standalone: true` against `main`
(18835). A branch whose merge-base with the slice's base is not that base is now
refused, naming both commits; `standalone` is what the build measured, not what
the graph intended; and the base ref and its commit are stored with the run, so
the claim is checkable without `git merge-base` and a suspicion.

**A rebuild keeps what review put on the branch.** `materialize --force`
rebuilds an existing branch from `source.ref`, and `source.ref` is the commit
the graph was cut from. It moves only when the graph is set again, while a
review fix lands on the slice's branch. Rebuilt from a cut nobody set again,
the branch lost every fix since. Issues with pull requests open had such
fixes on their slice branches, and two skills sent sessions to `--force`.
So a rebuild is refused while the branch holds work the change set does not,
before anything moves. Content decides, file by file over the slice's files
and every file the branch changes. A file the branch has as the cut left it is
untouched since, and the change set's version is newer. A file it has as
`source.ref` has it is carried anyway. Any third version is work. Commits
cannot say this: a squash folds a fix into what looks like the cut's commit, a
rebase gives that commit another id, and a fix made on both branches is a
commit the change set lacks with the content it has. What the cut put there
is recorded on the slice when it is made, as `materialized`: the commit it
ended on and each file's blob. A re-cut takes out of it a file it gave back,
and records the cut of a branch cut before the record existed when the
branch's reflog has it (below). Until then such a branch has the end of its
cut read from its own history, the first commit over its base, or the last
of its groups. On a branch rebased
since its cut, a file upstream changed reads as the branch's own unless the
change set has it too. The rebuild is refused, and a cut set again from the
branch takes the file in: a refusal too many costs a command, and a rebuild
too many costs a fix on a pull request.

The refusal names the way to keep the work, which is to make the change set
hold it: `pdkit slice re-cut`, the graph cut again from the slice branches
(below). `--force` then rebuilds with the work in it, one commit or one per
group, as a squash would. There is no flag past the refusal, and a change to
another slice's file is named as belonging on that slice's branch. A rebuild that stops
partway, on a slice that does not apply where the branch stands or a commit
the hook refuses, puts the branch back where it was. A stored graph is a proposal too:
`pdkit slice show --json` given back to `slice set` is the cut as it stands,
with the deviation the person approved and, for a joined slice, its own pull
request.

**A re-cut reads the graph from the branches.** `pdkit slice re-cut` cuts the
graph on record again from where the review fixes are, one command where the
same was done by hand: the stored graph written to a file, its files edited,
and given back to `slice set` with the slice's branch as the source, or with
several slices every changed file brought into the working branch first. It
keeps what the person approved: the slices, their order and bases, the pull
request each carries, the deviation from the plan, a joined slice's commits
and the pull requests it replaces. What it changes is where the content comes
from, and a slice's files where its branch added one or gave one back, as
`filesShipped` already reads them. Those are decided with the person in the
round that made them. So it moves no state and asks for no approval: the
`re-cut` edge back to `sliced` is for a cut whose structure changes, which
this command refuses.

With one slice the graph is read from the slice's branch, which holds the
whole change set. With several, each slice owns its files. A commit on the
working branch lays each branch's version of its own files over it, and the
graph is read from that commit, so the change set stays one commit a branch
holds. Its base is chosen so that each slice's diff from it is its branch's
own diff, which is what makes the rebuild after it a reshape where the branch
stands. Where upstream changed none of the files laid between where the
working branch forks and where the branches do, the commit sits on the
working branch alone. Otherwise it is a merge with the commit the branches
fork from, and the working branch's own changes carried onto it. With
`--slice <i>` one slice is read, and the others keep what the change set holds.

It refuses what reading the branches would get wrong, naming the file: a file
two branches change; a file that moved between slices; a stacked slice whose
lower branch carries the upper one's file, or an upper branch that stands on a
lower one rebuilt since; branches on bases upstream changed a laid file
between, which only `/pd:resume` brings onto one; a file the working branch
changed since the cut that a branch holds otherwise. It refuses the working
branch checked out, since the commit goes on it, and a slice asked for that
has no branch. A file a branch added to a slice published as several commits
joins the commit of its layer, and one that no single commit's layer takes is
left to the person, through the cut by hand. And it refuses outside
`slices-approved`, `preflight-green`, `pr-open` and `review-in-progress`: after
a merge or a rework the graph is not the one being shipped. Nothing moves when
it refuses.

It refuses a branch that was not cut for the slice as the graph has it, too.
After a join or a split is approved, a slice of the new cut stands, until it
is cut, on a branch cut for other files: one that keeps its pull request, or
the name a slice before it had. Read as the slice, a file the new cut gave it,
which that branch never changed, read as given back and left the cut; and a
file the branch was cut with, which the new cut took out of the slice, read as
one a round added and came back in — in no slice any more, so no ownership
rule saw it. Both happened without a word. So a file of the slice the branch
does not change counts as given back only if a commit on the branch since it
forked touched it, or its cut wrote it; and a file the branch changes that the
slice does not hold is taken in only if its cut did not write it. The commits
on the branch cannot say what the cut wrote: a squash made in place folds a
give-back away, an amend folds a round into the cut's commit, and the cut's
commit and a round's look alike.

What the cut wrote is read where it is kept best. First the record. On a
branch cut before it, the branch's reflog, which keeps the cut as it was made
until git expires it: the commits made on the branch right after it was set
on its base — git logs `branch: Created from` or `branch: Reset to` as
materialize sets it — each on the one before, up to one per group. A start
that is not on the base is no cut, as with a branch a fresh clone checks out
from a ref that already holds the work. Neither is one undone since, the
branch reset to where it stood before it, as materialize puts back a rebuild
that stopped partway with commits already made. The reflog counts for the cut
alone: every commit it names would have a branch cut for other files read as
having had the files of such a rebuild. With neither record nor reflog, the
cut is the branch's first commit over its base, as a rebuild reads it, and an
amend or a squash may have folded a round into it or a give-back out of it.

A re-cut records the cut of such a branch when it read it from the reflog,
which has the cut as made: the slice's own files, each with its blob where the
cut ended. The next re-cut and the next rebuild read the branch as one cut
after the record existed. A re-cut takes a file it gave back out of the
record, so a round that changes it again adds it. A file it takes in is not
added: what a round added is no cut, and a rebuild from a stale change set
would drop it unseen.

A cut read from the first commit is not recorded. An amend or a squash may
have folded a round into that commit, and a record would make that claim
permanent; unrecorded, it stays a reading of the branch, until a rebuild cuts
the branch again and records the cut it makes. So with neither record nor
reflog, a file the first commit wrote that a re-cut drops as given back still
reads as one the cut wrote, and once a later round changes it again, the
branch reads as cut for other files and is refused. The re-cut that records
no cut says so in a line of its output, and in the journal. The line names
the files it dropped that way, and the way that records the cut:
`pdkit slice materialize --force`, the rebuild where the branch stands. Run
after the re-cut, the rebuild keeps what the branch holds, since the change
set holds it too; it makes the branch one commit again, or one per group,
which the next push puts on the pull request. Once a later round has changed
such a file, the rebuild is refused for that change, and the re-cut's refusal
names the file put in the slice's files by hand first, then the same rebuild.

The refusal names the branch, the file and where the cut was read, and the
way on: `pdkit slice materialize --force` cuts the branch for the slice first.
Work that branch holds and the cut does not goes into the working branch by
hand first. Beside it the refusal names the cut by hand — the file taken out
of or put in the slice's files through `slice show --json` and `slice set` —
for the person who knows what a round did. A file it would drop can be one a
round gave back where no commit shows it any more: one the slice took in
after its cut, or any file, with the cut read from the first commit. Nothing
tells that from a branch cut for other files, and there the rebuild would put
the file back without a word, since it reads a file at its base as one
nothing touched since the cut. A file it would take in, when the cut was read
from the first commit, can be a round's that an amend folded into it, or one
a round gave back, a re-cut dropped and a later round changed again. Beside
putting it in the slice's files, the refusal names the rebuild after that,
which records the cut.

Not in `sliced` either, though a join runs there. The graph in `sliced` is a
new cut waiting for its approval — a join's, a split's — and the branches that
exist were cut from the graph before it. A slice of the new cut can carry the
name of a branch cut for other files: a slice that keeps its pull request, or
the name a slice before it had. Read from that branch, a file the new cut gave
the slice, which the branch never changed, reads as given back, and would
leave the cut before anyone had seen it. Ownership and a joined slice's
commits catch some of those shapes, not a file moved into a slice that keeps
its pull request. So the re-cut would change a cut nobody has approved, and it
is refused; there, a branch's work is brought into the working branch by hand.
A branch is read as committed, and a tree standing on one with a change not
committed is warned about, since the round that made it takes it as on record.

Read from a slice's own branch, the graph records that branch's commit, and a
rebuild then moves the branch off it: on no branch, git may prune it while the
pull request is still open. A rebuild whose change set git no longer has is
refused, naming the re-cut, which reads it from the branch again.

**A slice whose pull request merged or closed is kept as it is.** Upstream
merges slices one at a time, and squash-merges them: a merged slice's change
is upstream's under another commit, and its branch stands where it was cut.
Read from that branch, its diff no longer agreed with a base the open slices
were moved onto past the merge, and the re-cut refused on its files. Now the
command reads `prs.json` through `lib/pr.js` and hands over which slices'
pull requests merged or closed. Each such slice's record is carried as it is,
held to no rule that reads the diff, and nothing is laid from its branch. A
merged one's files are upstream's now; a closed one's are abandoned, as the
rollup reads a pull request closed unmerged. Either way they are no longer the
change set's to ship, so the commit the graph is read from has them as its
base has them: upstream's merge where the open branches stand past it, or the
file before the slice where they do not. They hold no base to anything, so
nothing is refused for them, and an open slice may change one again. Naming
one with `--slice` is refused, and so is rebuilding one.

A slice stacked on one that merged or closed stands where it stands. While it
is still on the branch below, that is where its diff starts and where a
rebuild leaves it: at the branch, at the head its pull request was last pushed
or read at, at the commit it was built on, or where its reflog set it on that
branch, whichever is nearest its tip. Once `/pd:resume` has moved it onto the
base branch past the merge, it starts where it forks from that, and a rebuild
leaves it there. It is never put back on a merged slice it has left, and a
branch below that is gone is no refusal. Cut for the first time, it is cut on
the base branch, which holds a merged slice's work. Its graph record still
names the slice below as its base: the structure the person approved is kept.

**Above a slice closed without merging, a first cut is refused.** The cut
approved stands the slice on work that will not land, and the base branch does
not hold it. Cut there as above a merged slice, the branch went without the
work it was cut to stand on: `pdkit next` named `/pd:pr` for the slice,
materialize cut it on `main`, and `pr create` opened it, a cut nobody approved.
Now `standingOf` says the slice is not cut here (`cut` false), and
`uncutAboveClosed` in `lib/slice/graph.js` says it has nowhere to be cut, one
answer for every consumer: materialize refuses the first cut, naming a new cut,
`/pd:slice`, approved again; `slice verify` does not build it as stacked from
the change set, where it would go on the base branch without that work —
`--standalone` builds it alone, the question a new cut asks of it — and
`--commits` is refused the same way; preflight names the new cut where it named
materialize, and so does `slice re-cut`, in each refusal that sends a slice
with no branch to be cut first — asked for, none read, or one whose file
decides the base the change set is laid on; and `pr create`, `publish` and
`pdkit next` name it too (below). The re-cut's base refusal, which named both
`--all` and materialize for such a slice whatever was true of it, names the
one that works: `--all` for a branch here that was not asked for, materialize
for a slice it cuts, the new cut for one it refuses. A
branch already cut — on the closed slice's end, or on the base branch by an
older materialize or by hand — is taken or rebuilt where it stands, as any
branch is. There is no flag to cut it anyway: shipping a closed slice's work
under another pull request, or a slice without the work it was cut to stand
on, is what the new cut decides, verified and approved again; `--base main` by
hand on `pr create` and `publish` stays the person's way to open a branch
already cut as it stands.

**One answer, for every consumer.** `standingOf` in `lib/slice/graph.js` says
where a slice stands and what it is measured against, and every consumer asks
it, through the facade outside `lib/slice/`, with the settled slices its
command read from `prs.json` through `lib/pr.js`. For a slice on the base
branch, or stacked on one whose pull request is open, it gives the base branch
or the branch below, as before. Above a settled slice it gives the commit the
branch stands on, and whether that commit is on the base branch. Before, only
the re-cut and the rebuild asked; everything else took the branch below as the
base. Verify built a merged slice and refused a slice `/pd:resume` had moved
past the merge. Preflight and the files a stack ships read upstream's commits
since the cut as the slice's own. Drift reported as drift what the branch
already held. The cascade rebased the slice back onto the merged one. And
`pr create` refused it with the advice to merge the slice below first. Now:

- `slice verify`, with `--all` or `--slice`, keeps a settled slice as it is
  and builds none of it, and says so; a slice above one is built where it
  stands, and from the change set, a stacked slice applies nothing of a
  settled slice or below it.
- Preflight measures from where the slice stands and says why in its report.
  `filesShipped`, which `e2e-stability` and `pdkit next` read, leaves out a
  settled slice and all below it. A merged slice's files are upstream's now,
  and a series of the e2e is not asked to run again for upstream's changes; a
  closed one's are abandoned, and no pull request of the stack ships them.
- Drift keeps a settled slice as it is and measures nothing for it — its own
  merge would read as drift — and measures a slice above it from where it
  stands.
- `slice cascade` restacks nothing onto a settled slice. It keeps the slice as
  it is, and holds one stacked on it where it stands, with a line naming the
  way on: `/pd:resume` above a merged slice, a new cut above a closed one.
- The base a pull request opens against, in `pr create` and `publish`, is the
  base branch once the branch stands on it: moved there past the merge, or
  merged with a commit that keeps the slice below's own. That is measured, not
  assumed from the merge method. Still on a merged slice's end that the base
  branch does not have, as a squash leaves it, the pull request would carry
  that slice's commits again: refused, naming `/pd:resume`, for the base
  branch named by hand too. Above a closed slice, refused wherever the branch
  stands — on that slice's end, on the base branch without its work, or not
  cut — naming a new cut; `--base main` by hand is the person's choice to open
  a branch already cut as it stands, with that work on the closed slice's end.

Where nothing says where the slice below ended — its branch gone, no head on
record that the branch holds, no commit it was recorded as built on, no
reflog start — the fork with the base branch was taken, and from there the
slice below's work read as the slice above's: a re-cut took its files in
without a word. Now, while the branch changes the slice below's files measured
from that fork, every consumer refuses, naming the two ways to say where the
slice below ended: `pdkit pr refresh <k>`, which records the head its pull
request was last at, or the branch below put back with `git branch`. The one
evidence taken in their place is the stacked branch's reflog, read as the
re-cut reads a cut there. Its newest start counts when it names the branch
below, as materialize sets a stacked branch on it, and only while nothing
since moved the branch but commits on it and resets that keep the start under
it. A rebase since — a restack on a newer slice below — and the start is no
longer where the branch stands: refused too.

**A rebuild reshapes a branch where it stands.** A slice's first branch is
built on the base as it is then. A rebuild — `--force`, after a re-cut or
over a change set that moved on — is built on the commit the branch already
stands on: where it forks from the base it declares, or, stacked, the branch
below as that is now. Built on the base as it was that day, the rebuild of a
branch cut weeks before rebased it onto upstream as well. On every issue with
a pull request open that no longer applied, and the branch was put back:
there was no way to squash a branch without rebasing it. A stacked slice
rebuilt on the branch below is restacked, as `slice cascade` restacks it, and
neither moves the stack onto upstream. Above a slice whose pull request merged
or closed, the branch below is no longer the stack's, and the rebuild leaves
the slice where it stands (above). Moving a slice onto a newer upstream
is `/pd:resume`'s job, done slice by slice and on purpose. A change set cut
on another base than the branch stands on need not apply where it stands.
The working branch forks where the work began, and a slice's branch where it
was materialized or `/pd:resume` moved it, often hundreds of upstream
commits later; a file upstream changed in between is a hunk that applies on
one and not on the other. Then the branch is put back, and the refusal names
both forks and the way on: `pdkit slice re-cut`, which puts the change set
where the branch stands. On one of the issues with a pull
request open, that was the only thing between its branch and a rebuild. The
commit a branch was built on is recorded in `materialized` as `base`, which
answers where git finds no fork at all.

**Freshness is checked by digest.** `slices.json` stores, per slice, the `sha256`
of that exact diff and the base SHA. `slice-standalone` in preflight recomputes
it in place: a mismatch is a **`fail` demanding a re-run, not a `pass`**. A green
verification of yesterday's diff is exactly the proof `lib/evidence.js` was
written against. As a side effect this also checks materialization: a slice
branch's diff must match, byte for byte, what was verified.

| Mechanically, `pdkit slice set` | Left to `pd-slicer` |
|---|---|
| no two slices share a file | whether a slice stands on its own **in meaning**, without the next one |
| the union of slices is the whole diff; a changed file in no slice is an error | whether a slice is groundwork that must be acknowledged in the PR body |
| `base` is `main` or another slice; the graph is acyclic | which files make a meaningful slice at all |
| a slice whose standalone run is red cannot branch from `main` | the wording of `Why separate`, and of the sentence in a body that says where the logic is |
| `extension-api` files are in one slice, first, with no other layer | |
| a slice's R-IDs are derived from the tasks owning its files, plus the requirements of every task that owns no files at all; the union covers the frozen set | |
| `max_files_per_slice`, and a slice spanning layers — a warning, not a refusal | |
| an existing IPC channel's two ends are in one slice | contracts no detector reads: events sent by name, config keys |
| no more slices than the plan's hypothesis without `whyDeviates` | whether the deviation is a reason or a preference |
| `commits` partition their slice; every subject is a conventional commit | the order of the commits and what each is called |

`slices.md` is **rendered from `slices.json`**, never printed by an agent. Its
merge order says "any order" for slices no stack connects, rather than listing
their indexes with arrows; that list once went into three PR bodies as an order
nobody had verified. `merge-order` in preflight fails a body that states an
order the graph does not have.

**Joining slices that are already out.** `pdkit slice join` merges slices into
one whose commits are the joined slices, under the subjects their branches were
published with, and records the pull requests it replaces (`supersedes`). It
goes through `build()`, so every rule above holds for the result. Slices it
renumbers are matched by slug, and a published one keeps its pull request and
its branch. It refuses a branch review moved away from the change set: joining
from the change set would drop that work. The refusal names each file, then
the way to bring the work in, once: `pdkit slice re-cut --all`, which lays each
slice's files from its branch over the working branch, then the join again
with `--ref` the working branch. In `sliced`, where the re-cut does not run
(above), it names a `git checkout` per branch on the working branch instead,
as it did before the re-cut existed. The issue goes back to `sliced` with
a reason, the graph is approved again, and `pdkit pr supersede` closes each old
pull request with a reply token for it, after the new one is open.

---

**In brief** — [`architecture/`](../../architecture/README.md): [4 · The slicer](../../architecture/04-slicer.md)

**In practice** — [`workflows/`](../../workflows/README.md):

- [§3 — A feature, cut into several pull requests](../../workflows/03-feature-in-several-prs.md)
- [§11 — Upstream asks you to split an open pull request](../../workflows/11-split-open-pr.md)
- [§11a — Upstream asks you to join open pull requests](../../workflows/11a-join-open-prs.md)

← [`/pd:audit`](audit.md) · [Contents](../README.md) · [`/pd:pr`](pr.md) →
