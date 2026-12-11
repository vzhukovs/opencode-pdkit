# `/pd:plan <issue>` — the plan as the only handoff artefact

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:plan`

One phase from the issue record to the approval: reconnaissance, the design
settled with the person in rounds, the plan, a critic's review of it in a fresh
context, the person's decisions on what the critic found, and the revision. The
review was a command of its own until the two became one phase; what a round of
it is stays on [a page of its own](plan-review.md).

| The plugin | The person |
|---|---|
| looks up every fact a decision turns on — scouts, the probe, a library's documentation — and asks for none of them | decides the design, question by question, each with the answer the plugin recommends |
| writes the plan by the design agreed, then checks and probes it | — |
| has it reviewed by `pd-plan-critic`, cold, on another model, from a brief nobody writes by hand | decides each finding, the critic's fix recommended for a must-change item |
| applies the decisions, and runs another round when the state machine's rule asks for one | approves the plan, by a command |

**0. Where it starts.** `pdkit next` names the step, and every step ends at a
point the files hold, so a session that ends between two of them is resumed
rather than restarted: `research.md`; a draft `plan.md` with the agreed design;
`planned`; the round's report, recorded by `pdkit plan reviewed`; its
decisions; `pdkit plan revised`. A report recorded since the plan was last
written, with no decisions yet, is where the next session starts — and only
such a report: one an earlier plan of the same issue left on disk, before a
rework sent it back through triage, is not this plan's.

**1. Reconnaissance.** First what is already known: triage's scouts asked where
the behavior lives, what resembles the fix and how the area is tested, and
their maps are in `research.md`; the person's answers to triage's questions are
in `## Decisions` of `issue.md`, and the plan builds on them — a fact that says
one was wrong goes back to the person as that, never into the plan in silence;
when the issue was reset or rolled back before, `pdkit plan lessons <n>` prints
what the archived reviews raised and what was decided, and `research.md` gets
it under `## From earlier attempts`. Then `pd-scout` runs **in parallel**, one
per gap — a question of the three that `research.md` leaves open or answers for
another region, the local rules and modes below, which triage does not ask for,
a fact a decision turns on — and, with no `research.md` to start from, at least
three, on those three questions. Each is handed the entries of
`knowledge/pitfalls.md` and of the earlier attempts that bear on its region,
and asked, besides its question, for two sections: the **local rules** of the
directories the change will likely touch and of those above them — the
obligations in their `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING*` and `README*`,
quoted — and the **modes of the environment** its component runs in, with how
the neighbors handle each. `research.md` merges both into sections of those
names. The scout's response format is strict — ≤ 50 lines with those two
sections, every claim carrying `file:line`. The host does not read files
broadly itself.

**2. The design, in rounds.** What reconnaissance leaves open about how the
change is built is a tree of decisions, asked as triage asks what the issue is:
in rounds, the frontier in one call of Open Code's `question` tool, the answer
the plugin recommends first and worded so that taking it is a yes, the facts
looked up and never asked. The tree holds the open questions triage marked for
the plan; the choices the scouts' maps leave open; the design upstream's rules
hold a change to, where the code does not settle it; **the seams** the change
is tested at — existing before new, the highest the behavior can be observed
at, as few as hold it, each with what it catches and what it misses, what may
count as one being §2 of upstream's rules and what the neighbors' tests do —
and with them `e2e coverage`; **the slices**, the pull requests the change
becomes, each with its type and scope, its one concern, what it delivers and
how it is verified on its own; and **a word**, where the issue or the person
names a thing otherwise than the code does. The design is read back and
confirmed before any task is written, and recorded under `## Open decisions` in
`plan.md`, a `P<k>` line per question, its answer, and whether it was the
recommended one. A question not asked becomes `[NEEDS DECISION]` in the plan,
and that blocks approval.

**3. The plan** by `templates/plan.md`, and a task file per task by
`templates/task.md`. The plan is the index, the contracts and the slices: in
`plan.md` a task is its header and one `Intent:` sentence, and its Rules,
Context, Tests, Steps and Notes are in its task file only. A plan written before that
split, with Steps in `plan.md`, is still read as it was. Eleven requirements;
a breach means a rewrite:

1. Each task owns its files **exclusively**. Overlap is a planning error. A task
   that writes nothing — a whole-suite gate, a measurement — declares
   `Owns: (none — verification only, writes no files)`, which is read as no files
   at all; it is legitimate exactly while its `Done when` runs, the hook refuses
   every write it attempts, and every slice inherits what it satisfies.
