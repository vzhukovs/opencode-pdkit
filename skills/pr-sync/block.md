# /pd:pr-sync — step 4b

4b. **A `block` row, once decided.** Nothing about it is edited on this branch.

   ```
   pdkit issue draft-blocker <n> --what "<what it carries>" --pr <k> \
     --raised-by <who> --url <comment> [--prior <branch>]
   ```

   This writes the upstream issue draft into `blockers/`. Give the person its
   path. **Opening the issue is theirs:** `gh issue create` is denied at the
   hook. When they come back with its number:

   ```
   pdkit issue block <n> --by <new issue> --reason "<what it carries>"
   ```

   From then on, `next`, `state` and `pr list` say what this issue waits on.
   The new issue is worked **in a new session**, starting from triage. Hand
   the person the exact message to start it with, the invocation line first
   and the prior context after it:

   ```
   /pd:triage <new issue>
   Requested by <who> on #<k> as a PR to land before it: <url>
   Prior work: <branch>, written and tested under DESKTOP-<n>. Reuse it, but
   plan, verify and preflight it from scratch under this issue.
   ```

   Prior work exists when the code it carries was already written under this
   issue, as it is when the reviewer asks for a part of the pull request in
   front of them to land first. The new issue gets its own
   `DESKTOP-<new>/…` branch: pdkit refuses a tree that belongs to another
   issue, so the code is carried over by cherry-pick during `/pd:exec`, not by
   working on the old branch.

   Then this round carries on without the blocked rows. The replies for those
   rows say the work was split out, name the new issue once it exists, and
   say that this pull request will be rebased after it merges.
