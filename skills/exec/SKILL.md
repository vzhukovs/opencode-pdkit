---
name: exec
description: "Implement the plan, one task per worker, red before green, each producing a receipt; then read the branch on two axes — upstream's review skill and the plan's auditor — and fix here what they find."
argument-hint: "<issue-number> [task-id]"
disable-model-invocation: true
model: claude-agent/sonnet#high
---

One `pd-implementer` per task, fresh context each time. Fresh context is not
tidiness: a worker that has already failed twice carries both failures into the
third attempt, and that is where drift starts.

**This is the phase where code changes, and the only one.** Every later phase
before publishing reads the code and reports: the validation, the audit, the
slicing, the self-review of each pull request. What they find comes back here,
as a round of fixes (at the end of this file), and the code a pull request
carries is code this phase wrote, upstream's own review skill accepted, and
`pd-auditor` held to the plan. A maintainer runs that skill on every pull
request; a verdict of Request changes holds it until a later run approves. So
the branch leaves this phase only when the skill, run here on the commit, does
not reject it, and the person has decided what the auditor found.

## Preconditions

`pdkit state <issue>` says `plan-approved`. Implementing an unapproved plan
means the requirements can still move under the code, and `pdkit task start`
refuses an issue whose plan was not approved.

The exceptions are later states: the tasks of an amendment approved after
validation, a review or a rebase found the plan wrong, and a round of fixes for
what a later phase found in the code (at the end of this file). Those states
have no way back, and `pdkit task start` accepts them up to review. Run those
tasks only, by ID. After the cut, the review of the whole branch below does not
run — `pdkit self-review target --whole` refuses, since each pull request is
reviewed on its own — so the session after the tasks is the one that reviews
the pull request: `/pd:pr-sync <k>` for one that is open, `/pd:pr <n> <i>` for
one that is not.

## Once, before the first task

**First, the issue's own tree.** Every task runs there, and nothing is written
in the main checkout: that checkout is the template trees are made from, and
it stays on the base branch. `pdkit worktree list` shows whether
`DESKTOP-<n>` exists. If it does not:

```
pdkit worktree create --issue <n> --slug <a few words of the issue title>
```

The slug names the branch, `DESKTOP-<n>/<slug>`, and that is the branch the
pull request will carry, so choose it as you would its title. Show the
command to the person before running it. Then call the **`execute`** tool
with `tools.opencode.session_move({ directory: "<the path it printed>" })`. A
`cd` moves one shell, while `session_move` moves the session and every
subagent started after it. Implementers inherit the session's directory, and
that is where their edits land.

`pdkit task start` refuses any other tree, the main checkout included.

Then, from inside the tree:

```
pdkit checkpoint <n> --phase exec
pdkit task sync --issue <n>
pdkit rules path
```

The checkpoint is the way back if the run goes wrong: see the end of this
file. Taken in the tree, it records the branch at its base, the tree itself,
and the branch the main checkout stands on.

`task sync` reads the `Owns` sets out of the task files into the state
record, which is what the pre-write hook enforces. Skip it and the hook has
nothing to enforce: it allows every write and says so, which is a worse
failure than a refusal because it looks like nothing happened.

`rules path` reads upstream's review skill from the base branch and prints
where its files are kept: `rules.md`, the rules a maintainer's review holds the
code to, and `procedure.md`, how it applies them and what blocks. Every worker
gets those two paths in its brief. If it refuses, the base branch does not
carry the skill: do what it says (a fetch of upstream) before any task runs.
Code written without those rules is the code the review sends back.

## The queue, and the order

```
pdkit task list --issue <n>
```

Show its output to the person **first**, at the start of every exec session,
and again after every `task stop`. It is the answer to "what is done and what
is waiting", in one shape, from the receipts, the attempt counts, the stop
reports and the plan — not from this session's memory of what it did.

