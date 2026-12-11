# What preflight actually runs

[Workflows](../README.md) › [Reference](README.md)

`pdkit preflight <issue>` runs twenty-seven checks, and on podman-desktop it takes
minutes, because it runs the repository's real scripts. Script names are resolved
from the repository's own `package.json` — there is no `pnpm lint` there, and
`pnpm test` drags in the e2e suite. A tree is tested once: after a squash or a
reworded message, tests, lint, typecheck and schemas take the pass an earlier run
of the issue made on the same tree, and say whose it was — and so do tests, lint
and typecheck with a green `slice verify` of the same tree; a failure is always run
again.

Four results, and the difference between them matters:

| | Meaning |
|---|---|
| **pass** | the check ran and was satisfied |
| **skip** | the check did not run, and the summary says why |
| **warn** | an advisory check found something; it does not block |
| **fail** | blocking, unless the check is advisory (`debug-leftovers`, `quickfix-size`, `pr-body-size`) |

A skip is never a pass. `steps-to-check` skipping because no PR body exists yet
means that check has not run at all.

**`working-tree` is first, and red there invalidates the rest.** The file checks
read the committed diff; the command checks run whatever is on disk. On a clean tree
those are one thing. On a dirty one the report mixes two, and it can go green on a
diff that will not be pushed.

**`e2e-stability` reads the code its series ran on.** A slice that ships the
codified e2e spec passes once `validation.e2e_stability_runs` runs of it went
green in a row on one tree that holds the slice's files — its own, those of
the slices below it, and anything else its branch changes — as the branch has
them. The series the validation ran before the cut holds a slice cut cleanly
from that tree, so the first push runs nothing again, and a squash keeps the
pass. A fix on the branch, or a rebase that changed its files, fails it, naming
the files that differ and the tree:

```
✘ e2e-stability   no series of tests/playwright/src/specs/x.spec.ts ran on the code
                  DESKTOP-12345/1-short-description ships: the latest, 3 green in a
                  row on tree 1a2b3c4d, differs in packages/main/src/a.ts
      → on DESKTOP-12345/1-short-description, from the issue's tree:
        pdkit validate run --issue 12345, then pdkit e2e stability --issue 12345
```

In `/pd:pr-sync` the round runs them there, after a build; before the pull
request is open, `pdkit next` names `/pd:validate`. Runs recorded before runs
kept their tree count for none. A slice that ships no e2e test passes as it
always did, and so does an independent slice beside the one that ships the
spec: a fix to it is not run through the e2e again.

## The two passes

Eleven checks read the PR body, and the body depends on preflight — `Notes for
reviewers` is mandatory exactly when preflight flags something CI cannot judge, and
equally when validation could not demonstrate a step, or the plan named what this
pull request's body must disclose. One pass cannot close that loop, so:

```
pdkit preflight 12345                                   # pass 1, no body
pdkit render prBody --issue 12345 --values v.json --strip-comments > body.md
pdkit preflight 12345 --body-only --body body.md        # pass 2
```

Green on pass 2 is what the gate is issued from. Pass 1 alone is not enough, and
`--body-only` without `--body` is refused rather than reported green.

---

**The design** — [7 · Preflight](../../specification/07-preflight.md), [architecture · The slicer](../../architecture/04-slicer.md)

← [The phases, in order](phases.md) · [Reference](README.md) · [The push gate](push-gate.md) →
