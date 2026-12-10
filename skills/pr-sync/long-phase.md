# /pd:pr-sync — When the phase runs long

`budget.turns.pr_sync` is per round, and it is a guide, not a count: nothing in
the plugin can tell how many turns a session has taken, and neither can you.
Stop between groups of rows, never inside one. The decisions are kept with
`pdkit pr decisions` before the first fix, a fix is a commit, and a draft reply
should be a file before you stop — `pr reply` takes its body from one anyway.
Then ask for a restart: the new session reads the round's decisions in
`prs/<k>.md` and takes up the threads `pdkit pr threads <k>` still shows open.
