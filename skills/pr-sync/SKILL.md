---
name: pr-sync
description: "Process review feedback: decide each item with the person, have pd-implementer fix the code, draft the replies — and have upstream's review skill read the pull request before every push."
argument-hint: "<pr-number>"
disable-model-invocation: true
model: claude-agent/opus#high
---

The reviewer spent their time. This command exists so it does not have to be
spent twice.

A maintainer runs upstream's own review skill, `review-podman-desktop`, on the
pull request, and posts its verdict; Request changes is posted as a review
that requests changes, and the pull request waits until a later run approves.
So every round here ends the way `/pd:pr` does: the same skill, run on the
commit and the body about to be pushed, leaving nothing open.

## Steps

0. **Checkpoint.** `pdkit checkpoint <n> --phase pr-sync`, where `<n>` is the
   issue the pull request belongs to (`pdkit pr list` shows it). This round
   can go somewhere it should not, such as a stack the plugin cannot hold, and
   only a checkpoint makes the way back a command instead of a recollection.

1. **Read.** `pdkit pr refresh <k>` then `pdkit pr threads <k> --json`.

   What comes back is already sorted mechanically: who is a bot, which file and
   slice each thread belongs to, which task owns that file, which requirement
   that task satisfies. None of it is classified — that part is yours.

   **Read a thread to its last reply.** `body` is the ask; `replies` is the
   conversation since, and `lastAuthor`/`lastAt` say who spoke last. A thread
   whose last word is the PR author's is already answered — drafting a reply to
   it repeats one, and filtering "new since" on `at` misses a reply that came
   after the ask. Filter on `lastAt`.

   **Do not stop at threads.** The output includes review submissions and
   top-level comments, and on a stale pull request that is usually where the
   blocking feedback is. A pull request can have two open threads, both a
   bot's, while the reason it is stuck is a four-line `CHANGES_REQUESTED` body.

   A review body is mapped too: every `path:line` it cites comes back under
   `cites`, with its slice or **unmapped**. A whole review can be one body
   with eight findings and no threads at all.

   **A review upstream's skill wrote** — a review or a comment that opens with
   `agent review:`, or a `## Review:` comment — is a review like any other,
   posted by whoever ran it. `pdkit pr refresh` reads its verdict into the
   record. Every `issue:` in it is a row in step 4, with the reviewer who
   posted it as its source; its nits are rows too, and decided like any
   reviewer's.

   **Then what no reviewer has said yet.** Upstream's review reads the whole
   diff of the pull request, not the last round. A violation of upstream's
   rules that nobody has named will be named in the next round, so find it in
   this one:

   ```
   pdkit preflight <n> [--slice <i>] --only maintainer-rules
   ```

   It reads the branch against its base, so on a pull request opened before
   these rules existed it covers everything the pull request carries. The
   report's `base` line is the base that step 1a below diffs against.

1a. **Adopted issue, first round: upstream's review.** If `pdkit state <n>`
   shows `adopted`, no plan critic, no slicer and no review of the branch ever
   looked at this work. Section 1 violations are most likely here: several
   concerns in one PR, tests changed together with their implementation,
   drive-by edits. A grep does not see them. So, once per pull request, run
   the review of step 8 now, on the local tree — not `refs/pull/<k>/head`:
   after `/pd:resume` the rebased branch is not pushed yet — with the title
   and the body the pull request has on GitHub. Its open findings are rows in
   step 4, with source `self`.

   No threads go to the review. The threads are already this round's agenda,
   and the review exists to find what they missed. If the record of the
   pull request already holds a review by upstream's skill, skip this step.

