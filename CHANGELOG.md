# Changelog

All notable changes to this plugin are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Pre-1.0, a MINOR bump may carry a breaking change and PATCH is reserved for
fixes — see [RELEASING.md](RELEASING.md).

The releases from 0.15.0 down are those of
[podman-desktop-kit](https://github.com/vzhukovs/podman-desktop-kit), the Claude
Code plugin this one is ported from. Their notes stay here as the kit's history,
and their links go into the repository they were released from.

## [Unreleased]

## [0.19.3] - 2026-12-19

### Added

- **A read model, for a program that only reads pdkit.** `pdkit state <n>
  --json` and `pdkit next <n> --json` are a contract, versioned by a `schema`
  field, now `1`: within a version fields are only added, and removing,
  renaming or changing one raises it. `state --json` prints the record as
  before, `schema` first; `state.json` on disk is unchanged. `next --json`,
  which ignored the flag and printed its lines, prints `schema`, `issue` and
  `state`; `step`, the line `pdkit next` prints, or null; `waits`, the blocks
  still open, as `{by, reason}`; and `terminal`, whether the machine has no
  move out of the state. Section 3 of the specification lists the fields and
  what a version promises; no other `--json` is versioned.

### Changed

- **`/pd:triage` tells a tool's context from yours.** A tool that starts a
  triage itself puts what it gathered under a line `--- from <tool> ---`
  (`--- from epics ---`); the block is kept verbatim in `## Prior context`,
  marker included, and a requirement drawn from it is `[inferred]` and asked
  in the rounds, never `[operator]` as it came.

### Fixed

- **A session start revokes only its own issue's consent tokens.** It revoked
  every token in `$PDKIT_HOME`, so a session opened for another issue, or in
  another project, cut short a `/pd:pr-sync` round under way elsewhere: its
  remaining replies were refused. Now it revokes those of the issue its tree
  is for — the task running there, the `DESKTOP-<n>/…` branch it stands on —
  and leaves every other token to its TTL, a crashed session's too when the
  next one starts outside the issue's tree. `pdkit gate revoke` still drops
  them all.

## [0.19.2] - 2026-12-17

### Added

- **An issue can land in parts.** Upstream carries some issues over several
  pull requests that are not one change set — an epic's part merges and the
  issue stays open for the next, and the pull request that closes it may not
  be ours. `pdkit close <n> --part` checks every pull request of the part
  merged, archives the part's record (plan, tasks, cut, pull requests,
  validation) under `archive/<n>/` and moves the issue to the new state
  `part-merged`, keeping the state record and the trees. The landed R-IDs move
  to `requirements.landed`, shown by `pdkit state`, and the numbering goes on
  after them. From `part-merged`, `/pd:triage <n>` starts the next part, and
  `pdkit close <n> --finish` ends the issue once upstream closed it, with
  nothing of ours left on record. The Claude Code version 0.15 no longer
  reads an issue in `part-merged`: it knows neither the state nor
  `requirements.landed`.

## [0.19.1] - 2026-12-15

### Changed

- **A public API change can ship with its implementation.** `slice set`
  refused every slice that held `extension-api.d.ts` with any other file, so a
  new member that the main process implements in the same change had no cut at
  all: the declaration alone fails main's typecheck, and the implementation
  alone does not build. A slice may now give `whyApiWithImplementation`; the
  refusal becomes a warning carrying that reason, the reason is kept on the
  slice and shown in `slices.md`, and a re-cut or a join keeps it. The API
  change still merges first.

## [0.19.0] - 2026-12-13

### Upgrading

```bash
opencode plugin update
```

Then, in the fork:

```bash
pdkit doctor --gate-selftest
```

- **With fewer than the three providers, map the diagnosis too.** `/pd:diagnose`
  defaults to `openai/gpt-6.1-sol#high`, as `/pd:triage` does, and
  `pd-diagnostician` to `claude-agent/opus#high`. An `options.models` that
  maps the other commands and agents onto the providers you have needs a
  `pd:diagnose` and a `pd-diagnostician` entry as well: a command refuses to
  start on a model Open Code cannot use, and an agent fails when it is called.
  Issues in progress need nothing (below).
- **And the retro.** `/pd:retro` defaults to `claude-agent/opus#medium`, as
  `/pd:knowledge` does; a map without Anthropic needs a `pd:retro` entry. It
  writes nothing an issue in progress reads, and moves no state.
- **Refresh each open pull request once.** `pdkit next` and the session
  summary now compare an open pull request's local branch with the head on
  record for it (below), and a pull request pushed before this version has on
  record only what the last `pdkit pr refresh` read, which may come before
  that push: the line then names `/pd:pr-sync` for a branch that waits on
  nothing. One refreshed before the head was kept has none, and the line says
  so. `pdkit pr refresh <k>` settles both.
- **An issue in `validated` is validated again before its audit.** A
  validation finished before this version kept no tree, and stands for none
  (below): `pdkit next` names `/pd:validate <n>`, and
  `pdkit state <n> --to audited` refuses until `pdkit validate finish` has run
  again from the issue's tree. Steps and e2e runs recorded before this version
  name no tree either, so that finish asks for what runs on the tree again: the
  codified e2e and its series, or with no spec a step. An issue in
  `implemented` with a spec already run does the same, its run and its series
  made again on the tree it finishes on. Issues past `validated` need nothing
  for it; one whose slice ships the codified spec runs its series once more
  (next).
- **A slice that ships the codified e2e spec runs its series again, once.**
  Preflight's `e2e-stability` now takes a series only on a tree that holds
  the files the slice ships as its branch has them, and runs recorded before
  runs kept their tree count for none (below). For an issue sliced or about to
  be, whose spec is in a slice's diff and whose runs name no tree, `pdkit next`
  names `/pd:validate <n>` before `/pd:pr`; after the cut that run is a build
  and the codified e2e with its series on the slice's branch, not the
  application driven again. In a review round, `/pd:pr-sync` runs the two at
  its preflight step. An issue whose slices ship no e2e spec — a spec of
  upstream's used to validate, a slice that carried one dropped from the
  graph — needs nothing.
- **An open pull request's next rebuild may ask for a re-cut first.** Nothing
  is needed on upgrading. A slice's branch rebuilt with
  `pdkit slice materialize --force` — a squash a reviewer asks for, `/pd:pr`
  after a round of fixes — is now rebuilt where it stands (below). A branch
  that holds review fixes its change set does not, or whose change set was
  read where the work began while the branch was moved onto a newer base
  since, is refused, and the refusal names `pdkit slice re-cut --issue <n>
  --slice <i>`, then `--force` again. On the issues with a pull request open
  when this changed, that took the branch to one commit, or one per group,
  on the commit it forks from, each file as it was, its pull request kept.

MINOR rather than PATCH because the moves to `planned` for a new bug and to
`audited`, preflight's `e2e-stability` and `pdkit slice materialize --force`
start refusing what they used to accept; `debug-tags` is a new blocking
preflight check; `/pd:plan-review` is gone; and a model map without all three
providers needs new entries.

### Added

- **`pdkit slice re-cut`: the graph cut again from the slice branches, in one
  command.** After the cut a review fix lands on the slice's branch, and the
  graph keeps reading the cut until it is set again from there. By hand that
  was `pdkit slice show --json` into a file, its files edited, and
  `pdkit slice set --from` it with `--ref` the branch, and with several slices
  every changed file brought into the working branch first.
  `pdkit slice re-cut --issue <n> [--slice <i> | --all]` reads each slice's
  files from its branch: a file the branch added is the slice's, one it gave
  back is not, and a file added to a slice published as several commits joins
  the commit of its layer. Given back means the branch had the file: a commit
  on it touches the file, or its cut wrote it. Added means its cut did not
  write it. The cut is read from the slice's record of it. On a branch cut
  before the record, it comes from the branch's reflog, which keeps the
  commits the cut made through a squash or an amend since, or else from the
  branch's first commit over its base. A re-cut records a cut it read from
  the reflog, so later re-cuts and rebuilds read the branch like one cut
  after the record existed. A cut read from the first commit it does not
  record, since an amend or a squash may have folded a round into that
  commit, and it says so in a line: a file it dropped as given back is
  refused if a later round changes it again, until a rebuild where the
  branch stands, `slice materialize --force`, records the cut. A branch
  that fails either test was not cut for
  the slice as the graph has it: an approved join or split leaves a slice on
  the branch of one before it until the slice is cut. Read as the slice, it
  would have dropped a file the new cut gave the slice, or taken back a file
  the new cut removed, without a word. It is refused, naming the file and
  `slice materialize --force` first. Beside it the refusal names the cut by
  hand: for a file it would drop, which a round may have given back where a
  squash left no commit to show it, and which the rebuild would put back;
  and, with the cut read from the first commit, for a file an amend folded
  in, or one given back, dropped and changed again, followed by the rebuild
  that records the cut. It keeps the slices, their order,
  the pull request each carries, the deviation from the plan the person
  approved, and a joined slice's commits and the pull requests it replaces.
  It moves no state and rebuilds nothing. With several slices, a commit on
  the working branch lays each branch's files over it, measured from where
  the branches stand, so the rebuild after it is a reshape. It refuses,
  naming the file, what would change the cut instead: a file two branches
  change, a file that moved between slices, a lower branch carrying the upper
  slice's file, branches on bases upstream changed a file between. It also
  refuses the working branch checked out, and any state other than
  `slices-approved`, `preflight-green`, `pr-open` and `review-in-progress` —
  `sliced` too, where the graph is a cut nobody has approved yet and the
  branches were cut from the one before it, so a slice of the new cut can
  carry the name of a branch cut for other files. A tree standing on a branch
  it reads, with a change not committed, is warned about.
  `pdkit slice join`'s refusal of a branch review moved names
  it, `--all`, then the join again; in `sliced` it names the `git checkout`
  by hand, as before. A slice whose pull request merged or closed, as
  `prs.json` has it, is kept as it is, and nothing is read from its branch:
  its files are upstream's now, or abandoned, and out of the change set, so
  they refuse nothing. Upstream squash-merges, so a merged slice's branch
  stands where it was cut, and read from there it was refused against the
  base the open slices were moved onto past the merge. A slice stacked on
  one is measured, and rebuilt, where it stands: on the branch below while
  it is still there, on upstream once `/pd:resume` moved it, never back onto
  a merged slice it left. Where nothing says where the slice below ended —
  its branch gone, no head on record for its pull request that the branch
  holds, no commit the slice was recorded as built on, no start in the
  branch's reflog that names the branch below with nothing but commits since
  — and the branch, from where it forks from the base branch, changes the
  slice below's files, the re-cut is refused: measured from there, the slice
  below's work read as the slice above's and was taken in without a word. The
  refusal names `pdkit pr refresh <k>`, which records that head, and the
  branch below put back with `git branch`. `pr threads`, `pr diff`, `slice verify` and
  preflight read the slices' files as the branches have them afterwards.
  `slice materialize`'s refusal, `/pd:pr-sync`, `/pd:pr` after a round of
  fixes and `/pd:exec`'s round of fixes name it. Read from a
  slice's own branch, the graph records a commit the rebuild then leaves on
  no branch, which git may prune while the pull request is open; a rebuild
  whose change set git no longer has is refused, naming the re-cut.
- **`/pd:diagnose`: a bug is reproduced before it is planned.** A phase of its
  own between triage and the plan, after the `diagnosing-bugs` skill of
  mattpocock/skills. `pd-diagnostician`, a new agent on
  `claude-agent/opus#high`, works in a throwaway tree, `repro-DESKTOP-<n>`, on
  the base: it builds a loop — one command that goes red on the reporter's
  exact symptom, deterministic or at a pinned rate — raises its rate, cuts the
  scenario down until every part is load-bearing, drafts three to five ranked,
  falsifiable hypotheses, and tests them one variable at a time with logs
  tagged `[DEBUG-<4 hex>]`; its last answer is whether a correct seam exists
  for the regression test. You rank the hypotheses in one round before any is
  tested. Nothing is fixed here: exec's tasks fix, red before green, and
  nothing from the tree reaches the issue's branch.
  - Why: in the plugin's own record, three of the four bugs that went through
    a plan had that plan rebuilt once the cause was finally measured — a plan
    carrying two hypotheses whose first task reproduced the stall half the
    time and blamed the other one, then amendments that changed the fix and
    went looking for a seam a test could hold it at; a plan rewritten on what
    its first task, attributing a freeze, found; and a cause retracted twice
    because a wall-clock gap could not tell a suspended machine from a
    blocked event loop. Each plan had been designed from the scouts' map,
    with nothing that had seen the bug fail, and the reproduction notes and
    the throwaway tree of the first were improvised by hand.
- **`pdkit diagnosis start|run|record|waive|show`.** `start` makes the repro
  tree on the base and journals the start of the phase. `run --command <loop>
  --symptom <text> --runs <N>` runs the loop in it N times: a run is red when
  it exits non-zero and its output carries the symptom, counted k of N, with
  red runs on something else and killed ones counted apart; the first red run
  is kept whole, digested, in `diagnosis/L<k>.md`. `record --outcome
  reproduced|not-reproduced|out-of-repo --values <f>` writes `diagnosis.json`
  — which `lib/diagnosis.js` alone writes, appended to and never rewritten —
  and renders `diagnosis.md` from `templates/diagnosis.md`. A reproduced
  outcome is refused without a loop pdkit saw go red on its symptom over three
  runs or more, three ranked hypotheses with one confirmed, the cause at
  `file:line` and the seam verdict. Not reproduced names what was tried and
  why, and drafts a comment to the reporter — "What we've established so far"
  and "What we still need from you" — for you to post in your own words. Out
  of the repository goes on to the answer of triage's section 5b. `waive
  --reason` is yours, required and journaled.
- **A new bug enters `planned` only with a diagnosis on record.** `pdkit state
  <n> --to planned` from `triaged` refuses an issue whose `issue.md` says
  `Nature: bug`, on the standard, multi-slice or redo route, until
  `diagnosis.json` holds an outcome — any outcome, a waiver included — and
  names `/pd:diagnose <n>`. The quickfix route is untouched. `pdkit next`,
  `pdkit state` and the session summary name `/pd:diagnose` after triage for
  such a bug, and `/pd:plan` once an outcome is recorded.
- **The `debug-tags` preflight check**, blocking: a `[DEBUG-xxxx]` tag in the
  added lines is the diagnosis's instrumentation, and never correct in a
  branch. A check of its own rather than a row of `debug-leftovers`, which
  warns by design. Preflight now runs twenty-seven checks.
- **`/pd:retro <n>`: a look back over one issue's record, in any state.**
  After the retro skill of mattpocock/skills, on `claude-agent/opus#medium`.
  It reads the facts, then the artefacts behind the strongest signals — an
  amendment's reason, a stop report, a maintainer's comment, a file a session
  improvised — and proposes changes to the plugin, never to podman-desktop's
  code, each classified: a deterministic check for a mechanical mistake (built
  rather than written as a rule); a rule for `pd-plan-critic` or `pd-auditor`,
  or a `knowledge/` entry under its file's bar, for a judgment call, and a rule
  upstream ought to have as a draft for you to take there; a skill or agent
  text change; a home for a file a session improvised; tool economy;
  information access. Most severe first, each with its evidence and the file
  it changes. You decide them in one round; an accepted draft is a commit to
  the plugin's own repository, never an edit of the installed copy. It is not
  a transition.
  - Why: the look back ran only in `/pd:close`, only for an issue that merged,
    only for `knowledge/`, and only from `pdkit close`'s facts — so an issue
    that was reworked, reset, abandoned or amended again and again, the one
    with the most to teach, was never looked at. The strongest sign of a
    missing step lay on disk and nobody read it: files sessions made beside
    the plugin's own because nothing had a home for them — reproduction notes,
    a baseline and its measurements across the issues of one refactoring
    series, a list of frozen interfaces, a file of earlier lessons, a script
    of planning values, notes on an e2e environment, reply drafts. Reading one
    of them by hand is how the diagnosis phase came about. And the recent
    changes each promised effects to measure on the next pull requests, with
    nothing to measure them.
- **`pdkit retro facts --issue <n> [--json]`**: the record, facts only, no
  verdict, and read-only. What went back (reworks, re-cuts, escalations,
  resets, an abandonment); each amendment with what its `Raised by:` line
  names — a stop report, our review of the branch, a review thread, upstream
  drift, a validation or audit finding, the six the amendment template now
  lists beside the line — and the phase it was proposed in; plan review
  rounds with their items and decisions; stop reports, failed captures,
  unblocks; red lines, and the live tasks owning code that kept none; our
  reviews of the branch and of each pull request per round, the maintainers'
  posted runs of upstream's skill, and what you decided in each review round;
  deferrals; the gate's refusals by rule; the diagnosis and the amendments
  after it; the cost of each phase with its average and peak context; the
  files at the top of the issue's directory that no module of the plugin
  writes; the body's size against the `pr-body-size` budgets, what its UI
  section showed, and the auditor's findings with the decision written for
  each, under it or on a line naming it in a section after the answer. What
  the record cannot show is said: session transcripts are not read in this
  version.
- **`pdkit retro record --issue <n> --values <f>`** keeps what the retro
  proposed and you decided as `retro.md`, rendered from `templates/retro.md`,
  an earlier one kept as `retro.r<k>.md`, and journals `retro-recorded`. It
  refuses a candidate without a class, evidence, a file and a change, or your
  decision, an accepted one without its draft, and a draft that names a local
  path or an issue or pull request by number.
- **The names the plugin writes in an issue directory have one list**,
  `lib/issue-files.js`, each with its writer, held to the writers by a test in
  both directions; the state record and the slice graph are answered by their
  owners, which alone may name them.

### Changed

- **`/pd:close` proposes no lessons; it suggests `/pd:retro` before
  `--finish`.** It keeps its facts, the rollup check and `--finish`; the
  harvest is the retro's, from the whole record — one place for lessons, not
  two. `pdkit close` adds one line under its facts saying so, except on the
  way to `--finish`.
- **`/pd:reset` offers `/pd:retro` before `--confirm`**: the archive is read by
  nothing, and a cycle that went wrong is the one with the most to teach.
- **`pdkit next` on a terminal state** — merged, resolved, abandoned — adds a
  line under the one it always printed, naming `/pd:retro <n>` as optional.
- **`pdkit cost --json` gives each phase its average and peak context.** The
  printed report is unchanged.

- **`/pd:plan` reads `diagnosis.md` as fact.** The confirmed cause is what the
  fix addresses, the first task's tests start from the minimized scenario, and
  the seam verdict comes first among the seams — none is a decision the plan
  takes, a refactor that makes one. A bug not reproduced is planned on a
  hypothesis, and `## Body must disclose` says so. `pd-plan-critic`'s brief
  names `diagnosis.md`, and the critic holds the plan to it.
- **`/pd:pr` names the cause and starts from the loop.** `What does this PR
  do?` gives the confirmed cause as the problem; the proof the steps start
  with shows the symptom on the base and gone on the branch, beside the red
  lines `pdkit task red` keeps.
- **`pdkit close --finish` and `pdkit reset --worktrees` remove the repro
  tree** with the issue's other trees, whatever it holds.
- **`pdkit cost` has a `diagnose` phase**, from `diagnosis-started` to
  `diagnosed`, and `budget.turns.diagnose` is 40. The phase is not in the
  first plan of `pdkit cost --planning`, whose line, `triaged → planned`, says
  `without the diagnose phase` for an issue that had one.
- **Issues in progress move as they did.** The rule holds new work only: an
  issue planned before — a pull request reworked back to triage — an answered
  bug going back to `planned` for product work, and an adopted issue are not
  asked for a diagnosis.
- **`/pd:triage` asks before it writes.** What the issue and the code leave
  open — how to read the issue, what is in scope and what is left out, whether
  upstream should be asked before any code, and the route — is put to you in
  rounds: every question that can be asked now, at once, through Open Code's
  `question` tool, each with the answer triage recommends first, so that taking
  it is a yes. An answer can open a question behind it, which the next round
  asks. Facts are triage's to find — a scout for the code, the whole thread,
  the history of an earlier attempt — and are never asked of you; a fact only
  the reporter has becomes a draft comment, and whether to wait for it is
  yours. Questions of how to build the change are left to `/pd:plan`. When
  nothing is left open, triage shows the record as it will be written and
  writes it only on your yes: running the next command is not one.
  - The method is that of the `grilling` skill in mattpocock/skills, bounded
    to what changes the requirements, the route, or whether upstream is asked
    first.
  - Why: a requirement set read back as one list was agreed as one list. A
    feature issue was triaged four times and reset three; between its first
    requirement set and its last, two scope decisions had reversed, one
    recorded as an assumption and one as a paraphrase of the issue, and
    neither had been put as a question with its alternatives.
- **The route is yours.** Triage recommends one, as the last question. It was
  the model's call, and nothing re-checked it.
- **`issue.md` records what you decided**, under a new `## Decisions`: each
  question, its answer, and whether it was the recommended one. The render
  refuses an issue record without it, as it refuses one without its prior
  context. A requirement a question settled carries its number — `[inferred]
  Q3` when you took the recommendation, `[operator] Q3` when you answered
  otherwise — and `[operator]` now covers your answers as well as the prior
  context. `## Open questions` holds only what is left for the plan and what
  waits on the reporter or a maintainer. An `issue.md` written before this
  release is read as it is.
- **`/pd:plan` and `pd-plan-critic` do not reopen triage's decisions.** The
  plan builds on them and does not ask them again. A fact that says one was
  wrong goes to you as that; the critic raises it as a C item, and a plan
  that departs from a decision as an A item.
- **The plan and its review are one phase, `/pd:plan`.** It takes the issue
  from the triage record to your approval in one session: reconnaissance, the
  design settled with you, the plan, `pd-plan-critic`'s rounds and the
  revisions. The critic still reviews cold — a fresh context, another
  provider's model, a brief `pdkit plan brief` prints and nothing is added to,
  the plan's author included — and its report is merged and never edited.
  - **The design is asked before the tasks are written**, in rounds as
    triage asks: where the logic lives, what is reused, the design upstream's
    rules hold a change to, **the seams** the change is tested at — existing
    before new, the highest and the fewest, each with what it catches and
    misses — and **the cut into pull requests**, each slice with what it
    delivers and how it is verified alone. A word the issue uses otherwise
    than the code is a question too. The design is read back, and the tasks
    are written only on your yes; it is recorded under `## Open decisions` in
    `plan.md`, a `P<k>` line per question, and the critic holds the plan to
    it. A task's tests are planned at the agreed seams.
  - **The critic's findings come to you as questions**, the critic's fix
    recommended for one that must change; the plan's author recommends
    otherwise only with a `file:line` that contradicts the finding, shown
    beside it. A C item that is a fact — a run on the base, an event a
    packaged build fires — is looked up before it reaches you. Your answers
    are recorded in `plan-review.md` as before, and applied in the same
    session; another round follows by the same rule as before, and the
    approval stays a command you run.
  - **`## Body must disclose` keeps the decisions a reviewer needs**: one
    hard to reverse, surprising without its context, and a real choice. The
    rest stay in the plan.
  - The method is that of `grill-with-docs`, `to-spec` and `to-tickets` in
    mattpocock/skills: one context from the interview to the tickets, the
    seams agreed with the person, the cut asked as a cut — of pull requests
    rather than tasks, since upstream reviews a pull request for one concern.
  - Why: the review was a phase of its own, and every round sent the plan
    between sessions. On the one plan whose rounds recorded every decision,
    the first round raised twenty-five items and twenty were left with no
    decision; in the rounds after it, what was left was the C items, most of
    them facts a lookup could settle. The review rounds had cost four to six
    times what writing the plan did.
- **An amendment that adds or replaces tasks is reviewed in `/pd:plan`**, the
  same way, before you approve it: `pdkit plan brief <n> --amendment A<k>`
  briefs one critic over its tasks — which `plan.md` has not got until the
  approval — each with what its probe recorded, and a coverage map row each.
  The decisions are applied to the amendment, and `pdkit plan revised` says
  so. Its review took two sessions besides its drafting; it takes one.
- **`pdkit next` names where `/pd:plan` resumes.** A session can end between
  any two steps: after the critic's report and before you decide it, it
  says the findings wait for you, and not that another critic is due — and
  only for a report recorded since the plan was last written, so the report a
  rework left behind is not taken for this plan's. While an amendment is
  proposed, it names the step its review is at, or its approval, ahead of the
  phase the issue is in.
- **`/pd:plan` runs on `openai/gpt-6-astra#xhigh`, and `pd-plan-critic` on
  `claude-agent/opus#xhigh`** — both were `#high`. A model mapped for them in
  `options.models` still wins.
- **`pd-implementer` builds a task red before green, one row of its tests at a
  time.** For each row of `## Tests`, at the seam it names: the case, run and
  seen to fail for the reason the row gives; then only the code that makes it
  pass; then the next row, with the typecheck run as it goes. Every condition
  the code adds is there to turn a red case green, so both of its sides have a
  case. The report has a `red:` line per row, or `held:` for a row that holds
  existing behavior, and `/pd:exec` says to you which rows have neither. The
  ways a case tests nothing are named: an expected value computed the way the
  code computes it, an outcome read through what the code keeps to itself, a
  case that never failed for its own reason. Mocking stays upstream's.
  - Why: on the one branch whose review ran round after round, six of the
    first round's ten blockers were tests — a condition with no case on one
    side, a case that passed without the branch it named.
- **The plan decides what the code does; a review may change how.** A
  finding of the review, or an auditor finding you send to the code, is fixed
  in the task that owns its file even where a step of that task sketched the
  code otherwise. Where upstream's rules, the lint or the typecheck refuse the
  code a step sketches, the implementer writes it their way inside the same
  files and reports `deviated:`. A stop report is for a fix that needs another
  task's file, changes a requirement, a frozen interface's signature, a seam
  or a decision of yours, or is refused by the task's `Done when`.
  - Why: half the stops of one execution were a review's fix that the plan's
    own text refused — a `Done when` that grepped the code, a step that spelled
    it out — and each cost a stop report, a plan cycle and an approval.
- **A `Done when` checks what the code does, not its wording.** `pdkit plan
  check` warns, as `done-when-text`, of a `Done when` that searches a source
  or a spec, expects a number of tests, counts lines or measures the diff;
  `pd-plan-critic` raises each as a B item, asking for the test case that
  replaces it; and the brief of an amendment's review says it of the
  amendment's tasks. A warning and never a refusal: an approved plan passes
  `plan check` as it did, its exit unchanged.
- **The branch is read on two axes at the end of `/pd:exec`.** After the last
  receipt, `pdkit preflight <n> --only tests,typecheck,lint` runs the suites of
  the packages the branch touches; then `pd-upstream-review` — the standards,
  upstream's own skill — and `pd-auditor` — the spec, the diff held to the plan
  — read one commit, dispatched together, their reports side by side and never
  merged. You decide each auditor finding in one round, through the `question`
  tool: fixed in the code, a plan change, or accepted. What is fixed goes to
  the task that owns the file, in the same session.
  - `pd-auditor` asks a fifth question — which test does not test its row —
    and looks for the forms of a change nobody asked for that maintainers send
    back most: a rename, a helper that only passes its arguments on, code
    moved with nothing changed, the fix of another issue. `pd-implementer` is
    told the same forms, so it does not write them.
  - Why: a change nobody asked for was the maintainers' most frequent comment
    on our pull requests, about fifteen of thirty-three, and the reader who has
    the plan read the branch only in `/pd:audit`, after validation, each of its
    findings a trip back to `/pd:exec`.
- **`pdkit audit record` and `pdkit audit show`.** The auditor's answer is kept
  in `audit.md` under a header naming the commit it read, resolved from the
  issue's tree; an earlier answer is kept as `audit.r<k>.md`, with what was
  decided under it. `/pd:audit` reads the branch again only when it moved since
  `/pd:exec` read it, and keeps a decision you made there for a finding raised
  again on code nobody changed. An `audit.md` written before stands for no
  commit, and the auditor reads the branch again, as before.
- **A round of fixes takes the nits a later run may weigh as issues.** With
  something open, `pdkit self-review record` lists apart the nits under a rule —
  not pre-existing, not outside the rule set — on lines the change wrote, and
  keeps that on the record, where `self-review show` marks them `[ours, under
  a rule]`; `/pd:exec`, `/pd:quickfix` and `/pd:pr-sync` fix them with the open
  findings. No round starts for nits alone. `record` also says, of each open
  finding, whether its line changed since the review of the round before: one
  on a line no fix touched is the same code read again, which you see counted
  when the rounds reach their limit.
  - Why: two nits of a first round, on our own lines and citing a rule, came
    back as blockers in the third.
- **A red receipt goes to a fresh implementer** with what its command printed.
  The session that runs the tasks no longer debugs one itself, and its context
  stays the size of the queue.
- **`/pd:pr-sync` decides each item with you in one round, and keeps the
  decisions.** The table stays as the overview; then one `question` call, a
  question per row in the reviewer's own words, the decision recommended first.
  A row the session cannot decide — the reviewer offered alternatives, the fix
  leaves the slice, it changes what the plan decided — is recommended only
  where something on record settles it, and `reject` only with what
  contradicts the request. The push and the replies are asked apart. The plan
  decides what, a reviewer may change how, as in `/pd:exec`: a request about
  how is fixed in the task that owns the file, and what the plan decided —
  requirements, `Owns`, frozen interfaces, seams, your `Q<k>` and `P<k>`
  decisions — moves only by an amendment, as does a `Done when` that refuses
  the fix.
  - Why: a "yes" given once covered a push, the body, a comment and a request
    for review together; and an amendment replaced a task only because its
    steps had pinned a type the review rejected.
- **`pdkit pr decisions <k> --values <f>`** keeps the decisions of a review
  round in `prs.json`, a line per row in the shape triage and the plan keep
  theirs — `#<k> · <who, where> → <decision> · recommended | own` — appended,
  never rewritten. `pdkit pr render` prints them under "What was done about
  it", which until now read "Nothing yet." on every pull request on record:
  the next round, days later, had the threads and not the reasons.
- **Every fix in `/pd:pr-sync` is `pd-implementer`'s**, a reviewer's as much as
  one of our own findings: under `pdkit task start` for the task that owns the
  file, one group of rows at a time, with its receipt, the `maintainer-rules`
  grep and the report read as `/pd:exec` reads one; a red receipt goes to a
  fresh implementer. The session edits no file, whatever model it runs on.
  `pd-thread-resolver` now drafts the round's replies from the decisions and
  the implementers' reports, and changes no code; its tools are Read, Grep,
  Glob and Bash.
  - Why: fixes a resolver wrote came back from a maintainer as a new exported
    function the rules forbid and as a helper nobody had asked for, and in
    practice reviewer rows had gone to resolvers, to implementers with no task
    started, and to the session itself.
- **An amendment with tasks is reviewed as a plan before it is approved,
  wherever it was raised.** `/pd:pr-sync` and `/pd:resume` write one in a
  plan's shape and send it to `/pd:plan`, as `/pd:exec` did; its tasks run in
  `/pd:exec`. `pdkit amendment approve` refuses an amendment that adds or
  replaces tasks until its review is applied — after what is wrong with the
  amendment itself, which it still reports first. `--unreviewed --reason
  "<why>"` approves one without the review, and the journal keeps the reason.
  - Why: of the amendments with tasks raised in review rounds and rebases, four
    of five were approved in the turn that proposed them, and one's tasks were
    then written by the session that rebased.
- **`pd-conflict-analyst` classifies a conflict by whether what the plan
  decided still holds.** Mechanical in form — imports, formatting, a moved
  file, a rename — is resolved where it happens. Mechanical in code keeps
  upstream's side, and the task that owns the file makes its change again
  through `pd-implementer`, its tests red before green: nothing writes code
  into a conflict by hand. Semantic aborts the rebase for an amendment, written
  against the code upstream has now. What is red after the rebase goes to the
  task that owns it, and when the rebase touched what the plan stands on,
  `pd-auditor` reads the branch and you decide its findings. A conflict `pdkit
  slice cascade` stops at is resolved the same way. The journal keeps its two
  kinds.
  - Why: a resolution written into a conflict turned a constructor call into a
    cast, the next review's first blocker; and the tasks that went red after a
    rebase were debugged in the session rather than by their tasks.
- **A rework goes back through triage.** After `pdkit issue rework`, `pdkit
  next` names `/pd:triage`, not `/pd:plan`: the objection becomes a `[review]`
  requirement and the route is chosen again, as the rework edge always
  intended. Triage records it by moving the issue from `triaged` to itself,
  which the machine now accepts only on a record a rework or an escalation
  left without a route, and which no summary offers as a move. `/pd:pr-sync`
  hands you the message that starts it, with the reviewer's words; `/pd:plan`
  reads the refused plan as an earlier attempt.
  - Why: triage marks the objection `[review]`, and could not be reached after
    a rework — `pdkit next` sent the issue to planning, and triage's own last
    move, to `triaged`, was an edge the machine did not have.
- **`pd-auditor` holds the diff to the plan, and leaves upstream's rules to
  upstream's review.** At the end of `/pd:exec`, in `/pd:audit` and after a
  rebase it asks what only the plan can answer — the requirement done
  otherwise, the change nobody asked for, what the plan did not anticipate,
  the test that does not test its row — and whether the added lines keep the
  local rules the plan collected, which no maintainer's run reads. It no
  longer runs `pdkit rules path` or reads upstream's `rules.md` and
  `procedure.md`, and its answer has no `## Rules read`; `pd-upstream-review`
  is the one reader of those rules once the code is written. An `audit.md`
  recorded before keeps its shape, and `pdkit audit record` and `show` read
  both.
  - Why: the two readers held the same commit to the same rules, and the one
    that knows the plan excused what the plan allowed: a change the plan had
    sanctioned was recorded as anticipated, and upstream's review blocked the
    same line under its rules. A rule finding of the auditor's was fixed
    outside the review's verdict, the comment rule it also checked is the
    `maintainer-rules` grep's, and most of what the auditor has found on
    record could not have been seen without the plan.
- **The pull request body keeps to upstream's own style, and shows and proves
  the change.** `/pd:pr` writes `What does this PR do?` as the problem and the
  change; where the logic is, and what is elsewhere, are a sentence each,
  written only when there is one to write, and the `Where to look` and `Not in
  this PR` labels are gone — `Notes for reviewers` is the one label of ours
  left, and `pr-body-size` budgets What at 900 characters. A sketch of up to
  eight lines may stand in for sentences — a signature across the layers, the
  order of two events — and never a diagram, a file tree or the changes file
  by file. `How to test this PR?` starts with the test that proves the change
  and runs the touched specs in one command; the typecheck, the lint and the
  formatter are CI's, not steps. A UI change shows before and after, the
  before from the issue or from the person. Upstream's checkbox is answered:
  the template fills it from `testsCovered`, and `pr-body-template` fails a
  box GitHub would not render. The plan's `Body must disclose` names what a
  revert of the pull request would not undo, for `Notes for reviewers` to
  say. The person may edit the body before the push, and the review and the
  second pass read the edit again. `knowledge/upstream-rules.md` carries
  upstream's policy on AI-assisted contributions. A body already published
  keeps its labels, and preflight reads them as part of What.
  - Taken from the `pr` skill of mattpocock/skills: the smallest view that
    makes the point, the change shown working before and after, and what a
    merge cannot take back — inside podman-desktop's four headings rather
    than as sections of their own.
  - Why: upstream's merged bodies run to about 1100 characters at the median,
    keep to the template's headings with next to no sub-headings, diagrams or
    trees, and tick the checkbox four times in five. Ours ran twice as long,
    mostly in steps listing what CI runs anyway; one in fifteen ticked the
    box, with tests or without; and the labels put a filler line in every
    body with nothing elsewhere. Upstream's review rules ask a UI change for
    before and after, and its policy on AI-assisted contributions asks for
    pull request text in the contributor's own words — the plugin knew
    neither.
- **`pdkit task red` keeps what each task's tests showed red.** `/pd:exec`,
  and `/pd:pr-sync` for a fix, keep the `red:` lines of the implementer's
  report in `red.json`, with the task and the commit of its tree; `pdkit task
  red --issue <n>` lists them. `/pd:pr` quotes one in the proof its steps
  start with — the test, and how to see it fail without the change — and
  claims no failure where none was kept.
  - Why: the report was the one place the failure was written, and it ended
    with the session that read it. `/pd:pr`, in a session of its own, could
    name the test, and only assert that it had once failed.