The order is the plan's, not yours: the `After` lines first, then the order the
blocks are written in. The last line names the task to run next. Run that one.
Do not pick by task number, by slice, or by what looks independent: a plan's
safety-net task written first exists to run on the untouched tree, and a
session that started at T1 instead ran it fourth, on a tree it could not pass
on. `pdkit task start` refuses a task whose `After` is not done, and one an open
stop report names; the refusal says what it waits on.

When the person names a different task, run it if `task start` accepts it, and
say what the queue had next. If the order in the plan is wrong, that is a
finding about the plan, like any other.

## Per task

1. `pdkit task start --issue <n> --task <the task task list names>` in the
   issue's tree. From here until `task stop`, writes outside its files are
   refused and completing the task requires its receipt.
2. Give the worker its task file, `tasks/T<k>.md` — `Owns`, `Done when`,
   `Rules`, Context, Tests, Steps and Notes — the frozen interfaces from
   `plan.md`, and the paths of upstream's `rules.md` and `procedure.md` that
   `pdkit rules path` printed. Nothing else — not the whole plan, not the
   issue thread. The task's block in `plan.md` is its header and one line of
   intent; the steps are in the file.

   The worker is a `pd-implementer`, not this session working through the same
   list. This is arithmetic, not taste: the subagent's context dies with it, and
   this session's is paid for again on every turn until the cycle ends. Twenty
   subagent runs measured in this plugin's own transcripts returned about 250
   tokens each to their parent. The same task done here leaves every file read,
   every edit and every test run in context — thousands of tokens, re-read on
   each remaining task.
3. The worker touches **only** the files in `Owns`. Anything else is a
   planning error to report, not a boundary to cross.
4. `pdkit receipt write --issue <n> --task T1` runs the `Done when` command and
   records what it printed. A red one — the command exited non-zero — goes
   back to a fresh `pd-implementer`: the task file, the receipt's output as
   `receipt write` printed it, and the rules' paths; then the receipt again.
   Not to this session: debugging is hands-on work, and every file it reads
   and every run it makes would stay in this context for each task after it.
5. Read the worker's report before committing. A worker that says it could not
   read a file its instructions name — upstream's `rules.md` above all —
   wrote the code without the rules a maintainer's review applies. That is
   not a plan problem and not a note to pass on: do not commit, find out why
   the file was unreadable, and run the task again with a fresh worker.

   Then run `pdkit preflight <n> --only maintainer-rules` yourself. Do not
   take the report's word for it. A **fail** on a line in this task's `Owns`
   means the code breaks a rule that has no exception. Do not commit. Send
   the task back to a fresh worker with the hits as its input. A warning on
   this task's lines needs the sentence the worker owes for it, and the
   report needs its per-section `§n:` lines, one for each section its
   `Rules` names. When either is missing, do not send the task back: say so
   to the person in step 7. The review of the branch at the end of this
   phase reads every line against every rule, the warnings included, and a
   second worker here would read the same rules again for one task. Its
   `added test:` lines name cases the plan did not list: say them to the
   person in step 7, beside what is done, since the plan's list was meant to
   be whole.

   Each row of the task's `## Tests` has a `red:` line in the report — the
   failure that showed the case tests its row — or `held:` for a row that
   holds existing behavior. A row with neither was never seen to fail for its
   own reason; say which to the person in step 7, as with the `§n:` lines:
   the auditor at the end of this phase reads every test against its row.
   Each `deviated:` line names a step written otherwise and the rule or the
   error that refused it: say each to the person in step 7. A deviation for
   any other reason is drift (below), and the task goes back to a fresh
   worker.
6. Commit: conventional subject, one `Signed-off-by`. Squash with
   `git reset --soft <base> && git commit`, never `rebase -i`.
