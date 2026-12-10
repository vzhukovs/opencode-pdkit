# /pd:triage — 0b. Has this issue been triaged before?

Four different situations, and two of them are this command's:

- **Continuing** — the record is right and the work just stopped. `/pd:resume
  <n>`, not a second triage.
- **The review rejected the approach** — `pdkit issue rework <n> --reason
  "<what was refused>"`. It lands back on `triaged` with the pull request left
  open, the route cleared and requirements thawed, and the objection becomes a
  `[review]` requirement. Continue from section 1 after it. When
  `/pd:pr-sync` ran the rework, `pdkit next` names this command, and the
  reviewer's words come after the number as prior context: the rework is
  done, and this is the triage after it.
- **The quickfix outgrew its route** — `pdkit issue escalate <n>`, run by
  `/pd:quickfix`. It lands back on `triaged` with the route cleared and the
  branch left where it is, and `pdkit next` names this command: the
  escalation is done, and this is the triage after it. Continue from section
  1, as below.
- **The earlier run was wrong from the start** — the issue was read as
  something it is not, or the scouts mapped the wrong package. Then nothing on
  disk is worth keeping, and starting over is `/pd:reset <n>`, which forgets
  this issue and no other.

The person decides which: ask it as one question, in the form section 6
describes, with the situation the record points to as your recommendation —
`pdkit journal --issue <n>` shows the last move and its reason. Recommend a
reset only with the evidence that the record is wrong — it is the one of the
four that discards, and the pull request it will not close is the person's to
think about.

**After an escalation the triage runs whole.** The quickfix route allocates
no R-IDs, and nothing but this command allocates them, so what it settles is
what the fix was meant to do, not what it does: R-IDs read off a diff already
written describe what was built rather than what was required, and the whole
trace confirms itself.

- **The code on the branch is evidence, not the answer.** It shows where the
  behavior lives, what the change had to reach, and why it outgrew the route;
  give one scout of section 2 the branch's diff against main, to map with the
  rest. A requirement comes from the issue, the prior context or the person.
  One only the code says is `[inferred]`, and a question in section 6 like
  any other.
- **What the first triage decided is evidence too.** Each answer under its
  `## Decisions` in `issue.md` is your recommended answer to the same question
  this time, the first triage its evidence — unless the fix showed it wrong,
  and then the question says what the code showed. Section 8 renders
  `issue.md` again, over them and over the `## Tests` list `/pd:quickfix`
  added at its end: the cases are in the branch's tests, and a plan lists its
  own.
- **The route is the last question of section 6 again**, recommended from
  what the fix showed. Section 8 allocates R-IDs on it — none if the person
  keeps `quickfix` — and its move is from `triaged` to itself, with `--route`
  and `--reason`: accepted because the escalation cleared the route, and the
  move that records the one chosen again.