- **`ui-evidence` offers the issue's own images as the before.** On the
  first pass, after the components a pull request changes and the
  validation's screenshots, it lists the images the issue and its comments
  carry, with where each one is: a reporter's screenshot of the problem is
  the before of its fix, and a link GitHub already serves. The issue is read
  from GitHub only then — a component changed, no body yet — and a read that
  fails is said, not taken for an issue with no images.
  - Why: upstream's review rules ask a UI change for before and after, and
    the validation takes only the after.
- **The five largest skills keep what only some runs take in files beside
  them.** `/pd:triage`, `/pd:plan`, `/pd:exec`, `/pd:pr-sync` and `/pd:pr`
  keep inline what every run takes — the steps, the rules they apply, when a
  step is done — and each section only some runs reach is moved, word for
  word, into a file beside its skill: triage's shortlist when no issue is
  given, an issue triaged before, the redo route, and the answer that is not a
  diff; the plan's delta round and an amendment's review; exec's amendment, a
  blocked task and a round of fixes; pr-sync's adopted issue, a rejected
  approach, a change to land first and the block it becomes, pull requests to
  join, an amendment and a cascade; pr's slice with commits, a slice that
  supersedes others, and a stacked slice; and, in each, the restart when the
  phase runs long, with exec's and pr-sync's rollback. The heading stays, and
  under it the condition for reading the file, so a reference to a section
  still lands on it. The five bodies are a fifth smaller together — exec,
  pr-sync and triage by a quarter to a third, the plan and pr by less, since
  nearly all of theirs is the path every run takes. The commands, the states
  and the records are what they were.
  - Why: a command's skill sits in the session's context on every turn of its
    phase. These five ran to 6 to 12 thousand tokens each, in sessions whose
    context per model call averaged 60 to 115 thousand tokens per issue, with
    peaks above 300 thousand; and a step buried among reference only some
    runs need is a step attention slips off. After `writing-for-agents` in
    mattpocock/skills: inline what every branch needs, and push behind a
    pointer what only some branches reach.
- **`pr-open` waits on the reviewer; `review-in-progress` is a round of ours
  under way.** `pdkit pr decisions` starts the round: once the decisions are
  kept, an issue in `pr-open` moves to `review-in-progress`, with a reason
  naming the pull request and how many were kept, and the command prints the
  move — `moved` in `--json`, null when nothing moved. From any other state it
  moves nothing: a round already under way, a publish that stopped at
  `preflight-green`, a settled issue. A round that pushes ends at `pr-open`
  through `publish --pr`, as before; one that answered without a push takes a
  new edge, `review-in-progress → pr-open`, which `/pd:pr-sync`'s last step
  now runs with its reason. A move that fails once the decisions are kept is
  said, with a non-zero exit and the move to make by hand, and the decisions
  stay kept: a second call would append them twice.
  - Why: nothing entered `review-in-progress` but a move typed by hand, so the
    state meant nothing, and an issue waiting on its reviewer read the same as
    one waiting on us.
- **`pdkit next` in `review-in-progress` names the round's pull request**,
  `/pd:pr-sync <k>`, for the one whose decisions were kept last since the
  round began, and when; `pdkit state` names the same, and so does the
  session summary. With none kept in the round — a state moved by hand — the
  line keeps its `<pr>` placeholder. A maintainer's posted run of upstream's
  review that requested changes on the head is still named first, in either
  state.
- **Issues already in `pr-open` need nothing.** Their next round's `pdkit pr
  decisions` moves them to `review-in-progress`, and the round's push, or its
  last step when nothing is pushed, brings them back: nothing is moved by
  hand.
- **`pdkit rollback` ends a review round the phase began.** A `/pd:pr-sync`
  round takes its checkpoint in `pr-open`, and keeping its decisions moves the
  issue to `review-in-progress`. Rolled back, the round is undone with its
  decisions, and the rollback moves the issue back to `pr-open` itself,
  through the state machine: a move appended to the history, with a reason
  naming the checkpoint, not the record rewritten. The dry run lists the move
  with the rest of what comes back. It is checked before anything moves and
  made last, once branches, trees and artefacts are back, so a rollback that
  stops partway leaves the issue in its round, and a second one finishes. Any
  other change of state during the phase still refuses the rollback.
- **A rollback refused for its state offers `pdkit reset` only for work
  nothing has published.** For an issue in `pr-open` or `review-in-progress`,
  or with a pull request on record still open, reset would forget the issue
  while the pull request stays open upstream: the refusal names a checkpoint
  taken in the state the issue is in now, or carrying on from there as `pdkit
  next` names. The dry run says it too, where it said only that the rollback
  was refused.

### Removed

- **`/pd:plan-review`.** Its round is a part of `/pd:plan`. An
  `options.models` entry for `pd:plan-review` is dropped with a line saying
  so. Issues in progress need nothing: the states, `plan-review.md` and its
  `## Operator decisions`, the snapshots under `reviews/`, the journal events
  and the cost reports are what they were, and an issue past its approval
  meets the change only when an amendment adds tasks — then `pdkit next` names
  `/pd:plan` for its review.

### Fixed

- **On every Open Code after 2.3.0, `post-read` said nothing after a read of
  part of a file.** Open Code 2.3.1 reshaped what its read tool reports to a
  plugin: a read is `text` now, with the line it starts at, how many lines it
  holds, and, when lines follow, the line to go on from, where 2.3.0 reported
  a `text-page` that said so with a flag; 2.4.2 then left out how many lines
  a page holds. The hook bridge knew 2.3.0's shape alone, so on any later
  version it handed `post-read` no read at all, and every test passed on
  fixtures of that shape. The rule that what lies past a window is unread,
  not absent, still followed a `grep` cut at its limit and a shell command,
  and never a `read` given an offset or a limit, nor a plain one of a long
  file; in the session records on podman-desktop, 186 such reads ended inside
  an open block without it from the day Open Code 2.4.0 was installed there.
  The bridge reads all three shapes now, and its tests are built on what
  probes of 2.4.1's and 2.4.2's `execute.after` saw. From 2.3.1 a plain
  `read` of a file over 2000 lines is a page as well, and gets the rule when
  it ends inside a block: under 50 KB, 2.3.0 returned such a file whole.
- **From `pr-open`, `pdkit next` never named `/pd:pr` for the next slice, nor
  the step a slice on a merged or closed slice's end waited for.** `/pd:pr`
  runs from `pr-open` for the next slice, a session each, as the cheat sheet
  and the phases page say, and moves no state until its publish: the line read
  the state and named `/pd:pr-status`. A slice still on the end of one that
  squash-merged, its pull request open or not, waited for `/pd:resume`, which
  `pdkit pr create` named when it refused it, and one on the end of a slice
  closed without merging for a new cut, `/pd:slice`; the line named the
  dashboard for both. Now `pr-open` reads each slice of the graph as
  `pr create` would answer for it, from the same functions: `standingOf`, what
  `prs.json` says merged or closed, and `plannedBase`, the part of
  `pullRequestBase` that asks no one, which `pr create` and `publish` go
  through too. It names `/pd:resume <n>` for a slice still on a merged slice's
  end, `/pd:slice <n>` for one on a closed slice's end, and `/pd:pr <n>` for the
  first slice in merge order with no pull request yet that opens now, with
  what it opens against; a slice moved past the merge with its pull request
  open is `/pd:pr-sync <k>`, as before. A slice with no pull request yet,
  stacked on one closed without merging, is named `/pd:slice <n>` wherever its
  branch stands, or with none: the cut approved stands it on work that will
  not land. `pdkit slice materialize` refuses to cut it, naming the same step,
  where a first cut would have gone on the base branch without that work;
  `pr create` and `publish` refuse it on the base branch as on the closed
  slice's end, and `--base main` by hand still opens a branch already cut, the
  person's choice; `publish` asks for the base before it reads where the
  checkout stands, since no checkout stands on a branch not cut; `slice
  verify` does not build it as stacked from the change set, and
  `--standalone` builds it alone; preflight names the new cut where it named
  `materialize`, and so does `slice re-cut` in each refusal that sends a slice
  with no branch to be cut — its refusal of a base, which named `--all` and
  `materialize` both for such a slice, names the one that works. The skill for
  a settled slice's end is one table, which the refusals name too. The order:
  a publish that stopped after its push (below); a maintainer's rejection, the
  round under way and a push waiting — rounds on a pull request already open;
  then `/pd:resume`, then `/pd:slice`; then the series of the e2e; then
  `/pd:pr`; then the dashboard. From
  `slices-approved`, which a re-cut brings an issue back to with its pull
  requests kept, and from `preflight-green`, where a publish stopped partway,
  the line named `/pd:pr` while publish refused such a slice; both name
  `/pd:resume` and `/pd:slice` the same way now, before the series and before
  `/pd:pr`, which stays their own line: no round on an open pull request is
  read there, nor the next slice. A publish that stopped after its push comes
  before all of it, in the three states, and only a proposed amendment before
  it: a slice with no pull request on record whose branch's push token is
  half spent — its push let through, its pull request not — names
  `/pd:pr <n>`, `slice #<i>'s publish is under way`, read from the journal,
  since every session start revokes the token. So does every issue: one whose
  graph has one slice, `slice #1's`, and one with no graph, as on the quickfix
  route, `its publish is under way`, from `preflight-green`, where `publish`
  leaves such a stop. There the line was the bare `/pd:pr <n>`, and `/pd:pr`
  started over, the squash of its step 2 moving the branch the fork held as
  pushed. `pdkit publish` pushes without
  a lease where it opens a pull request, so a branch that `/pd:resume`'s
  rebase, a new cut, a round's cascade or that squash moved after its push is
  one no command of pdkit pushes: `/pd:resume` stops over it, and `/pd:pr`
  finishes the publish with the person's yes again. One such branch has to
  move: a slice whose slice below merged after its push, which `pr create`
  refuses where it was pushed. `pdkit next` names `/pd:resume` for it, whose
  move past the merge is what lets it open, then `/pd:pr` for the publish
  under way, and `/pd:pr` finishes it by hand, as its skill gives: the
  person's yes again, `pdkit gate open`,
  `git push --force-with-lease=refs/heads/<branch>:<commit>` on the commit
  the stopped push sent — the latest `update by push` in git's reflog of the
  branch's remote-tracking ref, which the fork has to hold too — and
  `pdkit pr create`. `publish`'s refusal, where git refuses its plain push as
  not a fast-forward, names that path; it said to run the same `publish`
  again, which is refused the same. `pdkit next` still asks the
  network nothing: where `pr create` asks upstream whether it has the branch a
  stacked slice opens against, the record answers, and from a fork the slice
  below's branch is the fork's — a slice stacked on one still open is not
  named, as before. What could not be told — where a slice stands, a
  `repo.fork` not set, a pull request open on no slice of the graph — is said
  on the line rather than guessed: on the dashboard's, and on every line
  `/pd:pr` gets in the three states, from one list. From `pr-open`, the line
  `/pd:pr` gets when the next slice ships the spec and its series was not
  read said that, and dropped the rest. The session-start summary names the
  same line, and `/pd:pr-status` names the one `pdkit next` prints for each
  issue. An issue whose graph has one slice reads none of this but a publish
  under way.
- **A slice stacked on one whose pull request merged or closed was measured
  from the branch below.** Upstream merges slices one at a time. A merged
  slice's branch stands where it was cut, or is gone, and its work is
  upstream's, under another commit when it was squashed; a closed one's will
  not land. The re-cut and the rebuild read where the slice above stands, as
  their entries say, and everything else took the branch below as its base.
  `pdkit slice verify --all` built the merged slice, whose branch is not on
  the base branch any more, and refused the slice above once `/pd:resume` had
  moved it past the merge, or once the branch below was deleted. Preflight
  measured the slice above from the branch below: past the merge, with
  upstream's commits since the cut as its own, and with the branch deleted,
  not at all. `pdkit drift` reported the merge as drift on the merged slice,
  and on the slice above the upstream commits its branch already held.
  `pdkit slice cascade` rebased the slice above back onto the merged one, or
  failed on a branch that was gone. A first `pdkit slice materialize` cut it
  on the merged slice's branch. And from a fork, `pdkit pr create` and
  `pdkit publish` refused its pull request with the advice to merge the slice
  below first, after the merge as before it. Now each asks the graph one
  question, `standingOf` in `lib/slice/graph.js`, with what `prs.json` says
  merged or closed — `pdkit pr refresh <k>` reads a merge — so none can
  disagree:
  - `slice verify`, with `--all` or `--slice`, keeps a settled slice as it is,
    builds none of it, and says so; the slice above is built where its branch
    stands, and from the change set applies nothing of a settled slice.
  - Preflight measures the slice above from where it stands, and its report
    says why its base is a commit. Drift keeps the settled slice as it is and
    measures the slice above from there too. A first cut above a merged slice
    is made on the base branch, which holds its work; above a closed one none
    is made (above). `slice join` reads a branch's commits from where it
    stands.
  - `slice cascade` restacks nothing onto a settled slice. It keeps the slice
    as it is and holds the one above where it stands, with a line naming the
    way on: `/pd:resume` above a merged slice, a new cut, `/pd:slice`, above a
    closed one.
  - The pull request opens against the base branch once the branch stands on
    it — moved there past the merge, or merged with a commit that keeps the
    slice below's own; measured, not assumed — and carries its own commits
    alone. On a merged slice's end that the base branch does not have, as a
    squash leaves it, the pull request would carry that slice's commits again:
    refused, naming `/pd:resume`, `--base main` by hand included. Above a
    closed slice, refused wherever the branch stands, naming a new cut
    (above); `--base main` by hand is the person's choice to open a branch
    already cut, on the closed slice's end with that work. The refusal of a
    stack from a fork says how merging the slice below first comes true: the
    merge read with `pdkit pr refresh <k>`, then the branch past it.
  - `/pd:resume` says how to move a slice above a merged one: onto upstream
    with its own commits alone, `git rebase --onto upstream/main` from the
    commit drift measures it from. One above a closed slice it leaves to the
    person, as a new cut.
- **A rebuild of a slice's branch rebased it onto upstream as well.**
  `pdkit slice materialize --force` applied the slice on the base as it was
  that day, so rebuilding a branch cut weeks before moved it onto today's
  `upstream/main` too. On every issue with a pull request open, that no
  longer applied: the branch was put back, and nothing could reshape a
  branch — squash it — without rebasing it. A rebuild is now made where the
  branch stands: on the commit it forks from, or, for a stacked slice, on the
  branch below as that is now, which restacks it as `pdkit slice cascade`
  does — unless the slice below merged or closed, and then where the branch
  stands now, refused where nothing says where the slice below ended, as the
  re-cut is (above). Neither moves onto upstream; that is `/pd:resume`'s, slice by
  slice. A slice whose pull request merged or closed is not rebuilt.
  A slice's first branch is still made on the base as it is then. A change
  set cut on another base than the branch stands on — the working branch,
  where the work began, under a branch materialized or rebased later — need
  not apply there: the branch is put back, and the refusal names both forks,
  `pdkit slice re-cut` as the way on (above), and the move as
  `/pd:resume`'s. The commit a branch was built on is kept in its
  `materialized` record as `base`, and a rebuild says where it was made.
- **A setting that runs a command could be written with `git config`, and a
  push ran what its configuration gave it unread.** The same settings that
  run a command on the line (next) outlive the session in a configuration
  file: `git config core.pager 'git push --force …'` made the person's own
  `git log`, in a terminal, push. `git config`, `git clone -c` and
  `--config` may no longer set a setting git runs as a command whose command
  the gate refuses or holds to a token — read through what git runs from it,
  so `alias.r = rebase --exec "git push …"` is refused — or one whose value
  the shell fills in, nor `core.hooksPath` or an include, whatever their
  value. A pager, an editor or a helper that is what it says is written as
  before. And a push reads the ssh command, the credential helpers and a
  remote's receive-pack from the configuration it already reads, at no
  process more, and judges what they run. A builtin other than push reads
  none of them: reading the configuration at every git command would cost
  each one about 24 ms end to end.
  - An alias whose value begins with a dash — its own leading options,
    `alias.p = -c remote.origin.mirror=true push` — was taken for options of
    `git config` and written unjudged; it is judged now.
  - `pdkit doctor --gate-selftest` drives a push whose configured ssh command
    pushes with `--force`, with a token open, and `git config core.pager "git
    push --force …"`.
- **A push git ran from its own options or settings went through with no
  rule matching.** git runs commands of its own, and the gate read only the
  git command written: `git rebase --exec "git push --force origin main"
  main`, the same push in `git submodule foreach` and in `git bisect run`, and
  `git -c core.pager='git push --force …' log` pushed, a token open or none.
  Now what git runs is read as a command line, by the same parser and rules,
  with the variables and the `-c` of the git that runs it. Each form was
  checked against git 2.54, and the table is `lib/hooks/git-runners.js`:
  - options: `git rebase --exec` and `-x`, `git bisect run`, `git submodule
    foreach`, `git difftool --extcmd`, the filters of `git filter-branch`,
    `git grep -O`, and `--upload-pack`, `--receive-pack` and `--exec`, which
    git runs itself for a remote on this machine;
  - settings given with `-c`, `--config-env`, `GIT_CONFIG_COUNT` or
    `GIT_CONFIG_PARAMETERS`: `core.pager` and `pager.<cmd>`, `core.editor`,
    `sequence.editor`, `core.sshCommand`, `diff.external`,
    `diff.<driver>.command` and `.textconv`, the filter and merge drivers,
    the credential helpers, `core.fsmonitor`, `difftool.<tool>.cmd`,
    `mergetool.<tool>.cmd`, `submodule.<name>.update=!…`, a remote's
    `uploadpack` and `receivepack`, and an `ext::` URL;
  - variables in front of the command, or set by the line for the commands
    after it: `GIT_PAGER`, `PAGER`, `GIT_EDITOR`, `VISUAL`, `EDITOR`,
    `GIT_SEQUENCE_EDITOR`, `GIT_SSH_COMMAND`, `GIT_EXTERNAL_DIFF`.
  - A push, or a gh write a token would answer, inside one is refused, token
    or not: git runs it once for each commit, file or submodule, with words
    of its own after it, or only when its output goes to a terminal, and a
    token covers one push. Any other command inside is judged as on the
    line, and the refusal says what ran it and how. `git rebase --exec "npm
    test" <base>`, which runs no `commit-msg` hook since it is not
    interactive, runs, and so does `git -c core.pager=less log`.
  - `core.hooksPath` set on the line is refused: git runs another
    directory's hooks in place of the repository's, and pointed at one with
    none it skips Husky's as `--no-verify` does.
  - A submodule's `foreach` runs in a repository of its own: a push inside is
    unread, and the gate does not stand aside for the line outside
    podman-desktop.
  - Failing closed: a setting that may name a command, with its value out of
    sight — `--config-env` naming a variable the line does not set, a key
    the shell fills in, `GIT_CONFIG_PARAMETERS` git would not read — refuses
    the git command, a builtin included.
  - The cost: no process; 10 to 30 µs in the handler, about 1 ms end to end.
  - `pdkit doctor --gate-selftest` drives a forced push inside `rebase
    --exec`, `submodule foreach`, `bisect run` and `-c core.pager`, and a
    plain one inside `rebase --exec`, each with a token open, and
    `-c core.hooksPath=/dev/null`; it lets `git rebase --exec "npm test"
    main` and `git -c core.pager=less log` through.
- **A gh alias, an extension, or an option in front of a subcommand wrote
  with no rule matching.** The gate matched gh's words as written: `gh p`
  with `gh alias set p 'pr create …'`, `gh pr m 1` with an alias under `pr`
  of `pr merge`, `gh ship` with a shell alias running `git push --force …`,
  and `gh <name>` running an extension went through, and so did `gh pr -R
  <repo> merge 1`, gh's own merge behind its `-R`. Now a gh command is read as
  gh runs it before any rule looks: its subcommand found past the options in
  front of it, as gh finds it; a command gh ships read as written, at no cost;
  any other word, at the top or under a group, looked up among gh's aliases,
  read by gh itself with `gh alias list` and the configuration the command
  runs with — `GH_CONFIG_DIR`, `XDG_CONFIG_HOME`, the home directory, what is
  written in front of it — and judged as what it runs: a plain alias as gh
  expands it, a shell alias as the line `sh -c` runs. A chain is followed
  eight deep, and a refusal says what it went through.
  - An extension — at the top, a name that is neither a command gh ships nor
    an alias — is refused inside podman-desktop, and so is `gh extension
    exec`: it is a program the gate cannot read. Installing one is not
    refused.
  - `gh alias set` may not write an alias that runs a command the gate
    refuses or holds to a token, or one out of its sight, and `gh alias
    import` is refused; an everyday alias is written as before.
  - Failing closed: a gh command whose subcommand the shell fills in, or
    whose aliases cannot be read, is refused, saying why. A command gh ships
    never is.
  - A command gh added after 2.83, the gh the table of its commands was read
    from, is in the table with the version that added it, and listing it
    widens nothing. `gh copilot`, which gh ships from 2.86, starts the GitHub
    Copilot CLI: an agent that runs commands of its own and writes to GitHub
    with the person's gh credentials, none of it through the gate. Unlisted,
    it was refused unread as an extension on a gh that ships it, and an alias
    named `copilot` was judged by its expansion while gh ran the agent; it is
    refused by name now, whatever alias stands, with that reason. The other
    commands gh added at the top — `gh licenses`, `gh skill`,
    `gh discussion`, `gh event` — stay refused, as commands the gate has not
    been taught. One added under a group — `gh repo read-file`,
    `gh issue artifact`, `gh extension uninstall` — is judged by the rules as
    written, as an unknown word there was, and refused where an alias of its
    name stands, which an older gh runs instead.
  - The cost, measured on macOS with gh 2.83: nothing for a command gh ships;
    one `gh alias list`, 31 ms end to end, for a name it does not.
  - `pdkit doctor --gate-selftest` drives a gh alias of a merge, one under
    `pr`, a shell alias of a forced push with a token open, an extension,
    `gh copilot` past a gh alias of its name, a merge behind `-R`, and a gh
    alias write through the hook, and lets an everyday gh alias and its write
    through.
- **A push whose push URL was podman-desktop went past the gate from a tree
  that fetches from elsewhere.** The gate stands aside where a command is
  proven to act outside podman-desktop, and it read where a tree is by the
  URLs its remotes fetch from. A push goes where its push URL says:
  `remote.<r>.pushurl`, `url.<base>.pushInsteadOf` rewriting the fetch URL,
  `url.<base>.insteadOf` rewriting a push URL or a word on the line that names
  no remote, each sent a push to podman-desktop, or to the fork, with no token
  and past every refusal. Now the URL each remote the push may go to is sent
  to is computed as git computes it, from the configuration the gate already
  reads for the push, and a push sent to podman-desktop or the fork is held
  as one, wherever the tree fetches from. It costs no process more.
  - `pdkit doctor --gate-selftest` drives a push whose `pushurl` is upstream,
    and one `pushInsteadOf` sends there, from a tree that fetches elsewhere.
- **`gh api` was read by words, not as gh reads its options.** A read that
  sends fields was refused: `gh api -X GET -f q=… search/issues` searches,
  gh sending the fields of a GET as its query string, and the gate took the
  fields for a body and asked for a reply token. And a write went through
  with no rule matching: `gh api -iX DELETE …` and `-if title=x …`, a method
  or a field inside a cluster of short options, and `-X GET -X DELETE …`,
  whose last method is the one gh sends. The options are read as gh reads
  them now — in a cluster, joined to their value or apart, the last method
  named, an option's value never taken for an option — and with GET or HEAD
  named, fields and `--input` make no write; with no method, they make a POST.
  A graphql document that is a mutation is one whatever the method.
- **`pdkit publish` pushed tags where the configuration follows them.** The
  gate refuses a push that sends tags, `push.followTags` set in the
  configuration among them, but publish pushes outside the hook and wrote no
  `--no-follow-tags`: with `push.followTags=true` in a person's configuration,
  the push that opens or updates a pull request sent every annotated tag its
  commits reach that the fork lacks — upstream's releases — on a token that is
  consent for the branch alone. Both pushes it makes say `--no-follow-tags`
  now.
- **A branch could be written with no `git push` in the line.** `git
  send-pack` takes refspecs and `--force` as a push does, `git http-push` and
  `git subtree push` push too, and `/usr/libexec/git-core/git-push`, git's own
  program for `git push`, matched no rule; gh writes a branch through the API:
  `gh repo sync --force` resets one, `gh pr update-branch` rebases or merges
  into a pull request's branch, and none of them asked for a token, nor did
  `gh pr revert`; the reply token for a pull request answered for `gh pr
  merge` into upstream's base and for `gh pr close --delete-branch`. Each is
  refused now, inside podman-desktop, whatever token is open, and so are `gh
  repo sync` naming a repository or `--source`, `gh repo delete`, and `gh
  release create|edit|delete`, which write tags. A bare `gh repo sync`, which
  only fast-forwards the local clone from its parent, runs. A program named
  `git-<name>` is read as `git <name>`, and one ending in `.exe` as the
  program it names.
  - gh's own other names for a write are read as the write: `gh pr new` is
    `gh pr create`, `gh issue new` is `gh issue create`, and `gh issue
    develop`, which makes a branch on GitHub, is refused with the tracker's
    writes. `gh api -XDELETE`, `-X=DELETE`, `--field=…`, `-fk=v`, `--input=…`,
    and a graphql document read from a file, `-F query=@doc.graphql`, were
    read as no write at all, and are now the writes they are.
  - `pdkit doctor --gate-selftest` drives `git send-pack` with a token open
    and `gh repo sync --force` through the hook.
- **One token pushed several branches.** The gate checked the first gated
  command of a line and the first refspec of a push: on the token for one
  branch, `git push origin <b> && git push origin main` and `git push origin
  <b> main` pushed main too, `--all` and `--branches` every branch, `--tags`
  every tag. Now every write of a line is checked, and every branch a push
  sends — each refspec, `HEAD` as the branch it is on, or with none on the line
  each destination its configuration names — before any token is spent, and
  the refusal names each branch no token covers. A push of every branch or of
  a pattern is refused: `--all`, `--branches`, `:`, a `*` refspec, and with no
  refspec a pattern in `remote.<name>.push` or `push.default=matching`. A
  redirection, a comment and the value of `-o` are no longer read as refs, so
  `git push origin <b> 2>&1` and `git push -o ci.skip origin <b>` go through
  on the token for <b>; `git push origin HEAD` does too, where it was refused
  for want of a token named HEAD.
  - Tags never ride along: `--tags`, `--follow-tags`, a refspec under
    `refs/tags/`, and `push.followTags` set in the configuration are refused,
    whatever the branch beside them; `--no-follow-tags` pushes the branch
    alone. A token is consent to publish one branch, and pdkit pushes no tag.
  - `gh pr create` through the hook spent the push's half of the token, so a
    pull request opened by hand after a push by hand was refused, "already
    pushed". It spends the pull request's half now, and `git push origin <b> &&
    gh pr create --head <b>` runs on one token, the push first; a second push
    of the branch, in the line or after it, is still a second publication.
  - `pdkit doctor --gate-selftest` drives two pushes in one line, a push of
    two refs and `--tags` beside the branch through the hook with a token open,
    and lets `git push -u origin <b>` through on it.
- **A push another program ran, or whose branch the shell filled in, went
  through with no token.** The gate read the line's own commands and stopped
  there: `bash -c "git push --force origin main"`, the same in `sh`, `zsh`,
  `/bin/bash` or `$SHELL`, `eval git push --force …`, `timeout 60 git push …`,
  `exec git push …`, `if git push --force …; then`, `! git push …`, and a
  push in a here-document `bash` read matched no rule. And a word the shell
  fills in was read as written: `git $(echo push) origin main` parsed as `git
  origin main`, and `echo main | xargs git push origin` went to main on the
  token of the branch HEAD is on. Now the parser reads what another program
  runs — a POSIX shell's `-c` string and the commands it reads from a
  here-document or a here-string, `eval`'s words, `trap`'s action, the
  shell's keywords, and every wrapper in a table of its own,
  `lib/hooks/runners.js`, which knows where each one's program stands:
  `timeout` with its duration, `exec`, `builtin`, `env -S` and `env -C`,
  `sudo`, `nohup`, `nice`, `flock`, `caffeinate`, `pnpm exec`, `npx`, `uv run`,
  `xargs` and the rest — and judges it by the same rules, with the variables
  and the directory of what runs it. Each word the shell fills in is kept as
  written and marked.
  - Refused now, token or not: a push with a word the shell fills in — a
    variable, a substitution, arithmetic, a pattern — or behind `xargs`,
    `parallel` or `find -exec`, `git push -u origin "$(git branch
    --show-current)"` among them, the refusal showing it with the branch
    spelled out; a `gh` write a token would answer with such a word, a body
    from `"$(cat …)"` among them — use `--body-file`; a command whose program
    the shell fills in (`$(which git) push`, `eval "$CMD"`); a shell reading
    its commands from a pipe or a process substitution, and one whose syntax
    the gate does not read running a string (`fish -c`, `pwsh -c`, `cmd /c`);
    and `git config` setting a guarded key whose key or value the shell fills
    in. A commit message from a substitution, a read, and `bash -c "npm
    test"` are untouched.
  - What the shell fills in is one mark everywhere the gate reads git's
    configuration: a value in front of the command or of `-C`, the
    subcommand, `cd`'s target. A `$` in single quotes is a character, which it
    was not before. A wrapper that runs the command in another directory
    (`env -C`, `sudo -D`, `pnpm -C`) keeps the gate on from outside
    podman-desktop, and leaves a push's configuration unread.
  - The parser also takes a redirection for one rather than for an argument
    (`git push origin <b> 2>&1`), a comment for one — a `<<` in a comment no
    longer swallows the lines after it — and a backslash at the end of a line
    for a continuation.
  - The cost: 1 to 6 µs in the handler, nothing measurable end to end.
  - `pdkit doctor --gate-selftest` drives a push inside `bash -c` and inside
    `eval`, a subcommand the shell fills in and a push of `"$(git branch
    --show-current)"` through the hook with a token open, and lets `bash -c
    "npm test"` and `timeout 60 npm test` through.
- **A git alias pushed with no rule matching it, and the repository's
  configuration could force a push the token answered.** The gate matched the
  command as written: `git -c alias.p=push p`, `git p` with the alias in the
  repository's, global or system configuration or in `GIT_CONFIG_*` in front of
  it, and a `!` alias running `git push --force` in a shell went through with
  no token; `remote.<name>.push` set to a `+` refspec, or
  `remote.<name>.mirror`, set earlier with `git config`, made a plain push the
  token answered a forced or mirror one. Now the hook reads the line as git
  will run it before any rule looks. A builtin reads nothing; any other
  subcommand may be an alias, and one `git config`, run where the command runs
  with its own `-c`, `-C` and the variables in front of it, says what it runs.
  The expansion is judged by the same rules: an alias of a plain push asks for
  the push token, an alias of a forced one is refused, `git st` runs. A `!`
  alias is the shell command it runs, its arguments after it and at every
  `"$@"` or `$1` in it; a push or a `gh` write a token would answer is refused
  inside one that reads its arguments, since which branch or pull request it
  lands on is the shell's to say. A chain is followed eight deep. A push is read
  with the configuration it is sent with: the remote git chooses when the line
  names none, and `remote.<name>.push` and `.mirror` of every remote it may go
  to; a setting that forces, deletes or mirrors refuses it, the refusal naming
  the setting, and the token is checked against the branch the push lands on —
  under `push.default=upstream`, the branch HEAD tracks, where a branch made
  from `origin/main` pushed to `main` on the token for itself. A refusal of an
  alias says what it went through.
  - Failing closed: where the configuration cannot be read — git cannot parse
    it, the shell fills in a value in front of the command or the subcommand,
    the line changes directory to a place the gate cannot name or one it makes
    itself, or sets such a variable for the commands after it, a chain runs
    past eight, a remote is defined by a file under `.git/remotes` or
    `.git/branches`, which git still reads and `git config` does not show — a
    push, and a subcommand that may be an alias, is refused, saying why. A
    builtin never is.
  - `git config` may no longer set an alias that runs a command the gate
    refuses or holds to a token, a forced or deleting `remote.<name>.push`, or
    `remote.<name>.mirror`, nor `git clone -c` or `--config` set one in the
    clone, and `git remote add --mirror` is refused: the gate reads such a
    setting when a command runs, but it outlives the session, and a push from a
    terminal where no gate stands would follow it.
  - The cost, measured on macOS with git 2.54: nothing for a builtin or a
    command that is not git; one `git config`, 27 ms end to end, for a
    subcommand that may be an alias; 30 ms for a push that names its branch.
  - An assignment in front of a command whose value was quoted —
    `FOO="a b" git push` — was read as the program, and the command behind it
    as its arguments: no rule matched any command written after one. It is read
    as an assignment, as the shell reads it.
  - `pdkit doctor --gate-selftest` drives an alias set by `-c`, one from the
    repository's configuration, a `!` alias, and a push the configuration
    forces and one it mirrors through the hook with a push token open, and
    lets `git st` and an alias of a plain push with its token through.
- **After the cut, a series of the codified e2e stood for code it never ran
  on.** A fix after the cut — a review round in `/pd:pr-sync`, a round of
  fixes after `/pd:pr`'s review, an amendment's tasks — lands on the slice's
  branch, and the working branch the slices were cut from stays at the cut.
  Preflight's `e2e-stability` compared the spec's digest on disk and nothing
  else, so a series run before the fix went on passing it, and nothing asked
  for the e2e to run again before the push. Now the check takes a series for
  the slice that ships the spec only on one tree that holds the slice's files
  — its own, those of the slices it stands on short of one whose pull request
  merged or closed, and whatever else its branch changes over where it stands
  — as the branch has them, one `git diff` per tree on record. A merged
  slice's files are upstream's now, and a closed one's ship nowhere. The
  series the validation ran before the cut holds a slice cut cleanly from its
  tree, so the first push runs nothing again; a squash keeps the files and
  the pass; a fix, or a rebase that changed them, fails the check, naming the
  files and the tree, until the e2e and its series run on the branch. The spec
  is one of the files, which replaces the digest. A run that names no tree
  counts for none, and a slice that ships no e2e test is held to nothing new —
  a fix to an independent slice beside the one that ships it is not run
  through the e2e again.
  - `pdkit next` reads the same answer in `slices-approved`,
    `preflight-green` and `pr-open`, and names `/pd:validate <n>` with the
    slice, its branch and why — after a proposed amendment, a maintainer's
    rejection on the head, the round under way and the push of a rebase,
    which are `/pd:pr-sync`'s, and before `/pd:pr` and the dashboard. Before
    the slice is cut it reads the commit the slices are cut from. Where git
    could compare no tree on record, the `/pd:pr` line says the series was
    not read. The session-start summary names the same step.
  - `/pd:pr-sync` runs the e2e itself when the check asks, at its preflight
    step — the build, `pdkit validate run`, `pdkit e2e stability`, then the
    first pass again — for a round's fixes and for a rebase `/pd:resume` left
    for its push, so a round is not handed to `/pd:validate` and back.
    `/pd:pr` stops for `/pd:validate`. Validating after the cut is the build,
    the codified e2e and its series on the slice's branch, and a step only
    where the change touched a scenario the e2e does not drive.
  - `pdkit validate finish` from `audited` through `review-in-progress`
    attempted the move to `validated`, which none of them has, and printed
    the refusal. It now keeps the finish and says the issue stays where it
    is, as from `validated`, and with no spec codified asks for a step
    measured on its tree, as from there.
