---
name: retro
description: "Look back over one issue's record, in any state — merged, abandoned, reworked, or in flight after it went sideways — and propose changes to the plugin: a check, a rule, a skill's text, an artifact. Each with its evidence; you decide them in one round. Changes nothing in podman-desktop."
argument-hint: "<issue-number>"
disable-model-invocation: true
model: claude-agent/opus#medium
---

A retrospective over one issue: what its record shows the plugin could do
better, proposed as changes to the plugin's own environment — never to
podman-desktop's code — after the retro skill of mattpocock/skills. The issue
that went sideways is the one with the most to teach: reworked, reset,
abandoned, amended again and again. Its record says where, and nobody reads it
unless something asks.

This is not a state transition, and it runs on any issue with a record, in any
state. Run it while the record is whole: `/pd:close` suggests it before
`--finish`, and `/pd:reset` before the record goes to the archive.

## 1. The facts

```
pdkit retro facts --issue <n>
```

From the clone, so the cost of each phase is measured; `--json` gives the
whole. Read all of it before anything else: the moves that went back, each
amendment with what raised it and the phase it came in, the plan review rounds,
the stop reports, failed captures and unblocks, the red lines, the review
rounds — ours and the maintainers' runs of upstream's skill — and what the
person decided in them, the deferrals, the gate's refusals, the diagnosis, the
cost by phase with its context, the files at the top of the issue's directory
that no module of the plugin writes, the effects recent changes promised to
watch, and what the record cannot show.

Do not count anything again from the files. That is what the command is for,
and a re-count by the model reading is where a number goes wrong unnoticed.

## 2. The primary artefacts behind the strongest signals

The facts point; the artefacts say why. Under `$PDKIT_HOME/issues/<n>/`, read
the ones behind the strongest signals, and only those:

- an amendment's `## Why the original plan no longer holds` — what the plan
  had wrong, in the words of the session that found it;
- a stop report's `## What is wrong` and `## Evidence`;
- a maintainer's comment: `pdkit pr show <k>`, `prs/<k>.md`, and
  `pdkit journal --issue <n> --event agent-review` for every run of upstream's
  skill somebody posted;
- our own reviews: `pdkit self-review show --issue <n> --whole`, and
  `--slice <i>` for a pull request;
- `audit.md`, its findings and what was decided of each, under it or in a
  section after the answer that names it;
- a file no module writes: open it. A session made it because it needed a step
  the plugin did not have — reproduction notes, a baseline and measurements, a
  list of frozen interfaces, reply drafts, a copy of a record taken before
  editing it by hand. Say which step.
- the journal around an event the facts name: `pdkit journal --issue <n>`.

**Where our review and the maintainers' disagreed is the richest source there
is.** A blocker a maintainer's run raised that ours did not see is a rule the
plan or the implementer did not hold, or a gap in what our run read: say which.

What the facts list under "not shown by the record" is not evidence of
anything. A gap that mattered to a candidate is a candidate of its own: the
information an agent needed and nothing kept.

## 3. Candidates, each classified

A candidate is a change to the plugin that would have changed what a run did:
the file it touches and what changes in it, with its evidence — the record
file and its line, or the journal entry. Not a narrative of the work, and not
"be more careful": a finding that would not change what a future run does is a
diary entry.

Classify each before proposing it. The class decides where the change goes:

- **check** — a mechanical mistake, the same shape every time: a fixed
  pattern, a missing field, a command that cannot pass, a file in the wrong
  place. Build the check rather than write the rule: a preflight check under
  `lib/preflight/checks/`, a `plan check` warning in `lib/artefacts.js`, an
  entry rule in `lib/state/entry.js`, a hook under `lib/hooks/`, an invariant
  test. A rule that lives only in a prompt holds most of the time, and this
  plugin exists for the rules that must hold every time.
- **reader-rule** — a judgment call no pattern can make. It goes to the reader
  with the least context pressure, the one handed a plan or a diff to judge
  rather than the one exploring and writing: `pd-plan-critic`
  (`${CLAUDE_PLUGIN_ROOT}/agents/pd-plan-critic.md`) for what a plan should
  have held, `pd-auditor` (`${CLAUDE_PLUGIN_ROOT}/agents/pd-auditor.md`) for
  what a diff should be held to. Not the implementer.
