# 6. An issue that ends in an answer

[Workflows](README.md) › Part II — Proving it works · [Sessions and models](#sessions-and-models)

The bug is real and reproduces, and the cause is not in this repository — a
version skew between a client and the machine it drives, a host setting, a
dependency. There is nothing to change here, and there is still work: a
reproduction, a command that separates this problem from its look-alikes, and a
workaround.

```
/pd:validate 12345    → attach the reproduction as evidence
pdkit findings new --issue 12345
pdkit state 12345 --to answered
```

**Most often a diagnosis finds it.** A bug triaged on a route that plans goes
to `/pd:diagnose` first, and when the loop puts the cause outside this
repository, its `out-of-repo` outcome asks whether you publish an answer
instead of planning a change, and on your yes goes on to the steps above in the
same session: the loop is the reproduction, and the detector separates this
problem from its look-alikes.

**Entry is guarded by a capture.** `answered` is refused while nothing is
attached, and for a specific reason: a workaround nobody ran is a suggestion, and
a suggestion posted in the voice of a finding costs the reporter their evening.

`findings.md` asks for two things that are easy to skip — a detector command, and
what would have kept this from reaching a user. An environmental cause is a reason
not to change this repository; it is not a reason for the repository to say
nothing.

**Publishing is a human action.** `gh issue comment` is denied by the hook from
every state, with no way to open a gate for it.

**`answered` is not the end.** At the moment the findings are posted you are
waiting on the reporter, and three things happen: they confirm, and the issue goes
to `resolved`; nobody replies, and you move it to `abandoned` with the reason,
`pdkit state 12345 --to abandoned --reason "…"`; or the answer turns
out to imply product work. That work is new scope, and `/pd:triage 12345`
settles its requirements and route with you and takes the issue back to
`triaged` — or, when a triage before the answer allocated R-IDs, it goes
straight back to `planned` through `/pd:plan 12345`. `pdkit next 12345` names
which, and `pdkit state 12345 --to planned` refuses an issue with none.

```
pdkit close --issue 12345 --finish --confirmed "@reporter, 2026-08-09"
```

`--confirmed` is required and takes a fact about them, not a verdict about us:
deciding on our own that somebody else's problem went away is not ours to decide.

## Sessions and models

Where each step runs and on which model — the columns are explained in
[Which session, which model](reference/sessions.md#which-session-which-model).

What you type, session by session — `/clear` starts the next one:

```
/clear
/pd:validate 12345                  the reproduction, attached as evidence
pdkit findings new --issue 12345
pdkit state 12345 --to answered

… the reporter answers …

pdkit close --issue 12345 --finish --confirmed "@reporter, 2026-08-09"
```

| Step | Session | Default model | Subagents |
|---|---|---|---|
| `/pd:validate 12345` | **new** · the checkout the reproduction is built in | `terra#medium` | `pd-validator` · `terra#medium` |
| `pdkit findings new`, `pdkit state --to answered` | **terminal**, or the validate session | — | — |
| `pdkit close … --confirmed`, when the reporter answers | **terminal** | — | — |

---

**The design** — [1 · The `answered` branch](../specification/01-domain-model.md#the-answered-branch--an-issue-whose-deliverable-is-not-a-diff), [architecture · The lifecycle](../architecture/03-lifecycle.md)

← [5 · Work that was already tried and reverted](05-tried-and-reverted.md) · [Contents](README.md) · [7 · A pull request that has gone stale](07-stale-pr.md) →