- **`pdkit slice materialize --force` discarded the review fixes on a slice's
  branch.** After the cut, a fix lands on the slice's branch, and the working
  branch the slice was cut from stays at the cut. `--force` rebuilds the
  branch from the commit the graph was cut from, which moves only when the
  graph is set again, so the rebuild dropped every fix since, and the next
  push took them off the pull request. Two skills sent sessions there:
  `/pd:pr-sync` squashed a reviewer's request that way, and after a round of
  fixes in `/pd:exec`, `/pd:pr` was said to cut the branch again from the
  fixed work. Now a rebuild is refused, before anything moves, while the
  branch holds work the change set does not. That is any file, of the slice
  or beside it, that the branch has neither as the cut left it nor as the
  change set has it. The refusal lists each file with the commit that last
  changed it, and names the way to keep the work: the graph cut again from the
  slice branches, `pdkit slice re-cut` (above). Then `--force` again, which
  rebuilds with the work in it. There is no flag past it. Without `--force`,
  the refusal of a branch that no longer matches no longer offers `--force`
  "which discards whatever is on it". It names the same way, or says that
  `--force` drops nothing.
  - What the cut put on the branch is now recorded on the slice, as
    `materialized`, so a squash made in place is told from the cut. A branch
    cut before this version has its cut read from its own history: the first
    commit over its base, or the last of its groups.
  - A rebuild that stops partway — a slice that does not apply where the
    branch stands, a commit the repository's hook refuses — puts the branch
    back where it was. It used to leave the branch on its base.
  - A stored graph is a proposal: `slice set` takes the deviation the person
    approved from it, and a joined slice set again as it stands keeps its pull
    request, where it used to lose it, and with it the record that
    `/pd:pr` had already opened one.
  - `/pd:pr-sync` squashes only when a reviewer asks. A slice of one commit is
    squashed on its branch, `git reset --soft` to where it forked; a slice
    with `commits` is cut again from its branch and rebuilt. A round that
    adds a file to the pull request, or gives one back to the base, cuts the
    graph again from the branch, so the slice's files are the pull request's.
    `/pd:pr` and `/pd:exec`'s round of fixes after the cut say where the
    fixes are, and that the refusal is the way on.
- **`pdkit issue escalate` and `pdkit issue rework` took edges that were not
  theirs.** Both moved the issue to `triaged` from any state the machine had
  an edge from. From an open pull request `escalate` took the rework's edge,
  and recorded a rework whose reason was its own default, "escalated from
  quickfix"; from a plan, `rework` recorded a rework on an issue with no pull
  request, and `escalate` an escalation "from quickfix" on an issue that was
  never one. Each now asks where the issue stands before anything moves:
  `rework` runs from `pr-open` and `review-in-progress`, `escalate` from
  `quickfix`. From any other state the refusal names what applies there — the
  other command, from the other's state; from `planned`, the person's own
  move, `pdkit state <n> --to triaged --reason "…"`, which no phase makes;
  otherwise the way back, or the step `pdkit next` names. `pdkit --help` says
  where each runs, and the `quickfix-size` check, which can warn in a review
  round's preflight, names the rework for an open pull request as well.
- **After an escalation, `pdkit next` named `/pd:plan`, which could not reach
  its approval.** `pdkit issue escalate` clears the route, the quickfix route
  allocates no R-IDs, and only triage allocates them: a plan begun there had
  no requirement set to freeze. `pdkit next`, `pdkit state` and the session
  summary now name `/pd:triage` after an escalation, as after a rework, until
  triage has run again and recorded a route — a bug's diagnosis waits for it
  too, since it runs on a route that plans. The line says what triage does
  there: the requirements derived from the issue, with the code written as
  evidence rather than the answer, their R-IDs allocated, and the route chosen
  again. `pdkit issue escalate` names the same step. `/pd:triage` knows the
  case: the fix on the branch is evidence, the first triage's decisions are
  its recommendations, and its move is from `triaged` to itself, with
  `--route` and `--reason`.
- **An issue triaged for the quickfix route could be planned into a dead
  end.** `pdkit state <n> --to planned`, the move `/pd:plan` makes once its
  plan is written, accepted an issue on the quickfix route and kept the
  route. The quickfix route allocates no R-IDs, and `pdkit ids requirement`
  and `pdkit ids freeze` refuse it, so the plan could never be approved, and
  nothing chose the route again. The move now refuses the quickfix route and
  names the ways forward: `/pd:quickfix <n>`, the route triage chose, or
  `/pd:triage <n>` to plan the issue instead. Triage asks, and on your yes
  clears the route — `pdkit state <n> --to triaged --reason "…"`, naming no
  route, a move accepted on the quickfix route while the issue is still
  `triaged`, and nowhere else — then runs again as after an escalation, with
  no code to read: the requirements, their R-IDs on the new route, the route
  chosen again. `pdkit next` names `/pd:triage` until it has recorded one.
  `/pd:plan` says so before it plans anything, and `pdkit issue escalate` or
  `pdkit issue rework` typed there names `/pd:triage` rather than the
  rollback and the reset.
- **After a rework or an escalation, the move to `planned` did not wait for
  triage.** `pdkit next` named `/pd:triage` until triage had recorded the route
  again, and `pdkit state <n> --to planned` went through all the same,
  recording `standard`, a route nobody had chosen, without the requirements
  triage writes on the way back; a bug was sent to `/pd:diagnose` instead. The
  move now refuses until triage's record step has run, with the line
  `pdkit next` prints — after a cleared quickfix route as well.
- **A plan could be approved over a requirement set nobody allocated.** Only
  `/pd:triage`'s record step allocates R-IDs, and an issue on a route that
  plans could reach `planned` without one: a move to `triaged` typed with a
  route, a move back from a plan that had none, an answer triage found itself,
  an adoption. `pdkit plan check` read an empty set as no record and skipped
  its cross-check, `pdkit ids freeze` froze the empty set, and the approval
  went through: the plan traced to nothing, and so did the audit's trace, the
  pull request's table and validation's `--requirement`. Now `plan check`
  reports an empty set on a line of its own; `pdkit ids freeze` and the move
  to `plan-approved` refuse it before reading the plan, naming
  `pdkit ids requirement`; and the move to `planned` refuses an issue with no
  R-ID, naming `/pd:triage`, which `pdkit next` names there too. An issue
  with no route counts as standard; the quickfix route is untouched. An
  adopted plan is held as any other, and `pdkit next` names the allocation
  before its review: the requirements it already lists, allocated by you.
- **An answer's product work went straight to a plan, with or without
  requirements.** `answered` led back to `planned` alone, so a triage that
  found the answer itself, recording no route and no R-ID, sent its product
  work into a plan that traced to nothing — or, on the quickfix route, into
  one nothing could approve. That work is new scope: `answered` now leads
  back to `triaged` as well, through `/pd:triage`'s record step, which
  settles the work's requirements and route and records the route in the
  move, asking for `--route` and `--reason`. The move straight to `planned`
  stays for an issue that holds R-IDs from a triage before the answer, and is
  refused otherwise, naming `/pd:triage`. `pdkit next` names `/pd:plan` or
  `/pd:triage` after the close accordingly, and so do `pdkit close`, when
  nobody has confirmed, and `pdkit issue rework` and `pdkit issue escalate`
  typed on an answered issue. A bug back from an answer is no longer sent to
  `/pd:diagnose` for the answer it already gave.
- **A triage that ended without a route could not record its end.** Two of
  the ways `/pd:triage` ends are not a route — an issue not to be worked on,
  which goes to `abandoned`, and an answer it finds instead of a diff, which
  goes to `answered` — and triage runs on an issue in `new`, whose only edge
  was `triaged`. Both moves were refused where the skill makes them, and
  recording `triaged` first would have written a route nobody chose. `new`
  now leads to `answered` and `abandoned` as well, and the skill says to make
  the move from where the issue stands. `answered` asks what it asks from any
  state: something captured, and a reason. Nothing else leaves `new`, so an
  issue a reset put back there still starts over at triage.
- **`pdkit close --finish` could remove another issue's trees.** `close` took a
  tree as the issue's when its path or branch merely contained `DESKTOP-<n>`,
  so for issue 123 it listed the trees of issue 1234 as well, and `--finish`
  removed them: its verify and repro trees outright, and its work tree once
  the branch held nothing the base did not. It now matches as `pdkit reset`
  does, by one rule both read: the tree named `DESKTOP-<n>`,
  `verify-DESKTOP-<n>` or `repro-DESKTOP-<n>`, or one on a `DESKTOP-<n>/…`
  branch.
- **On the quickfix route, `pdkit next` named `/pd:preflight` after
  `/pd:preflight`.** `/pd:preflight` moves no state — the issue is `quickfix`
  until `/pd:pr`'s publish earns `preflight-green` — and `pdkit next` read the
  state alone, so a green run left the line where it was while the skill named
  `/pd:pr`. `pdkit next`, `pdkit state` and the session summary now read the
  latest run of every check — not `--only`, not `--body-only` — and name
  `/pd:pr` once it found nothing that blocks on the tree the branch stands on,
  with the commit it checked. A run with a blocking failure, or a branch that
  has moved off that tree since, names `/pd:preflight` again and says which;
  run outside a checkout of the fork, where the branch cannot be read, the
  line names `/pd:pr` and says so. An open review of the whole branch still
  names `/pd:quickfix` first.
- **`/pd:quickfix` ran the full preflight itself and named `/pd:pr` next**,
  past the `/pd:preflight` the route has. It now hands over to
  `/pd:preflight`, in a new session: the repository's scripts run once, on
  that command's model, a cheap one by default, and `/pd:pr`'s preflight
  after its squash takes their pass on the same tree. Its
  `--only maintainer-rules` before the review is unchanged.
- **After `/pd:resume`, `pdkit next` named the dashboard, not the push.**
  `/pd:resume` rebases an open pull request's branch and pushes nothing: the
  branch reaches its pull request in `/pd:pr-sync`'s publish step, and the
  issue stays `pr-open`, where `pdkit next` named `/pd:pr-status` while the
  skill named `/pd:pr-sync`. `pdkit next` and `pdkit state` now read where
  each open pull request's local branch stands beside the commit the pull
  request stands on as recorded, and name `/pd:pr-sync <k>` with both commits
  when they differ — a rebase, or a branch behind its pull request after
  somebody else's push; of several, the first in the slice graph's merge
  order, and the others after it. A maintainer's rejection on the head and a
  round under way still come first. Where the branch cannot be read — outside
  a checkout of the fork — or no head of the pull request is on record, the
  line names `/pd:pr-status` and says which. The session-start summary names
  the same, below.
- **`pdkit publish` keeps the commit it pushed** in `prs.json`, as where the
  pull request stands until the next `pdkit pr refresh`. Only a refresh
  recorded a head, so after `/pd:pr-sync`'s push the record held the head the
  push replaced — and a maintainer's rejection on that head was still named
  after the push that answered it.
- **A push from `/pd:pr-sync` could drop commits somebody else pushed to the
  pull request.** A maintainer with edits allowed can push to an open pull
  request's branch, and so can you from another clone. `pdkit publish --pr`
  pushed with a bare `--force-with-lease`, which leases on the remote-tracking
  ref, and `pdkit pr diff` had just fetched the branch, moving that ref onto
  their commits: the lease held, the push replaced them without a word, and
  `pr diff` had called the change a rewrite. Both now measure the pull
  request's head from the commit `pdkit publish` last pushed. `pdkit pr diff`
  says when somebody pushed since, and lists each of their commits the local
  branch does not have — as an ancestor, or as a commit with the same patch —
  with its subject and author. `pdkit publish --pr` refuses before any token
  while one is left, and prints the commands that bring them in: a rebase onto
  the pull request's head, a cherry-pick onto a branch rewritten since, or a
  merge. The push is leased on the head it measured,
  `--force-with-lease=refs/heads/<b>:<head>`, so git refuses it if the branch
  moves in between, whatever a fetch did to the tracking ref. A rebase or an
  amend of our own still goes through: what it replaces is ours. With no push
  of pdkit's on record — a pull request opened before pdkit kept its pushes,
  or adopted — the head the last `pdkit pr refresh` read stands in, and
  `pr diff` lists, with their authors, the commits the push would drop on
  that account; with no refresh either, a push that would drop anything waits
  for one, which `/pd:pr-sync`'s first step runs. `/pd:pr-sync` leaves how
  such commits come in to you, and nothing drops them on purpose.
- **A forced push typed by hand went through the gate with any lease, or
  none.** A push token answered for every shape of `git push`, so a bare
  `--force-with-lease` — the weakness `pdkit publish --pr` was fixed for —
  went through with one, and so did a `+` refspec, a deletion and a mirror.
  Against a bare repository holding a commit a second clone pushed, each of
  these dropped it once a fetch had moved the tracking ref: a bare lease; a
  lease on a ref with no commit; a ref or a short id after the colon, which git
  reads through a ref, so a tag of that name stands in; `--force-w`, which git
  takes for `--force-with-lease`; and a `+` refspec, which git lets override
  even an explicit lease that is stale. The gate now lets a forced push through
  only as `--force-with-lease=<ref>:<whole commit id>`, with the token, and
  refuses before any token is asked about: a lease that names no commit; a `+`
  refspec, and `remote.<name>.push` set to one by `-c`; `--delete`, `-d`,
  `--prune` and a `:<branch>` refspec, since deleting the branch of an open
  pull request closes it and a push token is consent to publish one;
  `--mirror`, and `remote.<name>.mirror` set by `-c`. Options are read as git
  reads them, by any prefix git takes, an ambiguous one held to the strictest
  option it begins. Each refusal shows the explicit lease, and names
  `pdkit publish --pr`, which measures what the push would drop. Which commit
  the lease names is not checked: after somebody else's commits are brought
  in, the right one is their head, which the record holds only once a refresh
  has read it. `pdkit doctor --gate-selftest` drives the bare lease, a `+`
  refspec, a deletion and a mirror through the hook with a push token open,
  and the explicit lease, which it must let through with it.
- **The session-start summary named a different step from `pdkit next`.** It
  put its own context together — between phases a bug's diagnosis, a
  quickfix's preflight run and a review round under way; with a task running,
  nothing — and missed the rest of what `pdkit next` reads: a maintainer's
  posted rejection, the open findings of the review of the whole branch, a
  proposed amendment, where the plan's review resumes, and a branch
  `/pd:resume` rebased and has not pushed. A new, forked or compacted session
  was told `/pd:pr-status` where `pdkit next` named `/pd:pr-sync <k>`,
  `/pd:audit` where it named `/pd:exec` for the review's findings, the phase
  where it named an amendment's review or its approval, the critic's round
  where it named the plan's approval or the findings waiting for your
  decisions, and, with a task running, `/pd:pr-sync <pr>` where it named the
  pull request. The summary now reads the same facts through the same
  function, task or no task, and names the step `pdkit next` and `pdkit state`
  name. A fact that will not read — a `prs.json` that is not JSON — leaves the
  step the state alone names, as before, and a line under it says what was
  not read.
- **A validation stood for code that had changed since.** Before the cut, a
  round of fixes runs with the issue `validated` — an audit finding fixed in
  `/pd:exec`, an amendment's tasks — and nothing tied the validation to the
  code it validated, nor asked for the application to be driven again: on one
  issue more than a dozen amendments and dozens of tasks ran after its
  validation, and the code that shipped was never validated. Now:
  - `pdkit validate finish` runs in the issue's tree, as `launch` and `run` do,
    and keeps each finish in `validation.json`: the outcome, the commit the
    branch stands on, its tree and the branch, the steps that failed, and the
    steps attached since the finish before. A failed finish is kept too.
    `validation.md` names the tree on a `Ran on` line and lists each finish.
    Outside a repository it refuses: there is no tree to stand for.
  - In `validated`, `pdkit next`, `pdkit state` and the session summary read
    the latest finish against where the branch stands: `/pd:audit` while the
    branch is on the tree it ran on; `/pd:validate` once it is on another, with
    both trees, or while no finish names one; `/pd:exec` once a validation of
    this tree failed, then `/pd:validate` again. Trees, not commits: a squash
    keeps the validation standing. An open review of the branch still names
    `/pd:exec` first, and its line now names the validation before the audit
    again.
  - `/pd:validate` runs from `validated` for that: the codified e2e and its
    stability again, and every step whose scenario the change touched; a step
    that failed before the fix is set aside for the one that passes now. Its
    `finish` records the run on the new tree and moves nothing.
  - `pdkit state <n> --to audited` is refused unless the latest finish ran on
    the tree the issue's tree stands on and did not fail, after upstream's
    review's own refusal.
- **A validation finished again with nothing run on the new tree still
  passed.** Run from `validated` with nothing driven or attached,
  `pdkit validate finish` recorded the tree the branch had moved to, and the
  move to `audited` then took it as a validation of code nobody had run. The
  skill asked for the codified e2e and its stability again, and nothing held
  that. Now:
  - Each step `pdkit validate attach` records, each `pdkit validate run` and
    each run of `pdkit e2e stability` keeps the commit and the tree the
    issue's tree stands on, read by the command as `finish` reads its own.
    `attach` is held to the issue's tree for it, as `run` and `finish` are.
  - With a spec codified that the tree holds, `finish` refuses until it ran
    green on the tree it records: a `pdkit validate run`, the run PASS rests
    on, and `validation.e2e_stability_runs` runs green in a row there — the
    series too, since a flake belongs to the test and the code together. From
    `implemented` as well, so a spec is committed before its runs. With no
    spec, from `validated`, it refuses until a step with an artefact or a run
    was attached on that tree. The refusal names what to run, and keeps
    nothing. A failed outcome is kept as before; a spec the branch no longer
    holds asks for no run of it.
  - The other steps are carried over, not refused: each finish keeps them
    with the tree each was measured on, and `validation.md` lists them under a
    new `Carried over` section; each run of the e2e series names its tree.
  - `pdkit validate supersede` sets a step aside only for one attached after
    it — its re-run, as its help always said. A failure set aside for a pass
    already on record counted, after a fix, as shown by the code before it.
- **A move to `abandoned` with no reason was accepted.** `abandoned` is
  terminal, and the line its move carries is all the history and the journal
  keep of why the work was dropped, which `/pd:retro` reads. Section 1 named
  each move into it with `--reason`, and nothing held it. Now
  `pdkit state <n> --to abandoned` is refused without one, from each of the
  five states that lead there, and the refusal names the flag. `/pd:close`,
  `/pd:reset` and `/pd:triage`'s section on an answer name the move with its
  reason, as `/pd:triage`'s record step did. An issue abandoned before keeps
  its record as it is, and `/pd:retro` says no reason was recorded for it.
- **`pdkit --help` did not name the `--reason` of two moves.**
  `state <issue> --to <state>` now shows it, with the moves that are refused
  without it, and `issue escalate <n>` shows it with the line it records
  without one, "escalated from quickfix".
- **`pdkit close --finish` and `pdkit reset --worktrees` removed a tree by
  its folder name, and named another on the line.** Both list the issue's
  trees from git, wherever they stand, and removed each by its folder name in
  the worktrees root. A tree of the issue outside the root — put there by
  hand, or under an earlier `worktrees.root` — that shared its name with a
  tree inside had that one removed under its own line, whether the tree
  inside was the issue's or another issue's, and stayed on disk itself. With
  no namesake in the root, `close` printed it as removed, and it stayed. Now
  each tree is removed by the path git lists it at, and only in the worktrees
  root, the one place either command's removal ever reached: a tree outside
  it is kept and the line says why, and the dry run of `reset` says so
  instead of offering to remove it. `close` says `not removed` of a tree no
  longer registered when the removal reached it. Where git has two trees
  registered at one path, neither is removed. Whether a tree's branch landed
  is read for the tree at that path, by its real path: under a worktrees root
  configured through a symlink, `close` kept every squash-merged tree as
  having no merged pull request recorded. `pdkit worktree remove` removes the
  tree at the name's place in the root as before, and now refuses a name that
  leads out of the root.
- **`pdkit reset --worktrees` printed `kept … — undefined`.** It cut what a
  removal answered down to removed-or-not and an error, and printed anything
  not removed as `kept`, with that error. A tree with nothing registered at its
  path when the removal reached it has no error, so its line ended in
  `— undefined`: in 0.18.0, every tree of the issue outside the worktrees root
  with no namesake inside it. A tree git had unregistered and left on disk was
  printed as `kept` too, though git no longer tracks it. Each line now says
  what happened, as `close --finish` does: `removed`, `not removed` where no
  tree is registered at the path any more, `kept` with its reason, or
  `unregistered` with what is still on disk, which needs a person. `--json`
  carries the removal's answer whole. And a removal git refuses without a word
  now says so: `close` and `pdkit worktree remove` printed an empty reason for
  it, and `reset` printed `undefined`.

### Security

- **An automation could write upstream later, past the gate.** From Open Code
  2.4.0 a model can create an automation that runs a shell command by itself —
  at a time, on an interval, on a cron — and Open Code 2.3.0 has the same in a
  schedule's `if` or `until` check, behind its `schedules` flag. When such a
  command runs there is no model and no tool call, so no hook: in a probe, a
  `gh issue comment` scheduled this way reached the `gh` it was given. The
  gate now reads the command from the call that creates the automation, which
  each of these versions hands the plugin, and judges it as it judges any
  line, with no token counted: what a rule would deny, or let through only on
  a token, is refused whatever tokens are open, since a token is consent to a
  write now. So are pdkit's own writes, which no rule matches:
  `pdkit publish`, `pdkit gate open`, and `pdkit pr create`, `reply` and
  `supersede` open or check a token themselves, and the gate lets them through
  when the model runs them. Such a command is read as pdkit reads its
  arguments, started by name, by a path to `bin/pdkit` or by `node`, behind
  the wrappers the gate reads, and refused in any directory; one whose
  command or action the shell fills in is refused too. Every other command is
  let through, as is anything else outside podman-desktop. The refusal says
  what to do instead: schedule a prompt that asks for the write when it is
  due; for pdkit's own writes it names the flow that makes the write now,
  `/pd:pr` or `/pd:pr-sync`. Nothing else an automation does is read;
  section 11 of the specification lists what is not verified.

## [0.18.0] - 2026-11-30

### Upgrading

```bash
opencode plugin update
```

Then, in the fork:

```bash
git fetch upstream
pdkit doctor --gate-selftest
```

- **Fetch upstream first.** The plugin reads podman-desktop's own review
  skill, `.agents/skills/review-podman-desktop`, from `upstream/main`, and
  refuses to review without it rather than fall back on a copy. `pdkit doctor`
  reports it on a new required line, `review-skill`, with the version it found.
- **Renamed flags.** `pdkit self-review target --audit` and `record --audit`
  are `--whole`; `record --findings <f.json>` is `--report <review.md>`, the
  review as the skill wrote it; `target` for a pull request takes `--title <t>
  --body <file>`. `pdkit review render --values <f>` is `--report <review.md>`.
- **An issue at `plan-approved` reaches `implemented` only through upstream's
  review of the whole branch**, recorded on the commit the branch stands on
  with nothing open: the end of `/pd:exec` runs it. An issue at `validated`
  reaches `audited` on the same condition. A review of the branch the review
  axes recorded is refused as predating the skill, and `/pd:audit` reviews the
  commit again. Issues at `implemented`, `audited` or later are not affected.
- **An open pull request's next push**, in `/pd:pr` or `/pd:pr-sync`, needs a
  review of that commit and body by upstream's skill: a self-review the axes
  recorded fails the `self-review` check.
- **`pd-review-architecture`, `pd-review-tests`, `pd-review-api-compat`,
  `pd-review-product` and `pd-review-synth` are gone.** If the plugin's
  `models` option, or `agents.<id>` of an Open Code config, names one, remove
  it: `pdkit doctor` names each key that names nothing. Upstream's review runs
  on `pd-upstream-review`, the key to map it by.
- The plans and tasks of issues already under way are read as they were: a
  task file with no `## Rules` is a warning of `pdkit plan check`, not a
  refusal.

MINOR rather than PATCH because `implemented`, `audited` and the `self-review`
check start refusing what they used to accept, and three flags are renamed.

### Added

- **`pd-upstream-review` runs upstream's own review skill.** podman-desktop
  keeps the review its maintainers run on every pull request in its
  repository, `review-podman-desktop`: the rules, the procedure with its
  verdict table and its calibration of what blocks in practice, and the format
  of the comment. The agent reads it from `upstream/main` and follows it as
  written, with what a maintainer's run reads and nothing else — the diff and
  its commits, and for a pull request its title and body; not the plan and not
  the triage record, since a review handed them predicts a review that will not
  happen. Its comment is recorded as written: `pdkit self-review record` reads
  the verdict, the counts and each finding out of it, and refuses a review
  whose counts disagree with its own bullets.
- **`pdkit rules`.** `path` prints where the skill is kept —
  `$PDKIT_HOME/review-skill/<tree>/`, one directory per version, so a subagent
  with no shell can be handed absolute paths — with its version, its sections
  and what it calls blocking in practice; `for <path>…` the sections whose area
  those files lie in; `check` where the rules no longer say what the plugin
  cites them for: a section number that now heads something else, a rule the
  `maintainer-rules` grep enforces whose wording is gone. `pdkit doctor` runs
  the same check on its `review-skill` line.
- **A task file says which of upstream's rules it answers to**, under `##
  Rules`: a line per section, `- §n <what the design does about it>`, and at
  least every section `pdkit rules for` the task's files names. `pdkit plan
  check` refuses a list that leaves one out. `pd-implementer` reads those
  sections twice, before it writes and before it reports, and says what it did
  about each.
- **A maintainer's posted run of the skill is read back.** `pdkit pr refresh`
  reads the latest review or comment upstream's skill wrote on a pull request —
  its verdict, its counts, the commit it was about, who posted it — into
  `prs.json`, and the journal hears of a new one (`agent-review`). One that
  wrote no verdict line, as earlier runs of the skill did, is read by the
  first row of upstream's verdict table its findings match, and says so. While
  a Rejected one stands on the commit the pull request stands on, `pdkit next`
  names `/pd:pr-sync`.
- **CodeRabbit's findings are owed an answer.** Upstream's rules make it an
  `issue:` to ask for a human review while an automated finding stands with
  neither a fix nor a reply. `pdkit pr threads` marks such a thread `answer
  owed` until a person replies in it, collapsed or not, `pdkit pr list` counts
  them, and `/pd:pr-sync` decides and answers each. `review.bots_answered`
  names the bots, `[coderabbitai]` by default.
- **`pdkit pr reply` refuses a reply that names a commit the pull request's
  head does not contain.** A force-push replaces the commits a draft was
  written against, and a reviewer sent to one finds nothing there; upstream's
  review flags exactly that.

### Changed

- **Every change to the code is made in `/pd:exec`** — in `/pd:quickfix` on
  its route, and in `/pd:pr-sync` after publication, by your decision.
  `/pd:exec` ends by running upstream's review on the whole branch and fixing
  what it rejects, each finding by a `pd-implementer` under the task that owns
  its file, until nothing blocks; then `implemented`. A later phase that finds
  something in the code sends the issue back for a round of fixes, and `pdkit
  next` names it.
- **`/pd:audit` reports and changes nothing.** `pd-auditor` holds the diff to
  the plan and, again, to the rules the repository holds every change to:
  upstream's `rules.md`, by section, and the plan's local rules. Upstream's
  review reads the commit the branch stands on — again only when the branch
  moved since `/pd:exec` reviewed it. What either finds goes to you; what is
  fixed in the code goes back to `/pd:exec`, and the audit runs again after it.
- **`/pd:pr` verifies, and changes no code.** Its step 5 runs upstream's review
  on exactly what is about to be pushed: this commit, this title, this body. A
  finding about the title, the body or a commit message is fixed there, since
  `/pd:pr` writes them; a finding in the code stops the command and sends the
  work to `/pd:exec` (`/pd:quickfix` on its route).
- **`/pd:quickfix` reads upstream's rules before the fix, and runs the review
  on the branch before it ends**, fixing what it rejects.
- **`/pd:review-pr` is upstream's review.** `reviews/<k>.md` is the comment the
  skill wrote, framed by its verdict, its counts, the commit it read and the
  version of the skill. The report's own sections — confidence, requirement
  fit — are gone with the axes that filled them.
- **What blocks is upstream's verdict table.** A review is open while it lists
  an `issue:`, or rejects with none listed; a `nit:` and a `question:` stay in
  the record and block nothing, as upstream accepts a pull request with them. A
  question used to block until it was answered.
- **`/pd:plan`, `pd-plan-critic`, `pd-implementer` and `pd-auditor` read the
  rules from upstream's skill**, not from a copy in the plugin.
  `knowledge/maintainer-rules.md` keeps only where the plugin is stricter than
  upstream — no comment in the code that a rule does not ask for, the scope
  written in every commit, "style" waiving no rule — and the greppable part.
- **Each slice of the plan names its type, its scope and its one concern**, as
  upstream's review holds a pull request's title to what it does and a pull
  request to one concern. A round of review fixes in `/pd:pr-sync` makes one
  commit per concern, typed by what it changes, never a catch-all.

### Removed

- **The review axes and the synthesis**: `pd-review-architecture`,
  `pd-review-tests`, `pd-review-api-compat`, `pd-review-product` and
  `pd-review-synth`. They were a second reviewer beside the one a maintainer
  runs, and the two disagreed: work the axes accepted came back from upstream's
  run with Request changes.
- **The plan in the review's brief.** `pdkit self-review target` no longer
  prints the triage record, the plan's decisions or the tests each task owes.
  What a reviewer has to know of the plan reaches them through the body, under
  `## Body must disclose`, which the `body-must-disclose` check holds a body to.

## [0.17.1] - 2026-11-23

### Upgrading

```bash
opencode plugin update
```

Then, in the fork, `pdkit doctor --gate-selftest`. Nothing to change in your
config.

- An issue at `planned`, reset once before, whose review decisions
  `pdkit next` sent to another `/pd:plan-review`: `pdkit next <n>` names
  `/pd:plan <n>` now. Run that, with nothing after the number; the revision
  reads the decisions from `plan-review.md`.
- To keep `/pd:triage` or `/pd:plan` at `xhigh`, name it in the plugin's
  `models` option, as below.

### Changed

- **`/pd:triage` and `/pd:plan` think at `high` by default again**, on the
  same models, `openai/gpt-6.1-sol` and `openai/gpt-6-astra`: at `xhigh` the
  two phases used up an account's usage limits too fast to carry an issue
  through. What they leave to a machine and to people stays as it was:
  `pdkit plan check` settles the plan's mechanics — exclusive Owns, a command
  for every Done when, every requirement closed — `pdkit plan probe` runs each
  Done when on the base, `pd-plan-critic` reviews the rest before a person
  approves, and the person agrees triage's requirements before they are
  allocated. To keep either at `xhigh`, name it in the plugin's `models`
  option (`"pd:plan": "openai/gpt-6-astra#xhigh"`).

### Fixed

- **After `pdkit reset`, a review's decisions were taken as already in the
  plan.** Review rounds start again at 1 after a reset, but the journal keeps
  the `plan-revised` entries of the cycle before it, and the check for a
  waiting revision read those too. As soon as a new round's decisions were
  written, `pdkit next` and `pdkit state` named the step after the revision
  instead of `/pd:plan`: another `/pd:plan-review` of the same plan when an A
  item was accepted, and the approval, "the revision changed nothing in the
  plan", when only B items were. `pdkit plan revised` said the round was
  already marked applied and recorded nothing, and the critic's brief did not
  say that the last round's decisions had not reached the plan. Only the
  entries since the last reset count now, as they already did for
  `pdkit plan reviewed`.
- **A task dropped from a plan before its approval kept its files.**
  `pdkit task sync` recorded what each task file owns and never let go of a
  task whose file had been deleted, which is how a draft or a revision drops
  one. The plan check and the write hook were not misled, since they read the
  plan and the running task, but `pdkit self-review` and the mapping of review
  threads named the dropped task as an owner beside the task that has the file
  now. Sync now forgets such a task while the issue is `triaged` or `planned`,
  says so on a line of its own, and moves the task counter past its ID, so
  that neither `pdkit ids task` nor `pdkit amendment draft` hands the ID out
  again; the draft reads the counter for that. After the approval sync drops
  nothing: a task leaves the plan by withdrawal.

## [0.17.0] - 2026-11-23

### Upgrading

```bash
opencode plugin update
```

Then, in the fork, `pdkit doctor --gate-selftest`. Nothing to change in your
config.

- An open pull request whose branch adds a comment fails `maintainer-rules` at
  its next `/pd:pr-sync`, and `pdkit self-review target` refuses a round on
  it: remove the comments it names. A cast of a value or a typed `Mock` that
  the branch adds to a unit spec fails the same check.
- An open pull request that changes a `.svelte` file fails `ui-evidence` at its
  next `/pd:pr-sync` unless its body shows an image, or says `n/a` and why,
  under `Screenshot / video of UI`.
- An issue at `validated` moves to `audited` only once `/pd:audit` has
  reviewed the branch. Issues at `audited` or later are not affected.
- The plans and tasks of issues already under way are read as they were:
  `pdkit plan check` says so in one line and asks them for no `## Tests`.
- To keep `/pd:triage` or `/pd:plan` at `high`, name it in the plugin's
  `models` option, as below.

MINOR rather than PATCH because preflight, `pdkit self-review target`,
`pdkit plan check` and the move to `audited` start refusing what they used to
accept.

### Changed

- **`/pd:triage` and `/pd:plan` think at `xhigh` by default.** The same models,
  `openai/gpt-6.1-sol` and `openai/gpt-6-astra`, at the variant `xhigh` instead
  of `high`: triage decides what the issue is and which route it takes, the
  plan how to build it, and every step after them works from what they wrote.
  To keep either at `high`, name it in the plugin's `models` option
  (`"pd:plan": "openai/gpt-6-astra#high"`).
- **`slice verify` builds a tree once.** A slice whose tree is the one its last
  green verification built — the same kind of build, the same command, the
  same preparation — is taken from that run and says so, instead of spending
  minutes on the same build again; a red verification is never taken. Preflight
  takes a green `slice verify` of the same tree too, not only of the same
  commit, so a slice's first preflight no longer runs again the tests, lint and
  typecheck its verification has just run. The base a red slice is compared
  with is kept by the commit it measured, so a fix on a slice branch no longer
  measures the same base again.
- **`slice verify` runs lint beside the typecheck and the tests.** The same
  checks, the whole of each, at the same time, in one receipt: on podman-desktop
  a build of a slice takes about three minutes instead of four.
- **`slice verify --commits` typechecks each intermediate commit.** That is the
  question the commit checks answer — whether each commit builds; lint and the
  tests stay with the slice as a whole, which is what preflight holds to green.
- **The self-review reads what the plan decided.** `pdkit self-review target`
  quotes, after the triage record, the plan's `## Open decisions` and `e2e
  coverage`, the lines of `## Body must disclose` for the pull request it
  reads — every line, for the audit's review of the branch — and counts the
  tests each task of that pull request owes; on the quickfix route, the
  `## Tests` of `issue.md`. The axes and the synthesis get them as printed,
  and a question they answer is not put to you again: you answered it while
  planning. A plan written before `## Body must disclose` and `## Tests` says
  so in one line each. `/pd:plan` writes each answer you give it into
  `## Open decisions`, with its question.
- **The body says what the plan decided, and shows what changed on screen.**
  Two preflight checks read the body. `body-must-disclose` lists, on the first
  pass, each line of the plan's `Body must disclose` for the pull request, and
  fails a body whose `Notes for reviewers` is empty or `n/a` while there are
  any; whether the notes say each line is the self-review's to judge.
  `ui-evidence` lists the components the pull request changes and the
  screenshots the validation took, and fails a body that changes a component
  and neither shows an image nor says `n/a` with its reason, or still holds a
  screenshot placeholder; `n/a` with components changed is a warning.
  `/pd:pr` asks you for the links of the screenshots — nothing in the plugin
  can upload an image — and runs the body's checks before the axes read it.
  Plans written before `## Body must disclose` skip the first check; an open
  pull request whose body says `n/a` gets the warning at its next
  `/pd:pr-sync`. `pr-body-size` no longer counts the markup of an image or a
  video, only the words around it. The first pass prints, under each check
  that waits for the body, what it lists for it — these two, and the areas of
  `ci-blind-spots` and the steps `validation-evidence` has no artefact for —
  which it used to print only with `--json`.

- **`maintainer-rules` fails on a comment the branch adds**, in any code file
  of the repository: `//`, `/* */`, JSDoc, `<!-- -->` in Svelte and HTML, a
  directive such as `@ts-expect-error` or `svelte-ignore` included. It passes
  only the comments a rule asks for — a new file's license header, JSDoc in
  `packages/extension-api`, the `eslint-disable` section 4 allows on an empty
  interface — and a comment that moves with its code. `pd-implementer` was
  told to write none; now the check refuses one, and `pdkit self-review
  target` refuses the round with it. The maintainer only asks that comments
  adding nothing be removed: this rule is the plugin's own. An open pull
  request that carries comments fails the check at its next `/pd:pr-sync`.

