# /pd:triage — 5a. On the redo route only

Work that was landed and backed out is not ordinary work with more history
attached. The reason it was reverted is a requirement, and it was written down
at the time — rediscovering it by re-implementing is what this route exists to
prevent.

```
pdkit issue history <n>
```

One call brings back the attempt, the pull request that reverted it, how long
it lived in the base branch, what reviewers said, what merged in those files
afterwards, and what could not be established. It writes `archaeology.json`,
and **`pdkit` refuses to leave `triaged` on this route until that file
exists** — not as ceremony: the ordering in scenario 10 is the whole point of
the route, and an ordering held by a sentence in a prompt is an ordering.

Then dispatch `pd-archaeologist` with the issue number. It reads the facts and
answers what they cannot: why it was reverted, what reviewers objected to,
whether that objection still applies, and what this attempt has to do
differently. Its report goes in `archaeology.md`.

Two things to carry into the requirements, and they are easy to lose:

- **The regression is a requirement too.** Whatever the revert was filed
  against belongs in the R-set alongside the original ask, or the redo lands
  and is reverted for the same reason.
- **A blocking objection to the approach means the plan is different, not
  longer.** If a reviewer said "this seems really hacky, it should not be
  merged", re-submitting the same approach with better tests is a slower way to
  be reverted again.

Whether the objection still holds, and what this attempt does differently, are
questions for section 6. `pd-archaeologist`'s answers are your recommendations
there, with its evidence; the person decides.
