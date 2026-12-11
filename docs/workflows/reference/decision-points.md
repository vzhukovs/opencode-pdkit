# Decision points that stay yours

[Workflows](../README.md) › [Reference](README.md)

The plugin stops and waits at exactly nine places, and none of them can be
automated away:

1. What the issue asks for, and its route — triage's questions, asked in rounds,
   each with the answer the plugin recommends, and the record they produce read
   back and confirmed before `issue.md` is written. Running the next command is
   not a confirmation. After a rework, the reviewer's objection and the route
   again; after an escalation, the requirements, read from the issue rather
   than from the fix, and the route again; for an issue on the quickfix
   route that you would rather plan, before any code, whether its route is
   cleared, then the requirements and the route again; and for an answer that
   implied product work, that work's requirements and route.
2. A bug's diagnosis — the hypotheses ranked, added to or ruled out, in one
   round before any is tested; an answer instead of a plan when the cause is
   outside the repository; and a waiver, with your reason, when a bug is
   planned without a diagnosis.
3. How it is built, and the plan's approval — the design's questions in
   rounds, read back and confirmed before any task is written; each finding of
   the plan's critic as a question, with the fix the critic gives recommended
   for one that must change; then the approval, a command you run, once no
   `[NEEDS DECISION]` is left.
4. What the auditor found — each finding of `pd-auditor` at the end of
   `/pd:exec`, after a rebase that touched what the plan stands on, or in
   `/pd:audit`: fixed in the code, a plan change, or accepted with your reason.
5. Slice graph approval.
6. Push confirmation — per branch, in the same turn, never carried over.
7. A review round on an open pull request — each item's decision, asked before
   any code changes and kept with `pdkit pr decisions`; then the replies, every
   draft in full, asked apart from the push.
8. Plan amendments — each one's review in `/pd:plan` when it adds or replaces
   tasks, decided the way the plan's findings are, and its approval, by
   command. Approving one without that review is yours to say, with the reason.
9. Any change to the plugin a record suggests — a check, a rule, a skill's text,
   an entry in `knowledge/` — each candidate `/pd:retro` proposes from one
   issue's record, decided in one round; and what `/pd:knowledge` proposes over
   the whole base.

Three more are decisions the plugin refuses to make rather than waits on: publishing
a review of someone else's pull request, commenting in the upstream tracker, and
posting the findings of an `answered` issue. All three are writes into a project that
is not ours, and all three are refused by the hook rather than gated.

---

**The design** — [3 · Commands](../../specification/03-commands.md)

← [Measuring what a cycle costs](cost.md) · [Reference](README.md) · [Revising what the plugin thinks it knows](knowledge.md) →