2. `Done when` is an executable command with expected output. Prose is forbidden.
   For a task that owns code it runs the typecheck and the lint of the task's
   files beside its tests.
3. Interfaces between tasks are hoisted into `Frozen interfaces` as real signatures.
4. A task is 1–3 files.
5. Every context item cites `file:line` from the reconnaissance. An item saying
   something is absent from the codebase or an API has no line to cite, and
   cites the search instead: `searched: <query> in <where> -> 0`.
6. Every task declares `satisfies: [R1, R3]`. A requirement with no task and a
   task with no requirement are both errors.
7. `Upstream compliance` is filled in from `knowledge/upstream-rules.md`.
8. The order is written down: `- After: T4` on a task that cannot start
   before another is done, and the blocks in the order they should run.
   `pdkit task start` enforces `After`; `pdkit task list` shows the queue.
9. `Slice hypothesis` — the cut the person agreed in the design, each slice
   with what it delivers and how it is verified alone.
10. Every task that owns code lists its tests under `## Tests` in its task file,
    at the agreed seams, a row per case: the behavior or path, the conditions,
    the assertion, and why it fails without the change — every path it changes,
    the error path included, both sides of a condition it adds, every side
    effect, and an assertion on completion for anything asynchronous.
    `pd-implementer` writes exactly these cases and names any it adds.
11. The design follows upstream's review rules — the `rules.md` of
    `review-podman-desktop`, read from `upstream/main` through `pdkit rules
    path` — as the design rounds settled it: how a behavior is tested, the
    shape of the state, how data loads and where logic lives, how errors are
    handled, what is reused and how it is named. Each task file says which
    sections it answers to, under `## Rules`, at least every section `pdkit
    rules for` its files names; `plan check` refuses one that leaves a section
    out. Only the syntax is left to the implementer.

Four sections of `plan.md` answer what the critic would ask: `## Reuse` (what
exists that a task could reuse or would copy, each search with what it found),
`## Modes` (each mode the code runs in, rendering and async included, and how
the plan handles it), `## Gates` (the typecheck, lint and tests of each task,
and the gate that checks again a file a later task changes) and
`## Body must disclose` (what a slice's pull request body has to say because
the plan decided it — what a revert of the pull request would not undo, and
among the design's decisions only one that is hard to reverse, would surprise
a reader without its context, and was a real choice).
Before `pdkit plan check`, the plan is read against the critic's checklist and
coverage map, so that a question the critic would ask is answered or closed
first. Then `pdkit plan probe <n>` runs every `Done when` on the base branch and
records what each printed, so the critic sees which commands fail for want of
code and which can never pass — and, of a task that changes code, which one
passes before the change it is meant to prove. Then the issue moves to
`planned`.

Item 9 is the non-obvious one and it is critical. Plan without slicing in mind
and the diff comes out interleaved, and cutting it into atomic pull requests
afterwards is impossible without rewriting the work.

**4. The critic's round** — [its own page](plan-review.md): the plan snapshotted,
the mechanical check before any model, full or delta, one critic or several
over the plan's areas, each handed the brief `pdkit plan brief` prints with
nothing added by the plan's author, the reports merged without a finding
edited, and the round journaled by `pdkit plan reviewed`.

**5. The findings, in rounds.** A C item that is a fact — a run on the base, an
event a packaged build fires, what a library does — is looked up before the
person sees it, and goes to them with what it showed. Each item is a question:
for an A item the critic's fix is the recommended answer, and the plan's
author recommends otherwise only with a `file:line` that contradicts the
finding, shown beside it; a disagreement between critics goes with both
positions; an item whose fix depends on another's answer waits for the next
round; an accepted A item that states a fact about the repository is put as a
knowledge candidate. The answers go into `plan-review.md` as `## Operator
decisions (round N)`, the shape `pdkit next`, `pdkit plan lessons`, `pdkit
knowledge check` and `pdkit cost --planning` read.

