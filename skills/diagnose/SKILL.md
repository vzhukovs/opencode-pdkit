---
name: diagnose
description: "Diagnose a bug before it is planned: a loop that goes red on the reporter's symptom, run by pdkit in a throwaway tree on the base; the bug reproduced and minimized; its cause found from hypotheses you rank, tested one variable at a time; and whether a test can hold it. Fixes nothing."
argument-hint: "<issue-number>"
disable-model-invocation: true
model: openai/gpt-6.1-sol#high
---

Reproduce the bug on the base before anyone plans its fix, and hand the plan
what was measured: the loop, the minimized scenario, the confirmed cause and
whether a test can hold it. A plan designed from the scouts' map is designed
around a cause nobody has seen. In the plugin's own record, three of the four
bugs that went through a plan had it rebuilt once the cause was finally
measured: a plan with two hypotheses whose first task reproduced the stall
half the time and blamed the other one; a plan whose first task was to
attribute a freeze, rewritten on what that task found; a cause retracted twice
because the measurement could not tell the user's symptom from a look-alike.

**This phase fixes nothing.** Exec's tasks fix, red before green. What is
written here — the loop, its harness, the tagged instrumentation — lives in a
throwaway tree and never reaches the issue's branch.

One rule splits the work, as in triage: **the session orchestrates and talks to
the person; `pd-diagnostician` works.** It builds and runs things in the repro
tree, in a context of its own; you brief it, read what it reports, put the
decisions to the person and record the outcome. Do not build the loop or read
the code broadly yourself: what the agent finds is paid for once.

## 0. Where to start

`pdkit next <n>` names the step, and `pdkit diagnosis show --issue <n>` the
rest:

| What is there | Start at |
|---|---|
| no repro tree | section 1 |
| a tree, no loop red on its symptom over three runs | section 3 |
| a loop red over three runs or more, no outcome | section 4 — the diagnostician says how far minimizing got |
| an outcome `out-of-repo`, the issue still `triaged` | section 8, the answer |
| any other outcome | nothing here: `/pd:plan <n>` |

A bug a rework or an amendment brought back was planned before, and is not
diagnosed here unless the person asks: the entry rule holds new work only.

## 1. What is known, and the symptom in the reporter's words

- `issue.md` under the issue: the summary, the requirements, and
  `## Open questions` — a fact only the reporter has is one of them.
- The reporter's words: `pdkit issue fetch <n>`, `--full` when the thread
  matters. **Quote the symptom exactly** — the error, the wrong output, the
  timing — with the platform and the versions the reporter gave. The loop goes
  red on that symptom and no other: a loop red on a nearby failure leads to the
  fix of another bug.
- `research.md`: triage's map of where the behavior lives, with `file:line`.
- On the redo route, `archaeology.md`: what the last attempt did and why it was
  backed out.

## 2. The repro tree

```
pdkit diagnosis start --issue <n>
```

It creates `repro-DESKTOP-<n>` on the base — `upstream/main` where the clone
has it, since a local branch days behind reproduces a bug upstream may have
fixed — detached, and journals the start of the phase. Run again, it finds the
tree as the diagnosis left it. The path it prints is what the diagnostician
works in; dependencies are installed there before the first run, as in any
fresh tree (`pnpm install --frozen-lockfile`, and the build steps the area
needs).

Nothing in that tree is kept. `pdkit close --finish` removes it with the
issue's other trees, and `pdkit reset --worktrees` does too, whatever it holds.

## 3. The loop

Dispatch `pd-diagnostician` with the issue number, the tree's path, the symptom
as quoted, the reporter's platform and versions, where `research.md` is, and
the phase: build the loop. Phase 1 is the diagnosis: with a loop that goes red
on this bug, the cause will be found; without one, nothing else here helps.

**The loop is one command** that drives the bug's code path and asserts the
reporter's exact symptom, is deterministic or red at a pinned rate, takes
seconds rather than minutes, and runs unattended. The ways to build one, in
this order:

1. a failing test at the seam that reaches the bug — unit, integration or e2e;
2. a CLI or HTTP call against the podman API: the `podman` command, or the
   socket with `curl`;
3. Playwright against the application: `pdkit validate launch --issue <n>
   --build`, run from the repro tree, prints the CDP endpoint of a build of the
   base, and a script attached to it asserts what the person sees;