- **`pdkit self-review target` runs `maintainer-rules` before it starts a
  round, and refuses a commit the grep fails**, for a pull request and for the
  audit's review of the branch alike: what a grep sees is fixed before any
  review axis reads the code, and no round is spent on it. It names the task
  that owns each failing line, and prints the warnings — rules with a
  condition of their own — for the axes to rule on. `/pd:audit` no longer runs
  the check as a step of its own before it.
- **`maintainer-rules` holds unit specs to two more of the maintainer's
  rules**: a cast of a value (`card as HTMLElement`, `icon as never`) and a
  typed `Mock` (`let stats: Mock`, `: MockInstance<…>`, `as Mock`) fail —
  `assert()`, `vi.mocked()` and `vi.fn<…>()` say the same with a check — and a
  cast of an object or array literal, a fixture, warns, for the review to
  judge. `as const`, renamed imports and casts in production code are left
  alone.
- **Preflight tests a tree once.** `tests`, `lint`, `typecheck` and `schemas`
  take the pass of an earlier run of the issue on the same tree — after a
  squash or an amended message — when that run had nothing uncommitted and
  covered the same scripts, and say whose pass it was; a red result is always
  run again. `preflight.json` records each run's tree and the scripts each
  check ran; runs recorded before have neither, and their scripts run as
  before.

- **`/pd:audit` reviews the whole branch once, before it is cut into pull
  requests.** The four review axes and the synthesis read it against every
  section of the maintainer's rules — `pdkit self-review target --audit`
  hands them the diff, the triage record, the plan and each task's `## Tests`
  — and `pdkit self-review record --audit` keeps what they found, naming the
  task that owns each open finding's file. A `pd-implementer` fixes each one
  under that task, with a fresh receipt and a commit of its own, in the same
  session. `pd-auditor` keeps the facts of `pdkit audit` and its three
  questions about the plan; the rules are no longer its fourth.
  `pdkit state --to audited` is refused until the branch has been reviewed,
  and while a review that left something open is about the commit the branch
  still stands on. The self-review of each pull request still gates the push,
  and after this one it confirms rather than discovers.
- **A finding is fixed by `pd-implementer`, not by the session that found
  it**: in `/pd:pr` step 5 under the task that owns the file (on the quickfix
  route, with the files named), and in `/pd:pr-sync` a row of our own
  findings goes to it rather than to `pd-thread-resolver`.
- **`/pd:exec` no longer sends a task to a second implementer for its
  report's form**: a report without its `§n:` lines, or a warning without the
  sentence it owes, goes to the person, and the audit's review rules on it. A
  rule the grep fails is still sent back.

- **A plan answers in writing what its review, its implementer and the
  self-review would ask.** `plan.md` gains `## Reuse` (what exists that a task
  could reuse or would copy, each search with what it found), `## Modes` (each
  mode the code runs in, rendering and async among them, and how the plan
  handles it), `## Gates` (the typecheck, lint and tests of each task, and the
  gate that checks again a file a later task changes) and `## Body must
  disclose`; a task file gains `## Tests`, a row per case with the condition,
  the assertion and why it fails without the change. `/pd:plan` reads sections
  1 to 10 of the maintainer's rules and decides the design by them — the shape
  of the state, where logic lives, how a behavior is tested — and reads its plan
  against the critic's checklist before `pdkit plan check`.
- **`pdkit plan check` refuses a task that owns code with no `## Tests`, and
  one whose `Done when` does not typecheck and lint its files**; it warns about
  a task that changes code whose `Done when` already passes on the base, before
  the change it is meant to prove. The approval reads the plan the same way. A
  plan written before the new sections is read as it was, and the check says
  so in one line, so the plans and tasks of issues already under way go on as
  they were. In a plan that lists its tests, a task an amendment adds lists its
  own and gates its files too, and `pdkit amendment draft` copies the tests of
  the task it replaces.
- **Reconnaissance runs once.** `/pd:triage` writes its scouts' map to
  `research.md`, and `/pd:plan` sends a scout only for what that map leaves
  open, rather than three more on the same questions.
- **A second plan-review round reads only what changed, a structural change
  included**: a task added since is read whole, a task removed is named with
  what to check of it, and a rewritten slice hypothesis is a part to check;
  `pdkit plan brief --mode delta` no longer refuses one. `pd-plan-critic` holds
  the design to sections 1 to 10 of the maintainer's rules, leaving their syntax
  to the implementer, checks the plan's written answers rather than searching
  again, and its coverage map gains the columns Tests and Maintainer's rules.
- **`pd-implementer` writes exactly the cases `## Tests` lists**, where it can
  before the code they test, and names in its report every test it adds;
  `/pd:quickfix` lists its tests in `issue.md` before the fix.

- **`pdkit doctor`'s `mcp:playwright` line says what `/pd:validate` does
  without the server.** With no server, one Open Code reports down, or
  `pd-validator` not offered its tools, the line said validation "produces a
  checklist instead of a run and never sets PASS". Neither holds: the
  application is still launched, built first when the tree is stale, and
  whether a step passes is decided by what is attached to it, not by the
  server. The line now says that `pd-validator` gets no browser tools, that a
  step it cannot back with an artefact stays `unverified`, as a checklist for a
  human, and that PASS needs an artefact either way. `/pd:doctor` describes the
  line in the same words.

## [0.16.0] - 2026-11-22

