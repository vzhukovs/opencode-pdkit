---
name: audit
description: "Audit the branch in fresh context — the diff against the plan, and upstream's review of the commit against upstream's rules — and report. Changes nothing."
argument-hint: "<issue-number>"
disable-model-invocation: true
model: claude-agent/opus#high
---

Two readings in fresh context, and neither sees the implementer's reasoning,
which is exactly what would make it agree: `pd-auditor` holds the diff to the
plan and to the local rules it collected, and upstream's own review skill —
the one a maintainer runs on every pull request — holds the commit the branch
stands on to upstream's rules. Each rule has one reader: the auditor does not
read upstream's, and the review reads no plan.

**The audit reports. It changes nothing.** Every change is made in `/pd:exec`,
which had the branch read on the same two axes before it ended — upstream's
review and the auditor, on one commit. What is read again here is only what
moved since. What the audit finds goes to the person, and what is fixed in the
code goes back to `/pd:exec` as a round of fixes. The fix moves the tree the
validation ran on, so `/pd:validate` runs again on it, then the audit. An
audit that also fixed would be reading its own work.

## Preconditions

`pdkit state <issue>` says `validated`, and `pdkit next <issue>` names
`/pd:audit`: the validation on record ran on the tree the branch stands on.
Auditing before validation means auditing a diff nobody has run, and auditing
after a fix nobody validated means auditing code whose evidence describes
other code.

## 1. The facts

```
pdkit audit <n> --base main
```

State and route, the frozen requirement set, every task with its `Owns` and
`satisfies`, the state of every receipt, the changed files, and the findings
that need no judgment at all:

- **files changed outside every task's ownership** — the pre-write hook is
  silent when no task was ever started, so this is the only place such a change
  is certain to be seen;
- requirements with no task;
- tasks with no requirement;
- tasks no `pd-implementer` ran for, from the `agent-done` entries the journal
  tied to each task. A task started before the journal recorded any subagent
  is `not recorded`, which is not the same as none.

This command reports and never decides. It exits zero whatever it finds.

`pd-auditor` runs it, not this session. On a large issue the report lists
every task and every changed file, and that belongs in the context that reads
the diff.

## 2. The auditor: the plan

```
pdkit audit show --issue <n>
```

`/pd:exec` had the auditor read the branch at its end, beside upstream's
review, and recorded its answer in `audit.md` against the commit it read, with
the person's decisions under its findings. When that answer names the commit
the branch stands on, it stands: reading the same commit again would cost a
run to say what it said. When the branch moved since — a fix, a test the
validation codified — or `audit.md` names no commit, the branch is read again.

Dispatch `pd-auditor` with the issue number and the base, and nothing else.
It runs `pdkit audit`, and reads `git diff main...HEAD`, the plan, its tasks
and `research.md` in its own context. Do not read the diff here, not even to
hand it over: the auditor's context ends when it returns, and this session's
is paid for again on every turn until it ends.
What comes back is the short form at the end of
`${CLAUDE_PLUGIN_ROOT}/agents/pd-auditor.md`, and that is all this session
needs. Save it whole to a file, then:

```
pdkit audit record --issue <n> --report <that file>
```

It writes `audit.md` against the commit the tree stands on, and keeps the
answer it replaces as `audit.r<k>.md`, with what was decided under it.

It does not get the implementer's account of the work — a summary of why the
code is right is the most persuasive thing in the room and the least
evidential.

1. Which requirements have no code? (The map says which have no *task*. Whether
   the code under a task actually implements the requirement is the question.)
2. Which code answers no requirement?
3. What changed inside `Owns` that the task never asked for?
4. Which added lines break a local rule of the directories the change touches,
   which the plan collected under `## Local rules`? Upstream's rules are not
   its question: the review in section 3 reads them.
5. Which test does not test its row: written at a seam the plan did not agree,
   observing what the code keeps to itself, or passing without the branch it
   names?

## 3. Upstream's review of the commit

The skill a maintainer runs, on the commit the branch stands on.

```
pdkit self-review show --issue <n> --whole
```

