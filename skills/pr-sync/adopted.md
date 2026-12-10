# /pd:pr-sync — step 1a

1a. **Adopted issue, first round: upstream's review.** If `pdkit state <n>`
   shows `adopted`, no plan critic, no slicer and no review of the branch ever
   looked at this work. Section 1 violations are most likely here: several
   concerns in one PR, tests changed together with their implementation,
   drive-by edits. A grep does not see them. So, once per pull request, run
   the review of step 8 now, on the local tree — not `refs/pull/<k>/head`:
   after `/pd:resume` the rebased branch is not pushed yet — with the title
   and the body the pull request has on GitHub. Its open findings are rows in
   step 4, with source `self`.

   No threads go to the review. The threads are already this round's agenda,
   and the review exists to find what they missed. If the record of the
   pull request already holds a review by upstream's skill, skip this step.
