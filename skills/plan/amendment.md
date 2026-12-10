# /pd:plan — Reviewing an amendment

An amendment comes from three places: `/pd:exec`, when tasks stop on the plan;
`/pd:pr-sync`, when a reviewer asks for what changes something the plan
decided; and `/pd:resume`, when upstream's code moved something it decided.
Its tasks replace or add to the plan's, and until the person approves it they
are only in `amendments/A<k>.md`. One that adds or replaces tasks is reviewed here before
the approval, as a plan is; one that only changes the requirement table goes
straight to the person. `pdkit next` says which step it is at.

The round is sections 4 to 6, over the amendment rather than the plan:

1. `pdkit plan probe <n> --amendment A<k>`, from the main checkout, when its
   commands have not run.
2. `pdkit plan snapshot <n>`, then `pdkit plan brief <n> --amendment A<k>`,
   passed as printed: one critic, over the amendment's tasks, with the plan
   they land in as context. No areas and no delta.
3. The report, `pdkit plan reviewed <n>`, and its findings in rounds, as in
   section 5.
4. The revision applies the decisions to the amendment — its task blocks under
   `## Slices affected`, their Owns, Done when, Tests and Steps — and not to
   `plan.md`, which only the approval writes. `pdkit plan probe <n>
   --amendment A<k>` again for a command that changed, then `pdkit plan revised
   <n>`, which records where the decisions went and prints the step after:
   another round over the amendment, or its approval.
5. The approval is the person's: `pdkit amendment approve A<k> --issue <n>
   --by <who>`. It runs the mechanical checks on the amendment's tasks,
   applies its requirement table and writes its tasks into `plan.md` and
   `tasks/`. Then `/pd:exec <n>`, in a new session.

The design of section 2 and the decisions of triage hold for an amendment as
for the plan: one that departs from them is an A item.
