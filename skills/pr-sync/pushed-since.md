# /pd:pr-sync — step 9, commits somebody else pushed

   A maintainer can push to the pull request's branch when the author allows
   edits, and so can the person from another clone. The push replaces the
   branch, so whatever of theirs the local branch lacks is gone from the pull
   request afterwards, and nothing on GitHub says it was there.

   **Pushed since our last push, and not in the local branch.** `pdkit pr
   diff` lists each such commit with its subject and author, and `pdkit
   publish --pr` refuses the push before any token while one is left. Show
   the person the list, and ask how to bring them in. The choice is theirs,
   among the commands `pdkit pr diff` printed for where the branch stands:

   - a rebase onto the pull request's head, when the branch builds on our last
     push: their commits stay as they are, and the round's go on top;
   - their commits taken onto the branch with `git cherry-pick`, when it was
     rewritten since — an amend, the rebase of `/pd:resume` — and a rebase onto
     their head would replay what the rewrite replaced;
   - a merge of the head, which fits either.

   A commit of theirs that conflicts with the round's is resolved with the
   person, never by dropping their side. The commit has changed by then, so
   preflight runs again, both passes, with upstream's review between them, as
   in step 8; then `pdkit pr diff <k>` again, shown in full, and the question
   about the push after it.

   pdkit has no command that drops such commits. One the person wants gone —
   their own, pushed from another clone and since rewritten here — is an
   option pdkit does not support: say so, and do not push around the refusal.

   **No push of ours on record.** A pull request opened before pdkit kept its
   pushes, or adopted, has none until its first `pdkit publish --pr`. `pdkit pr
   diff` then measures from the head step 1's `pdkit pr refresh` read, and
   lists what the push would drop that it takes as ours only because that
   refresh read it, each commit with its author. Nothing else tells whose they
   are, so read the authors with the person before asking about the push: a
   commit that is not theirs is brought in as above; one that is theirs,
   rewritten in the branch since, is what the push replaces. With no refresh
   on record either, `pdkit publish --pr` refuses a push that would drop
   anything until `pdkit pr refresh <k>` has run.
