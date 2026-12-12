# `/pd:pr-sync <pr#>` — feedback from review

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:pr-sync`

1. `pdkit pr threads <n>` — unresolved threads, top-level comments, and review
   submission bodies through GraphQL. A review or a comment upstream's review
   skill wrote — a maintainer ran it and posted what it said, usually as a
   review that requests changes — is read by `pdkit pr refresh` into the
   record, with its verdict and the commit it was about; each of its `issue:`
   findings is a row like any reviewer's, and `pdkit next` names this command
   while a Rejected one stands on the head. On an adopted issue's first round
   no plan critic and no review of the branch ever read the work, so upstream's
   review runs on the local tree before the threads are classified, and its
   open findings are rows with the source `self`.
2. **Bot filter.** Known bots collapse to one line with a link — collapse, not
   drop. A match against `review.bot_escalate` (security, data loss, correctness)
   expands the thread back. A finding of a review bot `review.bots_answered`
   lists (CodeRabbit's) is still owed an answer: upstream's rules reject a pull
   request that asks for a human review with one standing unanswered, so
   `pdkit pr threads` marks it until a person replies, and it is decided like a
   person's.
3. **Clustering**, and mapping each thread to an R-ID / slice / file. A thread
   that maps to nothing is a signal: either the reviewer found a requirement the
   plan did not have, or they did not understand the PR. Both are valuable.
4. **Classification, and the person's decision on every item**: `accept` (fix
   it) / `discuss` (needs an answer, not a fix) / `defer` (separate issue) /
   `reject` (reasoned disagreement), put to the person before any code changes
   in one round of Open Code's `question` tool — a question per row, the item
   in the reviewer's words, the decision recommended first. A row whose
   decision is not the session's — the reviewer offered alternatives, the fix
   leaves the slice, or it changes what the plan decided — is recommended only
   where something on record decides it. **The plan decided what; a reviewer
   may change how**: a request about how is fixed in the task that owns the
   file even where its steps sketched the code otherwise, while what the plan
   decided — the requirements, each task's `Owns`, the frozen interfaces, the
   seams, the person's `Q<k>` and `P<k>` decisions — moves only by an
   amendment, and so does a `Done when` that refuses the fix. `reject` is
   recommended only with what contradicts the request: a `file:line`, a
   requirement, a decision on record. The decisions are kept by `pdkit pr
   decisions` in `prs.json`, a line per row in the shape triage and the plan
   keep theirs, and `prs/<k>.md` prints every one under "What was done about
   it": the next round reads the reasons of this one there. Keeping them
   starts the round's state: an issue in `pr-open`, waiting on its reviewer,
   moves to `review-in-progress`, and `pdkit next` names `/pd:pr-sync` with
   this pull request until the round ends at `pr-open` (step 8). A `defer` is
   recorded by `pdkit defer new`, not by the reply that mentions it — see [2.3](../02-plugin-structure.md#23-the-journal).
   A reviewer who rejected the approach is not a row: `pdkit issue rework`
   sends the issue to `triaged` with its route cleared, and `pdkit next`
   names `/pd:triage`, where the objection becomes a `[review]` requirement
   and the route is chosen again before anything is planned.
5. If an `accept` changes the plan, `amendments/A<k>.md` is generated with the new
   or changed R-ID and the affected slices, **and it goes to the human for
   approval** — `pdkit amendment approve` or `reject --reason`. Approval moves no
   state: the plan becomes what the amendment says and the work continues against
   it, and what finds the work done against the previous version is `pdkit audit`.
   Until somebody decides, the amendment is a proposal and the plan has not
   moved, which is what `pdkit amendment list` says out loud.
   Approval also applies the amendment's `Requirements affected` table — the
   one write a frozen requirement set accepts. Added R-IDs continue the
   numbering from the counter; withdrawn, superseded and replaced ones leave the
   live set and keep their numbers; the Change cell is one of `added`,
   `withdrawn`, `unchanged`, `superseded by R<k>`, `replaced by R<k>`, and any
   other word refuses the approval, naming the line. The record keeps which
   amendments it has taken (so none is applied twice), the journal gets a
   `requirements-amended` entry with the set before and after, and plan.md's
   `- Requirements:` line is rewritten to the live set. If either half does not
   follow, approve says which and exits non-zero; `pdkit amendment sync` finishes
   it. The `### T<k>` blocks under `Slices affected` are read with the plan's
   own parser and materialized: `tasks/T<k>.md` rendered (an existing file is
   kept, not overwritten), the block added to plan.md's `## Tasks`, and
   `task sync` re-run. A heading `### T<k> (replaces T<j>, …):` withdraws the
   tasks it names: their Status becomes `withdrawn by A<k> (replaced by T<k>)`,
   the record moves them from `owns` to `withdrawn`, and they keep their IDs.
   A withdrawn task writes nothing (the pre-write hook), cannot be started or
   receipted, and `pdkit audit` lists it as withdrawn rather than as missing.
   Tasks that do not parse, reuse a live ID or claim a live task's file keep
   the amendment proposed. So does an amendment that adds or replaces tasks
   until `/pd:plan` has reviewed it as a plan and its decisions are applied,
   unless the person approves it with `--unreviewed --reason "<why>"`, which
   the journal keeps; its tasks run in `/pd:exec`, and the round comes back
   here after them.
