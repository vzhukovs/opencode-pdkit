# 8. Coming back after a break

[Workflows](README.md) › Part III — Living with an open pull request · [Sessions and models](#sessions-and-models)

```
/pd:sync
/pd:resume 12345      → main updated, upstream drift, rebase, conflicts
/pd:pr-sync <pr#>     → what accumulated in review, preflight, and the push
```

`/pd:resume` pushes nothing. The rebased branch reaches its pull request in
`/pd:pr-sync`, after `pdkit pr diff` has shown what the push changes. No state
moves, and from `pr-open` `pdkit next 12345` names `/pd:pr-sync` with the pull
request while its branch no longer stands where the pull request does — the
branch's commit and the pull request's, as `pdkit publish` pushed it or
`pdkit pr refresh` last read it. Of a stack, the first in merge order, then
the next once that one is pushed. Once no branch waits for a push,
`pdkit next 12345` goes back to `/pd:pr-status`, as for any pull request
waiting on its reviewer — or names `/pd:pr 12345` for a slice the rebase moved
past a merge that has no pull request yet.

A publish left halfway before the break comes first: a branch pushed whose
pull request never opened, a slice's or the one branch of an issue with no
graph. `pdkit next 12345` names `/pd:pr 12345` for it,
`slice #<i>'s publish is under way` or `its publish is under way`, and
`/pd:resume` stops before anything is rebased while it does: `pdkit publish`
pushes that branch without a lease, so a rebased one could no longer reach the
fork. Finish the publish, then come back here. If the slice below merged
meanwhile, `pr create` refuses the pushed slice where it stands, and
`pdkit next 12345` names `/pd:resume 12345` for it instead: its move past the
merge is what lets the pull request open. Then `/pd:pr 12345` finishes the
publish by hand, with a push leased on the commit the fork still holds from
before the move.

`pdkit drift 12345` measures each slice from **its own** branch point, and says
separately which upstream commits touched lines the plan cites. A commit in the
file is a candidate for a mechanical conflict; a commit in those lines is a
candidate for a semantic one, and semantic means stop.

A previous green preflight means nothing after a rebase: `/pd:pr-sync` runs
preflight again on the rebased branch before its push.

`pd-conflict-analyst` asks one question of every conflict: does what the plan
decided still hold on upstream's code? A mechanical conflict in form — imports,
formatting, a moved file, a rename — is resolved to what both sides need and
nothing more: a reordered import or a reformatted block made while resolving
reaches the pull request as a change its title does not explain. A mechanical
conflict in code — upstream rewrote the lines the change sits in — is not
resolved by hand: the file keeps upstream's side, and the task that owns it
makes its change again, through `pd-implementer`, its tests failing first. A
semantic one stops the rebase for an amendment, reviewed in `/pd:plan` when it
adds tasks. What is red after the rebase goes to the task that owns it, and
when the rebase touched what the plan stands on, `pd-auditor` reads the branch
against the plan and you decide its findings.

## Sessions and models

Where each step runs and on which model — the columns are explained in
[Which session, which model](reference/sessions.md#which-session-which-model).

What you type, session by session — `/clear` starts the next one:

```
/clear
/pd:sync

/clear
/pd:resume 12345                    pd-conflict-analyst is opus#high on its own

/clear
/pd:pr-sync <pr#>                   one per pull request, as pdkit next names them
```

| Step | Session | Default model | Subagents |
|---|---|---|---|
| `/pd:sync` | **new** · main checkout | `flash#low` | — |
| `/pd:resume 12345` | **new** · issue tree | `opus#high` | `pd-conflict-analyst` · `opus#high`; `pd-implementer` · `sonnet#high`; `pd-auditor` · `sol#high` when the rebase touched what the plan stands on |
| `/pd:pr-sync <pr#>` | **new** · issue tree | `opus#high` | `pd-implementer` · `sonnet#high` for every fix; `pd-thread-resolver` · `sonnet#high` for the replies; `pd-upstream-review` · `opus#high` before the push |

---

**The design** — [`/pd:resume`](../specification/04-contracts/resume.md)

← [7a · Feedback that arrives after the merge](07a-feedback-after-merge.md) · [Contents](README.md) · [9 · The reviewer rejected the approach, not the diff](09-approach-rejected.md) →
