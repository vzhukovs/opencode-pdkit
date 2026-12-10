---
name: plan
description: "Plan an issue: scout the code, settle the design with you in rounds, write the plan, have a critic review it cold, and settle its findings with you, up to the approval, which is yours. Also reviews a proposed amendment."
argument-hint: "<issue-number>"
disable-model-invocation: true
model: openai/gpt-6-astra#xhigh
---

The plan is the only artefact that carries intent to the implementer, and this
phase takes it from the issue record to the approval: reconnaissance, the
design settled with the person, the plan, a critic's review of it, the
person's decisions on what the critic found, and the revision. The review was
a phase of its own once, and every round sent the plan between sessions — to
the review, back here for the revision, to the review again.

Two rules split the phase, and neither is new:

- **Finding facts is yours; deciding is the person's.** A fact a decision
  turns on is looked up — a scout, the probe, the documentation — and never
  asked. A decision is put to the person with the answer you recommend, and
  waited for. Triage settled what the issue asks for this way; this phase
  settles how the change is built.
- **The author of a plan is its worst reviewer.** You write the plan;
  `pd-plan-critic` reviews it in a fresh context, on another model, from a
  brief nobody writes by hand. You run its round and do not argue its
  findings away: they go to the person as the critic wrote them, with
  whatever facts you found beside them.

## 0. Where to start

`pdkit next <n>` names the step, and the files say the rest:

| What is there | Start at |
|---|---|
| the issue `triaged` — or `answered`, and back for product work — and no `plan.md` | section 1 |
| the issue `triaged` again after a rework, triage done since, the refused attempt's `plan.md` still on disk | section 1, the refused attempt read first (below) |
| a draft `plan.md` whose `## Open decisions` holds the agreed design, and no task | section 3; the design is not asked again |
| `planned`: "the plan is written, and the critic's round comes next" | section 4 |
| "another round of the critic, over what the revision changed" | section 4, a delta round |
| "the findings of review round k wait for your decisions" | section 5, from the report in `plan-review.md` |
| "applies the operator decisions of review round k" | section 6 |
| the approval line | section 7 |
| an amendment: "amendment A<k> adds or replaces tasks", or its findings, or its decisions | "Reviewing an amendment", below |

Nothing has to be pasted after the command. Anything that is pasted is read as
one more answer from the person, not as a substitute for what the files hold.

A bug with no diagnosis on record, where `pdkit next <n>` names
`/pd:diagnose <n>`, is not planned here yet: the move to `planned` at the end
of section 3 refuses it, and a plan written first is written from the map the
diagnosis exists to replace. Say so, and stop.

## 1. Reconnaissance

First, what is already known, so the scouts do not find it again.

**Earlier attempts.** An issue a rework brought back — `pdkit state <n>`
shows the move, `rework: <what was refused>` — still has the refused plan on
disk, and its pull request open. Write under `## From earlier attempts` in
`research.md` the design the review refused, in the reviewer's words, with the
`P<k>` lines of `## Open decisions` it came from: section 2 asks those
decisions again and does not recommend the refused answer, and the plan written
now replaces the refused one.

An issue that was reset or rolled back has its earlier reviews archived, and
nothing else reads them:

```
pdkit plan lessons <n>
```

It prints every archived round's A and B items with the decision lines
recorded on them, or that there is no archive. Write what was decided to
`research.md` under `## From earlier attempts`, one line per item: an accepted
item as what it established about the repository, with its `file:line`; a
rejected one with the reason given. An item with no decision line is left out,
and the section says how many were. A review printed as the same text as
another archive's is read there.

**The traps.** `${CLAUDE_PLUGIN_ROOT}/knowledge/pitfalls.md` holds traps this
repository has set before, each with where it lives.

**The rules the code will be reviewed by.** `pdkit rules path` reads
upstream's own review skill from the base branch and prints where it is kept:
`rules.md`, the rules a maintainer's review holds every pull request to, and
`procedure.md`, how they are applied and what really blocks. Read both whole
now: section 2 decides the design by them. If it refuses, the base branch does
not carry the skill — do what it says before going on.

**What triage mapped.** Triage's scouts asked three questions — where the
behavior lives, what already resembles the fix, how the area is tested — and
their maps are in `research.md`. Read it before sending anyone. A question it
answers, with `file:line`, for the region the plan will change, is not asked
again: on one issue the planning scouts re-read what triage's had, at four
times the cost.

**What the person decided at triage.** `## Decisions` in `issue.md` holds
every question triage put to the person, with the answer: how the issue reads,
what is in scope and what is left out, whether upstream was asked first, the
route. They are settled, and the plan builds on them. A fact found here that
says one of them was wrong goes to the person as exactly that — the decision,
the fact with its `file:line`, and what changing it would change — and is
never applied quietly in the plan. An `issue.md` with no such section predates
it, and its requirements are what was agreed.

