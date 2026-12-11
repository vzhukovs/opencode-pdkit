# /pd:pr-sync — step 6, a squash a reviewer asked for

   Upstream asks for each round of review to stay visible as new commits, so
   the history is squashed only when a reviewer asks for it.

   **Every round's fixes are on the slice's branch.** The working branch the
   slice was cut from stopped at the cut, and the cut on record is a commit of
   it. A squash is made on the slice's branch, never rebuilt from the cut on
   record: rebuilt from it alone, the branch loses every fix since the cut,
   and the next push takes them off the pull request. `pdkit slice
   materialize --force` refuses such a rebuild.

   - **A slice of one commit** is squashed where it stands, the repository's
     way, under the subject the pull request was published with:

     ```
     git reset --soft $(git merge-base HEAD <base>) && git commit
     ```

     `<base>` is the base the slice is cut on: `upstream/main`, or for a
     slice stacked on another, that slice's branch, even when its pull
     request opens against `main`. The merge-base is where the branch forked
     from it, so nothing under the branch moves, and a stacked slice does not
     take the slice below into its commit. A reset to `<base>` itself, once
     the base has moved on, would put the base's newer commits into the squash
     as reverted.

   - **A slice with `commits`** keeps a commit per group, with each fix
     folded into the group whose files it changed. That is a rebuild, from a
     cut that holds the fixes: the graph cut again from the slice's branch,
     then the branch rebuilt from it:

     ```
     pdkit slice show --issue <n> --json > <cut.json>
     pdkit slice set --issue <n> --from <cut.json> --ref <the slice's branch>
     pdkit slice materialize --issue <n> --slice <i> --force
     ```

     With several slices the graph cannot be read from one slice's branch,
     and `slice set` refuses it. Run the last line alone first: its refusal
     names the working branch the fixes go into, and the cut from there.

     A rebuild starts from the base as it is today. Where the base moved
     under the slice it does not apply, and the branch stays as it was:
     rebase the branch onto the base first, each conflict resolved as
     `/pd:resume` resolves one, then cut and rebuild again.

   Either way the push replaces the pull request's commits. Step 8 reads the
   result again, and step 9 pushes it through `pdkit publish --pr`, with the
   lease on the head it measured.
