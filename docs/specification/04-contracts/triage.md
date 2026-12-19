# `/pd:triage <issue>` — the entry point that cannot be skipped

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:triage`

Half the value of the plugin is here: it decides **whether planning is needed at
all**, and agrees with the person what the issue asks for before anything is
written.

0. **What came with the command.** The first line of `/pd:triage <n>` is the
   invocation; everything after it in the same message is prior context, and it
   is recorded verbatim under `## Prior context` in `issue.md`. A line boundary
   rather than a flag, so nothing has to parse it. What it holds is what the
   issue text cannot: related work already merged, an approach to repeat or to
   avoid, a trap the previous attempt hit. Typed into a chat message it would
   die with the session, and `/pd:plan` three days later reads the disk.
   Verbatim, for the same reason the whole record is read back before it is
   written — a summary is the plugin's reading of what it was told, and a wrong
   reading propagates into the plan as a record everything trusts. `none given`
   when nothing came, because an empty section reads as forgotten rather than as
   absent. A line of it that contradicts the issue or a maintainer in the
   thread is not a requirement yet but a question for step 7.

   **A tool's block.** A tool above the plugin — the layer that runs epics —
   starts triage sessions itself, and sends after the invocation what it
   gathered: the bounds of the scope, decisions, where the issue overlaps other
   people's work. Nobody typed that for this triage, and part of it may be a
   third party's words or a model's. It comes under a line of its own,
   `--- from <tool> ---`, `<tool>` naming the sender (`--- from epics ---`),
   and runs from there to the end of the message. Nothing inside it ends it:
   it can quote a third party, and a quoted closing line would hand what
   follows back to the person. The lines before the marker are the person's.
   The block is recorded with the rest, verbatim, the marker where it stood,
   rather than moved into a section of its own: the rule above then holds as
   written, nothing is rewritten on the way to the record, and the record
   shows which lines nobody typed where a reader already looks. A pattern
   rather than one tool's name, because what decides the tag is that a tool
   sent it; a fixed name would leave the next tool's context unmarked, and
   read as the person's, until the plugin learned that name. A tool keeps
   `#` and `##` headings out of the block: either would read as a section of
   `issue.md` beside `## Prior context` rather than as part of it.
1. `pdkit issue fetch <n>` — body (always whole), labels, the newest
   `triage.fetch_comments` comments (`--full` for all), linked pull requests.
2. **Dedup**: open pull requests referencing the issue; closed ones (a revert
   means the `redo` route, and `pd-archaeologist`).
3. Two or three `pd-scout` runs in parallel locate the affected packages. Reading
   the code wholesale is forbidden — a map only. The maps are written, merged,
   to `research.md`, which `/pd:plan` reads before it sends a scout of its own.
4. Nature and size. The `trivial` threshold: an estimated diff of ≤ 20 lines,
   ≤ 3 files, no `packages/extension-api`, no schema changes, no new dependencies.
5. A draft R-set with a **source tag** on every requirement: `[issue]` verbatim,
   `[paraphrase]` reworded, `[inferred]` supplied by the agent, `[review]` stated
   by a reviewer, `[operator]` stated by the person — in the prior context they
   typed with the command, above any `--- from <tool> ---` line, or as their
   own answer to a question of step 7. The last two were added the same way,
   by finding a requirement with nowhere to come from: on a rework the
   strongest one is a maintainer's objection rather than anything in the
   issue, and at step 0 it is whatever the person starting the work already
   knew. Neither may be folded into `[issue]`, which means a maintainer can be
   pointed at the line that says it. **A draft, not a result**: every
   `[inferred]` line, and every `[paraphrase]` that picks one reading of the
   issue, is a question for step 7, and once answered carries its number —
   `[inferred] Q3` when the person took the recommendation, `[operator] Q3`
   when they chose otherwise. It is the defense against "the plugin invented
   the requirements", applied one requirement at a time.

   **A tool's block is never `[operator]`.** A requirement only the block of
   step 0 states is `[inferred]`, and a question for step 7 like any other —
   the block's answer recommended unless a fact says otherwise — so it reaches
   the record as `[inferred] Q3` or `[operator] Q3`, on the person's answer.
   Tagged `[operator]` as it came, text put together from other sessions,
   other people's threads and a model's summaries would skip the rounds as the
   person's own word: the tags would launder exactly what they exist to catch.
