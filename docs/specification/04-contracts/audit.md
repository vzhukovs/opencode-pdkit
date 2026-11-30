# `/pd:audit <issue>` — the diff against the plan, the branch against the rules

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:audit`

Two readings in fresh context, and neither sees the implementer's reasoning —
that is what makes them capable of disagreeing. `pd-auditor` holds the diff to
the plan and to the rules the repository holds every change to. Upstream's own
review skill, `review-podman-desktop` — the one a maintainer runs on every pull
request — reads the commit the branch stands on, before it is cut into pull
requests.

**The audit reports; it changes nothing.** Every change to the code is made in
`/pd:exec`, which ran the same review on the branch before it ended and fixed
what it rejected. What the audit finds goes to the person, and a finding fixed
in the code goes back to `/pd:exec` as a round of fixes; then the audit runs
again. An audit that also fixed would be reading its own work.

The machine goes first here too. `pdkit audit <n> [--base main] [--json]`
collects facts and reaches no verdict:

| Collected | Why |
|---|---|
| state, route, R-set and whether it is frozen | without the freeze, tracing means nothing |
| tasks with their `Owns` and `satisfies` | the map the diff is checked against |
| receipts: absent / invalid / non-zero exit | "done" without proof is visible before reading any code |
| changed files `base...HEAD` | |
| **files outside every `Owns`** | the auditor's third question, answered mechanically |
| R-IDs with no task, tasks with no R-ID | the first and second questions, at the level of the map |

Files outside `Owns` are the insurance against the hole in `pre-write`: the hook
says nothing when there is no active task, so an implementer launched around
`pdkit task start` is unconstrained. The hook catches it in time; the audit
catches it for certain.

What is left to `pd-auditor`: a requirement with code against it that is the
wrong code; code answering no requirement that nevertheless looks reasonable; a
change inside `Owns` that the task did not ask for; and an added line that
breaks a rule the repository holds the change to — upstream's `rules.md`, which
it reads through `pdkit rules path`, by section, and the local rules of the
directories the change touches, which the plan collected under `## Local
rules`. None of the four is greppable as a whole.

## Upstream's review of the commit

What the maintainer's rules say about the added lines is upstream's review's to
say first. `pdkit self-review show --issue <n> --whole` prints what `/pd:exec`
recorded. When that record names the commit the branch stands on, it stands:
reading the same commit again would cost a round to say what it said. When the
branch has moved since — a test the validation codified, a fix nobody reviewed
— or the record predates upstream's skill, the commit is reviewed again:
`pdkit self-review target --issue <n> --whole` prints what `pd-upstream-review`
reads — where the skill is kept and which version, the diff of the whole branch
against its base and its commits, the commit, what ran locally — and nothing of
the plan or the triage record, which a maintainer's run does not have. The
greppable part goes first: it runs `maintainer-rules` on that commit and
refuses one the grep fails, naming the task that owns each line; the lines of a
rule with a condition of its own are printed for the review. `pdkit
self-review record --issue <n> --whole --report <file>` keeps the review as the
skill wrote it in `self-review.json`, under its own key, with no body: bodies
are written per pull request, and the review of each one reads them. A review
whose counts disagree with its own bullets is refused. Its rounds are counted
apart from those of the pull requests, against the same
`review.self_review_rounds`.

`record` and `show` name, for each open finding, the live task whose `Owns`
cover its file: that is the task the fix starts under in `/pd:exec`. A finding
in a file no live task owns, or whose fix needs a file outside the task's, is a
finding about the plan, and goes the way of a stop report and an amendment.

## What the person decides

Each auditor finding ends one of three ways: fixed in the code, in a round of
fixes in `/pd:exec`; a plan change, by amendment; or accepted, with the
person's reason written under it in `audit.md`. A finding about upstream's
rules is never accepted there: the maintainer's run would raise it on the pull
request. Neither is an open finding of upstream's review: it is fixed in
`/pd:exec`, and `pdkit next` names that while it stands.

`pdkit state <n> --to audited` is earned rather than asserted: it is refused
until a review by upstream's skill is recorded on the commit the branch stands
on, and while that review leaves anything open — an `issue:`, or a Rejected
verdict with none listed. A `nit:` or a `question:` stays in the record and
does not hold it. The review of each pull request in `/pd:pr` reads the commit
and the body being published, and after this review it confirms rather than
discovers.

---

← [`/pd:validate`](validate.md) · [Contents](../README.md) · [`/pd:slice`](slice.md) →
