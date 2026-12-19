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

Transitions are permitted by `pdkit`, never by an agent. Each arrow is labeled
with what takes it.

```
new
 ▼ /pd:triage
triaged ──────────── /pd:quickfix ────────────────► quickfix
 │ ▲                                                 │    │
 │ └───────────── pdkit issue escalate ──────────────┘    │ [preflight]
 │ [diagnose]                                             │
 ▼ /pd:plan                                               │
planned                                                   │
 ▼ the person approves the plan                           │
plan-approved                                             │
 ▼ /pd:exec                                               │
implemented                                               │
 ▼ /pd:validate                                           │
validated                                                 │
 ▼ /pd:audit                                              │
audited                                                   │
 ▼ /pd:slice                                              │
sliced                                                    │
 ▼ the person approves the graph                          │
slices-approved                                           │
 ▼ /pd:pr: pdkit publish                                  │
preflight-green ◄────────── /pd:pr: pdkit publish ────────┘
 │  ▲  ▲
 │  │  └─ pdkit publish --pr, the push of a round ───────────┐
 │  └─ pdkit publish: the next slice, or --pr ────────┐      │
 ▼ pdkit publish: the pull request opened or updated  │      │
pr-open ──────────────────────────────────────────────┘      │
 │ │ ▲                                                       │
 │ │ └─ /pd:pr-sync, nothing pushed; pdkit rollback ─┐       │
 │ └─ pdkit pr decisions ───────────► review-in-progress ────┘
 ▼ pdkit close --finish                   │ pdkit close --finish
merged ◄──────────────────────────────────┘

     a part of the issue landed, and the issue goes on
     pr-open ───────────┐
     review-in-progress ┴─► part-merged ─┬► triaged   /pd:triage, the next part
                       pdkit close --part ├► merged    pdkit close --finish,
                                          │            once the issue ended
                                          └► abandoned by hand, with its reason

     back to triaged
     pr-open ───────────┐
     review-in-progress ┴─► triaged   a rework: pdkit issue rework
     planned ─────────────► triaged   by hand only
     triaged ─────────────► triaged   /pd:triage: the route chosen again
                                      after a move back cleared it; and a
                                      quickfix route cleared before any code

     back to sliced: a re-cut, pdkit state --to sliced with its reason
     slices-approved ───┐
     preflight-green ───┤
     pr-open ───────────┼─► sliced
     review-in-progress ┘

     an answer instead of a diff, waiting on the reporter
     new ──────┐
     triaged ──┤
     planned ──┴─► answered ─┬► resolved   pdkit close --finish --confirmed
                             ├► planned    /pd:plan, for product work, over
                             │             the R-IDs on record
                             ├► triaged    /pd:triage, for product work: its
                             │             requirements and route
                             └► abandoned  by hand: nobody answered

     dropped: pdkit state --to abandoned, with its reason
     new ───────────────┐
     triaged ───────────┤
     pr-open ───────────┼─► abandoned
     review-in-progress ┤
     part-merged ───────┘

     [diagnose]   /pd:diagnose, a bug's diagnosis: no state of its own,
                  and what a new bug needs before planned
     [preflight]  /pd:preflight on the quickfix route: no state of its own;
                  pdkit next reads its run, and names /pd:pr once it stands
```

The drawing illustrates the machine. The table under it is what is held to
the code: a test reads it and compares its rows with `TRANSITIONS` in
`lib/state/machine.js`, both ways. What each phase does between two moves —
its steps in order, the subagents it dispatches, what the person decides in it
— is [The phases, in order](../workflows/reference/phases.md).

### Every edge, and what takes it

What takes an edge is the command, the skill or the step that makes the move.
An entry rule is a condition `lib/state/entry.js` holds the move to beyond the
edge itself; the section it links to says why.