7. Keep the report's `red:` lines: `pdkit task red --issue <n> --task <T>
   --line "<case> — <failure>"`, a `--line` for each, as the report wrote
   them. They are the one record of what the tests showed before the code,
   and `/pd:pr`, in a session of its own, starts the body's steps from one.
   Then `pdkit task stop`, then `pdkit task list --issue <n>` to the person:
   what is done now, and what runs next.

Tasks that share no files and that `task list` shows ready together may run in
parallel: wait for the reports of all the workers started together, then take
steps 5–7 for each. Tasks that do share files were mis-planned — say so instead
of serializing around it.

## Follow the plan literally

A worker that improves on the plan is drift, and drift is what this whole
structure exists to prevent. If the plan is wrong, that is a finding: stop,
report it, and amend the plan. Do not fix it in passing.

The distinction that matters: discovering the plan is wrong is valuable and
expected. Silently doing something better is what makes the audit meaningless,
because the diff no longer corresponds to anything that was agreed.

What is followed literally is what the plan decided: the requirements, each
task's `Owns`, the signatures of the frozen interfaces, the seams its tests
sit at, and the person's decisions. A step that shows code is the plan's
sketch of how. Where upstream's rules, the lint or the typecheck refuse the
code a step sketches, the worker writes it their way inside the same files and
reports `deviated:` — the plan is held to the same rules, so that is not
drift. And a finding of the review is fixed in the task that owns its file
where a step sketched the code otherwise: the plan decided what, and the review
may change how. A review fix that waited on an amendment only because a step
had spelled the code out cost a stop report, a plan cycle and an approval each,
and on one plan half of its stops were that.

## When the plan is wrong: the amendment

"Amend the plan" is a sequence of commands, and most of it does not happen in
this session. An amendment written here, with its new tasks typed into
`tasks/` with a heredoc, leaves the tasks it replaced live in the ownership
map and in the audit, and every one of those has to be mended by hand
afterwards.

Two sizes, and they need different things:

- **Small** — `Requirements affected` rows only: a requirement reworded,
  withdrawn, or superseded. Nothing under `Slices affected`. It can be written
  where it was found; it still needs steps 2 and 4, in this session.
- **Large** — the hypothesis the plan stood on is dead, and tasks are added or
  replaced. That is a rewrite of the plan, and it gets every step below.

The rule between them: **if an amendment creates a task, it goes through what
a plan goes through.** A task written into an amendment has otherwise seen
neither the plan checks nor `pd-plan-critic`.

1. **Here: record the stop, do not write the amendment.** The finding is a
   stop report, not a paragraph in chat and not a file in this session's
   scratch directory, which nothing else reads:

   ```
   pdkit task stop --finding <values.json>
   ```

   The values file has five parts, and each is something the amendment will
   need:
   - `wrong` — the defect in the plan, with `file:line`;
   - `evidence` — the command and what it printed, pasted. If it fails on the
     base branch too, show that run: it is what makes this the plan's problem;
   - `command` and `files` — the failing command as `Done when` has it, and the
     paths the finding is about. `task stop` searches the plan for every other
     live task that runs the same command or owns one of those files, and
     refuses the report until each one is under `affects` or excused under
     `unaffected` with a sentence. An amendment that fixed one task and left its
     neighbor running the same broken command cost a third round;
   - `decision` — what only the person can decide, with the options and their
     cost, or `—`;
   - `proposal` — what the amendment should change, per task: same Owns with a
     new `Done when`, a new step, a new task, a requirement reworded.

   It writes `stops/<task>-<k>.md` and stops the task, which will not start
   again until an amendment replaces it or a person clears the report. Show the
   person the report path and `pdkit task list`. Tasks that do not wait on the
   stopped one can still run in this session; say which. Capture nothing for
   the stopped task: `pdkit receipt write` does not check that a task is still
   running.

   Then, when nothing else can run, end the session. Do not draft the amendment
   from the context that produced the finding: the report fits on a screen, and
   that context is tens of thousands of tokens nobody needs to state a
   requirement.

   **What to tell the person**, every time a task stops: which task, the one
   sentence from `wrong`, the report path, what `decision` asks of them, and
   the next command — the amendment, in a new session on opus, starting with
   `pdkit amendment draft --issue <n>`.
2. **New session, on opus: write it.**

   ```
   pdkit amendment draft --issue <n> --out amendment-values.json
   ```

   drafts the values from every open stop report: the trigger, and a
   replacement block for each task the reports name — same Satisfies, Owns,
   After and Slice, `Done when` copied, its `## Tests` copied in a plan that
   lists them, a first step saying to continue from what the task left in the
   tree. What only the report and the person can say is marked
   `[FILL IN: …]`: the corrected command, the change itself, the cases it
   adds, the rationale. Finish those from `stops/*.md`, `plan.md` and the person's
   answer to each report's `decision`; `amendment new` refuses a file with one
   left in. Delete the block of a task that should stay as it is, and clear its
   report instead (`pdkit task clear`). Then `pdkit plan probe <n> --amendment
   A<k>` after `amendment new`, so the corrected commands have been run before
   anyone approves them.

   `pdkit amendment new --issue <n> --values <f>`. Requirement changes go in
   `rows`. A task the amendment adds goes under `Slices affected` in exactly a
   plan's shape, and its heading names what it replaces:

   ```
   ### T5 (replaces T2 and T3): <title>
   - Satisfies: R1, R7
   - Owns: packages/main/src/index.ts
   - Done when: `pnpm typecheck:main && pnpm exec eslint packages/main/src/index.ts && npx vitest run packages/main/src/index.spec.ts` -> exit 0
   - Tests:
     | <case> | <when> | <asserts> | <fails without the change because> |
   - Steps:
     1. <step>
   ```

   New tasks take the next free T-ID. Existing IDs are never reused or
   renumbered.
