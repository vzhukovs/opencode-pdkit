# 1. Domain model

[Specification](README.md) › Section 1

The unit of work is an **upstream issue**. Not an epic, not a spec, not a PRD.
An issue has:

- a **nature** (bug / feature / enhancement / tech-debt / dep-bump / docs) and a
  **size** (trivial / standard / multi-slice), both decided at triage, and
  together they pick the route;
- an **R-set** — numbered requirements `R1..Rn`, frozen once the plan is approved;
- a **plan** — how it will be built, with a file-ownership map and executable
  done-criteria;
- a **slice graph** — how one change set becomes N atomic pull requests;
- a **set of pull requests**, each with its own lifecycle (CI, review threads, merge).

## The state machine

Transitions are permitted by `pdkit`, never by an agent.

```
new
 └─ triage ──────────────► triaged
                            ├─ (trivial) ──────► quickfix ──┐
                            │  (a new bug: [diagnose] first) │
                            └─ plan ──► planned              │
                                         │                   │
                          critic's rounds│                   │
                                         ▼                   │
                                   plan-approved  ◄── human  │
                                         │                   │
                                      exec                   │
                                         ▼                   │
                                   implemented               │
                                         │                   │
                                   validate                  │
                                         ▼                   │
                                    validated                │
                                         │                   │
                                     audit                   │
                                         ▼                   │
                                     audited                 │
                                         │                   │
                                     slice                   │
                                         ▼                   │
                                sliced ─► slices-approved ◄── human
                                         │                   │
                                  preflight ◄────────────────┘
                                         ▼
                                 preflight-green
                                         │
                                    pr (GATE)  ◄── human, in the same turn
                                         ▼
                                   pr-open ──► review-in-progress ⇄ pr-sync
                                         ▼
                                     merged | abandoned

     slices-approved ─┐
     preflight-green ─┤
     pr-open ─────────┼─► sliced   (re-cut: `slice join`, with --reason)
     review-in-progress ┘

     triaged ─┐
     planned ─┴─► answered ──► resolved | planned | abandoned
                (the answer is published; we are waiting on the reporter)

     [diagnose]   a bug's diagnosis, in `triaged`: no state of its own, and
                  what a new bug needs before `planned`
```

## The `answered` branch — an issue whose deliverable is not a diff

It happens more often than it sounds. The bug is real and reproducible, and the
cause lives in a dependency, in the host, or across a version boundary the
product merely triggers. The work then produces a reproduction, a detector
command and a workaround, published as a comment.

Entry is guarded by the same rule as PASS: **`answered` cannot be entered while
nothing has been captured.** What is checked is the presence of a capture under
`validation/` — a file only a real run produces, since `lib/evidence.js` has no
input through which text could be handed to it. The same device holds ordering
on the `redo` route through `archaeology.json`, and a new bug's diagnosis
through `diagnosis.json`. The guarantee is narrow and is
stated narrowly: a capture happened. That the workaround *works* is not
something code can confirm, and promising it would buy a check that reports on
work it did not do.

**`answered` is not terminal**, and that is a correction a live run made to the
design. A terminal "settled without a diff" was the obvious shape, and it is
wrong: at the moment the findings are posted the issue is not settled, it is
**waiting on the reporter**. The machine could already wait on a reviewer
(`pr-open`, `awaiting-review` by domain) and could not wait on a
reporter. Hence three exits, all of which happen: confirmed → `resolved`; the
answer implies product work → back to `planned`; nobody answers → `abandoned`.

`resolved` is deliberately separate from `merged` and from `abandoned`. The
first claims a change landed when none did; the second says the work was
dropped, when here the work *was* the entire deliverable. Either reading would
be false, and nothing on disk would correct it.

## A bug's diagnosis — a phase with no state

A bug used to go from `triaged` to a plan designed from the scouts' map, and in
the plugin's own record three of the four bugs that went through a plan had it
rebuilt once the cause was measured. `/pd:diagnose` reproduces the bug on the
base first ([its contract](04-contracts/diagnose.md)), and its outcome is what
the move to `planned` asks for: `triaged -> planned` is refused for an issue
whose `issue.md` says `Nature: bug`, on the standard, multi-slice or redo route,
until `diagnosis.json` holds an outcome — reproduced, not reproduced, a cause
outside the repository, or the person's waiver.

