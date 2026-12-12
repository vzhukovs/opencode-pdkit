# /pd:pr — step 9, a stacked slice

   On a stacked slice the pull request opens against **its base branch**, not
   `main` — `publish` and `pdkit pr create` take it from the graph, so there is
   nothing to pass. `publish` checks that base before it pushes. Against `main` the diff would carry the previous slice's work, and the
   reviewer would be reading two changes believing they are one.

   **From a fork, that base usually does not exist.** The base of a pull
   request is a branch of the repository it opens against, and a slice branch
   lives in your fork — so a stack is only expressible when the branches and
   the pull requests share a repository. `pdkit pr create` checks upstream for
   the base and refuses before the token is spent when it is not there. Two
   honest ways past it, and neither is a different spelling of the command:

   - **Wait.** Merge the slice below, then open this one. Cleanest, and free if
     the review is not urgent.
   - **`--base main` (on `publish` or `pr create`), and say so in the body.** The diff will carry the other
     slice until it lands. Then `What does this PR do?` has to state that
     first, name the pull request it depends on, and list the files this one
     actually adds — otherwise the body describes a diff the reviewer is not
     looking at.

   `pdkit slice set` warns about this at the cut, which is the last point where
   choosing independence is still cheap.

   **Once the slice below merged** — `pdkit pr refresh <k>` reads it so — the
   branch below is no longer this one's base. The pull request opens against
   `main` from where the branch stands, which preflight measured: past the
   merge, it carries this slice's commits alone. Still on the merged slice's
   end, where upstream squashed it, it would carry that slice's commits again,
   and `publish` refuses it, naming `/pd:resume <n>`, which moves the branch
   past the merge; then this step runs again. **Once it closed without
   merging**, its work will not land, and the cut approved stands this slice
   on it: the refusal names a new cut, `/pd:slice <n>`, wherever the branch
   stands. Whether to open a branch already cut as it stands instead — on the
   closed slice's end, with that work — on `--base main` with the body saying
   so, is the person's to decide.