3. **If it adds or replaces tasks, review it as a plan.** `/pd:plan <n>` in a
   new session — `pdkit next <n>` names it while the amendment is proposed.
   There a critic of its own reviews the amendment's tasks
   (`pdkit plan brief <n> --amendment A<k>`), since until approval they are
   only in the amendment and `pdkit plan check <n>` cannot see them; the
   findings go to the person in rounds, and the decisions are applied to the
   amendment. `pdkit next` then names the approval.
4. **A human approves it, by command.** `pdkit amendment approve A<k> --issue
   <n> --by <who>`. "Approved" in chat changes nothing. Approval runs the
   mechanical checks on the new tasks — an executable `Done when`, a live
   R-ID, no `Owns` shared with a task that stays, no reused ID, and in a plan
   whose tasks list their tests, a task that owns code with its `- Tests:` and
   a `Done when` that typechecks and lints its files — and refuses on any of
   them, leaving the amendment `proposed` with the line to fix.
   It also refuses an amendment that leaves an R-ID with no live task, and
   one that replaces a task an open stop report names while leaving another
   task that report names as it is.
   **A refusal is an answer.** Fix the line it names. If the fix would mean
   two tasks owning one file, the work does not belong to this issue: bring
   that to the person as `pdkit issue draft-blocker` and `pdkit issue block`.
   Never delete task headings, or rewrite tasks as prose, to get the check
   out of the way. That buys an approval, and the gap comes back as a refused
   `slice set` after the work is done.
   Then it applies the requirement table and materializes the tasks: it
   renders `tasks/T<k>.md` from each block, adds the block to `plan.md` without
   its Steps and Context, marks the replaced
   tasks `withdrawn by A<k>` and re-runs `task sync`. `pdkit plan check <n>`
   now reads the plan with them in it. If an amendment was approved but did
   not fully apply, `pdkit amendment sync A<k> --issue <n>` finishes it.
5. **New session, on sonnet: back to `/pd:exec <n>`.** The issue's state never
   moved; the plan did. The stop reports the amendment settled are resolved by
   it, and `pdkit task list` shows the replacement tasks where the withdrawn
   ones stood in the order.

Never write a task file by hand to get past a missing one. A task the plan
names with no file in `tasks/`, or one `pdkit task start` reports with no
recorded Owns set, means the amendment is not approved or not applied: go to
step 4. A withdrawn task is refused by `task start`, by
`receipt write` and by the pre-write hook, and each refusal names the task
that replaced it. Start that task instead.

## Receipts

A task is done when the output of its `Done when` command is captured
verbatim — not summarized, not trimmed to the interesting part.