4. a captured trace replayed: a log, an event sequence, a payload the reporter
   attached, fed through the code path on its own;
5. a throwaway harness: the smallest subset of the system that reaches the code
   path with one call;
6. a bisection harness, when a known-good state exists — a release, a commit:
   `git bisect run` with the loop, in the repro tree;
7. a differential loop: the same input through two versions or two
   configurations, the outputs compared.

**A performance bug measures a baseline first**, and the measurement has to
separate the symptom from its look-alikes: a wall-clock gap cannot tell a
blocked event loop from a machine that was suspended, and a cause was retracted
twice on exactly that. Measure the thing the symptom is about.

**A bug that shows only sometimes** is debugged at a higher rate, not with a
clean repro: the trigger looped, stress added, the timing window narrowed,
until the loop is red often enough to tell a change from luck.

**pdkit runs the loop, and the count is its own:**

```
pdkit diagnosis run --issue <n> --command "<the loop>" --symptom "<text a red run prints>" --runs <N>
```

A run is red when it exits non-zero and its output carries the symptom text; a
non-zero exit without it is red on something else, and is counted apart. The
first red run is kept whole, digested, under `diagnosis/`. The diagnostician
runs it as it builds the loop, and the loop is done when it goes red on the
symptom over enough runs to be a rate: three at the least for a bug that is
red every time, ten or more for one that is not.

**When no loop can be built here** — another platform, hardware the machine
does not have, the reporter's data — the diagnostician says so with everything
it tried. Do not go on to hypotheses: guessing at a cause with nothing to test
it against is what this phase exists to stop. It is section 8, not reproduced,
or the person gives you what is missing: access to an environment that
reproduces it, a captured artefact (a log, a trace, a recording with
timestamps), or a run of the loop on their side.

## 4. Reproduce, then minimize

The diagnostician runs the loop and checks it is the reporter's failure, not a
nearby one, and that it holds across runs. Then it shrinks the scenario to the
smallest one that still goes red — inputs, callers, configuration, data and
steps taken away **one at a time**, the loop run after each cut — until every
element left is load-bearing: take any one away and the loop goes green. The
minimized scenario is what the plan's first test starts from, and it shrinks the
hypotheses before there are any.

## 5. Hypotheses, ranked with the person

The diagnostician returns **three to five ranked hypotheses** before testing
any, each falsifiable: "if X is the cause, changing Y makes the bug disappear"
— a hypothesis with no prediction is a guess, sharpened or dropped. Each comes
with its evidence: the `file:line`, the line of the loop's output.

They are shown to the person in **one round**, before any is tested: the person
knows what changed recently, what was already ruled out, what the code's
history holds. In your message before the call, the ranked list with each
prediction and its evidence; then one `question` call, a question per
hypothesis, in the form triage's section 6 uses — the answer you recommend
first, labeled `(Recommended)`, the prompt worded so that taking it means yes:

```
header:  H2: the poll interval
prompt:  Test "the poll interval outlives the suspension" second? If it is
         the cause, a shorter interval makes the stale status disappear
         (status-poller.ts:88). It costs one run of the loop with the
         interval at a second.
options: Yes, second (Recommended)
         Rule it out
         Test it last
```

The person may re-rank, add one or rule one out. Their answers are the order
the diagnostician tests in; a hypothesis they ruled out is recorded
`ruled-out` with their reason.

## 6. One variable at a time

Back to the diagnostician, with the order. Each probe maps to one prediction
and changes one thing. A debugger or a REPL before logs; logs only at the
boundaries that tell hypotheses apart, never everything; and every debug log
tagged with one tag for the whole diagnosis, `[DEBUG-<4 hex>]`, so one grep
finds them all. They stay in the repro tree; the `debug-tags` check of
preflight fails a branch that carries one, because nothing that writes it is
meant to be kept. A performance bug is measured, not logged.

A hypothesis is confirmed when the change its prediction names turns the loop
green and taking the change back turns it red again, each run through `pdkit
diagnosis run`, so the record holds both counts. The confirmed cause is named
at `file:line`.

## 7. Whether a test can hold it

