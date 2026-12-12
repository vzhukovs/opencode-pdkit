# `/pd:resume <issue>` — coming back after a break

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:resume`

1. Fetch upstream and origin, and fast-forward `main` where it is checked out
   clean. `/pd:sync` is the person's and only reports; this is the one write
   it would not make.
2. `pdkit drift <issue>` — which upstream commits since the branch point touched
   our slices' files.
3. Rebase. `pd-conflict-analyst` classifies every conflict by one question:
   does what the plan decided still hold on upstream's code. **Mechanical** in
   form — imports, formatting, a file moved, a rename — is resolved to what
   both sides need, and journaled. **Mechanical** in code — upstream rewrote
   the lines our change sits in — keeps upstream's side, journaled, and the
   task that owns the file makes its change again on it, by an implementer, its
   tests red before green: nothing writes code into a conflict by hand.
   **Semantic** — what the plan decided moved — means **stop**: the rebase is
   aborted and the amendment written against the code upstream has now. One
   that adds or replaces tasks is reviewed in `/pd:plan` and approved before
   the rebase runs again, and its tasks make our change on upstream's code.
4. After the rebase, `preflight` and `slice verify --all` again. A previous green
   means nothing, and what is red goes to the task that owns the file, as a red
   receipt does. When a conflict was resolved in code, or drift touched lines
   the plan cites, `pd-auditor` reads the rebased branch against the plan, and
   the person decides its findings in one round.
5. Hand off to `/pd:pr-sync` for accumulated threads and the push. `pdkit next`
   names it with the pull request while a branch no longer stands where its
   pull request does — of several, the first in the slice graph's merge order.
   A slice moved past a merge with no pull request yet goes to `/pd:pr`, which
   `pdkit next` names once nothing comes before it.

From `pr-open`, `pdkit next` names this command for a slice still on the end of
one whose pull request merged, its own pull request open or not: `pr create`
refuses to open it there, naming this command, and a pull request already open
stands on commits the base branch does not have until the branch moves past
the merge. So it does from `slices-approved`, which a re-cut brings the issue
back to with its pull requests kept, and from `preflight-green`, where a
publish stopped partway: publish refuses such a slice from either.

Not over a publish under way. While `pdkit next` names `/pd:pr` for a publish
that stopped after its push — a slice's, or the one branch of an issue with no
graph — this command stops before anything is
fetched or rebased: that branch is on the fork with no pull request, and
`pdkit publish` pushes it without a lease, so a rebase here would leave a
branch no command of pdkit can push. Once its pull request is open, it is
rebased as any open slice's branch is, and `/pd:pr-sync` pushes it.

It moves one pushed branch, and only when `pdkit next` names it for one: a
slice whose slice below merged after its push. `pr create` refuses that slice
where it was pushed, so the line names this command, as for any slice on a
merged slice's end, and the move past the merge is what lets it open. It
pushes nothing; the line then names `/pd:pr` for the publish under way, which
replaces the commit the fork holds by hand, with a push leased on it
([`/pd:pr`](pr.md)). The stop and the move do not meet: this command stops
where `/pd:pr` can finish the publish as the branch stands, and moves a
pushed branch only where it cannot, so neither sends the issue back to the
other.

**Each slice has its own branch point.** It is the `merge-base` of the slice's
branch with its base, and for a stacked slice the base is the predecessor's
branch, not `main`. Measuring drift from `main` for a stacked slice shows
somebody else's commits in it — the same error that stage 3 closed with "the
preflight base comes from the graph".

What `pdkit drift` adds over a commit list is a separate column: did the commit
touch **the lines the plan cites** (`file:line` from task context). A commit in
the file is a candidate for a mechanical conflict; a commit in the cited lines is
a candidate for a semantic one. It is a hint, not a verdict, and it must not turn
into permission to skip reading the new commits.

Nothing is pushed from `resume`. The rebased branch reaches its pull request
through `/pd:pr-sync`, step 9.

**Work that predates the plugin is adopted, not replayed.** The ordinary case is
the reverse of [scenario 5](../10-scenarios.md): a branch and a pull request exist while `state.json`
says `new`. Walking it through the whole chain so the record "agrees" would mean
writing a plan nobody planned and freezing requirements nobody stated — inventing
exactly the artefacts the machine exists for. `pdkit issue adopt <n> --pr <k>
--branch <b> --reason <why>` records what exists and stops: state, route, PR
number, and an `adopted` field with the reason. The artefacts of the states it
never passed stay missing, and `adopted` explains why — an issue with no plan
because nobody wrote one and an issue whose plan was lost are different things.
Adoption is possible only from `new`: overwriting a live record would erase the
one history that cannot be rebuilt.

---

**In practice** — [`workflows/`](../../workflows/README.md):

- [§8 — Coming back after a break](../../workflows/08-coming-back.md)
- [§12 — Work that predates the plugin](../../workflows/12-predates-the-plugin.md)

← [`/pd:pr-sync`](pr-sync.md) · [Contents](../README.md) · [`/pd:close`](close.md) →
