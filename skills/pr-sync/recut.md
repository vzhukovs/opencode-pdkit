# /pd:pr-sync — step 6, a round that changes which files the pull request carries

   The graph says which files each slice carries. `pdkit pr threads` maps a
   thread to a slice by them, and `pdkit pr diff` lists every file the pull
   request carries outside its slice. A round that adds a file, such as a
   test a reviewer asked for, or that gives one of the slice's files back to
   the base, leaves the graph describing a pull request that no longer
   exists. So once the round's fixes are committed, the graph is cut again
   from where they are:

   ```
   pdkit slice re-cut --issue <n> --slice <i>
   ```

   It reads the slice's files from its branch: a file the round added is the
   slice's now, and one it gave back is not. A file counts as given back only
   if a commit on the branch touches it or the branch's cut wrote it, and as
   added only if the cut did not write it. The cut is read from the slice's
   record of it; for a branch cut before the record, from the branch's
   reflog, or else from its first commit over its base. A cut read from the
   reflog is recorded, and the re-cut says so. One read from the first commit
   is not, and the re-cut says that in a line: a file that commit wrote,
   given back and dropped, is refused if a later round changes it again,
   until a rebuild records the cut, which the line names. That rebuild folds
   the round's commits into the slice's, and the push after it puts that on
   the pull request, so tell the person what the line says and run the
   rebuild only on their word.

   A branch cut for other files is refused, naming the file and
   `pdkit slice materialize --force` first: a join or a split can leave a
   slice on the branch of a slice before it until the slice is cut. The
   refusal also names the cut by hand: for a file a round on this branch gave
   back where a squash left no commit to show it, which the rebuild would put
   back, and, when the cut was read from the first commit, for a round's file
   an amend folded into it, or a file a round gave back, a re-cut dropped and
   a later round changed again, with the rebuild after it that records the
   cut. Take that way only when you know a round on this branch did so.

   The slices, their order, the pull request each carries, the deviation the
   person approved and a joined slice's commits stay as they were. The files
   of this one changed as the person decided in step 4, so the state does not
   move, and the command moves none. It rebuilds nothing either: the round's
   commits stay on the pull request as they are. With several slices it puts
   a commit on the working branch, laying the branch's files over it, since
   one slice's branch is not the whole change set. A slice whose pull request
   merged or closed is kept as it is, and the output says so: its files are
   upstream's now, or abandoned, and they hold up nothing.

   It refuses a file another slice owns — two branches changing one file, a
   file that moved between slices, a fix of the slice above made on the
   branch below — naming the file and both slices. The answer is the change
   moved to the branch whose file it is, not an edit to the graph: a file
   that moves between slices is a new cut, `/pd:slice`'s. A file the round
   added, in a slice published as several commits, joins the commit of its
   layer; where no one commit is of that layer, the refusal says so, and the
   file is placed by hand: `pdkit slice show --issue <n> --json > <cut.json>`,
   the file put in one commit's files, and `pdkit slice set --issue <n> --from
   <cut.json> --ref <the slice's branch>` — with several slices, `--ref` the
   working branch, once the round's files are brought into it with `git
   checkout <the slice's branch> -- <file>` and a commit.

   The slice's verification describes its old files, so step 8 verifies it
   again: `pdkit slice verify --issue <n> --slice <i>`, from its branch, before
   preflight.
