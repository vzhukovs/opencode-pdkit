# 4. Validating against the running application

[Workflows](README.md) › Part II — Proving it works · [Sessions and models](#sessions-and-models)

Between `/pd:exec` and `/pd:audit`, and the only phase that looks at the
application rather than at the code.

```
/pd:validate 12345    → evidence, an e2e candidate, and validation.md
```

What happens under that line:

```
pdkit validate steps  --issue 12345          requirements, Done when, e2e decision
pdkit validate launch --issue 12345 [--build]  the app, with CDP on
                                             → Playwright MCP attaches here
pdkit validate attach --issue 12345 --title … --evidence shot.png --observed "4.6:1"
pdkit validate codify --issue 12345 --spec tests/playwright/src/specs/x.spec.ts
                                             then the spec committed
pdkit validate run    --issue 12345          the run PASS rests on
pdkit e2e stability   --issue 12345          three in a row, stopping at the first red
pdkit validate finish --issue 12345          outcome, the tree it ran on, validation.md,
                                             transition
pdkit validate stop   --issue 12345
```

**A validation stands for the tree it ran on.** `finish` runs in the issue's
tree and keeps the commit the branch stands on and that commit's tree. Before
the cut, a fix after it — an audit finding sent to `/pd:exec`, an amendment's
tasks — makes another tree, and `pdkit next 12345` names `/pd:validate 12345`
again before `/pd:audit`, while `pdkit state 12345 --to audited` refuses the
move. That run starts from `validated`: the build again, the codified e2e and
its stability, and the steps whose scenario the change touched; its `finish`
records the new tree and moves nothing. A squash keeps the tree, and nothing
runs again for it.

**And a finish stands on what ran on that tree.** Each step, each
`validate run` and each run of the series keeps the tree the issue's tree
stood on when it was recorded, and `finish` asks for what ran on its own: with
a spec codified, a green `validate run` and the series there — so the spec is
committed before them, since a run before the commit ran on the tree without
it; with none, from `validated`, a step attached there with an artefact or a
run. Short of that it refuses, naming what to run, and keeps nothing. Every
other step is carried over, not refused — a change need not touch every
scenario — and `validation.md` lists it under `Carried over`, with the tree it
was measured on. A step that failed is set aside only for one attached after
it: its re-run.

**PASS is an attached artefact, not a claim.** `attach` has no `--status`: a
captured run produces pass or fail, a screenshot with an observation produces
`observed`, and a step with neither is `unverified`. There is no input through
which "I read the code and it looks right" becomes a pass.

**The promise is narrower than it sounds, on purpose.** No code here can confirm
that what appeared on screen was correct. PASS means an artefact was captured;
whether the artefact shows the right thing stays with you and the reviewer.

**`unverified` does not stop the pipeline.** Without Playwright there would be no
way out of `implemented`, and a gate that expensive gets routed around. What stops
the gap from vanishing is the other end: `validation-evidence` in preflight refuses
a pull request body that does not name the undemonstrated steps under `Notes for
reviewers`. An unverified step nobody mentions reads exactly like a verified one.

**The screenshots go into the pull request that changes what they show.** On
`/pd:pr`, `ui-evidence` lists them, with their files, beside the components the
pull request changes. Nothing in the plugin can upload an image to GitHub, so you
drag each into a comment box there and hand the session the link it writes,
before upstream's review reads the body; a placeholder left in, or a screenshot
promised for later, does not pass.

**A new e2e test runs three times in a row before it counts**, and the series
counts for the code it ran on: preflight takes it for a pull request only on a
tree that holds the files the pull request ships as its branch has them. Edit
the test afterwards, or fix the code it drives — after the cut a fix lands on
the slice's branch — and preflight fails asking for a re-run rather than passing
on a stale series. The series this phase ran before the cut stands for a slice
cut cleanly from its tree, so the first push runs nothing again. A flake carried
into someone else's repository is the worst thing this workflow can deliver.

**After the cut, this phase is a build and a few runs of one spec.** When a fix
lands on the branch of the slice that ships the codified spec, `pdkit next`
names `/pd:validate` before `/pd:pr`, and the run is the e2e and its series on
that branch, with a step driven only where the change touched a scenario the
e2e does not drive. In a review round, `/pd:pr-sync` runs the e2e itself at its
preflight step, and no new session of this phase is needed.

## Sessions and models

Where each step runs and on which model — the columns are explained in
[Which session, which model](reference/sessions.md#which-session-which-model).

What you type, session by session — `/clear` starts the next one:

```
/clear
/pd:validate 12345                  Playwright MCP from your global config

/clear
/pd:audit 12345
```

| Step | Session | Default model | Subagents |
|---|---|---|---|
| `/pd:validate 12345` | **new** · issue tree | `terra#medium` | `pd-validator` · `terra#medium` |
| next: `/pd:audit 12345` | **new** · issue tree | `opus#high` | `pd-auditor` · `sol#high` and `pd-upstream-review` · `opus#high`, each when the branch moved since `/pd:exec` read it |

Playwright MCP is a server of the session, not of the agent, and comes from
Open Code's global config: added there once with `--global`, every session has
it, the issue tree's included, and of the plugin's agents only `pd-validator`
is given its tools ([configuration · MCP servers](../configuration/06-mcp-servers.md)).
The `pdkit validate …` lines above are what the skill runs.

---

**The design** — [`/pd:validate`](../specification/04-contracts/validate.md), [8.2 · How Playwright reaches an Electron application](../specification/08-mcp-servers.md#82-how-playwright-reaches-an-electron-application), [architecture · Validation](../architecture/05-validation.md)

← [3 · A feature, cut into several pull requests](03-feature-in-several-prs.md) · [Contents](README.md) · [5 · Work that was already tried and reverted](05-tried-and-reverted.md) →
