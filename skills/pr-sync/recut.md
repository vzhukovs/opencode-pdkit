# /pd:pr-sync — step 6, a round that changes which files the pull request carries

   The graph says which files each slice carries. `pdkit pr threads` maps a
   thread to a slice by them, and `pdkit pr diff` lists every file the pull
   request carries outside its slice. A round that adds a file, such as a
   test a reviewer asked for, or that gives one of the slice's files back to
   the base, leaves the graph describing a pull request that no longer
   exists. So once the round's fixes are committed, the graph is cut again
   from where they are. The slices stay as the person approved them, the
   files of this one changed as the person decided in step 4, so the state
   does not move.

   - **One slice:** its branch holds the whole change set, so the graph is
     read from it:

     ```
     pdkit slice show --issue <n> --json > <cut.json>
     ```

     In `<cut.json>`, the slice's `files` gain each file the round added and
     lose each one it gave back. Then:

     ```
     pdkit slice set --issue <n> --from <cut.json> --ref <the slice's branch>
     ```

   - **Several slices:** one slice's branch holds one slice, and a graph read
     from it would lack the others. The round's files go into the working
     branch the change set is read from first: on that branch, `git checkout
     <the slice's branch> -- <each file the round changed>`, and a commit.
     Then the same two commands with `--ref <the working branch>`, with the
     slice's `files` edited the same way.

   `slice set` refuses a cut that leaves a changed file in no slice, or keeps
   a file the diff no longer has. Its refusal names the file, and the edit to
   `<cut.json>` is the answer; undoing the round's change to the file is not.

   The slice's verification describes its old files, so step 8 verifies it
   again: `pdkit slice verify --issue <n> --slice <i>`, from its branch, before
   preflight.
