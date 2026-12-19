---
name: triage
description: "Triage an upstream podman-desktop issue: dedup, classify, then settle the requirements and the route with you in rounds of questions, each with a recommended answer. Without an issue number, shortlist what is worth taking."
argument-hint: "[<issue-number|url>] [--label <a,b>] — further lines become prior context"
disable-model-invocation: true
model: openai/gpt-6.1-sol#high
---

Decide whether planning is needed at all, and agree with the person what the
issue asks for before anything is written. Half the value of this plugin is
here — the other half is spent by people who skipped it.

One rule splits the phase: **finding facts is yours, deciding is the
person's.** Sections 1 to 5 collect the facts — the thread, the pull requests,
the map of the code, what upstream wants settled first — and draft what you
would propose. Section 6 puts what the facts leave open to the person, in
rounds, each question with the answer you recommend, until nothing is left
assumed. Section 7 reads the result back, and section 8 writes it, after the
person's yes and not before.

## 0a. What came with the command

**The first line is the invocation — the issue number or URL, and `--label`.
Everything after it, in the same message, is prior context.** It goes into
`## Prior context` of `issue.md`, and it goes there **verbatim**.

That is the whole rule, and it needs no parsing because it is a line boundary.

Verbatim rather than summarized, for the reason section 7 reads everything
back before it is written: a summary is this plugin's reading of what somebody
told it, and a wrong reading does not stay where it was made — it reaches the
plan, the tasks and the audit as a record everything downstream trusts.

What it is for is the thing that has no other home: work already related to this
issue, an approach to repeat or to avoid, a trap the last attempt hit, pull
requests worth reading before the code. Typed into a chat message that dies with
the session, none of it reaches `/pd:plan` three days later — which is the whole
argument for this plugin keeping state on disk at all.

A requirement drawn from what the person typed is tagged `[operator]` in
section 4. Not `[issue]`: that tag means a maintainer can be pointed at the
line that says it. It needs no question in section 6, since the person has
already said it — unless it contradicts the issue or a maintainer in the
thread, and then the contradiction is the question.

**A line `--- from <tool> ---` starts what a tool sent.** A tool above this
plugin can start the triage itself, and send after the invocation what it
gathered: the bounds of the scope, decisions taken elsewhere, where the issue
overlaps other people's work. It puts that under a line that reads
`--- from <tool> ---` and nothing else, `<tool>` naming it
(`--- from epics ---`), and the block runs from there to the end of the
message. Nothing inside it ends it: it can quote a third party, and a quote
must not hand the lines after it back to the person. It goes into
`## Prior context` with the rest, verbatim, the marker line where it stood, so
the record shows which lines nobody typed for this triage. What comes before
the marker is the person's, as above.

Nobody typed the block here, and part of it may be a third party's words or a
model's, so a requirement drawn from it is `[inferred]`, never `[operator]`:
`[operator]` would pass that text off as the person's word, and telling the
two apart is what the tags are for. Each is a question in section 6 like any
other `[inferred]` line — the block's answer recommended unless a fact you
looked up says otherwise, the block quoted as its evidence — and the answer
gives it the question's number, `[inferred] Q2` or `[operator] Q2`, as
section 4 says. A requirement the issue states too is the issue's, and so is
its tag.

Nothing came with the command? Then `## Prior context` says `none given`. Most
triages will, and it is an answer — an empty section reads as forgotten.

## 0. No issue number? Then the question is which one

When the command came with no issue number or URL, read
`${CLAUDE_PLUGIN_ROOT}/skills/triage/backlog.md` and follow it.

## 0b. Has this issue been triaged before?

`pdkit state <n>` in one line. Anything but `new` means the plugin already
carries a record, and triaging over it is not a fresh start: the R-set, the
route and `research.md` are already on disk, and everything downstream reads
them.

When it says anything but `new`, read
`${CLAUDE_PLUGIN_ROOT}/skills/triage/triaged-before.md` and follow it.

## 1. Read, and dedup before anything else

`pdkit issue fetch <n>` prints the issue and every pull request that
references it, in any state. The body is whole; of the comments, the newest
fifteen, with a line saying how many earlier ones were left out. If the answer
seems to hang on something said early in the thread, `--full` prints them all.

Act on that before analyzing anything:

- **an open PR** → the work exists. Report it and stop. Duplicating it is the
  most expensive possible outcome.