It is a rule on a move rather than a state, deliberately. The diagnosis ends in
one of four outcomes, and three of them lead to `planned` and one to
`answered`, edges `triaged` already has; a state in between would only repeat
them. And the rule is for new work: an issue planned before it existed — a
pull request reworked back to triage, an answer turned into product work — and
an adopted one, whose history before adoption was never recorded, move as they
did.

## The `rework` edge

From `pr-open` and `review-in-progress` there is an edge back to `triaged`. A
reviewer rejecting the *approach* rather than a detail is an ordinary outcome of
review in somebody else's repository, and without this edge there were two
exits: push again (which assumes the design survived) and abandon an issue still
worth doing.

The edge leads to `triaged` rather than `planned` on purpose: the route is
chosen again, and planning starts from the issue rather than from the rejected
diff — the same ordering `escalate` imposes, for the same reason. The pull
request stays open, the branch stays put, and `--reason` is required.

The route is chosen again by triage, and so `pdkit next` sends a reworked issue
to `/pd:triage`, not to `/pd:plan`: the objection is usually a requirement
nobody wrote down, and triage is what writes requirements — this one tagged
`[review]` — and asks the person for the route. Its move is then from
`triaged` to itself: the one edge from a state to the same state, accepted only
on a record a rework or an escalation left without a route, and the move that
records the route chosen again. No summary offers it as a move to make.

## The `re-cut` edge

From `slices-approved`, `preflight-green`, `pr-open` and `review-in-progress`
there is an edge back to `sliced`. An approved graph can turn out to be the
wrong one after its pull requests are open: on DESKTOP-19818 review asked for
three of them to become one. `pdkit slice join` re-cuts the graph, and the edge
puts it in front of a human again before anything is cut from it. `--reason` is
required, for the same reason it is on `rework`.

## An open pull request waits on the reviewer, or on us

An issue with a pull request out is in one of two states, and they say whose
turn it is. `pr-open` waits on the reviewer. `review-in-progress` is a round of
ours on the review, under way, and `pdkit pr decisions` starts it: once the
person's decisions for the round are kept in `prs.json`, an issue in `pr-open`
moves there, since those decisions are what the round acts on. From any other
state the command moves nothing — a round already under way, a publish that
stopped at `preflight-green`.

A round ends at `pr-open` either way. One that pushes goes through
`preflight-green`, which `pdkit publish --pr` earns before the push and leaves
for `pr-open` after it. One that answered without a push — a reply, a reasoned
reject, a deferral — takes the edge back, `pdkit state <n> --to pr-open` with
its reason, in `/pd:pr-sync`'s last step. A round that is rolled back takes it
too, and `pdkit rollback` makes the move itself: the round's start is the one
change of state a rollback takes back, by a move appended to the history
rather than the record rewritten, and every other change of state during the
phase still refuses it.

Before `pdkit pr decisions` started rounds, nothing entered
`review-in-progress` but a move typed by hand, and the machine could not tell
a pull request waiting on its reviewer from one waiting on us.

## There is no edge into `new`, and starting over does not add one

A run can go wrong early — the triage reads the issue as something it is not,
the scouts map the wrong package — and then every later step inherits the
mistake, because every later step reads what the earlier ones wrote. The machine
had no answer for that: `new` has no predecessor, so nothing could return an
issue to the state its own artefacts had never been produced in.

Adding such an edge would be the wrong fix, and the reason is the same one
`adopted` exists for. A transition writes history, so an issue that traveled
back to `new` would carry a trip the work never took, and "these artefacts were
never produced" would stop reading differently from "these artefacts were lost" —
which is the distinction every downstream check depends on.

So `pdkit reset <issue>` **removes the record instead of moving it**. With no
`state.json`, `state.read` returns `blank()`, which is the machine's own
representation of nothing has happened here, and `new -> triaged` is the only way
out of it. The contract is in [section 4](04-contracts/reset.md).

## The machine names the next command, not only the next state

