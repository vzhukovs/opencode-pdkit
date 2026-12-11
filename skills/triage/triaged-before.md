# /pd:triage — 0b. Has this issue been triaged before?

Seven different situations, and five of them are this command's:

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
- **The issue is to be planned instead** — the route is `quickfix` and the
  issue still `triaged`: `/pd:quickfix` has not moved it, and no fix is
  written. The move to `planned` refuses the route, which allocates no R-IDs,
  and names this command. On the person's yes, clear the route —
  `pdkit state <n> --to triaged --reason "<why it is planned after all>"`,
  with no `--route` — and continue from section 1, as below; until section 8
  records the route chosen again, `pdkit next` names this command. Once
  `/pd:quickfix` has moved the issue to `quickfix`, the way back is the
  escalation.
- **The answer implied product work** — the issue is `answered`: the findings
  are out, and what they showed calls for a change in the product. That work
  is new scope, and it is settled here as in any triage: continue from section
  1, as below. `pdkit next` names this command when no R-ID is allocated, and
  `/pd:plan` when a triage before the answer allocated them; running this
  command over those is the person's call, when they do not describe the
  work. Section 8's move is from `answered` to `triaged`.
- **No requirement allocated** — the issue is `triaged` on a route that plans,
  and `pdkit state <n>` shows no R-ID: the move into `triaged` was typed, the
  issue was adopted there, or a move back from a plan that had none brought
  it here. The move to `planned` refuses it and names this command. Where
  `issue.md` holds a requirement table the person agreed, read it back, and
  on their yes section 8 allocates one R-ID per row, in the table's order,
  and renders nothing; otherwise continue from section 1. Where the route is
  on record it stands, and section 8 makes no move: the move from `triaged`
  to itself is refused over a route on record. Where a move back cleared it,
  the move is from `triaged` to itself, as after a rework.
- **The earlier run was wrong from the start** — the issue was read as
  something it is not, or the scouts mapped the wrong package. Then nothing on
  disk is worth keeping, and starting over is `/pd:reset <n>`, which forgets
  this issue and no other.

The person decides which: ask it as one question, in the form section 6
describes, with the situation the record points to as your recommendation —
`pdkit journal --issue <n>` shows the last move and its reason. Recommend a
reset only with the evidence that the record is wrong — it is the one of the
seven that discards, and the pull request it will not close is the person's to
think about.

**After an escalation, a quickfix route cleared, or an answer, the triage
runs whole.** The quickfix route allocates no R-IDs, nor does a triage that
ends in an answer from `new`, and nothing but this command allocates them, so
what it settles is what the work is meant to do. After an escalation, not what
the fix does: R-IDs read off a diff already written describe what was built
rather than what was required, and the whole trace confirms itself. After an
answer, the product's work, not the report's: what the product should do about
the cause the answer measured.

- **The code on the branch is evidence, not the answer.** After an
  escalation it shows where the behavior lives, what the change had to reach,
  and why it outgrew the route; give one scout of section 2 the branch's diff
  against main, to map with the rest. A requirement comes from the issue, the
  prior context or the person. One only the code says is `[inferred]`, and a
  question in section 6 like any other. With the route cleared before any
  code there is no branch: `research.md` holds the first triage's map, and
  one more scout goes only to a fact a question turns on that it does not
  hold.
- **After an answer, its findings are evidence.** `findings.md` and the
  captures under `validation/` say where the cause is and what the product
  shows of it; give one scout of section 2 the question of where the product
  would say or do something about it. A requirement comes from the issue, the
  findings, the prior context or the person. One only the findings suggest
  is `[inferred]`, and a question in section 6 like any other.
- **What the first triage decided is evidence too.** Each answer under its
  `## Decisions` in `issue.md` is your recommended answer to the same question
  this time, the first triage its evidence — unless the fix or the answer
  showed it wrong, and then the question says what it showed. A triage that
  found the answer itself, from `new`, wrote no `issue.md`, and its questions
  are asked afresh. After the quickfix route its `## Requirements` has no
  R-IDs, and section 4 drafts the requirements again, from the issue, the
  prior context and those answers. After an answer it may hold the first
  triage's R-IDs: they stay on the record, since nothing withdraws an R-ID
  before the freeze, and the plan lists and covers each one beside the new.
  Where one no longer describes the work, say so to the person before section
  8 adds to them. Section 8 renders
  `issue.md` again, over them and over the `## Tests` list `/pd:quickfix`
  added at its end after an escalation: the cases are in the branch's tests,
  and a plan lists its own.
- **The route is the last question of section 6 again**, recommended from
  what the fix showed, from why the person cleared it, or from the product
  work. Section 8 allocates R-IDs on it — none if the person keeps
  `quickfix` — and its move is from `triaged` to itself, or from `answered`
  to `triaged` after an answer, with `--route` and `--reason`: accepted
  because the route was cleared or the answer given, and the move that
  records the one chosen.
