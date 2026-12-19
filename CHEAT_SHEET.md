# Cheat sheet

How to drive the plugin: what to run, in what order, what each step needs before
it will run, and what to do when something refuses you.

| For the long answer | Read |
|---|---|
| every scenario, in full, one file each | [`docs/workflows/`](docs/workflows/README.md) |
| sessions, models, thresholds, the push gate — the reference half of the manual | [`docs/workflows/reference/`](docs/workflows/reference/README.md) |
| what a step guarantees, and why it stops there | [`docs/specification/`](docs/specification/README.md) |
| the same design in five minutes | [`docs/architecture/`](docs/architecture/README.md) |
| config keys and what each decides | [`docs/configuration/`](docs/configuration/README.md) |
| installing, and what is proven against a live repository | [`README.md`](README.md) |

---

## Before you start

```bash
pdkit init                      # state directory, config, package map
pdkit doctor                    # what is missing, and what degrades without it
pdkit doctor --gate-selftest    # the only check that answers "is the gate on"
```

Every `pdkit` line on this sheet is typed in the Open Code session as `!pdkit …`
— a line that starts with `!` goes to the shell, not to the model, and the
plugin puts `pdkit` on that shell's PATH — or in a terminal of your own, with
`bin/pdkit` of a clone at the plugin's version.

Five things must already be true. `doctor` tells you which one is not:

- `gh` installed and authenticated
- one clone, two remotes — `origin` is **your fork**, `upstream` is podman-desktop
- `upstream` fetched, so `upstream/main` carries upstream's review skill,
  `.agents/skills/review-podman-desktop` — the plugin reviews against nothing else
- the repository installed and built once (`pnpm install`, `pnpm build`)
- `pdkit init` run, so `$PDKIT_HOME` and the package map exist

Run `--gate-selftest` after installing and after every upgrade. Every unit test
stays green on a machine where the hooks cannot start, so it is the one check
the test suite cannot replace. A plugin Open Code does not load for the fork
gates nothing at all: that is the `plugin` line of `doctor`.

---

## The cycle

```
/pd:triage <n>       → questions in rounds, each with a recommended answer;
                       route + requirements            [you confirm them]
                       further lines of the same message → Prior context
/pd:diagnose <n>     → a bug only: reproduced on the base, a loop pdkit
                       counts, the cause found      [you rank the hypotheses]
/pd:plan <n>         → the design in rounds, the plan, its critic's
                       findings in rounds              [you approve the plan]
/pd:exec <n>         → implementation, red before green, a receipt per task;
                       then the branch on two axes — upstream's review and
                       the plan's auditor — fixed until nothing blocks
                                                       [you decide the auditor's findings]
/pd:validate <n>     → evidence from the running application, on the tree
                       the branch stands on — again after a fix
/pd:audit <n>        → what moved since, read again; reports only
/pd:slice <n>        → graph of pull requests          [you approve the graph]
/pd:pr <n>           → branch, preflight, body, upstream's review,
                       pull request                    [you confirm the push]
/pd:pr-sync <pr>     → review threads, when they arrive: a decision per item
                       [you decide each item, then the push and the replies]
/pd:retro <n>        → a look back over the record, any state, before the close
                       or a reset: changes to the plugin, with their evidence
                                                       [you decide each one]
/pd:close <n>        → once every pull request merged
```

These decisions are yours and are never inferred: what the issue asks for and
its route; the order a bug's hypotheses are tested in, and a waiver of its
diagnosis; how it is built, the critic's findings and the plan; what the
auditor found; the slice graph; each push; each item of a review round, and the
replies; each change a retro proposes to the plugin. Everything between them is
the plugin's.

**Code changes in one place.** `/pd:exec` writes the code and fixes what
upstream's review and the plan's auditor find in it — `/pd:quickfix` on its route, `/pd:pr-sync` once a
pull request is out. `/pd:audit` and `/pd:pr` run the review again and report:
a finding about the code sends the issue back to `/pd:exec`, and `pdkit next`
says so. A validation stands for the tree it ran on: before the cut, a fix
sends the issue to `/pd:validate` again before the audit, and
`pdkit state <n> --to audited` refuses another tree. And it stands on what ran
there: `pdkit validate finish` refuses until the codified e2e ran green on
that tree, its run and its series — or with none, from `validated` or a state
after it, until a step was attached there — and carries the other steps over,
each with its tree. After the cut a fix lands on the slice's branch, and
preflight's `e2e-stability` holds the slice that ships the spec to a series on
its files as the branch has them: `/pd:pr-sync` runs the e2e at its preflight
step, and before a pull request is open `pdkit next` names `/pd:validate`
before `/pd:pr`.

**The plan changes in one place too.** `/pd:plan` settles the design with you,
writes the plan, runs its critic and applies what you decide on the findings;
an amendment that adds tasks — raised in `/pd:exec`, a review round or a
rebase — is reviewed there the same way before you approve it, `pdkit next`
names the step while one is proposed, and `pdkit amendment approve` refuses it
until then unless you say why with `--unreviewed --reason`.

**Code is written by one agent.** Every task, every fix — of a review, of the
auditor, of a reviewer on the pull request — and every change a rebase conflict
in code left on upstream's side is written by `pd-implementer`, under the task
that owns the file, each test seen failing first. The sessions decide, dispatch
and commit. Two exceptions, both small: the quickfix route, whose one session
writes its fix under the implementer's rules, and a conflict in imports or
formatting, resolved where it happens.

**One line, one session.** Close the session when a phase ends and open a new
one for the next, with `/new` in the TUI — one per slice through preflight and
pr, one per review round. Type only the command there: it brings its own model.
Context is re-read whole on every call, so a session costs the square of its
length: one carried from triage to merge pays for the triage again on every
turn of pr-sync. Everything the next phase reads is on disk. In a new session:

```bash
pdkit next <n>                     # one line: what to run now
```

In the issue's worktree, a new session also gets a summary with its first prompt
that names the same line and the phase's turn budget (`budget.turns.*`). That
budget is a guide, not a limit: nothing can count a session's turns, so the
skill names it when it suggests stopping, and stopping means asking for a
restart.

---

## Pick your route

Triage recommends it, you choose it, and triage records it. `pdkit state <n>`
says which you are on.

**standard** — the cycle above. The default for a bug or a feature. A bug is
diagnosed first, here and on the multi-slice and redo routes: `pdkit state <n>
--to planned` refuses a bug never planned until `/pd:diagnose` has recorded an
outcome, or you have waived it with `pdkit diagnosis waive --issue <n>
--reason "<why>"`.

