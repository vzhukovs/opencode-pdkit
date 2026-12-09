# The critic's round of `/pd:plan` — reviewing the plan before any code

[Specification](../README.md) › [4. Contracts](README.md) › The critic's round

A round of the plan's review runs inside [`/pd:plan`](plan.md), between the plan
written and its approval; it was a command of its own, `plan-review`, until the
two became one phase. Fresh context, through `pd-plan-critic`, on a model of its
own. **The ordering matters more than the content: machine first, then model.**

0. `pdkit plan snapshot <n>` — the plan this round reads, copied to
   `reviews/r<k>/` before anything reads it. A revision edits `plan.md` and
   `tasks/` in place, so without the copy the next round has nothing to
   compare with.
1. `pdkit plan check <n> [--json]` — mechanical failures. Template sections
   present; `Owns` exclusive between tasks; `Done when` a command in backticks
   rather than prose; every R-ID closed by at least one task and every task
   citing an existing R-ID; `e2e coverage` filled in; `Slice hypothesis`
   non-empty; no `[NEEDS DECISION]` left; no `Context` line saying something is
   absent that cites neither a `file:line` nor a `searched:` query; every
   `- After:` names a task the plan has, and no two tasks wait on each other.
   In a plan with `## Reuse`, `## Modes`, `## Gates` and `## Body must
   disclose`, also: every task that owns code, not only specs, lists a case
   under `## Tests` in its task file, and every task that owns code runs a
   typecheck and a lint of its files in its `Done when` — a lint that names
   each file, a directory above it, or the whole project. A plan with none of
   those sections was written before they were asked, and is read as it was,
   with a warning that says so; the approval and the audit read it the same
   way. With `probe.json` on record (`pdkit plan probe <n>`, run on the base
   branch), it also warns about every live task whose `Done when` was never
   run, ran as another command, or did not exit 0 — with the last line it
   printed — and, in a plan with those sections, about every task that changes
   code whose `Done when` exited 0: it passes before the change it is meant to
   prove. Red sends the plan back to be redone before any critic starts.
2. `pd-plan-critic` receives `pdkit plan brief <n>` **as it prints it**: where
   the plan, the research and the code are, that report, what the last round
   accepted and every round rejected, and the shape of the report. The round
   runs in the session that wrote the plan, so its author fills in the
   report's language and adds nothing: no fact of its own, no word on where to
   look. What a critic finds follows what its prompt mentions, and the author's
   line in it would be a choice of findings made before the review. The critic
   spends itself on the questions code cannot check: is this task needed at
   all, does a utility for it already exist, and does each red probe fail
   because the code is not written yet or because the command can never pass.
3. A full round of a plan with more than four live tasks in more than one area
   is split between critics. `pdkit plan areas <n>` groups the live tasks by the
   part of the repository their `Owns` names — `packages/<x>`, `extensions/<x>`,
   else the first directory, `root` for a file at the top, `gate` for a task
   that owns nothing — with what each task waits on and what waits on it. The
   skill joins areas that share a task, then the smallest, into three groups at
   most, and launches in one message a critic per group (`--area <a>,<b>`) and
   one across the whole plan on duplication and upstream's review rules
   (`--axis duplication`). A scoped brief lists its tasks whole, with each edge
   that leaves the scope; what a critic sees outside its scope is a line for
   the critic whose scope it is, not an item.
4. A repeat round is a **delta** when the plan the last round read was kept:
   `pdkit plan diff <n>` names the tasks added and removed, the parts of each
   task that changed and in which file — `Tests` among them — whether `Frozen
   interfaces`, `Slice hypothesis` or `Upstream compliance` changed, and calls
   the change structural when tasks were added or removed, the slice
   hypothesis changed, or a frozen interface entry no task is in changed.
   Interfaces are compared entry by entry: every task in an entry that
   changed, before or after the edit, is a changed task with `Frozen
   interfaces` among its parts. One critic gets
   `pdkit plan brief <n> --mode delta`: the diff, the last round's decisions,
   and each changed task with its neighbors — its `After` both ways and the
   frozen interfaces it shares. A structural change is in the same scope: a
   task added since is read whole and is a row of the map, a task removed is
   named with what to check of it, and a rewritten slice hypothesis or
   interface entry no task is in is a part to check against the tasks. The
   critic checks that the decisions were applied, then the changed tasks and
   their neighbors, and outside the change raises only a defect that would
   stop exec, marked as outside the delta. The report says under its title
   which mode the round ran in, and why.