The diagnostician's last answer is the seam verdict: whether a **correct
seam** exists for the regression test — one where a test exercises the bug as
it happens at the call site. A seam too shallow to replicate it — a test of a
single caller when the bug needs two, a unit test that cannot rebuild the chain
that triggered it — gives a test that passes with the bug still there. None is
itself the finding: the code is shaped so the bug cannot be locked down, and
the plan decides what to do about it, a refactor first so that a seam exists.

## 8. Record what was found

Show the person what will be recorded — the outcome, the symptom quoted, the
loop with its count, the minimized scenario, the hypotheses with their status,
the cause and the seam — then write the values and record:

```
pdkit diagnosis record --issue <n> --outcome <outcome> --values <f.json>
```

It writes `diagnosis.json` and renders `diagnosis.md`, and refuses what an
outcome is missing. The values are `reported` (the symptom as the reporter put
it) and, by outcome:

- **`reproduced`** — `loop` (`L<k>`; by default the latest red on its symptom
  over three runs or more), `minimized`, `hypotheses` (three at least, each
  `{text, prediction, status}`, status `confirmed`, `ruled-out` or `untested`,
  one confirmed), `cause` (`{text, at: ["file:line"]}`) and `seam`
  (`{verdict: "exists", at, why}` or `{verdict: "none", why}`). Refused without
  a loop pdkit saw go red over three runs or more.
- **`not-reproduced`** — `tried` (a line each), `why` (why the loop could not
  be built here), the `hypotheses` it leaves, none confirmed, and the comment
  to the reporter: `established` and `needed`. diagnosis.md lays it out as
  "What we've established so far" and "What we still need from you" — specific
  questions, the most important first, short. It is a draft for the person to
  edit and post in their own words, as upstream's policy on AI-assisted
  contributions asks; the plugin never posts, and the gate refuses `gh issue
  comment`. The plan then carries the likeliest hypothesis as one, and its
  `Body must disclose` says the bug was not reproduced; or the person waits for
  the reporter and diagnoses again — a second outcome is kept beside the first.
- **`out-of-repo`** — `cause.text`: the component outside this repository and
  the versions on either side of it, with `loop` when one reproduced it. What
  follows is an answer, not a plan: ask the person, `Publish an answer instead
  of planning a change (Recommended)` first, and on a yes go on to triage's
  section 5b, `${CLAUDE_PLUGIN_ROOT}/skills/triage/answered.md`, in this
  session — the loop is the reproduction, and the detector is a command whose
  output tells this problem from its look-alikes:

  ```
  pdkit validate attach --issue <n> --title "<what this step shows>" --run "<command>"
  pdkit findings new --issue <n> --values <file.json>
  pdkit state <n> --to answered --reason "<what the answer is>"
  ```

  When the person decides the answer implies product work — the application
  says nothing about the skew it drives — it is `/pd:plan <n>` instead.
- **`waived`** — the person's, never yours: when they decide this bug is
  planned without a diagnosis, `pdkit diagnosis waive --issue <n> --reason
  "<why>"`, in their words. It is journaled, and the reason is required.

Until one is recorded, a bug triaged on the standard, multi-slice or redo route
does not enter `planned`: `pdkit state <n> --to planned` refuses and names this
command.

## Redact

What the loop prints, and what you quote of it, is shown to the person and may
reach a comment or a pull request. Loops read credentials from the
environment, so the credential stays there rather than in an output. pdkit
keeps each red run whole under `$PDKIT_HOME`, and quotes in `diagnosis.md` only
the lines that carry the symptom; choose a symptom text that names the failure,
never one that holds a token. Anything you show of a run or of an attached
artefact has each secret replaced by `<REDACTED>`; when what is left is not
enough to diagnose, say so and ask the person.

## When the phase runs long

`budget.turns.diagnose` is the ceiling here, and a rough one: nothing counts
turns, you included. The tree and every loop pdkit ran are on disk, and `pdkit
diagnosis show` lists them, so a restart loses only what the diagnostician
reported and the person's answers on the hypotheses. Well past the ceiling,
stop at a boundary — the loop red, the round answered, a hypothesis tested —
and ask for a restart; carry the ranked hypotheses and the person's answers in
the first message of the new session, below the issue number.

## Next

`/pd:plan <issue>`, in a new session: it reads `diagnosis.md` as fact — the
cause, the seam verdict, the loop — and does not derive them again. After an
answer, `/pd:close <issue>` once the reporter confirms. `pdkit next <issue>`
prints the line to run.
