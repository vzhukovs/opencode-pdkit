# /pd:pr — a publish that stopped after its push

`pdkit publish` stopped after the gate let its push through, and the pull
request did not open: GitHub refused it, or the commands were typed one at a
time and stopped there. In the session it stopped in, step 9 finishes it with
the `pdkit pr create` it printed. In a later one the token is gone — every
session start revokes it — and `pdkit next <n>` reads the stop from the
journal, which keeps the spend. Its line says whose publish it is and names
its branch — `slice #<i>'s publish is under way` under a graph, `its publish
is under way` on an issue with no graph, the quickfix route's among them —
that the gate let the push through, and that no pull request on record opens
from it. That publish comes first, before any other slice.

1. **Nothing moves its branch until its pull request is open.** The fork may
   have the commit that was pushed, and `publish` pushes without a lease where
   it opens a pull request: a branch rebased, amended, squashed or rebuilt
   since is refused as not a fast-forward, and no command of pdkit pushes it.
   So no squash — on a single branch step 1's `pdkit branch create` checks the
   branch out as it is, and step 2 is skipped — no rebuild with `--force`, no
   rebase; under a graph `pdkit slice materialize` without `--force` takes the
   branch as it is cut. If the branch moved anyway — `git fetch origin`, then
   `git rev-parse origin/<branch>` beside the branch's own commit — stop and
   tell the person: the fork and the branch hold two commits, and which one
   opens is theirs to decide.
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

Then its pull request is open like any other, and `pdkit next <n>` names what
comes after it: under a graph a round on an open pull request,
`/pd:resume <n>` for a slice on a merged slice's end, the next slice; on a
single branch the dashboard.
