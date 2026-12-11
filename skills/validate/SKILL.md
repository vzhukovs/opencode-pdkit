---
name: validate
description: "Drive the built application, collect evidence, and propose an e2e test."
argument-hint: "<issue-number>"
disable-model-invocation: true
model: openai/gpt-6.1-terra#medium
---

Via `pd-validator`, against a running application.

Evidence or nothing. Reading the source and concluding it works is explicitly
not validation, and there is no way to record PASS on that basis — the outcome
of a step comes from what is attached to it, and `pdkit validate attach` has no
`--status`.

## Preconditions

`pdkit state <issue>` says `implemented`. Validating a change that is still
being written means validating something nobody will ship.

Or it says `validated`, and `pdkit next <issue>` names `/pd:validate`: the
branch moved off the tree the validation ran on — a round of fixes, an
amendment's tasks — or no validation on record names a tree. That run is the
section on validating again, below.

Or it says `slices-approved`, `preflight-green` or `pr-open`, and
`pdkit next <issue>` names `/pd:validate`: after the cut, the slice that
ships the codified spec has files no series of it on record ran on. That run
is the section on validating after the cut, below.

## 1. What is waiting

```
pdkit validate steps --issue <n>
```

The requirements, the tasks with the command each said it would be done by, the
plan's `e2e coverage` decision, and whatever is already attached.

Turn that into scenarios. This is the part the tests do not reach: a task's
`Done when` proves the unit works, and what is left is whether a person using
the application gets what the issue asked for.

## 2. The application

```
pdkit validate launch --issue <n> [--build]
```

Prints a CDP endpoint. Playwright MCP attaches to it — configure the server with
`--cdp-endpoint`; pdkit starts the application and does not connect to it.

`--build` first when the tree is stale. `/pd:doctor` says whether there is
anything to drive at all, which is a different problem from Playwright being
absent and has a different fix. The application and the codified e2e both run
the tree's build, and what you attach is kept with the tree checked out, not
with the build: a build made before the last commit shows other code.

Stop it when you are done: `pdkit validate stop --issue <n>`.

## 3. Drive it, and attach what you see

```
pdkit validate attach --issue <n> --requirement R2 --requirement R5 \
  --title "the dialog does not reappear" \
  --expected "no dialog on the second launch" \
  --observed "no dialog; screenshot attached" \
  --evidence /tmp/second-launch.png
```

`--requirement` takes as many as the step demonstrates — one screenshot of a
list often shows three at once — and `--requirement "R2, R5"` is the same thing.
Naming one and describing the rest in prose leaves those traced by nobody.

Measured values, not impressions. "The contrast is sufficient" is an opinion;
`4.6:1` with the screenshot it was read from is evidence.

A step with an artefact and nothing said about it does not count — the artefact
shows something, and which something is yours to state.

Each step keeps the commit and the tree it was attached on, so `attach` runs
from the issue's tree, as `launch` does.

## 4. Codify it

```
pdkit validate codify --issue <n> --spec tests/playwright/src/specs/<name>.spec.ts
pdkit validate run    --issue <n>
```

Write the scenario you just performed as a test, then run it. **That run is what
PASS rests on.** A checklist is verified once, by one person, today; a test is
verified by CI on every pull request that follows.

Then prove it is not a flake:

```
pdkit e2e stability --issue <n>
```

Three runs in a row, and the series stops at the first red. A flake carried into
someone else's repository is the worst thing this workflow can deliver, and
preflight accepts a series only on a tree that holds the files the pull
request ships as its branch has them: a spec edited afterwards, or a fix to
the code it drives, asks for the series again.

Each run keeps the tree it ran on, and `finish` asks for both — a green
`validate run` and the series — on the tree it records. So once the spec is
what ships, commit it, with anything else this validation wrote into the
branch (a conventional subject, one `Signed-off-by`), and make the run and the
series after that commit: runs made while you iterated on the spec ran on the
tree before it.

On the `quickfix` route no e2e is added at all — it inflates review and CI time,
which is the opposite of what a small pull request is for.

## 5. Close it out

Nothing this validation wrote into the branch should be left uncommitted: it
was committed in step 4, before the runs. Then, from the issue's tree:

```
pdkit validate finish --issue <n>
```

Records the commit the branch stands on and its tree, writes `validation.md`,
and moves the issue. The tree is what the validation stands for: a squash keeps
it, and any change after it makes another, which `pdkit next` sends back here
before the audit, as `pdkit state <n> --to audited` refuses it. A spec
committed after `finish` is such a change.