**Ported from podman-desktop-kit 0.15.0.** The same kit — the state machine,
the gate on writes upstream, receipts, slices, preflight, the journal — as a
plugin for Open Code instead of Claude Code, so that each phase and each agent
can run on a model of its own, from any provider. It does what 0.15.0 did,
except where Open Code makes that impossible or unneeded; each such place is
listed under [Where it differs from the Claude Code
version](#where-it-differs-from-the-claude-code-version), and the sections after
it say what the port changed. The numbering goes on from 0.15.0.

### Upgrading

From the Claude Code version, which gets no further releases. This is not an
update of that plugin, and it does not come through Claude Code's marketplace:
it is the same kit for another harness, installed into Open Code.

1. Install Open Code 2, 2.3.0 or later, and have Node.js 22.13 or later on the
   PATH Open Code runs with: the hooks are started with that `node`
   ([Requirements](README.md#requirements)).
2. Before the first work in Open Code, with the Claude Code version's `pdkit`,
   in the fork: copy `$PDKIT_HOME`, take `pdkit cost --snapshot` and
   `pdkit cost --planning --snapshot`, and check that `pdkit task show` finds
   no task running. Both versions keep their state in the same `$PDKIT_HOME`,
   and nothing is imported: an issue begun in Claude Code carries on
   ([Moving from the Claude Code version, and
   back](README.md#moving-from-the-claude-code-version-and-back)).
3. Add the plugin to Open Code's global config:

   ```bash
   opencode plugin add opencode-pdkit
   ```

   then start `opencode` in the fork and type there:

   ```text
   !pdkit doctor
   !pdkit doctor --gate-selftest
   ```

4. Connect Playwright, for `/pd:validate`, in Open Code's global config; the
   `mcp:playwright` line of `pdkit doctor` prints the command
   ([Optional MCP servers](README.md#optional-mcp-servers)).
5. Connect the providers the defaults name (`opencode auth login`): a Claude
   subscription, through Open Code's `claude-agent` provider, OpenAI and
   DeepSeek. Or map the commands and agents to the models you have, in the
   `models` map of the plugin's entry: with a Claude subscription alone,
   sixteen entries put each on the class it had
   ([One provider only](docs/configuration/05-models.md#one-provider-only)).
   `!pdkit doctor` lists every model Open Code cannot use here
   ([Models](README.md#models)).
6. Work an issue in one harness at a time. A task begun in Claude Code is
   started again in Open Code: `/pd:exec` does it.

The `.claude/settings.local.json` the Claude Code version's `pdkit init` wrote
into the fork is left as it is, for going back.

MINOR rather than PATCH because everything you do to install, run and
configure the kit changes with the harness.

### Where it differs from the Claude Code version

Open Code is not Claude Code, and in these places the kit does not do what
0.15.0 did. Each was agreed before it was built. The hooks' part of the list,
with what stands in for each, is also in [section 6 of
`docs/specification/`](docs/specification/06-hooks.md#where-open-code-differs-and-what-stands-in).

- **No model of its own for the fork.** `pdkit init` no longer writes a model
  into the fork, `pdkit doctor` has no `settings:model` check, and nothing
  tells you to type `/model`: each command switches the session to its own
  model and keeps it for the whole phase. Outside the commands, a session in
  the fork runs on the model you chose.
- **You see one more line under a command.** After `/pd:exec 42` the session
  shows your line and, under it, `◈ the instructions of /pd:exec`; Claude Code
  showed the line alone. A command you queue behind work under way
  (`<leader>return`) shows the whole skill as your message.
- **The defaults are not all Claude's.** 0.15.0 ran every phase and every
  agent on a Claude model. Here the defaults name models of three providers —
  Claude through `claude-agent`, OpenAI and DeepSeek: the plan is written by an
  OpenAI model and reviewed by a Claude one, the code is written by a Claude
  model and audited by an OpenAI one, and the commands that only run `pdkit`
  and report are on a DeepSeek one. A command whose provider is not connected
  refuses to start, and an agent on one fails when it is called. With a Claude
  subscription alone, sixteen entries of `options.models` put each back on the
  class it had
  ([One provider only](docs/configuration/05-models.md#one-provider-only)).
- **`/effort` does not reach the agents.** An agent's effort is the variant in
  its model. Change it in the plugin's `options.models`.
- **Without the plugin, no gate.** When Open Code runs a session without the
  plugin — a config turns it off, its first install had no network, or it
  failed to load — nothing checks a push. Claude Code had the same edge, with
  its hooks off or no `node`. The `plugin` and `hooks` lines of `pdkit doctor`
  say when it is not running.
- **Another plugin can change a command the gate let through**, if it comes
  after this one in `plugins`. The gate guards against the model, not against
  code running inside Open Code.
- **The gate reads more than the shell.** A tool call of any kind that carries
  a `command` — an MCP server's, another plugin's — is held to the same rules.
  Claude Code's gate saw only its Bash tool.
- **No answer is a refusal.** A command the gate could not decide on — no
  `node` on Open Code's PATH, a hook that crashed, ten seconds without an
  answer — is refused, with the reason. Under Claude Code it went through. A
  hook stopped at those ten seconds is stopped with everything it started, on
  Windows too.
- **A patch is checked whole.** Open Code gives OpenAI's GPT models `patch` to
  write files with, and a patch can also delete and move them. The ownership
  check reads every file a patch touches, both ends of a move included, and
  one outside the active task refuses the whole patch. Claude Code's Write and
  Edit could neither delete nor move.
- **What a hook adds after a tool is part of the tool's result.** The model
  reads it at the end of the result, not as a note of its own, and you may see
  it where Open Code shows a result: under `write` in `opencode run`, or in a
  `shell` result opened in the TUI. Claude Code never showed it to you.
- **A page of a file that cannot be counted gets no reminder.** Open Code's
  `read` does not say how many lines a file has, so the plugin counts them on
  disk. It cannot for a file deleted or shortened since the read, a skill's
  file Open Code serves without one on disk, or a name Open Code matched in
  another spelling, and that read goes without the reminder.
- **A continued session keeps its summary and its consent.** Continuing a
  session (`--continue`, `--session`, reopening one in the TUI) neither
  rebuilds the summary nor withdraws push and reply consent, as Claude Code did
  on resume: consent lives out its `gates.push_ttl`, ten minutes by default.
  The summary is part of the session's instructions, so the model sees it on
  every request and after a compaction, and a newer one replaces it.
- **What a command learns about its issue's tree shows as a file.** The model
  reads it as an attachment after your message, and the TUI shows a
  `pdkit-context` chip under the message. Claude Code showed you nothing.
- **The receipt gate stands on a hook Open Code calls experimental.** A version
  that renames it turns the gate off without a word; the `hooks:agent-done`
  line of `pdkit doctor` fails once one of the plugin's subagents stops and
  leaves no record, and a check in CI watches it too. A plugin reloaded in the
  middle of an implementer's round — `opencode plugin update`, say — forgets
  that it already held the implementer, and at the limit of attempts holds it
  once more, telling it the task is blocked.
- **Your permissions reach the plugin's agents.** Top-level `permissions` in an
  Open Code config are added to every agent's rules, the plugin's included,
  and can give an agent more than its `tools:` — `shell * allow` gives the
  shell to the reviewers that only read. Nothing in the plugin undoes it; the
  `permissions` line of `pdkit doctor` lists each such rule. The gate and the
  ownership check hold whatever an agent may do.
- **An agent without the Skill tool still sees a `skill` tool**, and calling it
  is refused.
- **Agents read outside the project only under the plugin and
  `$PDKIT_HOME`.** Any other path outside it is refused without a question,
  though an agent with a shell can still `cat` it; under Claude Code a
  subagent read any path. With `external_directory` set to `ask` in your
  config, reads under `$PDKIT_HOME` are asked about, and refused in
  `opencode run`.
- **`pdkit cost` counts from where Claude Code stopped.** It reads Open Code's
  session database (`--db` in place of `--transcripts`). Work before the
  newest snapshot taken in Claude Code is "outside Open Code data, not
  measured", a snapshot taken the same day goes beside that one, and
  compactions are counted apart. The details are under Changed.
- **A failed MCP server is a warning.** `pdkit doctor` reports a server Open
  Code says has failed or waits for authorization as a warning, with its
  error; the Claude Code version read it as connected.
- **`pdkit doctor` does not start Open Code's background service.** A service
  that starts takes over the sessions another Open Code server is in the
  middle of. With it stopped, the lines that would ask it — `plugin` from a
  terminal, `models`, `commands`, `mcp` — say they cannot tell, and how to get
  an answer.
- **`/pd:doctor` says eighteen probes for the push gate**, the number the
  self-test runs and prints; its text said seventeen.
- **On Windows, a command may run in PowerShell.** Open Code runs one in
  PowerShell when it finds one, in Git Bash after it and in cmd.exe last;
  Claude Code ran every command in Git Bash. `pdkit` runs in all three —
  `bin/pdkit.cmd` is the one PowerShell and cmd.exe find — and the gate reads
  the command the same way in each. A skill's command in bash's spelling, such
  as `git reset --soft <base> && git commit`, is the model's to put in
  PowerShell's.
- **On Windows, a schema file gets its reminder.** Under Fixed.
- **On Windows, `pdkit doctor` finds the pnpm that corepack or npm puts on
  PATH.** Under Fixed. git and gh are still found as the Claude Code version
  found them.
- **The self-review lets nits through, and its rounds end.** 0.15.0 held the
  push on every nit the four axes found on new code, and fresh axes find new
  nits in every round, many of them in the code written to answer the last
  one, so the loop had no last round. Now only an `issue:` and an unanswered
  `question:` hold it, as they do for upstream's agent; a nit stays in the
  record, the check counts it, and `/pd:pr` shows it to you before the push.
  After three commits in a row reviewed without a clean review
  (`review.self_review_rounds`), the next round waits for you, and the axes
  judge the scope triage recorded rather than the issue alone. Under Changed.
- **The implementer writes no comments.** `pd-implementer`, and the
  `/pd:quickfix` and `/pd:pr` sessions that follow its discipline, leave no
  comment in the code but the ones a rule asks for: a new file's license
  header, the JSDoc of a new extension-API field, the `eslint-disable` section 4
  of the rules allows on an empty interface. 0.15.0 relied on the rule that
  comments adding nothing are removed.
- **The implementer tests both sides of a condition it adds**: what it now
  leaves out, what it still lets through, and a change of state that crosses
  it. The self-review asked for exactly these on a fix that tested only what
  it left out, and each such request is a round of four reviewers.

### Added

- **Every skill is a `/pd:<skill>` command in Open Code**, all 24 of them,
  the three phrase-triggered ones included. Open Code shows a command's
  description and nothing else beside its name, so the argument hint comes
  first: `/pd:exec  <issue-number> [task-id] · Implement the plan…`.
- **A command shows the line you typed, not the skill.** `/pd:exec 42`
  stays `/pd:exec 42` in the session, with one line under it,
  `◈ the instructions of /pd:exec`; the skill, with the plugin's root and your
  arguments put in, goes to the model right after your line, in the same
  step, as Claude Code sent it. Should Open Code refuse the skill after taking
  the line, the command says so: the line then reaches the model alone with
  whatever comes next, and running the command again sends both. A command
  you queue behind the work under way (`<leader>return`) is the exception:
  Open Code hands a session one queued message per step, so it goes as one
  message, the skill itself, which you then see whole.
- **A command checks its model before it switches the session to it.** The
  model is the one mapped to the command in the plugin's `options.models`,
  else its `model:`. One Open Code cannot use — no such model, a disabled one,
  or a variant the model lacks — is refused with a line that names the model
  and where it came from, and the session stays on its model. The phase keeps
  the model it switched to until you change it; under Claude Code a skill's
  `model:` lasted one turn.
- **`package-map`, `upstream-rules` and `worktree-kit` are skills the model
  loads by itself**, as `pd:package-map` and so on, with their `when_to_use`
  lines appended to the description it reads. `@pd:package-map` attaches one
  to a message; `/pd:package-map <question>` still runs it with a question.
- **`/pd:editor` and `/pd:open` run their one `pdkit` command without a
  question**, even where your Open Code config asks before every shell
  command, as their `allowed-tools` let them under Claude Code. The grant
  lasts until your next message and covers the forms each skill lists, the
  command alone: a command nested in it, a redirect or a second command is
  asked about as your rules say, and a `deny` in them still stands. Nothing
  else is restricted, as before.
- **`pdkit doctor` lists the model each agent and command runs on**
  (`models`), in a table under the line: the model, where it comes from —
  the `model:` of its file, the plugin's `options.models`, or, for an agent,
  Open Code's own `agents.<id>.model` — and whether Open Code lists that
  model and variant for the fork. Open Code checks none of this before a
  call: an agent on a model it cannot use fails when it is called, and a
  command refuses only once you run it. The line also names a key of
  `options.models` that matches no agent or command, a value that is not
  `provider/model#variant`, a map entry Open Code's `agents.<id>.model`
  overrides, a plugin entry whose options Open Code does not hand to the
  plugin, and an agent that runs on a model no config document gives it. It
  never prints a provider's settings, and without a server to ask it says it
  cannot tell. It takes the place of `settings:model`; `pdkit init`'s
  `models` line points at it.
- **`pdkit doctor` compares the rules each agent ends up with to the ones the
  plugin gives it** (`permissions`), in a table under the line. Open Code adds
  every config document's top-level `permissions` to every agent's rules, the
  plugin's included, then `agents.<id>.permissions` and the `permissions` of
  an agent file `<id>.md` in a config directory — all after the plugin's, and
  without a word: `shell * allow` there gives the shell to the reviewers that
  only read, `external_directory * allow` lets every agent in anywhere outside
  the project, `playwright_* deny` takes the validator's tools. Claude Code's
  settings never gave a subagent more than its `tools:`. Each rule that lets
  an agent do more than its `tools:` give, or keeps from it what they give, is
  a row: the agent, the rule, the config document it is in — for a rule in
  none, the agent's file, when there is one — and what it changes. Open Code
  asking before the plugin's own files is not one: the plugin answers that
  itself. The line says what the gate holds whatever an agent may do. A
  warning, not a failure; without a server to ask it says it cannot tell.
- **`pdkit doctor` finds a `/pd:` command or a `pd:` skill that is not the
  plugin's** (`commands`). Open Code keeps one command per name and one skill
  per ID, and the last to add one wins without a word: a markdown command
  `pd:<skill>.md` in a commands directory of its config, `command."pd:<skill>"`
  with a `template` in `opencode.json`, or a plugin after this one in
  `plugins` replaces the command, and a `SKILL.md` of the same ID in a skills
  directory — Open Code's, `~/.claude/skills`, `.agents/skills` — replaces
  the skill. Such a command runs its own text, on no model of the plugin's and
  without the label the prompt hook reads. The line names each one with the
  description Open Code shows for it, or the file it reads the skill from,
  and each command or skill that is not registered at all. Below the minimum
  Open Code, where every `/pd:` command refuses, it says so rather than
  calling them someone else's. A warning, not a failure; without a server to
  ask it says it cannot tell.
- **`pdkit doctor` checks the Open Code version against the plugin's
  minimum** (`opencode`, right after `node`), 2.3.0, from `engines.opencode`.
  Open Code loads a plugin on any version; below the minimum this one runs
  the upstream gate alone and every `/pd:` command refuses, and this line
  says why, with `opencode upgrade`. Open Code 1 fails with
  `opencode upgrade --major`. From a session (`/pd:doctor`) it reads the
  version of the server that runs the plugin; from a terminal it asks
  `opencode --version` and says that is the CLI's, which can differ from the
  server's. A newer Open Code is fine, and the line names the version the
  plugin is tested on; a build that is not a release (`0.0.0-dev-…`, `local`)
  is not compared, and the line says so.

### Changed

- **The `self-review` check holds the push on what upstream's agent rejects a
  pull request for: an `issue:`, or a `question:` with no answer.** A `nit:`,
  on new code or old, does not: upstream's agent accepts a pull request with
  nits ("Accepted with nits"), and a gate stricter than the reviewer it
  imitates never reached a round with none. The nit stays in
  `self-review.json`, pass two says how many were left (`no issue, no
  unanswered question; 3 nit(s) left`), `pdkit self-review record` counts them
  and `show` marks each one `not blocking`. `/pd:pr` fixes a nit only in a
  commit an issue makes anyway, never in a round of its own, and step 7 shows
  you the ones left — fixing one first is yours to ask for. `/pd:pr-sync`
  makes a row of an open finding only.
- **The self-review reads the scope triage recorded.** `pdkit self-review
  target` prints the triage record, `issue.md`, with the diff and the commit,
  and the four axes and the synthesis get it as printed — its `[operator]`
  lines and `Not in this PR`, in place of the issue as it stands on GitHub.
  A finding that asks for what triage put out of the pull request is not an
  `issue:`: it is dropped when the body names it, and a nit about the body
  when it does not. Judged against the issue alone, an axis asked for exactly
  what you had cut out, and every round after that reviewed code nobody had
  asked for.
- **The self-review's rounds end.** A round is a commit the axes were handed:
  it starts at `pdkit self-review target`, whether or not the session records
  it, and is counted from the journal (`self-review-target`); a review with
  nothing open, a `pdkit reset`, or your sentence starts the count over. At
  `review.self_review_rounds` (three by default, zero for no limit)
  `pdkit self-review target` and `record` refuse a new commit and say to stop
  and ask you; reading or recording the same commit again — an answer, a
  corrected body — is not another round. The way past is yours to word:
  `pdkit self-review continue --issue <n> --reason "<what is different this time>"`,
  as `pdkit task unblock` is for a task that keeps failing. A count that
  includes rounds 0.15.0 recorded counted their nits as open; `continue`
  starts it over.
- **Agents name their default model the way Open Code reads one,
  `provider/model#variant`.** The defaults span three providers — Claude
  through the `claude-agent` provider (a subscription), OpenAI and DeepSeek —
  and are not all the class each agent had under Claude Code: the table has
  both. The variant is the effort, and each agent carries its own: a session's
  `/effort` does not reach an agent in Open Code, and under Claude Code an
  agent ran at the session's. To run an agent on another model, map its ID in
  the plugin's `options.models`; Open Code's own `agents.<id>.model` wins over
  both.

  | Agent | Default | Under Claude Code |
  |---|---|---|
  | `pd-archaeologist` | `openai/gpt-6.1-sol#high` | `sonnet` |
  | `pd-auditor` | `openai/gpt-6.1-sol#high` | `opus` |
  | `pd-conflict-analyst` | `claude-agent/opus#high` | `opus` |
  | `pd-implementer` | `claude-agent/sonnet#high` | `sonnet` |
  | `pd-plan-critic` | `claude-agent/opus#high` | `opus` |
  | `pd-review-api-compat` | `claude-agent/opus#high` | `sonnet` |
  | `pd-review-architecture` | `openai/gpt-6.1-sol#high` | `sonnet` |
  | `pd-review-product` | `claude-agent/sonnet#high` | `sonnet` |
  | `pd-review-synth` | `claude-agent/opus#medium` | `opus` |
  | `pd-review-tests` | `openai/gpt-6.1-sol#high` | `sonnet` |
  | `pd-scout` | `claude-agent/sonnet#high` | `sonnet` |
  | `pd-slicer` | `claude-agent/opus#high` | `sonnet` |
  | `pd-thread-resolver` | `claude-agent/sonnet#high` | `sonnet` |
  | `pd-validator` | `openai/gpt-6.1-terra#medium` | `sonnet` |

- **Commands name their default model the same way.** A skill's `effort:` is
  gone: the variant says it. To run a command on another model, map
  `pd:<skill>` in the plugin's `options.models`.

  | Command | Default | Under Claude Code |
  |---|---|---|
  | `/pd:audit` | `claude-agent/opus#high` | `sonnet`, effort `high` |
  | `/pd:close` | `deepseek/deepseek-flash#low` | `sonnet`, effort `medium` |
  | `/pd:doctor` | `deepseek/deepseek-flash#low` | `sonnet`, effort `medium` |
  | `/pd:editor` | `deepseek/deepseek-flash#none` | `haiku`, effort `low` |
  | `/pd:exec` | `claude-agent/sonnet#high` | `sonnet`, effort `medium` |
  | `/pd:knowledge` | `claude-agent/opus#medium` | `opus`, effort `medium` |
  | `/pd:open` | `deepseek/deepseek-flash#none` | `haiku`, effort `low` |
  | `/pd:plan` | `openai/gpt-6-astra#high` | `opus`, effort `high` |
  | `/pd:plan-review` | `claude-agent/opus#high` | `opus`, effort `high` |
  | `/pd:pr` | `claude-agent/sonnet#medium` | `sonnet`, effort `medium` |
  | `/pd:pr-status` | `deepseek/deepseek-flash#low` | `sonnet`, effort `medium` |
  | `/pd:pr-sync` | `claude-agent/opus#high` | `opus`, effort `high` |
  | `/pd:preflight` | `deepseek/deepseek-flash#low` | `sonnet`, effort `medium` |
  | `/pd:quickfix` | `claude-agent/sonnet#high` | `sonnet`, effort `medium` |
  | `/pd:reset` | `deepseek/deepseek-flash#low` | `sonnet`, effort `medium` |
  | `/pd:resume` | `claude-agent/opus#high` | `sonnet`, effort `medium` |
  | `/pd:review-pr` | `claude-agent/opus#high` | `opus`, effort `medium` |
  | `/pd:slice` | `claude-agent/opus#high` | `sonnet`, effort `medium` |
  | `/pd:sync` | `deepseek/deepseek-flash#low` | `sonnet`, effort `medium` |
  | `/pd:triage` | `openai/gpt-6.1-sol#high` | `opus`, effort `high` |
  | `/pd:validate` | `openai/gpt-6.1-terra#medium` | `sonnet`, effort `medium` |

- **Where a default went to a cheaper class or a smaller variant, this is
  what a machine decides there, and what it does not.**
  - `/pd:preflight`, `/pd:doctor`, `/pd:sync`, `/pd:pr-status`, `/pd:close`
    and `/pd:reset`, from Sonnet at `medium` to DeepSeek Flash at `low`: each
    runs `pdkit` and reports what it printed. The checks decide in preflight,
    and `pdkit state --to preflight-green` reads their record, not the
    session; `pdkit close --finish` refuses while a pull request is open;
    `pdkit reset` removes nothing without `--confirm`; and what `/pd:close`
    proposes for the knowledge base, a person approves.
  - `/pd:editor` and `/pd:open`, from Haiku at `low` to DeepSeek Flash at
    `none`: one `pdkit` command opens a directory.
  - `/pd:validate` and `pd-validator`, from Sonnet to GPT-6.1 Terra: the
    outcome of a step comes from the evidence attached to it, and
    `pdkit validate attach` has no `--status`.
  - `/pd:triage`, from Opus to GPT-6.1 Sol: the person agrees the requirement
    set before it is allocated, and on the `redo` route `pdkit` refuses to
    leave `triaged` without the archaeology. The route is the model's call,
    and no machine re-checks it.
  - `pd-auditor`, from Opus to GPT-6.1 Sol: `pdkit audit` settles ownership,
    receipts and orphans before the agent reads the diff. What is left is the
    agent's judgment, which no machine re-checks — now on a model of another
    provider than the one that wrote the code.

- **`pdkit cost` reads Open Code's session database**, not Claude Code's
  transcripts: one call per step, with its tokens; a subagent is a child
  session; a fork's copies of its source are counted once; output includes
  reasoning, as Claude Code's `output_tokens` did; a step counts for the clone
  when it was taken in the clone or under `worktrees.root`, wherever the
  session moved. `--db <file>` names the database (Open Code's own by default,
  `$OPENCODE_DB` honored) in place of `--transcripts <dir>`, which is gone.
  A database of a schema it does not know is a skip that names what is
  missing, never a report of zeros. What the database does not give is
  printed: title and `generate` calls and steps a revert removed are only in
  Open Code's session totals, and are not counted.
- **`pdkit cost --planning` reads the same database, from the same
  boundary.** It takes `--db <file>`, and refuses outside the clone as the
  cost report does. A window that opened before the boundary — the first plan
  of an issue triaged in Claude Code, a round reviewed there, every round of a
  plan approved there — reads `outside` and is listed as "outside Open Code
  data, not measured", never as a round without calls; a call before the
  boundary is not counted. A planning snapshot taken the day of one from
  Claude Code's transcripts goes beside it as
  `cost/planning/<date>.opencode.json`, never over it.
- **Measuring starts where Claude Code stopped.** `$PDKIT_HOME` is shared with
  the Claude Code version, so the journal names work this database never saw.
  The newest snapshot taken from Claude Code's transcripts marks the boundary:
  calls before it are not counted, and an issue with work before it prints
  "before <date> — outside Open Code data, not measured", has no figure per
  task, slice or PR, and stays out of the route groups. A snapshot taken the
  same day goes beside that one as `cost/<date>.opencode.json`
  (`--compare <date>.opencode`), never over it.
- **The issue report adds tokens by model and the cost of compactions.** The
  weights are unchanged — a model with no "opus" in its name, of any
  provider, weighs as Sonnet — so the tokens of each model are printed for
  whoever prices them otherwise. A compaction's tokens are printed apart and
  kept out of the totals, which Claude Code's transcripts never carried them
  into. `--compare` across a Claude Code and an Open Code snapshot, or across
  different weights, says that the scales differ.
- **Node.js 22.13 or later.** `pdkit cost` reads Open Code's sessions with the
  built-in `node:sqlite`, which needs no flag from 22.13.0. `pdkit doctor`
  compares the whole version to that minimum, not only the major, so a 22.12
  fails the `node` check.
- **`pdkit doctor` asks Open Code about the MCP servers**, for the directory
  it runs in: the config Open Code read (whether a server is on, and its
  command line), what each server is doing, and the tools `pd-validator` is
  offered. The command it prints to connect Playwright is
  `opencode mcp add playwright --global -- npx @playwright/mcp@latest
  --cdp-endpoint http://127.0.0.1:<port>`; `--global`, because without it the
  server goes into the directory's own `opencode.json` and no worktree sees
  it. A server Open Code reports failed, or waiting for authorization, is now
  a warning with the server's error; it used to read as connected. One still
  starting is "cannot tell", after up to five seconds of asking.
- **`mcp:playwright` also warns when `pd-validator` is not offered its
  Playwright tools.** A top-level `permissions` rule in an Open Code config —
  `playwright_* deny`, say, meant for the main session — is added to every
  agent's rules after the plugin's own and takes them away without a word;
  validation then produces a checklist. The line names the tools; the
  `permissions` line, the rule and the document it is in.
- **`pdkit doctor` checks that Open Code runs the plugin at all** (`plugin`,
  required). Open Code says nothing when a config turns a plugin off — and
  without the plugin there is no gate on writes upstream. From a session the
  plugin answers for itself; from a terminal the doctor asks Open Code which
  plugins it runs for the directory and, when this one is not among them,
  names where the config turns it off: `-opencode-pdkit` in a document's
  `plugins`, a `plugin.use` policy, or no document naming it at all. A
  plugin that failed to load is a failure with Open Code's error. A newer
  published version, which Open Code notices and does not install, is a
  warning with the command that does: `opencode plugin update`.
- **`hooks` holds the plugin's registrations to the table of events** when
  `pdkit doctor` runs in a session (`/pd:doctor`). Every shell command the
  plugin runs now says which hook events it registered (`PDKIT_HOOKS`), and
  an event missing there fails the check — `subagent-stop`, on a point Open
  Code calls experimental, with the receipt gate named as what is off.
- **`hooks:node` checks the `node` every hook runs with** (required): the
  one on the Open Code server's PATH, which the plugin reports on every
  shell command it runs (`PDKIT_HOOK_NODE`). Without it every command is
  refused; below `engines.node` the check fails, as `node` does. From a
  terminal the check is skipped: only the plugin sees that PATH.
- **`hooks:agent-done` counts only Open Code's own entries.** The journal is
  shared with the Claude Code version of the plugin, whose `agent-done`
  entries would otherwise keep the check green for a month while the hook in
  Open Code never ran; they are counted aside.
- **`hooks:agent-done` holds the journal to Open Code's sessions** instead of
  guessing. It reads the subagents that ran in the clone from Open Code's
  session database, read-only: one of the plugin's agents that finished there
  in the last 30 days and left no `agent-done` — none at all, or none since
  the latest one — fails the check (required): Open Code does not call the
  subagent-stop hook, so the receipt gate is off, unless the server's hooks
  write to another `PDKIT_HOME` or have no `node`, which it says too. Open Code
  takes a hook of any name, so a version that renames the one the receipt gate
  stands on shows here and nowhere else. Subagents that failed or were
  interrupted, and other agents than the plugin's, are not counted. Without
  the database, outside the clone, or on a schema the plugin does not know, it
  reads the journal alone as before, and says why.
- **The session moves into an issue's tree with `session_move`.** Where
  Claude Code's hooks told Claude to call `EnterWorktree`, a pdkit command
  typed outside its issue's tree, a session started in the main checkout on an
  issue's branch, and `pdkit task start` with no tree yet now tell the model to
  call the `execute` tool with
  `tools.opencode.session_move({ directory: "<tree>" })`. The move takes
  effect from the model's next step, and subagents started after it work in
  the tree too. The commands that change a checkout are still shown to you
  first. A session in one tree of the issue while its pull request's branch
  is in another is still told to end, and you start `opencode` in the main
  checkout, as you started `claude` there before: one session goes from the
  fork into one tree.
- **A search cut inside a block is named by `grep`'s own `limit`.** When the
  grep tool stops at its limit and the matches end inside an open block, the
  rule the model gets names the window `grep limit <n>` instead of Claude
  Code's `Grep head_limit <n>`. Open Code's grep drops a `head_limit` it does
  not have, so a model widening the window by that name got the same matches
  back.
- **The pitfall on a window cut inside a block names Open Code's tools.**
  "A window that ends inside a block" in `knowledge/pitfalls.md`, the entry
  that rule points the model at, said to use `Read`, and that the hooks catch
  a Bash command, a `Read`, or a `Grep` with context lines or a cap. It now
  says `read`, a `shell` command, and a `grep` cut short by its `limit`:
  Open Code's grep has no context lines, and context read through the shell
  is caught as any other shell window is.
- **A pull request body names OpenCode in its footer.** It ends
  `Prepared with podman-desktop-kit (OpenCode Plugin), reviewed by @<you>`
  where it named Claude Code; without a login the clause naming a person is
  still left out. The harness is filled in like the login, so a pull request
  the Claude Code version opened still passes `pr-body-template` when
  `/pd:pr-sync` or `/pd:resume` checks its body again, without an edit to it
  upstream.
- **`pdkit task start` records the session at the top of its shell's chain
  of parents.** In Open Code a subagent's shell names the subagent's own
  session, and the receipt gate compares an agent's stop with the session at
  the top of the agent's chain. A task started from a subagent's shell named
  a session no stop names, and every implementer of it was let through
  without a receipt. In Claude Code a subagent's shell named the session that
  started it. The session is looked up in Open Code's database, read-only, as
  `pdkit cost` reads it; when it cannot be found, none is recorded, and the
  implementer of any session is held.
- **`pdkit doctor` says `gates.require_states` was deleted before 0.1.0**,
  where it said "deleted in 0.6". That number was a revision of the design
  document, not a release: release 0.6.0 came later and did not touch the key.
- **`pdkit doctor` no longer starts Open Code's background service.** It asks
  the service about the directory only when `opencode service status` says it
  runs. A service that starts takes over every session another Open Code
  server is in the middle of a turn in — the session is told "The server
  restarted while you were working" and its turn is cut short — so
  `/pd:doctor` and `/pd:sync` in a session of `opencode run` with no service
  running, of `--standalone`, or of your own `opencode serve` cut their own
  turn, and a doctor from the terminal could cut someone else's. With the
  service stopped, the lines that ask it — `plugin` from a terminal,
  `models`, `commands`, `mcp` — are "cannot tell", with why and how to get an
  answer.

### Removed

- **`pdkit init` writes nothing into the fork.** Under Claude Code a skill's
  `model:` lasted one turn, so init wrote the model most phases declare into
  `<fork>/.claude/settings.local.json` as the session's default. In Open Code
  a `/pd:` command that has a model switches the session to it, and the
  session keeps it for the phase, so there is no default to keep: a fresh
  session in the fork starts on your own model. The `model` and `effort` lines
  give way to one, `models : each /pd: command that has a model switches the
  session to it`; `--json` has no `settings`;
  `--force` no longer replaces a model; and an invalid `settings.local.json`
  no longer stops init. The file Claude Code's version wrote is left as it is.
- **`pdkit doctor` has no `settings:model` check.** There is no copy of the
  skills' model in the fork to fall behind them.
- **`pdkit next` prints the step alone**, without `/model <model>` before it
  or the line on how long a skill's model holds: the command the step names
  switches the model itself.
- **No reminder to type `/model` when the session is on another model than
  the phase.** The command switches the session to the phase's model before
  its prompt is sent, and refuses one Open Code cannot use, so the prompt hook
  has nothing left to compare. With it go the session's transcripts it read
  and the list of them it kept in the system temp directory: the prompt hook
  writes nothing at all.

### Fixed

- On Windows, `pdkit doctor` did not find what npm installs: Open Code from
  `npm install -g @opencode/cli`, and pnpm from corepack (`pnpm.CMD` beside
  `node.exe`) or npm, are on PATH as a `.cmd`, which Node does not start
  without a shell. The `pnpm` line said `pnpm: not found`, a failure, while
  preflight ran the same pnpm; `opencode` from a terminal said `opencode: not
  found`, and `models`, `commands`, `permissions` and `mcp` could not tell. Both
  are now looked for as the shell looks for them — the directories of PATH in
  order, and in each the extensions of PATHEXT — and the `.cmd` that npm, pnpm
  or corepack writes is read for the program it starts, which is started
  directly: a path with `&`, `%` or `^` in it reaches Open Code as it is. A
  `.cmd` written any other way is not run, and its line says it cannot tell,
  with the file. The working directory, which is a repository, is no longer
  looked in first for either.
- On Windows, writing a file under `schemas/` (or a `*.schema.*` file) never
  got the reminder to run `pnpm generate:schemas`: the path came with `\`
  between its parts, and the check looked for `/`. The file got the license
  header check of any other source file instead.

## [0.15.0] - 2026-11-13

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then `pdkit doctor --gate-selftest`. Nothing to change in your config.

- An issue is approved only on a plan that passes `pdkit plan check`: on one
  standing at `planned`, run `pdkit plan check <n>` before
  `pdkit ids freeze <n> && pdkit state <n> --to plan-approved`, and fix what
  it names first. `pdkit ids freeze` refuses that plan too, so nothing is
  frozen on it.
- `pdkit task start` refuses an issue whose plan is not approved. Issues
  already in exec, or later, are not affected.
- `pdkit cost` refuses outside the podman-desktop clone: run it there, or pass
  `--repo <clone>`, set `repo.path`, or name `--transcripts <dir>`.
- An issue already under review has no snapshot of the plan its last round
  read, so its next round is a full one; rounds are compared from the one
  after. A plan in the earlier shape, with Steps in `plan.md`, parses as
  before.

MINOR rather than PATCH because the move to `plan-approved`, `pdkit ids
freeze`, `pdkit task start` and `pdkit cost` start refusing what they used to
accept.

### Added

- `pdkit plan brief <n> [--mode full|delta]`: the brief `/pd:plan-review`
  hands `pd-plan-critic`, rendered from `templates/critic-brief.md` — where the
  plan, the research, the worktree and the base commit are, the `plan check`
  report with every probe warning and its last line, what the last round
  accepted (to check it reached the plan) and what every earlier round
  rejected (not to be raised again), and the shape of the report. Written by
  hand each round, the critic's prompt varied in what it hinted at, and what
  the critic found followed the hints. The skill now passes the brief as it is;
  the orchestrator fills in the report's language and may append verified
  facts under `## Orchestrator facts`, never a hint on where to look.
- `pdkit plan areas <n> [--json]`: the plan's live tasks by area, from the
  paths in their `Owns` — `packages/<x>` and `extensions/<x>`, else the first
  directory, `root` for a file at the top, `gate` for a task that owns nothing —
  each task with what it waits on and what waits on it. A task in several
  areas is in each.
- A full round of `/pd:plan-review` on a plan of more than four tasks in more
  than one area runs several `pd-plan-critic` at once: one per group of areas,
  three groups at most (`pdkit plan brief <n> --area <a>,<b>`), and one across
  the whole plan on duplication and the maintainer's rules (`--axis
  duplication`). On a large plan a single critic reached the ceiling of its
  context every round and read a different part of the plan each time, so
  findings that had been in it from the first round surfaced one round at a
  time. A scoped brief lists its tasks with the edges that leave the scope;
  what a critic sees outside its scope is a line for the critic whose scope it
  is, not an item. The orchestrator merges the reports — one item per defect,
  a disagreement shown with both positions rather than settled.
- `pdkit plan snapshot <n>` and `pdkit plan diff <n> [--json]`, and a delta
  round of `/pd:plan-review`. Each review now starts by copying `plan.md` and
  `tasks/` to `reviews/r<k>/`, the plan that round reads. `plan diff` compares
  the plan with the copy the last round read: tasks added and removed, the
  parts of each task that changed (`Satisfies`, `Owns`, `Done when`, `After`,
  `Slice`, `Intent`, `Context`, `Steps`, `Notes`) and in which file, whether `Frozen
  interfaces`, `Slice hypothesis` or `Upstream compliance` changed, whether
  that is structural, and a diff cut to 150 lines. A revision edited the plan
  in place and nothing kept the version the last round read, so every repeat
  round reviewed the whole plan again at about the cost of the first; one
  narrowed to the decisions and the change cost about a third. When the
  change is not structural, the repeat round is one critic with
  `pdkit plan brief <n> --mode delta`: the diff, the last round's decisions,
  and each changed task with its `After` edges both ways and the frozen
  interfaces it shares. It checks that the decisions were applied, then the
  changed tasks and their neighbors, and outside the change raises only a
  defect that would stop exec, marked as outside the delta. A task added or
  removed, or a change to `Frozen interfaces` or `Slice hypothesis`, gets a
  full round, and the brief refuses a delta for it. Every report says under
  its title whether the round was full or a delta, and why.
- Every plan review ends with `## Coverage map`: each live task against seven
  checks (order, `Done when` runs on the base, `Done when` fails while the
  requirement is unmet, the neighbor's pattern, local directory rules,
  environment modes, duplication), `✓` checked, `—` does not apply, `?` not
  checked. The brief prints the table for the critic to fill in, and every `?`
  left after the merge is a C item: what nobody read is in the report, not in
  a later round.
- `pdkit plan lessons <n> [--json]`: what the plan reviews of earlier attempts
  at an issue raised. For every archive under `archive/<n>/` — a reset or a
  rollback, oldest first, with when it was archived — each review round's A
  and B items under their headings, with the decision lines recorded on them.
  A review a rollback archived and the reset archive also holds is listed once.
  Reviews written before the decision format was fixed are read too: bold and
  numbered items, Russian headings, and a heading such as "accepted" above a
  list of items. Nothing read the archive: an attempt after a reset planned
  from nothing, and its review found again, round by round, facts the first
  attempt's review had established.
- Six entries in `knowledge/pitfalls.md`, each checked against the current
  upstream code: a file under `tests/playwright/` that eslint cannot parse
  whatever it contains, and the ignored `test-resources` path; the five
  manifest fields without which the loader drops an extension from a
  development folder; the two e2e runners, and what the CDP one cannot do;
  the e2e inventory that changes with a spec; one runner per worker whatever
  the options; a format gate that checks files git ignores.
- `pdkit plan reviewed <n> [--json]`, run by `/pd:plan-review` once the
  round's report is written: a `plan-reviewed` journal entry,
  `round-<k> mode=<full|delta|unknown> A=<n> B=<m> C=<l>`, read from the
  report's title, its `Mode:` line and its `## A`, `## B` and `## C` sections.
  It is the line between a round's review and its revision, which nothing
  recorded: `plan-revised` says when a revision ended, not when it began. The
  same report again writes nothing; a report without a round in its title or
  without one of the three sections is refused, as is a round already marked
  revised.
- `pdkit cost --planning [--issue <n>] [--snapshot] [--json]`: planning in an
  issue's current cycle. The first plan, then each review round with what its
  review and its revision cost — the windows the `plan-reviewed` and
  `plan-revised` entries cut, attributed as `pdkit cost` attributes —, its
  mode, its A, B and C items, and the decisions accepted, rejected and
  neither. After approval, counts only: amendments, stop reports, tasks with a
  failed capture, findings in `audit.md`. A round with no `plan-reviewed`
  entry, which is every round before this release, costs `unknown`: the
  windows `plan-revised` alone closes are one sum, not divided by a guess.
  `--snapshot` writes `cost/planning/<date>.json`. `pdkit cost` put a plan's
  reviews and revisions into one phase, and the number of rounds and the cost
  of each had to be rebuilt by hand from transcripts.

### Fixed

- `pdkit cost` run outside the podman-desktop clone read the transcripts of the
  directory it was run in and attributed them to the home's issues by time:
  from this plugin's own checkout, planning showed no calls at all, and exec
  the plugin's own sessions. It refuses there now, naming the remote that says
  it is another repository. `pdkit knowledge check` from there listed every
  file the base cites as dead; it no longer checks them against another
  repository, and says so and why, while the checks that read only the base
  still run. A remote not configured yet counts as neither.
- `pdkit plan lessons` read a numbered list inside an item — `1. **S1.** …`
  under `### A1.` — as items of their own, so the A2 and A3 headings after it
  were listed with the titles "S2." and "S3.". A numbered line is an item only
  in a letter section with no item heading above it. Items written as list
  lines, `- **C1.** …`, are read inside their own letter section.

### Changed

- `/pd:plan` starts its reconnaissance with what is already known: when the
  issue has an archive, `pdkit plan lessons` goes into `research.md` under
  `## From earlier attempts`, accepted items as what they established and
  rejected ones with the reason. Each scout is handed the `pitfalls.md`
  entries and the earlier findings that bear on its region, and
  `pd-plan-critic` reads the entries for the areas in its scope. Neither read
  `pitfalls.md` before.
- Every `pd-scout` of `/pd:plan` is asked, besides its question, for two
  sections: **Local rules**, the obligations in the `AGENTS.md`, `CLAUDE.md`,
  `CONTRIBUTING*` and `README*` of the directories the change will likely
  touch and of those above them, quoted with `file:line`; and **Modes of the
  environment**, the operating systems, builds, runners, providers and flags
  the mapped component runs in, with how its neighbors handle each.
  `research.md` merges them under `## Local rules` and
  `## Modes of the environment`. A scout answered what it was asked and no
  more: a test directory's rule to update its spec inventory in the same
  change, and a second runner that does not pass extra arguments to the
  application, each reached the plan through a later review round. A scout
  asked for the two sections answers in 50 lines rather than 40; the triage
  scouts keep 40.
- `/pd:plan-review` proposes, after the decisions, each accepted A item that
  states a fact about the repository as a one-line knowledge candidate. The
  person's yes is written on the item's decision line as
  `— knowledge: <fact>`, and `pdkit knowledge check` lists every line marked
  that way, from the issue's reviews and from archived attempts, for
  `/pd:knowledge` (`reviewCandidates` in `--json`). Its candidates came only
  from journal events before, and a fact a review established reached the
  base only if the issue reached `/pd:close`, which a reset issue never does.
- A decision line that opens with a plural or negated Russian verdict
  ("приняты", "не принято") is read as accepted or rejected; it was read as no
  verdict, so a rejection written that way was in no list of the critic's
  brief.

- After `pdkit plan revised`, another review round is no longer the step
  whatever the revision was. It is when an A item was accepted, left with no
  decision, or decided in words with no verdict, when `plan diff` against the
  snapshot of the round calls the change structural, when a task's `Owns`,
  `After`, `Done when`, `Satisfies` or `Slice` changed, or when the round has
  no snapshot. Otherwise `pdkit next` and `plan revised` name the approval —
  `pdkit ids freeze <n> && pdkit state <n> --to plan-approved` — which stays
  the person's to run, and `plan revised` says why on a `why:` line. A round
  that found nothing that must change, with three B items accepted, was
  followed by two more full rounds and two more sets of decisions; a B item
  that changes what execution reads still gets a round over the change.
  `/pd:plan-review` tells the person this when a report has no A item, and a
  round can still be asked for.
- `pd-plan-critic` checks three things a plan inherits from where it lands:
  the `AGENTS.md`/`CLAUDE.md`/`CONTRIBUTING.md`/`README.md` rules of the
  directories it touches ("update X in the same change"), every mode the
  touched component runs in (OS, packaged and development builds, more than one
  runner) against how its neighbors handle each, and whether an artifact a task
  creates — a fixture, a manifest, a config — is accepted by what loads it,
  rather than only parsing.
- **A task's body is written in its task file only.** In `templates/plan.md`
  a task block is its header — `Satisfies`, `Owns`, `Done when`, `After`,
  `Slice` — and one `- Intent:` sentence; its Context, Steps and Notes are in
  `tasks/T<k>.md` and nowhere else. Written in both, every revision edited
  two places and every review checked that they agreed, and on a large issue
  `plan.md` with its task files came to nine times the size of the
  reconnaissance it was drawn from. `/pd:plan` now plans the index, the
  contracts and the slices, and leaves to the implementer what it will read
  in its own files: a step names the file and the requirement. `/pd:exec`
  hands the worker its task file; `pd-auditor` reads the task files beside
  `plan.md`; an approved amendment's block reaches `plan.md` without its
  Steps and Context, which go, with its Notes, to the task file it renders;
  `plan diff` reports `Intent` as a part of its own, and finds the tasks that
  use a frozen interface by their task files as well as their blocks.
  **Compatibility:** a plan in the earlier shape, with Steps and Context in
  `plan.md`, reads as it did — `plan check`, the order exec follows, the
  ownership map and amendments see the same header — and needs nothing done
  to it. Leave a plan already in work as it is; a revision of one applies a
  change to Steps in both places.
- `pd-plan-critic` writes a detail the implementer will learn from the files
  its task owns, or from the first run of its `Done when`, as a line under
  `## Notes for exec` rather than an A or B item, and `/pd:plan` appends those
  lines to the tasks' Notes in its revision phase, without a decision. Notes
  is not a part execution reads, so notes alone never send the plan to
  another round. A gap with which `Done when` would pass while the requirement is
  unmet, or whose fix needs a file outside the task's `Owns`, stays an item.
  In the repeat rounds of one large plan, five items in seventeen were such a
  line, and each took a share of a round and a decision.
- `pdkit plan check` states the size of `plan.md`, of the files under
  `tasks/` and of `research.md`, and `--json` carries them as `sizes`. Facts
  with no threshold: the check passes or fails as it did.
- **The move to `plan-approved` reads the plan.** It refuses a plan that fails
  the checks `pdkit plan check` makes, and then a requirement set that is not
  frozen; it used to read neither, and the freeze was held only by the `&&` in
  the approval line. `pdkit ids freeze`, first in that line, refuses the same
  plan, so a set is never frozen on a plan that cannot be approved — frozen, it
  could not take the requirement a fix may need.
- `pdkit task start` refuses an issue whose plan is not approved, or that has
  settled. It accepts `plan-approved` and every state after it up to review,
  where an amendment's tasks run; until now a sentence in `/pd:exec` was all
  that kept exec off a `planned` issue.
- `pdkit plan diff` compares `## Frozen interfaces` entry by entry. Every task
  in an entry that changed, as it was and as it is, is a changed task with
  `Frozen interfaces` among its parts, so a delta round reviews it with its
  neighbors, and a revision that changed it still goes to review. The change
  is structural only when an entry no task is in changed: compared whole, an
  edit to a contract between two late tasks sent the whole plan to a full
  round.

## [0.14.1] - 2026-11-12

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing to change: the release only adds lines to two refusals.

### Changed

- A refused move back to planning names the way back. `pdkit issue rework`
  and `pdkit state --to triaged|planned|new` used to say only that the edge
  did not exist, and a session at `plan-approved` went on trying other
  backward edges. The refusal now names `pdkit rollback <n>` (back to a
  checkpoint, same state) and `pdkit reset <n>` (`/pd:reset`: start the issue
  over from `new`), and `issue rework` says it is for a pull request the
  review rejected.

## [0.14.0] - 2026-11-11

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then `pdkit doctor --gate-selftest`. Nothing to change in your config.

- `pdkit task start` now refuses a task whose `- After:` tasks are not done,
  and a task an open stop report names. Plans without `After` lines are not
  affected.
- `pdkit plan check` warns about every live task whose `Done when` has not
  been run with `pdkit plan probe`. Warnings only: nothing that passed goes
  red.
- An issue mid-exec keeps working as it is. To use the new flow on one,
  record each stop that is waiting for an amendment with
  `pdkit task stop --finding <values.json> --issue <n> --task <T>`, then
  `pdkit amendment draft --issue <n>`.

MINOR rather than PATCH because `task start` starts refusing tasks it used to
start.

### Added

- **The order is part of the plan.** A task block may carry `- After: T4, T6`
  and `- Slice: S2`. `plan check` refuses an `After` naming a task the plan
  does not have, a task waiting on itself, and a loop; an `After` naming a
  withdrawn task means its replacement. Among tasks free to start, the one
  written first runs first, and a replacement stands where the task it
  replaced stood. Before this the order lived in prose and in chat, and an
  exec session started at T1 while the plan wrote its safety-net task first.
- `pdkit task list --issue <n>`: every task as done, running, stopped,
  blocked, waiting (and on what), ready or withdrawn (and by what), and the
  task to run next. `/pd:exec` shows it at the start and after every task.
- **Stop reports.** `pdkit task stop --finding <values.json>` writes
  `stops/<task>-<k>.md` — what is wrong, the evidence, what else it reaches,
  the decision a person must take, and what the amendment should change — and
  stops the task until an amendment replaces it or `pdkit task clear` sets the
  report aside with a reason. It refuses a report that leaves out a live task
  running the same command or owning a file the report names: an amendment
  once fixed the stopped task and left its neighbor on the same broken command.
- `pdkit amendment draft --issue <n> [--out <f>]`: the values for `amendment
  new`, drafted from the open stop reports, with a replacement block per task
  they name and `[FILL IN: …]` where only the report and a person can say.
  `amendment new` refuses a values file with one left in, and `amendment
  approve` refuses one that replaces a task a stop report names while leaving
  another task the same report names untouched.
- `pdkit plan probe <n>`: runs each live task's `Done when` on the base
  branch before any code exists and records the exit code and the tail of the
  output in `probe.json`. `plan check` lists every task never run, run as
  another command, or not exiting 0, and the critic judges which failures are
  "not written yet" and which are commands that can never pass. A plan
  approved after four review rounds stopped five times in exec on commands of
  the second kind.
- **Revising a plan after review takes no pasted context.** `/pd:plan-review`
  records the decisions as `## Operator decisions (round N)`; while they wait,
  `pdkit next` and `pdkit state` name `/pd:plan <n>`, which starts in a
  revision phase, applies the accepted items, and ends with `pdkit plan
  revised <n>`.

## [0.13.0] - 2026-11-10

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then `pdkit doctor --gate-selftest`. Nothing to change in your config.

- `pdkit plan check` now refuses a `Context` line that says something is
  absent and cites neither a `file:line` nor a search. A plan that was green
  on 0.12.0 can go red: add `searched: <query> -> 0` to the line, or the
  range it was read in.
- Outside podman-desktop, the `pre-bash` deny rules no longer apply. Inside
  it, nothing changes.

MINOR rather than PATCH because a plan check that starts refusing can stop a
plan that used to pass.

### Added

- A `post-bash` hook. When a Bash read went through a window (`grep -A60`,
  `sed -n a,bp`, `head -40 <file>`, `cat <file> | head -40`) and its output
  ends inside an open block, it tells the model that what lies past the window is unread, not absent,
  and to read the block to its closing brace before claiming something does
  not exist. New members are appended at the end of a namespace or an object,
  so a window from the top loses the newest API first. A `post-read` hook does
  the same for the `Read` and `Grep` tools, which the model is told to prefer
  over the shell: a plain `Read` returns the first 2000 lines of a file, and
  `Grep` has `-A`/`-C` and `head_limit`. The rule itself is in
  `knowledge/pitfalls.md`; the hook carries it into every session, including
  work done outside the `/pd:*` skills, where no rule in a prompt is loaded.
- A `post-claim` hook. When a markdown write says a backticked name is
  missing, or proposes adding a member to something that exists
  (`env.someName`), and that name matches nothing in podman-desktop outside
  the document, it reminds the model that a zero for a name is not yet
  evidence: a name borrowed from another project is translated first (what is
  it built from there?) and the concept is searched for in the API
  declarations. The rule is "A name from another project" in
  `knowledge/pitfalls.md`.

### Changed

- The `pre-bash` deny rules — force push without a lease, `--no-verify`,
  `git add -A` / `git add .`, `git rebase -i`, issue writes — now stand aside in
  a repository proven not to be podman-desktop, as the consent gate already
  did. They are podman-desktop's house rules, and held everywhere they blocked
  ordinary git work in unrelated projects. Proof works as before: no remote
  names podman-desktop, and the line does not `cd`, use `git -C` or name it.
  In a podman-desktop clone or worktree, or outside any repository, they are
  refused as before.
- `pdkit plan check` refuses a `Context` line that says something is absent
  from the codebase or an API and cites neither a `file:line` nor a search.
  The location rule could not hold such a line, because an absence has no line
  to cite, so it passed with nothing behind it; it now cites the search,
  `searched: <query> in <where> -> 0`. The line has to name what was run and
  its empty result (`-> 0`): `searched: yes` is not a search. An absence
  scoped to a place keeps its `file:line`. The plan skill, the plan template and `pd-scout` say so, and
  `knowledge/pitfalls.md` has the rule. A plan written before this can turn
  red on such a line: add the search, or the range it was read in.
- The `post-claim` hook asks for the same `searched:` line, and stays quiet on
  a line that already has one.
- The `post-claim` hook reads a question about whether something is needed or
  should be added ("do we need `x`?", "should `ns` get an `x`?", "is it worth
  exposing `x`?") as a claim that it is absent. Only "whether `x` should be
  added" was read before, and the same premise went through in the other
  forms.

### Fixed

- Messages from `PostToolUse` hooks now reach the model. They were written as
  plain stdout, which Claude Code sends to the debug log after a tool, so the
  `generate:schemas` reminder from `post-write` had been reaching nobody. They
  now go as `additionalContext`.

## [0.12.0] - 2026-11-10

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then `pdkit doctor --gate-selftest`. Nothing to change in your config.

- Two preflight checks now block. `maintainer-rules` fails on a rule with no
  exception. The new `self-review` fails pass two until the four review axes
  have read the commit and the body being published, with nothing open. A
  branch that was green on 0.11.x can go red: fix the code it names, then run
  the self-review (`/pd:pr` step 5).
- A pull request already open goes through the self-review at its next
  `/pd:pr-sync` round, on the whole pull request.

MINOR rather than PATCH because a preflight check that starts blocking can
refuse a push that used to pass.

### Added

- **A self-review before every push, enforced by preflight.** `/pd:pr`
  step 5 runs the four review axes and the synthesis on our own pull request.
  They read the title, the body and every changed file against
  `knowledge/maintainer-rules.md`, as upstream's review agent will. `pdkit
  self-review target` prints the diff and the commit preflight will check.
  `pdkit self-review record` ties the findings to that commit and to the body.
  A new blocking `self-review` check fails pass two unless the record matches
  both and nothing is open: no `issue:`, no `nit:` on code the branch wrote,
  no unanswered `question:`. A review of an earlier commit or an earlier body
  counts for nothing. `/pd:pr-sync` runs the same review before pass two of
  each round, and the quickfix route is held to it too.

### Changed

- **`maintainer-rules` blocks.** A rule the maintainer's agent raises as an
  `issue:` and that has no exception now fails preflight instead of warning:
  `vi.spyOn`, `as unknown as`, `../` imports, `export function` in
  `packages/main` and the rest of the list in section 7. The check also
  catches more of what the agent raised on real pull requests: `any`, `!`, an
  empty `catch`, `void` on a promise, a real `setTimeout` sleep and
  `toBeDefined()` in specs, exported arrow and file-scope functions in
  `packages/main`, `app.name`, `tick()` and Node types in renderer code. A
  rule that carries its own condition ("a factory *when automocking
  suffices*") only warns, and the self-review rules on each such hit.
- **`pd-implementer` applies every section of the rules**, not only those
  for the files it owns. Before reporting, it runs the `maintainer-rules`
  check on its own lines and reports each section it checked. `/pd:exec`
  re-runs the check and sends a task back on a fail in its files.
- **`/pd:quickfix` reads the rules before writing.** No implementer runs on
  that route, and nothing in it named the rules.
- **`pd-auditor` asks a fourth question:** which added lines break a
  maintainer rule. Its "style is not a finding" said the opposite of the
  rules file, which tells every reader that these rules are not style. An
  audit finding of that kind goes back to `/pd:exec` and cannot be accepted.

## [0.11.6] - 2026-11-02

### Fixed

- For an issue whose pull request is open, the tree a command offers to create
  is on the pull request's branch. After slicing, the branch the slices were
  cut from stays beside them, and by its name alone it was picked first: a
  `/pd:resume` from the main checkout offered a tree on that stale branch, and
  the rebase, the verification and the review fixes would all have missed the
  pull request. A tree on an open pull request's branch also counts as the
  issue's when the branch is not named `DESKTOP-<n>/…`.
- `pdkit open` and `pdkit editor` for an issue with no tree but a branch
  checked out nowhere suggest `worktree create --branch <that branch>`. They
  suggested `--slug`, which makes a second, empty branch from the base.
- Preflight no longer runs `tests`, `lint`, `typecheck` and `schemas` on a tree
  that has another commit checked out than the one under check. The file
  checks follow the slice's branch wherever the tree stands, and the scripts
  ran what was on disk: from the issue's tree on the branch its slices were
  cut from, `preflight --slice 1` went green on that branch's code. Each of
  the four now fails without running and says where to run it, unless
  `slice verify` already ran it on the slice's commit.
- The prompt hook notices an issue's tree that is not on its open pull
  request's branch: one made before the pull request, detached or on the
  branch its slices were cut from. From inside it the hook was quiet, since
  the tree is the issue's, and every commit landed beside the pull request.
  It now shows the `git switch` to the pull request's branch before anything
  else, and from elsewhere shows it before `EnterWorktree`. Among several
  trees of one issue, the one on the pull request's branch is chosen.

## [0.11.5] - 2026-11-01

### Changed

- Internal restructuring only. Skills, `pdkit` commands and flags, their output
  and exit codes, the gate's decisions, and what lives under `$PDKIT_HOME` are
  the same as in 0.11.4. Nothing changes in what you do.
- For contributors: every command with several actions dispatches through its
  own `ACTIONS` table, exported from its module; an action is added by one row
  there and one line in `USAGE`.
- For contributors: the conditions for entering a state are a list,
  `ENTRY_RULES` in `lib/state/entry.js`, rather than branches inside
  `state.transition`.
- For contributors: `skipForBody` and `BODY_NOT_DRAFTED` live in the leaf
  module `lib/preflight/body.js`, so a preflight check no longer imports the
  runner that loads it. `lib/preflight/index.js` still re-exports both.
- For contributors: `test/invariants.test.js` holds the boundaries this drew:
  `--help` names every command and every action in `ACTIONS`, the submodules of
  `slice`, `validation` and `state` are imported only through their facade, no
  preflight check imports the runner, and `lib/` has no static import cycle.

## [0.11.4] - 2026-11-01

### Changed

- Internal restructuring only. Skills, `pdkit` commands and flags, their output
  and exit codes, the gate's decisions, and what lives under `$PDKIT_HOME` are
  the same as in 0.11.3. Nothing changes in what you do.
- For contributors: a `pdkit` command is registered by one row in `REGISTRY` in
  `lib/cli.js`, its flags and its handler together. `COMMANDS` and
  `COMMAND_FLAGS` are derived from it, and the dispatcher's `switch` is gone.
- For contributors: a preflight check that reads the PR body says so with its
  own `needsBody` export; a test holds `BODY_DEPENDENT` and `CHECK_IDS` equal
  to what `lib/preflight/checks/` contains.
- For contributors: a check that skips for want of the PR body returns
  `skipForBody`, and the note after pass one counts its `waitingFor: 'body'`
  field rather than matching the wording of its summary. Summaries and `--json`
  output are unchanged.
- For contributors: `lib/git.js` is the one place that starts git. Each of its
  functions keeps the result shape its callers already relied on (trimmed or
  not, a refusal returned or thrown), and `options.exec` is the seam a test
  injects.

## [0.11.3] - 2026-10-29

### Added

- `pdkit preflight --body-from-pr <k>` reads the body of a pull request that is
  already open, for pass two after a rebase or a review round. Sessions on
  DESKTOP-19818 and DESKTOP-19901 had each improvised `gh pr view --json body`
  to feed `--body`. The hint after pass one names it when the pull request is
  open.

### Changed

- Preflight no longer runs typecheck, lint and tests again on a commit that
  `slice verify` has just passed. It reuses the run when the receipt validates,
  exited 0, names this exact commit, and the tree has no tracked change. On
  DESKTOP-19818, verify and preflight together outlived a 600-second timeout.
- `pr list` writes threads as `4 open of 5`. `4/5` was read as four of five
  resolved, when four were still open.

### Fixed

- `pr threads` keeps the replies in a thread, not only the first comment, and
  names who spoke last (`replies`, `lastAuthor`, `lastAt`). Seeing only the
  first comment, a sync drafted an answer the author had already posted, and
  missed that a reviewer had made the same request in a reply.
- `pr refresh` right after a push no longer reports `ci pass` from the few
  quick checks that have started. A job that ran on the previous head and has
  not reported on this one counts as pending.
- `pr list` shows a replaced pull request as `superseded by #k`. It writes
  `unread` instead of registration defaults for a record never read. It puts
  the `←` marker only on open pull requests.
- Preflight reports a script that could not start (exit 127, for example
  `pnpm` not on PATH) as the environment, not as failing tests. It still
  blocks.
- The note after preflight pass one counts the body-dependent checks that
  actually lacked the body. It used to say all eight judged nothing, while five
  had answered from the diff alone.
- Skills: `close` leaves the worktree before `--finish` removes it. `resume`
  fast-forwards `main` past untracked files. `pr-sync` reads a thread down to
  its last reply.

## [0.11.2] - 2026-10-23

### Fixed

- `slice verify` no longer goes red on what the previous run left in the verify
  worktree. A standalone verify leaves its slice staged on top of main; once the
  slice's branch existed and review had changed the same files, the next verify
  could not check the branch out, and the tree had to be cleaned by hand. On
  DESKTOP-19818 this blocked the push after a rebase.

## [0.11.1] - 2026-10-23

### Fixed

- Preflight under a slice graph no longer measures whatever is checked out.
  Standing on a branch that is none of the slices, it refuses and says so,
  naming the replaced pull request when the branch is one. A one-slice graph is
  inferred wherever preflight stands. After `slice join` on DESKTOP-19818, a
  plain `pdkit preflight` reported green about the branch of one of the
  replaced pull requests, two of the three commits.
- `--slice <i>` on a joined slice read the branch of the replaced pull request
  that carried the same index. A slice's branch no longer comes from a pull
  request it `supersedes`, or from one already superseded.
- `pdkit next` after `slices-approved` names `/pd:pr`, which materializes the
  slice's branch and runs preflight on it, instead of `/pd:preflight`, which
  had no branch to check yet.

## [0.11.0] - 2026-10-23

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then `pdkit doctor --gate-selftest`. Nothing to change in your config.
- `typecheck` in preflight and in `slice verify` now runs the repository's
  whole `pnpm typecheck`. `preflight.typecheck_scope: packages` restores the
  old per-package scripts.
- `slice set` can refuse a graph it used to store: more slices than the plan's
  hypothesis without `whyDeviates`, or an existing IPC channel split across
  slices.
- A new blocking preflight check, `merge-order`.
- Graphs already stored keep working. They have no `hypothesis` field, so
  `slices.md` shows "no plan, or no hypothesis in it" until the next `slice set`.

MINOR rather than PATCH because a cut and a body that used to pass can now be
refused.

DESKTOP-19818 went out as three pull requests cut by layer from one IPC
signature change. Each one built and verified green on its own. Merged alone,
any of them broke the image checker, and review rejected all three: main must
never carry a broken feature, so the change had to be one pull request with a
commit per layer. The plan had said one slice. Every change below closes one of the
ways that got through.

### Changed

- **`typecheck` is the whole repository's, in `slice verify` and in
  preflight.** Both ran only the touched packages' scripts. A type error lands
  in the package that consumes a change, so slice #2 (preload) passed
  `typecheck:preload` in both gates, and upstream CI's typecheck failed it in
  the renderer. `pnpm typecheck` on that branch fails the same way, and on the
  base it is green in 36 s. `preflight.typecheck_scope: packages` restores the
  old behaviour, and the result then says it was narrowed.
- **The plan's slice hypothesis binds the slicer.** `slice suggest` carries it,
  with the count and the reasoning, and `slice set` refuses more slices than
  the plan named unless the proposal gives `whyDeviates`. The reason is
  rendered into `slices.md` as `Plan said:`. Fewer slices than planned is a
  warning.
- **`pd-slicer` cuts by concern, not by layer.** Every slice must leave main
  working on its own. A contract change and all of its consumers are one
  slice; one concern across layers is one pull request with a commit per
  layer. The agent's restatement of maintainer rule 1 had dropped "(or at
  least per commit)".
- **Merge order is honest.** `slices.md` and `slice show` say "any order" for
  slices no stack connects, instead of printing their indexes with arrows.
  That line had gone into three PR bodies as "merge #19829 → #19830 → #19831".
- **`/pd:plan` and `pd-plan-critic` hold the same line.** A slice hypothesis
  that splits a contract change is a plan for a rejected PR. Splitting it
  takes expand/contract in the tasks, because no slicer can cut that out of a
  diff that replaced the old path.

### Added

- **`slice set` refuses an IPC channel split across slices** (`ipc-contract`).
  `lib/contracts.js` reads which channels a file's changed lines belong to,
  from `ipcHandle(` or `exposeInMainWorld(` to the parenthesis that closes it.
  This is the one dependency no build sees, because the channel is a string. On
  the real 19818 diff it finds `image-checker:check` and
  `image-files:getFilesystemLayers` in both main and preload, and nothing in
  the other files.
- **Multi-commit slices.** A slice's `commits` partition its files into an
  ordered list of `{subject, files}`. `slice materialize` makes one signed-off
  commit per group, and takes no `--subject`. `slice verify --slice <i>
  --commits` builds each intermediate commit and records it as `commitChecks`.
  That is information, not a gate, until upstream answers whether every commit
  has to build (podman-desktop#19798).
- **`pdkit slice join --issue <n> --slices <i,j,…>`.** Joins published slices
  into one, a commit per slice under the subject it was published with, and
  records which pull requests it replaces. A slice the join renumbers keeps its
  pull request and its branch: slices are now carried across a re-set by slug
  before index. Refuses a slice branch that review moved away from the working
  branch, and prints the `git checkout` that brings the change back.
- **A re-cut edge back to `sliced`** from `slices-approved`, `preflight-green`,
  `pr-open` and `review-in-progress`, with `--reason` required.
- **`pdkit pr supersede <old> --by <new> --body <f> [--confirm]`.** Closes a
  replaced pull request upstream with the comment that points at its successor,
  and records it. Without `--confirm` it prints what it would post. With
  `--confirm` it needs a reply token for the pull request being closed, which
  it verifies itself.
- **Preflight `merge-order`.** Fails a body that orders this issue's slices
  where the graph has no stack between them: `#A → #B`, "depends on #A",
  "after #A merges".
- **Multi-scope titles documented.** commitlint accepts
  `refactor(main,preload,renderer): …`, as upstream's own `chore(ci,test): …`
  shows. `knowledge/upstream-rules.md` says so, and `/pd:pr` uses it for a
  pull request with a commit per layer.

## [0.10.4] - 2026-10-22

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then `pdkit doctor --gate-selftest`. Nothing else changes.

### Changed

- **`/pd:exec` states the tree rule without the incident behind it.** The skill
  says that `pdkit task start` refuses any tree but the issue's own; the account
  of the issue that prompted the rule is left to this changelog.

## [0.10.3] - 2026-10-22

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then `pdkit doctor --gate-selftest`. `pdkit task start` now refuses to run
anywhere but the issue's own tree. An issue in the middle of `/pd:exec` in the
main checkout stops at its next task: create its tree with `pdkit worktree
create --issue <n> --branch <its branch>` after switching the main checkout
back to the base branch, or roll the phase back with `pdkit rollback <n>` and
run `/pd:exec` again.

### Changed

- **`/pd:exec` runs in the issue's own tree, and nowhere else.** It starts by
  creating `DESKTOP-<n>` with `pdkit worktree create --issue <n> --slug <slug>`
  and moving the session there with EnterWorktree, before the checkpoint.
  `pdkit task start` refuses any other tree, the main checkout included, and
  `/pd:exec` typed for an issue with no tree is told to create one. On
  DESKTOP-19818 exec ran in the main checkout and committed T1 on a branch it
  named itself.

- **`pdkit rollback` puts the repository back the way the phase found it.**
  A branch created during the phase is now deleted instead of left alone, and
  trees follow their branches: a tree the phase created is removed, one it
  removed is added back, and the main checkout returns to the branch it stood
  on. A task left running is stopped. Every present tip is kept under
  `refs/pdkit-backup/` first, and uncommitted work in any tree the rollback
  would move refuses it by name. Checkpoints now record the issue's trees and
  the main checkout's branch. A checkpoint taken before this release touches
  only the trees holding a branch it deletes.

### Fixed

- **`pdkit rollback` sees a branch named `DESKTOP-<n>` with nothing after it.**
  Only `DESKTOP-<n>/…` was matched, so on DESKTOP-19818 the branch exec had
  created by hand, with T1 on it, was missing from the dry run altogether.
- **A refused dry run no longer offers `--confirm`.** It says what to commit or
  stash, and exits non-zero.
- **Only the session that started a task is held to its receipt.** SubagentStop
  also fires for Claude Code's own agents, such as prompt suggestions, with an
  empty `agent_type`, and the gate took them for the implementer: on
  DESKTOP-19818 they were held for T2's receipt, then journalled as "T2
  accepted". They are now neither gated nor counted. `pdkit task start` records
  the session it ran in, and an agent from another session working in the same
  tree is counted without being filed under the task.

## [0.10.2] - 2026-10-22

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then `pdkit doctor --gate-selftest`. An issue whose tasks were implemented on
0.10.1 or earlier was implemented without `maintainer-rules.md`: roll its exec
phase back with `pdkit rollback <n>` and run `/pd:exec` again.

### Fixed

- **Agents now find `maintainer-rules.md` and the other knowledge files.** Every
  agent and skill named them as `knowledge/<file>.md`, a path relative to the
  plugin, while subagents run in the podman-desktop checkout. On DESKTOP-19818
  `pd-implementer` found nothing there and wrote two tasks without the
  maintainer's rules; the plan critic only reached the file by searching the
  home directory. The references are now `${CLAUDE_PLUGIN_ROOT}/knowledge/…`,
  which Claude Code substitutes when it loads the agent, and a test fails on any
  reference without the prefix.
- **The same for templates, skills and agents named in each other's text.**
  `pd-review-synth` reads its verdict table from `skills/review-pr/SKILL.md`,
  `pd-slicer` follows `skills/slice/SKILL.md`, `pd-archaeologist` fills
  `templates/archaeology.md`, and `/pd:plan` and `/pd:triage` fill
  `templates/plan.md` and `templates/issue.md`. They are all reached from
  `${CLAUDE_PLUGIN_ROOT}` now, and the test covers `knowledge/`, `templates/`,
  `skills/` and `agents/`.
- **`/pd:close` and `/pd:knowledge` say where an approved entry goes.** The
  installed copy is replaced on every update, so an entry is a commit to the
  plugin's repository, not an edit under `${CLAUDE_PLUGIN_ROOT}`.
- **An implementer that cannot read the rules stops.** `pd-implementer` reports
  the path it tried instead of carrying on, and `/pd:exec` does not commit a
  task whose worker said it could not read a file it was told to read.

## [0.10.1] - 2026-10-22

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing changes in what you do. Only the dry run of `pdkit rollback` on
Windows looks different.

### Fixed

- **`pdkit rollback` names artefacts with forward slashes on Windows too.**
  The dry run listed `amendments\A3.md` there. The restore itself was right,
  since both sides of the comparison came from the same function. CI's
  Windows job caught it on 0.10.0, along with a test that expected a POSIX
  path from `issue draft-blocker`.

## [0.10.0] - 2026-10-22

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing to change in your config.
- `/pd:exec`, `/pd:slice`, `/pd:pr-sync` and `/pd:resume` now start with
  `pdkit checkpoint`. Checkpoints live under `$PDKIT_HOME/checkpoints/`, and
  nothing existing moves.
- `pdkit amendment approve` refuses an amendment that leaves a requirement
  with no task, where it used to accept it.
- A `pdkit review render` values file needs `counts`, and `shouldFix` is
  ignored.

MINOR rather than PATCH because an approval that used to pass can now be
refused, and every changing phase gained a first step.

### Added

- **An issue can wait on another: `pdkit issue block`, `unblock`, `blocks` and
  `draft-blocker`.** A reviewer asks for "a PR before this one". When that
  earlier change touches files this issue's slices already own, one issue
  cannot hold both, because a slice is the diff restricted to its files.
  DESKTOP-18833 found that out after a scenario the plugin never had.
  - `draft-blocker` writes the upstream issue draft into `blockers/`. Opening
    it stays yours: `gh issue create` is denied at the hook.
  - `block` records the wait in the journal, so it outlives any state, the
    same way deferrals do.
  - `next`, `state` and `pr list` say what the issue waits on, and how the
    wait ends: `unblock`, then `/pd:resume`.
  - `blocks --check` reads each blocker's state from GitHub and lifts nothing,
    because closed is not always merged.
- **`/pd:pr-sync` has a sixth outcome, `block`, and no invented ones.** When a
  reviewer wants something landed first, the session compares that change's
  files with the slices before offering anything:
  - no file in common: a new slice of this issue, through an amendment;
  - a file in common: `block`. It drafts the upstream issue, records the wait
    once the person has opened it, and hands over the exact `/pd:triage`
    message for a new session, with the existing branch named as prior work.

  The rows that wait are marked `blocked by`, and the rest of the round moves.
  Every option shown to the person now names the pdkit command that carries
  it out. One with no command behind it is marked as unsupported and never
  recommended. A refusal from `amendment approve`, `slice set` or `task start`
  goes back to the person. It is never routed around by deleting task headings
  or dropping files. `/pd:resume` checks what the issue waits on before
  rebasing, and `/pd:exec`, `/pd:slice` and `pd-slicer` say the same about
  refusals.
- **`pdkit checkpoint` and `pdkit rollback`: a phase can be undone by
  command.** `/pd:exec`, `/pd:slice`, `/pd:pr-sync` and `/pd:resume` take a
  checkpoint first. It copies the issue's artefacts and records its state and
  `DESKTOP-<n>/…` branch heads.
  - `rollback` shows what would come back and what stays, then with
    `--confirm` restores all three. The present branch tips are kept under
    `refs/pdkit-backup/`, and the present artefacts are archived, never
    deleted.
  - It is refused when the phase moved the issue to another state. The state
    record is restored through `lib/state.js`, which is still its only writer,
    and a transition is not undone by rewriting.
  - Branches created during the phase, anything published, and the journal
    stay.

  On DESKTOP-18833 the only way back from an unsupported scenario was the
  model's memory of what it had changed.
- **A refused `slice set` says where to go, not only that nothing was
  stored.** A file in two slices points to a separate issue and
  `issue block`. A requirement no slice carries points to an amendment. Both
  say not to edit the proposal until it passes.
- **`knowledge/maintainer-rules.md`: the rules upstream's review agent applies
  to every pull request.** podman-desktop/podman-desktop#19798 adds a
  `review-podman-desktop` skill built from about 1200 of a maintainer's review
  comments. Its rule set (tests, Svelte 5, TypeScript, DI, imports, PR hygiene)
  and its calibration of what actually blocks are copied verbatim, pinned to
  `43ab21a3`. That pull request was still open at the time.
  - `pd-implementer` reads the sections for the files it owns before it writes
    anything.
  - `pd-plan-critic` checks a plan against the rules a plan can break.
  - `pd-slicer` cuts the way section 1 asks: one concern per PR, prerequisite
    refactors first, pure moves, and test fixes apart from the implementation.

- **`/pd:review-pr` reviews by the same rules as upstream's review agent, and
  keeps its own judgement.** The four axes apply `maintainer-rules.md` and
  label every finding `issue:`, `nit:` or `question:` with the section it
  rests on. They no longer see the threads already on the pull request. An
  axis that has read what someone else said ends up echoing it or arguing with
  it. `pd-review-synth` gets the threads after the judgement and marks a
  finding a reviewer already raised as `(already raised by @login)`. It does
  not drop that finding, and it does not import threads the axes did not
  reproduce. The synthesis applies the maintainer's calibration, and the
  verdict now follows mechanically from the findings.

- **A `maintainer-rules` preflight check warns on the greppable part of those
  rules.** It looks only at added lines, and each pattern only in the files its
  rule is about:
  - in unit specs: `vi.spyOn`, `Object.defineProperty(window)`,
    `clearAllMocks`, `afterEach`;
  - in package sources: `as unknown as`, `eslint-disable`, synchronous
    fs/exec calls, `../` imports, built-ins without `node:`;
  - in `packages/main`: `export function`;
  - in Svelte: `<style>` and `$:`;
  - a hardcoded "Podman Desktop", a hex colour in the colour registry, and a
    copyright year other than this one.

  Each hit names its section. It never blocks: a grep cannot see context, and
  the point is that the implementer hears it before the maintainer does.

- **`/pd:pr-sync` finds what the maintainer will say before they say it.**
  Step 1 runs `preflight --only maintainer-rules` over the whole pull request,
  not only the last round, because upstream's review agent reads all of it.
  On the first round of an adopted issue it also runs a self-review: the
  `/pd:review-pr` axes on the local, rebased diff. That work never passed a
  plan critic or a slicer. The findings join the step 4 table as `self (§n)`
  rows, decided by the person like any other row. They get their own commit
  and no reply. A section 1 finding is proposed as `defer`, because splitting
  an open pull request is a decision, not a fix. A `maintainer-rules` hit at
  step 8 that was not in the table goes back to step 4. The rendered
  `reviews/<k>.md` marks the self-review as done.

### Changed

- **`/pd:resume` resolves a mechanical conflict without tidying around it.**
  No reordered imports and no reformatting beyond the conflict. Either one
  reaches the pull request as a change its title does not explain.
- **The review report has a `Counts` line and no `Should fix before merge`
  section.** With `issue:` / `nit:` / `question:` labels, every finding
  already has a section, and "should fix" was a fourth label nobody could
  define. Values files that still pass `shouldFix` are ignored. Values files
  that do not pass `counts` fail to render.
- **`knowledge/upstream-rules.md` gains two maintainer-review rules.** A new
  file's license header carries the current year only. Existing tests and the
  implementation they test are not changed in the same PR.
- **The `conventional-commits` note on a missing scope now says the
  maintainer's review asks for one.** commitlint still does not require it, so
  the check still passes.

### Fixed

- **`pdkit amendment approve` refuses an amendment that leaves a requirement
  with no task.** On DESKTOP-18833, A3 added R18 and R19. It lost its task
  headings to get past the file-ownership refusal and was then approved, with
  nothing behind the two requirements. `slice set` found the hole hours later.
  Approval now measures against `plan.md` the requirements the amendment adds,
  and the ones it orphans by withdrawing a task. If any is satisfied by no live
  task, the amendment stays proposed. A requirement that was already uncovered
  is not counted, since it is not this amendment's doing.

## [0.9.6] - 2026-10-21

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing changes in what you do. If `pdkit pr diff` listed files outside the
slice that the pull request never touched, run it again.

### Fixed

- **`pdkit pr diff` no longer counts upstream's files as outside the slice.**
  The "outside slice #k after the push" list was measured from the local
  `main`. On DESKTOP-18833 that branch was 43 commits behind, so the list named
  more than two hundred files that upstream had touched, none of them carried
  by the pull request. That list is shown right before the push question in
  `/pd:pr-sync`. The base now goes through the same resolver as preflight. A
  stacked pull request still measures from its slice branch.

## [0.9.5] - 2026-10-21

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

After a `/pd:resume`, continue with `/pd:pr-sync <pr#>` in a new session. That
is where the rebased branch is pushed now. If `main` is checked out somewhere
with uncommitted changes, `/pd:resume` leaves it alone and says so.

### Changed

- **`/pd:resume` no longer pushes. It hands the rebased branch to
  `/pd:pr-sync`, as the specification always said.** Its step 5 told the model
  to run `state --to preflight-green`, `gate open` and
  `git push --force-with-lease` itself. That step was not in the specification
  and skipped `pdkit pr diff`. On a pull request that was already open, it also
  stopped at the body-dependent preflight checks, which is what happened on
  DESKTOP-18833. The push now happens in `/pd:pr-sync` step 9, through
  `pdkit publish --pr`. The specification's rule that `--force-with-lease` is
  permitted in one place has moved to the `pr-sync` section, which is where
  that push happens. `docs/workflows.md` §8 now gives the same route as the
  specification: `resume` → `pr-sync`.
- **`/pd:resume` brings the local `main` up to date.** The specification's step
  1 says to fetch upstream and update `main`, and only the fetch was being
  done. `main` is fast-forwarded to `upstream/main`. Where `main` is checked out
  nowhere, this goes through `git fetch . upstream/main:main`. Where it is
  checked out in a clean tree, it goes through `git -C <tree> merge --ff-only`.
  A dirty tree, or a `main` with commits of its own, is skipped and reported.

## [0.9.4] - 2026-10-21

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing changes in what you do. If preflight reported `slice-standalone` as
stale right after a rebase and re-verifying did not clear it, run
`pdkit slice verify` and `pdkit preflight` once more. You no longer need to
fast-forward the local `main` first.

### Fixed

- **A local `main` that has fallen behind upstream no longer makes a slice
  verification stale.** `pdkit slice verify`, `materialize`, `cascade`, `slice
  facts` and `pdkit drift` diffed against the local `main`, while preflight
  diffed against `upstream/main`. Once a branch was rebased onto upstream and
  upstream had touched the slice's files, the two digests never matched, and
  `slice-standalone` stayed red however many times the slice was re-verified.
  The only way out was fast-forwarding `main` by hand in another checkout.
  Every one of them now resolves the base the way preflight does. A stacked
  slice still bases on its parent's local branch. Drift no longer reports
  commits that the branch already contains. Found on DESKTOP-18833.

## [0.9.3] - 2026-10-21

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing changes in what you do. If a `/pd:resume` stopped at step 1 asking you
to run `/pd:sync`, run `/pd:resume` again in a new session: its drift report
was measured against whatever `upstream/main` was last fetched.

### Fixed

- **`/pd:resume` fetches instead of calling `/pd:sync`.** Step 1 was a bare
  `/pd:sync`, which the model tried to invoke through the Skill tool. That
  command is reserved for the person, so the call was refused, nothing was
  fetched, and `pdkit drift` — which reads the local `upstream/main` and
  fetches nothing itself — measured against a stale ref. The step now runs
  `git fetch upstream --prune` and `git fetch origin --prune` directly.

## [0.9.2] - 2026-10-21

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing changes in what you do. A body that preflight used to refuse now
passes; nothing that passed before is refused.

### Fixed

- **A ticked test checkbox no longer fails `pr-body-template`.** The check
  matched the template's `- [ ] Tests are covering the bug fix or the new
  feature` verbatim, so `- [x]` read as the line missing and only an
  unfinished body passed — the body preflight saw and the body published
  differed. Checkboxes are now compared unticked; a body without the line
  still fails.
- **The two preflight passes count in either order.** Running
  `--body-only --body <file>` first and the full pass second left `pdkit
  publish` refusing with "has only ever run without the pull request body":
  the full pass skips the body-dependent checks for want of a body, and those
  skips replaced the verdicts the body pass had recorded. A skip without the
  body no longer replaces a result that had it.

## [0.9.1] - 2026-10-21

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing changes in what you do. The new line appears only when the model the
session is on and the model the phase is routed to differ.

### Added

- **A reminder when the session is on another model than the phase.** On any
  `/pd:<skill>`, the prompt hook compares the skill's `model:` with the model
  the session is on and, when they differ, shows you one line — "/pd:exec runs
  on sonnet, and this session is on opus — type /model sonnet now". It is shown
  to you (as `systemMessage`), not to the model, because only you can type
  `/model`. Hooks are not given the model, so it is read from the transcript:
  the last answer or the last `/model`, and right after `/clear` — when the
  transcript is new and the model has carried over — from the previous
  transcript of the same `claude` process (`CLAUDE_PID`). With nothing to read
  it falls back to the fork's default and says so; with no default either it
  stays quiet. Haiku skills are skipped.

## [0.9.0] - 2026-10-21

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing to change in your config. `/pd:pr-sync` now stops once more than it
did — after reading the review, before any code changes — and runs on Opus:
`/model opus` and `/effort high` in the session you start it in.

MINOR rather than PATCH because a phase gained a stop it did not have.

### Changed

- **`/pd:pr-sync` asks before it changes code.** After reading the review it
  shows one table — every open item, the decision, how, and the files it would
  touch — and waits. Rows where the reviewer offered alternatives, where a fix
  would touch or create a file outside the slice, or where the plan changes are
  marked ⚠ and left to you. Only then do the resolvers run, each given its
  approved row, and a resolver that finds it needs another file or approach
  stops and reports instead of choosing. On #19750 the session chose, on its
  own, to move the fix into two new files outside the slice, and the first sign
  of it was the push.
- **The push in `/pd:pr-sync` is asked about with the diff on screen.**
- **`/pd:pr-sync` runs on Opus again, at `effort: high`.** 0.5.0 moved it to
  Sonnet on the grounds that a machine checks its verdict. A machine checks
  that a fix compiles and passes; it does not check which of a reviewer's
  alternatives to take, or whether a reply answers what was asked. The
  resolvers stay on Sonnet: they carry out a decision already approved.

### Added

- **`pdkit pr diff <k> [--stat]`** — what a push would change on an open pull
  request: its head as GitHub has it against the local branch, ahead and behind
  (a rewrite is said to be one), and every file the pull request would then
  carry outside its slice. The head is fetched from the fork when missing.
- **`pdkit pr threads` maps the files a review body cites.** Every
  `path:line` in a review or comment comes back under `cites`, with its slice
  or **unmapped**, and such an item counts as unmapped like a thread on that
  file. A review that never opened a thread used to map to nothing at all.

### Fixed

- On Windows every path git printed (`C:/Users/…`) is now in the platform's
  form (`C:\Users\…`), so a refusal no longer names the issue's tree one way
  and the current tree the other. CI is green on all three platforms again,
  for the first time since 0.6.0.

## [0.8.0] - 2026-10-20

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

If the fork's own checkout stands on a `DESKTOP-<n>/…` branch, move the branch
out before working on that issue:

```
git -C <fork> switch main
pdkit worktree create --issue <n> --branch DESKTOP-<n>/<branch>
```

Every command that takes the issue number prints exactly these lines when it
refuses, so there is nothing to look up.

MINOR rather than PATCH because commands that used to run in the main checkout
on an issue's branch now refuse there.

### Changed

- **The main checkout is nobody's tree.** It is the template worktrees are made
  from and stays on the base branch. An issue branch found there is reported as
  held by the main checkout, and the commands that are held to an issue's tree
  — `preflight`, `audit`, `validate`, `e2e stability`, `slice suggest|set|
  materialize|cascade` — refuse with one command to paste: switch the checkout
  back, create the worktree on that branch, rerun the command there.
  `pdkit editor` and `pdkit open tree` say the same.
- **The prompt hook moves the session instead of pointing.** A `/pd:` command
  typed outside the issue's tree now tells Claude to call `EnterWorktree` with
  the issue's tree before anything else, and lists the commands that create the
  tree first when it does not exist, to be shown to you before they run. A
  hook cannot change a session's directory, and that directory is where
  subagents work: started in the main checkout, `pr-sync`'s thread resolvers
  committed there. After `EnterWorktree`, subagents started afterwards work in
  the issue's tree — checked by hand with a general-purpose agent and
  `pd-scout`.
- **SessionStart in the main checkout on an issue branch** gives the same
  instruction instead of the issue's summary, which used to call the checkout
  the issue's tree.

### Fixed

- An issue branch held by the main checkout was reported as "checked out
  nowhere", and the `worktree create` offered for it failed with git's
  "already checked out".
- On DESKTOP-18915 `slice materialize`, run from the main checkout, left the
  pull request's branch there, and the next session's `pr-sync` committed the
  review fixes beside the issue's worktree. The branch name made the checkout
  look like the issue's tree, so no guard fired.

## [0.7.0] - 2026-10-20

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

A `validation.app.binary` or `validation.app.args` kept in `.pdkit.yaml` moves
to `$PDKIT_HOME/config.yaml`; a relative `PODMAN_DESKTOP_BINARY` becomes
absolute. `pdkit doctor` names either.

MINOR rather than PATCH because a value that used to be read stops being read:
only for those two keys, and only where they lived in `.pdkit.yaml`.

### Security

`validation.app.binary` is held to the rules 0.6.1 set for `editor.path`.
Validation runs the tree's own code by design, so a repository choosing the
binary gains less than it did choosing the IDE — but the binary could live
anywhere, and `validation.app.args` reached Electron, where
`--remote-debugging-address=0.0.0.0` hands the debug port to the network.

- `validation.app.binary` and `validation.app.args` are read from
  `$PDKIT_HOME/config.yaml` only. A `.pdkit.yaml` that sets either, or that
  moves `state.root` to a config of its own, makes `validate launch` refuse
  before anything is built, and `doctor` says so.
- The configured binary and `PODMAN_DESKTOP_BINARY` must be absolute paths —
  the launch runs from the working tree, where Windows looks for a bare name
  first — an `.exe` on Windows, and not writable by every user.
- The checks are shared with `pdkit editor`: `checkedProgram` in
  `lib/reveal.js`, and `trustedValue` in `lib/config.js` for which layers a
  key that names a program is read from.

## [0.6.1] - 2026-10-20

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Nothing changes in what you do. To use `/pd:editor`, set `editor.path` in
`$PDKIT_HOME/config.yaml` to the absolute path of your IDE — `pdkit editor`
prints the lines for your platform when it is unset.

### Added

- **`pdkit editor [<issue>]` and `/pd:editor`** open the issue's worktree in the
  IDE set as `editor.path` — a `.app` on macOS, an `.exe` on Windows, a launcher
  on Linux, always by absolute path. Without a number, the issue of the branch
  the tree is on. `editor.path` ships empty; unset, the command exits 1 and
  prints the config file and the lines to add for the platform it runs on.
- **`pdkit open home|issue|tree [<issue>]` and `/pd:open`** open `$PDKIT_HOME`,
  `issues/<n>` in it, or the issue's worktree in the file manager: `open` on
  macOS, `explorer.exe` on Windows, `xdg-open` on Linux. Exits 1 when nothing
  opened — headless Linux included — and prints the path either way.

### Security

Both commands start programs, and are built so that nothing a repository
contains gets to choose which:

- `editor.path` is read from `$PDKIT_HOME/config.yaml` only. A `.pdkit.yaml`
  that sets it, or that moves `state.root`, is refused with an explanation.
- On macOS, `open` on an application-bundle directory runs it — `open -a Finder`
  too, both checked by hand. A directory is canonicalised and refused if it is
  a bundle, by name or by `Contents/Info.plist`.
- Absolute paths only, for the IDE and for every platform tool: Explorer by
  `%SystemRoot%`, `/usr/bin/open`, `xdg-open` from absolute `PATH` entries
  only. Started without a shell, from the home directory. No `.cmd` or `.bat`
  (cmd.exe re-parses arguments, CVE-2024-27980), no network paths on Windows
  (an NTLM hash sent to the host), no IDE writable by every user.
- An issue number is digits only: `12abc` used to read as 12.
- Output is stripped of control characters, ANSI escapes and bidi overrides,
  and capped; git's own wording, which quotes branch names, is not passed on.
- `/pd:editor` and `/pd:open` never splice their arguments into a shell: they
  are matched against fixed shapes, then one fixed command runs, and the skill
  reads its output as data.

## [0.6.0] - 2026-10-19

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then **`pdkit doctor --gate-selftest`**, once: this release registers a new
hook (`UserPromptSubmit`) in the manifest.

What changes in what you do:

- **Commands given an issue number refuse to run in another issue's tree.**
  `preflight`, `slice suggest|set|materialize|cascade`, `audit`,
  `validate launch|run|codify|attach --run` and `e2e stability` used to run on
  whatever tree the shell was in; now they stop before anything runs and print
  `cd <tree> && pdkit …`. A main checkout left on another issue's branch is the
  usual cause. `main`, or any branch that names no issue, still goes through.
- **`pdkit amendment approve` exits non-zero** when the amendment did not reach
  the record or plan.md, and names what is missing; `pdkit amendment sync`
  finishes it. An amendment whose `Requirements affected` table cannot be
  applied is refused and stays `proposed`.
- **Approving an amendment edits plan.md and `tasks/`.** Do not write an
  amendment's tasks by hand; approve renders them and withdraws the ones they
  replace.

### Fixed

- `agent-done` is no longer filed under the issue of whatever branch the tree
  happens to stand on. Without an active task, when another issue in progress
  was moved after the branch's one, the run is recorded with no issue and the
  reason in its detail (`not filed under 18967: the tree is on …, and 18915
  moved since`). On DESKTOP-18915 every subagent of an afternoon in a main
  checkout left on 18967's branch was counted for 18967, and `pdkit cost`,
  which attributes calls to the nearest journal entry, moved that work's cost
  there too. Entries already written stay as they are: the journal is
  append-only. The test is `state.movedSince`, shared with the SessionStart
  summary.
- The SessionStart summary no longer presents the branch of the tree as what the
  session is for. When another issue in progress was moved after the tree's one
  (state.json `updatedAt`), it says so — the tree's path and branch, and each of
  those issues with where its work is, by the same resolver commands are held to
  — and names no `run` command, model, budget or journal. Every DESKTOP-18915
  session after plan-approved opened in a main checkout left on 18967's branch,
  was told `run: /pd:pr-status`, and took `/pd:preflight 18915` for a typo.
  With a task running, a branch that names another issue than the task's is
  printed too, and the command is withheld the same way. Issues moved before
  the tree's one are not listed.
- Commands given an issue number hold to that issue's tree instead of whichever
  tree the shell is in. One resolver, `forIssue` in lib/worktree.js, finds the
  issue's work in order of trust — a registered worktree, then a local
  `DESKTOP-<n>/…` branch checked out nowhere, then the cwd — and a tree that
  belongs to another issue is refused before anything runs, with the command to
  run instead (`cd <tree> && pdkit …`). On DESKTOP-18915 the main checkout stood
  on 18967's branch: `slice suggest` handed the slicer 18967's diff as 18915's,
  and `preflight 18915` ran tests, lint and typecheck on 18967's tree before
  branch-name noticed. Held: `preflight`, `slice suggest|set|materialize|cascade`,
  `audit`, `validate launch|run|codify|attach --run`, `e2e stability`. A tree
  where nothing names the issue and the branch names no issue either — `main`,
  the start of the work — still goes through.
- `pdkit slice suggest|set` take `--ref <branch>` to read a diff without
  checking it out, and `--worktree <path|name>` to read another tree. A `--ref`
  that is another issue's branch is refused, here and in `pdkit audit`.
- `slice suggest --json` reports `branch` and `tree` beside `refName`, and the
  stored graph keeps `source.branch`. `refName: "HEAD"` alone gave the slicer
  nothing to compare with the issue number.
- `pdkit drift` finds an issue's local branch through the same helper, so only
  branches matching `DESKTOP-<n>/[<i>-]<slug>` count, the unsliced one first.
- An approved amendment now reaches the tasks, not only the requirements. The
  `### T<k>` blocks under `Slices affected` are read by the parser plan.md goes
  through, and approve renders `tasks/T<k>.md` from them, adds the blocks to
  plan.md's `## Tasks` and re-runs `task sync`. `### T5 (replaces T2 and T3):`
  marks T2 and T3 withdrawn — in their files (`- Status: withdrawn by A1
  (replaced by T5)`) and in the record — and drops their Owns, so a file is never
  claimed twice. On DESKTOP-18915 T5 and T6 were written by hand in the execution
  session and T2–T4 stayed live: the audit asked for their receipts and
  `owns.T2` kept a file A1 says nobody touches. A task heading that does not
  parse, a task reusing a live ID, or one claiming a file a live task owns keeps
  the amendment `proposed`. An existing task file is never overwritten.
- A withdrawn task is refused by the pre-write hook (for every file, including
  the ones it used to own), by `pdkit task start` and by `pdkit receipt write`,
  each naming the amendment and what replaced it. `pdkit audit` lists it as
  withdrawn with its amendment and does not count its missing receipt; a file
  only a withdrawn task owned counts as changed outside every task's ownership.
- `plan check` and `parsePlan` read `### T<k> (replaces …): title` headings,
  and leave a replaced task out of the checks. On 18915 the hand-copied T5 and
  T6 were invisible and plan check reported R7 as having no task.
- `pdkit amendment approve` applies the amendment to the plan, not only to the
  word in its own header. The `Requirements affected` table is parsed (several
  R-IDs to a cell; `added | withdrawn | unchanged | superseded by R<k> |
  replaced by R<k>`, anything else refused with its line) and applied to the
  frozen requirement set — the one exception to the freeze, reachable only
  through an approved amendment on disk and journalled as
  `requirements-amended` with the set before and after. plan.md's
  `- Requirements:` line is rewritten to the live set. On DESKTOP-18915 A1 was
  approved and both had to be mended by hand. The table is checked before the
  status is written, so an unapplicable amendment stays `proposed`.

### Added

- `pdkit amendment sync <A> --issue <n>` finishes an approved amendment that did
  not reach the record or plan.md (approve now says which, and exits non-zero).
  Nothing is applied twice; a record already mended by hand is recognised and
  marked as applied.
- `templates/plan-amendment.md` renders any number of requirement rows from a
  `rows` array in the values file. The one-row `rid`/`change`/`detail` keys
  still work.
- A `UserPromptSubmit` hook, `pdkit hook prompt-submit`. On `/pd:<skill> <n>`
  typed in a tree that is another issue's, it adds to the context where issue
  `<n>`'s work is — its worktree, or its branch checked out nowhere — beside
  this tree's path and branch, and that the number is not a typo. The number
  is read as an issue or a pull request by the skill's `argument-hint`; a pull
  request is followed to its issue through prs.json, and one not registered
  (`/pd:review-pr`) is left alone. It never blocks and writes nothing; any
  other prompt returns before git or `$PDKIT_HOME` is touched. SessionStart
  fires on `/clear`, before the prompt, so this is the first point at which the
  issue a session is for is known. The lookup of a pull request's issue moved
  from lib/cli.js to `pr.issueOf`, shared by `pdkit pr` and the hook.

## [0.5.2] - 2026-10-18

### Added

- `pdkit init` writes `"model"` into the fork's `.claude/settings.local.json`,
  so a fresh `claude` in the fork starts on the model most orchestrating skills
  declare — `sonnet` today, counted from their `model:` frontmatter rather than
  set anywhere new. The session model survives `/clear`, so this is the default
  every phase falls back to once a skill's one-turn `model:` lapses, and a
  review round started the next morning no longer goes to opus unasked. Only
  the local file is touched — `.claude/settings.json` is podman-desktop's own
  and tracked; other keys are merged, not overwritten; a `model` already there
  is kept unless `--force`; invalid JSON is refused, not replaced.
  `effortLevel` is not written: nothing confirms it is read at project level.
- `pdkit doctor` checks `settings:model` (optional): the fork's written model
  against the frontmatter count. A mismatch or a missing key warns, with the
  command that fixes it.

### Changed

- The audit skill runs on sonnet instead of opus. Since 815fa8a the phase's
  main thread judges nothing: it runs `pdkit audit`, dispatches pd-auditor,
  reads the short form, writes audit.md and moves the state. The verdict is
  pd-auditor's, made in its own context on its own `model: opus`. The session
  model survives `/clear`, so audit was the one opus island in the sonnet tail,
  and a forgotten switch after it carried opus into slice, pr and every
  pr-sync round. The cycle now has a single model switch, after plan-review.

## [0.5.1] - 2026-10-18

### Changed

- `pdkit next` prints `/model <model>` above the skill command, and the
  SessionStart summary adds a `model` line before `run`. A skill's `model:`
  frontmatter holds only until its turn ends — any user message ends it, a
  background subagent's hand-back included — so exec, validate, slice, pr and
  pr-sync drifted back to the session's model mid-phase. The model is read from
  that same frontmatter, not set anywhere new; the line is advice, and nothing
  checks that the session follows it.

## [0.5.0] - 2026-10-17

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then **`pdkit doctor --gate-selftest`**, once. This release changes the hooks
(the receipt gate moves from `TaskCompleted` to `SubagentStop`) and the gate
itself (it now stands aside outside podman-desktop, and sees a subcommand behind
`git -C` / `gh -R`). The gate is registered by the manifest and executed by the
host, so an upgrade that broke that wiring leaves every test green and the
plugin gating nothing. After that, run any subagent and check that
`pdkit journal --event agent-done` prints a line.

**The cycle is now walked in several sessions, not one, and that is the point
of this release, not a regression in convenience.** Every phase ends by asking
you to close the session and open a new one for the next phase: one per slice
through `preflight` and `pr`, one per review round. `pdkit next <n>` prints what
to type in the new session, and the `SessionStart` summary tells it where the
issue stands. The reason is in the measurement behind this release
(`specs/2026-10-16-token-cost-analysis.md`): Claude Code re-reads the whole
context on every call, so a session costs the square of its length. On the
dearest cycle measured, **82 % of the cost was cache reads: re-reading context
the session had already accumulated**, not prompts, tools or model output. The
most expensive phases were `pr` and `pr-sync` (33–60 % of a cycle), only because
they came last in a long session. Nothing a phase needs is lost at the boundary:
`issue.md`, `plan.md`, `tasks/`, `receipts/` and the journal were always on disk,
and the next session reads them from there. No state, transition or gate
condition changed to make this work.

Also changed in what you do:

- **`/pd:pr` step 8 is `pdkit publish`**, one command in place of four. The four
  still work alone, for finishing a publication that stopped partway.
- **`pdkit issue fetch` prints the newest 15 comments**, plus a count of the
  rest. `--full` prints all of them. The body is still printed whole.
- **`pdkit cost`** and **`pdkit next`** are new.
- **The gate no longer refuses `git push` in other repositories.** This widens
  what it allows, as described under Changed. Deny rules still hold everywhere.

Nothing in `$PDKIT_HOME` has to be moved or edited, and an issue in flight is
unaffected. The state machine, the journal, the configuration loader and the
attempts record are byte-for-byte those of 0.4.0. The two new configuration keys
(`budget.turns`, `triage.fetch_comments`) come from the shipped defaults when
your `config.yaml` lacks them. `pdkit cost --snapshot` writes into a new
`cost/` directory and touches nothing else.

### Measured cost: before and after

`pdkit cost --compare 2026-10-16`, run on the release day:

```
route standard            before        after      delta
  per task                 13.3 M            —
  per changed line          160 k            —
  per merged PR             150 M            —
  avg context               274 k            —
  sessions per issue         1.50            —
  opus share                 62 %            —
  agent runs per task        1.40            —

  unattributed share         12 %         12 %
```

**There is no "after" yet.** No issue has started since the baseline snapshot,
so the analysis's projection (a cycle 6–9 times cheaper, `avg context` below
150 k) is neither confirmed nor refuted by this release. It is an expectation,
not a result. The first issue that goes through 0.5.0 will provide the after
figures, and they will be added here whatever they show.

### Added

- **`pdkit publish`: `/pd:pr` step 8 as one command.** The journal held 152
  push refusals against 22 open pull requests — about seven per real push — and
  the gate was right every time: what failed was running four commands in the
  right order. `pdkit publish --issue <n> --branch <b> --title <t> --body <file>
  [--slice <i>] [--base <b>]` runs `state --to preflight-green`, `gate open`,
  `git push` and `pr create` in that order and stops at the first refusal.
  - Nothing about consent moves. It asks nothing; step 6 — the person reading
    the body and the branch — comes before it, as before. preflight-green is
    reached by the same transition, from what preflight wrote. One token covers
    the push and the pull request, once each. There is no flag that skips,
    forces or extends anything.
  - It spends the push half of the token itself, before pushing, as the hook
    does: the push is started from Node, so the hook never sees it.
  - A stacked slice's base is taken from the graph and checked upstream
    **before** the push, so a base the fork-to-upstream pull request cannot use
    is refused with nothing public.
  - Stopping between the push and the pull request is said in so many words:
    the branch is public, the token has its pull-request half left until
    when, and the `pdkit pr create` to finish with.
  - Run again after a failed push, with the issue already `preflight-green`,
    it re-reads the preflight record for the commit now checked out instead of
    setting the state twice; a commit preflight never saw is refused.
  - `--pr <k>` publishes to an open pull request (`/pd:pr-sync` step 8):
    `push --force-with-lease`, then back to `pr-open`.
  - The four commands still work alone, for whoever is standing in the middle
    of a publication that stopped partway. `pdkit doctor --gate-selftest` now
    also checks that the hook lets `pdkit publish` through.

- **`pdkit cost`: what an issue cost in tokens, against how much work it was.**
  Reads Claude Code's transcripts (`~/.claude/projects/<slug>/`, or
  `--transcripts`), attributes each API call to the issue of the nearest earlier
  journal entry within six hours, splits it by phase at the state transitions,
  and divides by tasks, slices, requirements, changed lines, merged pull
  requests and agent runs. Issues are grouped by `route` and never compared
  across routes. The scale is cost units (input + 0.1 cache-read + 1.25
  cache-write + 5 output, x5 on Opus: list-price ratios, not dollars). Dollars
  are printed beside them for orientation only.
  `--issue <n>`, `--since <date>`, `--json`; `--snapshot` writes
  `$PDKIT_HOME/cost/<date>.json`, and `--compare <date>` puts that snapshot
  beside the issues journalled since. Like `pdkit stats`, it recommends
  nothing.
  - The unattributed share is always printed, as are the caveats on
    attribution, on changed lines (lockfiles and generated output count), and
    on comparing routes.
  - **One call is counted once.** Claude Code writes one response as one line
    per content block, each carrying the same `message.usage`; summing lines
    counted most calls two or three times. Calls are keyed by `message.id`, and
    the number of repeated lines dropped is printed. On four months of real
    transcripts this halved the parent-session figures of the first, line-summing
    analysis.
  - **Subagents are counted.** Their calls are in
    `<session>/subagents/agent-<id>.jsonl`, not in the session file, and were
    missing from the first analysis. They are read, kept apart by file rather
    than by `isSidechain`, and give an agent-run count that does not depend on
    the `agent-done` journal entry. The journal count is printed beside it.
  - Missing transcripts are a `skip` with the reason, not a row of zeros.

### Changed

- **The consent gate guards podman-desktop, not every repository on the
  machine.** Bash hooks are global, so `git push` was refused in any repository
  with the plugin loaded — its own checkout included — and the only way past
  was a `/pd:pr` flow built for podman-desktop. A gated command now runs without
  a token where `lib/hooks/scope.js` can prove it acts elsewhere: no remote of
  the working tree is `repo.upstream`, `repo.fork` or named `podman-desktop`,
  the line names neither, and nothing in it moves where it runs (`cd`, `git -C`,
  `--git-dir`, `--work-tree`, `GIT_DIR`, `GIT_WORK_TREE`, `GH_REPO`). Anything
  that cannot be proven — a config that does not load, a directory that is not
  a repository — keeps the gate on. Deny rules (force push, `--no-verify`,
  `add -A`, `rebase -i`, tracker writes) still hold everywhere, and every
  command the gate stands aside for is journalled as `allowed-outside`.
  `pdkit doctor --gate-selftest` now probes in throwaway repositories, one of
  each kind, so it reports the same wherever it is run from.
- **`pdkit audit` says who did each task.** Per task, `worker pd-implementer ×n`,
  `no pd-implementer (ran: …)`, `no subagent`, or `not recorded`, read from the
  `agent-done` entries the SubagentStop hook ties to the active task — never
  from what an agent said. The summary lists the tasks no implementer ran for,
  as a count of the whole. A task whose every start came before the journal's
  first `agent-done` is `not recorded`, because the hook was registered on an
  event subagents never raise until 0.4.0, and "no implementer" over that
  silence would be a claim nobody measured. A fact, not a gate: nothing is
  refused on it.
- **The diff is read by the auditor and the slicer, not by the session that
  dispatches them.** `/pd:audit` and `/pd:slice` read `git diff main...HEAD`
  and the `slice suggest` file map in the parent context, where on a large
  issue they stayed for the rest of the session. Both skills now hand the agent
  the issue number and nothing else, and `pd-auditor` and `pd-slicer` answer in
  a fixed form of at most 40 lines — the shape `pd-scout` already used, with a
  `file:line` on every finding and no fixes. The auditor's answer is what goes
  into `audit.md`. `/pd:exec` also says why a task goes to `pd-implementer`
  rather than being done in the session: 82 tasks were started against 29
  implementer runs, and a subagent returned about 250 tokens to its parent where
  the same work done in place stays in context until the cycle ends.
- **The cycle is now walked in several sessions, not one.** Each orchestrating
  skill — `triage`, `plan`, `plan-review`, `exec`, `validate`, `audit`, `slice`,
  `preflight`, `pr`, `pr-sync`, `close`, `quickfix`, `resume` — ends its
  `## Next` by saying the next phase starts in a new session, and why: context is
  re-read whole on every call, so a session costs the square of its length, and
  the dearest one measured (676 calls, 878 k tokens of context, never compacted)
  spent 90 % of its input re-reading what it had accumulated. For you this means
  closing the session when a phase ends and opening another, one per slice
  through `preflight` and `pr`, one per review round. Nothing the next phase reads
  is lost: it is on disk, as it always was. No state, transition or gate changed.
- **`pdkit next <n>`** prints one line: what to run next for the issue. For the
  start of a fresh session, where it is cheaper to type than to remember. A
  terminal state is said in words rather than printed as an empty line.
- **The `SessionStart` summary appears between phases, not only inside exec.**
  It used to need a running task, which exists only between `task start` and
  `task stop` — so at every phase boundary but those, the session that was meant
  to be cheap to open opened on nothing. With no task running, the issue is now
  read off the tree's `DESKTOP-<n>/…` branch. A tree on any other branch, an
  issue with no record and a terminal one still get no output.
- **`budget.turns` in `defaults/config.yaml`**: a soft ceiling per phase, in turns
  (`triage` 40, `plan` 60, `exec_per_task` 80, `validate` 80, `audit` 40,
  `slice` 60, `pr` 50, `pr_sync` 60). The `SessionStart` summary prints the one
  for the phase it opens, and the eight skills those phases belong to say what to
  write to disk and to ask for a restart when a phase runs well past it. Nothing
  enforces it, and nothing could: no command can see how many turns a session has
  taken, and the model cannot count its own precisely. The skills say so.
- **Five phases moved from Opus to Sonnet**, each because what decides there is a
  machine, not the model:
  - `slice` and `pd-slicer`: file independence is refused by `pdkit slice set`
    and symbol dependence settled by the exit code of `pdkit slice verify`; the
    cut that is left is approved by a person at `slices-approved`.
  - `pr`: steps 1–5 are branch, squash and two preflight passes whose green the
    gate is issued from, and step 6 hands the body to a person to read.
  - `pr-sync`: the threads arrive already mapped to slice, task and requirement
    by `pdkit pr threads`, a fix counts only once preflight is green again, and
    an amendment waits for a person.
  - `resume`: `pdkit drift` marks the commits that touched lines the plan
    cites, and `slice verify --standalone` plus preflight re-verify every slice
    from scratch after the rebase. Each conflict is still classified by
    `pd-conflict-analyst`, on Opus.

  `triage`, `plan`, `plan-review`, `audit`, `pd-auditor`, `pd-plan-critic`,
  `pd-review-synth` and `pd-conflict-analyst` stay on Opus: nothing re-checks
  their verdict mechanically. For the conflict analyst that is the semantic
  conflict which merges cleanly: the build is green, and the code no longer does
  what the plan intended.
  A skill's `model:` holds only until the end of the turn it was invoked in, so
  for a skill this moves the first turn, and the rest of the phase runs on the
  session's model — see CONTRIBUTING.md. For an agent it moves every call.
- **`effort:` in every orchestrating skill**: `high` for `triage`, `plan`,
  `plan-review` and `audit`, `medium` for the rest. It overrides the session
  level, including a global `"effortLevel": "xhigh"`, while the skill is active.
  `CLAUDE_CODE_EFFORT_LEVEL` still wins over it. Phrase-triggered skills carry
  none, so they never change the level of the phase they fire inside.

### Fixed

- **A denied command no longer rides along behind a gated one.** The gate
  looked at the first rule a line tripped and no further, so in
  `git push && gh issue comment 1 -b x` a valid token for the push let the
  comment run too, though tracker writes are denied always. A deny anywhere in
  the line now refuses the line, before any token is asked about.
- **An option before the subcommand no longer hides a push from the gate.**
  Every rule matches on an argument prefix, and `git -C <dir> push` has `-C`
  where the prefix expects `push`: the line matched no rule and ran with no
  token. `git -c key=value push`, `git --git-dir=… push` and
  `gh -R owner/repo pr create` were the same hole, and so was every deny rule
  behind one of them — `git -C x push --force`, `git -C x commit --no-verify`.
  The parser now moves git's and gh's leading options into a separate
  `globals` list, values included, so the rules see the subcommand.
- **`pdkit issue fetch` prints the newest comments, not all of them.** Forty
  comments on a podman-desktop issue is ordinary, and every one went into the
  session that opens the dearest phase of the cycle. It now prints the newest
  `triage.fetch_comments` (15) and a line counting the earlier ones, and
  `--full` prints them all. The newest rather than the oldest, because a
  discussion converges on its answer. The body is untouched: still printed
  whole, with no setting that would cut it. `--json` is unchanged.

- **`pdkit receipt write`, `pdkit validate run` and `pdkit e2e stability` no
  longer print the run.** They wrote the whole capture to stdout, which put it in
  the session's context until the session ended: receipts on disk reach 454 KB,
  73 of them came to 2.55 MB, and `e2e stability` printed three Playwright runs
  in a row (180 + 172 + 168 KB on DESKTOP-18967). Each now prints what
  `pdkit slice verify` already did — the path to the file — with the exit code,
  duration and digest, and on a non-zero exit the last 40 lines
  (`FAILURE_TAIL_LINES`), because a failing assertion is printed at the end of a
  run. The capture and the receipt are unchanged and still whole; only what is
  printed about them is shorter. `e2e stability --json` reports each run's path
  and digest instead of the last run's output.

- **The receipt gate and the `agent-done` count never ran: the hook was
  registered on the wrong event.** It sat on `TaskCompleted`, which Claude Code
  raises when a TaskUpdate marks a task-list item complete or an agent-team
  teammate finishes, never when an Agent-tool subagent returns. A live probe
  against Claude Code 2.1.301 showed a subagent's return raising `SubagentStop`
  and nothing on `TaskCompleted`. The journal agreed: four months of use, 79
  subagent dispatches, zero `agent-done`, zero `task-receipt … accepted`. So one
  of the three things `docs/architecture.md` calls enforced was enforcing nothing.
  - The handler is now registered on `SubagentStop` (`pdkit hook subagent-stop`),
    with no matcher, so every agent type is counted. `TaskCompleted` is no longer
    registered, because the plugin uses neither of the things it fires for.
  - `agent-done` now names the agent type the host reports, as in
    `agent task a57e6dd1…; pd:pd-scout`. The id comes from `agent_id`, because
    `SubagentStop` sends no `task_id`.
  - Exit 2 on `SubagentStop` keeps the subagent running with the refusal as its
    next instruction. That is right for "capture a receipt" and "fix the work".
    At the attempts ceiling it would force the fourth try the ceiling exists to
    prevent. So the blocked refusal is delivered once, and when the host asks
    again (`stop_hook_active`) the subagent is let go with the same message.
  - **Only `pd:pd-implementer` is held to the receipt.** Before, any subagent
    that finished while a task was active was asked for that task's receipt.
    That was harmless while the gate never ran. On `SubagentStop` a refusal
    keeps the agent running, so a scout or an auditor launched during
    `/pd:exec` would have been held until it wrote a receipt for work that was
    never its job. Other agents are still counted. A payload with no
    `agent_type` is gated rather than let through.
  - **A run that cannot capture is let go instead of held forever.** `pdkit
    receipt write` can fail before it captures anything: no task file, or a
    `Done when` that is prose. That records no attempt, so the attempts ceiling
    never arrives, and every stop was refused with the same instruction. The
    hook now counts the run's stops since the task's last capture, from the
    `agent-done` and attempt entries already in the journal. On the third, the
    refusal says the next stop is let go. The fourth is allowed as `stalled`.
    That is not acceptance: no `task-receipt … accepted` is written, and the
    audit still reports the receipt as missing.
  - **`pdkit doctor` warns when the journal has no `agent-done` for 30 days.**
    `hooks` only proved that the manifest names a handler that exists. It could
    not prove that the host ever sends the event, and it stayed green throughout.
    This is a warning, not a failure, because a fresh install has no history.
  - After upgrading, run any subagent and check that `pdkit journal --event
    agent-done` prints a line.

## [0.4.0] - 2026-09-22

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then **`pdkit doctor --gate-selftest`**, once — this release changes a hook, and
the gate is registered by the manifest and executed by the host, so an upgrade
that broke that wiring leaves every test green and the plugin gating nothing.

Nothing in `$PDKIT_HOME` has to be moved or edited, and an issue in flight is
unaffected: no state transition changed, and `issue.md` files written by earlier
versions are read as they stand — the new `## Prior context` section appears in
the ones written from now on.

Two things are worth knowing before the next cycle:

- **`/pd:triage` now keeps what you type after the first line.** The issue
  number or URL goes on the first line as before; anything below it is recorded
  verbatim as prior context — related work already merged, an approach to repeat
  or to avoid, a trap the last attempt hit. It was previously available only in
  the chat message that started the triage, and died with the session.
- **The journal gains `agent-done`, one entry per subagent completion.** It is
  the denominator for cost: an issue with seven tasks and two slices is supposed
  to be dearer than a one-task fix, and until now nothing told those apart from
  a cheap issue and a wasteful one. Counting starts with this release — the
  entries are written as the agents finish, and cannot be reconstructed for work
  that ran before it.

### Added

- **The journal counts the agents that ran.** Nothing recorded how much
  machinery an issue took, and that is the number which survives comparison
  between issues when a bare cost does not: an issue with seven tasks and two
  slices is supposed to be dearer than a one-task fix, and without a count the
  two are indistinguishable from a cheap issue and a wasteful one.
  - **Measured, not reported.** The `TaskCompleted` hook already fired on every
    subagent completion and returned early when no task was active — so the
    scouts, the plan critic, the auditor, the slicer and the reviewers all
    passed through in silence. It now writes `agent-done` first and decides
    afterwards: an agent that finishes has run, whatever the handler then makes
    of its claim, and counting only the accepted completions would make the
    record cheapest exactly where the work went worst. A count the session wrote
    about itself would be one it could forget to write.
  - **It does not say which agent it was.** The payload carries Claude Code's
    own task identifier and the working directory; the agent's name is not in
    what the hook is given, and a field invented to hold it would make the entry
    claim more than was measured.
  - **The issue comes from the active task pointer, or from the branch, or from
    nowhere.** `DESKTOP-<issue>/<slug>` is a name this plugin wrote, so reading
    it is not a guess — and an agent that ran in a checkout on somebody else's
    branch is recorded with no issue rather than attributed to one. In the file
    nothing may rewrite, a wrong attribution is worse than none.
  - **It stays out of the re-anchoring summary.** `SessionStart` injects the
    last eight entries of an issue, and one `/pd:exec` with five implementers
    would have filled that window with "an agent finished" — pushing out the
    receipt, the approval and the freeze, which are what somebody returning to
    the work needs. The entries stay in the journal, where the counting reads
    them; what they do not get is the context budget.
  - Read it with `pdkit journal --issue <n> --event agent-done`; `--event` was
    already a flag on that command.

- **The context a person has when they start an issue now has somewhere to
  live.** Related work already merged, an approach to repeat or to avoid, a trap
  the last attempt hit, a pull request worth reading before the code — none of
  it is in the issue text, and until now the only place to say it was the chat
  message that started the triage. That message dies with the session, so
  `/pd:plan` three days later never saw it, which is the argument this whole
  plugin makes about keeping state on disk.
  - **The rule is a line boundary, so nothing has to parse it.** The first line
    of `/pd:triage <n>` is the invocation; everything after it in the same
    message is prior context, and it lands in a new `## Prior context` section
    of `issue.md`.
  - **Verbatim, not summarised.** A summary is the plugin's reading of what
    somebody told it, and a wrong reading does not stay where it was made — it
    reaches the plan, the tasks and the audit as a record everything downstream
    trusts. The section is read back before the file is written, the way the
    `[inferred]` requirements already are.
  - **`[operator]`** joins `[issue]`, `[paraphrase]`, `[inferred]` and
    `[review]` as a requirement's source. A requirement stated by whoever
    started the triage is not `[issue]` — that tag means a maintainer can be
    pointed at the line that says it — and it is not `[inferred]` either,
    because the plugin concluded nothing.
  - **Nothing given is written down as nothing given.** The template declares
    the placeholder, so `render()` refuses without it — `render(issue): nothing
    given for {{priorContext}}` — and `none given` is what most triages will
    say. An empty section reads as forgotten rather than as absent, which is the
    same reason a PR body says "n/a — no UI change".
  - What survives a second triage is the journal: `pdkit state <n> --to triaged
    --reason "…"` says whether context came with the command, and neither
    `issue rework` nor `reset` may delete a journal entry.

## [0.3.0] - 2026-09-22

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then **`pdkit doctor --gate-selftest`**, once — the gate is registered by the
manifest and executed by the host, so an upgrade that broke that wiring leaves
every test green and the plugin gating nothing.

Nothing in `$PDKIT_HOME` has to be moved or edited, and an issue in flight is
unaffected: no state transition changed, and `pdkit pr render` fills the new
`## Requirements` section of `prs/<k>.md` the next time it runs.

One thing to know if you script around preflight: **`r-coverage` is gone**, so a
run reports one fewer check and the R-IDs it demanded are no longer expected in
the pull request body. What it protected is unchanged — `pdkit slice set` still
refuses a graph in which a frozen requirement reaches no slice.

### Changed

- **The pull request body says less, and the steps say as much as ever.** On
  [podman-desktop#19317](https://github.com/podman-desktop/podman-desktop/pull/19317)
  a reviewer wrote: "The PR description, is unnecessary long and verbose, IMHO
  we don't need that much verbosity, this makes it harder to review because of
  the content to read. We should focus on direct important info, the changes per
  file is not needed." Measured across the author's thirty pull requests
  upstream, the break is exactly where this plugin starts writing the body:
  twenty-two written by hand ran 378–2551 characters, eight written through
  `/pd:pr` ran 2069–**14015**. The complaint arrived on one of the smaller
  generated ones, which is the part worth knowing — the reviewer's limit sits
  below this plugin's most modest result, so "shorter next time" was never going
  to be enough.
  - **`How to test this PR?` is not touched, and is the only section with no
    budget.** It is what a reviewer executes rather than reads. Everything else
    was cut around it: 600 characters for what the change does, 300 for where to
    look, 400 for notes, 200 each for the UI evidence and the issue references,
    120 for what is not in this PR — 1820 in total, which is the shape of
    #17472, merged without a word about its length.
  - **What comes out is what a reviewer cannot act on**: the reasoning trail
    that produced the change (that is the plan, and the plan is not published),
    the review history (the pull request conversation has it), and registers of
    residual risk. `Where to look` stays, because naming what may be **skipped**
    is the opposite of listing the changes per file.
  - **`pr-body-size` measures it and does not block.** Same reasoning as
    `quickfix-size`: a gate that stops a correct change over a long paragraph is
    one people learn to route around, and the cost of being wrong is a reviewer
    reading two extra sentences. It bounds the steps section without counting it
    — a number that quietly included the steps would push the one part worth
    expanding in the direction of the thing the check exists to prevent.
  - **The requirement trace moved rather than disappeared.** R-IDs are how this
    plugin tracks its own work and say nothing to somebody holding the issue and
    the diff, so they now render into `$PDKIT_HOME/issues/<n>/prs/<k>.md`, which
    is never published, and `pr.requirementsOf()` is the join that gets them
    there.

### Removed

- **`r-coverage`, the preflight check that required every R-ID to appear in the
  published body.** It was the reason the body carried a coverage table — the
  "changes per file" the reviewer named — and the guarantee behind it was never
  its own: `requirementProblems()` in `lib/slice.js` already refuses to store a
  graph in which a frozen requirement reaches no slice, and "an R-ID that
  reaches no PR is a requirement nobody shipped" is its message, not this one's.
  Outside the quickfix route, where `r-coverage` skipped anyway, a graph is
  always cut — so this check added no guarantee, only a demand on the shape of
  the body. **A blocking check that stops blocking is not a silent change**,
  which is why it is stated here rather than in a diff.

## [0.2.0] - 2026-09-21

### Upgrading

```
/plugin marketplace update podman-desktop-kit
/plugin update pd@podman-desktop-kit
/reload-plugins
```

Then **`pdkit doctor --gate-selftest`**, once. The gate is registered by the
manifest and executed by the host, so an upgrade that broke that wiring leaves
every test green and the plugin gating nothing — this is the only check that can
tell.

Nothing in `$PDKIT_HOME` has to be moved or edited. `preflight.json`,
`validation.json`'s R-ID lists and `archive/` are written on first use, and
records written by 0.1.0 are read as they stand.

Two changes are visible to a cycle that is already in flight:

- **An issue at `slices-approved` can no longer be moved to `preflight-green` by
  hand.** The transition now asks `preflight.json` for a run on the current head
  commit, which 0.1.0 never wrote. Run `pdkit preflight <issue>` — both passes,
  the second once the pull request body exists — and the move goes through as it
  did. Issues already past that state are untouched, and `pdkit issue adopt`
  stays exempt, because work that predates the plugin never ran preflight.
- **A push token carries two uses**, `push` then `pr`, spent separately. The
  published sequence — `gate open`, `git push`, `pdkit pr create` — works as
  documented for the first time. One token still means one push.

### Added

- **`pdkit validate supersede <Vk> --by <Vn> --reason "<what happened>"` retires a
  step that measured the environment.** On DESKTOP-18835 the e2e spec could not
  start a second Electron instance — the application `validate launch` had
  brought up was holding the single-instance lock — and not one test executed.
  The same spec passed four times in a row once that window was closed. `finish`
  takes the worst status in the record, nothing could retire the red step, and
  the issue moved only because `validation.json` was edited by hand: the one act
  the whole design exists to make unnecessary.
  - **A record, not an eraser.** The step keeps its exit code, its run and its
    place in the table, marked `fail, set aside for V7`; the reason and the
    replacement go under a new `Set aside` section of `validation.md`, and the
    supersession is journalled as `validation-superseded`. What changes is the
    arithmetic: `outcomeOf` no longer counts it, and `validation-evidence` stops
    naming it in preflight.
  - **Four guards, and they are the reason this is not a way of typing PASS.**
    The step named by `--by` must have demonstrated something itself — a run that
    passed, or an artefact with an observation; a step that passed cannot be set
    aside, because the only use for that is hiding a pass; the reason is required
    and is a sentence a person writes; and nothing is deleted.
  - **An R-ID that only the retired step carried is named at the moment it stops
    counting as covered.** Losing one silently is how a requirement demonstrated
    once ends up demonstrated never.
- **A validation step carries every R-ID it demonstrates.** `--requirement` takes
  as many as apply — `--requirement R1 --requirement R2`, or `--requirement
  "R1, R2"` — because one screenshot of a list shows the new column, the sort
  order and the empty state at once, and the record held exactly one. The rest
  were described in prose and traced by nobody.
  - A flag typed twice used to keep the second one silently. `parseArgs` now
    collects repeats into a list, so a command that wants several gets them and
    one that wants a single value sees something that is not a string and says
    so, instead of acting on half of what was asked.
  - Records written before this read as the list they always meant, and the
    singular key does not survive the next write.
- **`pdkit reset <issue>` starts one issue over.** A cycle can go wrong early —
  the triage reads the issue as something it is not, the scouts map the wrong
  package — and then every later step inherits the mistake, because every later
  step reads what the earlier ones wrote. The machine had no answer: `new` has no
  predecessor, so nothing could return an issue to the state its own artefacts
  had never been produced in, and the only route out was `rm -rf` on a directory
  whose neighbours share a parent.
  - **Not a transition, and deliberately not one.** Adding an edge into `new`
    would write a trip into the history that the work never took, and destroy the
    distinction `adopted` exists for — "these artefacts were never produced"
    reading differently from "these artefacts were lost". The record is *removed*
    instead, so `state.read` returns its own blank, whose only exit is `triaged`.
  - **A dry run by default**, shaped like `close`: bare it reports and changes
    nothing, `--confirm` acts. The report has two halves, and the second is the
    one that stops a mistake — what stays.
  - **Four stores, three of them cleared.** The issue's artefacts (archived to
    `$PDKIT_HOME/archive/<issue>/<timestamp>/`, or deleted with `--purge`), its
    consent tokens, and its active-task pointers in every working tree. Tokens are
    matched on the issue inside the record rather than on the key, because a reply
    token's key names a pull request — which says nothing about the issue unless
    you already hold the `prs.json` that is inside the directory about to move.
  - **The journal is the fourth, and it is kept.** Invariant 2 has no delete, and
    that turns out to be the property this needs most: an issue back at `new` with
    no history would be indistinguishable from one nobody ever worked on. One
    `reset` entry is appended saying what the issue was and where its record went.
  - **It touches one issue.** Worktrees are matched exactly rather than by
    substring, so `DESKTOP-1854` does not select the tree of `DESKTOP-18548` — and
    they are not removed at all without `--worktrees`, which still refuses a tree
    holding a branch that has not landed. A branch with unpushed commits is work,
    not a record of work, and a command called "start over" must not be the thing
    that drops it.
  - **Nothing upstream moves**, and the output says so twice: an open pull request
    is forgotten, not closed. The design self-heals around it, because dedup is
    the first step of triage — the next cycle rediscovers from GitHub what this
    one forgot. Deferrals survive for the same reason they survive a merge.
  - Distinct from the three outcomes it is easy to confuse with, and the skill
    says which is which: `issue rework` when a reviewer refused the approach (the
    objection is the most valuable thing the review produced), the `redo` route
    when the work was tried and reverted, `abandoned` when it is not worth doing.
- **`pdkit defer` records what a review thread set aside.** `/pd:pr-sync` has
  offered four ways to answer a thread since it was written — `accept`,
  `discuss`, `defer`, `reject` — and three of them led somewhere. Nothing
  recorded a `defer`, so the decision existed only as whatever the reply happened
  to say. Found on #18561: after the pull request merged, a reviewer asked what a
  very long container command does to the display, and the answer — truncation
  belongs to the renderer, a follow-up issue will be opened — lived in a GitHub
  comment and nowhere else. `close --finish` would have moved the issue to
  `merged` without a word about it.
  - The record is **derived from the journal, not stored**, for the reason
    `lib/attempts.js` gives for the attempt count, plus one that is particular
    here: an issue that merges is in a terminal state and a promise made to a
    reviewer is not, so it has to live somewhere that state cannot erase. The
    journal is append-only, so `pdkit defer list` still answers afterwards.
  - `defer new` also drafts the follow-up issue, **in the shape of upstream's own
    issue form** — `--kind bug|feature|task`, matching
    `.github/ISSUE_TEMPLATE/` in podman-desktop. The headings are that form's
    field labels, so the draft is copied field by field into the template in the
    GitHub UI and the posted issue reads like every other one in the repository
    rather than like something a tool produced. Operating system and version are
    filled in from the machine and the checkout, because a field typed from
    memory is a field that names last year's OS. The title has its own heading —
    it is the form's first field and not part of the body — derived from
    `--what`, overridable with `--title`, and never truncated: upstream titles
    run to a hundred characters, and one cut mid-clause says less than a long one
    while looking finished.
  - Screenshots get one **visible** placeholder per image found under the issue's
    `evidence/` directory. Visible rather than an HTML comment on purpose: a
    comment renders as nothing, so one left unreplaced reaches the issue
    invisibly — the defect already fixed in the `Patch comes off` caveat, the
    config arrays message and `steps-to-check`. Posted unreplaced, the line is
    obvious.
  - Opening the issue stays a human action: `gh issue create` is denied at the
    hook from every state.
  - `defer drop` requires `--reason`, on the same grounds as `task unblock`: it
    is the only record of why something a reviewer raised is not being done.
- **`pdkit amendment approve|reject|list`.** `amendment new` has always ended by
  saying "nothing moves until this is approved", and nothing could approve one —
  an instruction with no way to carry it out, which is the defect
  `pdkit journal conflict` was written to fix the first time. On DESKTOP-18548 two
  amendments sat `proposed` for six days while the work ran against a plan neither
  had changed, and the correction that superseded the first was a blockquote
  somebody typed at the top of the file.
  - No state transition. The plan becomes what the amendment says and the work
    continues against it; what finds the work done against the previous version is
    `pdkit audit`.
  - The status is rewritten in the artefact rather than kept only in the journal,
    because that file is the record of the decision and one saying `proposed`
    after approval contradicts it. The rewrite is one line: everything a person
    added by hand is exactly what a re-render would lose.

### Fixed

- **`pdkit close` judged whether an issue could end from a record it had not
  read in seven weeks.** The rollup is the only thing that may move an issue to
  a terminal state, and it read the local `prs.json` and nothing else. Review,
  rebase and the merge itself all happen in the browser, so the copy on disk is
  usually older than the answer — on DESKTOP-17221 `close` reported `pr-open`,
  `open: [18562]` and `allMerged: false` about a pull request that had merged
  that morning, and the way out was for the person to guess that
  `pdkit pr refresh` was the missing step.
  - **`close` now re-reads every pull request the record still calls open**,
    before the rollup, through the new `pr.refreshOpen()`. Only the open ones:
    `merged` and `closed` are the two states GitHub does not take back, and
    re-reading them spends four requests to be told what the record already
    says. No peer population either — "is this red job ours" is a question about
    work in progress, and nothing about closing turns on the answer.
  - **A read that cannot be made is a fact in the report, not a crash.** `gh`
    missing, `gh` unauthenticated, the network down: `refreshFailed` names the
    pull request and how old the record it could not replace is, the facts on
    disk are still reported, and `--finish` refuses on the open pull request
    exactly as it should when nobody could establish the state.
  - **This is also what made the squash-merge fix unreachable.** Removing the
    worktree of a landed branch rests on `mergedAt` in the same record, so a
    stale copy refused to clean up after a merge it had not heard about.
- **A worktree git half-removed was reported as kept, and then invisible.**
  `git worktree remove` deletes the administrative directory before the working
  tree, so a failure part-way leaves a registration gone and a directory behind.
  `remove()` returned git's error, `close` printed `kept`, and the 1.1 GB left
  at `pd-worktrees/DESKTOP-17221` was tracked by nothing: `worktree list` does
  not report it, so no later `close` would offer it, and the next
  `worktree create` at that path would have failed on it.
  - **The two failures are now told apart by asking git.** Still registered
    means git refused and nothing moved — unchanged behaviour, unchanged
    message. Not registered any more means the removal was begun and abandoned,
    and it is finished here: the leftover deleted, `worktree prune` run, and the
    journal told, which it previously was not although the decision to remove
    had been taken and carried out.
  - **Deleting happens inside the worktree root or not at all.** The bound is
    checked where the deletion is, rather than inherited from a caller's
    `basename()` — this is the only place in the plugin that removes a directory
    git is no longer tracking.
  - **`close` distinguishes three outcomes**, and `kept` is now only said of a
    tree git still has: `removed`, `removed — git left files behind; deleted`,
    and `unregistered but still on disk: <path>`, which is the one that needs a
    person.
- **`pdkit close` reported every amendment as awaiting approval, including the
  approved ones.** The harvest built its `amendments` line out of the journal's
  `amendment-proposed` entry and printed that entry's detail verbatim — a string
  written at the moment of proposal, reading `A1 — awaiting approval` for ever
  after. `pdkit amendment approve` rewrites the file and journals a decision of
  its own; `close` read neither. On DESKTOP-18835 two amendments approved three
  days earlier were both reported as though nobody had decided, in the one report
  anybody reads about what happened to the plan.
  - **The status is read off the amendment file**, which is where
    `parseAmendment` has always said it belongs: the file is the artefact a
    person opens, and it is the thing approval rewrites. A status settled by hand
    is therefore read too.
  - **Who decided, and why, still comes out of the journal** — the half the file
    does not keep. `A1 — approved (by a maintainer)`, and a rejection carries the
    reason that is the only record of why the plan did not move.
  - **The human output says it as well.** The field existed only under `--json`,
    so the half of the harvest that is about the plan was invisible to the person
    the harvest is for.
- **A task that writes nothing turned its ownership into two files that do not
  exist.** A whole-suite gate — typecheck, tests and linters over the whole tree
  — writes no files by design, and two live runs said so the same way:
  `Owns: (none — verification only, writes no files)`. The parser split that
  sentence on its comma and `pdkit task sync` stored the two halves as paths. On
  DESKTOP-18835 the gate was the only task claiming R7, R8 and R15; the phrases
  matched no file in the diff, so `slice set` refused a one-slice graph for three
  requirements nobody had forgotten, and the way out was to spread them over the
  seven tasks that do write files — a sentence about the plan, not about the work.
  - **Prose is not a path.** An `Owns` that says `(none`, or nothing at all, is
    read as no files. Half a sentence is worse than no answer: nothing downstream
    could tell those two entries from paths, and the empty-ownership rule in
    `plan check` saw a list of two and passed every time.
  - **A verification task is a shape a plan may take**, and `plan check` now says
    so: owning no files is refused only when there is no executable `Done when`
    either — a task that writes nothing and runs nothing does nothing.
  - **Empty is not the same as missing, and the pre-write hook is where that
    matters.** No entry means nobody ran `task sync`, and writes stay
    unconstrained with a message. An entry that IS empty means the plan gave the
    task no files, and every write it attempts is refused — otherwise the empty
    set would be the widest permission in the system instead of the narrowest.
  - **`slice set` gives its requirements to every slice.** A requirement whose
    only task owns no files is a claim over the whole change — "refactor only",
    "no unannounced visible change" — and every pull request cut from it is a
    place that claim has to hold.
- **`slice verify` answered for the wrong branch whenever the names matched, and
  called it standalone.** `pdkit worktree create` names the working branch from
  the same template `branches.sliced` gives slice #1, so for an issue with one
  slice the two names are identical by construction. verify found a branch under
  the slice's name, took it for the materialized slice, built the tree at its tip
  — ten files behind `main` — and recorded `standalone: true` against `main`.
  `slices.md` printed `Base: main | Standalone: ✅` for a build on main that had
  never happened, and `slice-standalone` then read that record as the proof it
  exists to demand. Found on DESKTOP-18835 by comparing the recorded SHA with
  `git merge-base` by hand; nothing in the output would have said it.
  - **The base is checked before anything is built.** A branch whose merge-base
    with the slice's base is not that base is refused, naming both commits and
    both ways out: rebase it, or delete it and let verify build the slice from
    the change set. A refusal rather than a silent fallback — it does not touch
    somebody's branch, and it says the true thing.
  - **`standalone` is measured rather than read off the graph.** `baseSlice ===
    null` is what a slice intends; what makes the word true is where the build
    stood.
  - **The verification records the base it used**, ref and commit, and
    `slices.md`, `pdkit slice` and the preflight summary print it. A green tick
    beside a SHA is a claim anybody can check; on its own it is a word.
- **`pdkit slice render` could overwrite a verified column.** The `--values` file
  was spread on top of the measured values, so a file carrying `rows` or
  `verifiedAt` replaced the ticks with whatever it said — in the one document
  whose columns mean something precisely because they cannot be typed in. The
  comment above the function had claimed the opposite since it was written. The
  merge now happens inside `renderValues`, which takes the caller's prose,
  keeps `rationale`, and writes the measured keys over everything else.
- **`preflight-green` could be typed, and it is the state the push gate opens
  from.** Section 1 has stated the hard rule since 0.1 — a push token is issued
  from that state and nowhere else — and the gate checked it faithfully. Nothing
  checked that the state was true. `slices-approved -> preflight-green` is a
  legal move, so the entire chain of gates could be replaced by fourteen
  characters. Walked into on DESKTOP-18832, where a session set it by hand after
  a slice graph landed, opened a token and pushed.
  - The repair is the device every other guarded state already used: something on
    disk only a real run could have produced. `answered` refuses while nothing is
    captured, the redo route refuses to leave `triaged` without the archaeology —
    and preflight wrote **nothing at all**, printing a report and forgetting it,
    which is exactly why this was the one rule with no evidence behind it.
  - `preflight.json` now records every run, green or red, both passes. The
    transition asks three things of it: the checks ran on **this** commit (filed
    under the resolved head SHA, so a green run of a diff that has since moved is
    not evidence); nothing blocking is failing; and the four body-dependent
    checks have seen a body. That last one makes the second pass load-bearing
    rather than ceremonial — a check that skipped because it had nothing to read
    has judged nothing.
  - Adoption stays exempt, deliberately: `issue adopt` writes the state instead
    of transitioning, because work predating the plugin never ran preflight.
- **The documented publish sequence could not work.** `/pd:pr` has said
  `gate open`, `git push`, `pdkit pr create` since it was written — and the push
  spent the token that `pr create` then needed. Found the worst way round on
  DESKTOP-18832: the refusal arrived *after* the push, leaving a public branch
  with no pull request to explain it.
  - A push token now carries two uses, `push` and `pr`, spent separately. One
    reading — the body and the branch shown together at `gate open` — rather than
    two confirmations, the second of which would have followed the irreversible
    half. **One token, one push is untouched**: a token that has pushed cannot
    push again.
  - The order is fixed and not symmetric. Opening the pull request spends the
    token whole, so a push may precede it and never follow it — otherwise a token
    that had opened a pull request would still carry a push, landing new commits
    on a branch already under review with nobody confirming them. Caught by an
    existing test that had encoded the old rule as "one token, one write", which
    turned out to be the right rule for the wrong reason.
  - Reply tokens are unchanged: no uses, spent by the TTL, because what they
    authorise is the batch of drafts somebody read in one go.
- **`slice verify` said `RED` for a run that proved nothing.** A red slice has two
  causes and they are not the same finding: the slice broke something, or the base
  fails that command too. The plugin already measured the difference — it resets
  the same tree to the base, runs the same command, caches the answer, excludes
  such slices from `independenceProblems`, renders `⚠️` in `slices.md`, downgrades
  the preflight check to a warning and journals `slice-verify-inconclusive`. Five
  places knew the word `inconclusive`. The sixth — the command a person runs and
  reads at the moment it happens — printed `RED`.
  - On DESKTOP-18832 that cost a session half an hour of rediscovering by hand a
    fact already in `slices.json`, and ended in a judgement call made under an
    uncertainty the machine did not have. `slice verify` now has three words, and
    the inconclusive one names where to look; `verify --all` carries the verdict
    per slice and says the cause once rather than accusing N slices of it.
- **Every renderer slice was inconclusive, and the reason was one missing build
  script.** `slicing.verify.prepare` lists what a cleaned tree must build before
  anything is checked, and it held `build:core-api` alone. `typecheck:renderer`
  consumes `@podman-desktop/ui-svelte`, which resolves through `packages/ui/dist`
  — not in git, not built by that script, and built by upstream's own
  `typecheck:ui`. On a clean tree that is 577 errors across 295 files, none of
  them in the slice, and since typecheck runs first the test step that would have
  built it is never reached.
  - This is the second time the same shape has been found, one live run apart:
    `build:core-api` was added for `typecheck:main` and `packages/api/dist`. Both
    are now in the shipped list, and the key is documented in
    `configuration.md`, where it had never appeared at all.
- **The baseline cache outlived the thing it measured.** It was keyed on base and
  command, so a base that failed because the tree was never told to build what the
  command needs stayed `false` after the prepare list was corrected — every issue
  that had once measured a false baseline would have reported inconclusive
  forever, with the cache the only thing that could have said why. The preparation
  is now part of the key.
- **The machine said `next: implemented`, and a session typed `/pd:implement`.**
  `pdkit state` could say which states an issue may move to and never which
  command gets it there. Seven of the eight states in the chain are spelled like
  the command that reaches them — `triaged`/`triage`, `planned`/`plan`,
  `validated`/`validate` and so on — so the eighth gets guessed, and it is the
  one place the two vocabularies diverge: `implemented` is reached by `/pd:exec`.
  Observed on DESKTOP-18832, where a plan review ended by recommending a command
  that does not exist.
  - Nothing contradicted it, because **the forward links did not exist**. Every
    skill in the chain ended on a `pdkit state --to` call and named nothing
    after it: `/pd:plan` pointed at `/pd:plan-review`, which pointed back at
    `/pd:plan`, and past that the chain stopped.
  - `lib/state.js` now carries `ADVANCES` and `nextStep()`, printed by the
    transition, by the record and by the SessionStart summary — the three places
    a next step is read. Against the record rather than the state, because one
    answer depends on the route: a `triaged` issue on the quickfix route goes to
    `/pd:quickfix`, and sending it to `/pd:plan` is what `escalate` exists to
    undo.
  - Ten skills gained a `## Next` section, so the chain reads forward as well as
    back. `/pd:plan-review` says outright that the command is spelled `exec`
    rather than `implement`, and why.
  - Two states answer with a sentence instead of a command. `sliced` waits on an
    approval that is a person's to give, and naming a skill there would name one
    that must not run yet.
  - Two invariants pin it: every `/pd:x` written in a skill or a doc resolves to
    a real skill, and every non-terminal state names something to run. The
    existing test covered `pdkit <command>` mentions and nothing else — a wrong
    `/pd:*` name passed every test in the suite.

### Changed

- **The attempt count stops at a reset.** It is derived from the journal, which
  `pdkit reset` may not delete — and task numbering restarts with the record, so
  the T1 of the new cycle would have inherited the failures of the T1 of the old
  one and could have been born blocked. The walk is cut by position rather than by
  timestamp: the journal is second-resolution, so a reset and the first capture
  after it can share one, and `>` would drop the capture while `>=` kept the
  reset.
- **`pdkit close` names deferrals that are still open**, and does not block on
  them. Closing is the last step, so there is no later gate — which argues for
  refusing until the other half is weighed: a gate between a finished issue and
  its terminal state is paid every time and earns its keep almost never.
- **Flake detection fires. It never had, and three defects were in the way** —
  each alone enough to silence it, each found by watching it stay silent through
  a real flake on #18779.
  1. `checkRunsForCommit` asked for a commit's check runs without `filter=all`,
     and that endpoint defaults to `filter=latest`: one run per check name, so
     after a re-run the failure is simply absent. On that commit `latest` returns
     1 run for `k8s sanity e2e tests` and `all` returns 3.
  2. `refresh` fetched those runs only when a check was *currently* red — asking
     "did this job answer twice" exactly when the answer has to be no, since the
     ordinary flake is red, re-run, green. Now unconditional: one REST call
     against a measured budget of 32 points out of an hourly 5000 for a ten-PR
     sweep, and a verdict nobody can reach is not a saving.
  3. `judge` returned `pass` on a green conclusion before comparing the runs, so
     the only flake reachable was one still red — while the comment beside it
     named the opposite case. Whether a job disagreed with itself is a fact about
     the commit, not about what it says when somebody looks.
  With all three fixed, `pdkit pr ci 18779` reports `flake` on five jobs: the
  three that were re-run and two whose red run nobody had noticed.
  The test that should have caught the first was present and named for it, and it
  stubbed the response — it proved the parser kept two runs, never that the
  request asked for them. It now asserts the argv, and fails against the old
  code. Second time here a test proved its own fixture rather than the behaviour
  it was named for.
- **`steps-to-check` reads a step, not a line.** Written out, a step usually runs
  to three lines — the action, the command, and what should come back — and the
  check filtered numbered *lines* and tested only those. A step whose result sat
  on its own indented line was reported as stating none, while the reviewer was
  looking straight at it. Found on DESKTOP-18778, where all four steps failed
  that way and the body was correct.
  The bound on the fix is the interesting half: continuation is **indentation**,
  which is what makes a line part of a list item in markdown. Taking everything
  up to the next number instead would let unindented prose further down the
  section satisfy a step that says nothing — the exact failure the check exists
  to catch. This is the third time a check here has been narrower than the thing
  it claimed to measure, and the second where the fix was scope rather than
  vocabulary.
- **`pdkit worktree create` names the branch.** It took `--branch` and nothing
  derived one, so the ordinary call left the tree on a detached HEAD — and the
  first thing that said so was `branch-name` in preflight, which is the step
  before the gate. By then there are commits on a detached HEAD and the fix is a
  branch plus an amend. Found on DESKTOP-18778, exactly that way.
  `--slug` now derives the name through `ids.branchName`, so the tree starts on
  the name preflight and the gate will later check against, rather than on one
  typed twice and spelled differently the second time. Without a slug the tree is
  still detached — looking around before naming the work is legitimate — but it
  says so at creation and names the two commands that fix it. The journal entry
  records which of the two it was.
- **A reply token can be issued after the pull request has merged.** Found by
  walking into the refusal: a reviewer asked a question on #18561 a week after it
  landed, answering is an ordinary continuation of the same review conversation,
  and the gate said the issue was merged and refused. That is the failure section
  6 names for the tracker rules — a gate that cannot open is worse than a refusal
  that says what to do — except here no route says a human posts it instead,
  because replying on your own pull request is what `pdkit pr reply` is for.
  **It widens nothing about publishing code:** `push` is still one state, and a
  reply key cannot be found for a push.
- `pdkit close --confirmed` reached the usage text, having existed since the
  answered route landed without appearing in `--help`.

## [0.1.0] - 2026-08-10

First public release. Stages 0 through 5 of the delivery plan
([specification](docs/specification.md), section 12) are implemented; two routes
have run end to end against live upstream. What has **not** been exercised is
listed in section 13 of the specification and summarised in the README, and the
list is not short — most notably, twenty of the twenty-one skills have never been
invoked through a session, because almost every measured run drove `pdkit`
directly.

The entries below are grouped by the stage that produced them, because that is
the order in which the pieces became usable rather than the order they were
designed.

### Stage 0 — the frame

- **Plugin skeleton**: manifest, marketplace entry, `bin/pdkit`, and the module
  layout the rest hangs on.
- **21 skills** (18 orchestrating, 3 phrase-triggered) and **14 agents**.
- **Hook registration**: six entries on `bin/pdkit`, with every decision in
  `lib/hooks/` where it can be tested.
- `lib/yaml.js` — a reader for a documented subset of YAML that refuses anything
  outside it, with a line number, instead of degrading quietly. A reader that
  skipped a construct it did not understand would return a config that looks
  loaded and is missing a key.
- `lib/config.js` — three-layer configuration, maps merged per key and **lists
  replaced whole**: a list assembled from two halves is a list nobody wrote, and
  `layer_order` decides the order slices merge in.
- `lib/repo.js` — the package map generated from `pnpm-workspace.yaml`, so it
  cannot drift from the workspace; repository resolution reports a remote
  mismatch instead of guessing.
- `lib/journal.js`, `lib/state.js`, `lib/ids.js`, `lib/doctor.js` — the
  append-only journal, the state machine (the only writer of `state.json`),
  R-IDs frozen on plan approval, and an environment check that reports nothing
  as available without exercising it.

### Stage 1 — the single-PR backbone

Scenarios 1 and 2 run end to end, from an issue to an open pull request.

- **The push gate.** `lib/hooks/command-parse.js` decomposes a Bash command into
  everything it will actually execute: operators, substitutions, subshells,
  leading assignments, quoted `argv[0]`, programs named by path, and wrapper
  programs. `lib/gate.js` issues consent tokens — one branch, ten minutes, spent
  on first use — and `lib/hooks/dispatch.js` decides. Nothing reaches GitHub
  without one.
- `pre-bash` **fails closed.** Every other hook event allows the call when its
  handler cannot load; this one refuses, because there "cannot run" means the
  gate is off rather than a feature being incomplete.
- **Preflight**, with a machine-readable report. Script names are resolved from
  the repository's own `package.json` rather than baked in: a hard-coded name,
  after an upstream rename, becomes a check that silently does not run — the
  worst possible outcome for a gate. A missing script is a `skip` that says so,
  and a check that throws is a failure.
- `lib/upstream.js` — SPDX in the repository's house format, conventional commit
  validation that separates blocking problems from advisory notes, and the
  API-surface grep that codifies the `RunOptions` trap.
- `lib/gh.js` — issue and linked-PR reads that name upstream explicitly, and
  `createPullRequest`, which verifies and spends the consent token itself because
  the Bash hook cannot see a child process.
- `doctor --gate-selftest`, which drives every forbidden command through the hook
  the manifest registers. Verified against three ways of breaking the gate: a
  matcher not on `Bash`, a deleted rule, and a handler that will not load.

### Stage 2 — quality

Drift from the plan stops reaching a pull request.

- `lib/active.js` — which task is running in which working tree. The piece the
  model was missing: `state.json` knew that T1 owns three files, and nothing could
  tell that T1 is what runs *here*. Keyed on the tree, because five worktrees
  share one `$PDKIT_HOME` and two of them can be on the same issue at different
  slices.
- `lib/globs.js` — path matching for `Owns`. Refuses what it cannot express
  exactly (`src/**.ts`) instead of approximating it, since the difference is how
  deep a permission reaches.
- **The ownership hook.** Writes outside the active task's files are refused, with
  the refusal naming the whole owned set. Two allowances are deliberate and
  tested: no active task constrains nothing, and a task whose ownership was never
  synced allows the write while naming the command that fixes it.
- **Receipts as a gate.** `pdkit receipt write` runs the command from `Done when`
  itself; there is no parameter for output text, so "summarise the run
  convincingly" is not a path that exists. A digest over the captured block
  catches a receipt edited afterwards. `validateReceipt` answers "is this a real
  capture" and deliberately not "did the run succeed" — a red receipt is valid,
  and it is the one worth having most.
- `lib/artefacts.js` and `lib/audit.js` — the mechanical half of plan review and
  of the audit, including every file changed outside every task's ownership. No
  verdict field, and `pdkit audit` always exits zero: a collector that graded its
  own findings would be the second opinion the audit exists to get.
- `session-start` re-anchors to the active task and revokes outstanding tokens;
  `pre-compact` writes the active task to the journal.

### Stage 3 — slicing

One change set becomes N atomic pull requests, each built before it is offered.

- `lib/slice.js` — the graph and the criterion. **A slice is a base plus a set of
  files, not a set of commits**: verification is step one of the `/pd:pr` flow,
  before any branch exists, so what gets built is the diff restricted to those
  files. The same diff is what materialising applies back, and what `--from-pr`
  substitutes for a published one.
- **The refusals.** `pdkit slice set` rejects, by name: two slices sharing a file,
  a changed file in no slice, a base that is not a slice or forms a cycle, a
  public API change mixed into another layer or merging after it, and an R-ID that
  reaches no slice. Spanning layers and exceeding `max_files_per_slice` warn
  instead — those are conversations, not defects.
- **The criterion.** `pdkit slice verify` builds a slice alone on `main` in a
  worktree and runs the repository's own typecheck, lint and scoped tests. Green
  means it branches from `main`; red means it needs a stack, and the red run is
  the evidence for the stack rather than something to hide.
- **The verdict is produced, never supplied.** `slices.json` is written only by
  `lib/slice.js`, the run is attached as a receipt and validated by the same
  function receipts use, and `slices.md` is rendered from the graph. There is no
  parameter through which an agent could write "standalone: ✅".
- **Freshness.** The digest of the verified diff is stored and recomputed by
  preflight, which fails rather than passes on a mismatch. On a materialised
  branch that is also proof the branch is what was verified.
- `pdkit slice materialize` cuts the branch from the slice's base, applies the
  slice and makes one commit, leaving the working branch untouched.
- `pdkit slice cascade` rebases what is stacked on a changed slice and verifies
  each one again. Anything that stopped being green is reported and journalled,
  not rebased into a lie.
- `lib/worktree.js` — create, list, remove, and prepare the verification tree.
  Removal refuses while a tree holds an unmerged branch; preparation cleans `-fdx`
  with one exception, `node_modules`, and the marker recording which lockfile is
  installed lives inside it so the claim and the thing it claims about share a
  fate.

Measured while doing it: installing into a fresh worktree from a warm pnpm store
takes about fifteen seconds, not the minutes assumed when the reuse policy was
chosen. What dominates is the repository-wide `lint:check`, at roughly 100 seconds
per slice.

### Stage 4 — the pull request lifecycle

A pull request stops being something the plugin forgets the moment it is opened.

- `lib/pr.js` — pull requests as entities with identifiers. Before this the number
  of an opened pull request survived only inside a state-transition reason, so
  nothing could answer which PR belonged to which slice, which slice a review
  thread was about, or what to re-check after a fix.
- **Merge is a fact about a pull request, not about an issue.** `merged` is
  terminal and upstream merges slices one at a time; recording the first merged
  slice on the issue would have locked it before the second could reach
  `preflight-green`. `pdkit close --finish` moves the issue, and only when every
  pull request has landed.
- **A red job is measured, not interpreted.** Four outcomes: `fail` (red here,
  green on other people's open PRs), `inconclusive` (red on theirs too — a
  warning, since blocking on what the change did not do teaches people to route
  around the gate), `flake` (the same job, the same commit, two answers), and
  `pending` with its age. The baseline is the peer population rather than the base
  branch: podman-desktop runs `pr-check` on `pull_request`, so `main` never runs
  those jobs and a base comparison would call every red inconclusive.
- `lib/threads.js` — the audit applied to review feedback. Bot or human, thread to
  file to slice to task to requirement, and a thread whose file belongs to no
  slice flagged rather than dropped. Escalation words match in one direction only:
  they expand a collapsed bot back to full text and never collapse anything.
- **Review threads are not where the feedback is.** Review submissions and
  top-level comments are read as well, because on the pull request this stage was
  built against both open threads were a bot's while the reason it was blocked was
  a four-line `CHANGES_REQUESTED` body.
- `lib/drift.js` — what landed upstream under each slice since it branched,
  measured from that slice's own branch point, with commits touching lines the
  plan cites reported separately. Hunks are read with `--unified=0`: with context
  lines a one-line change claims six, and every commit in the file would look
  semantic.

### Stage 5 — evidence, reviews, and revising what the plugin knows

- `lib/validation.js` — validation as an entity with an owner. `validated` was the
  one state an issue could only enter by hand, because nothing answered "was this
  validated, and by what evidence".
- **PASS is an attached artefact, not a claim.** `validate attach` has no
  `--status`: a captured run produces pass or fail, a screenshot produces
  `observed` only once it has been hashed and described, and a step with neither
  is `unverified`. The promise is deliberately narrower than the one slice
  verification makes — no code here can confirm that what appeared on screen was
  right.
- **The application is brought up the way upstream brings it up.** `validate
  launch` spawns the build with `--remote-debugging-port`, waits for
  `/json/version` and prints the endpoint Playwright MCP attaches to. That is what
  upstream's own CDP runner does, which also answers the one question held open as
  needing a proof of concept: podman-desktop has been driven over CDP in its own
  CI all along, and no packaging is required.
- **The run of the codified test is what PASS rests on.** A checklist is verified
  once, by one person, today; a test is verified by CI on every pull request that
  follows. `pdkit e2e stability` runs it three times in a row and stops at the
  first red, and the series is tied to a digest of the spec.
- **`unverified` does not stop the pipeline, and does not vanish either.** The
  `validation-evidence` check refuses a pull request body that does not name the
  undemonstrated steps under `Notes for reviewers` — an unverified step nobody
  mentions reads exactly like a verified one.
- `lib/review.js` — the audit applied to somebody else's pull request. Files by
  layer, exported symbols reaching the public API, schemas changed with nothing
  generated beside them, added files without a license header, and the threads
  reviewers already opened so four axes do not repeat a point from last week. No
  verdict, and **no mention of commit scope**: upstream does not require it, and
  spending an author's attention on a rule their project does not have is how a
  review loses the standing to raise the ones it does.
- `lib/knowledge.js` — the mechanical half of revising `knowledge/`: dead paths,
  `file:line` citations pointing past the end of a file, entries that stopped
  following their own declared shape, and a layer chain that has drifted.

### Entering the cycle, and leaving it

- **Choosing what to work on.** `lib/backlog.js` collects what is mechanical about
  "can this be started": pull requests referencing the issue, the assignee, whether
  a maintainer answered, whether a bug report carries a reproduction rather than an
  empty `_No response_`, and how long since a human touched it. One GraphQL request
  for the whole batch — `gh issue list --json comments` returns empty arrays, so
  the obvious shape would have cost twenty round trips and still needed a second
  call. **The order is over facts, not a recommendation**, and there is no `score`
  field: whether a requirement is clear enough to plan against is not in the table,
  and it is the thing that decides.
- **The `redo` route exists.** `lib/archaeology.js` collects which pull request
  landed a previous attempt, what reverted it, how long it lived, what reviewers
  said, and what merged in those files since. The ordering "archaeology before any
  implementation" is now held by the machine: on the redo route an issue cannot
  leave `triaged` until `archaeology.json` exists, and that file is written only
  from a real lookup. The guarantee is narrow on purpose — it means the previous
  attempt was looked up, not that its lesson was learned.
- **A task stops being retried after it has failed enough times.**
  `lib/attempts.js` derives the count from the journal rather than storing it:
  storing would mean either a second writer for `state.json` or a new state file
  for one integer. What increments it is a capture with a non-zero exit and nothing
  else. Three places refuse a blocked task, because there are three ways past it —
  the completion hook, `pdkit task start`, and the session summary, which is where
  it matters most: three failures live in the context a restart just discarded.
- **An issue can end in an answer rather than a diff.** Measured by walking a real
  issue whose cause is a version skew outside the repository. `answered` is a
  state, and deliberately **not** terminal: at the moment the findings are posted
  the issue is waiting on the reporter, and the machine could wait on a reviewer
  and could not wait on a reporter. Entry is guarded by a capture — a workaround
  nobody ran is a suggestion, and a suggestion posted in the voice of a finding
  costs the reporter their evening. Closing takes `--confirmed "<who>"`: a fact
  about them, not a verdict about us.
- **The state machine can say "the reviewer rejected the approach".** `pr-open`
  and `review-in-progress` lead back to `triaged` through `pdkit issue rework`.
  Until then the only moves from an open pull request were to push again — which
  assumes the design survived — and to abandon an issue still worth doing.
- **Work older than the plugin is adopted, not replayed.** `pdkit issue adopt`
  records the state, the pull request and a required reason, and leaves the
  artefacts of the states it never passed missing: an issue with no plan because
  nobody wrote one and an issue whose plan was lost are different things.
- **`pdkit stats` measures the population the guessed thresholds are about.** The
  first run says the quickfix bounds are not the narrow case they were meant to
  be: 71% of merged pull requests change three files or fewer, and 40% fit in
  twenty lines. Time to merge is p90 two days. The sampling window is printed
  beside the numbers, because `gh pr list` orders by creation date and the ones
  missing from a hundred-PR sample are the slow ones — which is the tail the stale
  threshold is about.

### Findings from live runs

Each of these was found by running the thing, and none of them could have been
found by a unit test.

- **Preflight's base is a ref, not a branch name.** On a fork the local branch
  named `main` is a copy as fresh as the last pull. First live run: a local `main`
  491 commits behind turned a two-file diff into an 805-file one, and preflight
  reported four blocking failures about other people's work. Nothing looked wrong.
  The base now resolves to the upstream remote-tracking ref, and the report prints
  which ref it read, at what sha and from what date.
- **Preflight took its ref from whatever was checked out.** The base came from the
  graph; the ref did not — correct only when preflight runs from the slice's own
  worktree. Run from anywhere else, every file check read an unrelated change and
  said nothing, because `HEAD` always resolves. Found as a green report saying "the
  public API declaration is untouched" about a slice whose only file is
  `extension-api.d.ts`.
- **The quickfix route could not reach the gate.** `preflight-green` is reachable
  from `quickfix` and not from `triaged`, and no skill entered the `quickfix`
  state — so both preflight passes went green and the gate could not be opened at
  all.
- **`--from-pr` substituted the diff source in `slice suggest` alone**, so a
  proposal drafted from a published pull request was checked against `main...HEAD`
  and refused a file at a time. A flag that redirects the source in one command of
  a chain is not half a feature; it is a feature that does not work.
- **A revert was recognised only when its title started with the word.** Upstream
  wrote `fix(renderer): revert extension details summary card…`, so the pair was
  never established, the fallback took the newest merge — an unrelated feature —
  and the report named the wrong pull request as the attempt, quoted reviewers from
  it, and concluded "merged and nothing reverts it".
- **A cross-reference from another repository is not a linked pull request.**
  `pdkit issue fetch 18381` reported a merged pull request in a stranger's
  prototype repository. Triage reads an open linked PR as "the work exists, stop",
  so this was an expensive false positive arriving by a new route.
- **Idle time was measured from `updatedAt`.** The stale bot moves the timestamp,
  so GitHub's own recency ordering puts abandoned issues at the top of a backlog
  listing. Bots are now recognised by account type — GraphQL returns the stale bot
  as `github-actions`, without the `[bot]` suffix a name list matches on.
- **The issue author is not the project answering**, even when they are a member.
  Otherwise the "a maintainer replied" signal is one a reporter can raise for
  themselves.
- **A consent token did not know what it was consent for.** `dispatch.js` fell back
  to the current branch for commands with no branch of their own, so the token
  issued to push slice #1 also authorised `gh pr review`, `gh issue comment` and
  any `gh api` mutation — one confirmation, given for publishing code, silently
  covering writes nobody was asked about. Tokens are now keyed `push:<branch>` or
  `reply:pr-<k>`, and keys of different kinds cannot be found for one another.
- **A check that had not answered was read as a failure.** A third-party status
  context spells "not yet" as `state: PENDING` and always normalises to COMPLETED,
  so it arrived as "finished and not green". Twenty-five seconds after a PR opened,
  twenty-three jobs were in progress, nothing was red, and the rollup said `fail`.
- **A pull request that was replaced no longer blocks its issue forever.** The
  rollup treated every closed pull request as unfinished work — right when a
  maintainer rejected it, wrong when a rework replaced it. `pdkit pr closed
  --superseded-by <k>` settles it once the replacement merges, and what that rests
  on is the successor's own state, not the sentence in the reason field.
- **The materialised slice signs its own commit.** Leaving the trailer to the husky
  hook put it in the subject: the hook appends with `echo >>`, a message from a
  single `-m` has no blank line after it, and git reads a paragraph as the subject.
  The branch came out with a 130-character subject ending in `Signed-off-by:`.
- **`slice materialize` reported "nothing to commit" for a commit the repository's
  own pre-commit hook refused.** Two different failures arriving as one sentence,
  asserting a cause that was never measured.
- **The command that runs one codified spec ran the whole suite.** podman-desktop's
  `test:e2e:run` ends in a directory, so Playwright got two positional filters and
  ran all forty-four specs — noticed when a three-second spec was still going after
  ten minutes, while `validate run` was calling that the evidence for one step.
  Resolution order is now explicit, and a command that cannot be narrowed is
  refused rather than used.
- **`pdkit pr ci` reads the failure, not only the verdict.** The window is anchored
  on `##[error]`, and that is a measurement: on one pull request the marker sits
  fifty lines from the end of a 245-line log and everything after it is the runner
  removing credentials, so a plain tail showed all cleanup and no failure,
  confidently. The real cause was `E: Package 'qemu-user-static' has no
  installation candidate` — infrastructure, and nothing a reading of the diff would
  find.
- **`pdkit drift` found nothing because it passed nothing.** The module had
  accepted a ref and a file list all along and the command passed neither, so it
  reported "not cut yet — nothing to measure from" about a branch that existed.
  Measured properly: 21 upstream commits in those files, one of them in the two the
  fix is about.
- **A report that measured nothing said so.** The closing verdict was printed
  whether or not anything had been measured, and whether or not a plan existed to
  cite — reading, either way, as a clean bill of health.
- **The audit resolved its base the way preflight does.** It diffed against the
  literal `'main'`, not even reading `repo.base_branch`.
- **`steps-to-check` reported what it measured.** It matched a phrasing rather than
  the presence of an expectation, and "it reads `ls -l /etc`" is an expected result
  it was rejecting.
- **A check that waits for people is named differently from one that waits for a
  machine.** Upstream's domain review status follows labels its triager bot
  maintains and never resolves on its own, so reporting it as `pending` tells a
  reader to come back later for something that will not happen. It is
  `awaiting-review` now, and `pdkit pr list` prints who is holding it.
- **The dashboard says how old each reading is.** A verdict read three days ago
  printed exactly like one read a second ago. It stopped being a corner case when
  the sweep was measured: ten pull requests cost 37 seconds, so refreshing
  everything before every glance is precisely what nobody does.
- **`ci-blind-spots` knows about the dependency graph.** A lockfile moving is the
  one change whose risk lives a level below the diff, and it passed the blind-spot
  check in silence. Keyed on `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.npmrc` and
  `patches/` rather than on `package.json`: a manifest edited on its own installs
  exactly what was installed before.
- **A twentieth preflight check, `quickfix-size`**, which measures what the
  quickfix thresholds were always about and never blocks. Production and test lines
  are counted separately: on the first live run the fix was two lines and its test
  sixty-two, so a blocking check would have escalated a correct one-line change
  into full planning for being properly tested.
- **The templates could hold only one of everything.** `templates/plan.md` had a
  hardcoded T1 block, `templates/slices.md` a hardcoded slice #1, and the issue
  template a single requirement row with its source tag baked in — so the R-set,
  which every later trace hangs on, could only be written for an issue with exactly
  one requirement.
- **A hook read the end of the pipe rather than its payload**, and the suite left
  temp directories and live processes behind. Both were found by running things,
  and neither was visible from a passing test.

### Measurements that ended in buying nothing

- **The honest form of `Patch comes off`** costs 152 s per slice on a warm tree —
  +100%, or +26% narrowed to typecheck. Affordable, and still the wrong purchase: a
  revert lands weeks later against a tree that has moved, so a build proved green
  on the day of slicing answers about a tree that will not exist. The column is
  renamed to what it measures; the caveat had been living in an HTML comment while
  a green tick rendered under a header reading `Reverts cleanly`.
- **The GraphQL cost of the dashboard** is 32 points out of an hourly 5000 for a
  ten-PR sweep. Seconds are the constraint, not the budget, so no cache was
  introduced — and the conditional refetch keyed on `updatedAt` that suggested
  itself is refuted on its own terms: CI completion does not move `updatedAt`,
  measured eight times out of eight, so it would skip exactly the pull requests
  whose verdict just changed.
- **Two scenarios were struck by measuring the upstream population.** Of 200 merged
  pull requests, 88 are bots (dependabot alone: 84); of the 112 human ones exactly
  three concern dependencies, and all three fit the `quickfix` thresholds — so a
  dedicated dependency-bump route is a key with no work behind it. And there is no
  mass refactor across independent packages to slice: the largest human pull
  request in the sample is 32 files inside one layer.

### Preparing this release

- **The repository carries the license header it demands upstream.** Every file
  carried a bare `SPDX-License-Identifier` line, which is exactly the form
  `knowledge/upstream-rules.md` tells contributors podman-desktop does not accept.
  All 100 source files now carry the house block, taken byte for byte from
  upstream, and `LICENSE` is byte-identical to theirs.
- **The PR body signs itself.** The attribution line was written by hand once and
  then lived in a plan file. It is in the template now, and the GitHub login is
  resolved from the fork slug the clone already knows, falling back to the
  authenticated user. When neither can answer, the clause naming a person is left
  out rather than rendered as a dangling `@`.
- **The design record exists in English**, as `docs/specification.md`, sections 0
  through 13 — with the section numbers preserved, because eighty comments in
  `lib/` cite them.
- **Two evaluated-and-rejected adapters leave no trace.** Their config keys, a
  doctor check named after one of them, and the comments arguing about them are
  gone. What stays is the defence that outlived them, restated for what it is: the
  gate strips wrapper programs because hooks on the Bash tool are global, not
  because any particular tool exists.

[Unreleased]: https://github.com/vzhukovs/opencode-pdkit/compare/v0.19.3...HEAD
[0.19.3]: https://github.com/vzhukovs/opencode-pdkit/compare/v0.19.2...v0.19.3
[0.19.2]: https://github.com/vzhukovs/opencode-pdkit/compare/v0.19.1...v0.19.2
[0.19.1]: https://github.com/vzhukovs/opencode-pdkit/compare/v0.19.0...v0.19.1
[0.19.0]: https://github.com/vzhukovs/opencode-pdkit/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/vzhukovs/opencode-pdkit/compare/v0.17.1...v0.18.0
[0.17.1]: https://github.com/vzhukovs/opencode-pdkit/compare/v0.17.0...v0.17.1
[0.17.0]: https://github.com/vzhukovs/opencode-pdkit/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/vzhukovs/opencode-pdkit/releases/tag/v0.16.0
[0.15.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.14.1...v0.15.0
[0.14.1]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.14.0...v0.14.1
[0.14.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.11.6...v0.12.0
[0.11.6]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.11.5...v0.11.6
[0.11.5]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.11.4...v0.11.5
[0.11.4]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.11.3...v0.11.4
[0.11.3]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.11.2...v0.11.3
[0.11.2]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.11.1...v0.11.2
[0.11.1]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.10.4...v0.11.0
[0.10.4]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.10.3...v0.10.4
[0.10.3]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.9.6...v0.10.0
[0.9.6]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.9.5...v0.9.6
[0.9.5]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.9.4...v0.9.5
[0.9.4]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.9.3...v0.9.4
[0.9.3]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/vzhukovs/podman-desktop-kit/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/vzhukovs/podman-desktop-kit/releases/tag/v0.1.0