- **knowledge** — a trap, a review expectation a maintainer stated, a package
  boundary: an entry in `${CLAUDE_PLUGIN_ROOT}/knowledge/`. Each file's
  `## What to add here` states its own bar; read it before proposing anything
  for that file.
- **upstream-draft** — a rule podman-desktop ought to have. A draft for the
  person to take upstream, never an entry of ours:
  `${CLAUDE_PLUGIN_ROOT}/knowledge/maintainer-rules.md` says why.
- **prompt** — a skill or an agent's text: a step or a branch it is missing,
  or an instruction that changed nothing. One that changed nothing is removed,
  or becomes a check.
- **artifact** — a session improvised a file: the plugin gets a home for it,
  a template under `${CLAUDE_PLUGIN_ROOT}/templates/` and the one module that
  writes it, or a command.
- **tool-economy** — a phase whose cost or peak context stands out in the
  facts: which reads or calls made it so, and what would make them cheaper.
- **information-access** — something an agent needed and could not see.

**Order them by severity**, most severe first: what the mistake cost and how
likely it is to come back. A change that would have prevented a rework, a reset
or an abandonment ranks above one that would have saved a review round; of two
changes for one mistake, the check ranks above the rule.

## 4. The person decides, in one round

Every candidate, in one `question` call, a question each:

- a short header, and a prompt that states the change — the file and what
  changes — with its class and its evidence;
- the answer you recommend first, `(Recommended)` at the end of its label, and
  the prompt worded so that taking it means yes;
- the other answer that is a real option. The person can always write their
  own, and an answer in their words changes the draft.

```
header:  Check: a Done when that cannot pass
prompt:  Add a plan check that warns when a task's Done when runs a test
         file the task neither owns nor finds on the base? Two stop reports
         were this mistake (stops/T3-1.md:5, stops/T7-1.md:4), and the
         amendment after them rewrote both commands (amendments/A2.md:21).
options: Yes, draft the check (Recommended)
         No, leave it
```

Where the `question` tool is not available, the round is one message — the
candidates numbered, each with its recommended answer — and you wait for the
reply.

## 5. Record it, and write the drafts

Write the values — every candidate, accepted or rejected, most severe first —
and keep them:

```
pdkit retro record --issue <n> --values <f.json>
```

```json
{
  "candidates": [
    {
      "title": "…",
      "class": "check",
      "evidence": ["stops/T3-1.md:5", "journal 2026-11-25T10:00:00Z task-stop-report T3-1"],
      "file": "lib/artefacts.js",
      "change": "…",
      "decision": "accepted",
      "note": "the person's words, when they gave any",
      "draft": "the change, written out"
    }
  ],
  "unshown": ["what the record could not show that mattered here"]
}
```

`file` is the path from the root of the plugin's repository — what follows
`${CLAUDE_PLUGIN_ROOT}/` in the files this skill names — or, for an upstream
draft, from podman-desktop's root. `class` is one of the eight above;
`decision` is `accepted` or `rejected`. With no candidate at all,
`"candidates": []` and `"none"` says why the record taught nothing.

It renders `retro.md` under the issue and keeps an earlier one as
`retro.r<k>.md`. It refuses a candidate with no evidence, no file and change,
or no decision, and an accepted one with no draft.

**A draft is written for a repository everybody installs.** No issue or pull
request number, no real name or login — `maintainer1`, `reviewer2` where a
person matters — no branch name, no local path, nothing copied from one
machine or one session. State the situation and the rule it led to: "a
reviewer asked for X on a pull request touching Y", not who, not which. The
record refuses a local path and a number; a name it cannot tell from a word,
so that one is yours to check.

## 6. Where the drafts go

A change to the plugin is a commit to the plugin's own repository, never an
edit under `${CLAUDE_PLUGIN_ROOT}`: that directory is the installed copy, the
next update replaces it, and an edit made there is lost with it. Tell the
person where `retro.md` is, and that each accepted draft is theirs to carry
there — or a session's in that repository.

The pass over the whole knowledge base — entries gone stale, paths that moved —
is `/pd:knowledge`, and it is periodic rather than per issue.

## What not to do here

- Change nothing in podman-desktop, and nothing under the issue but
  `retro.md`, which `pdkit retro record` writes.
- Do not comment upstream, and do not open an issue there. An upstream draft
  is the person's to take.

## Next

Nothing for the issue: a retro moves no state. From `/pd:close`, its
`pdkit close <n> --finish` comes next; from `/pd:reset`, its
`pdkit reset <n> --confirm`.
