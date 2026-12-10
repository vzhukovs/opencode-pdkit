# 2. A one-line fix

[Workflows](README.md) › Part I — Choosing and starting work · [Sessions and models](#sessions-and-models)

```
/pd:triage 12908      → route: quickfix, on your yes
/pd:quickfix 12908    → the fix, and upstream's review of it until nothing blocks
/pd:preflight 12908   → every check, the scripts once for this tree
/pd:pr 12908          → upstream's review of the PR, then the PR [you confirm push]
```

Planning is skipped on purpose. If the diff fits in one sentence, a plan is
overhead — and the threshold in config is a defense against ceremony, not an
optimization.

Small does not mean held to less. The fix is written to upstream's review rules,
read from `upstream/main`, and `/pd:quickfix` runs upstream's own review skill
on it — the one a maintainer runs on every pull request — and fixes what it
rejects before it ends. `/pd:pr` runs it again on the pull request, title and
body included, and changes no code: a finding in the code sends the issue back
to `/pd:quickfix`.

Preflight runs in full once, in `/pd:preflight`, on its own model, a cheap one
by default: `/pd:quickfix` runs only the grep of upstream's rules before its
review, and `/pd:pr`'s preflight, after its squash, takes the pass of `tests`,
`lint`, `typecheck` and `schemas` on the same tree rather than running their
scripts again. `/pd:preflight` moves no state — the issue stays `quickfix`
until `/pd:pr` publishes — so `pdkit next 12908` reads its run:
`/pd:preflight` until a full run found nothing that blocks on the tree the
branch stands on, then `/pd:pr`, naming the commit that run checked.

If the fix outgrows the thresholds, `pdkit issue escalate 12908` sends it back to
triage. That ordering is not bureaucracy: requirements derived from a diff you
have already written describe what you built rather than what was needed. So
`pdkit next 12908` names `/pd:triage 12908`, not `/pd:plan`: the quickfix route
allocated no R-IDs, and triage alone allocates them. It runs again in a new
session, reads the fix on the branch as evidence rather than as the answer,
derives the requirements from the issue, and asks you for the route again; the
route you choose decides what comes after it.

Escalate runs from `quickfix`, before the pull request is open. Once the pull
request is open — a review round's fixes can outgrow the thresholds too —
escalate refuses, and names the way back from there:
`pdkit issue rework 12908 --reason "…"`.

## Sessions and models

Where each step runs and on which model — the columns are explained in
[Which session, which model](reference/sessions.md#which-session-which-model).

What you type, session by session — `/clear` starts the next one:

```
/pd:triage 12908                    route: quickfix

/clear
/pd:quickfix 12908

/clear
/pd:preflight 12908

/clear
/pd:pr 12908
```

| Step | Session | Default model | Subagents |
|---|---|---|---|
| `/pd:triage 12908` | **new** · main checkout | `sol#high` | `pd-scout` · `sonnet#high` |
| `/pd:quickfix 12908` | **new** · the checkout that will carry the branch: `pdkit branch create` checks it out there | `sonnet#high` | `pd-upstream-review` · `opus#high` |
| `/pd:preflight 12908` | **new** · the same checkout | `flash#low` | — |
| `/pd:pr 12908` | **new** · the same checkout | `sonnet#medium` | `pd-upstream-review` · `opus#high` |
| `pdkit issue escalate 12908`, if it outgrows the thresholds | **terminal** | — | — |
| `/pd:triage 12908`, again after an escalation | **new** · main checkout | `sol#high` | `pd-scout` · `sonnet#high` |

---

**The design** — [`/pd:triage`](../specification/04-contracts/triage.md)

← [1 · A bug fix](01-bug-fix.md) · [Contents](README.md) · [3 · A feature, cut into several pull requests](03-feature-in-several-prs.md) →