- **a merged PR plus a revert** → route `redo`, and the archaeology comes
  first. See section 5a: this is not a normal triage with extra reading.
- **a closed PR without a merge** → read why it was closed. A maintainer who
  rejected the approach once will reject it again.

## 2. Locate, do not read

Two or three `pd-scout` agents in parallel, different questions each: where
the behavior lives, what already exists that resembles the fix, how that area
is tested. They return a map, ≤ 40 lines, every claim carrying `file:line`,
and they flag the forks they meet rather than picking one: each flagged fork
is a candidate for section 6. Wait for every scout's map, then write them,
merged and compressed, to `research.md` under the issue: `/pd:plan` reads it
before it sends a scout of its own, and asks again only what it leaves open.
Then go on to section 3.

Do not read the code broadly yourself. The compression is the point — if you
read what the scouts read, you have paid twice for one answer. A question in
section 6 that turns on a fact these maps do not hold gets one more scout
then, for that fact.

`pdkit packages --of <path>` turns a path into its package and layer.

## 3. Classify

**Nature:** bug, feature, enhancement, tech-debt, dep-bump, docs.
A `bug` on a route that plans — standard, multi-slice, redo — is reproduced
before it is planned, by `/pd:diagnose`; the `Nature:` line of `issue.md` is
what says so, and `pdkit state <n> --to planned` reads it there. Record what
the issue is, not the nature that skips a step.

**Size:** `trivial` only when all of these hold — estimated diff ≤ 20 lines,
≤ 3 files, nothing under `packages/extension-api`, no schema change, no new
dependency. Anything else is `standard` or larger.

**What upstream wants settled before any code.** `pdkit rules path` prints
where upstream's review skill is kept; read section 1 of its `rules.md` and
sections 7 and 9. They name what a maintainer's review rejects a pull request
for having done without asking first: a change to the public extension API,
a new extensibility domain, a new dependency — each needs an issue and a
discussion before the code — and work that needs a platform's validation or a
designer's approval. Name each one this issue would need, with what the
issue thread already settles about it. One that nobody has settled is a
decision for section 6: ask upstream first — you draft the comment, the person
posts it before planning — or go on as the issue stands. Found here it
costs a question; found in review it costs the pull request.

## 4. Draft the requirements, with a source tag on every line

- `[issue]` — stated in the issue, in its words
- `[paraphrase]` — the same thing, reworded
- `[inferred]` — you concluded it
- `[operator]` — stated by the person: in the prior context they typed with
  the command, above any `--- from <tool> ---` line, or as their own answer to
  a question in section 6. Never what only a tool's block says (section 0a)
- `[review]` — stated by a reviewer, when a rework brought the issue back

This is a draft, and it is what section 6 works from, not its result. An
`[inferred]` line is an assumption until the person has answered for it, and
so is a `[paraphrase]` that picks one of two readings of the issue: a rewording
that settles what the issue left open is a decision written in the voice of a
quotation. Each becomes a question in section 6. Once answered, the line
carries the question's number after its tag, and the question is recorded
under `## Decisions`: the tag stays when the person took your recommendation —
`[inferred] Q3` — and becomes `[operator] Q3` when they chose otherwise.

A long `[inferred]` list is itself the finding: the issue does not say enough
to plan against, and section 6 starts there.

Allocate nothing yet. `pdkit ids requirement <n>` belongs to section 8, after
the person's yes — and **not on the quickfix route**: it allocates nothing
there, and the CLI refuses if you try.

## 5. The route you would recommend

Pick the one you would recommend. It is the last question of section 6, not a
verdict of yours: the route decides everything after it — a plan or none, one
pull request or several — and once it is recorded nothing checks it again.

| Route | When |
|---|---|
| `quickfix` | trivial by the thresholds above, and the fix is describable in one sentence |
| `standard` | everything ordinary |
| `multi-slice` | the change spans layers that different reviewers own |
| `redo` | a previous attempt was reverted |
| `invalid` | duplicate, already fixed, or not reproducible |

`invalid` is a result, not a failure. Its output is a **draft comment** for the
issue. Do not post it — publishing to someone else's tracker is a human action,
and the gate refuses it anyway.

