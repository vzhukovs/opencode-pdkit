# Decision points that stay yours

[Workflows](../README.md) › [Reference](README.md)

The plugin stops and waits at exactly six places, and none of them can be automated
away:

1. What the issue asks for, and its route — triage's questions, asked in rounds,
   each with the answer the plugin recommends, and the record they produce read
   back and confirmed before `issue.md` is written. Running the next command is
   not a confirmation.
2. How it is built, and the plan's approval — the design's questions in
   rounds, read back and confirmed before any task is written; each finding of
   the plan's critic as a question, with the fix the critic gives recommended
   for one that must change; then the approval, a command you run, once no
   `[NEEDS DECISION]` is left.
3. Slice graph approval.
4. Push confirmation — per branch, in the same turn, never carried over.
5. Plan amendments — each one's review in `/pd:plan` when it adds or replaces
   tasks, decided the way the plan's findings are, and its approval, by
   command.
6. Anything added to `knowledge/`, whether proposed by `/pd:close` after one issue
   or by `/pd:knowledge` over the whole base.

Three more are decisions the plugin refuses to make rather than waits on: publishing
a review of someone else's pull request, commenting in the upstream tracker, and
posting the findings of an `answered` issue. All three are writes into a project that
is not ours, and all three are refused by the hook rather than gated.

---

**The design** — [3 · Commands](../../specification/03-commands.md)

← [Measuring what a cycle costs](cost.md) · [Reference](README.md) · [Revising what the plugin thinks it knows](knowledge.md) →