5. The reports are merged and not edited: one item per defect, a disagreement
   shown with both positions and left to the person, and a `## Coverage map` —
   every live task against nine checks (order, `Done when` runs on the base,
   `Done when` fails while the requirement is unmet, the neighbor's pattern,
   local directory rules, environment modes, duplication, the task's tests,
   upstream's review rules its design settles), each cell `✓`, `—` or `?`.
   Every `?` is a C item. A finding the plan's author thinks is wrong stays in
   the report, and is answered to the person with the fact that says so.

**An amendment's round.** A proposed amendment that adds or replaces tasks is
reviewed by one critic over its tasks: `pdkit plan brief <n> --amendment A<k>`
reads them from the amendment, since they are not in `plan.md` until its
approval, each with its `Owns`, `After`, what it replaces and what its probe
(`pdkit plan probe <n> --amendment A<k>`) recorded, and a coverage map with a
row for each. Handed beside a delta brief, they were in no row of the map, and
the delta listed the tasks the previous amendment had added instead. An
earlier round's decisions are handed over to check only when that round read
the same amendment: a round belongs to the change whose journal entry it
follows, the plan written or the amendment proposed.

Why a delta: a repeat round reviewed whole cost about what the first did,
and most of what it read had been read the round before; a round narrowed to
the decisions and the change cost about a third. A second round is there for
the first round's A items and what applying them changed, structural or not:
a task added, a slice hypothesis rewritten. What changed is a fact
`lib/plan-rounds.js` computes; whether a round reviews the change or the whole
plan is the skill's call, and a full round where a delta is possible is the
person's.

Why several critics, and why a map: one critic on a plan of a dozen tasks
reached the ceiling of its context every round and read a different part of
the plan each time, so findings that had been in it from the first round
surfaced one round at a time, and no report said what had been read. Which
task is in which area is a fact `lib/plan-areas.js` computes; how areas are
grouped among critics, and how their reports are merged, is the skill's
judgment.

The machine-first split rests on the same argument as the API-surface grep in [section 7](../07-preflight.md): this
is not a heuristic for an agent, it is a grep. An Opus looking for an overlap
between `Owns` lists is an Opus that may not find it; `pdkit plan check` cannot
fail to.

The output is `plan-review.md`, and the state does not move: a red `plan check`
means the plan is rewritten, not that approval is refused, and the human decides.
An earlier round's file is kept as `plan-review.r<k>.md`, and the plan it
read as `reviews/r<k>/`. Once the report is written, `pdkit plan reviewed <n>`
journals the round — `plan-reviewed round-<k> mode=<full|delta|unknown> A=<n>
B=<m> C=<l>`, read from the title, the `Mode:` line and the letter sections —
which is where the round's review ends and its revision begins for
`pdkit cost --planning`, and where `pdkit next` resumes when the session ends
before the person has decided the findings.

The human's decisions are taken in rounds, as the design's are: a C item that
is a fact is looked up first, each item is a question, and for an A item the
critic's fix is the recommended answer. They go into `plan-review.md` as
`## Operator decisions (round N)`, one line per item. While that round has not
been applied, `pdkit next` names `/pd:plan <n>` with nothing after it: the
skill reads the decisions itself, applies the accepted ones — to `plan.md`, or
to the amendment the round reviewed — and closes the round with
`pdkit plan revised <n>`. An accepted A item that states a fact about the
repository rather than about the plan is put to the human as a candidate for
`knowledge/`, one question each. A yes is written on the item's decision line,
`— knowledge: <fact>`, and `pdkit knowledge check` collects those lines for
`/pd:knowledge`.

What follows a revision is a rule of the state machine, not a habit. Another
round when an A item was accepted or left with no decision, when the revision
changed a task's `Owns`, `After`, `Done when`, `Satisfies` or `Slice`, or when
`plan diff` calls the change structural — and when the round has no snapshot,
since then nothing says what changed. Otherwise `pdkit next` names the
approval, which stays a human action; a round can still be asked for.

---

**In practice** — [`workflows/`](../../workflows/README.md):

- [§1 — A bug fix](../../workflows/01-bug-fix.md)

← [`/pd:plan`](plan.md) · [Contents](../README.md) · [`/pd:validate`](validate.md) →