**What the diagnosis measured.** A bug was diagnosed before it reached here,
and `diagnosis.md` under the issue holds what `/pd:diagnose` found; `pdkit
diagnosis show --issue <n>` says which outcome. It is fact, and the plan builds
on it rather than deriving it again — no scout maps the cause a second time:

- **reproduced** — the confirmed cause at `file:line` is what the fix
  addresses; the loop is the symptom on the base, counted by pdkit; the
  minimized scenario is where the first task's tests start, where it fits —
  their red is the loop's red, at the seam; and the seam verdict says whether a
  test can hold the fix there. A verdict of none is a decision for section 2:
  the refactor that makes a seam, as a task of its own first, or a test at
  another seam with what it misses said.
- **not reproduced** — the cause is a hypothesis, the likeliest of those the
  diagnosis left, and the plan says so wherever it relies on it; `## Body must
  disclose` gets a line saying the bug was not reproduced, and why.
- **waived** — the person's reason is in it; the plan proceeds from the map,
  as before the diagnosis existed.

A plan that moves away from what the diagnosis found takes it to the person as
a decision, with the fact that moves it — as for triage's.

Then `pd-scout` agents **in parallel**, one per gap, each with a question
`research.md` does not answer:

- any of those three it leaves open, answers without `file:line`, or answers
  for another region than the one the plan will change;
- the **local rules** and the **modes of the environment** below, which
  triage does not ask for — one scout for the region the change touches, or
  one per region when it spans several;
- a fact one of the decisions in section 2 turns on.

With no `research.md`, or one that answers none of the three, it is a scout
per question, three at least. Each scout's prompt carries, with its question,
the `pitfalls.md` entries that bear on the region it maps (the whole file,
while it stays near 300 lines and the region is unclear) and the lines of
`## From earlier attempts` that touch it. A scout handed an entry checks it
against the code it reads and cites the current `file:line`; one the code no
longer bears out is a finding, not a premise.

Every scout's prompt also names the directories of its region the change will
likely touch, and asks for two sections after its answer:

- **Local rules** — the `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING*` and
  `README*` in those directories and in each one above them, with every
  obligation a change there is held to ("in the same change, update X", "do
  not do Y") quoted word for word with `file:line`; none found, the search.
  The root's files are the same for every scout, so one scout goes up to the
  root — the one asked where the logic lives, or, when `research.md` answers
  that, the one asked for the local rules; the others stop below it.
- **Modes of the environment** — the modes the component it maps runs in
  (the operating system, a packaged or a development build, more than one
  runner or provider, a flag) and how the neighboring code handles each, a
  skip or a branch, with `file:line`.

A scout answers what it is asked and nothing beside it. A directory's rule
about what else changes with the code, or a runner that drops what the others
pass, reaches the plan from reconnaissance only when a brief asks for it;
otherwise the critic finds it, one round at a time.

Their format is fixed: ≤ 50 lines with those two sections, every claim with
`file:line`, no recommendations. A scout that proposes a solution has exceeded
its brief, and its proposal has not been checked against the others.

Do not read the code broadly yourself. Scouts exist so you read 40 lines
instead of 4000; reading both is the failure mode this structure was built
against.

Wait for every scout's report, then add the compressed map to `research.md`,
below triage's, and after it two sections that merge what the scouts returned:
`## Local rules`, one line per obligation with its `file:line` and the
directory it binds, the same rule from two scouts once; and
`## Modes of the environment`, one line per mode with how the neighbors
handle it and where. A section with nothing in it keeps its heading and the
searches that came back empty, so a reader can tell "none" from "not asked".

## 2. The design, settled in rounds

What reconnaissance leaves open is a set of decisions about how the change is
built, and they are the person's. Lay them out as a tree, the way triage laid
out what the issue asks: each decision branches into the ones that hang off
it — where the logic lives decides what a test can observe, and what the tests
observe decides how the change can be cut into pull requests.

**What belongs in the tree:**

- each question triage left under `## Open questions` marked for the plan;
- each choice a scout's map leaves open: two places the behavior could live,
  two helpers that could be reused, an existing one that almost fits;
- the design upstream's rules hold a change to, where the code does not
  settle it already: §3 where state and logic live and how data loads, §4 how
  an error is handled and what runs in `finally`, §6 how main-process code is
  structured, §8 the UI, §10 what is reused and how it is named — and §5, §7
  and §9, which a plan breaks before any code exists;
- **the seams** — the public boundaries the change is tested at, where a test
  observes behavior without reaching inside. Propose them: an existing seam
  before a new one, the highest the behavior can be observed at, as few as
  hold it. What may count as a seam here is §2 of upstream's rules and what
  the neighbors' tests do, from `research.md`, not a preference of yours. For
  a diagnosed bug, the seam verdict in `diagnosis.md` comes first: the seam it
  names, or its finding that none exists. One line each: what it catches, and
  what it misses. With them, `e2e coverage` —
  `required`, `optional` or `no`, and why: decided afterwards, it produces a
  test for what was built rather than for what was required;
- **the slices** — the pull requests the change becomes, since a pull request
  is what the person and the maintainer review, not a task. Propose the cut:
  each slice with its type and scope (`fix(main)`, `refactor(renderer)`), its
  one concern, what it delivers that can be seen, and how it is verified on
  its own, main working after it. Then the questions a cut raises: too coarse
  or too fine, a slice waiting on one that need not gate it, two that should
  be one, one that should be two. A contract change — an IPC signature
  through main, preload and renderer, a type every consumer reads — is one
  slice with a commit per layer, or an expand/contract sequence the tasks
  will plan; a prerequisite refactor is a slice of its own, first;
- **a word.** The plan says things the way the code says them. When the
  issue or the person names a thing by a word the code does not use for it,
  or uses for something else, which one they mean is a question, asked once;
  the plan uses the answer from then on.

**What does not:** what triage decided; the syntax that is the implementer's
— how a mock is written, a cast, a rune; and anything a fact settles. The tree
is never empty: even a one-file fix has the seam it is tested at and the one
pull request it becomes, and a round of two questions is a round.

**Facts are yours.** Before a round, look up every fact a question in it
turns on — one more `pd-scout` for the code, context7, when it is configured,
for a library. Never ask the person what you could look up, and never look up
what no question needs.

**A round is the whole frontier** — every decision whose prerequisites are
settled — in one `question` call, a question each:

- a short header, and a prompt that states the decision, its evidence with
  `file:line`, and what each answer costs;
- the answer you recommend as the first option, `(Recommended)` at the end of
  its label, and the prompt worded so that taking it means yes;
- the other answers that are real options. The person can always write their
  own.

```
header:  Seam: the registry
prompt:  Test the new entry through the registry's public methods, as its
         neighbors are tested (research.md: registry.spec.ts:12-80)? It
         catches a wrong entry and a missed refresh; it misses how the
         list renders, which the second slice tests at its component.
options: Yes, through the registry's methods (Recommended)
         No, through the IPC handler that calls them as well
```

What does not fit a prompt goes in your message before the call, not instead
of it. A question whose answer depends on another one still open belongs to
the next round. Every answer reshapes the tree: write it down as it arrives,
work out the frontier again, and ask the next round. Where the `question` tool
is not available, the round is one message — the questions numbered, each
with its recommended answer — and you wait for the reply. Ask in the language
the person writes in.

**Done when the frontier is empty.** Then read the design back as the plan
will carry it: each decision with its answer, the seams with what each catches
and misses, the slices with what each delivers and how it is verified alone,
and what the plan leaves out. Ask whether this is the design, with `Write the
plan` recommended; any other answer reopens the branch it touches. Moving on
is not a yes, and no task is written before one.

The decisions go under `## Open decisions` in `plan.md`, a line per question
in the order asked: `P<k> · <question> → <answer> · recommended | own ·
<evidence>`. A question you did not ask becomes `[NEEDS DECISION]` there, and
that blocks approval: an unasked question does not disappear, it becomes an
assumption nobody agreed to and nobody can find later. When the session has to
stop here, render a draft `plan.md` with the design under `## Open decisions`
and every other section `(not yet written)`: section 0 starts the next one at
section 3.

## 3. The plan

Fill `${CLAUDE_PLUGIN_ROOT}/templates/plan.md`, and one `${CLAUDE_PLUGIN_ROOT}/templates/task.md` per task.

**The plan is the index, the contracts and the slices.** In `plan.md` a task
is its header — Satisfies, Owns, Done when, After, Slice — and one `Intent:`
sentence. Its Context, Steps and Notes are written in `tasks/T<k>.md` and
nowhere else: written twice, every revision edits two places and every review
compares them. What `plan.md` holds beyond the headers is what tasks share —
the requirements, the plan's Context, the frozen interfaces, the slice
hypothesis, upstream compliance, and the design decisions of section 2.

**Do not plan what the implementer will see in its own files.** A step names
the file and the requirement that has to hold in it; the implementer reads
the file. The argument order of a helper the owned file already calls, the
fixture a spec already loads, a flag the first run of `Done when` asks for —
written into the plan, each is a claim about code that every review round
then checks, and when it is wrong it costs exec one attempt. Write a detail
down when the implementer cannot learn it that way: a fact in a file the
task does not own, or one without which `Done when` would pass while the
requirement is unmet. The cases a task's tests have to prove, and the design
the maintainer's rules hold it to, are not such details: the plan decides
them, in requirements 11 and 12 below.

Every one of these is a requirement, and a plan that misses one gets redone
rather than patched:

1. **Every task owns its files exclusively.** Two tasks sharing a file is a
   planning error, not a coordination problem. A task that writes nothing — a
   whole-suite gate, a measurement — writes `Owns: (none — verification only,
   writes no files)`, which is read as no files: `plan check` accepts it as long
   as its `Done when` runs, the hook refuses every write it attempts, and every
   slice inherits the requirements it satisfies.
2. **`Done when` is a command and its expected output.** Prose is refused:
   "works correctly" cannot be checked by anyone except its author. For a task
   that owns code, the command runs the typecheck and the lint of its files
   beside its tests — `pnpm typecheck:<package>` and
   `pnpm exec eslint <its files>`, say. An error a task's own command does not
   show surfaces in a later task, which may not write the file.

   It checks what the code does, never its wording: no grep of a source or a
   spec, no count of tests, no size of the diff. A requirement is held by a
   case in `## Tests` that fails without it; a grep holds a spelling, and the
   first review that asks for the same behavior written otherwise — or for one
   more test — fails a command that was green, and the fix waits on an
   amendment. On one plan, most tasks' commands grepped the code, and half of
   the stops in its execution were a review's fix that such a command, or a
   step that spelled the code out, refused. `Expected:` says the exit and what
   the run shows, not a number of tests. `pdkit plan check` warns of each
   such check as `done-when-text`; one that checks what a verification task
   writes, or a generated file, can be what the task is for — say so in its
   Notes.
3. **Interfaces between tasks are frozen, with real signatures**, so two tasks
   cannot each invent their own version of the same boundary.
4. **One to three files per task.**
5. **Every context line cites `file:line`** from section 1. A context line
   without a location was not verified. A line saying something is **absent**
   from the codebase or an API has no line to cite, so it cites the search:
   `searched: <query> in <where> -> 0`, run case-insensitive, with no window,
   for the concept as well as the name. "Not found" is not "not there" until
   that search says so. `pdkit plan check` refuses an absence that cites
   neither.
6. **Every task declares `satisfies: [R…]`.** A requirement with no task and a
   task with no requirement are both errors.
7. **`Upstream compliance` is filled in** from `${CLAUDE_PLUGIN_ROOT}/knowledge/upstream-rules.md`:
   SPDX on new files, schemas touched, `extension-api.d.ts` touched, commit
   scope. The plan must also not contradict section 1 of upstream's
   `rules.md`:
   - existing tests are not changed in the same slice as the implementation
     they test;
   - prerequisite refactors are planned as their own task, ahead of the change
     that needs them;
   - no drive-by renames or moves.

   Upstream's review skill rejects all three.
8. **`e2e coverage:` is what section 2 decided**, with its reason.
9. **The order is written down, as `- After:`.** A task that cannot start
   until another is done says so: `- After: T4, T6`. A task written ahead of
   others because it has to run on the untouched tree — a safety-net test of
   current behavior — goes first in `## Tasks`, and every task that changes
   that behavior names it in `After`. Among tasks free to start, exec runs them
   in the order the blocks are written, so write them in the order they should
   run. `pdkit task start` enforces `After`; prose in a step ("run only after
   T20") enforces nothing and is read by nobody who picks a task. A task in a
   slice carries `- Slice: S<k>`, which is what `pdkit task list` shows beside
   it.
10. **`Slice hypothesis` is the cut the person agreed in section 2.** Not the
    final graph, but tasks are ordered so cutting is possible later. Planning
    without it produces an interleaved diff that cannot be split without
    redoing the work.

    The slicer is held to it: `pdkit slice set` refuses more slices than the
    header's count unless the slicer says why. So the count in the header is a
    number, and the reasoning under the heading is written for somebody who
    will see only the diff.

    **Each slice names its pull request's type and scope, its one concern,
    what it delivers and how it is verified on its own** — `fix(main)`,
    `refactor(renderer)`, `test(extensions/podman)`. Upstream's review reads
    the title before the code and holds the semantic type to what the pull
    request does (`fix` for a feature is an `issue:`), and it holds a pull
    request to one concern: an API change, an extension change, a UI change, a
    refactor, docs and a bug fix are reviewed apart, and a prerequisite
    refactor lands first, alone. A slice whose type you cannot name in one
    word is two slices.

    **Every slice leaves main working on its own.** A contract change, such as
    an IPC signature through main, preload and renderer or a type every
    consumer reads, has no subset that does. It is one slice, with a commit
    per layer if the reviewer should read the layers apart. If it should be
    several pull requests, plan expand/contract: add the new path beside the
    old one, move the callers, remove the old one. Each step then leaves main
    working, and that split has to be in the tasks, because no slicer can cut
    it out of a diff that replaced the old path.
11. **Every task that owns code lists its tests**, under `## Tests` in its
    task file, at the seams agreed in section 2: a row per case — the
    behavior or path, the conditions, what the test asserts that a reader can
    observe, and why it fails without the change. A case at a seam nobody
    agreed is a question for the person, not a row. The list is whole when it
    has every path the task adds or changes, the error path included; both
    sides of every condition it adds — what it now leaves out and what it
    still lets through — and a change of state across it; every side effect:
    what is written, cleaned up, removed or sent; and, for anything
    asynchronous, an assertion that waits on completion rather than on what
    the UI shows halfway. A case whose last column is empty is one the
    implementer can make green with the requirement unmet. On a reproduced
    bug, the first task's first row starts from the minimized scenario of
    `diagnosis.md`, and fails without the fix on the reporter's symptom, as
    the loop does. A task that adds no behavior — a refactor, a move — lists
    the existing tests that hold it, each passing before and after. `pd-implementer` writes exactly these cases
    and names any it adds. `plan check` refuses a task that owns code, not
    only specs, with no `## Tests`.
12. **The design follows upstream's rules, as section 2 settled it.**
    Upstream's `rules.md`, read whole in section 1, and the calibration of
    `procedure.md`. Most of those rules are a design before they are a line
    of code, and the plan is where the design is chosen: §2 how a behavior is
    tested, §3 the shape of the state, how data loads and where logic lives,
    §4 how errors are handled and what runs in `finally`, §6 how
    main-process code is structured, §8 the UI, §10 what is reused and how
    it is named — and §5, §7 and §9, which a plan breaks before any code
    exists. Where a task's Intent, Steps or Tests settle one of these — a
    value kept in state, a computation placed in a component, a list copied
    under a new name, a test that waits on a halfway state — they settle it
    the way the rule says and the person agreed, and name the rule when that
    is not obvious. A design left to the implementer is decided twice: once
    in the code, and again by the review that sends it back. Only the syntax
    is the implementer's: how a mock is written, a cast, a rune.

    **Each task file says which rules it answers to**, under `## Rules`: a
    line per section, `- §n <what the design does about it>`, and at least
    every section `pdkit rules for <the files it owns>` prints — that list is
    the sections whose area those files lie in. The implementer reads those
    sections twice and reports on each; `pdkit plan check` refuses a `Rules`
    that leaves one of them out.

**Four sections answer what the critic would ask.** Each is a question
`pd-plan-critic` puts to every plan; left to it, they are answered one round
at a time.

- `## Reuse` — what already exists that a task could reuse or would copy. For
  each thing a task adds — a function, a class, a component, a list, a
  constant, a test helper — the search for one that exists, as
  `searched: <query> in <where> -> <n>`, and what it found, with `file:line`;
  then what the plan reuses, and why not the rest. A list, a rule or a card
  copied under a new name is the finding this section pre-empts. A grep is
  yours to run; reading what it finds is a scout's.
- `## Modes` — each mode the touched code runs in, from `research.md`'s
  `## Modes of the environment`, and how the plan handles it: by which task,
  or why it does not apply. Rendering and async are a mode — what a component
  awaits before its first render, and what its spec then has to wait for — as
  are the operating systems, a packaged and a development build, and the
  runners a test runs under.
- `## Gates` — the commands that check the change: per task, the typecheck,
  the lint and the tests its `Done when` runs; and for each task that changes
  a file an earlier task's gate has passed, the gate that checks it again,
  after it. A gate that ran before the last change to a file is not a gate
  for that file.
- `## Body must disclose` — what a slice's pull request body has to say
  because the plan decided it: a behavior that changes without being asked
  for, a duplication kept on purpose, what a revert of the pull request would
  not undo — data written in a new shape, a setting moved or renamed, an
  event already sent, an API extensions build against — and a decision of
  section 2 that is hard to reverse, would surprise a reader without its
  context, and was a real choice between alternatives — all three; the rest
  of the decisions stay in the plan; and, for a bug the diagnosis could not
  reproduce, that it was not reproduced and why. One line per item, naming its
  slice; `none` when there is nothing.

A section with nothing to say says so, with the search that came back empty.

**Then render and check it.** `pdkit render plan --issue <n> --values <f>
--path plan.md`, one `pdkit render task --issue <n> --values <f> --path
tasks/T<k>.md` per task — the task's values carry its Rules, Context, Tests,
Steps and Notes — then `pdkit task sync --issue <n>` so the ownership map the
pre-write hook enforces comes from the task files rather than from anyone's
memory of them.

Read it the way the critic will, before the critic does. Take each task
through the checklist in `${CLAUDE_PLUGIN_ROOT}/agents/pd-plan-critic.md` and
the columns of its coverage map — order, runs on base, fails if unmet,
neighbor's pattern, local rules, environment modes, duplication, tests,
maintainer's rules — against `research.md` and the plan's own sections. A
check you cannot answer from them is a gap to close now, with a scout or a
question to the person; a check the plan fails is a fix to make now. Each
one the critic finds instead costs a round.

`pdkit plan check <n>`: everything it finds is something the critic's round
would stop on anyway, and finding it here costs one command instead of a
round. Beside the shape, it refuses a task that owns code with no `## Tests`,
one whose `Done when` leaves out the typecheck or the lint of its files, and
one whose `Rules` leaves out a section its files lie in.

Then **run every `Done when`**, from the main checkout, which is on the base
branch:

```
pdkit plan probe <n>                      every live task
pdkit plan probe <n> --except T10,T12     leave out what takes an hour; say so
```

Read each command before it runs: the probe runs what the plan says. A plan
was approved after four review rounds and then stopped five times in exec on
commands that could never pass: a typecheck that fails on the base branch with
a config error, a lint on lines the task may not touch, a docs build that needs
an artefact nothing builds. Each was one run away. A red run here is often
expected — the spec file is not written yet — and that is fine; a red run for
any other reason is a `Done when` to fix now. A green run of a task that
changes code is the other warning: the command passes before the change it is
meant to prove — a script that passes with no test files, a spec that already
exists and runs only its old cases. Make it fail there: a new spec file, a
filter that names the new cases, a guard that fails on the base. A refactor's
command passes on both sides, and its `## Tests` says so. `pdkit plan check`
then lists every task whose command was never run, did not exit 0, or exited
0 while the task changes code, for the critic.

Then `pdkit state <n> --to planned`, and section 4.

## 4. The critic's round

Machine first, then the model. In that order, and the order is the point.

**The plan this round reads.** `pdkit plan snapshot <n>`, before anything
reads the plan: it copies `plan.md` and `tasks/` to `reviews/r<k>/`, `k` being
this round, and the next round compares the plan with that copy. Nothing else
writes under `reviews/`. Run again in the same round it changes nothing, unless
the plan changed before this round's report was written — then the copy is of
the plan as it is now.

**The mechanical failures.** `pdkit plan check <n>`: sections present; `Owns`
exclusive between tasks; `Done when` a command rather than prose; every R-ID
closed by a task and every task pointing at a real R-ID; `e2e coverage`
decided; `Slice hypothesis` written; no `[NEEDS DECISION]` left; and, in a
plan written with `## Reuse`, `## Modes`, `## Gates` and `## Body must
disclose`, a `## Tests` for every task that owns code and a `Done when` that
runs the typecheck and the lint of its files. None of these need judgment, and
none of them should cost any. Red here sends the plan back to section 3, to be
redone rather than patched, before any critic starts. Its warnings include the
probe: a task never run is run now, `pdkit plan probe <n> --task <the tasks it
names>`, from the main checkout — the critic reads, and does not run.

**Full or delta.** `pdkit plan diff <n> --json` compares the plan with the
snapshot of the plan the last round read.

- **Delta** when `base.round` equals `lastRound` — the plan the last round
  read was kept: one critic, with `pdkit plan brief <n> --mode delta`. Its
  brief carries the diff, the last round's decisions, and each changed task
  with its neighbors: its `After` both ways and the frozen interfaces it
  shares. A task added since is a changed task, read whole; the neighbors of
  a removed one are the tasks that waited on it; a changed slice hypothesis,
  or an interface entry no task is in, is a changed part of the plan.
- **Full** otherwise: the first round, or a last round whose plan was not
  kept, so nothing says what changed.

A second round is there for the first round's A items and what applying them
changed. A repeat round reviewed whole costs about what the first did, and
most of what it reads it read last time; a full round where a delta is
possible is the person's call, not yours.

**One critic or several.** A full round reviews the whole plan, and one
critic does not hold a large one: on a plan of a dozen tasks a single critic
reached the ceiling of its context every round and read a different part of
the plan each time, so findings that had been in it from the first round
surfaced one round at a time. So first, `pdkit plan areas <n> --json`:

- **Four live tasks or fewer, or one area besides `gate`**: one critic, with
  `pdkit plan brief <n>`.
- **Otherwise**, group the areas, and launch every critic **in one message**,
  so they run side by side: one critic per group, `pdkit plan brief <n>
  --area <a>,<b>`, and one more across the whole plan, `pdkit plan brief <n>
  --axis duplication`.

Grouping the areas, into three groups at most: areas that share a task are
one group, since the task is one change and its contract is read on both
sides of it; while more than three groups remain, join the two with the
fewest tasks, `gate` counting as a group of its own; and every area is in
exactly one group, never split between critics.

**The brief, as printed.** Each critic's prompt is its brief: the scope with
its tasks and the edges that leave it, where the plan, the research and the
code are, the check report with every probe warning, what the last round
accepted and every round rejected, and the shape of the report with its
coverage map. Fill in its `Language:` line with the language the person
reads, and change nothing else, add nothing to it. You wrote the plan: a line
of yours in its critic's prompt — where to look, what to weigh, a fact you
checked — is a choice of findings made before the review, and what a critic
finds follows what its prompt mentions.

**The report.** `plan-review.md` under the issue. If one is already there from
an earlier round, move it to `plan-review.r<k>.md` first, `k` being its round,
so every round keeps its own file and `plan-review.md` is always the latest.
Title it `# PLAN REVIEW: DESKTOP-<n> — round <k>`, and under the title write
the line `Mode: full` or `Mode: delta`, and why, as the brief's Mode section
gives it. Then what must change before approval (A1, A2…), what is worth
discussing (B1…), what the critic could not judge from the plan alone (C1…),
and the sections the brief asks of a critic.

With one critic, its report is the review, written as it came back. With
several, wait for every one of them, then merge their reports into one:

- **Numbered again**, A1, A2… across the merged report, each item naming the
  scope of the critic that raised it.
- **One defect, one item.** The same finding from two critics is one item, in
  the more severe of their sections, with both citations.
- **A disagreement is shown, not settled.** When two critics contradict each
  other, it is one item with both positions, each with its `file:line`, in the
  more severe section.
- **Outside a critic's scope.** A line the critic of that scope also raised is
  dropped. One it did not raise is a C item naming the critic that saw it.
- **Probes, decisions of the last round, checked without findings, notes for
  exec**: the union, a note two critics wrote once.

Merging is all you do to a report. A finding you think is wrong is not edited,
softened or dropped: it is answered in section 5, with the fact that says so.

Then `## Coverage map`, after C and before any decisions: a row per task in
the round's scope, the columns of the critics' maps. A cell is `✓` when any
critic made the check, `—` when none did and one found it does not apply, and
`?` otherwise. Every `?` is a C item of its own,
`### C<k>. <T-ID> — <column>: not checked`: a part of the plan nobody read is
then a line the person decides on, not a finding a later round turns up.

An empty "must change" section is a valid result. A critic that finds
something wrong with every plan is one nobody reads by the third time.

Once the report is written, merged or not, `pdkit plan reviewed <n>`. It reads
the round from the title, the `Mode:` line under it, and the items under
`## A`, `## B` and `## C`, and journals them as `plan-reviewed`: where the
round's review ends and its revision begins, which `pdkit cost --planning`
measures by, and where `pdkit next` resumes when the session ends before the
person decides. It refuses a report whose title names no round or that leaves
out one of the three sections: an empty section is written, not left out.

## 5. The findings, settled in rounds

The report is now a set of decisions, and they are the person's. First the
facts.

**Facts first.** A C item is what the critic could not judge from the plan
alone, and most are facts: whether a command passes on the base, whether an
event fires in a packaged build, what a loader requires, whether a library
does what the plan assumes. Look each one up before a round — a `pd-scout`,
`pdkit plan probe <n> --task <T>`, context7 — and put what it showed beside
the item. A C that only the person or a maintainer can judge stays a question.
So does an A or a B whose fix turns on a fact: look the fact up first.

**Then rounds, as in section 2**: the frontier in one `question` call, a
question per item, the answer you recommend first.

- An A item: the recommended answer is the fix the critic gives. Recommend
  otherwise only with a `file:line` that contradicts the finding, shown in the
  prompt beside the critic's.
- A B item: the answer you recommend, and why.
- A C item: what the fact showed, and the answer it points to.
- A disagreement between critics: both positions, each with its `file:line`;
  recommend the one the facts back, and none when they do not settle it.

An item whose fix depends on another's answer waits for the next round, and
so do the B items while an A item is open: whether one is accepted decides
what accepting a B costs. When none is, say so with the B items: accepted B
items go to the approval without another round, unless applying them changes
a task's Owns, After, Done when, Satisfies or Slice, the set of tasks, Frozen
interfaces or the slice hypothesis — `pdkit plan revised` measures that after
the revision. `## Notes for exec` are not items: show them with the round, and
a note the person wants decided becomes a B item.

**Knowledge candidates**, in the round after the A items are decided: an
accepted A item that states a fact about the repository rather than about this
plan — what a loader requires, which modes a suite runs in, what a directory's
`AGENTS.md` obliges; not "T4 runs before T6" — is a question of its own: the
fact as an entry would state it, with its `file:line`, checked against the
code first, and the file of `${CLAUDE_PLUGIN_ROOT}/knowledge/` whose
`## What to add here` it meets. An item accepted for this plan is not yet a
verified fact. `pdkit knowledge check` lists every decision marked
`knowledge:`, for `/pd:knowledge`.

**Record the answers** into `plan-review.md` as its last section, in exactly
this shape — `pdkit next` reads the heading, and section 6 the lines:

```
## Operator decisions (round <k>)
- A1: accepted
- A2: accepted, variant (a) — <what the variant is, in one line>
- A3: accepted — knowledge: <the fact, with its file:line>
- B1: accepted — <the change, if the finding left a choice>
- B3: rejected — <why, in the person's words>
- C1: rejected — checked: <the fact, with its file:line>; the plan holds
```

One line per item, every item in the report, the person's own words kept.
An item the person chooses to leave is `- <id>: no decision`, and an A left so
sends the plan to another round, as an accepted one does. A round that raised
no item gets the section all the same, with a sentence saying so, and goes
straight to the last step of section 6.

## 6. The revision

1. Read the decisions just recorded, the report's `## Notes for exec`, then
   `plan.md`, `tasks/` and `research.md` as they stand. Earlier rounds are in
   `plan-review.r<k>.md`; their decisions stand and are not reopened.
2. Apply what was accepted, item by item, and nothing else. A rejected item is
   left alone. A decision that needs a code fact `research.md` does not hold
   gets one `pd-scout` for that fact, not a new reconnaissance.
3. Append each line of `## Notes for exec` to `## Notes` in the task file of
   the task it names, as the critic wrote it. No decision is asked for and
   none is recorded: a note is what the implementer would learn from its own
   files or the first run of its `Done when`, and Notes is not a part
   execution reads, so it does not send the plan to another round. A note
   naming a task the plan no longer has is left out and named at the end.
4. Edit `plan.md` and the task files in place. A task's header and its
   `Intent:` are in `plan.md`; its Context, Tests, Steps and Notes are in its
   task file, and a decision about them is applied there. A plan written before
   that split also has Steps, and often Context, in `plan.md`: change both
   copies. Task IDs never change; a task the revision drops is deleted from
   both files before approval, which is the only time that is allowed. Then
   `pdkit task sync --issue <n>` and `pdkit plan check <n>`. The round already
   copied the plan it read into `reviews/r<k>/`, and the next round compares
   with it: leave `reviews/` alone.
5. `pdkit plan probe <n> --task <every task whose Done when changed>`, from
   the main checkout.
6. `pdkit plan revised <n>`, which records that the round is applied and
   prints the step after it, `next:`, with the reason, `why:`. Follow that
   line. Another round of the critic is section 4 again, in this session, a
   delta round: its critic is a fresh one and reads the change cold. Otherwise
   it is the approval, section 7.

Say to the person which items were applied, where, which were left for lack
of a decision, and how many notes went to which tasks.

## 7. The approval

The approval is the person's, and it is a command:
`pdkit ids freeze <n> && pdkit state <n> --to plan-approved`. Put it in front
of them with the `why:` that `pdkit plan revised` printed, and do not run it.
The freeze is what makes R-IDs a trace rather than a numbering: after it,
they cannot be renumbered under a pull request that already cites them. Both
refuse a plan that fails `pdkit plan check`. The person can still ask for
another round, a full one included.

## Reviewing an amendment

An amendment comes from three places: `/pd:exec`, when tasks stop on the plan;
`/pd:pr-sync`, when a reviewer asks for what changes something the plan
decided; and `/pd:resume`, when upstream's code moved something it decided.
Its tasks replace or add to the plan's, and until the person approves it they
are only in `amendments/A<k>.md`. One that adds or replaces tasks is reviewed here before
the approval, as a plan is; one that only changes the requirement table goes
straight to the person. `pdkit next` says which step it is at.

The round is sections 4 to 6, over the amendment rather than the plan:

1. `pdkit plan probe <n> --amendment A<k>`, from the main checkout, when its
   commands have not run.
2. `pdkit plan snapshot <n>`, then `pdkit plan brief <n> --amendment A<k>`,
   passed as printed: one critic, over the amendment's tasks, with the plan
   they land in as context. No areas and no delta.
3. The report, `pdkit plan reviewed <n>`, and its findings in rounds, as in
   section 5.
4. The revision applies the decisions to the amendment — its task blocks under
   `## Slices affected`, their Owns, Done when, Tests and Steps — and not to
   `plan.md`, which only the approval writes. `pdkit plan probe <n>
   --amendment A<k>` again for a command that changed, then `pdkit plan revised
   <n>`, which records where the decisions went and prints the step after:
   another round over the amendment, or its approval.
5. The approval is the person's: `pdkit amendment approve A<k> --issue <n>
   --by <who>`. It runs the mechanical checks on the amendment's tasks,
   applies its requirement table and writes its tasks into `plan.md` and
   `tasks/`. Then `/pd:exec <n>`, in a new session.

The design of section 2 and the decisions of triage hold for an amendment as
for the plan: one that departs from them is an A item.

## When the phase runs long

`budget.turns.plan` is the ceiling here — a rough one, since no part of this
can count turns, you included. Every section ends at a point the files hold:
`research.md` after section 1; a draft `plan.md` with the agreed design after
section 2; `planned` after section 3; the report after section 4; the
decisions after section 5; the revision recorded after section 6. Well past
the ceiling, stop at the nearest one and ask for a restart: `pdkit next <n>`
names where the next session starts, and nothing there depends on having
watched the scouts or the critics work. A session that wrote the plan carries
it on every turn of the rounds that follow; one that has read too much to
weigh findings well should hand over at a boundary rather than decide them
worse.

## Next

On the approval, and only then: `/pd:exec <issue>`. It is spelled `exec`
rather than `implement` — the state it produces is `implemented`, and that is
the one place in the chain where the state and the command are not the same
word.

**In a new session.** Exec is the longest phase in the chain — several turns
per task, for every task — and whatever this one leaves in context is re-read
on each of them. It starts from `plan.md` and the task files; the critic's
case is in `plan-review.md`, and the approval is in the state record.
`pdkit next <issue>` prints the line to run.