**6. The revision** applies the accepted items to `plan.md` and the task files
and nothing else, appends the critic's notes for exec to the Notes of the tasks
they name without a decision, re-probes the commands it changed, and ends with
`pdkit plan revised <n>`. Whether another round follows is a rule of the state
machine, [on the round's page](plan-review.md).

**7. The approval** is the person's, and a command:
`pdkit ids freeze <n> && pdkit state <n> --to plan-approved`. Both refuse an
empty requirement set first, naming `pdkit ids requirement`, then a plan that
fails `pdkit plan check`, which reports an empty set on a line of its own.

**Where it does not start.** A plan traces each task to an R-ID, and triage
allocates them: an issue with none allocated, on a route that plans, is not
planned here. `pdkit next` names `/pd:triage` for it, and the move to
`planned` refuses it, from `triaged` and from `answered`; step 0 stops before
any reconnaissance. An adopted plan, written before the plugin with no R-ID on
record, is held at its approval, and `pdkit next` names the allocation ahead
of its review.

**An amendment** that adds or replaces tasks is reviewed here as well, before
the person approves it, wherever it was raised: in `/pd:exec` when tasks
stopped on the plan, in `/pd:pr-sync` when a reviewer asked for what changes
something the plan decided, in `/pd:resume` when upstream's code moved it. Its
tasks are not in `plan.md` until the approval, so `pdkit plan brief <n>
--amendment A<k>` briefs one critic over them, each with its probe; the
findings go to the person in rounds, the decisions are applied to the
amendment, and `pdkit amendment approve` stays the person's. While an
amendment is proposed, `pdkit next` names the step its review is at, before the
phase the issue is in: none of its tasks can start until it is approved. And
`pdkit amendment approve` refuses one whose review is not applied: four of the
five amendments with tasks that a review round or a rebase raised were approved
in the turn that proposed them, their tasks reaching execution with no critic
having read them. The person can still approve one unreviewed, with
`--unreviewed --reason "<why>"`, and the journal keeps the reason. Plan
changes are made in `/pd:plan`, as code changes are made in `/pd:exec`.

## Why one phase

Three skills of mattpocock/skills ([section 0](../00-references.md)) take an
idea to tickets in one context: `grill-with-docs` interviews the person about
the design, `to-spec` writes what was settled — with the seams the feature is
tested at, agreed with the person — and `to-tickets` cuts it into slices and
asks the person whether the cut is right. Planning here did the same work in
two phases on two models, and the second has no counterpart there: their review
is of the code, after it is written. So the phases are one, and the critic is
kept, inside it.

What the split cost was measured on the rounds that recorded their decisions.
The first round of a feature's plan raised twenty-five items, and every one but
the five that had to change was left with no decision. In the twenty rounds
after it, what was left undecided was the C items, one or two a round, and
most of those were facts a lookup could settle — whether an event fires in a
packaged build, whether a command passes on the base. Of the items that were
decided, nine in ten were accepted. Before the move to Open Code, the review
rounds and their revisions cost four to six times what writing the plan had.
And an amendment's review went through two more sessions than its drafting:
one to review it, one to apply the decisions.

So the phase takes, from those skills:

- **the interview as a tree, in rounds**, for how the change is built, the way
  triage took it for what the issue asks — the recommended answer first, facts
  looked up and never asked, done when the frontier is empty and read back
  before anything is written;
- **the seams, agreed before the tests are planned**: a task's cases are then
  checked against seams the person chose, not discovered by a review round;
- **the cut, asked as a cut** — but of pull requests, not tasks. A pull request
  is what the person and the maintainer review, and a task, one to three files
  owned alone, is a unit of execution with nothing to ask about;
- **the critic's findings decided the same way**, as questions, so that a
  long list is answered one yes at a time rather than left.

And not:

- **user stories**: the requirement set is the trace a pull request cites, and
  a second list of what the change does would be a second home for it;
- **specs without file paths**: theirs live for months; a plan lives for days,
  and its `file:line` are how it is checked;
- **vertical slices as pull requests**: upstream reviews a pull request for
  one concern — an API change, a UI change and a refactor apart — so the
  slices here are cut by concern on purpose;
- **a glossary and decision records in the repository**: it is somebody
  else's, and nothing is written into it; what a reviewer must know of a
  decision goes into the pull request's body.

What the machine holds of the rounds is what it held before — the decisions'
shape, the round's journal entries, where the next session starts. That a
decision was asked rather than assumed is prose, and
[section 13](../13-status.md) says so.

---

**In practice** — [`workflows/`](../../workflows/README.md):

- [§1 — A bug fix](../../workflows/01-bug-fix.md)

← [`/pd:diagnose`](diagnose.md) · [Contents](../README.md) · [The critic's round](plan-review.md) →