| From | To | What takes it | Entry rule |
|---|---|---|---|
| `new` | `triaged` | `/pd:triage`, its record step: `pdkit state <n> --to triaged --route <route> --reason "…"` | — |
| `new` | `answered` | `/pd:triage`, when the triage itself finds the cause outside the repository: `pdkit state <n> --to answered --reason "…"`, in its section on an answer, with no route recorded first | something captured, and a reason ([answer](#the-answered-branch--an-issue-whose-deliverable-is-not-a-diff)) |
| `new` | `abandoned` | `/pd:triage`'s record step, for an issue not to be worked on — `invalid` is not a route: `pdkit state <n> --to abandoned --reason "…"`, with no route recorded first | a reason ([abandoned](#the-move-to-abandoned-takes-its-reason)) |
| `triaged` | `triaged` | `/pd:triage`'s record step, on an issue a move back brought back with its route cleared — a rework, an escalation, or the move that follows: the route chosen again. And `/pd:triage`, on the person's yes, for an issue on the quickfix route to be planned instead: `pdkit state <n> --to triaged --reason "…"`, naming no route, clears it | no route on record, and `--route` and `--reason`; or the quickfix route, no `--route` and a `--reason` — on no other route ([rework](#the-rework-edge)) |
| `triaged` | `quickfix` | `/pd:quickfix`, its first step | on `redo`, the last attempt looked up ([redo](04-contracts/triage.md#the-redo-route)) |
| `triaged` | `planned` | `/pd:plan`, once the plan is written and checked | on `redo`, the last attempt looked up; a route that plans — not the quickfix route — and, where a move back cleared the route, triage's record step since ([rework](#the-rework-edge)); an R-ID allocated ([approval](#the-approval-is-read-not-typed)); a new bug, a diagnosis on record ([diagnosis](#a-bugs-diagnosis--a-phase-with-no-state)) |
| `triaged` | `answered` | `pdkit state <n> --to answered --reason "…"`, in `/pd:triage`'s section on an answer: `/pd:diagnose` goes on to it for a cause outside the repository, and `/pd:triage` takes it when it runs again after a move back cleared the route | something captured, and a reason ([answer](#the-answered-branch--an-issue-whose-deliverable-is-not-a-diff)) |
| `triaged` | `abandoned` | `/pd:triage`'s record step, run again after a move back cleared the route, for an issue not to be worked on; or the person: `pdkit state <n> --to abandoned --reason "…"` | a reason ([abandoned](#the-move-to-abandoned-takes-its-reason)) |
| `quickfix` | `preflight-green` | `pdkit publish`, in `/pd:pr`'s publish step | preflight's record for this commit ([the hard rule](#the-hard-rule)) |
| `quickfix` | `triaged` | `pdkit issue escalate`, from `/pd:quickfix` when the fix outgrows the thresholds | — |
| `planned` | `plan-approved` | the person: `pdkit ids freeze <n> && pdkit state <n> --to plan-approved`, which `/pd:plan` puts in front of them and does not run | a requirement set that is not empty, a plan that passes its checks, the set frozen ([approval](#the-approval-is-read-not-typed)) |
| `planned` | `triaged` | no phase; only a move typed by hand — the person: `pdkit state <n> --to triaged --reason "…"`. Neither command that goes back takes it: `pdkit issue rework` and `pdkit issue escalate` each refuse a plan and name this move ([rework](#the-rework-edge)) | — |
| `planned` | `answered` | no phase; only a move typed by hand — the person: `pdkit state <n> --to answered --reason "…"` | something captured, and a reason ([answer](#the-answered-branch--an-issue-whose-deliverable-is-not-a-diff)) |
| `plan-approved` | `implemented` | `/pd:exec`, once upstream's review of the branch leaves nothing open | upstream's review of this commit, nothing open ([review](#implemented-and-audited-are-earned-from-upstreams-review)) |
| `implemented` | `validated` | `pdkit validate finish`, `/pd:validate`'s last step, from the issue's tree, which records the commit and the tree it ran on, and refuses before any move while a codified e2e has not run green on that tree ([validation](#a-validation-stands-for-the-tree-it-ran-on)); a failed step moves nothing | — |
| `validated` | `audited` | `/pd:audit`, once every auditor finding is decided | upstream's review of this commit, nothing open ([review](#implemented-and-audited-are-earned-from-upstreams-review)); the latest validation ran on this commit's tree and did not fail ([validation](#a-validation-stands-for-the-tree-it-ran-on)) |
| `audited` | `sliced` | `/pd:slice`, once the graph is set and verified | — |
| `sliced` | `slices-approved` | the person: `pdkit state <n> --to slices-approved`, the approval `/pd:slice` stops for | — |
| `slices-approved` | `preflight-green` | `pdkit publish`, in `/pd:pr`'s publish step | preflight's record for this commit ([the hard rule](#the-hard-rule)) |
| `slices-approved` | `sliced` | a re-cut: `/pd:slice` cuts the graph again — `pdkit slice join`, or a split — then `pdkit state <n> --to sliced --reason "…"` | a reason ([re-cut](#the-re-cut-edge)) |
| `preflight-green` | `pr-open` | `pdkit publish`, once the pull request is open, or with `--pr` once the push is done; `pdkit pr create`, finishing a publish that stopped after its push | — |
| `preflight-green` | `sliced` | a re-cut, as from `slices-approved` | a reason ([re-cut](#the-re-cut-edge)) |
| `pr-open` | `preflight-green` | `pdkit publish`: the next slice's, in `/pd:pr`; or with `--pr`, a push with no review round under way — a rebase from `/pd:resume`, say | preflight's record for this commit ([the hard rule](#the-hard-rule)) |
| `pr-open` | `review-in-progress` | `pdkit pr decisions`, in `/pd:pr-sync` once every row of the round is decided | — |
| `pr-open` | `sliced` | a re-cut, as from `slices-approved` | a reason ([re-cut](#the-re-cut-edge)) |
| `pr-open` | `triaged` | `pdkit issue rework`, from `/pd:pr-sync` when the reviewer rejected the approach | a reason ([rework](#the-rework-edge)) |
| `pr-open` | `part-merged` | `pdkit close --part`, in `/pd:close`, once every pull request of the part has merged and the issue stays open | made by `close --part` alone, which archives the part's record ([part](#a-part-of-the-issue-landed-and-the-issue-goes-on)) |
| `pr-open` | `merged` | `pdkit close --finish`, in `/pd:close`, once every pull request has merged | — |
| `pr-open` | `abandoned` | no phase; only a move typed by hand — the person: `pdkit state <n> --to abandoned --reason "…"` | a reason ([abandoned](#the-move-to-abandoned-takes-its-reason)) |
| `review-in-progress` | `preflight-green` | `pdkit publish --pr`, the push of `/pd:pr-sync` | preflight's record for this commit ([the hard rule](#the-hard-rule)) |
| `review-in-progress` | `pr-open` | `/pd:pr-sync`'s last step, when the round pushed nothing: `pdkit state <n> --to pr-open --reason "…"`; and `pdkit rollback` of the round, which makes the move itself | — |
| `review-in-progress` | `sliced` | a re-cut, as from `slices-approved` | a reason ([re-cut](#the-re-cut-edge)) |
| `review-in-progress` | `triaged` | `pdkit issue rework`, as from `pr-open` | a reason ([rework](#the-rework-edge)) |
| `review-in-progress` | `part-merged` | `pdkit close --part`, as from `pr-open` | as from `pr-open` ([part](#a-part-of-the-issue-landed-and-the-issue-goes-on)) |
| `review-in-progress` | `merged` | `pdkit close --finish`, as from `pr-open` | — |
| `review-in-progress` | `abandoned` | no phase; only a move typed by hand, as from `pr-open` | a reason ([abandoned](#the-move-to-abandoned-takes-its-reason)) |
| `answered` | `resolved` | `pdkit close --finish --confirmed "…"`, in `/pd:close`, once the reporter or a maintainer confirmed | — |
| `answered` | `planned` | `/pd:plan`, once the plan for the product work the answer implied is written, on a record that holds the R-IDs it traces — an answer given after a triage allocated them; or the person: `pdkit state <n> --to planned` | on `redo`, the last attempt looked up ([redo](04-contracts/triage.md#the-redo-route)); R-IDs on record, and not the quickfix route — otherwise refused, naming `/pd:triage` ([answer](#the-answered-branch--an-issue-whose-deliverable-is-not-a-diff)) |
| `answered` | `triaged` | `/pd:triage`'s record step, when the answer implied product work: `pdkit state <n> --to triaged --route <route> --reason "…"`, after the R-IDs are allocated | `--route` and `--reason` ([answer](#the-answered-branch--an-issue-whose-deliverable-is-not-a-diff)) |
| `answered` | `abandoned` | no phase; only a move typed by hand — the person, when nobody answers: `pdkit state <n> --to abandoned --reason "…"` | a reason ([abandoned](#the-move-to-abandoned-takes-its-reason)) |
| `part-merged` | `triaged` | `/pd:triage`'s record step, for the next part: `pdkit state <n> --to triaged --route <route> --reason "…"`, after the R-IDs are allocated | `--route` and `--reason` ([part](#a-part-of-the-issue-landed-and-the-issue-goes-on)) |
| `part-merged` | `merged` | `pdkit close --finish`, in `/pd:close`, once upstream closed the issue and nothing of ours is open | — |
| `part-merged` | `abandoned` | no phase; only a move typed by hand — the person, when the rest of the issue is dropped: `pdkit state <n> --to abandoned --reason "…"` | a reason ([abandoned](#the-move-to-abandoned-takes-its-reason)) |

Two commands write or remove a record without taking an edge, and neither is
a row. `pdkit issue adopt` writes the state it finds work already in, from
`new` only, and marks the record adopted ([below](#the-hard-rule));
`pdkit reset` removes the record, and the issue reads `new` again
([below](#there-is-no-edge-into-new-and-starting-over-does-not-add-one)).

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
reporter. Hence four exits, all of which happen: confirmed → `resolved`;
nobody answers → `abandoned`; and the answer implies product work, which goes
on one of two ways.

That work is new scope, not the report the answer settled — in the live run
that shaped this branch, the product drove a client and a machine on two
versions and said nothing — and its requirements and route are triage's to
settle with the person, as in any triage. So `/pd:triage` takes the issue back
to `triaged`: its record step allocates the R-IDs, and the move records the
route, asking for `--route` and `--reason` as triage's move after a move back
does. The move straight back to `planned` stays for a record that holds R-IDs
already, an answer given after a triage allocated them. A record that holds
none is refused there, and so is one on the quickfix route, which allocates
none: a triage that found the answer itself, from `new`, recorded no route and
no requirement, and the move took the issue into a plan that traced to
nothing. The refusal names `/pd:triage`. `pdkit next` names the close, and
after it the way the product work goes — `/pd:plan` over the R-IDs on record,
`/pd:triage` otherwise — and so do `pdkit close` refusing a close nobody
confirmed, and `pdkit issue rework` and `pdkit issue escalate`, typed there.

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
pull request reworked back to triage — and an adopted one, whose history
before adoption was never recorded, are not held by it. Nor is an issue
answered before, back at `triaged` for the product work its answer implied:
the answer measured the cause, outside the repository, and a diagnosis would
find it there again and end in the answer already given. Before the edge back
to triage that work went straight to `planned`, and no diagnosis was asked of
it either. A cause outside the repository sends an issue to `/pd:diagnose` for
the answer until the answer is given, and not after it.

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

`pdkit issue rework` takes this edge from these two states and runs from no
other. The machine leads to `triaged` from more states than either command
that goes back is for, and both used to take whichever edge they found: a
rework went on record from a plan, for an issue with no pull request, and
`pdkit issue escalate` from an open pull request took this edge, recording a
rework whose reason was its own default, "escalated from quickfix". Each now
asks where the issue stands before anything moves. `escalate` runs from
`quickfix` alone; from an open pull request, its refusal names the rework, and
the rework's refusal from `quickfix` names the escalation. From `planned` both
refuse: going back to triage from a plan is the person's own move,
`pdkit state <n> --to triaged --reason "…"`, which no phase makes. From
`triaged` on the quickfix route both name `/pd:triage`, which chooses the
route again (below). From anywhere else the refusal names what applies there —
the way back where there is no edge, or the step `pdkit next` names.

The route is chosen again by triage, and so `pdkit next` sends a reworked issue
to `/pd:triage`, not to `/pd:plan`: the objection is usually a requirement
nobody wrote down, and triage is what writes requirements — this one tagged
`[review]` — and asks the person for the route. An escalated quickfix goes
there too, for the same reason: the quickfix route allocates no R-IDs, and
triage alone allocates them, deriving the requirements from the issue with the
code already written as evidence rather than the answer. `pdkit next` used to
name `/pd:plan` after an escalation, and a plan begun there had no requirement
set to freeze, so it could not reach its approval.

Triage's move is then from `triaged` to itself: the one edge from a state to
the same state, and the move that records the route chosen again, accepted
with `--route` on a record with no route — the one a move back leaves. Until
it is made, `pdkit next` names `/pd:triage`, with a line for the move that
brought the issue back: the rejected approach after a rework, the requirements
and their R-IDs after an escalation, the route and its R-IDs after a quickfix
route cleared (below). And the move to `planned` refuses the issue, with the
same line: `pdkit next` named triage while the move went through all the same,
recording `standard`, a route nobody had chosen again, with none of what
triage writes on the way back. No summary offers the edge as a move to make.

The same edge, naming no route, is a move back of triage's own, and the only
one made before any code: an issue on the quickfix route that the person
wants planned after all. The move to `planned` refuses the quickfix route and
names `/pd:triage`. The route allocates no R-IDs, and `pdkit ids requirement`
and `pdkit ids freeze` refuse it, so a plan on it could never be approved;
`/pd:plan`, which did not ask the route, and a move typed by hand took the
issue there all the same, and nothing brought it out. Triage, on the person's
yes and while the issue is still `triaged`, clears the route:
`pdkit state <n> --to triaged --reason "…"`. The entry rule accepts that move
on the quickfix route and on no other, and asks for its reason; and it
refuses a route recorded over `quickfix` in one move, since the R-IDs are
allocated in between, on the record with no route. Once `/pd:quickfix` has
moved the issue to `quickfix`, the way back is the escalation.

## The `re-cut` edge

From `slices-approved`, `preflight-green`, `pr-open` and `review-in-progress`
there is an edge back to `sliced`. An approved graph can turn out to be the
wrong one after its pull requests are open: review has asked for three pull
requests that only work together to become one. `pdkit slice join` re-cuts the
graph, and the edge puts it in front of a human again before anything is cut
from it. `--reason` is required, for the same reason it is on `rework`.

`pdkit slice re-cut` takes no edge. It cuts the same graph again from the
slice branches, where review fixes land: the slices, their order, their pull
requests and the deviation the person approved stay as they were, and a
slice's files follow what its branch added or gave back, which the round that
did it decided with the person. Nothing the approval was about changes, so
nothing is approved again. A re-cut whose structure would change — a file
moving between slices, two branches changing one file — is refused there,
and is this edge's, through `/pd:slice`
([its contract](04-contracts/slice.md#pdslice-issue--the-part-no-reference-has)).
For the same reason it does not run in `sliced`: the graph there is a cut
nobody has approved yet, and the branches that exist were cut from the one
before it.

## A part of the issue landed, and the issue goes on

Upstream carries some issues over several pull requests that are not one
change set: an epic cut into parts, each triaged, planned and reviewed on its
own, and the issue closed by the last of them — which may not be ours. Neither
end the machine had fits a part. `merged` claims the issue is done and removes
its trees. `pdkit reset` forgets that the part ever landed, and the next part
starts from `new` as if nothing had.

`pdkit close <n> --part` is the third end, and the only way into
`part-merged`. It reads every pull request of the part merged, as `--finish`
does, then archives the part's record — the plan, the tasks, the cut, the pull
requests, the validation — under `archive/<n>/`, as a reset archives it. Two
things stay. The state record, because the issue's history is what says a
part landed; a copy goes into the archive with the rest. And the trees,
because the next part is worked in the same one.

On the move the record lets go of the landed part: its R-IDs move from `ids`
to `requirements.landed`, and its route, approvals and ownership are cleared.
The numbering goes on — the next part's first requirement is the one after the
last part's, since an R-ID means one thing forever — and `ids` holds only what
the next part traces, so its audit and its cut find no requirement of the
landed part without a task.

`part-merged` is not terminal: the rest of the issue is waiting on us.
`pdkit next` names `/pd:triage <n>` for the next part, whose record step takes
the edge to `triaged` with its route and reason, as from `answered`. When the
issue ends — by a pull request of ours or of somebody else's, or a maintainer
closing it — `pdkit close <n> --finish` moves it to `merged` with nothing of its
own on record, and removes the trees then. The journal keeps every entry, so a
deferral made on a landed part's pull request is still named at that close.

## The move to `abandoned` takes its reason

`abandoned` says the work was dropped, and nothing leaves it. It is entered
from `new` and `triaged`, where triage finds an issue not to be worked on;
from `pr-open` and `review-in-progress`, by the person, with a pull request
out; and from `answered`, when nobody answers. Each move takes `--reason`, as
a rework and a re-cut do: the line is all the history and the journal keep
of why the work was dropped, and `/pd:retro` reads it there. Every row above
named the move with one, and a move typed without it was accepted all the
same.

The rule holds the move, not the record. An issue abandoned before it keeps
its move as it was, and `/pd:retro` says no reason was recorded for it.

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
representation of nothing has happened here, and only triage leaves it: for
`triaged`, with the route it chose, or, with none chosen, for `answered` or
`abandoned`. None of the three starts the work halfway —
`answered` asks for a capture, and the reset moved the earlier ones out with
the rest — so the next cycle starts where a cycle starts. The contract is in
[section 4](04-contracts/reset.md).

## The machine names the next command, not only the next state

`pdkit state` has always been able to say where an issue may go next, and until
0.29 that was all it said: `next: implemented`. That is a **state**, and a state
name in the position where a next action belongs is one that gets typed.

Seven of the eight states in the chain are spelled like the command that reaches
them — `triaged`/`triage`, `planned`/`plan`, `validated`/`validate`,
`audited`/`audit`, `sliced`/`slice`, `preflight-green`/`preflight`,
`pr-open`/`pr`. The eighth is `implemented`, reached by `/pd:exec`. A session
finished a plan review, read `next: implemented`, applied the pattern that
holds seven times out of eight, and told the user to run a skill named after
the state — `implement`, under the `/pd:` namespace — which does not exist.

Nothing in the plugin had contradicted it. Every skill in the chain ended on a
`pdkit state --to` call and named nothing after it: the forward links did not
exist, so `/pd:plan` pointed at the plan's review, a command of its own then,
which pointed back at `/pd:plan`, and past that the chain simply stopped.

So `lib/state.js` carries `ADVANCES`, a state → skill table, and `nextStep()`
resolves it against the record — against the record rather than the state,
because one answer depends on the route: a `triaged` issue on the quickfix route
goes to `/pd:quickfix`, and the move to `planned` refuses it there. Another
depends on the last move: a `triaged` issue a move back brought back, its
route cleared — a rework, an escalation, a quickfix route cleared before any
code — goes to `/pd:triage` until triage has recorded a route again, and only
then where that route leads — a bug's diagnosis first among them
([rework](#the-rework-edge)). And some depend on the requirement set: a
`triaged` issue on a route that plans with no R-ID allocated goes to
`/pd:triage`, which allocates them, as the move to `planned` refuses it until
then; a plan with none, an adopted one, names `pdkit ids requirement` ahead of
any step of its review; and `answered` names, after the close, `/pd:plan` for
the product work over the R-IDs on record and `/pd:triage` otherwise
([approval](#the-approval-is-read-not-typed),
[answer](#the-answered-branch--an-issue-whose-deliverable-is-not-a-diff)).
Three places print
it: the transition, the record, and the summary the
`session-start` hook gives a session — on its first prompt, on a fork and after
a compaction, as an entry of the session's instructions that the model reads on
every request. The skills say it too, but the table is what is printed by the
command the model has just run, whether or not it read anything — the same
argument [section 6](06-hooks.md) makes for hooks.

Two states answer with a sentence rather than a command, and deliberately.
`sliced` and `planned`-after-review wait on an approval that is a person's to
give, and naming a skill there would name one that must not run yet. So does a
proposed amendment once its review is done, and a plan with no R-ID, whose
next step is the person's allocation.

And the next command is not always the next phase. Code changes in one place —
`/pd:exec`, or `/pd:quickfix` on its route — so while upstream's review of the
branch, on record, leaves something open, `validated` and `quickfix` name that
phase again rather than the audit or the preflight. From `pr-open` and
`review-in-progress`, a maintainer's posted run of upstream's review that
requested changes on the commit the pull request stands on names `/pd:pr-sync`
for it — from `pr-open` after a publish that stopped after its push (below).
Otherwise `pr-open` names `/pd:pr-status`, since the pull request waits
on its reviewer — unless a branch waits for `/pd:pr-sync`, a slice still stands
on the end of one whose pull request merged or closed, the codified e2e has not
run on the code a slice ships, or a slice with no pull request yet opens now
(all below) — and
`review-in-progress` names `/pd:pr-sync` with the pull request whose decisions
were kept last in the round under way — those kept since the move before the
round's own; with none kept in it, the line names a pull request whose branch
moved, or keeps the placeholder `<pr>`. The plan changes in one place too,
`/pd:plan`: from `planned` the line names the point its review resumes at — the
critic's round, the findings waiting for the person, the decisions to apply —
and, in every state an amendment's tasks run in, a proposed amendment comes
first, with the step its review is at or its approval.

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

And a round of fixes moves no state. Before the cut it runs with the issue
`validated` — an audit finding, an amendment's tasks — and a line read from
the state alone named `/pd:audit` after it, while the validation on record
described the code before the fix. So `validated` reads the latest finish of
the validation against where its branch stands, after an open review of the
branch, whose fix moves the tree again: `/pd:audit` while the branch is on the
tree the validation ran on, naming it; `/pd:validate` once the branch is on
another tree, naming both, or while no validation on record names a tree; and
`/pd:exec` once a validation of the tree the branch is on failed, since a
failure is a finding about the change, then `/pd:validate` again. Trees are
compared, as for a quickfix's preflight: a squash keeps the code the
application was built from. Where git cannot say where the branch stands, the
line still names `/pd:audit` and says the branch was not read: the move to
`audited` reads the tree in the issue's tree, and refuses another
([below](#a-validation-stands-for-the-tree-it-ran-on)).

And one phase pushes nothing. `/pd:resume` rebases each open pull request's
branch onto upstream and checks it again, and the rebased branch reaches its
pull request in `/pd:pr-sync`'s publish step, once `pdkit pr diff` has shown
the push. The issue stays `pr-open`, and a line read from the state alone
named the dashboard. So from `pr-open`, a local branch that no longer stands
where its pull request does names `/pd:pr-sync` with that pull request and
both commits: the branch's, and the pull request's as `prs.json` last recorded
it — the head `pdkit pr refresh` read from GitHub, or the commit
`pdkit publish` pushed since, whichever is later. Commits are compared, not
trees: a push changes what the pull request shows for a new commit on the same
tree too, a squash or a reworded message. A rebase is such a case, and so is a
branch behind its pull request — somebody else's push the clone has not
followed, for `/pd:pr-sync`'s refresh and its rebase; the same commit is not.
Of several, the first in the slice graph's merge order is named, and the
others after it. A maintainer's rejection on the head and a round under way
still come first: each is a round already, and its push carries the branch
with it. Where git cannot say where a branch stands, or no head of the pull
request is on record, the line names no round on a guess: it says which, on
`/pd:pr-status` or on the next slice's `/pd:pr` (below). A push made without
`pdkit publish` is on record once a refresh has read it.

And after the cut, code changes where neither the state nor the branch the
slices were cut from moves. A round of fixes lands on the slice's branch —
after `/pd:pr`'s review, in `/pd:pr-sync`, an amendment's tasks — and the
working branch stays at the cut. So in `slices-approved`, `preflight-green`
and `pr-open`, when a spec is codified, the line reads the series of it on
record against the slice that ships it: whether a tree some of its runs ran
on, enough of them green in a row, holds the slice's files — its own, those
of the slices it stands on, and whatever else its branch changes — as the
branch has them, or before the cut as the commit the slices are cut from has
them. It is the answer preflight's `e2e-stability` reads
([section 7](07-preflight.md)), so the step named and the push refused agree.
While no tree does, the line names `/pd:validate` with the slice, its branch,
and why: the files the latest series' tree holds otherwise, a tree that holds
them short of the runs wanted, or runs that name no tree. It comes after a
proposed amendment, a maintainer's rejection on the head, the round under
way — `review-in-progress` throughout — and the push of a rebase: each is
`/pd:pr-sync`'s, which runs the e2e at its own preflight step rather than
hand a round to `/pd:validate` and back. It comes before `/pd:pr` and the
dashboard. A spec no slice ships — one of upstream's, used to validate — asks
for nothing, nor does a slice whose pull request merged or closed. Where git
could compare no tree on record, nobody is sent to a phase on it, and the
line for `/pd:pr` says the series was not read.

And from `pr-open` the next step can be a slice's own, which no state says.
`/pd:pr` runs from there for the next slice, a session each, and moves no
state until its publish: the line named the dashboard while a slice waited to
be opened. Upstream merges slices one at a time, and a slice still standing
on the end of one that squash-merged waited for `/pd:resume`, one on the end
of a slice closed without merging for a new cut — `pr create` refused each,
naming that step, while the line named the dashboard. So `pr-open` reads each
slice of the graph as `pr create` would answer for it: `plannedBase` in
`lib/publishing.js`, the part of `pullRequestBase` that asks no one, on where
the slice stands as every consumer reads it (`standingOf`,
[`/pd:slice`](04-contracts/slice.md)), with what `prs.json` says merged or
closed. A slice still on the end of a merged slice, its pull request open or
not, names `/pd:resume`; one on the end of a closed slice, `/pd:slice`, a new
cut. So does one with no pull request yet stacked on a closed slice wherever
it stands: the cut approved stands it on work that will not land. With no
branch yet it was named `/pd:pr`, `slice materialize` cut it on the base
branch without that work, and `pr create` opened it there; now materialize
refuses to cut it, `pr create` refuses it cut on the base branch as on the
closed slice's end, and the line names the new cut. The first slice in merge
order with no pull request yet that opens now names `/pd:pr`, with what it
opens against. The skill for a slice on a settled slice's end is one table,
`ABOVE_SETTLED`, which the refusals name too, so the step named is the one the
refusal asks for, and `/pd:pr` is named only where `pr create` would open.
Where `pr create` asks upstream whether it has the branch a stacked slice
opens against, `pdkit next` reads the record instead and asks the network
nothing: every pull request opens from the fork, so unless `repo.fork` is
upstream itself the slice below's branch is the fork's, and a slice stacked on
one still open is not named — its reviewer is waited on, as before.

The order, where several compete. After a publish under way (below), a
maintainer's rejection on the head, the round under way and a push waiting
come first: each is a round on a pull request already open, and its push
carries the branch as it stands, as a round above a merged slice does. Then
`/pd:resume` before `/pd:slice`: it moves the one and stops on the other for
the person, and a new cut is read from branches that stand on today's
upstream. Then the series of the e2e, which
the move past a merge and a new cut would make due again; then the next
slice's `/pd:pr`; then the dashboard. Where a slice's standing could not be
told, `repo.fork` is not set, or a pull request is open on no slice of the
graph and so may be the one a slice seems to lack, the dashboard's line says
so rather than name a step on a guess, and so does every line `/pd:pr` gets —
the next slice's, and the series' when it is not read and the next slice
ships the spec — from one list. A graph of one slice reads none of it but a
publish under way (below): once its pull request is open, nothing is left to
open.

And `slices-approved` and `preflight-green` read the same, where `/pd:pr` is
the state's own step. A re-cut brings an issue from `pr-open` back through
`sliced` to `slices-approved` and keeps its pull requests, so after a slice
merged or closed, one stacked on it can still stand on its end there, or
stand nowhere yet above a closed one; `preflight-green`
is a publish that stopped partway, and publish from it opens whichever branch
is checked out. Publish refuses such a slice from either as from `pr-open`,
while the line, read from the state alone, named `/pd:pr`. So both name
`/pd:resume` for a slice still on a merged slice's end and `/pd:slice` for one
stacked on a closed slice, in `pr-open`'s order: `/pd:resume` before
`/pd:slice`, both before the series of the e2e and before `/pd:pr`. What does
not apply is left out. No round on an open pull request is read:
`/pd:pr-sync` runs from `pr-open` and `review-in-progress` alone, and a round
waiting is named once the next publish has brought the issue back to
`pr-open`. Nor is the next slice looked for: `/pd:pr` stays the state's own
line, so an approved graph with nothing settled reads as before. Where a
slice's standing could not be told, `/pd:pr`'s line says so.

And a publish can stop between its push and its pull request: `pdkit publish`
when GitHub refuses the pull request, or a person who typed its commands one
at a time. The branch is on the fork as pushed, and the issue is
`preflight-green`, or `pr-open` once another publish has ended; no state says
it, and the token stops saying it once its TTL ends it, or sooner, when a
session starts in the issue's tree and revokes it. The journal keeps it. The
gate journals each use of a push token as it
spends it, so a token whose push was let through, and whose pull request was
not — on that token or a later one — reads half spent there, in any session
(`halfSpent` in `lib/gate.js`). A slice with no pull request on record whose
branch's token is half spent, and which `pr create` would open, names
`/pd:pr` with the slice, its branch, when the push was let through and what it
opens against. So does every issue with one branch to open — a graph of one
slice, `slice #1's publish is under way`, or none, as on the quickfix route,
`its publish is under way` — whose branch has no pull request on record; with
no graph, a pull request on record whose branch is not keeps the line from
naming one. Nothing was read there before: the line was the state's bare
`/pd:pr`, and `/pd:pr` started over, the squash of its step 2 moving the
branch the fork holds as pushed. `publish` earns `preflight-green` before its
token, so that is the state a stop leaves such an issue in — on the quickfix
route as well, which stays `quickfix` until then and has pushed nothing while
it is. Whether the push reached the fork is not read, since the spend
comes before git runs; the publish is the step to finish either way. In
`slices-approved`, `preflight-green` and `pr-open` it comes before everything
but a proposed amendment, which moves no branch. Where it opens a pull
request, `pdkit publish` pushes without a lease, so a branch that moved after
its push is one no command of pdkit can push: `/pd:resume`'s rebase moves
every slice's branch, a new cut moves them too, from `pr-open` a round's
cascade restacks a slice stacked on the one it fixes, and on a single branch
`/pd:pr`'s squash moves it; before this, `preflight-green` named `/pd:resume`
first, and `pr-open` a round. Once its
pull request is open, the slice takes those steps as any open slice does,
through `/pd:pr-sync`'s leased push. A slice whose slice below settled after its push
is refused by `pr create` where it stands, and is named among the slices on a
settled end, as the refusal names it. Above a merged one that is `/pd:resume`,
whose move past the merge is what lets it open, and which pushes nothing;
`/pd:resume` stops over a publish under way only while `pdkit next` names
`/pd:pr` for it, so the two never send each other back. The line then names
`/pd:pr` for the publish under way, and the fork still holds the push from
before the move, which `publish`'s plain push cannot replace. No command of
pdkit pushes such a branch: `publish`'s refusal names the hand path the
skills give — `pdkit gate open`, a push leased on the commit the stopped push
sent, as git's record of the push and the fork both say, and `pr create` —
and the gate lets that lease through with a token, and only with the whole
commit id. `review-in-progress` reads none of it: the round under way comes
first by its state.

These facts live outside the record; `lib/next-context.js` gathers them —
where a branch stands, from git; what a push token spent, from the journal;
nothing from the network — and `nextStep()` stays a function of what it is
handed. Every place that prints the step reads
them through it alone, so they name one step: `pdkit next` and `pdkit state`
from the directory they run in, the `session-start` summary from the
session's, with a task running as between phases. The summary used to gather
some of them itself, and named the
dashboard where `pdkit next` named a review round, or a phase where it named
an amendment's review. A fact that will not read — a `prs.json` that is not
JSON — fails `pdkit next`; the summary, which a session must not lose, names
the step from the state alone and says what it did not read.

## The approval is read, not typed

`plan-approved` is what exec runs on and what the pull requests trace, and the
move to it read nothing. A plan `pdkit plan check` refuses could be approved,
and the requirement set was frozen only by the `&&` in the approval line,
`pdkit ids freeze <n> && pdkit state <n> --to plan-approved`.

The move now reads the record and `plan.md` at the moment it is made, and
refuses an empty requirement set, then a plan the checks refuse, then an open
set. `pdkit ids freeze`, first in that line, refuses the first two in the same
order: a set frozen on a plan that cannot be approved could not take the
requirement its fix may need, and nothing unfreezes it short of a rework.
Both read one answer, `lib/plan-approval.js`.

An empty set is refused wherever a plan meets its R-IDs. A record on a route
that plans could reach `planned` with none — a move to `triaged` typed with a
route, a move back from a plan that had none, an answer triage found itself,
an adoption — and its plan was approved over it: `pdkit plan check` read an
empty set as no record and skipped its cross-check, and `pdkit ids freeze`
froze nothing. The plan traced to nothing, and so did everything that reads
the set after the approval: the audit's trace, the pull request's table of
requirements, validation's `--requirement`. Now `plan check` says so, on one
line; the freeze refuses it, for every caller, since a set frozen empty could
take no R-ID after it; and the approval refuses it before the plan is read,
naming `pdkit ids requirement`, since the plan's checks would have called for
the plan to be redone when what it lacks is the allocation. A record with no
route counts as standard, the route the move to `planned` records for it; the
quickfix route, which allocates none and is never planned, is untouched.

The refusal comes before the plan is written wherever an edge leads to it: the
move to `planned` waits for an R-ID, from `triaged` and from `answered`, and
`pdkit next` names `/pd:triage`, which allocates them. Adoption takes no edge,
and an adopted plan is held at its approval like any other — the set is not
history from before the adoption, and the plan traces it from then on — and
its R-IDs are the requirements it already lists, allocated by the person.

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

## A validation stands for the tree it ran on

`/pd:validate` drives the built application, and its evidence describes the
code the application was built from. Before the cut, every change after it is
made with the issue still `validated`: a round of fixes for what the audit
found, an amendment's tasks. Nothing tied the validation to the code it
validated, and nothing asked for the application to be driven again — on one
issue more than a dozen amendments and dozens of tasks ran after its
validation, and the code that shipped was never validated.

So `pdkit validate finish` keeps each finish in `validation.json`: its outcome,
the commit the issue's tree stands on, that commit's tree and the branch —
read by the command where the issue's work is, never typed — the steps that
failed, and those attached since the finish before. The tree is what the
validation stands for: a squash or a reworded message makes a new commit of
the same code, and a fix makes another tree. A failed finish is kept too,
since from `validated` it is a finding the audit cannot go on with.

From `validated`, `finish` records the run on the new tree and moves nothing:
`validated -> validated` is no edge, and the new finish is the whole of what
changed. So it does from every state after it up to review
(`REVALIDATE_ELIGIBLE`): after the cut the validation runs again on a slice's
branch, there is no edge back to `validated`, and `finish` attempted that
move all the same and printed its refusal, as though the finish had gone
wrong. Now it says the issue stays where it is. `/pd:validate` runs from
`validated` when `pdkit next` names it — the branch moved off the validated
tree, or no finish names one — and which steps it drives again is the skill's
to say: every step whose scenario the change touched. After the cut it runs
when the slice that ships the codified spec has files no series ran on
([above](#the-machine-names-the-next-command-not-only-the-next-state)), and
what it runs is the e2e and its series on that slice's branch, and a step
only where the change touched a scenario the e2e does not drive: a build and
a few runs of one spec, not the application driven again. Which earlier steps
still describe the code is a judgment, and the record keeps the facts it
rests on: the steps each finish attached, and those it carried over from
another tree, each with the tree it was measured on.

What a finish must have measured on its tree is not a judgment. Run again with
nothing driven or run, `finish` recorded the new tree all the same, and the
move to `audited` read that finish as a validation of code nobody had run. So
each step `pdkit validate attach` records, each `pdkit validate run` and each
run of `pdkit e2e stability` keeps the commit and the tree the issue's tree
stood on, read by the command, and a finish that would stand — a pass, or
unverified — asks for what ran on its own tree. With a spec codified that the
tree holds, a green `pdkit validate run` of it there, which is the step PASS
rests on, and `validation.e2e_stability_runs` runs of it green in a row there,
since a flake is a property of the test and the code together; from
`implemented` too, so a spec is committed before its runs. With none, from
`validated` or a state after it, a step attached there with an artefact or a
run. Short of that it
refuses before keeping anything, and names what to run. A failed outcome asks
for nothing more — it is a finding, kept as one — and a step that failed is
set aside only for one attached after it, its re-run, so a failure is measured
again before it stops counting.

The move to `audited` is refused unless the latest finish ran on the tree the
issue's tree stands on — `pdkit state` resolves it, as it resolves the commit
the review's rule reads — and did not fail; a caller that passes none, a
fixture walking the machine, is held to the finish on record. A validation
whose record names no tree — one finished before finishes kept theirs, or
never finished, as an issue moved to `validated` by hand — stands for none,
the way an `audit.md` that names no commit stands for none. The rule comes
after the review's: an open finding is fixed in `/pd:exec`, which moves the
tree again, and a validation run before that fix would be run twice.

What the rule claims is narrow: the latest validation was finished on this
tree, with the codified e2e green on it — or, from `validated` with none, a
step attached on it. That the build the application and the e2e ran from was
made from it, that the working tree held no change nobody committed when a
step or a run was recorded, and that the steps carried over from an earlier
tree still describe the code, are not things a record can show. `pdkit
validate launch` records no tree for that reason: without `--build` it starts
whatever build the tree holds, and the codified e2e, which a finish asks for,
starts the application from that build itself, without the launch.

## The hard rule

**`pdkit gate` lets `git push` and `gh pr create` through only from
`preflight-green`, and only for a branch present in the approved graph.**
Everything else is denied at the hook, not at the prompt.

**And `preflight-green` is earned rather than asserted** — which it was not, for
the first twenty-nine versions of this document. The gate checked the state
faithfully; nothing checked that the state was true. `slices-approved ->
preflight-green` is a legal move, so the entire chain of gates could be replaced
by typing the name of its outcome. Found when a session did exactly that after
a slice graph landed, opened a token and pushed.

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
