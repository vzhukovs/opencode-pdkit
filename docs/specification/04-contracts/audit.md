# `/pd:audit <issue>` — the diff against the plan, the branch against the rules

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:audit`

Two readings in fresh context, and neither sees the implementer's reasoning —
that is what makes them capable of disagreeing. `pd-auditor` holds the diff to
the plan, and to the local rules the plan collected. Upstream's own review
skill, `review-podman-desktop` — the one a maintainer runs on every pull
request — holds the commit the branch stands on to upstream's rules, before it
is cut into pull requests. Each rule has one reader once the code is written:
a reader that knows the plan excuses what the plan allowed, and a maintainer's
run, which does not, will not.

**The audit reports; it changes nothing.** Every change to the code is made in
`/pd:exec`, which had the branch read on the same two axes before it ended —
upstream's review and the auditor, on one commit, the person deciding what the
auditor found — and fixed what they found. What is read again here is what
moved since: a fix, a test the validation codified. What the audit finds goes
to the person, and a finding fixed in the code goes back to `/pd:exec` as a
round of fixes; the fix moves the tree the validation ran on, so
`/pd:validate` runs again on it, then the audit. An audit that also fixed would
be reading its own work.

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
wrong code; code answering no requirement that nevertheless looks reasonable —
a rename, a helper that only passes its arguments on, code moved with nothing
changed, the fix of another issue, the forms a maintainer sends back most; a
change inside `Owns` that the task did not ask for; an added line that breaks a
local rule of the directories the change touches, which the plan collected
under `## Local rules` and no maintainer's run reads — upstream's `rules.md` it
does not read; and a test that does not test its row — at a seam the plan's
decisions do not name, observing what the code keeps to itself, or passing
without the branch it names. None of the five is greppable as a whole.

## The auditor's answer on record

`pdkit audit record --issue <n> --report <file>` keeps the answer as
`pd-auditor` returned it, in `audit.md`, under a header naming the commit the
issue's tree stands on — the one it read, resolved by the command and never
typed — and refuses an answer whose `## Findings` lists nothing in a shape the
count reads. An `audit.md` already there is kept as `audit.r<k>.md`, with what
was decided under its findings. `pdkit audit show --issue <n>` prints the answer
on record, the commit it read, and whether the branch still stands on it: when
it does, the answer stands, and reading the same commit again would cost a run
to say what it said — the rule the review of the branch follows. An `audit.md`
written before answers named their commit stands for none.

## Upstream's review of the commit

What the maintainer's rules say about the added lines is upstream's review's
alone to say. `pdkit self-review show --issue <n> --whole` prints what
`/pd:exec` recorded. When that record names the commit the branch stands on, it
stands: reading the same commit again would cost a round to say what it said.
When the branch has moved since — a test the validation codified, a fix nobody
reviewed — or the record predates upstream's skill, the commit is reviewed again:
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
cover its file: that is the task the fix starts under in `/pd:exec`, where a
step of the task sketched the code otherwise too — the plan decided what, and
the review may change how. A finding in a file no live task owns, or whose fix
needs a file outside the task's, would change what the plan decided, or is
refused by the task's `Done when`, is a finding about the plan, and goes the way
of a stop report and an amendment. `record` also says, for each open finding,
whether its line changed since the review of the round before, and lists apart
the nits a round of fixes takes with the open findings: under a rule, not
pre-existing, on a line the change wrote — kept on the record, which `show`
marks `[ours, under a rule]`.

## What the person decides

Each auditor finding ends one of three ways: fixed in the code, in a round of
fixes in `/pd:exec`; a plan change, by amendment; or accepted, with the
person's reason written under it in `audit.md`. They are put to the person in
one round, through Open Code's `question` tool, each with the answer
recommended first; one decided at the end of `/pd:exec` and raised again on
code nobody changed keeps its decision. A local rule the added lines break is
not put to the person: it is fixed, as at the end of `/pd:exec`. Neither is an
open finding of upstream's review: it is fixed in `/pd:exec`, and `pdkit next`
names that while it stands.

`pdkit state <n> --to audited` is earned rather than asserted: it is refused
until a review by upstream's skill is recorded on the commit the branch stands
on, and while that review leaves anything open — an `issue:`, or a Rejected
verdict with none listed. A `nit:` or a `question:` stays in the record and
does not hold it. The review of each pull request in `/pd:pr` reads the commit
and the body being published, and after this review it confirms rather than
discovers.

It is refused too unless the latest validation on record ran on that commit's
tree, which the command resolves in the issue's tree, and did not fail
([section 1](../01-domain-model.md#a-validation-stands-for-the-tree-it-ran-on)).
A squash keeps the tree; a fix makes another, and `/pd:validate` runs again on
it — `pdkit next` names it before `/pd:audit`. A validation whose record names
no tree stands for none. The refusal comes after the review's: an open finding
is fixed in `/pd:exec`, which moves the tree again.

---

← [`/pd:validate`](validate.md) · [Contents](../README.md) · [`/pd:slice`](slice.md) →