`pdkit receipt write` runs the command itself. There is no parameter for
output text, so there is nothing to compose: the choice between "the tests
passed" and the test runner's own words is not offered.

Two refusals to expect from the completion hook, and they mean different
things:

- **no receipt, or one that no longer matches its digest** — run the command
  above. A receipt edited after capture is refused by arithmetic, not by
  suspicion.
- **a valid receipt for a command that exited non-zero** — the work is not
  finished. A fresh `pd-implementer` takes it, with what the command printed
  (step 4 of "Per task"), and the receipt is captured again. If the command itself is
  wrong, that is a finding about the plan; report it rather than editing
  `Done when` into something that passes.

## The third failure is not a fourth try

Every failed capture is counted, from the capture itself — `pdkit task
attempts --issue <n>` reads it back. At `exec.max_attempts` (three by default)
the task is **blocked**: the completion hook refuses it and `pdkit task start`
will not pick it up again.

That refusal is the point of the mechanism, so do not route around it. The
question it forces is a real one: what changed between the second attempt and
the third? If the honest answer is "nothing, I tried harder", the plan is
wrong rather than the code — and a wrong plan is amended, not retried.

The way past is a sentence a human writes:

```
pdkit task unblock --issue <n> --task T1 --reason "<what is different this time>"
```

Report the block and what you learned from the three failures. Do not compose
the reason yourself — the count restarts there, and in six weeks that line is
the only record of why anyone expected a fourth attempt to differ.

## Then: the branch, on two axes

When `pdkit task list` says every task has a passing receipt, the branch is
read whole, once, before anything else reads it.

**First, the suites.** Each task ran the typecheck, the lint and the specs of
its own files. Nothing has run the packages' suites on the branch whole, and a
change in one task can break a spec of a file no task touched:

```
pdkit preflight <n> --only tests,typecheck,lint
```

A failure goes to the task that owns the failing file, as a red receipt does:
`pdkit task start` for it, a fresh `pd-implementer` with what failed, the
receipt, the commit. One in a file no live task owns is a finding about the
plan, `pdkit task stop --finding`, as "When the plan is wrong" above. A check
that could not run is said to the person, and never taken for a pass. What
passed is kept for the tree: `target` below hands it to the review in place of
the CI a branch with no pull request has not had, and preflight does not run
it again on the same tree.

**Then two readers, each in its own context, on one commit:**

```
pdkit self-review target --issue <n> --whole
```

It prints where upstream's review skill is and which version, the diff of the
whole branch, its commits, the commit under review, what ran locally, and
where to save the review; it starts a round. First it runs the grep,
`maintainer-rules`, on that commit: a **fail** is a rule with no exception,
and no round starts until it is fixed — `target` names the task that owns
each line, and it is fixed as a finding is, below.

1. Dispatch both, together:
   - **Standards: upstream's review.** One `pd-upstream-review`, given what
     `target` printed, as it printed it, and nothing else: not the plan, not
     this session's account of the work. A maintainer's run has neither, and
     a review handed them predicts a review that will not happen.
   - **Spec: the plan.** One `pd-auditor`, given the issue number and the
     base, and nothing else. It runs `pdkit audit` and reads the diff, the
     plan, its tasks and `research.md` in its own context; do not read the
     diff here to hand it over. It asks what upstream's review cannot, since
     a maintainer's run reads no plan and no directory's own rules: what the
     code does otherwise than asked, what nobody asked for, what the plan did
     not anticipate, which test does not test its row, and which added line
     breaks a local rule the plan collected. Upstream's rules are the
     review's alone, and the auditor does not read them: a reader that knows
     the plan excuses what the plan allowed, and a maintainer's run will not.

   Two reports, side by side, never merged into one list and never ranked
   against each other. Code that keeps every rule and does the wrong thing
   passes one and fails the other, and a merged list lets the axis that
   passes hide the one that fails.