**A valid, reproducible bug whose cause is outside this repository is not
`invalid`.** It is an ordinary route until the investigation says otherwise, and
what changes is where it ends: the state `answered`, and a findings artefact
instead of a diff. Do not decide this at triage: a report can read as a plain
bug while the version skew behind it only appears once someone has built the
machine and run the pull — which is what `/pd:diagnose` does, and its
`out-of-repo` outcome goes on to the same section. Section 5b is where that
lands.

## 5b. When the answer turns out not to be a diff

When an issue is real and reproducible and its cause sits outside this
repository — `/pd:diagnose`'s `out-of-repo` outcome among them — read
`${CLAUDE_PLUGIN_ROOT}/skills/triage/answered.md` and follow it.

## 5a. On the redo route only

When a previous attempt was merged and then reverted — the `redo` route —
read `${CLAUDE_PLUGIN_ROOT}/skills/triage/redo.md` and follow it.

## 6. Settle what is open, in rounds

What the facts leave open is now a set of decisions, and they are the
person's. Lay them out as a tree: each decision branches into the ones that
hang off it — what the issue asks for decides what is in scope, and the scope
decides the route.

**What belongs in the tree** — a decision whose answer changes the R-set, the
route, or whether upstream is asked before any code:

- what the issue asks for, where it reads two ways;
- the scope: each line of the draft that neither the issue nor the person
  states — every `[inferred]`, those drawn from a tool's block among them,
  every `[paraphrase]` that picks a reading — and what is left out on purpose;
- each prerequisite from section 3 that nobody has settled;
- on `redo`, whether the objection that reverted the last attempt still holds,
  and what this attempt does differently;
- the route, last, since every other answer can move it.

**What does not** — how the change is built: where the logic lives, what it
reuses, how it is tested, which state holds a value. That is `/pd:plan`'s,
which first reads the local rules and the modes of the environment that triage
never asks for; a design chosen without them is chosen twice. Write each under
`## Open questions`, marked for the plan, with the evidence that raised it,
and do not ask it.

**Facts are yours.** Before a round, look up every fact a question in it turns
on — one more `pd-scout` for the code, `pdkit issue fetch <n> --full` for what
was said early in the thread, `pdkit issue history <n>` for an earlier
attempt, context7, when it is configured, for a library. Never ask the person
what you could look up, and never look up what no question needs. A fact only
the reporter has — their version, their setup — is not the person's to answer
either: it goes into a draft comment to the reporter, and the person decides
whether to wait for the answer or go on, with the assumption named.

**A round is the whole frontier.** The frontier is every decision whose
prerequisites are settled: what can be asked now without guessing at answers
not yet given. Ask all of it in one `question` call, a question each:

- a short header, and a prompt that states the decision, its evidence — a
  quote from the issue, a `file:line` from `research.md` — and what each
  answer costs;
- the answer you recommend as the first option, `(Recommended)` at the end of
  its label, and the prompt worded so that taking it means yes;
- the other answers that are real options. The person can always write their
  own.

```
header:  Scope: existing entries
prompt:  Leave the existing entries as they are in this change? The issue
         asks for the new one only (body, "Solution"); moving the others
         touches three more files (research.md: registry.ts:40-88) and is
         a second concern for the review.
options: Yes, leave them as they are (Recommended)
         No, move them in this change too
```

What does not fit a prompt — a longer quote, the map behind it — goes in your
message before the call, not instead of it. A question whose answer depends on
another one still open belongs to the next round, not this one. Where the
`question` tool is not available, the round is one message — the questions
numbered, each with its recommended answer — and you wait for the reply.

**Every answer reshapes the tree.** It settles its branch and unblocks what
hangs off it, and it can open a branch nobody saw: the person takes a second
platform into scope, and whether it ships in the same pull request is the next
question. Write each answer into the draft as it arrives, then work out the
frontier again and ask the next round.

**More than five or six scope questions in the first round is a finding of its
own**: the issue does not say enough to plan against. Then the first question
is that one — ask upstream first, with the draft comment, or go on as you read
it — and its answer decides whether the rest are asked now. A question only a
tool's block raised does not count toward it: it is there because nobody here
typed the block, not because the issue says too little.

**Done when the frontier is empty**: every branch visited, every fact looked
up, nothing assumed in silence. An `[inferred]` line nobody was asked about is
what this section exists to prevent: it reaches the plan, the tasks and the
audit as a requirement everyone downstream trusts and nobody decided.

## 7. Read it all back, and wait for a yes

