# /pd:resume — step 3, a slice whose pull request merged or closed

   A slice whose pull request merged or closed is not rebased. `pdkit drift`
   keeps it as it is, as every pdkit command does: its work is upstream's now,
   or abandoned. Leave its branch where it is.

   A slice stacked on one that **merged** stands on that slice's end until it
   is moved. Where upstream squashed the merge, the base branch does not have
   the commits it stands on, and drift's line under it says `where #<j>
   ended`: a pull request against `main` would carry them again, and
   `pdkit pr create` and `pdkit publish` refuse it until the branch stands past
   the merge. Move it there with its own commits alone:

   ```
   git rebase --onto upstream/main <the commit its drift line measures from> <its branch>
   ```

   That commit is the `from` of its line in `pdkit drift <n>`: where the slice
   below ended, which every pdkit command reads it from. A plain `git rebase
   upstream/main` would replay the merged slice's commits onto their own
   squash and conflict on them. A conflict in the slice's own commits is
   classified as for any slice. Once moved, drift's line says
   `on upstream/main past the merge`, as it does for a merge that kept the
   slice below's commits; then the branch is rebased as any slice, and
   preflight, verify and its pull request measure it from there, against
   `main`. A line that says where the slice below ended is not known names the
   command that records it: run that, then `pdkit drift <n>` again.

   This is the step `pdkit next <n>` names while such a slice stands on the
   merged slice's end, its pull request open or not. Once it is moved,
   `pdkit next` names `/pd:pr-sync <k>` for one whose pull request is open,
   since its branch no longer stands where the pull request does, and
   `/pd:pr <n>` for one with no pull request yet: it opens against `main`.

   A slice whose branch was pushed and whose pull request never opened — a
   publish that stopped after its push, the slice below merging after it — is
   moved the same: `pr create` refuses it where it was pushed, and this move
   is what lets it open. It pushes nothing, and the fork keeps the commit that
   push sent. `pdkit next` then names `/pd:pr <n>` for the publish under way,
   which replaces that commit by hand, with a push leased on it:
   `pdkit publish`, pushing without a lease, is refused there as not a
   fast-forward.

   A slice stacked on one that **closed** without merging stands on work that
   will not land. Do not move it: moving it drops what it was cut on. Stop, and
   put it to the person: what it carries is a new cut, `/pd:slice <n>`,
   approved again — the step `pdkit next <n>` names for it.