With a spec codified, `finish` refuses until it ran green on that tree — a
`pdkit validate run` and `validation.e2e_stability_runs` green in a row there
— and names what to run; a spec the branch no longer holds asks for no run. A
step attached on another tree is not refused: `validation.md` lists it under
`Carried over`, with the tree it was measured on. Three outcomes:

- **pass** — every step has an artefact.
- **fail** — a captured run came back red. The issue does not move; that is a
  finding about the change, not about the process. From `validated`,
  `pdkit next` names a round of fixes in `/pd:exec`.
- **unverified** — steps nobody could demonstrate. The issue **does** move.

## Validating again, after the code moved

When `pdkit state <n>` says `validated` and `pdkit next <n>` names
`/pd:validate` — the branch is on another tree than the validation on record
ran on, or no validation on record names a tree — read
`${CLAUDE_PLUGIN_ROOT}/skills/validate/again.md` and follow it.

## Validating again, after the cut

When `pdkit state <n>` says `slices-approved`, `preflight-green` or
`pr-open` and `pdkit next <n>` names `/pd:validate` — the slice that ships
the codified spec has files, its own or those of a slice it stands on, that
no series of the spec on record ran on — read
`${CLAUDE_PLUGIN_ROOT}/skills/validate/after-the-cut.md` and follow it.

## When a step measured the environment rather than the change

It happens: the application started for exploration is still holding the
single-instance lock, a port is in use, a container engine is not running. The
step is red, `finish` takes the worst status in the record, and the finding is
about your laptop.

Re-run the scenario, attach that run, and then:

```
pdkit validate supersede V4 --issue <n> --by V7 \
  --reason "the app launched for exploration held the Electron single-instance lock; no test executed"
```

`V4` stays in `validation.md` with its exit code, its run and this reason, under
`Set aside`; it stops counting towards the outcome. What it cannot do is launder
a failure: the step named by `--by` has to have demonstrated something itself
and been attached after the one it sets aside — its re-run — a step that passed
cannot be set aside, and the reason is a sentence you write.
Editing `validation.json` is not the alternative to this — it is the thing this
exists to make unnecessary.

If an R-ID was only on the step you set aside, the command says so. It is no
longer covered, and either the new step should carry it or something still has
to demonstrate it.

## When a step shows the plan was wrong

A red step usually says the change is wrong: the outcome is `fail` and the work
goes back to the code. Sometimes it says more — the requirement, or the
hypothesis the plan stood on, does not hold. That is an amendment, not a retry,
and not a step reworded until it passes.

The attached step is the artefact. `pdkit validate stop --issue <n>`, end the
session, and follow the amendment sequence in `/pd:exec` from step 2: written
on opus from the artefact, reviewed as a plan if it adds tasks, approved with
`pdkit amendment approve A<k> --issue <n> --by <who>`.

The state does not move back: `implemented` has one exit, and it is
`validated`. The tasks the amendment adds run with `/pd:exec <n> T<k>` in a new
session, and then `/pd:validate <n>` again.

## When you could not demonstrate something

Say so, and say it where a reviewer will read it. `unverified` does not block
the pipeline — without Playwright there would be no way out of `implemented`,
and a gate that expensive gets routed around — but it does not evaporate
either: `validation-evidence` in preflight refuses a pull request body that
does not name what was left unchecked, under `Notes for reviewers`.

An unverified step nobody mentions reads exactly like a verified one. That is
the whole reason the check exists.

## What not to do here

Do not record PASS from reading code. There is no input for it, and
constructing one — attaching a file that says "looks correct" — is the same act
as writing a receipt by hand.

If the application could not be driven at all, produce the human checklist,
attach nothing, and let the outcome be `unverified`. An honest gap is useful; a
fabricated pass is worse than no validation at all.

## When the phase runs long

`budget.turns.validate` is the ceiling, and a rough one: nothing counts turns,
you included. Every step is on disk the moment `validate attach` returns, and
`validate steps` lists what is still waiting, so a restart loses only the
running application. Past the ceiling, `pdkit validate stop --issue <n>` and ask
for one; `validate launch` brings the application back in the next session.

## Next

`/pd:audit <issue>` — the diff against the plan, in fresh context. After a
validation that failed from `validated`, `/pd:exec <issue>` for a round of
fixes, then this phase again. After the cut, `/pd:pr <issue>` for the slice,
or the dashboard for a pull request already open.

Fresh context means **a new session**, not only a fresh auditor. The auditor is
a subagent and starts clean whatever happens here; the session that hands it the
diff and reads its verdict does not, and pays for this whole validation — the
launch, the runs, every step attached — on each of its turns. `validation.md`
is what carries over.
`pdkit next <issue>` prints the line.