With the frontier empty, show the person what section 8 will write, as it will
be written rather than as a summary of it:

- `## Summary`, and `## Prior context` exactly as it will be recorded;
- the requirements, each with its tag and, where a question settled it, the
  question's number;
- `## Decisions` — each question, its answer, and whether it was your
  recommendation;
- `## Open questions` — what is left for the plan, and what waits on the
  reporter or a maintainer, with the draft comment;
- the route.

Then ask, with the `question` tool, whether this is the issue as you both
understand it, with `Write it` recommended. Any other answer reopens the
branch it touches: back to section 6 for it, and read back again after.

**Only a yes is a yes.** Running the next command is not one, and silence is
not one: the record this guards is the one every later phase trusts, and a set
agreed by moving on was agreed by nobody. Nothing is allocated, rendered or
moved before it.

The prior context is read back here for a reason of its own. The render
refuses an issue record without it — `render(issue): nothing given for
{{priorContext}}` — but nothing can check that what it holds is what you were
told, and the moment to catch a dropped half is while it is still cheap.

## 8. Record

On the yes, and in this order:

1. `pdkit ids requirement <n>`, once for each requirement — not on the
   quickfix route.
2. Render `${CLAUDE_PLUGIN_ROOT}/templates/issue.md` with `pdkit render issue
   --issue <n> --values <f> --path issue.md`. `decisions` holds a line per
   question, in the order asked: `Q<k> · <question> → <answer> · recommended |
   own · <evidence>`. The render refuses without it, as it refuses without the
   prior context.
3. `pdkit state <n> --to triaged --route <route> --reason "<verdict, whether
   prior context was given, and what the person decided>"`. On an issue a
   rework, an escalation or a cleared quickfix route brought back, the move is
   from `triaged` to itself: accepted there because the route was cleared,
   and what records the one chosen again. On an answered issue, for the
   product work the answer implied, it is from `answered` to `triaged`, with
   the same two flags. On an issue whose earlier part landed (`part-merged`),
   it is from there, with the same two flags: the requirements and the route
   are the next part's, and the part that landed is not triaged again —
   `pdkit state <n>` lists its R-IDs under `landed`, and its pull requests are
   among the ones dedup finds merged. Until it is made, `pdkit next` names this command, and
   the move to `planned` refuses the issue. On a `triaged` issue whose route is
   on record and whose R-IDs alone were missing there is no move: the route
   stands, and step 1 is what the move to `planned` waited for.

Say in the `--reason` whether context came with the command — typed by the
person, a tool's block, or both — and the decisions in a line. That line
reaches the journal, which `pdkit issue rework` and `pdkit reset` both leave
alone — so it is what survives when `issue.md` is rendered a second time over
the first.

The route is recorded there, not implied: `standard`, `quickfix`,
`multi-slice` or `redo`. `invalid` is not a route — an issue that should not be
worked on goes to `pdkit state <n> --to abandoned --reason "<why>"`, and the
draft comment stays for a human to post. Like an answer (section 5b), the move
is made from where the issue stands — `new`, or `triaged` after a rework, an
escalation or a cleared quickfix route — and not after a move to `triaged`,
which would record a route nobody chose.

## When the phase runs long

When this phase has gone well past `budget.turns.triage`, its ceiling in
turns, read `${CLAUDE_PLUGIN_ROOT}/skills/triage/long-phase.md` and follow it.

## Next

`/pd:plan <issue>` — or `/pd:quickfix <issue>` when the route is `quickfix`,
and `/pd:diagnose <issue>` first when the issue is a bug on any other route.
The route decides which: `pdkit state <issue> --to planned` refuses an issue
on the quickfix route, and to plan it after all, the route is chosen again
here (section 0b). It refuses one with no R-ID too, and names this command:
the plan traces each task to one, and section 8 allocates them. A bug is
reproduced on the base before anyone plans its fix: `pdkit state <issue> --to
planned` refuses one with no diagnosis on record, and names the command — not
one back from an answer, whose cause the answer measured. What the person
decided is under `## Decisions`, and neither the diagnosis nor the plan asks
it again.

**In a new session.** Close this one first. Context is re-read whole on every
call, so the duplicates weighed here, the files located and the issue thread
would be paid for again on every turn of a phase that reads `issue.md` instead.
What the conversation held and the file did not is what `## Prior context` was
for, and it has been written. `pdkit next <issue>` prints the line to run.