6. A recommended route: `quickfix | standard | multi-slice | redo | invalid` —
   a recommendation, put to the person as the last question of step 7.
7. **Rounds.** What the facts leave open goes to the person, as
   [below](#rounds-the-facts-are-the-plugins-the-decisions-are-the-persons),
   until nothing is left assumed.
8. **The read-back, and a yes.** Everything the record will hold — the
   summary, the prior context verbatim, the requirements with their tags and
   question numbers, the decisions, the open questions, the route — is shown as
   it will be written, and the person confirms it. Running the next command is
   not a confirmation. Only then are R-IDs allocated, `issue.md` rendered with
   its `## Decisions`, and the issue moved to `triaged` with the route.

**On the `quickfix` route tracing goes by issue number and no R-IDs are
allocated.** A single `R1` on a one-line fix is ceremony for the sake of
uniformity. Four consequences follow, and all four are implemented:

- the PR body carries `Fixes #12345` instead of a coverage table, and
  `Steps to check` stays mandatory regardless of diff size;
- in preflight, the one check that skips because of the route is
  `validation-evidence`, since the route does not validate, and `quickfix-size`
  runs on this route only;
- **escalation.** If the fix outgrows the thresholds, `pdkit issue escalate
  <n>` rolls the state back to `triaged` and clears the route, and this command
  runs again — `pdkit next` names it, not `/pd:plan`, and the move to
  `planned` waits for it. It recovers the requirements out of the issue, not
  out of the code already written, which it reads as evidence; **R-IDs are
  allocated at that moment**, on the route the person chooses again as the
  last question of step 7. The ordering is the point: R-IDs derived from a
  finished diff describe what was built rather than what was needed, and the
  whole trace becomes self-confirming. A plan begun without them would have
  no requirement set to freeze.
- **no plan.** `pdkit state <n> --to planned` refuses an issue on this route,
  and names `/pd:quickfix`, or this command to plan it instead: a plan on it
  would have no requirement set to freeze, and could never be approved.
  Before `/pd:quickfix` has moved the issue, this command chooses the route
  again: on the person's yes it clears it — `pdkit state <n> --to triaged
  --reason "…"`, naming no route, a move the machine accepts on this route
  alone — and runs as after an escalation, with no fix to read. The route is
  recorded once the R-IDs are allocated: `pdkit ids requirement` refuses this
  route, so the route is cleared first rather than replaced in one move.
  Until it is recorded, `pdkit next` names this command, and the move to
  `planned` refuses the issue.

**On every other route a plan traces to the R-IDs allocated here, and to
nothing else.** Step 8 is the one place they are allocated. A record that
reached a plan without them — a move to `triaged` typed with a route, an
adoption, a move back from a plan that had none — had the plan approved over
an empty set, and every reader of the set after the approval read nothing. So
`pdkit state <n> --to planned` refuses an issue with no R-ID on a route that
plans, a record with no route counting as standard, and names this command,
as `pdkit next` does. Where the route is on record and the R-IDs alone are
missing, step 8 allocates them, on the person's yes to the requirements
`issue.md` already holds, and makes no move: the route stands.

**An answer that implies product work comes back here.** On an `answered`
issue whose findings call for a change in the product, that work is new
scope, and this command settles its requirements and route as in any triage,
with the findings as evidence. Step 8's move is from `answered` to `triaged`,
with `--route` and `--reason`, after the R-IDs. The move straight from
`answered` to `planned` stays for a record that holds R-IDs — an answer given
after a triage allocated them — and refuses one that holds none, or is on the
quickfix route, naming this command. A bug back here from an answer is not
sent to `/pd:diagnose`: the answer measured its cause.

The `invalid` route is also a result: duplicate, already fixed, does not
reproduce. Its output is a draft comment; publishing is a human action. The
issue goes to `abandoned` from where triage runs, with no route recorded, and
with its reason: the move is refused without one.

## Rounds: the facts are the plugin's, the decisions are the person's

What the facts leave open is a tree of decisions, each branching into the ones
that hang off it: what the issue asks for decides the scope, and the scope
decides the route. Triage asks it in **rounds**. A round is the **frontier** —
every decision whose prerequisites are settled — asked at once, in one call of
Open Code's `question` tool: a question each, the evidence in its prompt, the
plugin's recommended answer first and worded so that taking it is a yes, and
the cost of each answer beside it. An answer settles its branch and can open
another; the frontier is worked out again after each round, and a question
that depends on one still open waits for the next. The phase is done when the
frontier is empty. Where the tool is not available, a round is one message of
numbered questions, each with its recommended answer.

| The plugin | The person |
|---|---|
| looks up every fact a question turns on — a scout for the code, the whole thread, the history of an earlier attempt, a library's documentation — and asks for none of them | decides each question, and can always answer otherwise than recommended, or in their own words |
| drafts a comment for a fact only the reporter has | decides whether to wait for it, or to go on with the assumption named |
| recommends an answer to every question, the route among them | confirms the read-back, or reopens the branch it touches |
| writes nothing before that confirmation | — |

The method is that of the `grilling` skill in mattpocock/skills
([section 0](../00-references.md)), with a boundary that skill does not have:
triage's tree holds only what changes the R-set, the route, or whether
upstream is asked before any code. How the change is built is the plan's —
`/pd:plan` reads the local rules and the modes of the environment first, which
triage never asks for, and a design chosen without them is chosen twice. Such
a question goes under `## Open questions`, marked for the plan, and is not
asked.

Three choices here are not obvious:

- **The route is a question.** It decides everything after it — a plan or
  none, one pull request or several — and nothing re-checks it once it is
  recorded. It was the model's call; it is now one answer of the person's,
  with the model's choice as the recommendation.
- **Moving on is not a yes.** A requirement set confirmed by running the next
  command was agreed by nobody, and every phase after triage trusts it.
- **What was decided has a section of its own.** `## Decisions` in `issue.md`
  holds each question with its answer, and the render refuses an issue record
  without it, as it refuses one without its prior context. `/pd:plan` builds on
  the answers and does not ask them again; a fact that says one was wrong goes
  back to the person as that, and `pd-plan-critic` raises it as a C item
  rather than letting a plan depart from it.

**Why rounds rather than the read-back of one list.** A requirement set read
back as a list is agreed as a list. A feature issue was triaged four times and
reset three; between its first requirement set and its last, two scope
decisions had reversed — one recorded as an `[inferred]` assumption, the other
as a paraphrase of the issue — and neither had been put to the person as a
question with its alternatives. The decisions the person did take had nowhere
to go but `## Open questions` and the journal's reason line, and that section
mixed them with facts nobody had looked up and designs that were the plan's to
choose.

What the machine holds of this is the presence of the section. That every
assumption reached it as a question is prose, and
[section 13](../13-status.md) says so.

## The `redo` route

The machine goes first, as everywhere. `pdkit issue history <n>` collects facts
and reaches no verdict.

| Mechanically, `pdkit issue history` | Left to `pd-archaeologist` |
|---|---|
| which PR landed it, when, whose, what it touched | why it was reverted — in the revert's own words, not a paraphrase |
| which PR reverted it, and which regression issue that one cites | whether the objection was to the approach or to details |
| how many days the change lived in the base branch | whether the objection still applies today |
| what reviewers said: `CHANGES_REQUESTED` and blocking threads, bots collapsed | what this attempt must do differently |
| what merged in the same files **after** the revert | |
| what could not be established (`gaps`) | |

What the right-hand column answers is a recommendation in the rounds, not a
decision: whether the objection still applies, and what this attempt does
differently, are put to the person with `pd-archaeologist`'s answers as the
recommended ones.

Two things here are not obvious, and both were found on a live issue:

- **A revert references the pull request, not the issue.** Asking the issue's
  timeline is not enough: `#17829 revert: #16294` does not appear in the timeline
  of issue #12775, which that PR closed. So every merged PR gets a second
  question — "who references you".
- **The attempt and its revert are established as a pair, not picked by date.**
  The newest merge on an issue can easily post-date the revert, and then the
  report shows an attempt its own revert precedes: a lifetime of zero days and
  review comments from an unrelated pull request.

**The ordering is not advice.** [Section 10](../10-scenarios.md) requires archaeology before any
implementation. Until it was implemented that ordering was held by a sentence in
a prompt; now `state.transition` refuses to leave `triaged` on the `redo` route
while `archaeology.json` is absent, and that file is written only by a real
lookup. Same device as receipts: not a stricter check, but the absence of a way
to do without the input.

## Batch mode: `/pd:triage` with no number

A different question — not "how do I do this issue" but "which one". The machine
goes first here too: `pdkit issue list [--label a,b] [--limit 20]` returns the
open backlog with the facts that say whether an issue can be started at all.

| Mechanically, `pdkit issue list` | Left to the model |
|---|---|
| pull requests referencing the issue **in this repository**; an open one means work is under way | whether the requirement is clear enough to plan against |
| assignee: somebody has taken it | whether behavior is described concretely enough to check |
| whether a maintainer replied (`MEMBER`/`OWNER`/`COLLABORATOR`), **excluding the issue author** | how big this looks |
| whether a bug report carries a reproduction: a `Steps to reproduce` section with content, not `_No response_` | whether it is worth taking now |
| which upstream template the body follows, or none | |
| how many days since a **human**, not a bot, touched it | |
| a merged PR plus a revert — a `redo` candidate; closed without merge — the attempt was already rejected | |

One GraphQL request for the whole list rather than one per issue: `gh issue list
--json comments` returns empty arrays, so the obvious shape would cost twenty
round trips and still need a second call. One request is about 1.3 s, and gives
every issue the same instant in time.

Three things here are not tidiness, and each was found by a live run:

- **A linked PR must be in this repository.** A cross-reference can arrive from
  anywhere on GitHub; on #18381 it was a merged pull request in a stranger's
  prototype repo.
- **Idle time is measured from human activity, not `updatedAt`.** The stale bot
  moves the timestamp, so sorting by it floats precisely the abandoned issues to
  the top.
- **The issue author is not "the project answering"**, even when they are a
  `MEMBER`.

The output is an **order over facts, not a recommendation**: blocked last, then
by number of signals, then by human recency, then by issue number so two runs
print the same list — an order that reshuffles cannot be discussed. There is
deliberately no `score` field: what actually decides is not in the table, and a
number would look measured.

**Batch mode writes nothing and moves nobody.** A listing that triaged for you
would be a listing that chose for you, and choosing is the one non-mechanical
part of the scenario. The choice is asked the way a round asks: the shortlist
as the options, the one the model would take first recommended.

---

**In practice** — [`workflows/`](../../workflows/README.md):

- [§0 — Picking what to work on](../../workflows/00-picking-what-to-work-on.md)
- [§2 — A one-line fix](../../workflows/02-one-line-fix.md)
- [§5 — Work that was already tried and reverted](../../workflows/05-tried-and-reverted.md)

← [4 · Contracts of the key commands](README.md) · [Contents](../README.md) · [`/pd:diagnose`](diagnose.md) →