`/pd:exec` recorded its review of the branch before it ended. When that
record names the commit the branch stands on, it stands: reading the same
commit again would cost a round to say what it said. When the branch has moved
since — a test the validation codified, a fix nobody reviewed — or the record
predates upstream's skill, the commit is reviewed again:

```
pdkit self-review target --issue <n> --whole
```

then one `pd-upstream-review`, given what `target` printed, as it printed it,
and nothing else; its comment saved whole to the file on the `save:` line;
then `pdkit self-review record --issue <n> --whole --report <that file>`.
Dispatch the auditor beside it when its answer is read again too: both read
the same commit.

Do not read the diff here either. **Never edit the review to make the record
clean.** The record is what the review said, and the move to `audited` reads
it.

## 4. The report

`audit.md` under the issue: the auditor's answer as `pdkit audit record` wrote
it — findings first, each with a file and a line, then what it could not judge
by reading — and after it the review's verdict as recorded, with each finding
it left open and the task that owns its file, as `record` or `show` printed
them; write that part as returned too. Opening the files to check a finding is
reading the diff here after all; a finding you doubt goes back to `pd-auditor`
as a question, and a review finding you doubt goes back to `pd-upstream-review`
in a new round. If it keeps the finding, the finding stands.

Two disciplines, both from the same failure mode. A reader told to find
problems will find them in correct code, so: an empty findings section is a
valid result, and formatting the linter enforces is not a finding. Upstream's
rules are not formatting, and a rule finding is never waved off as style. And
where you are uncertain, say uncertain — fresh context catches drift from the
plan, not blind spots shared with the model that wrote the code.

## Then: the person decides, and nothing is changed here

Show the person `audit.md` and `pdkit self-review show --issue <n> --whole`,
and ask about each auditor finding not decided yet: all of them in one round
through the `question` tool, each with the answer recommended first, as
`/pd:exec` asks them. A finding decided at the end of `/pd:exec`, which the
auditor raises again on code nobody changed since, keeps that decision —
`audit.r<k>.md` holds it — and is shown with it rather than asked again. Each
one ends one of three ways:

- **fixed in the code** — a `revert the code` answer, a local rule the added
  lines break, code that answers no requirement, a test that does not test its
  row.
  It is a round of fixes in `/pd:exec <n>`, in a new session; `/pd:validate <n>`
  runs again on the fixed tree, and this audit after it;
- **a plan change** — an `amend the plan` answer. The amendment, as
  `/pd:exec` describes it under "When the plan is wrong", before `audited`;
- **accepted**, with the person's reason, written under the finding in
  `audit.md`. A local rule the added lines break is never accepted here: as at
  the end of `/pd:exec`, it is not asked, and it is fixed.

An open finding of upstream's review is not the person's to accept either:
it is fixed in `/pd:exec`, and `pdkit next <n>` says so while it stands.

When every auditor finding is decided and the review of the commit the branch
stands on leaves nothing open: `pdkit state <n> --to audited`, from the
issue's tree. The move is refused until a review by upstream's skill is
recorded on that very commit with nothing open, and until the latest
validation on record ran on the tree that commit holds and did not fail — a
squash keeps the tree, a fix does not. Undecided findings are not a reason to
skip the transition quietly — they stay in `audit.md`, and the state stays
where it is.

## When the phase runs long

`budget.turns.audit` is low on purpose. The facts come from `pdkit audit`, the
reading from `pd-auditor` and `pd-upstream-review`, and an audit that runs long
is usually this session reading the diff or writing code — the auditor's and
the reviewer's jobs, or exec's. The number is a guide rather than a count anyone
keeps. Past it, write what has been found to `audit.md` and ask for a restart:
the review is in its record.

## Next

`/pd:slice <issue>` once `audited` — the change set becomes a verified graph of
atomic pull requests, even when the graph turns out to have one node. Before
that, `/pd:exec <issue>` for a round of fixes, then `/pd:validate <issue>` on
the tree it left; `pdkit next <issue>` prints whichever applies.

**In a new session.** Slicing works from the finished diff and from
`slice suggest`, and what it needs of the audit is in `audit.md`. The
conversation that produced the findings has no further vote, and carrying it
forward means paying for it on every turn of the slicing.
