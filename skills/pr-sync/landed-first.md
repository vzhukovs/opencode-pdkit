# /pd:pr-sync — step 3, the sixth outcome

   **A sixth: the reviewer wants something landed first.** "This should be its
   own PR, before this one." Before offering anything, compare the files that
   change would touch with the files of the existing slices
   (`pdkit slice show --issue <n>` lists them):

   - **No file in common.** It can be a new slice of this issue, through an
     amendment, like any other plan change.
   - **A file in common.** This issue cannot hold it. A slice is the diff
     restricted to its files, so one file has one slice, and two pull requests
     changing the same file one after the other are not something the slice
     model can express. It is `block`: a separate upstream issue that must merge
     first, and this pull request waits for it. Do not offer "a new slice under
     this issue" here, and do not offer stacking: neither has a command behind
     it, and both end in refusals, after the work is done.

   Rows that only make sense once the blocker has merged are marked
   `blocked by <row>`. Everything else in the table still moves this round.
