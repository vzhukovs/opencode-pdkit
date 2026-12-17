---
name: close
description: "Close out a merged issue, or a part of one that landed while the issue stays open: check every pull request landed, then clean up worktrees or archive the part. What it taught is /pd:retro's, before the finish."
argument-hint: "<issue-number>"
disable-model-invocation: true
model: deepseek/deepseek-flash#low
---

## Steps

1. **`pdkit close <issue> --json`** — the facts: what merged and when, which
   amendments happened, what the journal recorded as notable, which worktrees
   are still on disk.

   It re-reads every pull request the record still calls open before it answers.
   The merge happens in the browser, usually long after anything local last ran
   `pdkit pr refresh`, so the stale copy is the normal case rather than the
   exception — and this is the one command where believing it would end the
   issue in the wrong state.

   A read that could not be made is in `refreshFailed`, with how old the record
   it could not replace is. That is not a reason to stop: the facts on disk are
   still worth reading, and `--finish` refuses on a pull request whose state
   nobody could establish anyway.

2. **Check the rollup before anything else.** An issue is finished when *every*
   one of its pull requests has landed. One merged slice of three is not a
   finished issue, and a pull request the maintainer closed is unfinished work
   rather than finished work — that is the entry to the `redo` route, not the
   exit.

   `pdkit close --finish` refuses while anything is open, and it is right to.

3. **The look back is `/pd:retro <n>`, before step 4.** What the issue taught
   the plugin — a check, a rule, a step a session had to improvise, an entry
   for `${CLAUDE_PLUGIN_ROOT}/knowledge/` — is proposed there, from the whole
   record and the cost of each phase, and decided by the person in one round.
   Suggest it now, while the record is whole: it moves no state, and step 4
   waits for it if the person takes it. Do not propose lessons here — one
   place for them, not two.

4. **`pdkit close <issue> --finish`** — moves the issue to `merged` and removes
   its worktrees: each by the path git lists it at, and only in the worktrees
   root. Removal refuses on a tree holding an unmerged branch, because that is
   the one case where tidying up loses work. `--force` only once you mean to
   abandon those commits.

   **Leave the tree first if this session is in it.** If the session moved into
   the issue's worktree with `session_move`, call `session_move` with the main
   checkout's path before `--finish`. Removing the directory the session stands
   in leaves it with no working directory, and the next step then needs a new
   session.

   Four outcomes per tree, and they are worth telling apart:

   - `removed` — gone.
   - `removed — git left files behind; deleted` — `git worktree remove` failed
     after it had already dropped the registration, which git does first. The
     directory was deleted here and the journal says so. Nothing to do.
   - `unregistered but still on disk: <path>` — the same failure, and the
     leftover could not be deleted either. **This one needs a person.** Git
     no longer tracks that path, so no later `close` will offer it again and the
     next `worktree create` there will fail on it.
   - `not removed: <tree> — no tree is registered there` — nothing was
     removed: git no longer had a tree at that path when `--finish` reached it,
     so it went after `close` listed it. Nothing to do.

   `kept` means what it says: the tree is still registered, nothing was
   touched, and the reason follows the dash. Git refused, the branch has not
   landed, git has two trees registered at that path and neither is chosen —
   or the tree stands outside the worktrees root, which no removal reaches: a
   tree of the issue put elsewhere by hand, or under an earlier
   `worktrees.root`. Say which trees were kept and why, and leave one outside
   the root to the person.

## When what merged is a part of the issue

Some issues are carried over several pull requests that are not one change
set: an epic cut into parts, each triaged and planned on its own, and the
issue closed by the last of them — which may not be ours. When the pull
requests of this cycle merged and the issue stays open for the next part, the
end is not `--finish`:

```
pdkit close <issue> --part
```

It refuses while a pull request of the part is open or closed unmerged, as
`--finish` does. Then it archives the part's record — plan, tasks, cut, pull
requests, validation — under `$PDKIT_HOME/archive/<issue>/`, keeps the state
record and the trees, and moves the issue to `part-merged`. The landed part's
R-IDs leave the set the next part traces, and the numbering goes on after
them. Offer `/pd:retro <issue>` before it, as before `--finish`: the archive
is where nothing reads.

Say which it is before running either: `--finish` when the issue is done,
`--part` when it is not. Asked whether the issue is done, the issue on GitHub
answers: open, with work left in it, is a part.

Next: `/pd:triage <issue>` for the next part, **in a new session**. When the
issue ends later — the last part of ours merged, or somebody else's pull
request closed it — `pdkit close <issue> --finish` from `part-merged` moves it
to `merged` and removes the trees then.

## When the issue was answered rather than changed

An issue in `answered` finished differently: the deliverable was a reproduction,
a detector and a workaround, published as a comment, and no diff of ours settled
it. The rollup has nothing to say about it — asking it produces "no pull request
was ever opened", which is true and about nothing.

```
pdkit close <issue> --finish --confirmed "<who confirmed, and how>"
```

`--confirmed` is required and is a **fact about them**, not a verdict of ours:
the reporter said it worked, or a maintainer closed the issue. Without it the
close is refused, because deciding on our own that someone else's problem went
away is the same overreach `awaiting-review` refuses for domain owners. If
nobody ever answers, the honest end is `abandoned`, and the reason says so:
the move is the person's,
`pdkit state <issue> --to abandoned --reason "<who was asked, and when>"`,
and it is refused without the reason. If the answer implied product work, the
issue goes on to it instead of being closed at all — through `/pd:triage`,
which settles that work's requirements and route, or straight to `/pd:plan`
over the R-IDs a triage before the answer allocated, as `pdkit next` names.

## What not to do here

Do not close the upstream issue and do not comment on it. Both are refused by
the hook, and the refusal is the workflow being honest with itself: writing to
someone else's tracker is a human action, and upstream closes its own issues
when the pull request merges.

## Next

Nothing, for this issue: `merged` is terminal, and so is `resolved`. After
`--part`, the next part: `/pd:triage <issue>`, in a new session. The next
issue starts with `/pd:triage` **in a new session**. Nothing of this one needs to
be in it — what it taught that is worth keeping went, through `/pd:retro`, to
the plugin's own repository, which every later issue reads from, and the rest
would only be re-read on every turn of work it has no bearing on.
