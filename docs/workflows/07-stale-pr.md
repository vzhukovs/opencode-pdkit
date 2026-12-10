# 7. A pull request that has gone stale

[Workflows](README.md) › Part III — Living with an open pull request · [Sessions and models](#sessions-and-models)

```
/pd:pr-status                        → what is open, what is blocked, how idle
/pd:pr-sync 17577                    → a decision per item, fixes, the diff, replies
```

`pr-sync` stops three times, and the first is before any code changes: a table
with every open item — thread, review body or comment — and then a question
per row, in the reviewer's words, with the decision the plugin recommends
first. Rows marked ⚠ are yours to decide with nothing recommended unless
something on record settles them: the reviewer offered alternatives, the fix
would touch or create a file outside the slice, or the plan changes. Then the
push, shown as `pdkit pr diff` first; then the replies, all drafts in full,
asked apart from the push.

The table also carries **our own findings**, as `self (§n)` rows below the
reviewers' ones. They come from `pdkit preflight <n> --only maintainer-rules`,
run against the whole pull request because upstream's review reads all of it,
and from upstream's own review skill, which reads the commit, the title and the
body before every push, as in `/pd:pr`. On the first round of an **adopted**
issue it also runs before the table, on the local tree. A `self` row is fixed in
its own commit and gets no reply.

**A maintainer's run of upstream's review is a review like any other.** When a
maintainer runs the skill and posts what it says — a comment that opens with
`agent review:`, usually as a review that requests changes — `pdkit pr refresh`
reads the verdict and the commit it was about into the record, and each of its
`issue:` findings is a row with that maintainer as its source. While a Rejected
verdict stands on the head, `pdkit next` names `/pd:pr-sync`. And every finding
of CodeRabbit is a row too, collapsed or not: upstream's rules reject a pull
request that asks for a human review with one left unanswered, so `pdkit pr
threads` marks it `answer owed` until a person replies.

What the dashboard tells you, and what it deliberately does not:

```
pdkit pr list                        every row, and how old its reading is
pdkit pr refresh 17577               read GitHub into prs.json
pdkit pr ci 17577                    the CI verdict, plus the failure text
pdkit pr threads 17577               bots collapsed, threads and the files a
                                     review cites mapped to slices
pdkit pr diff 17577                  what a push would change, against the
                                     pull request's head on GitHub
```

**`pr list` is local, and every row says when it was last read** — `read:3d`, with
`←` past six hours. A sweep of ten pull requests was measured at 32 GraphQL points
and 37 seconds, so nobody refreshes everything before every glance; that makes an
old row the normal case, and a verdict from three days ago used to print exactly
like one from a second ago. Refreshing by "what looks recently touched" does not
work either: CI finishing does not move a pull request's `updatedAt` — measured,
eight of eight.

**A red job has two possible meanings and they are measured apart.** `fail` is red
here and green on other people's open pull requests. `inconclusive` is the same
job red on theirs too — a warning, not a block, because refusing to proceed over
something the change did not do teaches people to work around the gate. `flake` is
the same job answering twice on one commit. A `pending` job prints its age: a check
stuck IN_PROGRESS since June is a finding about the pull request, not about CI.

**And for the jobs that are yours, the log comes with the verdict.** The window is
anchored on the runner's `##[error]`, so what precedes it is the output that led
there — measured because a plain tail showed credential cleanup and no failure.
The other verdicts do not fetch one: `inconclusive` describes someone else's
problem and `flake` is already the finding. `--no-logs` for the sweep.

**Threads are not the whole of the feedback.** Review submissions and top-level
comments come back too, and on a stale PR that is usually where the blocking
comment is. Bots are collapsed to one line with a link — never dropped, and an
escalation word expands one back.

Publishing takes two tokens, because they are two different acts of consent:

```
pdkit gate open --issue 17221 --branch <b>              push, per branch, spent on use
pdkit gate open --issue 17221 --pr 17577 --kind reply   replies, per PR, covers the batch
```

## The three stops

```
/pd:pr-sync <pr>
  ├─ the hook moves the session into DESKTOP-<n>
  ├─ pdkit pr refresh, pdkit pr threads
  │
  ❶ the table, then a question per row           ← you answer before any edit
  │    kept: pdkit pr decisions — the issue: pr-open → review-in-progress
  │    (a row that changes what the plan decided → an amendment;
  │     one with tasks is reviewed in /pd:plan and run in /pd:exec first)
  │
  ├─ pd-implementer per task and concern, under task start (sonnet) — every fix, a reviewer's or ours
  ├─ pd-thread-resolver drafts the replies (sonnet)
  ├─ cascade, when slices are stacked on the one fixed
  ├─ pdkit preflight, both passes
  │
  ❷ pdkit pr diff → "push?"                   ← the push, with the diff on screen
  ❸ every reply drafted in full → "send?"
  └─ push, replies, prs/<pr>.md
       the push leaves the issue at pr-open; with nothing pushed,
       pdkit state <n> --to pr-open ends the round
```

### ❶ The decision table

Every open item is a row — threads, review bodies, top-level comments. A review
with no threads still shows by file, because the `path:line` it cites is mapped
to slices. What it looks like, from #12346:

```
#  Item (who, where)                    Decision  How                         Files
1  reviewer, index.spec.ts:226          accept    type the callback           index.spec.ts
2  reviewer, index.spec.ts:229          accept    assert(...) instead of as   index.spec.ts
3  reviewer, index.spec.ts:211-246      accept    ⚠ a) existing test pattern  index.spec.ts
                                                    b) extract a module       + before-quit-handler.ts (outside slice #1)
4  reviewer, index.spec.ts:96-100       accept    automock                    index.spec.ts
5  reviewer, index.ts:65                accept    comment on the guard        index.ts
6  reviewer, index.ts:82                defer     separate PR
7  reviewer, question                   discuss   answer from validation V2
8  reviewer, question                   discuss   intended: no retry, why
```

The decision is one of `accept`, `discuss`, `defer` (recorded with
`pdkit defer new`) or `reject` with its reason. You answer each row's question —
or, where Open Code's `question` tool is not there, in a line, `3b, 6 do it here,
7 show me the draft first` — and nothing is edited until you have. The
decisions are kept beside the pull request with `pdkit pr decisions`, and
`prs/<pr>.md` prints them under "What was done about it": the next round, days
later, reads why this one decided as it did. Keeping them starts the round:
the issue moves from `pr-open`, where the pull request waits on its reviewer,
to `review-in-progress`, and `pdkit next` names this pull request until the
round ends back at `pr-open`.

**The plan decided what; a reviewer may change how.** A request that changes
how the code does what the plan decided is fixed in the task that owns the file,
even where that task's steps sketched it otherwise. One that changes what was
decided — a requirement, a task's files, a frozen interface, a seam, a decision
you made in triage or planning — becomes an amendment, approved with `pdkit
amendment approve` rather than "ok" in the chat; one that adds or replaces tasks
is reviewed in `/pd:plan` first, and its tasks run in `/pd:exec` before the round
comes back here. The plugin recommends `reject` only with what contradicts the
request: a `file:line`, a requirement, a decision on record. A reviewer who
refused the approach is not a row to accept: that is
[`pdkit issue rework`](09-approach-rejected.md), and the round ends.

Each accepted row that changes code goes to a `pd-implementer`, under `pdkit
task start` for the task that owns the file: the row in the reviewer's words,
the decision, the option chosen, the files it may touch. It reads the
maintainer's rules whole before it writes, and sees each test fail before the
code that makes it pass; the session edits nothing itself. If the fix turns out
to need another file or another approach, it stops and reports, and the row
comes back to you. Then one `pd-thread-resolver` drafts the replies, from the
decisions and what each implementer reported. A row of our own findings gets no
reply: nobody asked for it.

### Reading `pdkit pr diff`

Before asking about the push, the session shows what it would change:

```
#12346 DESKTOP-12345/1-short-description, slice #1
  on GitHub : abc12345678
  last push : the same commit, by pdkit publish 2026-12-01 10:00
  local     : def12345678 (1 ahead)
```

followed by the diff. What to read in it:

- **`N ahead`** — new commits on top of the pull request.
- **`N ahead, M behind — a rewrite, pushed with --force-with-lease on <head>`**
  — commits of ours already in the pull request were rewritten. Normal here,
  where fixes are often amended in and `/pd:resume` rebases; the reviewer will
  see a force-push.
- **`last push : … — somebody pushed since`**, and under it
  `pushed since, and not in the local branch`, a line per commit with its
  subject and its author. A maintainer, or you from another clone, pushed to
  the branch after pdkit's last push, and the push would drop those commits,
  so `pdkit publish --pr` refuses it. The lines after the list are the
  commands that bring them in — a rebase onto the pull request's head, a
  cherry-pick onto a branch rewritten since, or a merge — and which to take is
  yours. Then preflight again, and the diff again.
- **`on record : …, as pdkit pr refresh read it`** — no push by pdkit is on
  record for this pull request: it was opened before pdkit kept its pushes, or
  adopted. What that refresh read is taken as ours, and the commits the push
  would drop on that account are listed under `taken as ours`, with their
  authors. Read them: one that is not yours is brought in as above.
- **`outside slice #<i> after the push: …`** — after the push the pull request
  would carry files the slice graph does not list. If you did not approve them
  at ❶, do not push.

`the same commit — nothing to push` means the branch and the pull request
already agree.

## Sessions and models

Where each step runs and on which model — the columns are explained in
[Which session, which model](reference/sessions.md#which-session-which-model).

What you type, session by session — `/clear` starts the next one:

```
/clear
/pd:pr-status                       the dashboard

/clear
/pd:pr-sync 17577                   pdkit next names it when upstream's review requested changes, when the branch no longer stands where the pull request does, or while a round is under way; otherwise a round is your call

… the reviewer answers, days later …

/clear
/pd:pr-sync 17577                   the next round
```

| Step | Session | Default model | Subagents |
|---|---|---|---|
| `/pd:pr-status` | **new** · anywhere in the fork | `flash#low` | — |
| `/pd:pr-sync 17577` | **new** · issue tree, **one per review round** | `opus#high` | `pd-implementer` · `sonnet#high` for every fix; `pd-thread-resolver` · `sonnet#high` for the replies; `pd-upstream-review` · `opus#high` before every push, and on the first round of an adopted issue before the table |
| `pdkit gate open …` | the pr-sync session, when it asks — you confirm | — | — |
| `pdkit pr list` / `refresh` / `ci` / `threads` / `diff` | **terminal** | — | — |

---

**The design** — [`/pd:pr-status`](../specification/04-contracts/pr-status.md), [`/pd:pr-sync`](../specification/04-contracts/pr-sync.md)

← [6 · An issue that ends in an answer](06-ends-in-an-answer.md) · [Contents](README.md) · [7a · Feedback that arrives after the merge](07a-feedback-after-merge.md) →