`pdkit state` has always been able to say where an issue may go next, and until
0.29 that was all it said: `next: implemented`. That is a **state**, and a state
name in the position where a next action belongs is one that gets typed.

Seven of the eight states in the chain are spelled like the command that reaches
them — `triaged`/`triage`, `planned`/`plan`, `validated`/`validate`,
`audited`/`audit`, `sliced`/`slice`, `preflight-green`/`preflight`,
`pr-open`/`pr`. The eighth is `implemented`, reached by `/pd:exec`. A session on
DESKTOP-18832 finished a plan review, read `next: implemented`, applied the
pattern that holds seven times out of eight, and told the user to run a skill
named after the state — `implement`, under the `/pd:` namespace — which does not
exist.

Nothing in the plugin had contradicted it. Every skill in the chain ended on a
`pdkit state --to` call and named nothing after it: the forward links did not
exist, so `/pd:plan` pointed at the plan's review, a command of its own then,
which pointed back at `/pd:plan`, and past that the chain simply stopped.

So `lib/state.js` carries `ADVANCES`, a state → skill table, and `nextStep()`
resolves it against the record — against the record rather than the state,
because one answer depends on the route: a `triaged` issue on the quickfix route
goes to `/pd:quickfix`, and sending it to `/pd:plan` is what `escalate` exists to
undo. Three places print it: the transition, the record, and the summary the
`session-start` hook gives a session — on its first prompt, on a fork and after
a compaction, as an entry of the session's instructions that the model reads on
every request. The skills say it too, but the table is what is printed by the
command the model has just run, whether or not it read anything — the same
argument [section 6](06-hooks.md) makes for hooks.

Two states answer with a sentence rather than a command, and deliberately.
`sliced` and `planned`-after-review wait on an approval that is a person's to
give, and naming a skill there would name one that must not run yet. So does a
proposed amendment once its review is done.

And the next command is not always the next phase. Code changes in one place —
`/pd:exec`, or `/pd:quickfix` on its route — so while upstream's review of the
branch, on record, leaves something open, `validated` and `quickfix` name that
phase again rather than the audit or the preflight. From `pr-open` and
`review-in-progress`, a maintainer's posted run of upstream's review that
requested changes on the commit the pull request stands on names `/pd:pr-sync`
for it. Otherwise `pr-open` names `/pd:pr-status`, since the pull request waits
on its reviewer, and `review-in-progress` names `/pd:pr-sync` with the pull
request whose decisions were kept last in the round under way — those kept
since the move before the round's own; with none kept in it, the line keeps the
placeholder `<pr>`. The plan changes in one place too, `/pd:plan`: from
`planned` the line names the point its review resumes at — the critic's round,
the findings waiting for the person, the decisions to apply — and, in every
state an amendment's tasks run in, a proposed amendment comes first, with the
step its review is at or its approval.

And one phase moves no state. On the quickfix route the issue is `quickfix`
before `/pd:preflight` and after it, until `/pd:pr`'s publish earns
`preflight-green`, and a line read from the state alone named
`/pd:preflight` again after a green run. So `quickfix` names it until the
latest run of every check — not `--only`, not `--body-only` — found nothing
that blocks on the tree the branch stands on, and then `/pd:pr`, naming the
commit that run checked. Only the tree has to match: a squash makes a new
commit and keeps it, and `/pd:pr`'s preflight takes the pass of the scripts
on it. A branch that moved off that tree, or a run with a blocking failure,
names `/pd:preflight` again, saying which. Where git cannot say where the
branch stands — run outside a checkout of the fork — the line still names
`/pd:pr` and says the branch was not read: sending the issue back to a
preflight would leave the same question unanswered after it.

These facts live outside the record; `lib/next-context.js` gathers them —
where a branch stands, from git — and `nextStep()` stays a function of what it
is handed.

## The approval is read, not typed

`plan-approved` is what exec runs on and what the pull requests trace, and the
move to it read nothing. A plan `pdkit plan check` refuses could be approved,
and the requirement set was frozen only by the `&&` in the approval line,
`pdkit ids freeze <n> && pdkit state <n> --to plan-approved`.