**quickfix** — the diff fits in one sentence, so planning is overhead.

```
/pd:triage <n>    → route: quickfix
/pd:quickfix <n>
/pd:preflight <n>
/pd:pr <n>
```

The full preflight is `/pd:preflight`'s, on its own model, a cheap one by
default — `/pd:quickfix` runs only the grep of upstream's rules — and
`/pd:pr`'s preflight takes the scripts' pass on the same tree. `/pd:preflight`
moves no state, so `pdkit next <n>` reads its run: `/pd:preflight` until a full
run found nothing that blocks on the tree the branch stands on, then `/pd:pr`.

If it outgrows the thresholds, `pdkit issue escalate <n>` sends it back to
triage. Do not reverse that order: requirements derived from a diff you have
already written describe what you built, not what was needed. `pdkit next <n>`
names `/pd:triage <n>` then, not `/pd:plan`: triage runs again, with the fix
as evidence, and allocates the R-IDs the route had none of. Escalate runs
from `quickfix` only; once the pull request is open, the way back is
`pdkit issue rework <n> --reason "…"`.

No plan on this route: `pdkit state <n> --to planned` refuses it, since the
route allocates no R-IDs and such a plan could never be approved. To plan it
instead before `/pd:quickfix` has run, `/pd:triage <n>` chooses the route
again: on your yes it clears it, and allocates the R-IDs on the new one.

**multi-slice** — the standard cycle, then `/pd:pr` once per slice, in merge
order, finishing each before starting the next.

**redo** — work that was tried before and reverted. `pdkit issue history <n>` is
required before triage may leave; it finds the previous pull request, what
reverted it, and what reviewers said.

**answered** — the bug is real and the cause is not in this repository. The
deliverable is a published comment: a reproduction, a detector command and a
workaround. Reached from `triaged` or `planned`, and it is **not** terminal —
the reporter still has to confirm. If the answer implies product work, that
work is new scope: `/pd:triage <n>` settles its requirements and route and
takes the issue back to `triaged`. Straight to `/pd:plan <n>` only when a
triage before the answer allocated the R-IDs; `pdkit next <n>` names which.

Every route but quickfix plans over R-IDs, and only triage allocates them:
`pdkit state <n> --to planned` refuses an issue with none and names
`/pd:triage`, and the approval and `pdkit ids freeze` refuse an empty set,
naming `pdkit ids requirement` — an adopted plan, written with none, gets
its R-IDs there, one per requirement the plan lists.

---

## Every `/pd:*` command

| Command | Run it when | Needs first | You get | Model |
|---|---|---|---|---|
| `/pd:doctor` | before anything, or when something misbehaves | — | tools, Open Code and the plugin, config, `$PDKIT_HOME`, hooks, models, MCP | `flash#low` |
| `/pd:sync` | "where am I" | — | fork vs upstream, every worktree. Read-only | `flash#low` |
| `/pd:editor [<n>]` | to work in the issue's tree | its worktree; `editor.path` set | the worktree opened in your IDE. Without a number, the current branch's issue | `flash#none` |
| `/pd:open home\|issue\|tree [<n>]` | to look at the files | — | `$PDKIT_HOME`, `issues/<n>`, or the worktree in the file manager | `flash#none` |
| `/pd:triage <n>` | a new issue — or no number, to pick one; again after a rework or an escalation, for an issue with no R-ID, or for the product work an answer implied, as `pdkit next` names it, or to plan an issue on the quickfix route instead. Anything typed after the first line is recorded as prior context | — | questions in rounds, each with a recommended answer; on **your yes** to the read-back, the route and requirements → `triaged` | `sol#high` |
| `/pd:diagnose <n>` | triage recorded a bug on a route that plans | `triaged`, `Nature: bug` | a repro tree on the base; a loop pdkit runs and counts; the bug minimized; hypotheses **you rank**, tested one at a time; the cause and whether a test can hold it → `diagnosis.md`. Fixes nothing. Not reproduced: a comment draft for you to post. A cause outside: an answer, not a plan | `sol#high`, diagnostician `opus#high` |
| `/pd:plan <n>` | the route is standard — or an amendment adds tasks, or a session ended mid-plan | `triaged`, on a route that plans, its R-IDs allocated; `answered` with R-IDs, for product work; `planned`; a proposed amendment | scouts, `research.md`; the design in rounds, read back for **your yes**; `plan.md`, task files → `planned`; the critic's findings in rounds, revised until clean → **you approve** → `plan-approved` | `astra#xhigh`, critic `opus#xhigh` |
| `/pd:exec <n> [task]` | the plan is approved, or a review sent the work back | `plan-approved`; later, an open review — `pdkit next` names it | code, one worker per task, each case red before green, a receipt each; the touched packages' suites; upstream's review of the whole branch and `pd-auditor` beside it, what they find fixed — the auditor's findings **you decide** → `implemented` | `sonnet#high` |
| `/pd:validate <n>` | the code is written — or it moved since the validation | `implemented`; `validated`, once the branch is on another tree; after the cut, once the slice that ships the codified spec has files no series ran on — `pdkit next` names it | evidence from the running app, kept with the tree it ran on → `validated`; from `validated`, the run recorded on the new tree: the e2e and its stability again, and the steps the change touched; after the cut, the build, the e2e and its stability on the slice's branch, the issue staying where it is. `finish` refuses while nothing ran on its tree: the e2e and its series, or with no spec a step | `terra#medium` |
| `/pd:audit <n>` | validation is done, on the tree the branch stands on | `validated` | the diff against the plan and upstream's review of the whole branch, in fresh context — each read again only if the branch moved since `/pd:exec`. It changes nothing: a finding goes back to `/pd:exec`, then `/pd:validate` → `audited` once nothing blocks and the validation ran on this tree | `opus#high` |
| `/pd:slice <n>` | the audit is clean | `audited` | a verified slice graph → `sliced` → **you approve** → `slices-approved` | `opus#high` |
| `/pd:preflight <n>` | on the quickfix route, after `/pd:quickfix`; otherwise when you want the checks run yourself — `/pd:pr` and `/pd:pr-sync` run them before their push | a branch to check: under a graph, the slice branch cut | twenty-seven checks, in two passes, kept in `preflight.json`. It moves no state: `/pd:pr`'s publish earns `preflight-green` from the run | `flash#low` |
| `/pd:pr <n> [slice]` | the graph is approved — on the quickfix route, once a full preflight found nothing that blocks; first of all, to finish a publish that stopped after its push | `slices-approved`, `quickfix`, or `pr-open` for the next slice, once it opens — `pdkit next` names it | the branch, preflight, the body, upstream's review of the pull request — title, body and commit messages fixed here, code sent back to `/pd:exec` — then `pdkit publish`: push and pull request → `preflight-green` → `pr-open`. **You confirm, per branch** | `sonnet#medium` |
| `/pd:pr-status` | any time | — | CI, threads and idleness across open PRs. Read-only | `flash#low` |
| `/pd:pr-sync <pr>` | a reviewer answered, a maintainer's run of upstream's review requested changes, or a branch `/pd:resume` rebased waits for its push | an open pull request | the table, a decision per item that **you** take, kept with `pr decisions` → `review-in-progress`; the fixes by `pd-implementer`; draft replies; every CodeRabbit finding answered; the push → `pr-open`, or, with nothing pushed, `pdkit state <n> --to pr-open` | `opus#high` |
| `/pd:resume <n>` | back after a break, or a slice still on the end of one that merged — `pdkit next` names it; not while a publish is under way | — | drift, rebase; each conflict by whether the plan still holds: resolved, made again by its task, or stopped for an amendment. Nothing pushed: `pdkit next` names `/pd:pr-sync <k>` for a branch that no longer stands where its pull request does, and `/pd:pr <n>` for a slice moved past a merge with no pull request yet | `opus#high` |
| `/pd:close <n>` | every PR of the issue merged | all of them merged | the facts, `/pd:retro` suggested, worktree cleanup → `merged` | `flash#low` |
| `/pd:retro <n>` | an issue went sideways, finished, or is about to be reset | any state with a record | `pdkit retro facts`; the artefacts behind the strongest signals; candidate changes to the plugin, each classified and with its evidence, **you decide** in one round; `retro.md`. No state moves; nothing in podman-desktop changes | `opus#medium` |
| `/pd:quickfix <n>` | you chose that route at triage | `triaged`, route `quickfix` | the fix, without a plan, and upstream's review of it until nothing blocks → `quickfix` | `sonnet#high` |
| `/pd:review-pr <pr>` | reviewing someone else's PR | — | upstream's review skill on it, in the comment format, with its verdict. Outside the lifecycle | `opus#high` |
| `/pd:reset <n>` | the cycle went wrong early | — | forgets one issue → `new`. Touches no other, and nothing upstream | `flash#low` |
| `/pd:knowledge` | periodically, not per issue | — | a revision of the shipped knowledge base | `opus#medium` |

