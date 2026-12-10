# /pd:pr — When the phase runs long

`budget.turns.pr` is the ceiling — approximate, because nothing counts turns
and you cannot either. Steps 1 to 6 leave their results on disk: the branch,
the squashed commit, the body file, `self-review.json`, `preflight.json`. Past
the ceiling before step 7, stop there and ask for a restart; the new session
picks up at the step that has no result yet. Step 7 is better shown at the start of a session than
at the end of a long one.
