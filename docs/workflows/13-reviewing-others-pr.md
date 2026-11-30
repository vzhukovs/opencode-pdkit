# 13. Reviewing someone else's pull request

[Workflows](README.md) › Part III — Living with an open pull request · [Sessions and models](#sessions-and-models)

```
/pd:review-pr 2903
```

Outside the issue lifecycle entirely. Nothing moves a state machine, and nothing is
published — the report lands in `$PDKIT_HOME/reviews/2903.md`, and posting it is a
human action in your own words.

```
pdkit review fetch 2903 --json      files by layer, public API, schemas, SPDX,
                                    the linked issue, the threads reviewers
                                    already opened, CI status, and where
                                    upstream's review skill is kept
pdkit review render 2903 --report review.md [--reveal]
```

The diff is read locally, from `refs/pull/2903/head` against where that pull request
branched. Against the tip of `main` it would carry every commit that landed since,
and the review would ask the author about work they never did.

Then the review, and it is upstream's own: `pd-upstream-review` runs
`review-podman-desktop`, the skill podman-desktop's maintainers keep in the
repository and run on every pull request, exactly as it is written — read from
`upstream/main`, its procedure, its rules, its verdict table and what it calls
blocking in practice. Every finding is labeled `issue:`, `nit:` or `question:`.
It judges **without** the threads already on the pull request, as the procedure
says, so the review is a second opinion and not an echo, and marks a finding a
reviewer already raised `(already raised)` only after the judgment.

Nothing of the plugin's is added to it and nothing is taken out. If `review
fetch` cannot find the skill on `upstream/main`, the command stops there and
says how to fetch it: a review written without it is not upstream's.

## What comes out

`reviews/2903.md`, rendered from `templates/review-report.md`: the verdict and the
counts read out of the review, the commit it read and the version of the skill,
then the review itself, in the comment format the skill writes:

```markdown
# Review: PR #2903 — <title>

Verdict: ❌ Rejected — 2 blockers
Counts: Blockers 2 · Nits 1 · Questions 1 · Files reviewed 4/4
Reviewed: commit abc1234 · review-podman-desktop at upstream/main, tree …

## The review

## Review: ❌ Rejected — 2 blockers
Reviewed commit `abc1234` · Blockers 2 · Nits 1 · Questions 1 · Files reviewed 4/4
### Blockers (must fix before approval)
### Nits (optional)
### Questions
### Scope check
### Not verified (needs a human)
```

A review whose counts disagree with its own bullets is refused rather than
written: ask for the review again instead of editing it. Its `Not verified`
section is what a human still has to check — platform validation, UX approval,
running the app.

`--reveal` opens the finished report in your file manager; where there is no
desktop it says so and carries on.

## Two rules, both from experience

**The verdict is the skill's.** The review used to be the plugin's own, four
axes and a synthesis, and it was a second reviewer beside the one a maintainer
runs: the two disagreed. So this command neither softens nor hardens a finding,
nor adds one of its own. If the review looks wrong, say so on the pull request,
in your own words.

And **commit scope is never mentioned** by `pdkit review fetch`: upstream does
not require it, it is our own discipline, and spending an author's attention on
a rule their project does not have is how a review loses the standing to raise
the ones it does.

## Sessions and models

Where each step runs and on which model — the columns are explained in
[Which session, which model](reference/sessions.md#which-session-which-model).

What you type, session by session — `/clear` starts the next one:

```
/clear
/pd:review-pr 2903                  upstream's review runs on a model of its own
```

| Step | Session | Default model | Subagents |
|---|---|---|---|
| `/pd:review-pr 2903` | **new** · main checkout | `opus#high` | `pd-upstream-review` · `opus#high` |
| posting the review | GitHub, by hand | — | — |

One session per pull request reviewed. The `pdkit review …` lines above are
what the skill runs.

---

**The design** — [`/pd:review-pr`](../specification/04-contracts/review-pr.md)

← [12 · Work that predates the plugin](12-predates-the-plugin.md) · [Contents](README.md) · [14 · Two issues at once](14-two-issues.md) →
