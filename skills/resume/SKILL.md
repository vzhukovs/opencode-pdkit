---
name: resume
description: "Come back to an issue after a break: drift analysis, rebase, conflicts classified by what the plan decided, a plan amendment when it moved."
argument-hint: "<issue-number>"
disable-model-invocation: true
model: claude-agent/opus#high
---

Everything here assumes the world moved while you were away, and asks whether it
moved under the plan or merely around it.

## First: does the machine know about this work at all

`pdkit state <issue>`. If it says `new` while a branch and a pull request exist,
the work predates the plugin — the common case for anything opened before it was
installed, and the one this command is most often reached for.

```
pdkit issue adopt <n> --pr <k> --branch <b> --reason "<where this came from>"
```

Adoption records what is true and stops. It does **not** walk the issue through
triage and planning to make the record look complete: an issue with no plan
because nobody wrote one is a different thing from one whose plan was lost, and
`adopted` in the record is what keeps them different. Say so in the report
rather than treating the absent artefacts as gaps to fill — there is nothing to
recover, and inventing a plan after the fact describes the code that exists
instead of the requirement that was.

## Not over a publish under way

If `pdkit next <issue>` names `/pd:pr <issue>` for a publish under way — a
slice's, or the one branch of an issue with no graph — stop here, before the
checkpoint, and say why. That branch was pushed to the fork and its pull
request never opened; `pdkit publish` pushes it without a lease, so rebased
here it is a branch no command of pdkit can push. The next command is that
line, and this one after it, once the pull request is open: its branch is
then rebased as any open pull request's is, and `/pd:pr-sync` pushes it.

The stop holds while that line is named, and no longer. A pushed slice whose
slice below merged since is refused by `pr create` where it was pushed, so
`pdkit next` names this command for it instead, as for any slice on a merged
slice's end: move it as step 3 says — that move is what lets its pull request
open — and push nothing. `pdkit next` then names `/pd:pr` for the publish
under way, which replaces the commit the fork holds by hand, leased on it. So
the two never send each other back: this command stops where `/pd:pr` can
finish the publish as the branch stands, and moves a pushed branch only where
it cannot.

## Steps

0. **Checkpoint.** `pdkit checkpoint <issue> --phase resume`, before anything
   is fetched or rebased.

0a. **What it was waiting on.** `pdkit issue blocks <issue> --check` reads each
   blocker's state from GitHub.
   - **Still open.** The rebase can still happen, but the rows marked
     `blocked by` stay untouched, and the next `/pd:pr-sync` carries on
     without them.
   - **Closed, and what it carried has merged.** First
     `pdkit issue unblock <issue> --by <blocker> --reason "merged as #<pr>"`.
     The rebase below then brings the merged work under this branch, and the
     next `/pd:pr-sync` does the rows that waited for it.
   - **Closed without merging.** That is a decision for the person, not a
     lift: the dependency was the reviewer's request, and it is still unmet.

   A decision of the person's here and below — a blocker closed without
   merging, a `main` ahead of upstream, an auditor's finding — is asked with
   the `question` tool, the options each with the command that carries it and
   the one you recommend first; where the tool is not available, in one
   message, and you wait for the reply.

1. **Fetch, and bring `main` up to date.** `git fetch upstream --prune` and
   `git fetch origin --prune`. `pdkit drift` reads the local `upstream/main`
   and fetches nothing, so without this step it measures against whatever was
   last fetched.

   Then the local `main`, fast-forward only. Find where it is checked out with
   `git worktree list --porcelain` (the entry with `branch refs/heads/main`):

   - checked out nowhere: `git fetch . upstream/main:main`, which refuses
     anything but a fast-forward;
   - checked out in a tree: `git -C <that tree> merge --ff-only upstream/main`,
     and only if `git -C <that tree> status --porcelain --untracked-files=no`
     is empty. Untracked files do not stop it: a fast-forward that would
     overwrite one refuses on its own, and one it does not touch is not at risk.

   Skip it and say why when that tree has tracked changes, or when
   `git rev-list --count upstream/main..main` is not 0. A `main` ahead of
   upstream carries a commit somebody made on the base branch, and the person
   decides what happens to it. Nothing else is touched in that tree.

   Do it here rather than through `/pd:sync`: that command is the person's to
   run, and no tool of yours runs it. If they want the full picture of every
   worktree, suggest they run it themselves.