**Model** is the command's default, the effort included as its variant, in
short: `opus` and `sonnet` are `claude-agent/opus` and `claude-agent/sonnet`;
`astra`, `sol` and `terra`, `openai/gpt-6-astra`, `openai/gpt-6.1-sol` and
`openai/gpt-6.1-terra`; `flash`, `deepseek/deepseek-flash`. The defaults use
all three providers; with fewer, map the rest
([One provider only](docs/configuration/05-models.md#one-provider-only)). The
command switches the session to it before its
instructions reach the model, and the session keeps it for the phase — until
you pick another in `/models` or run the next command — so there is no model to
choose first. To run a command, or an agent it calls, on another model, any
provider's, map it in `options.models` of the plugin's entry. A command whose
model Open Code cannot use refuses to start rather than run on another one. The
`models` line of `pdkit doctor` lists what each command above and each agent
runs on, and where that came from:
[Model selection](docs/configuration/05-models.md).

Three more skills trigger by meaning rather than by slash — ask in words and they
load: **package-map** (which package owns this file), **upstream-rules** (the
non-negotiables), **worktree-kit** (parallel checkouts). Each is also a command,
`/pd:package-map <question>` and so on; it names no model, so it runs on the
session's unless `options.models` maps one. Twenty-five in total.

Nothing starts on its own. Every orchestrating skill is manual only.

---

## `pdkit` by hand

The whole workflow runs from `pdkit` alone, with no model involved — as
`!pdkit …` in a session or in a terminal ([Before you start](#before-you-start)).
These are the ones worth typing; `pdkit --help` has the rest.

**Where am I**

```bash
pdkit state <n>                    # state, route, requirements, what is next
pdkit next <n>                     # only what is next, as one line
pdkit state <n> --json             # for a program: the record, with its schema version
pdkit next <n> --json              # for a program: step, blockers, whether it is over
pdkit slice show --issue <n>       # the graph, and what has been verified
pdkit pr list                      # every registered PR: CI, review, how idle
pdkit defer list --issue <n>       # what was set aside and never settled
pdkit journal --issue <n> --since 7d
pdkit journal --event denied       # what the gate refused, and when
```

The two `--json` lines are the read model, the only `--json` that is a
contract: within a version its fields are only added. The fields, and what
raises the version, are in
[section 3](docs/specification/03-commands.md#the-read-model).

**Read the issue**

```bash
pdkit issue list --label bug --limit 20    # the backlog, ordered by what can be started
pdkit issue fetch <n>                      # the issue, its whole body, the newest comments
pdkit issue fetch <n> --full               # ... and every comment
pdkit issue history <n>                    # what was tried before, and what reverted it
pdkit packages --of <path>                 # which package and layer owns a file
```

**Diagnose a bug**

```bash
pdkit diagnosis start --issue <n>          # the repro tree, on the base, thrown away later
pdkit diagnosis run --issue <n> --command "<loop>" --symptom "<text a red run prints>" --runs 10
                                           # pdkit runs the loop and counts: red is a non-zero
                                           # exit that carries the symptom; the first red run kept
pdkit diagnosis record --issue <n> --outcome reproduced --values <f.json>
                                           # or not-reproduced, out-of-repo → diagnosis.md
pdkit diagnosis waive --issue <n> --reason "<why>"   # plan it without one: your call
pdkit diagnosis show --issue <n>           # is one due, each loop, the outcome
```

**While working**

```bash
pdkit task list --issue <n>                # done / stopped / waiting / ready, in the plan's order; names the next task
pdkit task start --issue <n> --task T1     # what this tree is executing; the write hook reads it
pdkit receipt write --issue <n> --task T1  # runs "Done when" and records what it printed
pdkit task attempts --issue <n>            # failed captures; three blocks the task
pdkit task stop
pdkit task stop --finding <values.json>    # the plan is wrong: write stops/<T>-<k>.md, then stop
pdkit plan check <n>                       # the mechanical half of plan review
pdkit plan probe <n> [--except T10]        # run every Done when on the base, before any code
pdkit plan areas <n>                       # live tasks by area, with what each waits on across areas
pdkit plan snapshot <n>                    # the plan this review round reads, kept in reviews/r<k>/
pdkit plan diff <n>                        # what changed since the last round read it; structural or not
pdkit plan brief <n>                       # the critic's brief: paths, check report, earlier decisions
pdkit plan brief <n> --area <a>,<b>        # ... narrowed to those areas; --axis duplication: across the plan
pdkit plan brief <n> --mode delta          # ... narrowed to what changed since the last round, with the diff
pdkit plan brief <n> --amendment A<k>      # ... a proposed amendment's tasks, which plan.md has not got yet
pdkit plan reviewed <n>                    # the round's report is written: journal its round, mode and A/B/C counts
pdkit plan revised <n>                     # the decisions are applied, to plan.md or the amendment; says if another round or approval is next
pdkit plan lessons <n>                     # what earlier, archived attempts' reviews raised, and what was decided
pdkit checkpoint <n> --phase exec          # before a phase that changes things;
                                           # exec, slice, pr-sync or resume
pdkit rollback <n>                         # what that phase would give back
pdkit rollback <n> --confirm               # ... and give it back
```

**Verify**

```bash
pdkit preflight <n> [--slice <i>]          # minutes: it runs the real test, lint and typecheck
pdkit slice verify --issue <n> --all       # builds each slice alone, from main; a tree
                                           # that already passed is taken, not built again;
                                           # a slice whose PR merged or closed kept, not built
pdkit slice verify --issue <n> --slice <i> --commits
                                           # each intermediate commit typechecked; information, not a gate
pdkit validate steps --issue <n>           # what is waiting, and what is done
pdkit validate supersede <Vk> --issue <n> --by <Vn> --reason <t>
                                           # a step that measured the environment,
                                           # set aside for its re-run, attached after it
pdkit drift <n>                            # what landed upstream under this work; a slice
                                           # stacked on a merged one measured from where it stands
pdkit audit <n> --base main                # facts, no verdict
pdkit audit record --issue <n> --report <answer.md>
                                           # pd-auditor's answer as audit.md, against the commit the tree stands on
pdkit audit show --issue <n>               # the answer on record, the commit it read, whether the branch still stands on it
pdkit rules path                           # upstream's review skill: its version, its files, its sections
pdkit rules for <path>...                  # the sections whose area those files lie in
pdkit rules check                          # a section the plugin cites that moved, a rule the grep enforces that is gone
pdkit self-review target --issue <n> --whole   # the whole branch, for pd-upstream-review: the skill, the diff, its commits; refused while maintainer-rules fails
pdkit self-review record --issue <n> --whole --report <review.md>
                                           # the review as the skill wrote it; names the task that owns each open finding's file,
                                           # whether its line changed since the review before, and the nits a round of fixes takes
```

**Publish**

```bash
pdkit slice materialize --issue <n> --slice <i> --subject "fix(main): …"
                                           # a slice with commits: no --subject, one commit each
                                           # --force rebuilds the branch from the cut on record, where it
                                           # stands, rebasing nothing; refused while the branch holds work
                                           # the cut does not, and a first cut above a slice closed
                                           # without merging: a new cut, /pd:slice
pdkit slice re-cut --issue <n> [--slice <i> | --all]
                                           # the graph cut again from the slice branches, where review
                                           # fixes land: files added taken in, given back dropped; slices,
                                           # pull requests, deviation, commits kept; a slice whose pull
                                           # request merged or closed kept as it is; no state moves
pdkit slice join --issue <n> --slices 1,2,3   # review wants one PR: a commit per old slice
pdkit pr supersede <old> --by <new> --body <f> [--confirm]
                                           # close a replaced PR upstream, with the comment
pdkit publish --issue <n> --branch <b> --title <t> --body <file> [--slice <i>]
pdkit publish --issue <n> --branch <b> --pr <k>   # an open PR, after a review round; leased on the head it measured
pdkit pr diff <k> --stat                   # what a push would change on an open PR, and what somebody else pushed since
pdkit pr refresh <k>                       # read GitHub into the local record
pdkit pr ci <k>                            # the CI verdict, measured against other open PRs
pdkit pr threads <k>                       # every thread to its last reply, mapped to slices
pdkit pr decisions <k> --values <f>        # the round's decisions, a line per row, kept in prs.json;
                                           # the round starts: pr-open → review-in-progress
pdkit pr render <k>                        # prs/<k>.md, every decision kept under "What was done about it"
```

**Wrap up**

```bash
pdkit close <n>                            # re-reads the PRs the record calls open (can write prs.json and the journal), then the rollup and the facts; moves no state
pdkit retro facts --issue <n>              # the record, for a look back: any state; writes nothing
pdkit retro record --issue <n> --values <f>  # what the retro proposed and you decided, as retro.md
pdkit close <n> --finish                   # → merged, and cleans up worktrees
pdkit worktree remove --issue <n>
```

---

## Publishing: the gate

The order is fixed and not symmetric. `pdkit publish` runs these four in it,
after the person has read the body, and stops at the first refusal; each still
works alone for finishing a publication that stopped partway.

```bash
pdkit state <n> --to preflight-green       # earned from a real preflight, never asserted
pdkit gate open --issue <n> --branch <b>
git push origin <b>
pdkit pr create --issue <n> --branch <b> --title <t> --body <file>
```

Four things worth knowing before you need them:

- **One token covers both writes**, once each. The push spends half, the pull
  request spends the rest.
- **A token is for one branch.** Confirming slice #1 does not confirm slice #2,
  and a line that pushes another branch beside it, or tags, is refused whole.
- **Ten minutes.** Consent cannot be banked.
- **A push may come before the pull request and never after.** New commits on a
  branch already under review are their own publication and need their own token.

A stacked slice opens against its predecessor's branch — but a pull request's
base has to be a branch of the repository it opens against, and your slice
branches live in your fork. So from a fork a stack cannot be expressed: either
merge the slice below first, or open with `--base main` and say in the body that
the diff carries the other slice until it lands.

Once the slice below merged — `pdkit pr refresh <k>` reads it so — the pull
request opens against `main` from where the branch stands past the merge. Still
on the merged slice's end, where upstream squashed it, it would carry that
slice's commits again, and is refused until `/pd:resume` moves the branch past
the merge. Above a slice closed without merging, it is refused wherever the
branch stands, naming a new cut (`/pd:slice`): the cut approved stands it on
work that will not land. `--base main` by hand opens a branch already cut as it
stands — on the closed slice's end, with that work. Not cut yet, `pdkit slice
materialize` refuses to cut it, and verify does not build it as stacked.
`pdkit slice cascade` restacks nothing onto a merged or closed slice, and says
what to do.

`pdkit next <n>` names the same, from `pr-open`: `/pd:resume <n>` while a slice
stands on a merged slice's end, its pull request open or not; `/pd:slice <n>`
on a closed slice's end, and for a slice stacked on one with no pull request
yet, cut or not; and `/pd:pr <n>` for the next slice with no pull request yet,
once it opens — after a round on a pull request already open. A slice stacked
from a fork on one still open is not named: the reviewer of the one below is
waited on. From `slices-approved` — after a re-cut, which keeps the pull
requests — and from `preflight-green`, it names `/pd:resume <n>` and
`/pd:slice <n>` the same way, before the state's own `/pd:pr <n>`.

A publish that stopped after its push comes before all of it, from those three
states: `pdkit next <n>` names `/pd:pr <n>` with
`slice #<i>'s publish is under way`, read from the journal — the token itself
does not last: its TTL ends it, and a session started in the issue's tree
revokes it sooner — while no pull request is on record
for the slice. So it does on every issue: with a graph of one slice
`slice #1's`, and with none, as on the quickfix route, `its publish is under
way`, from `preflight-green`, where the stop leaves it. Until it is open,
nothing moves that branch — no squash, no rebase: `publish` pushes it without
a lease, and a moved branch would be refused as not a fast-forward.
`/pd:resume` stops over it.

Unless the slice below merged after the push: `pr create` then refuses the
slice where it was pushed, and `pdkit next` names `/pd:resume <n>`, whose move
past the merge is what lets it open. `/pd:pr <n>` finishes it by hand, since
the fork still holds the push from before the move — preflight and the review
on the moved commit, your yes again, then:

```bash
git reflog show --format='%H %gs' refs/remotes/origin/<b>   # the latest "update by push": the commit that push sent
git ls-remote origin refs/heads/<b>                          # what the fork holds: the same commit, or stop
pdkit gate open --issue <n> --branch <b>
git push --force-with-lease=refs/heads/<b>:<commit> origin <b>
pdkit pr create --issue <n> --branch <b> --title "<t>" --body <file>
```

`publish`'s refusal names the same, where git refused its push as not a
fast-forward. A wrong `<commit>` makes git refuse the push: the safe failure.

---

## When it refuses you

**A refusal is answered by doing the thing, never by spelling the command
differently.** The parser was written for that second attempt.

| It says | It means | Do this |
|---|---|---|
| `No consent token for this branch` | a push needs consent that was read, not assumed; the lines under it name each branch of the line no token covers | `/pd:pr <n>` — it shows the body and the branch, then issues one; push the one branch it is for, by name |
| `A push that sends tags … is never allowed` | `--tags`, `--follow-tags`, `refs/tags/`, or `push.followTags` in the configuration; a token is for the branch alone | `git push <remote> <b>`, with `--no-follow-tags` if the configuration follows tags |
| `git push --force is never allowed` | force loses somebody's commits silently | `pdkit publish --pr` for an open pull request; by hand, `--force-with-lease=refs/heads/<b>:<commit>`, the whole id of the head you looked at |
| `git push --force-with-lease must name the commit it replaces` | bare, or with a ref and no commit, it leases on the remote-tracking ref, which a fetch moves onto somebody else's commits | the same explicit lease, with the whole commit id |
| `A + refspec forces the push as --force does` | git lets a `+` override any lease; a line under it naming `remote.<r>.push` means the repository's configuration forces the push | drop the `+`, and lease the push on its commit; a setting the refusal names stays refused until `git config --unset-all` removes it — ask first if it is not yours |
| `A push that deletes a branch on the remote … is never allowed` | deleting an open pull request's branch closes it | delete it on GitHub, beside the pull request it carries |
| `git push --mirror is never allowed` | it force-updates every ref on the remote and deletes the rest, and `remote.<r>.mirror` in the configuration does the same | push the one branch: `git push <remote> <b>` |
| `through: git <name> = …` or `gh <name> = …` under a refusal | what you typed is an alias, judged as what it runs | the refusal above it is the command's; answer that one |
| `The gate could not read what this gh command runs` | an extension of gh, an alias it could not read, or a subcommand the shell fills in; the line under it says which | write out the gh command gh ships that does what you mean; an extension is the person's to run |
| `gh alias set may not write an alias …` · `gh alias import sets the aliases of a file …` | the alias outlives the session, and the person's gh, where no gate stands, would run it | run the command itself, and leave such an alias to the person; set an everyday one with `gh alias set` |
| `The gate could not read what decides this git command` | a push, or a subcommand that may be an alias, whose configuration is out of sight; the line under it says why | write the command out where it runs, with nothing the shell fills in in front of it |
| `This push runs inside a ! alias of git, or a shell alias of gh, that hands it its arguments through the shell` | which branch it lands on is the shell's to say | write the push out: `git push <remote> <b>` |
| `This push has a word the shell fills in when it runs` | a variable, a substitution, a pattern or `xargs` decides the branch, not the line — `"$(git branch --show-current)"` among them | spell the branch out: `git push -u origin <b>`, the name `git branch --show-current` prints |
| `This gh write has a word the shell fills in when it runs` | which pull request, branch or body it writes is not on the line | the number and the branch as they are; a body with `--body-file <file>` |
| `The gate could not read what this command runs` | a program the shell fills in, commands a shell reads from a pipe, a shell whose syntax the gate does not read; the line under it says which | write the command out, the program by its name |
| `This push runs inside a command git runs` · `This gh write runs inside a command git runs` | an `--exec` of a rebase, a bisect's `run`, a submodule's `foreach`, a pager or an editor given on the line: git runs it once for each commit, file or submodule, and a token covers one push; the lines under it say what ran it and how | push, or write, on a line of its own: `git push <remote> <b>` |
| `core.hooksPath set on the line runs the hooks of that directory` | the repository's hooks, Husky's, would be skipped, as `--no-verify` skips them | run it with the repository's hooks |
| `git config may not set an alias that runs a command the gate refuses …` | an alias, a pager, an editor, a helper that runs what the gate refuses, `core.hooksPath` or an include: the setting outlives the session, and a push where no gate stands would follow it | run the command itself; leave such a setting to the person |
| `git clone -c and --config may not set an alias …` | the same setting, written into the clone | clone without it |
| `git remote add --mirror sets remote.<name>.mirror` | every push to it that names no refspec would mirror | add the remote without `--mirror` |
| `Opening a pull request requires a consent token` | same gate, second half | `pdkit gate open --issue <n> --branch <b>` first |
| `git send-pack, git http-push and git subtree push update the refs of a remote` | a push without `git push`, which no token is held to | `git push <remote> <b>`, through `/pd:pr` |
| `gh repo sync --force resets a branch …` | it writes a branch on GitHub with no push; a bare `gh repo sync` only fast-forwards the local clone | rebase locally, then `pdkit publish --pr` |
| `gh pr merge, update-branch and revert write a branch on GitHub` | the base, the pull request's own branch, or a revert's; `close --delete-branch` deletes one | merging is the maintainers'; rebase locally and `pdkit publish --pr`; close without `--delete-branch` |
| `gh repo delete deletes a repository` · `gh release … create, move or delete a tag` | every branch with it; pdkit pushes no tag | do it on GitHub, if it is yours to do |
| `Writing to an open pull request requires a consent token for that pull request` | editing a live PR is publishing again | `pdkit gate open --issue <n> --pr <k> --kind reply` |
| `Commenting on an upstream issue is a human action` | it is not our tracker | draft it, show it, let a human post it |
| `Creating or changing an upstream issue is a write to someone else’s tracker` | same, and never gated open | `pdkit defer new` drafts it; you publish |
| `gh api with a mutating method requires a consent token` | the API is not a way around the rules above; a method other than GET or HEAD, or with none named a field or `--input`, is a write | open the right token, or do not; a read that sends fields names its method, `gh api -X GET -f q=… search/issues` |
| `git add -A and git add . stage whatever happens to be in the tree` | you would ship what you did not look at | list the paths |
| `git rebase -i does not survive the Husky commit-msg hook` | it appends `Signed-off-by`, then rejects the duplicate | `git reset --soft <base> && git commit` |
| `--no-verify skips the hooks` | those hooks add the sign-off and check the message | fix the commit instead |
| `unknown flag --x` | this command does not read it | the refusal lists what it does take |
| `state --to preflight-green` refused | no green preflight is recorded for this commit | run preflight — never a different way to set the state |
| `publish --pr`: `… pushed since the last push that <b> does not have` | a maintainer, or you from another clone, pushed to the pull request, and the push would drop it | bring it in with the command it prints — `git rebase`, `git cherry-pick` or `git merge` — then preflight again and `pdkit pr diff <k>` |
| `publish`: `[rejected] … (non-fast-forward)`, `<remote> holds a commit of <b> that this branch does not build on` | the fork holds a push of the branch whose pull request never opened, and the branch moved since — past a merge, by `/pd:resume`; `publish` pushes without a lease there, so running it again is refused the same | the hand path it names, on your yes again: `pdkit gate open`, the push leased on the commit that push sent, `pdkit pr create` — or, if the fork's commit is not that push, stop and look at both |
| a write was blocked outside your task | the plan gave that file to another task | `pdkit task start` on the right task, or amend the plan |
| `task is blocked` after three attempts | the third try was going to repeat the second | `pdkit task unblock --task T1 --reason "<what is different>"` |
| `slice set`: `hypothesis` | more slices than the plan said | start from the plan's cut, or give `whyDeviates` with what the diff shows that the plan could not |
| `slice set`: `ipc-contract` | both ends of an IPC channel must merge together | one slice; `commits` keeps the layers apart for review |
| preflight `merge-order` | the body orders slices the graph calls independent | one slice with commits (`slice join` if already out), or a real stack |

If a refusal looks genuinely wrong, `pdkit doctor --gate-selftest` answers
whether the gate is working at all. That is a bug worth reporting; a differently
spelled command is not a fix.

---

## What preflight will ask of you

Twenty-seven checks. Every one blocks except the three marked `warn`.

| Check | | What satisfies it |
|---|---|---|
| `working-tree` | | nothing uncommitted — the other checks are meaningless without it |
| `tests` | | the test script of each package the diff touches |
| `lint` | | `pnpm lint:check` |
| `typecheck` | | the whole repository's `typecheck` — a type error lands in the package that consumes a change (`preflight.typecheck_scope: packages` to narrow it) |
| `spdx` | | the house header on every **added** file |
| `conventional-commits` | | a type commitlint accepts. A missing package scope is a note, not a failure — but the maintainer's review asks for one |
| `signed-off-by` | | exactly one trailer per commit |
| `schemas` | | `pnpm generate:schemas` produces no diff |
| `extension-api` | | the obligations that come with touching the public API |
| `api-surface` | | added exports are not accidental public surface |
| `slice-standalone` | | the slice built alone, green, on the base it declares — and the branch still matches it |
| `merge-order` | | every merge order the body states is a stack in the graph, not a dependency nobody verified |
| `branch-name` | | `DESKTOP-<issue>/[<index>-]<slug>` |
| `quickfix-size` | `warn` | the diff still fits the quickfix thresholds |
| `pr-body-template` | | the body has every section the template declares, footer and test checkbox included |
| `pr-body-size` | `warn` | each section of the body against its budget; the steps are bounded, not counted |
| `steps-to-check` | | ≥3 numbered steps in the body, each with an expected result |
| `e2e-stability` | | a new Playwright spec passed three times in a row, on a tree that holds the files the branch ships — for a slice, its own and those of the slices below it — as the branch has them. Runs that name no tree count for none |
| `e2e-environment` | | Notes for reviewers says what the test needs and where it will not run |
| `validation-evidence` | | every validation step has an artefact, or the body explains |
| `ui-evidence` | | a pull request that changes a component shows it: an image or a video in `Screenshot / video of UI`, or `n/a` and why (a warning, for the self-review); never a placeholder or a screenshot promised for later. The first pass lists the components and the validation's screenshots |
| `debug-leftovers` | `warn` | no `console.log`, `.only`, `.skip`, `@ts-ignore`, bare `any` in added lines |
| `debug-tags` | | no `[DEBUG-xxxx]` tag in added lines: the diagnosis's instrumentation, never correct in a branch |
| `maintainer-rules` | | added lines clear of the rules in upstream's `rules.md` that have no exception: `vi.spyOn` in a new test, `as unknown as`, `any`, `!`, `../` imports, `export function` in `packages/main`, a hardcoded product name or color — and of comments, which the plugin allows only where a rule asks for one (a new file's license header, extension-API JSDoc, the `eslint-disable` of an empty interface; `knowledge/maintainer-rules.md`). A rule with its own condition (a `vi.mock` factory) only warns, and upstream's review rules on it |
| `self-review` | | upstream's review skill read this commit, this title and this body, and its verdict is not Rejected: no `issue:` open (`pdkit self-review record`). A `nit:` or a `question:` stays in the record and does not block |
| `ci-blind-spots` | | build, packaging or platform behavior CI cannot judge is named in the body |
| `body-must-disclose` | | when the plan's `Body must disclose` names lines for this pull request, `Notes for reviewers` is written, not empty or `n/a`; whether it says each line is the self-review's. The first pass lists the lines |

**It runs twice, and the second pass is not ceremony.** Eleven checks read the
pull request body, so on the first pass the ones that need it judge nothing.
Draft the title and the body, run upstream's review on them, then:

```bash
pdkit self-review target --issue <n> [--slice <i>] --title <t> --body <file>
                                                     # what upstream's review reads: the skill, the diff, its commits,
                                                     # the title and the body; refused while maintainer-rules fails, else starts a round
pdkit self-review record --issue <n> [--slice <i>] --report <review.md> --body <file> --title <t>
pdkit self-review continue --issue <n> --reason "<why>"  # past review.self_review_rounds: your sentence
pdkit preflight <n> --body-only --body <file>
pdkit preflight <n> --body-only --body-from-pr <k>   # after a rebase or a review round:
                                                     # the body the open PR already has
```

Until they have actually seen a body, `pdkit state <n> --to preflight-green` will
refuse.

Two things to expect: preflight takes minutes, because it runs the repository's
real scripts — unless `slice verify` has just passed on this exact commit with a
clean tree, in which case it reuses that run for tests, lint and typecheck. And
a slice needs its branch cut first — `pdkit slice materialize` comes before
`pdkit preflight --slice <i>`; above a slice closed without merging, the new cut
`/pd:slice` comes first, which preflight names.

---

## Where your files are

Everything lives outside the repository, so service files can never reach a diff.
`$PDKIT_HOME` defaults to `~/.pdkit/podman-desktop`.

```text
config.yaml           your layer: fork slug, thresholds, script names, editor.path
journal/YYYY-MM.md    append-only, every issue, every event, every agent run
package-map.json      which package and layer owns which path
gates/                live consent tokens
active/               which task each working tree is executing
checkpoints/<n>/      what pdkit rollback goes back to
archive/<n>/          what pdkit reset moved out of the way
cost/YYYY-MM-DD.json  pdkit cost --snapshot, the baseline a later run compares to
cost/planning/        pdkit cost --planning --snapshot: rounds, their cost, and the counts after approval
cost/[planning/]YYYY-MM-DD.opencode.json
                      one taken in Open Code on the day of a Claude Code one: beside it, not over it
reviews/<k>.md        reviews of other people's pull requests
review-skill/<tree>/  upstream's review skill as upstream/main had it, one directory per version
issues/<n>/
  state.json          the machine: state, route, who approved what. Only pdkit writes it
  issue.md            triage: the issue as read, what you knew going in, what you decided, the R-set
  archaeology.json    redo only: the previous attempt, what reverted it
  diagnosis.json/.md  a bug's loops as pdkit ran them, and what the diagnosis found; .md is rendered
  diagnosis/L1.md     each loop's first red run, kept whole
  research.md         what the scouts found
  plan.md             the plan, its file-ownership map and done-criteria
  plan-review.md      what the critic found, and what you decided on it
  tasks/T1.md         one per task: what it owns, and when it is done
  receipts/T1.md      what the "Done when" command actually printed
  validation.json/.md the steps and their evidence, each step and e2e run with the tree it was measured on, each finish with its tree and the steps it carried over; .md is rendered
  self-review.json    upstream's review of our own work: the branch, and each PR per commit and body
  upstream-review-*.md  each review as the skill wrote it, before it is recorded
  validation/         captures: runs, screenshots, the e2e series
  audit.md            pd-auditor's answer, against the commit it read; earlier ones in audit.r<k>.md
  slices.json/.md     the graph, merge order, and what each PR body must carry
  verify/S1.md        each slice built alone, and what came back
  preflight.json      every run, both passes — what preflight-green is earned from
  prs.json, prs/<k>.md  the pull requests: CI, threads, merged or superseded
  amendments/A1.md    a change to an approved plan, and who approved it
  deferrals/D1.md     set aside, with a draft of the issue that would settle it
  blockers/           drafts of upstream issues this one waits on
  findings.md         answered only: the reproduction and the comment draft
```

Read the journal rather than guessing what happened: `pdkit journal --issue <n>`
for one issue, `--event denied` for everything the gate refused.

---

## Rules that never bend

These are upstream's, not the plugin's. Preflight checks all five; only the
scope is a note rather than a failure, because commitlint does not require it.

- **SPDX header** on every added file, in the repository's house format
- **Conventional commit with a package scope** — `fix(main): …`, not `fix: …`.
  Reviewers ask for the scope even where the tooling does not
- **Exactly one `Signed-off-by`** per commit; the Husky hook adds it
- **`pnpm generate:schemas`** whenever a configuration or preference schema moves
- **Squash with `git reset --soft <base> && git commit`** — never `rebase -i`,
  which the commit-msg hook does not survive

---

## Stuck?

| Situation | Reach for |
|---|---|
| triage read the issue as something it is not | `/pd:reset <n>` — forgets this issue only |
| a task has failed three times | `pdkit task unblock --issue <n> --task T1 --reason "<why this try differs>"` |
| the work predates the plugin | `pdkit issue adopt <n> --reason "<what is true>"` |
| the reviewer rejected the **approach**, not the diff | `pdkit issue rework <n> --reason "<what was refused>"`, then `/pd:triage <n>` with the reviewer's words — the objection as a requirement, the route again — and `/pd:plan <n>` |
| upstream's review found something in the code, in `/pd:audit` or `/pd:pr` | `/pd:exec <n>` — the fix is made there, then the pull request again, or before the cut the validation and the audit again; `pdkit next <n>` names each |
| `pdkit state <n> --to audited` says the validation ran on another tree | `/pd:validate <n>` — the code moved since it was validated: the e2e and its stability again, and the steps the change touched, then `pdkit validate finish` from the issue's tree |
| `pdkit validate finish` says the codified e2e has not run green on this tree | `pdkit validate run --issue <n>` and `pdkit e2e stability --issue <n>` from the issue's tree, then `finish` again — runs made before the last commit ran on the tree before it. With no spec codified it names a step to attach instead |
| preflight's `e2e-stability` says no series ran on the code the slice ships | a fix, or a rebase, changed the slice's files since the series. In `/pd:pr-sync`, in the issue's tree on the slice's branch: `pdkit validate launch --issue <n> --build` then `pdkit validate stop --issue <n>`, `pdkit validate run --issue <n>`, `pdkit e2e stability --issue <n>`, and preflight's first pass again. Before the pull request is open, `/pd:validate <n>`, which `pdkit next <n>` names |
| a maintainer's run of upstream's review requested changes on the pull request | `/pd:pr-sync <pr>` — `pdkit pr refresh <k>` reads the review, and `pdkit next <n>` names it |
| `pdkit slice materialize` says the branch holds work the change set does not | a fix is on the slice's branch, and the cut on record is older. Cut the graph again from the branch — `pdkit slice re-cut --issue <n> --slice <i>` — and run it again with `--force`, which rebuilds the branch where it stands; with several slices the re-cut lays the branch's files over the working branch. A squash a reviewer asked for, of a slice of one commit, needs no rebuild: `git reset --soft $(git merge-base HEAD <base>) && git commit` on the branch |
| `pdkit slice re-cut` says a slice has no record of its cut and its reflog does not have it | the cut was read from the branch's first commit, which a round may have been folded into, and is not recorded. Until it is, a file that commit wrote, given back and dropped by a re-cut, is refused if a later round changes it again; the line names those this re-cut dropped. `pdkit slice materialize --issue <n> --slice <i> --force`, the rebuild it names, records the cut: it makes the branch one commit again, or one per group, and the next push puts that on the pull request |
| `pdkit slice re-cut` says a branch was not cut, or does not read as cut, for the slice as the graph has it | an approved join or split left the slice on the branch of a slice before it. `pdkit slice materialize --issue <n> --slice <i> --force` cuts the branch for the slice, then the re-cut again; work that branch holds and the cut does not goes into the working branch by hand first. If you know a round on that branch gave the file back and a squash left no commit to show it, set the cut by hand as the refusal says instead: the rebuild would put the file back. "Does not read as cut" means no record of the cut and no reflog that has it, so its first commit stood for the cut. A round's file an amend folded into it is set by hand the same way, and so is a file a round gave back, a re-cut dropped and a later round changed again; then the rebuild the refusal names records the cut |
| `pdkit slice materialize --force` says the change set forks elsewhere than the branch stands | the change set was cut where the work began, and the branch stands on a newer base: `pdkit slice re-cut --issue <n> --slice <i>` puts it where the branch stands, then `--force` again. Moving the branch onto a newer upstream is `/pd:resume`'s |
| `pdkit slice materialize` says the slice below closed without merging | the cut approved stands the slice on work that will not land, and cut on `main` it would go without it: `/pd:slice <n>` cuts again, and you approve the new cut. `pdkit next <n>` names it, and `pdkit pr create` refuses the slice wherever its branch stands, unless `--base main` by hand opens a branch already cut |
| a review round answered without a push, and `pdkit next <n>` still names it | `pdkit state <n> --to pr-open --reason "<round on #k answered, nothing pushed>"` — the pull request waits on its reviewer again |
| a quickfix outgrew its thresholds | `pdkit issue escalate <n>`, from `quickfix`, then `/pd:triage <n>` — the requirements from the issue, their R-IDs, the route again; once its pull request is open, `pdkit issue rework <n> --reason "<why>"` |
| an issue triaged for the quickfix route is to be planned instead, and `/pd:quickfix` has not run | `/pd:triage <n>` — on your yes it clears the route, `pdkit state <n> --to triaged --reason "<why>"`, then the requirements, their R-IDs and the route again. `pdkit state <n> --to planned` refuses the quickfix route |
| `pdkit state <n> --to planned` says no requirement is allocated | `/pd:triage <n>` — its record step allocates the R-IDs a plan traces; with the requirements already agreed in `issue.md`, it reads them back and allocates them, and the route stays |
| an answered issue turned out to need product work | `pdkit next <n>` names the way: `/pd:triage <n>`, which settles that work's requirements and route and moves the issue `answered → triaged` — or `/pd:plan <n>` when a triage before the answer allocated R-IDs |
| an adopted plan's approval says no requirement is allocated | `pdkit ids requirement <n>`, once for each requirement the plan lists, in its order; then the approval line again |
| something must be set aside | `pdkit defer new --issue <n> --what "<it>"` — drafts the follow-up issue |
| a task stopped because the plan is wrong | `pdkit task stop --finding <f.json>` — what is wrong, evidence, what else it reaches, the decision, what to change |
| what goes in the amendment after a stop | `pdkit amendment draft --issue <n> --out <f.json>` in a new session on opus — `opus#xhigh`, the model the plan's critic runs on; no command sets it, so pick it in `/models`. Finish every `[FILL IN: …]` |
| a stop turned out not to be the plan's fault | `pdkit task clear --issue <n> --report T1-1 --reason "<why>"` |
| a `/pd:plan` session ended before the approval — how do I go on? | `/pd:plan <n>`, nothing after it; `pdkit next <n>` names where it resumes: the critic's round, the findings waiting for you, the decisions to apply |
| an approved plan has to change | `pdkit amendment new --issue <n> --values <f>` (requirement changes as `rows`, tasks in a plan's shape), then `approve` — applies them to the R-IDs and plan.md; one with tasks is reviewed in `/pd:plan` first |
| an approved amendment did not reach the record, plan.md or tasks/ | `pdkit amendment sync <A> --issue <n>` — writes missing task files, withdraws replaced ones |
| a phase went wrong and should be undone, not restarted | `pdkit rollback <n>` to see what comes back, then `--confirm`. Published work and the journal stay. A review round whose decisions were kept is ended by the rollback itself: `review-in-progress` back to `pr-open`, a move the history keeps |
| review wants another change landed before this one | `pdkit issue draft-blocker <n> --what "<it>"`, publish it yourself, then `pdkit issue block <n> --by <issue> --reason "<why>"` |
| review wants the slices as one pull request | `pdkit slice join --issue <n> --slices 1,2,3`, then `pdkit pr supersede <old> --by <new> --body <f>` for each one it replaces |
| `pdkit slice join` says a branch is not what the change set has | review moved it. `pdkit slice re-cut --issue <n> --all`, then the join again with `--ref <working branch>`, as the refusal prints; in `sliced` the refusal names a `git checkout <branch> -- <file>` on the working branch instead |
| a token was issued and should not have been | `pdkit gate revoke` |
| upstream moved under an open branch | `/pd:resume <n>` — drift, rebase; a conflict in code made again by its task, a semantic one stopped for an amendment. Then `/pd:pr-sync <k>` pushes it, as `pdkit next <n>` names |
| a worktree is in the way | `pdkit worktree remove --issue <n>` |

---

<sub>Part of [Podman Desktop Kit for OpenCode](README.md). If a command here
disagrees with `pdkit --help`, the CLI is right and this file is a bug.</sub>
