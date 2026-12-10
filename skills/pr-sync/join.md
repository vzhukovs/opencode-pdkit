# /pd:pr-sync — step 3, the seventh outcome

   **A seventh: the reviewer wants pull requests joined.** "These depend on each
   other and merging one breaks main; make it one PR with N commits." That is
   a re-cut, not an edit on any of the branches. It is
   one row, decided with the person, and carried out through `/pd:slice`'s
   "Joining slices that are already out": `pdkit slice join`, the graph
   approved again, the joined slice published by `/pd:pr` as a new pull request.
   Only then, back here, each old pull request is closed with a comment that
   points at the new one:

   ```
   pdkit pr supersede <old> --by <new> --body <comment.md>             shown to the person
   pdkit gate open --issue <n> --pr <old> --kind reply
   pdkit pr supersede <old> --by <new> --body <comment.md> --confirm
   ```

   The reply to the reviewer who asked goes on the thread or review where they
   asked, and links the new pull request. Their review threads do not move by
   themselves, so a reviewer who has to find their own comments again reviews
   it as new work.
