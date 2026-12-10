# /pd:exec — When the plan is wrong: the amendment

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