2. **Bots.** Collapsed to one line with a link, never dropped. A thread the
   escalation words expanded is read in full, like a person's. If a collapsed
   line looks like it might matter, open the link: collapsing is about
   attention, not a decision that it was worthless.

   **Except the review bots: every finding of theirs is answered.** Upstream's
   rules make it an `issue:` to ask for a human review while an automated
   review finding (CodeRabbit's) stands with neither a fix nor a reply saying
   why it is wrong, and a maintainer's run of the review skill rejects the
   pull request for it. `pdkit pr threads` marks those threads `answer`: each
   is a row in step 4, decided `accept` or `reject` like a person's, and gets
   its reply in step 9. Collapsed is for reading, not for answering.

3. **Classify each open item**, and say which it is:

   - `accept` — we change something;
   - `discuss` — an answer, not a change;
   - `defer` — a separate issue, and **record it**:

     ```
     pdkit defer new --issue <n> --pr <k> --raised-by <who> --what "<what was set aside>" --url <comment>
     ```

     Saying "we will open an issue for that" in a reply and leaving it there is
     how the promise ends up existing only on GitHub, on a pull request that is
     about to merge. The command writes it to the journal, which is append-only,
     so it outlives the issue reaching `merged` — and `pdkit close` names it
     while there is still somebody reading. Once the follow-up exists,
     `pdkit defer resolve D<k> --issue <n> --follow-up <new issue>`.

   - `reject` — we disagree, with the reason, stated once.

   An item flagged **unmapped** — a thread on a file in no slice and no task, or
   a review that cites one — is a signal, not noise. Either the reviewer found a requirement the plan missed,
   or the pull request failed to explain itself. Decide which, out loud.

   **A fifth outcome exists and is not on that list: the reviewer rejected the
   approach.** "This should not be done this way at all" is not a change to
   make, and classifying it `accept` starts an edit against a design the
   maintainer already refused. It is `pdkit issue rework <n> --reason "<what
   was refused>"`: back to `triaged` with its route cleared, pull request left
   open, branch untouched. What the reviewer objected to is usually a
   requirement nobody wrote down, and the route is chosen again; both are
   triage's, which writes the objection as a `[review]` requirement before
   anything is planned. Say so and stop, and hand the person the message that
   starts it, the invocation line first and the reviewer's words after it:

   ```
   /pd:triage <n>
   The review of #<k> rejected the approach: <url>
   "<the reviewer's words, as written>"
   ```

   `pdkit next <n>` names it as well. What to do instead is a question for
   triage and then the plan, and the reviewer usually named it.

   **A sixth: the reviewer wants something landed first.** "This should be its
   own PR, before this one." Before offering anything, compare the files that
   change would touch with the files of the existing slices
   (`pdkit slice show --issue <n>` lists them):

   - **No file in common.** It can be a new slice of this issue, through an
     amendment, like any other plan change.
   - **A file in common.** This issue cannot hold it. A slice is the diff
     restricted to its files, so one file has one slice, and two pull requests
     changing the same file one after the other are not something the slice
     model can express. It is `block`: a separate upstream issue that must merge
     first, and this pull request waits for it. Do not offer "a new slice under
     this issue" here, and do not offer stacking: neither has a command behind
     it, and both end in refusals, after the work is done.

   Rows that only make sense once the blocker has merged are marked
   `blocked by <row>`. Everything else in the table still moves this round.

   **A seventh: the reviewer wants pull requests joined.** "These depend on each
   other and merging one breaks main; make it one PR with N commits." That is
   a re-cut, not an edit on any of the branches. It is
   one row, decided with the person, and carried out through `/pd:slice`'s
   "Joining slices that are already out": `pdkit slice join`, the graph
   approved again, the joined slice published by `/pd:pr` as a new pull request.
   Only then, back here, each old pull request is closed with a comment that
   points at the new one:

   ```
   pdkit pr supersede <old> --by <new> --body <comment.md>             shown to the person
   pdkit gate open --issue <n> --pr <old> --kind reply
   pdkit pr supersede <old> --by <new> --body <comment.md> --confirm
   ```

   The reply to the reviewer who asked goes on the thread or review where they
   asked, and links the new pull request. Their review threads do not move by
   themselves, so a reviewer who has to find their own comments again reviews
   it as new work.

### Every option has a command behind it

An option in the table, or in any question to the person, names the pdkit
command that carries it out. An option no command carries is marked **"pdkit
does not support this"**, and it is never the recommended one. A session
that offers an option it made up, such as a three-commit stack, gets it
chosen, and the plugin refuses it two phases later.

**A refusal is an answer, not an obstacle.** When `amendment approve`,
`slice set` or `task start` refuses, stop and bring the refusal to the person
with the options that are supported. Do not route around it. That means no
deleting task headings so ownership stops being checked, no dropping a file
from a slice until the overlap goes away, no rewriting work as prose so
nothing parses it. Each of those turns a refusal now into a worse one later,
or into nothing at all.

4. **Decide with the person, before any code changes.** First one table, every
   open item a row — the overview the questions are asked from:

   ```
   #  Item (who, where)                    Decision  How                         Files
   1  reviewer, index.spec.ts:226          accept    type the callback           index.spec.ts
   3  reviewer, index.spec.ts:211-246      accept    ⚠ a) existing test pattern  index.spec.ts
                                                       b) extract a module       + before-quit-handler.ts (outside slice #1)
   6  reviewer, index.ts:82                defer     separate PR
   7  reviewer, question                   discuss   answer from validation V2
   ```

   Then the decisions, all in one `question` call, a question per row: a short
   header (`#3 reviewer, index.spec.ts:211`); the item in the reviewer's own
   words with its `path:line`, not softened on its way to the question; the
   decision you recommend as the first option, `(Recommended)` at the end of
   its label, worded so that taking it is a yes; and the other decisions that
   are real options, each with the command that carries it. Where the
   `question` tool is not available, the table is the round: the person
   answers in a line — "3b, 6 do it here" — and you wait for it. Nothing is
   edited until every row is decided. A fix the person did not see decided is
   the failure this step exists for: a session that chose an extraction on its
   own left the push as the first anyone heard of the new files.

   Mark ⚠ wherever the decision is not yours to take:

   - the reviewer offered alternatives — "either … or …" is a question to the
     author, and the author is the person, not the session;
   - the fix would touch a file outside the item's slice, or create one;
   - the fix would change what the plan decided (below).

   A ⚠ row is recommended only where something on record decides it — a rule,
   a decision of the person's, a slice's files. Where the reviewer offered
   alternatives and nothing does, it goes with no recommendation.

   **The plan decided what; a reviewer may change how.** What the plan
   decided is the requirement a task satisfies, each task's `Owns`, the
   signatures of the frozen interfaces, the seams the tests sit at, and the
   person's decisions — the `Q<k>` lines under `## Decisions` in `issue.md`,
   the `P<k>` lines under `## Open decisions` in `plan.md`. A request that
   changes how the code does what was decided is `accept`, fixed in the task
   that owns the file, even where a step of that task sketched the code
   otherwise: no amendment. A request that changes what was decided is an
   amendment (step 5), and its row quotes the decision it changes, with its
   line. So is a fix the task's `Done when` refuses: a command that checks the
   code's wording — `pdkit plan check` warns of one as `done-when-text` — is
   the plan's, and only an amendment changes it.

   **Recommend `reject` only with what contradicts the request**: a
   `file:line`, a requirement, or a decision on record. A preference of ours
   does not, and neither does the plan's sketch of how.

   **Our own findings are rows too**, below the reviewers' ones, with the
   source `self (§n)`. They come from the `maintainer-rules` check in step 1
   and from upstream's review in step 1a or step 8. They never merge into a
   reviewer's row: nobody asked for them, and a reply must not present them
   as an answer to someone.
   - Recommend `accept` when the fix stays inside the item's slice.
   - Mark ⚠ and recommend `defer` when it does not, and for any section 1
     finding. Splitting an open pull request mid-review is a decision about
     the pull request, not a fix.
   - Recommend `reject`, with the reason, when the hit is a false positive. A
     grep cannot see context.

   ```
   #  Item (who, where)                    Decision  How                         Files
   8  self (§2), main.spec.ts:40           accept    vi.mock(import(…))          main.spec.ts
   9  self (§1), tests and impl together   ⚠ defer   separate PR for the test    —
   ```

   **Keep the decisions beside the pull request**, once every row is decided:

   ```
   pdkit pr decisions <k> --values <f>
   ```

   `decisions` in the values file holds a line per row, in the table's order:
   `#<k> · <who, where> → <decision>: <how> · recommended | own` —
   `recommended` when the person took the decision you recommended, `own` when
   they chose another or wrote their own — and after it the ID the row already
   has, such as the `D<k>` of step 3. Rows decided later in the round, a `self`
   row from step 8, are kept with one more call. `pdkit pr render` prints every
   decision kept under "What was done about it", where the next round, days
   later, reads the reasons of this one.

4b. **A `block` row, once decided.** Nothing about it is edited on this branch.

   ```
   pdkit issue draft-blocker <n> --what "<what it carries>" --pr <k> \
     --raised-by <who> --url <comment> [--prior <branch>]
   ```

   This writes the upstream issue draft into `blockers/`. Give the person its
   path. **Opening the issue is theirs:** `gh issue create` is denied at the
   hook. When they come back with its number:

   ```
   pdkit issue block <n> --by <new issue> --reason "<what it carries>"
   ```

   From then on, `next`, `state` and `pr list` say what this issue waits on.
   The new issue is worked **in a new session**, starting from triage. Hand
   the person the exact message to start it with, the invocation line first
   and the prior context after it:

   ```
   /pd:triage <new issue>
   Requested by <who> on #<k> as a PR to land before it: <url>
   Prior work: <branch>, written and tested under DESKTOP-<n>. Reuse it, but
   plan, verify and preflight it from scratch under this issue.
   ```

   Prior work exists when code for it was already written, as on 18833. The
   new issue gets its own `DESKTOP-<new>/…` branch: pdkit refuses a tree that
   belongs to another issue, so the code is carried over by cherry-pick
   during `/pd:exec`, not by working on the old branch.

   Then this round carries on without the blocked rows. The replies for those
   rows say the work was split out, name the new issue once it exists, and
   say that this pull request will be rebased after it merges.

5. **Amendments.** A row decided to change what the plan decided is an
   amendment, and nothing is edited for it until the person has approved it.
   An amendment applied quietly turns the plan into a record of what happened
   rather than a statement of what was intended. Two sizes, as in `/pd:exec`:

   - **Requirements only** — a requirement reworded, withdrawn or superseded,
     and no task added or replaced: `pdkit amendment new --issue <n> --values
     <f>`, every requirement it touches a row of `rows` — `{"rid": "R7" |
     ["R2", "R6"], "change": …, "detail": …}`, change being `added`,
     `withdrawn`, `unchanged`, `superseded by R<k>` or `replaced by R<k>`.
     Never finish the table by hand: approval applies it to the issue's R-IDs
     and to plan.md. The person approves it here: `pdkit amendment approve
     A<k> --issue <n> --by <who>`.
   - **A task added or replaced** — a requirement the reviewer added needs a
     task that satisfies it, since approval refuses an R-ID no live task
     carries, and a changed one usually changes one. The task goes under
     `Slices affected` in exactly a plan's shape, its heading naming what it
     replaces, the next free T-ID, no ID reused:

     ```
     ### T5 (replaces T2): <title>
     - Satisfies: R1, R7
     - Owns: packages/main/src/index.ts
     - Done when: `pnpm typecheck:main && pnpm exec eslint packages/main/src/index.ts && npx vitest run packages/main/src/index.spec.ts` -> exit 0
     - Tests:
       | <case> | <when> | <asserts> | <fails without the change because> |
     - Steps:
       1. <step>
     ```

     `pdkit plan probe <n> --amendment A<k>` runs its commands. Then it is
     reviewed as a plan, `/pd:plan <n>` in a new session — `pdkit next <n>`
     names the step — and approved there; its tasks run in `/pd:exec <n>`,
     red before green, in the session after that; and the round comes back
     here, `/pd:pr-sync <k>`, reading what this one decided from
     `prs/<k>.md`. `pdkit amendment approve` refuses it until its review is
     applied, unless the person approves it without one and says why.

   The rows that do not wait on the amendment carry on this round. Mark the
   others `blocked by A<k>`, as a blocker's rows are marked.

6. **Fix: the code is written by `pd-implementer`, and by nothing else.** Every
   accepted row that changes code goes to one — a reviewer's row as much as a
   `self` row, and with them the nits `record` lists apart (step 8). This
   session edits no file of the pull request, whatever model it runs on. An
   implementer reads upstream's rules whole before it writes, sees each case
   fail before the code that turns it green, and checks its diff against the
   rules; a fix written without that is the one the next review sends back.
   Fixes written that way have come back from a maintainer as a new exported
   function the rules forbid, and as a helper nobody had asked for.

   Group the rows by the task that owns their files — `pdkit pr threads` names
   it on each row — and by concern within a task, since each concern is a
   commit of its own (below). For each group, one at a time:
   1. `pdkit task start --issue <n> --task T<k>`. It accepts a task that is
      done; from here, writes outside its `Owns` are refused. An issue with no
      tasks — the quickfix route, an adopted one — has none to start.
   2. A fresh `pd-implementer`, briefed as "A finding to fix" in
      `${CLAUDE_PLUGIN_ROOT}/agents/pd-implementer.md`: its task file, each
      row in the reviewer's own words with its `path:line`, the decision and
      the option the person chose, the files it may touch, and the paths
      `pdkit rules path` prints. Not the thread's conversation, not the table.
   3. `pdkit receipt write --issue <n> --task T<k>`. A red one goes to a fresh
      implementer with what its command printed — not to this session, where
      every file a debugging run reads would stay for the rest of the round.
   4. `pdkit preflight <n> --only maintainer-rules`, and the report read as
      `/pd:exec` reads one: a fail on its lines sends the group back to a
      fresh implementer; each case a fix adds has its `red:` or `added test:`
      line; each `deviated:` line is said to the person.
   5. Commit, as below. Then the report's `red:` lines kept with `pdkit task
      red --issue <n> --task T<k> --line "<…>"`, as `/pd:exec` keeps them, and
      `pdkit task stop`.

   A fix that turns out to need a file the row did not name, an approach other
   than the one decided, or a change to what the plan decided is a stop, not a
   wider fix: the implementer reports it, and the row goes back to the person,
   as a row of step 4 or as an amendment.

   **The replies.** Once every fix is committed, one `pd-thread-resolver`
   drafts the round's replies: each row as decided, and for an accepted one
   the implementer's line for it and its commit; a row decided `discuss`,
   `defer` or `reject` it answers from the code and the reason decided. It
   drafts and never publishes. Save each draft to a file, which `pdkit pr
   reply` takes its body from. A `self` row gets no reply: nobody asked for it.

   **The commits of a round.** Upstream's contributing guide asks for review
   rounds to be visible as new commits, and for commits to be logical pieces
   of work; upstream's review skill rejects a round commit that mixes concerns
   or whose type says something other than what it changes — a `chore` that
   changes behavior, a `test` that changes production code. So a round makes
   one commit per concern, typed by what that commit changes and scoped like
   the pull request, and never a catch-all "address review": a reviewer
   reading it should find only what they asked for. The `self` rows' fixes go
   in commits of their own, apart from the ones that answer reviewers. When a
   reviewer asks for the history to be squashed, the slice's commits are
   rebuilt from the working branch, `pdkit slice materialize --issue <n>
   --slice <i> --force`, and pushed in step 9.

7. **Cascade.** If a fix touched a slice something else is stacked on:
   `pdkit slice cascade --issue <n> --from <i>`. It rebases the dependants and
   verifies them again, and marks anything that stopped being standalone rather
   than rebasing it into a lie. A rebase that conflicts is aborted, and
   `conflicts: #<i>` names the slice it stopped at: that slice and every one
   after it did not move. Rebase that slice's branch onto its base yourself and
   resolve each conflict as `/pd:resume` does in its step 3 — classified by
   `pd-conflict-analyst`, one in code re-applied by an implementer under the
   task that owns the file, a semantic one stopped for an amendment, each
   journaled with `pdkit journal conflict` — then run the cascade again.

8. **Preflight.** `pdkit preflight <n> --slice <i>`, both passes, as in
   `/pd:pr`. A previous green means nothing now. Pass two reads the body that
   is on the pull request: `--body-only --body-from-pr <k>`, unless this round
   changes the body, in which case `--body <file>` with the new one.

   `maintainer-rules` blocks on a rule with no exception. A hit that was
   **not** a row in step 4 is something a fix in this round introduced. Go
   back to step 4 with it. Fixing it now without a decision is the unseen
   change step 4 exists to prevent, and pushing it is impossible.

   Between the two passes, **upstream's review**, exactly as `/pd:pr` step 5
   runs it: `pdkit self-review target --issue <n> [--slice <i>] --title
   "<title>" --body <file>`, one `pd-upstream-review` on what it prints, its
   comment saved to the `save:` file, then `pdkit self-review record` with
   that file and the body pass two will read, in a file under
   `$PDKIT_HOME/issues/<n>/`. When that body is the one on GitHub, write it
   there first with `gh pr view <k> --json title,body`. A maintainer's run
   reads the whole pull request again after every push, not only this round's
   commits, so this one does too. An open finding is a new row for step 4,
   with source `self (§n)`, decided, kept with `pdkit pr decisions` and
   fixed like any row before the push — this command changes code, by the
   person's decision. So is a `nit:` that `record` lists apart beside an open
   finding — under a rule, on a line the change wrote — since a later run may
   weigh it as an `issue:`; any other `nit:`, and a `question:`, is not, and
   stays in the record. A round that changed what the pull request does
   changes its body too: the review rejects a body that no longer describes
   the diff. The `self-review` check fails until a review of the commit being
   pushed leaves nothing open.

   **The rounds end.** Each open finding `record` prints says whether its line
   changed since the review of the round before. One on a line no fix touched
   is the same code read again by a run that weighed it otherwise: it is fixed
   all the same, and counted for the person. At `review.self_review_rounds`
   the next round is refused. Stop and ask the person, with what is still
   open, how much of it sits on code no fix changed, and how the diff grew
   since the first round; going on is theirs to word: `pdkit self-review
   continue --issue <n> --slice <i> --reason "<what is different this time>"`.

9. **Publish, in this order.** First show what the push would change:

   ```
   pdkit pr diff <k>
   ```

   The pull request's head on GitHub against the local branch, and any file the
   pull request would then carry outside its slice. Show it in full before
   asking about the push — the question is about this diff, and a push
   approved without it is approved blind. Then:

   ```
   pdkit publish --issue <n> --branch <b> --pr <k> [--slice <i>]   # push: per branch
   pdkit gate open --issue <n> --pr <k> --kind reply   # reply: per pull request
   pdkit pr reply <k> --thread <id> --body <f> [--resolve]
   pdkit gate close --pr <k> --kind reply
   pdkit pr render <k> --issue <n>
   ```

   `publish --pr` is the first four lines it replaced — `state --to
   preflight-green` (earned from preflight, as always), `gate open --branch`,
   `git push --force-with-lease`, `state --to pr-open` — in that order, stopping
   at the first refusal. It asks nothing: the person has already read the drafts
   and the change. The separate commands still work when it stops partway.

   Two tokens, because these are two different acts of consent. The push token
   is per branch and is spent on use. The reply token covers **the batch of
   drafts the user read in one go** — show all of them, ask once, then send.
   Asking eight times in a row is how a gate becomes a reflex. Ask the two
   apart, each its own question with what it is about on screen: the push
   after the diff, the replies after the drafts. A "yes" once given to the
   push, the body, a comment and a request for review together was four
   consents taken as one.

   Show every draft reply in full before asking. Not a summary: the point of the
   gate is that a person reads what is about to be published under their name.

   **A reply names a commit only once it is pushed.** A force-push replaces
   the commits a draft was written against, and a reply that cites one sends
   the reviewer looking for a change under a sha that no longer exists —
   upstream's review skill flags exactly that. So the push comes first, and the
   drafts cite the commits it published; `pdkit pr reply` refuses a reply that
   cites a commit the pull request's head does not contain.

10. **Record.** `pdkit pr render <k>` writes `prs/<k>.md`, with every decision
   `pdkit pr decisions` kept under "What was done about it", beside the
   threads and the replies. A conversation with a reviewer outlives the
   conversation.

## When the phase went somewhere it should not

If this phase built on an option pdkit does not carry, or a refusal was routed
around before anyone noticed, go back to its start rather than patch forward:

```
pdkit rollback <n>              what would come back, and what stays
pdkit rollback <n> --confirm    after the person has read that
```

Branches return to their heads at the checkpoint, and a branch the phase
created is deleted. Either way the present tip is kept under
`refs/pdkit-backup/` first. Trees follow: one the phase created is removed,
one it removed comes back, and the main checkout returns to the branch it
stood on. A task left running is stopped. Uncommitted changes in any of those
trees refuse the whole rollback, by name: commit or stash them first.
Artefacts return from the copy, with the present ones archived. The state record comes back too. It is refused if the phase
moved the issue to another state, because a transition is not undone by
rewriting the record. What was published stays published, and the journal
keeps everything. Show the dry run in full and ask before `--confirm`. Then
run the phase again, in a new session.

## Replying well

Say what changed and where. When you disagreed, say why — once. Disagreement
defended at length reads as reluctance to change anything, and it costs the
reviewer a second reading of an argument they already followed.

Never resolve a thread the reply did not answer. A resolved thread with nothing
in it is worse than an open one: it removes the reviewer's marker without
removing their question.

## When the phase runs long

`budget.turns.pr_sync` is per round, and it is a guide, not a count: nothing in
the plugin can tell how many turns a session has taken, and neither can you.
Stop between groups of rows, never inside one. The decisions are kept with
`pdkit pr decisions` before the first fix, a fix is a commit, and a draft reply
should be a file before you stop — `pr reply` takes its body from one anyway.
Then ask for a restart: the new session reads the round's decisions in
`prs/<k>.md` and takes up the threads `pdkit pr threads <k>` still shows open.

## Next

The next round on this pull request is `/pd:pr-sync <pr>` again, when the
reviewer answers — **in a new session**, for the reason every round should be:
the answer arrives days later, and this round is in `prs/<k>.md`, not in
anything that needs re-reading on each turn of the next. `/pd:pr-status` shows
what else is waiting. Once every pull request of the issue has merged,
`/pd:close <issue>`. If the approach was rejected and the issue went back to
`triaged`, triage runs again, `/pd:triage <issue>`, and planning after it.
After an amendment that adds tasks, `/pd:plan <issue>` reviews it and
`/pd:exec <issue>` runs them before the next round here. `pdkit next <issue>`
prints whichever line applies.
