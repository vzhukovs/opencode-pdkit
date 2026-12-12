# /pd:pr-sync — step 7

7. **Cascade.** If a fix touched a slice something else is stacked on:
   `pdkit slice cascade --issue <n> --from <i>`. It rebases the dependants and
   verifies them again, and marks anything that stopped being standalone rather
   than rebasing it into a lie. A rebase that conflicts is aborted, and
   `conflicts: #<i>` names the slice it stopped at: that slice and every one
   after it did not move. Rebase that slice's branch onto its base yourself and
   resolve each conflict as `/pd:resume` does in its step 3 — classified by
   `pd-conflict-analyst`, one in code re-applied by an implementer under the
   task that owns the file, a semantic one stopped for an amendment, each
   journaled with `pdkit journal conflict` — then run the cascade again.

   It never restacks onto a slice whose pull request merged or closed. That
   slice is `kept as it is`, and one stacked on it `stands on` it, held where
   it stands, with a line that names the way on. Above a merged slice it is
   `/pd:resume`, which moves the branch onto upstream past the merge, outside
   this round: the push this round makes goes to the branch as it stands.
   Above a closed one it is a new cut, `/pd:slice`, which is the person's to
   decide: say so, and leave the branch alone.
