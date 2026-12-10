# /pd:triage — 0b. Has this issue been triaged before?

Three different situations, and only one of them is this command's:

- **Continuing** — the record is right and the work just stopped. `/pd:resume
  <n>`, not a second triage.
- **The review rejected the approach** — `pdkit issue rework <n> --reason
  "<what was refused>"`. It lands back on `triaged` with the pull request left
  open, the route cleared and requirements thawed, and the objection becomes a
  `[review]` requirement. Continue from section 1 after it. When
  `/pd:pr-sync` ran the rework, `pdkit next` names this command, and the
  reviewer's words come after the number as prior context: the rework is
  done, and this is the triage after it.
- **The earlier run was wrong from the start** — the issue was read as
  something it is not, or the scouts mapped the wrong package. Then nothing on
  disk is worth keeping, and starting over is `/pd:reset <n>`, which forgets
  this issue and no other.

The person decides which: ask it as one question, in the form section 6
describes, with the situation the record points to as your recommendation. Recommend a reset only with the evidence that the record is
wrong — it is the one of the three that discards, and the pull request it will
not close is the person's to think about.