6. `pd-implementer` for every accepted row that changes code, a reviewer's as
   much as one of our own findings — one at a time, grouped by the task that
   owns the files and by concern, under `pdkit task start`, with its receipt
   and the `maintainer-rules` grep after it. It reads upstream's rules whole
   before it writes and sees each case fail before the code that turns it
   green; the session edits no file of the pull request. `pd-thread-resolver`
   then drafts the round's replies from the decisions and the implementers'
   reports, and changes no code. A round makes one commit per concern, typed
   by what it changes, never a catch-all "address review": upstream's review
   rejects a round commit that mixes concerns.
7. Cascade: if a fix touched a slice others are stacked on, `pdkit slice cascade`
   rebases the dependents and re-runs verification; whatever stopped being
   standalone is flagged. A rebase that conflicts is aborted and named, and
   resolved as [`/pd:resume`](resume.md) resolves one.
8. Preflight, with upstream's review of the commit, the title and the body about
   to be pushed between its two passes, as in `/pd:pr` → gate → push → replies
   and `resolve` through GraphQL. Here the review's open findings are fixed
   before the push, by the person's decision, as rows like any other: this is
   the one phase after publication that changes code. And so the codified e2e
   runs here when pass one's `e2e-stability` asks for it — the round's fixes,
   or a rebase `/pd:resume` left for this push, changed the files of the slice
   that ships the spec: the build, `pdkit validate run`, `pdkit e2e stability`
   on the slice's branch, then pass one again. Handing the round to
   `/pd:validate` and back would cost a session each way, so `pdkit next`
   names the round, and the push, before the validation
   ([section 1](../01-domain-model.md#the-machine-names-the-next-command-not-only-the-next-state)).
   A red run is a row of the round. A reply that names a
   commit the pull request's head does not contain is refused by `pdkit pr
   reply`: a force-push replaced it, and the reviewer would look for a change
   under a sha that no longer exists. The round then ends at `pr-open`: a push
   leaves it there, since `pdkit publish --pr` goes through `preflight-green`
   and back, and a round that answered without one moves back by `pdkit state
   <n> --to pr-open`, with its reason.

This is the only place `git push --force-with-lease` is permitted — through the
gate, on your own branch, to the pull request it already has. That is how a
branch rebased by `/pd:resume` or cascaded in step 7 reaches its pull request.
The hook lets a forced push through only leased on the commit it replaces,
`--force-with-lease=<ref>:<whole commit id>`, and denies always `--force`, a
lease that names no commit, a `+` refspec, a deletion and a mirror
([section 6](../06-hooks.md#a-forced-push-goes-through-only-leased-on-its-commit)).
`pdkit publish --pr` keeps the commit it pushed in `prs.json`, as where the
pull request stands until the next refresh: `pdkit next` names this command
while a branch no longer stands where its pull request does, and stops once the
push has put the pull request where the branch is.

**The push drops nothing somebody else pushed.** A maintainer with edits
allowed, or the author from another clone, may push to the branch after our
push, and a force-push replaces what the local branch does not hold. The
commit `pdkit publish` last pushed tells ours from theirs: a commit of the head
in its history is ours, and replacing it is the point of a rebase or an
amend; one after it is somebody else's. `pdkit pr diff` says when somebody
pushed since, and lists each of their commits the local branch does not have —
as an ancestor, or as a commit with the same patch, git's own test of one
already applied — with its subject and author. `publish --pr` measures the head
the fork holds in the same way, refuses before the token while one is left, and
names the commands that bring them in: a rebase onto the head, a cherry-pick
onto a branch rewritten since, or a merge — the person's choice. Upstream's
own commits on the head — what GitHub's "Update branch" merges in — are left
out: the base holds them. The push is then leased on the head it measured, by
name, `--force-with-lease=refs/heads/<b>:<head>`: a bare lease reads the
remote-tracking ref, and the fetch `pr diff` makes when it lacks the head moved
that ref onto their commits, so the lease held and the push dropped them.

With no push on record — a pull request opened before pdkit kept its pushes,
or adopted — the head the last `pdkit pr refresh` read stands in for it, and
what that refresh read is taken as ours; `pr diff` lists each commit the push
would drop on that account, with its author, since nothing else tells whose
it is. With no refresh either, a push that would drop anything is refused until
one. No flag drops somebody else's commits on purpose.

| Mechanically, `pdkit pr threads` | Left to the model |
|---|---|
| bot or human, by account type | what the reviewer meant |
| a review bot's finding nobody answered is marked `answer owed` | the answer |
| upstream's skill's posted verdict, and whether it is about the head | which of its findings to accept |
| thread → file → slice → task → R-ID | `accept` / `discuss` / `defer` / `reject` |
| a thread matching no slice is flagged | whether a plan amendment is needed |
| a `bot_escalate` match is marked "read in full" | the wording of the reply |

**The asymmetry in the last row is deliberate.** A word match **raises** a thread
and never lowers one. Mechanically discarding a security finding because it did
not contain the right word is precisely the mistake the bot filter exists to
prevent, not to commit.

**The unit of consent here is different from push.** A push token is per branch,
because each branch is a separately published artefact. Draft replies are read by
a human in one go, and one token for that showing is exactly what they approved;
a token per thread would mean confirming eight times in a row, and a gate that is
expensive to pass gets routed around. Hence `pdkit gate open --pr <k> --kind
reply`, eligible from `pr-open`, `review-in-progress` and `merged`: a reviewer
may ask after the merge, and the answer belongs to the same conversation.

---

**In practice** — [`workflows/`](../../workflows/README.md):

- [§7 — A pull request that has gone stale](../../workflows/07-stale-pr.md)
- [§7a — Feedback that arrives after the merge](../../workflows/07a-feedback-after-merge.md)

← [`/pd:pr-status`](pr-status.md) · [Contents](../README.md) · [`/pd:resume`](resume.md) →
