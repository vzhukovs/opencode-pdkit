# /pd:pr — a publish that stopped after its push

`pdkit publish` stopped after the gate let its push through, and the pull
request did not open: GitHub refused it, or the commands were typed one at a
time and stopped there. In the session it stopped in, step 9 finishes it with
the `pdkit pr create` it printed. In a later one the token cannot be counted
on — its TTL ends it, and a session started in the issue's tree revokes it
sooner — and `pdkit next <n>` reads the stop from the journal, which keeps
the spend. Its line says whose publish it is and names
its branch — `slice #<i>'s publish is under way` under a graph, `its publish
is under way` on an issue with no graph, the quickfix route's among them —
that the gate let the push through, and that no pull request on record opens
from it. That publish comes first, before any other slice.

1. **Nothing moves its branch until its pull request is open.** The fork may
   have the commit that was pushed, and `publish` pushes without a lease where
   it opens a pull request: a branch rebased, amended, squashed or rebuilt
   since is refused as not a fast-forward, every time. So no squash — on a
   single branch step 1's `pdkit branch create` checks the branch out as it
   is, and step 2 is skipped — no rebuild with `--force`, no rebase; under a
   graph `pdkit slice materialize` without `--force` takes the branch as it is
   cut. Whether it moved already: `git ls-remote origin refs/heads/<branch>`
   beside `git rev-parse <branch>`. The same commit, or none on the fork: go
   on to step 2. Two commits: **the branch moved since its push**, below.
2. **The record still holds for the commit checked out.** On the branch,
   preflight's two passes take the runs on record for this commit, and the
   review on record is for this commit, this title and this body: the body
   file step 4 wrote under `$PDKIT_HOME/issues/<n>/`. A new body is read by the
   review again, as in step 5.
3. **Steps 7 and 8 again.** The person's yes went with the earlier session's
   token: show the branch, the push command and the whole body, and wait for a
   yes in this turn.
4. **Then step 9's `pdkit publish`**, the same command — with `--slice <i>`
   for a slice. From `preflight-green`, where a stop leaves the issue, it
   reads the preflight record again for the commit checked out; from
   `pr-open`, where another publish has ended since, it earns
   `preflight-green` again first. Its push sends the same commit again, and
   the pull request opens.

## The branch moved since its push

The fork holds the commit the stopped push sent, and the branch stands on
another. `pdkit publish` cannot replace it: its push carries no lease, and
the fork refuses it as not a fast-forward — its refusal names the path below.

- **Moved past a merge**: the slice below merged after the push, so
  `pr create` refused the slice where it was pushed, and `pdkit next` named
  `/pd:resume`, which moved it onto the base branch past the merge. That move
  is what lets it open — as pushed, it would carry the merged slice's commits
  — so the branch's commit is the one that opens. Go on below.
- **Moved any other way** — rebased, amended, squashed or rebuilt since: stop
  and tell the person. The fork and the branch hold two commits, and which one
  opens is theirs to decide; the branch's opens by the path below.

1. **The record for the commit the branch stands on.** It is a new commit:
   preflight's two passes and upstream's review run on it again, steps 3 to 6,
   and the body is read again with it.
2. **The commit the stopped push sent**, read, never typed from memory or
   from a line of this session:

   ```
   git reflog show --format='%H %gs' refs/remotes/origin/<branch>
   git ls-remote origin refs/heads/<branch>
   ```

   The first lists this clone's updates of the branch's remote-tracking ref,
   the latest first; the latest that reads `update by push` is the commit git
   sent when the push went through. The second is what the fork holds. One
   whole commit id in both is `<commit>` below. Two different commits, or
   either missing — the push went from another clone, or somebody pushed
   since — stop, and show the person both.
3. **Steps 7 and 8 again**, for this push: the branch, the commit the fork
   holds and the one that replaces it, the push command below as it will run,
   and the whole body. Wait for a yes in this turn.
4. **Then by hand.** From `pr-open`, where another publish has ended since,
   `pdkit state <n> --to preflight-green` first, which reads the preflight
   record for the commit checked out; a stop leaves the issue
   `preflight-green`, and nothing comes first there.

   ```
   pdkit gate open --issue <n> --branch <branch>
   git push --force-with-lease=refs/heads/<branch>:<commit> origin <branch>
   pdkit pr create --issue <n> --branch <branch> --title "<title>" --body <file>
   ```

   One token covers the push and the pull request, once each, as `publish`'s
   does. The gate lets this forced push through with the token, and only with
   the lease naming the whole commit id; a bare `--force-with-lease`, a
   `--force` or a `+` refspec is refused, token or not. A wrong commit makes
   git refuse the push and leaves the fork as it was: the safe failure, after
   which the token's push is spent and `pdkit gate open` issues another, once
   the commit is read again.

Then its pull request is open like any other, and `pdkit next <n>` names what
comes after it: under a graph a round on an open pull request,
`/pd:resume <n>` for a slice on a merged slice's end, the next slice; on a
single branch the dashboard.
