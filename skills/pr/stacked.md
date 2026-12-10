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