The move now reads `plan.md` at the moment it is made and refuses one the
checks refuse, then an open set. `pdkit ids freeze`, first in that line, refuses
the same plan: a set frozen on a plan that cannot be approved could not take
the requirement its fix may need, and nothing unfreezes it short of a rework.
Both read one answer, `lib/plan-approval.js`.

The other side of the approval is `pdkit task start`, which refuses an issue
whose plan was not approved, or that has settled: `EXEC_ELIGIBLE` in
`lib/state/machine.js`, `plan-approved` and every state after it up to review,
where an amendment's tasks run. Until then a sentence in `/pd:exec` was all
that kept exec off a `planned` issue.

## `implemented` and `audited` are earned from upstream's review

podman-desktop's maintainers run the review skill they keep in the repository,
`review-podman-desktop`, on every pull request, and its verdict of Request
changes holds a pull request until a later run approves. So the two moves that
say the code is done are held to it, the way `preflight-green` is held to a
real run: `implemented` and `audited` each read the review of the whole branch
from `self-review.json`, and refuse until one by upstream's skill is recorded
on the commit the branch stands on, with nothing open — no `issue:`, no
Rejected verdict. A `nit:` or a `question:` stays in the record and does not
hold either move. A review of an older commit proves nothing about this one.

The record has no input through which "clean" can be typed: `pdkit self-review
record` reads the review the skill wrote, refuses one whose counts disagree
with its own bullets, and derives what is open from the bullets and the
verdict.

The other reading of the branch, `pd-auditor`'s against the plan, holds neither
move: what it finds is the person's to decide — fixed in the code, a plan
change, or accepted with a reason — and the decision is written under the
finding in `audit.md`, which names the commit the answer read. A gate cannot
read whether a reason is good, and one that read only whether a line was
written under each finding would be routed around by writing the line.

## The hard rule

**`pdkit gate` lets `git push` and `gh pr create` through only from
`preflight-green`, and only for a branch present in the approved graph.**
Everything else is denied at the hook, not at the prompt.

**And `preflight-green` is earned rather than asserted** — which it was not, for
the first twenty-nine versions of this document. The gate checked the state
faithfully; nothing checked that the state was true. `slices-approved ->
preflight-green` is a legal move, so the entire chain of gates could be replaced
by typing the name of its outcome. Found on DESKTOP-18832, where a session did
exactly that after a slice graph landed, opened a token and pushed.

The repair is the device every other guarded state already used: something on
disk that only a real run could have produced. `answered` refuses while nothing
has been captured; the redo route refuses to leave `triaged` until the previous
attempt has been looked up, and a new bug refuses `planned` until a diagnosis is
recorded. Preflight had no such file — it printed a report and
forgot it — which is precisely why this was the one rule with nothing behind it.
It now writes `preflight.json`, and the transition asks three questions of it:

1. **on this commit.** Runs are filed under the resolved head SHA, so a green
   run of a diff that has since moved is not evidence — the same thing the slice
   verifier refuses by digest.
2. **nothing blocking is failing**, taken from the recorded per-check results
   rather than from a summary anyone could have typed.
3. **the body-dependent four have seen a body.** [Section 7](07-preflight.md)'s two passes mean no
   single run is complete, so the question is asked of the merged view: the
   latest result per check, and for those four, one from a run that had the body.
   A check that skipped because it had nothing to read has judged nothing.

Adoption stays the exception, deliberately: `issue adopt` writes the state
directly rather than transitioning, because work that predates the plugin never
ran preflight and inventing the artefacts of states it skipped is the one thing
that command exists not to do.

---

**In brief** — [`architecture/`](../architecture/README.md): [3 · The lifecycle](../architecture/03-lifecycle.md)

**In practice** — [`workflows/`](../workflows/README.md):

- [§6 — An issue that ends in an answer](../workflows/06-ends-in-an-answer.md)
- [§9 — The reviewer rejected the approach, not the diff](../workflows/09-approach-rejected.md)
- [§11a — Upstream asks you to join open pull requests](../workflows/11a-join-open-prs.md)
- [§16 — Starting one issue over](../workflows/16-starting-over.md)

← [0 · References taken and rejected](00-references.md) · [Contents](README.md) · [2 · Plugin structure](02-plugin-structure.md) →
