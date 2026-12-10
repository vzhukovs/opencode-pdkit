# /pd:exec — When the phase runs long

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