2. **`pdkit drift <issue>`** — the upstream commits that landed since each slice
   branched and touched that slice's files.

   Without a slice graph the branch comes from the registered pull request, or
   from a local `DESKTOP-<n>/…` branch; `--ref` and `--files` override both.
   **A report that measured nothing says so.** "No branch found" is not "no
   drift", and the difference is the whole value of the command — read the last
   line before believing the middle.

   Each slice is measured from **its own** branch point. A stacked slice
   branched from its predecessor, so drift against `main` would report the
   previous slice's own commits as upstream movement.

   The column that matters is the last one: whether a commit touched **lines the
   plan cites**. A commit in the file is a candidate for a mechanical conflict. A
   commit in the lines the plan built on is a candidate for a semantic one, and
   semantic means stop.

3. **Rebase, slice by slice, in merge order.** Note each slice branch's head
   before its rebase, `git rev-parse <branch>`: the change a slice had made to
   a file is read from it below. `pd-conflict-analyst` classifies every
   conflict by one question — does what the plan decided still hold on
   upstream's code:

   - **mechanical, in form** — imports, formatting, a moved file, a rename.
     Resolve it to exactly what both sides need and nothing more. Do not
     reorder or reformat beyond the conflict. Imports keep the `/@/` aliases
     and the `node:` prefix (§5 of upstream's rules, which `pdkit rules path`
     prints). A tidy-up made while resolving reaches the pull request as a
     change its title does not explain, and upstream's review rejects that
     (§1). Journal the resolution:

     ```
     pdkit journal conflict --issue <n> [--slice <i>] --kind mechanical \
       --file <path> [--commit <upstream sha>] --resolution "<what you took and why>"
     ```

   - **mechanical, in code** — upstream rewrote the lines our change sits in,
     and what the plan decided holds. Do not write the resolution here: code
     resolved by hand in a conflict reaches the branch read by no rule, no
     test and no review, and one such resolution turned a constructor call
     into a cast that the next review blocked. Keep upstream's side of the
     file — during a rebase that is `git checkout --ours <path>`, `ours` being
     the side the branch is rebased onto — and journal it, `--kind mechanical
     --resolution "upstream's side kept; T<k> makes its change again on it"`.
     A later commit that conflicts in the same file is taken the same way.
     The task that owns the file makes its change again in step 4.
   - **semantic** — something the plan decided moved. **Stop**, and leave the
     branch as it was: `git rebase --abort`. Read the new commits beside the
     analyst's report; the amendment is written here, against the code
     upstream has now. One that only changes requirements — one withdrawn
     because upstream met it, one reworded — goes to the person for approval
     in this session, and the rebase starts again. One that adds or replaces
     tasks takes the path a plan takes: its tasks in a plan's shape, `pdkit
     plan probe <n> --amendment A<k>`, its review in `/pd:plan` and its
     approval there, each in a new session — `pdkit next <n>` names them;
     `pdkit amendment approve` refuses it until the review is applied. Its
     tasks are what puts our change on upstream's code: when `/pd:resume <n>`
     runs again after the approval, the files they own keep upstream's side,
     and `/pd:exec <n>` runs them on the rebased branch before step 4. Journal
     the stop:

     ```
     pdkit journal conflict --issue <n> [--slice <i>] --kind semantic --file <path> \
       --commit <upstream sha> --resolution "<what moved; the rebase aborted>" --amendment A<k>
     ```

   This is the one entry a person writes by hand, and the reason is that nothing
   can observe it. A receipt is a capture, a slice verdict is a run, a merge is
   an API answer — each of those is closed to you precisely because a machine
   produces it. What upstream rewrote under the plan is visible only to whoever
   resolved it, and an unwritten resolution is gone: six months later the diff
   shows what was chosen and nothing shows why.

   The hint from step 2 is a hint. The dangerous semantic conflict is the one
   that merges cleanly: git is satisfied, the build is green, and the code now
   does something the plan never intended. When upstream's commits touch logic
   the plan's context cites or depends on, the analyst's question is asked of
   them too, conflict or not; when nobody can tell whether what the plan
   decided still holds, it is semantic.

   **A slice whose pull request merged or closed, or one stacked on it** —
   `pdkit drift` says `kept as it is` of the first, and `below it merged` or
   `below it closed` under the second: read
   `${CLAUDE_PLUGIN_ROOT}/skills/resume/settled.md` and follow it.

4. **Re-verify from scratch.** A previous green describes a diff that no longer
   exists — and the digest check will say so before you do.

   First, each task whose file kept upstream's side in step 3, one at a time:
   `pdkit task start --issue <n> --task T<k>`; a fresh `pd-implementer`,
   briefed as "A finding to fix" in
   `${CLAUDE_PLUGIN_ROOT}/agents/pd-implementer.md` with its task file, the
   change the slice had made to each such file — `git diff <its branch point>
   <its head before the rebase> -- <path>` — the analyst's lines for it, and
   the paths `pdkit rules path` prints; `pdkit receipt write --issue <n>
   --task T<k>`; `pdkit preflight <n> --only maintainer-rules`, read as
   `/pd:exec` reads it; a commit; `pdkit task stop`. A slice that was one
   commit is one again: `git reset --soft <base> && git commit`, never
   `rebase -i`.

   Then `pdkit slice verify --issue <n> --all --standalone`, then `pdkit
   preflight <n> --slice <i>`, and pass two with `--body-only --body-from-pr
   <k>` when the pull request is open. What is red goes to the task that owns
   the failing file, as a red receipt does in `/pd:exec`: `pdkit task start`,
   a fresh `pd-implementer` with what the command printed, the receipt, a
   commit. Not to this session: every file a debugging run reads would stay in
   its context for the rest of the rebase. A failure in a file no live task
   owns is a finding about the plan, semantic until shown otherwise.

   **Then the plan's reader, when the rebase touched what the plan stands
   on** — a conflict in code was resolved in step 3, or `pdkit drift` named a
   commit in lines the plan cites. One `pd-auditor`, given the issue number and
   the base and nothing else, reads the rebased branch against the plan, the
   one reading that sees a conflict that merged cleanly into something the
   plan never intended. Its answer to a file, then `pdkit audit record --issue
   <n> --report <that file>`, against the commit it read. Put its findings to
   the person as at the end of `/pd:exec`: all in one `question` call, in the
   auditor's words, each with its recommended answer — fixed in the code, by
   an implementer under the task that owns the file; a plan change, which is
   an amendment as in step 3; or accepted, with the person's reason — and
   each decision written under its finding in `audit.md`.

5. **Hand over to `/pd:pr-sync <k>`.** Nothing is pushed from here. The
   rebased branch reaches its pull request in `/pd:pr-sync` step 9, after
   `pdkit pr diff` has shown what the push changes, together with whatever
   accumulated in review while the branch sat. When the rebase moved a
   branch, `pdkit next <n>` gives `<k>`: it names `/pd:pr-sync` with the pull
   request whose branch no longer stands where the pull request does, and
   both commits — of a stack, the first in merge order, then the next once
   that one is pushed. When it moved none, nothing waits for a push, and
   `pdkit pr list --issue <n>` gives `<k>` for what accumulated in review.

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

## When it is worse than a rebase

If upstream reimplemented the thing the issue was about, say so plainly and
stop. The routes for that are `redo` (the work existed and was reverted) and
`invalid` (it is already fixed), and both start at `/pd:triage`, not here.
Rebasing a plan onto a world that no longer needs it produces a pull request
nobody can review.

## Next

`/pd:pr-sync <k>` for what accumulated in review — **in a new session**. What
this one worked out is already recorded: conflicts in the journal through
`pdkit journal conflict`, changes of intent as amendments, the verdicts in
`slices.json` and `preflight.json`, the auditor's answer in `audit.md`. The
rebase itself is not something the review round needs, and in context it would
be re-read on every one of its turns. After a semantic stop the order is the
amendment's: its review and approval in `/pd:plan <issue>`, this command
again, its tasks in `/pd:exec <issue>`, then the review round. `pdkit next
<issue>` prints the line.