2. Record both, whole. The review to the file `target` named on its `save:`
   line, then:

   ```
   pdkit self-review record --issue <n> --whole --report <that file>
   ```

   It refuses a review whose counts disagree with its own bullets. It prints
   the verdict and each open finding with the task that owns its file. The
   auditor's answer to a file beside it, then:

   ```
   pdkit audit record --issue <n> --report <that file>
   ```

   It writes `audit.md` against the commit the tree stands on, the one the
   auditor read.
3. **The spec axis is the person's to decide; the standards axis is not.** Put
   each auditor finding to the person, all in one `question` call, a question
   each: a short header, the finding as the auditor wrote it with its
   `file:line`, and the answer recommended first, `(Recommended)` at the end
   of its label, so that taking it is a yes:
   - **fixed in the code** — recommended for a Q1, Q2 or Q5 finding, and for
     a Q3 the auditor answered `revert the code`;
   - **a plan change** — recommended for a Q3 answered `amend the plan`;
   - **accepted**, with the person's reason.

   A Q3 answered `unclear` goes with no recommendation. A Q4 finding — a
   local rule the added lines break — is not asked: it is fixed, as the
   review's are. The finding is put in the auditor's words, not softened on
   its way to the question. Where the `question` tool is not available, the
   round is one message, the findings numbered, each with its recommended
   answer, and you wait for the reply. Write each decision under its finding in
   `audit.md`; the answer above it stays as it came back. The review's open findings are not
   asked about either: a maintainer's run raises them on the pull request.
4. **Nothing to fix** — the review left nothing open, and no auditor finding
   goes to the code: go on to the move below. The review's questions are
   answered in the body of the pull request, which `/pd:pr` writes, so say
   each to the person now.
5. **Something to fix** — the review's open findings, the auditor's findings
   the person sent to the code, and with them the nits `record` lists apart:
   under a rule, not pre-existing, on a line the change wrote. A nit on our
   own line that cites a rule is one a later run, a maintainer's included, may
   weigh as an `issue:`, as runs of the same skill have; a round that fixes the
   code anyway takes it. Every other nit is left, and so is every nit when
   nothing else is to fix: no round starts for nits alone, since each round
   reads the code fresh, and the code written for a nit is where the next one
   finds its own. A nit marked pre-existing is the drive-by change upstream's
   rules reject.

   Fix them here, one task at a time, as a task is run:
   1. `pdkit task start --issue <n> --task T<k>` for the task that owns the
      file. It accepts a task that is done; from here, writes outside its
      `Owns` are refused.
   2. A `pd-implementer`, briefed as "A finding to fix" in
      `${CLAUDE_PLUGIN_ROOT}/agents/pd-implementer.md`: its task file, the
      findings on its files from both readers as they were recorded, and the
      paths of upstream's rules. Nothing else.
   3. `pdkit receipt write --issue <n> --task T<k>`: the receipt the task has
      was captured before the fix.
   4. `pdkit preflight <n> --only maintainer-rules`, read as step 5 of "Per
      task".
   5. Commit: a conventional subject that says what changed, typed by what
      the commit changes, one `Signed-off-by`. Then the report's `red:` lines
      kept with `pdkit task red`, as in step 7 of "Per task", and `pdkit task
      stop`.

   **The plan decided what; a finding may change how.** A finding is fixed in
   the task that owns its file even where a step of that task sketched the
   code it asks to change. It is a finding about the plan — `pdkit task stop
   --finding`, as "When the plan is wrong" above, and the amendment comes
   before `implemented` — when no live task owns its file, when its fix needs
   a file outside the task's `Owns`, when it would change what the plan
   decided (a requirement, the signature of a frozen interface, a seam, a
   decision the person made), or when the task's `Done when` refuses the fix:
   a command that checks the code's wording. So is an auditor finding the
   person answered `a plan change`.

   Then `target` again: a new commit, a new round of upstream's review. The
   auditor does not read the branch again in this phase: what it found was
   decided, the review reads every fix, and `/pd:audit` reads the branch
   again if it moved.

