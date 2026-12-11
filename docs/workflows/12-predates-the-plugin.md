# 12. Work that predates the plugin

[Workflows](README.md) › Part III — Living with an open pull request · [Sessions and models](#sessions-and-models)

A branch and a pull request exist, and `state.json` says `new`. Walking it through
the whole chain so the record "agrees" would mean writing a plan nobody planned and
freezing requirements nobody stated.

```
pdkit issue adopt 12345 --pr 12346 --branch DESKTOP-12345/… --reason "open two months, predates the plugin"
```

Adoption records what exists — state, route, PR number — marks the record `adopted`
with the reason, and stops. The artefacts of the states it never passed stay
missing, and `adopted` explains why: an issue with no plan because nobody wrote one
and an issue whose plan was lost are different things. Only from `new`: overwriting
a live record would erase the one history that cannot be rebuilt.

Adopted before its plan was approved, the work still plans over R-IDs: the set
is not history from before the adoption, and the plan traces it from then on.
Adopted at `triaged`, `pdkit next 12345` names `/pd:triage 12345`, which
allocates them; adopted at `planned`, it names `pdkit ids requirement 12345`,
once for each requirement the plan lists, and the approval refuses an empty set
until then.

## Sessions and models

Where each step runs and on which model — the columns are explained in
[Which session, which model](reference/sessions.md#which-session-which-model).

What you type, session by session — `/clear` starts the next one:

```
pdkit issue adopt 12345 --pr 12346 --branch … --reason "…"     no model: a terminal

/clear
/pd:pr-sync 12346                   the first round adds upstream's review of the whole PR
```

| Step | Session | Default model | Subagents |
|---|---|---|---|
| `pdkit issue adopt …` | **terminal**, or a `/pd:resume` session in the existing tree | — | — |
| next: `/pd:pr-sync 12346` | **new** · the existing tree | `opus#high` | first round: `pd-upstream-review` · `opus#high` on the local tree, then `pd-implementer` · `sonnet#high` for every fix and `pd-thread-resolver` · `sonnet#high` for the replies; `pd-upstream-review` again before the push |

---

**The design** — [`/pd:resume`](../specification/04-contracts/resume.md)

← [11a · Upstream asks you to join open pull requests](11a-join-open-prs.md) · [Contents](README.md) · [13 · Reviewing someone else's pull request](13-reviewing-others-pr.md) →
