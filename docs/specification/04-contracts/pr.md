# `/pd:pr` — the only place that writes to GitHub

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:pr`

```
1. pdkit slice verify --all              # red means stop
2. for each slice, in topological order:
   a. pdkit slice materialize --slice <i>
   b. pdkit preflight <n> --slice <i>    # pass 1: everything that does not read the body
   c. render the PR body, taking (b) into account
   d. upstream's review of the pull request — self-review target --title --body,
      pd-upstream-review, self-review record     # reads; changes no code
   e. pdkit preflight <n> --slice <i> --body-only --body <f>   # pass 2
   f. SHOW the human: branch, the exact push command, the whole body
   g. wait for explicit confirmation IN THE SAME TURN
   h. pdkit gate open --branch <b> --kind push --ttl 10m
   i. git push origin <b> && gh pr create --base <base> --head <b> …
   j. pdkit gate close; pdkit pr register --issue <n> --pr <k> --slice <i>
```

Step j is not bookkeeping. Without the record in `prs.json` the number of an
opened pull request exists only in human text, and then no stage-4 question has
an answer. So `pdkit pr create` performs the registration itself: a step that can
be forgotten is equivalent to an absent one.

**The loop goes slice by slice rather than collecting every branch and asking
once.** A token is issued per branch, and confirmation for slice #1 is not
confirmation for #2. Showing three PR bodies in a row and asking once turns the
gate into exactly the reflex it exists to prevent. The PR base comes from the
graph: `main` for an independent slice, the predecessor's branch for a stacked
one. `pdkit pr create` reads it there and passes it, and it records the base the
write came back with rather than the one it was given — for the same reason
receipts are captures.

**A stack cannot be published from a fork, and that is a property of GitHub
rather than of the graph.** The base of a pull request is a branch of the
repository it opens against; a slice branch is in the fork. So `pr create`
checks upstream for a non-default base and refuses before the token is spent
when it is not there, naming the two ways past: merge the slice below first, or
open against `main` with `--base main` and state in the body that the diff
carries the other slice until it lands. `slice set` warns at the cut, which is
where independence is still cheap.

**Once the slice below merged or closed, its branch is no longer the base.**
Asked of it after the merge, `pr create` refused again with the same advice to
merge it first. Now the base comes from where the branch stands, as preflight
measured it (`standingOf`, [`/pd:slice`](slice.md)), once `prs.json` says the
slice below merged or closed. On the base branch — moved there past the merge
by `/pd:resume`, or merged with a commit that keeps the slice below's own —
the pull request opens against `main` and carries the slice's own commits.
Still on a merged slice's end that `main` does not have, as a squash leaves
it, it would carry that slice's commits as well: refused, naming
`/pd:resume`, for `--base main` named by hand too. Above a closed slice its
work will not land, and the cut approved stands this slice on it: refused
wherever the branch stands, naming a new cut, `/pd:slice`. On that slice's
end the branch carries its work; on `main`, where an older materialize cut a
slice not cut yet, or a hand moved it, it goes without; not cut here, there is
nothing to open, and materialize refuses to cut it. `--base main` by hand
opens a branch already cut as it stands, the person's choice, with the body
saying what it carries or goes without. `publish` asks for the base before it
reads where the checkout stands, since no checkout stands on a branch not cut.
The refusal of a stack from a fork says how "merge it first" comes true: the
merge read into `prs.json` with `pdkit pr refresh`, and the branch past it.

From `pr-open`, `pdkit next` names the step these answers lead to, asked of
the same function short of upstream (`plannedBase`, [section
1](../01-domain-model.md#the-machine-names-the-next-command-not-only-the-next-state)):
`/pd:resume` for a slice still on a merged slice's end, `/pd:slice` for one
stacked on a closed slice — on its end, or with no pull request yet wherever
it stands — and this command for the first slice with no pull request yet
that opens now. A slice stacked from a fork on one still open is not named:
the record says its base is the fork's branch, which upstream refuses, and
`pdkit next` asks upstream nothing. From `slices-approved`, where a re-cut
brings the issue back with its pull requests, and from `preflight-green`,
where a publish stopped partway, it names `/pd:resume` and `/pd:slice` the
same way, before this command, which is those states' own step.

A publish that stopped after its push comes before all of them, from the three
states: a slice with no pull request on record whose branch's push token is
half spent — its push let through, its pull request not — as the journal has
it, since the token itself does not last: its TTL ends it, and a session
started in the issue's tree revokes it sooner. On every
issue: one with a graph of one slice, or none, as on the quickfix route, has
its one branch read the same way, `slice #1's publish is under way` or `its
publish is under way`, where nothing was read before and this command started
over, its squash moving the branch the fork holds as pushed. A stop leaves
such an issue `preflight-green`, which `publish` earns before its token.
`pdkit next` names this command for it, and only a proposed amendment comes
first.
`publish` pushes without a lease where it opens a pull request, so until that
pull request is open nothing moves the branch: no squash, no rebuild, no
rebase. `/pd:resume` stops over it, and this command finishes it with the
person's yes again — the same `publish`, whose push is the same commit.

One such branch has to move. The slice below merged after the push,
`pr create` refuses the slice where it was pushed, and `pdkit next` names
`/pd:resume`, whose move past the merge is what lets it open. The fork still
holds the push from before the move, and `publish`'s plain push is refused as
not a fast-forward — every time, so its refusal names the way on, where it
said to run it again. No push of pdkit's own replaces the commit: this
command does it by hand, on the person's yes, with the preflight record and
the review of the moved commit — `pdkit gate open`, then
`git push --force-with-lease=refs/heads/<branch>:<commit>`, then
`pdkit pr create`. `<commit>` is measured, never guessed: the latest
`update by push` of the branch's remote-tracking ref in git's reflog, which
is what the push sent, and what `git ls-remote` says the fork holds, the same
commit or a stop. The journal's entry for the push names the branch and the
time, not the commit. The gate lets that lease through with the token and
only with the whole id, refusing a bare lease and a `+` refspec, and a wrong
commit makes git refuse the push and keep the fork as it was. A branch moved
any other way is the person's to settle first: which of the two commits
opens.

The first multi-slice live run found this the expensive way. Slice #2 was
verified, preflighted and shown to the user against slice #1's branch — two
files, +130/−2 — and opened against `main` at four files, +435/−10, with a body
that said it changed no product code. Every check had judged a different diff
from the one the reviewer got.

**Why two passes.** Eleven checks read the PR body, and the body depends on
preflight — `Notes for reviewers` is mandatory exactly when preflight flagged
something CI cannot judge, or listed what the plan decided this pull request's
body must disclose. One pass cannot close that loop. The break is in the
ordering: pass 1 does not see the body and honestly returns `skip` with a reason
for those checks (not `pass` — a check reporting success where it checked nothing
devalues the entire gate). Its findings go into the body. Pass 2 sees the body,
and all of them become real. **`preflight-green` is earned only once pass 2 has
run**: no preflight run moves the issue, and the move, which `pdkit publish`
makes, reads both passes from `preflight.json`. That is the state `gate open`
issues from.

**Nor does it run the application.** On the slice that ships the codified e2e
spec, pass 1's `e2e-stability` asks for a series of it on the slice's files as
its branch has them ([section 7](../07-preflight.md)). The series the
validation ran before the cut stands for a slice cut cleanly from that tree,
so the first push runs nothing again. After a round of fixes, or with a base
that moved under the slice's files, none does, and this command stops:
`/pd:validate` runs the e2e on the slice's branch, and `pdkit next` names it
before `/pd:pr`.

**The review reads; it does not write code.** A maintainer runs upstream's
review skill, `review-podman-desktop`, on every pull request, and a verdict of
Request changes holds it until a later run approves. The code was reviewed by
the same skill before `/pd:exec` ended, and again in `/pd:audit`; step d runs it
once more on exactly what is about to be published — this commit, this title,
this body — with nothing a maintainer's run would not have: no plan, no triage
record. What it finds about the title, the body or the commit messages is fixed
here, because this command writes them. What it finds in the code stops the
command: every change to the code is made in `/pd:exec`, by an implementer
under the task that owns the file (`/pd:quickfix` on its route), and the slice
is verified and this command run again after it. The `self-review` check of
pass 2 fails unless the record is for this commit and this body, by upstream's
skill, with nothing open — no `issue:`, no Rejected verdict — so a green pass 2
means the review a maintainer runs found nothing it would reject the pull
request for.

The body is built as a tool for the reviewer, but **inside upstream's frame
rather than instead of it**. podman-desktop has a `PULL_REQUEST_TEMPLATE.md` with
four sections, and a reviewer scans by those headings; a body built on ours makes
them hunt. Inside the frame the body keeps to upstream's own style: one label
of ours, `Notes for reviewers`, and no other sub-heading, no diagram, no file
tree — upstream's merged bodies carry next to none of them — and prose short
enough to read as the contributor's, which upstream's policy on AI-assisted
contributions asks of pull request text.

| Upstream section | What goes inside |
|---|---|
| `What does this PR do?` | the problem and the change, in two to four sentences; where the logic is, and what is elsewhere — another slice, a follow-up — each only when there is something to say; at most one sketch of up to eight lines, in place of sentences |
| `Screenshot / video of UI` | before and after, as upstream's review rules ask of a UI change: the issue's own screenshot of the same screen or one the person takes, and `/pd:validate`'s, as the links GitHub writes when the person uploads them — before upstream's review reads the body; a placeholder, or a screenshot promised for later, fails `ui-evidence`. No UI change means an explicit `n/a` with a reason, not an empty section |
| `What issues does this PR fix or reference?` | `Closes #N` (last slice of a stack) or `Part of #N`, and no requirement table |
| `How to test this PR?` | `Steps to check`, the test that proves the change first + `Notes for reviewers` (what CI cannot judge, the platform checked on, and each line of the plan's `Body must disclose` for this pull request) + upstream's test-coverage checkbox, ticked when the tests cover the change |

The body closes with an attribution line naming the plugin and the person who
reviewed it before it was opened. The login is resolved from the fork slug the
clone already knows; when none can be established the clause naming a person is
left out rather than rendered empty.

---

**In practice** — [`workflows/`](../../workflows/README.md):

- [§3 — A feature, cut into several pull requests](../../workflows/03-feature-in-several-prs.md)
- [The push gate](../../workflows/reference/push-gate.md)

← [`/pd:slice`](slice.md) · [Contents](../README.md) · [`/pd:pr-status`](pr-status.md) →