**Never edit the review to make the record clean,** nor the auditor's answer:
what the person decided goes under a finding, and the answer stays as it came
back. The record is what the review said, and the gates read it. A finding
that looks wrong goes back to `pd-upstream-review` in a new round, with the
code that answers it in the commit; if the review keeps it, it is fixed.
Arguing it away here is how it comes back on the pull request, from a
maintainer.

**The rounds end.** Each open finding `record` prints says whether its line
changed since the review of the round before. One on a line no fix touched is
the same code, read again by a run that weighed it otherwise. It is fixed all
the same, since a maintainer's run may weigh it so too, but count them for the
person. At `review.self_review_rounds` — three by default — the next round is
refused: another one costs what the last one did, and finds fault with the
code the last one wrote. Stop and ask the person. Show what is still open, how
much of it sits on code no fix changed, and how the diff grew since the first
round; whether to go on, amend the plan, or stop is theirs, and going on is
theirs to word:

```
pdkit self-review continue --issue <n> --whole --reason "<what is different this time>"
```

When the review of the commit the branch stands on leaves nothing open, and
every auditor finding is decided and the ones sent to the code are fixed:
`pdkit state <n> --to implemented`, from the issue's tree. The move reads the
review's record, and refuses a review of another commit or one with anything
open; the auditor's findings it leaves to this session, and an undecided one
stays in `audit.md` rather than being skipped quietly.

## A round of fixes

`pdkit next` sends the issue back here when a later phase found something in
the code, because no later phase changes it:

- from `validated`, when `/pd:audit` reported upstream's review of the branch
  open, or the person decided an auditor's finding is fixed in the code:
  `pdkit self-review show --issue <n> --whole` lists the first, `audit.md`
  holds the second;
- from `slices-approved` or `preflight-green`, when `/pd:pr` stopped because
  the review of a pull request found something in its code:
  `pdkit self-review show --issue <n> [--slice <i>]` lists it.

`show` marks the nits the round takes with the open findings `[ours, under a
rule]`, as `record` listed them apart. Show the person the list first. Then
each finding as in step 5 of the review of the branch above: the task that
owns its file, an implementer briefed with the finding, the receipt, the grep,
the commit — and a finding whose fix would change what the plan decided is a
stop report, as there. An auditor's finding answered `a plan change` takes the
amendment above instead. The state does not move: the issue stays where the
finding sent it back from.

Then the review again, on the new commit:

- **Before the cut** (`validated`): the review of the branch above, until
  it leaves nothing open. Then `/pd:audit <n>` reads the branch again, in a
  new session.
- **After the cut**: each slice the fixes touched is verified again,
  `pdkit slice verify --issue <n> --slice <i>`, and `/pd:pr <n> <i>` runs
  from its first step, which cuts the slice's branch again from the fixed
  work and reviews the pull request on it.

## When the phase runs long

`budget.turns.exec_per_task` is per task, because the length of this phase is
the length of the plan. Treat it as a rough mark — the count you would keep of
your own turns is not a precise one. The place to stop is between tasks: after
`task stop`, the next task needs only its task file, and the last one left its
receipt and its commit. Past the mark, take the task in hand to its receipt,
stop it, and ask for a restart; `/pd:exec <issue>` in the new session starts
from `pdkit task list`, which knows where this one stopped. The review of the
branch is a good place for a new session too: every task has its receipt,
`target` reads the branch from git, `pdkit self-review show --issue <n>
--whole` says what the last round left open, and `pdkit audit show --issue
<n>` which commit the auditor's answer read, with the decisions under its
findings in `audit.md`.

## Next

`/pd:validate <issue>` — evidence for what was built, before anything judges it
against the plan. After a round of fixes, `/pd:audit <issue>` before the cut,
`/pd:pr <issue> <slice>` after it.

**In a new session.** Validation looks at the running application and reports
what it saw; the reasoning that produced the code is the one thing it should
not inherit, and running here it would — re-read in full on each turn. The
receipts and the commits are what it needs. `pdkit next <issue>` prints the
line, and so does the summary the session opens with.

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
