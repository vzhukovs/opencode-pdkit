# /pd:pr-sync — step 5

5. **Amendments.** A row decided to change what the plan decided is an
   amendment, and nothing is edited for it until the person has approved it.
   An amendment applied quietly turns the plan into a record of what happened
   rather than a statement of what was intended. Two sizes, as in `/pd:exec`:

   - **Requirements only** — a requirement reworded, withdrawn or superseded,
     and no task added or replaced: `pdkit amendment new --issue <n> --values
     <f>`, every requirement it touches a row of `rows` — `{"rid": "R7" |
     ["R2", "R6"], "change": …, "detail": …}`, change being `added`,
     `withdrawn`, `unchanged`, `superseded by R<k>` or `replaced by R<k>`.
     Never finish the table by hand: approval applies it to the issue's R-IDs
     and to plan.md. The person approves it here: `pdkit amendment approve
     A<k> --issue <n> --by <who>`.
   - **A task added or replaced** — a requirement the reviewer added needs a
     task that satisfies it, since approval refuses an R-ID no live task
     carries, and a changed one usually changes one. The task goes under
     `Slices affected` in exactly a plan's shape, its heading naming what it
     replaces, the next free T-ID, no ID reused:

     ```
     ### T5 (replaces T2): <title>
     - Satisfies: R1, R7
     - Owns: packages/main/src/index.ts
     - Done when: `pnpm typecheck:main && pnpm exec eslint packages/main/src/index.ts && npx vitest run packages/main/src/index.spec.ts` -> exit 0
     - Tests:
       | <case> | <when> | <asserts> | <fails without the change because> |
     - Steps:
       1. <step>
     ```

     `pdkit plan probe <n> --amendment A<k>` runs its commands. Then it is
     reviewed as a plan, `/pd:plan <n>` in a new session — `pdkit next <n>`
     names the step — and approved there; its tasks run in `/pd:exec <n>`,
     red before green, in the session after that; and the round comes back
     here, `/pd:pr-sync <k>`, reading what this one decided from
     `prs/<k>.md`. `pdkit amendment approve` refuses it until its review is
     applied, unless the person approves it without one and says why.

   The rows that do not wait on the amendment carry on this round. Mark the
   others `blocked by A<k>`, as a blocker's rows are marked.
