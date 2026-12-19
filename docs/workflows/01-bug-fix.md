# 1. A bug fix

[Workflows](README.md) › Part I — Choosing and starting work · [Sessions and models](#sessions-and-models)

```
/pd:triage 12345      → questions in rounds; the route and
                        requirements you agree                   [you confirm]
/pd:diagnose 12345    → the bug reproduced on the base: a loop pdkit
                        counts, minimized, the cause found       [you rank the hypotheses]
/pd:plan 12345        → the design in rounds, the plan, its critic's
                        rounds; each finding yours to decide     [you approve]
/pd:exec 12345        → implementation, one task per worker, red before
                        green, receipts; the branch read on two axes —
                        upstream's review and the plan's auditor; each
                        auditor finding yours to decide          [you decide]
/pd:validate 12345    → evidence from the running application
/pd:audit 12345       → what moved since, read again; reports only
/pd:slice 12345       → usually one slice                        [you approve]
/pd:pr 12345          → branch, preflight, PR body, upstream's
                        review, PR                               [you confirm push]
```

**Each line is its own session.** Close the session when a phase ends and open a
new one for the next; `pdkit next 12345` prints what to run. This is not a
preference about tidiness — see [one session per phase](reference/sessions.md)
for what carrying one session through the whole list costs.

**The code is written in the issue's own tree.** `/pd:exec` starts by creating
`DESKTOP-12345` with `pdkit worktree create --issue 12345 --slug <slug>` and
moving the session there. The main checkout stays on the base branch as the
template trees are made from, and `pdkit task start` refuses to run a task in
it.

**The bar is upstream's own review, and the code changes in one place.**
podman-desktop's maintainers run the review skill they keep in the repository,
`review-podman-desktop`, on every pull request. The plan and the code are
written to its rules, read from `upstream/main`; `/pd:exec` ends by running it
on the whole branch, with `pd-auditor` beside it holding the same commit to
the plan, and fixing what they find — what the auditor found, once you have
decided it. `/pd:audit` and `/pd:pr` read again what moved and report: a
finding in the code sends the work back to `/pd:exec` for a round of fixes, and
`pdkit next 12345` says so. Before the cut, `/pd:validate` runs again on the
fixed code before the audit: a validation stands for the tree it ran on.
`/pd:pr` fixes only what it writes — the title, the body, the commit messages.

**Starting with what you already know.** The first line is the command;
everything after it in the same message is kept verbatim as prior context:

```
/pd:triage 12345
Fourth pass of the pattern from #18831 — containers (#18889) and networks
(#19048) are in. Repeat the #19048 approach: convert in the store fetcher,
not in the consumers. Trap: EventStore.performUpdate has no catch, so a
throwing converter drops the whole update rather than one screen.
```

That reaches `## Prior context` in `issue.md` and stays there. Said in a chat
message instead, it would be gone by the time `/pd:plan` runs in a new session
— and a requirement drawn from it is tagged `[operator]`, so later readers can
tell what the issue asked for from what you brought to it. A tool that starts
the triage for you puts what it gathered under a line `--- from <tool> ---`.
That part is kept as well, but you did not type it, so what is drawn from it
comes to you as a question instead of being recorded as your own word.

**Then triage asks.** What the issue and the code leave open — how to read the
issue, what is in scope, whether upstream should be asked before any code, the
route — comes to you in rounds: every question that can be asked now, at once,
each with the answer triage recommends first, so that taking it is a yes. Facts
it looks up itself and never asks you for; a fact only the reporter has becomes
a draft comment. Questions of how to build the change are left for
`/pd:plan`. When nothing is left open, triage shows you the record as it will
be written, and writes it only on your yes. What you decided is under
`## Decisions`, and `/pd:plan` does not ask it again.

**Then the bug is reproduced, before anyone plans its fix.** A plan designed
from the scouts' map is designed around a cause nobody has seen, and in the
plugin's own record most of the bugs planned that way had the plan rebuilt once
the cause was measured. `/pd:diagnose` creates a throwaway tree,
`repro-DESKTOP-12345`, on the base, and `pd-diagnostician` builds a loop there:
one command that goes red on the reporter's exact symptom. pdkit runs it and
counts — `pdkit diagnosis run`, a run red when it exits non-zero and its output
carries the symptom, k of N — so the reproduction is a run pdkit saw, not a
sentence. The scenario is cut down until every part of it is load-bearing; the
diagnostician drafts three to five hypotheses, each with the change that would
make the bug disappear, and you rank them, rule one out or add one, in a single
round, before any is tested. They are tested one variable at a time, the logs
tagged `[DEBUG-xxxx]` and left in the throwaway tree, until one is confirmed at
`file:line`; the last answer is whether a test can hold the fix at a correct
seam. Nothing is fixed here. `diagnosis.md` is what `/pd:plan` reads as fact,
and `pdkit state 12345 --to planned` refuses a bug with no diagnosis on record —
reproduced, not reproduced, a cause outside the repository, or your waiver,
`pdkit diagnosis waive --issue 12345 --reason "<why>"`.

A bug that cannot be reproduced here — another platform, hardware, the
reporter's data — ends in a draft comment to the reporter, "What we've
established so far" and "What we still need from you", for you to post in your
own words, and the plan carries the cause as a hypothesis, which the pull
request says. A cause outside the repository ends in an answer rather than a
plan ([6 · An issue that ends in an answer](06-ends-in-an-answer.md)).

**Then the plan asks how.** `/pd:plan` sends its scouts, then puts to you, in
the same rounds, what they leave open about how to build the change: where the
logic lives, what is reused, the seams the change is tested at, and how it is
cut into pull requests. It writes the tasks once you confirm the design read
back. A critic reviews the plan in a context of its own, on another model, and
each finding comes to you as a question with the critic's fix recommended; a
finding that is a fact — does this command pass on main, does this event fire
in a packaged build — is looked up before it reaches you. What you accept is
applied in the same session, and the approval is a command you run.

## Sessions and models

Where each step runs and on which model — the columns are explained in
[Which session, which model](reference/sessions.md#which-session-which-model).

What you type, session by session — `/clear` starts the next one:

```
cd <fork> && opencode               the fork, on main

/pd:triage 12345

/clear
/pd:diagnose 12345                  pd-diagnostician works in repro-DESKTOP-12345

/clear
/pd:plan 12345                      the critic runs inside it
pdkit ids freeze 12345              your approval
pdkit state 12345 --to plan-approved

/clear
/pd:exec 12345                      moves the session into DESKTOP-12345

/clear
/pd:validate 12345

/clear
/pd:audit 12345                     pd-auditor is sol#high on its own

/clear
/pd:slice 12345
pdkit state 12345 --to slices-approved   your approval

/clear
/pd:pr 12345                        one session per slice; preflight is its step
```

| Step | Session | Default model | Subagents |
|---|---|---|---|
| `/pd:triage 12345` | **new** · main checkout | `sol#high` | `pd-scout` · `sonnet#high` |
| `/pd:diagnose 12345` | **new** · main checkout; the work happens in `repro-DESKTOP-12345` | `sol#high` | `pd-diagnostician` · `opus#high`, a phase at a time: the loop, the minimized repro, the hypotheses, their tests, the seam |
| `/pd:plan 12345` | **new** · main checkout | `astra#xhigh` | `pd-scout` · `sonnet#high`; `pd-plan-critic` · `opus#xhigh`, for each round of the plan's review |
| approve: `pdkit ids freeze`, `pdkit state --to plan-approved` | the plan session, or **terminal** | — | — |
| `/pd:exec 12345` | **new** · main checkout, then the skill moves it into `DESKTOP-12345` | `sonnet#high` | `pd-implementer` · `sonnet#high`, one per task and one per finding to fix; `pd-upstream-review` · `opus#high` and `pd-auditor` · `sol#high`, dispatched together, for the review of the branch on its two axes |
| `/pd:validate 12345` | **new** · issue tree | `terra#medium` | `pd-validator` · `terra#medium` |
| `/pd:audit 12345` | **new** · issue tree | `opus#high` | `pd-auditor` · `sol#high` and `pd-upstream-review` · `opus#high`, each when the branch moved since `/pd:exec` read it |
| `/pd:slice 12345` | **new** · issue tree | `opus#high` | `pd-slicer` · `opus#high` |
| approve: `pdkit state --to slices-approved` | the slice session, or **terminal** | — | — |
| `/pd:pr 12345` | **new** · issue tree, one per slice; it runs preflight on the slice's branch it cuts | `sonnet#medium` | `pd-upstream-review` · `opus#high`, for the review of the pull request |

No model to type on this path. Each command switches the session to its own —
`astra#xhigh` for the plan, `sonnet#high` for `/pd:exec`, and so on down the
table — before its instructions reach the model, and the session keeps it
until the next command, whatever it was on before: the planning model does not
carry over into the implementation.

---

**The design** — [`/pd:diagnose`](../specification/04-contracts/diagnose.md), [`/pd:plan`](../specification/04-contracts/plan.md), [the critic's round](../specification/04-contracts/plan-review.md)

← [0 · Picking what to work on](00-picking-what-to-work-on.md) · [Contents](README.md) · [2 · A one-line fix](02-one-line-fix.md) →
