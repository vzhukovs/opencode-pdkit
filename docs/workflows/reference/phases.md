# The phases, in order

[Workflows](../README.md) › [Reference](README.md)

What each phase does, in the order the work runs: the state it starts from,
its steps, the subagents it dispatches, what the person decides in it, and the
state it leaves the issue in. A phase is a `/pd:*` command, run in a session of
its own, and it follows its `skills/<name>/SKILL.md`. The steps below are named
by what they do: the skills number theirs, and the numbers move.

What this page does not repeat:

| For | Read |
|---|---|
| every edge of the machine, and the command or step that takes it | [1 · Every edge, and what takes it](../../specification/01-domain-model.md#every-edge-and-what-takes-it) |
| how `pdkit next` picks the step to run next | [1 · The machine names the next command, not only the next state](../../specification/01-domain-model.md#the-machine-names-the-next-command-not-only-the-next-state) |
| what guards a push or a reply | [The push gate](push-gate.md), [6 · Hooks](../../specification/06-hooks.md) |
| the model each command and each subagent runs on, and where its session opens | [Which session, which model](sessions.md#which-session-which-model), [5 · Agents](../../specification/05-agents.md) |
| why each decision is the person's | [Decision points that stay yours](decision-points.md) |

## The order

```
/pd:triage ─► /pd:diagnose, a bug only ─► /pd:plan ─► /pd:exec ─► /pd:validate
  ─► /pd:audit ─► /pd:slice ─► /pd:pr, a session per slice
  ─► /pd:pr-status, and /pd:pr-sync for each review round ─► /pd:close

the quickfix route:  /pd:triage ─► /pd:quickfix ─► /pd:preflight ─► /pd:pr ─► …
at any point:        /pd:resume after a break;
                     /pd:retro before /pd:close, or before a reset
```

Code is written in `/pd:exec` — in `/pd:quickfix` on its route, and in
`/pd:pr-sync` once a pull request is out. The phases between them read the
code and report, and what they find goes back to the phase that writes it.

## The phases

### `/pd:triage`

- **Runs from** `new`; or `triaged`, when a rework or an escalation brought the
  issue back with its route cleared, or on the quickfix route before
  `/pd:quickfix`, to plan the issue instead, or with no R-ID allocated on a
  route that plans; or `answered`, when the answer implied product work. With
  no issue number, it shortlists the backlog and writes nothing.
- **Steps**
  - the prior context: every line after the invocation, kept verbatim; from
    a `--- from <tool> ---` line on, a tool's block, whose requirements are
    asked as questions, never tagged `[operator]` as they came;
  - a record already there: continuing, a rework, an escalation, a quickfix
    to be planned instead, an answer that implied product work, no R-ID
    allocated, or starting over, asked as one question. A quickfix to be
    planned has its route cleared first, on the person's yes:
    `pdkit state <n> --to triaged --reason "…"`, naming no route. After an
    escalation, a cleared route or an answer the triage runs whole — after an
    escalation, the code on the branch read as evidence rather than as the
    answer; after an answer, the findings, for the product work they imply;
  - read and dedup, `pdkit issue fetch`: an open pull request stops it;
  - locate: the scouts' maps, merged into `research.md`;
  - classify: the nature, the size, and what upstream wants settled before any
    code;
  - the requirements drafted, each with its source tag;
  - the route to recommend: on `redo`, the earlier attempt looked up first,
    `pdkit issue history`; a cause outside the repository, an answer rather
    than a diff;
  - what is open, settled in rounds of questions;
  - everything read back, and a yes waited for;
  - record: the requirement IDs (none on `quickfix`), `issue.md`, the move —
    from `triaged` to itself after a move back cleared the route, and from
    `answered` for the product work, each with `--route` and `--reason`; until
    then `pdkit next` names `/pd:triage`, and the move to `planned` refuses
    the issue. Where the route is on record and only the R-IDs are missing,
    they are allocated and the route stands: no move.
- **Dispatches** `pd-scout`, two or three in parallel to locate, and one more
  for a fact a question turns on; `pd-archaeologist`, on the `redo` route,
  after `pdkit issue history`.
- **The person decides** what the issue asks for, its scope, whether upstream
  is asked first, and the route, in rounds; then the read-back. On a record
  already there, which of the seven situations it is.
- **Leaves it** `triaged`, with its route and its R-IDs; or, with no route
  recorded, `abandoned` for an issue not to be worked on, and `answered` for
  an answer it found instead of a diff — each moved from where triage ran,
  `new`, or `triaged` after a move back cleared the route, and each with its
  reason.

### `/pd:diagnose`

- **Runs from** `triaged`: a bug on the standard, multi-slice or redo route,
  with no diagnosis on record — or one whose diagnosis found the cause outside
  the repository, for the answer. Not for an issue answered before and back
  for the product work its answer implied: the answer measured the cause.
- **Steps**
  - what is known, and the symptom in the reporter's words, quoted exactly;
  - the repro tree, `pdkit diagnosis start`: `repro-DESKTOP-<n>`, on the base,
    thrown away later;
  - the loop: one command red on that symptom, run and counted by
    `pdkit diagnosis run`;
  - the bug reproduced, then minimized, one element taken away at a time;
  - three to five hypotheses, ranked with the person in one round before any
    is tested;
  - one variable at a time, until a change turns the loop green and taking it
    back turns it red;
  - whether a test can hold it, at which seam;
  - record, `pdkit diagnosis record`: reproduced, not reproduced, or a cause
    outside the repository.
- **Dispatches** `pd-diagnostician`, for the loop, the reproduction, the
  minimizing and the hypotheses; and again with the person's order, to test
  them and give the seam verdict.
- **The person decides** the order the hypotheses are tested in, any added or
  ruled out; an answer instead of a plan, when the cause is outside; a waiver,
  `pdkit diagnosis waive`, with their reason.
- **Leaves it** `triaged`, with an outcome on record, which the move to
  `planned` waits for; on a cause outside and the person's yes, `answered`,
  through triage's section on an answer, in the same session.

### `/pd:plan`

- **Runs from** `triaged` on a route that plans, with its R-IDs allocated —
  after a move back cleared the route, once triage has run again and recorded
  one; on the quickfix route the move to `planned` refuses the issue, and
  names `/pd:triage` to plan it instead; with no R-ID, it refuses and names
  `/pd:triage` too — or `answered` back for product work, over the R-IDs a
  triage before the answer allocated, and otherwise through `/pd:triage`
  first; `planned`, where its review resumes at the step `pdkit next` names;
  and a proposed amendment that adds or replaces tasks, in whichever state its
  tasks run in.
- **Steps**
  - reconnaissance: what earlier attempts settled, the traps, upstream's rules
    (`pdkit rules path`), triage's map and decisions, the diagnosis; then the
    scouts, one per gap, each also asked for the local rules and the modes of
    the environment;
  - the design, settled in rounds — the seams, the slices, the words — and
    read back;
  - the plan: `plan.md` and a file per task, `pdkit task sync`,
    `pdkit plan check`, every `Done when` run on the base with
    `pdkit plan probe`; then the move;
  - the critic's round: `pdkit plan snapshot`, the check, a full round or a
    delta, one critic or several, the report in `plan-review.md`,
    `pdkit plan reviewed`;
  - the findings, settled in rounds, each fact looked up first;
  - the revision: what was accepted, applied and nothing else;
    `pdkit plan revised` says whether another round or the approval is next;
  - the approval, put in front of the person and not run: it refuses an empty
    requirement set first, then a plan the checks refuse. On an adopted plan
    with no R-ID, `pdkit next` names `pdkit ids requirement` before anything
    else.
- **Dispatches** `pd-scout`, one per gap in parallel at reconnaissance, and
  one for a fact a question or a finding turns on; `pd-plan-critic`, each
  round — one, or one per group of areas and one more across the whole plan,
  all in one message — and one over an amendment's tasks.
- **The person decides** the design, in rounds, and its read-back; each
  finding of the critic; the approval, a command they type; for an amendment,
  its findings and its approval, `pdkit amendment approve`.
- **Leaves it** `planned`; the approval moves it to `plan-approved`. The review
  of an amendment moves no state.

### `/pd:exec`

- **Runs from** `plan-approved`. Later, a round of fixes from `validated`,
  `slices-approved` or `preflight-green`, when a later phase found something
  in the code — from `validated`, the audit, or a validation of the branch's
  tree that failed; and an amendment's tasks, by ID, in any state up to
  review.
- **Steps**
  - once: the issue's tree, `pdkit worktree create`, and the session moved
    into it; a checkpoint; `pdkit task sync`; `pdkit rules path`;
  - the queue, `pdkit task list`, shown to the person: the plan's order;
  - each task: `pdkit task start`, its implementer, the receipt
    (`pdkit receipt write`; a red one to a fresh implementer), the
    `maintainer-rules` grep, a commit, the red lines kept with
    `pdkit task red`, `pdkit task stop`;
  - a task stopped on the plan: `pdkit task stop --finding`, and the amendment
    written in a new session;
  - every task done: the suites on the whole branch, then
    `pdkit self-review target --whole` and the branch read on two axes, one
    commit, both answers recorded;
  - the auditor's findings decided; what goes to the code fixed, a task at a
    time; upstream's review again on each new commit, until nothing is open;
  - the move.
- **Dispatches** `pd-implementer`, one per task, a fresh one for a red
  receipt, and one per finding to fix; `pd-upstream-review` and `pd-auditor`,
  together, for the review of the branch.
- **The person decides** each finding of the auditor: fixed in the code, a plan
  change, or accepted with a reason; a blocked task's next attempt,
  `pdkit task unblock`, with their reason; past the round limit, whether to
  go on.
- **Leaves it** `implemented`. After a round of fixes, where it was: the state
  does not move.

### `/pd:validate`

- **Runs from** `implemented`; or `validated`, when the branch moved off the
  tree the validation ran on — a round of fixes, an amendment's tasks — or no
  validation on record names a tree, and `pdkit next` names it; or after the
  cut, `slices-approved`, `preflight-green` or `pr-open`, when the slice that
  ships the codified spec has files no series of it on record ran on, and
  `pdkit next` names it.
- **Steps**
  - what is waiting, `pdkit validate steps`;
  - the application, `pdkit validate launch`, with a CDP endpoint for
    Playwright;
  - drive it, and attach what is seen, `pdkit validate attach`, a step at a
    time, each kept with the tree it was attached on;
  - codify it: `pdkit validate codify`; a spec this phase wrote, committed;
    then `pdkit validate run` and `pdkit e2e stability`, each run kept with
    the tree it ran on;
  - close it out, `pdkit validate finish`, from the issue's tree: the outcome,
    and the commit and the tree it ran on — refused, naming what to run,
    until the codified e2e ran green on that tree, the run and the series;
    with no spec, from `validated`, until a step with an artefact or a run was
    attached on it. The other steps are carried over, each listed with the
    tree it was measured on;
  - from `validated`, what runs again: the build, the codified e2e and its
    stability, every step whose scenario the change touched, a step that
    failed before set aside for the one that passes now — attached after it;
  - after the cut, on the branch of the slice that ships the spec: the
    build, the codified e2e and its stability, and a step only where the
    change touched a scenario the e2e does not drive. The rest is carried
    over, and `finish` keeps the finish without a move.
- **Dispatches** `pd-validator`, which drives the application, collects the
  evidence and drafts the e2e test.
- **The person decides** nothing here: the outcome follows what is attached.
  A step that shows the plan wrong ends in an amendment, theirs to approve.
- **Leaves it** `validated`, on a pass or with steps unverified; `implemented`,
  on a fail. From `validated` or a state after the cut, where it was, the run
  recorded on the new tree; on a fail, for a round of fixes in `/pd:exec`.

### `/pd:audit`

- **Runs from** `validated`, once the validation on record ran on the tree the
  branch stands on.
- **Steps**
  - the facts, `pdkit audit`, which the auditor runs;
  - the plan's reading, `pdkit audit show`: the answer from `/pd:exec` stands
    while it names the commit the branch is on; otherwise the branch is read
    again and `pdkit audit record` keeps the answer;
  - upstream's review of the commit, `pdkit self-review show --whole`: the same
    rule, and otherwise a new round;
  - the report, `audit.md`, findings first. Nothing is changed here;
  - each auditor finding decided; the move.
- **Dispatches** `pd-auditor` and `pd-upstream-review`, each only when the
  branch moved since `/pd:exec` read it, or no reading of the commit is on
  record.
- **The person decides** each auditor finding not decided yet: fixed in the
  code, which is a round of fixes in `/pd:exec`; a plan change, which is an
  amendment; or accepted with a reason.
- **Leaves it** `audited`, once every finding is decided, upstream's review
  of the commit leaves nothing open, and the validation on record ran on its
  tree; otherwise `validated`, for the round of fixes, then the validation
  again on the fixed tree.

### `/pd:slice`

- **Runs from** `audited`. A re-cut — joining slices, or splitting a pull
  request already open — runs from `slices-approved`, `preflight-green`,
  `pr-open` or `review-in-progress`; from the first three, a new cut of a
  slice stacked on one closed without merging — on its end, on main without
  its work, or not cut yet, which `pdkit slice materialize` refuses to cut —
  which `pdkit next` names.
- **Steps**
  - a checkpoint;
  - the facts, `pdkit slice suggest`: each changed file's package, layer, task
    and requirements, and the plan's hypothesis as the starting cut;
  - the cut, stored by `pdkit slice set`, which refuses a graph that cannot
    work;
  - the criterion, `pdkit slice verify --all`: each slice built alone on main;
  - the document, `pdkit slice render`;
  - the move, the graph shown, and a stop.
- **Dispatches** `pd-slicer`, for the facts, the cut, its verification and the
  document, in its own context.
- **The person decides** the approval, `pdkit state <n> --to slices-approved`.
- **Leaves it** `sliced`.

### `/pd:preflight`

- **Runs from** `quickfix`, after `/pd:quickfix`; or any state with a branch to
  check. Under a graph, `/pd:pr` runs preflight itself, on the slice's branch
  it cuts; before that, there is no branch for this command to check.
- **Steps**
  - the full set, `pdkit preflight <n>`: the repository's own test, lint and
    typecheck among them, unless an earlier run passed them on the same tree;
  - once a body exists, the checks that read it: `--body-only --body <file>`,
    or `--body-from-pr <k>`;
  - the report, as it came, with each failure's remedy. A lint failure
    `lint:fix` resolves, and a missing SPDX header, are fixed without asking.
- **Dispatches** nothing.
- **The person decides** every other failure, shown with its output.
- **Leaves it** where it was: no run moves the issue. Each is kept in
  `preflight.json`, what `pdkit publish` earns `preflight-green` from and what
  `pdkit next` reads on the quickfix route.

### `/pd:pr`

- **Runs from** `slices-approved`, a session per slice in merge order, and
  `preflight-green`, where a publish stopped partway — in either, once no slice
  stands on a merged or closed slice's end, as a re-cut that kept the pull
  requests can leave one: `pdkit next` names that slice's step first;
  `pr-open`, for the next slice with no pull request yet, once it opens now —
  `pdkit next` names it, after a round on a pull request already open and a
  slice on a merged or closed slice's end; a slice stacked from a fork on one
  still open waits for that one to merge, and one stacked on a slice closed
  without merging never opens as it is cut, which `/pd:slice` cuts again;
  `quickfix`, once a full preflight found nothing that blocks. A publish that
  stopped after its push comes before all of those, from any of the three
  states, on every issue — `pdkit next` names
  `slice #<i>'s publish is under way`, or on an issue with no graph, the
  quickfix route's among them, `its publish is under way`, from
  `preflight-green`, where `publish` leaves a stop — since nothing may move
  its branch until its pull request is open: no squash, then.
- **Steps**
  - the branch, `pdkit branch create`, or under a graph
    `pdkit slice materialize`; after a round of fixes, which landed on the
    slice's branch, the graph cut again from that branch, `pdkit slice
    re-cut`, and the branch rebuilt from it where it stands, as the refusal
    of `materialize` names — a reshape, not a rebase, which is
    `/pd:resume`'s;
  - the squash, `git reset --soft <base> && git commit` — none for a slice cut
    into commits;
  - preflight, its first pass. On the slice that ships the codified spec,
    `e2e-stability` asks for a series of it on the slice's files as its
    branch has them; the one the validation ran before the cut stands for a
    slice cut cleanly from it. Where none does — a round of fixes, a base
    that moved under the slice's files — a stop: `/pd:validate`, which
    `pdkit next` names, then this phase again;
  - the body, `pdkit render prBody`, and the checks that read it;
  - upstream's review of the pull request, `pdkit self-review target` and
    `record`: the title, the body and the commit messages fixed here, and a
    finding in the code a stop, back to `/pd:exec` — to `/pd:quickfix` on that
    route;
  - preflight, its second pass;
  - the push command, the branch and the whole body shown, and a stop;
  - an explicit yes, in the same turn;
  - publish, `pdkit publish`: `preflight-green` earned, the token, the push,
    the pull request. A publish that stopped partway is finished from
    `preflight-green`, or from `pr-open` once another publish has ended: in
    the session it stopped in, with the command it printed; in a later one,
    the person shown the body again and asked again, then the same `publish`,
    its branch where it was pushed. A branch that had to move since — past a
    merge of the slice below, by `/pd:resume` — is finished by hand, its
    preflight and review run on the moved commit and the person asked again:
    `pdkit gate open`, a push leased on the commit the stopped push sent, as
    git's reflog and the fork say, and `pdkit pr create`; `publish`'s plain
    push is refused there, and its refusal names the way. Then the next
    slice.
- **Dispatches** `pd-upstream-review`, for each round of the review of the pull
  request.
- **The person decides** the push, per branch, in the same turn; the words of
  the body, theirs to change; past the round limit, whether to go on.
- **Leaves it** `pr-open`, through `preflight-green` once per slice.

### `/pd:pr-status`

- **Runs from** `pr-open`, where the pull request waits on its reviewer and
  nothing else is named; it reads every registered pull request, whatever its
  issue's state.
- **Steps**
  - `pdkit pr list`: CI, review, idleness, a posted verdict of upstream's
    review skill, the answers owed;
  - `pdkit pr refresh` for each pull request about to be acted on;
  - `pdkit pr ci` for a red job, its log read before the cause is named;
  - the report: a line per pull request, and for one that needs something,
    what blocks it, whose turn it is, and the next command.
- **Dispatches** nothing.
- **The person decides** nothing here: it is read-only.
- **Leaves it** where it was. Nothing moves, no token opens, nothing reaches
  GitHub.

### `/pd:pr-sync`

- **Runs from** `pr-open`, when a reviewer answered, a maintainer's posted run
  of upstream's review requested changes, or a branch no longer stands where
  its pull request does — a rebase `/pd:resume` left for its push, say;
  `review-in-progress`, a round under way.
- **Steps**
  - a checkpoint;
  - read: `pdkit pr refresh`, `pdkit pr threads`, each thread to its last
    reply, the reviews and the comments; the `maintainer-rules` grep for what
    nobody has said yet; on an adopted issue's first round, upstream's review
    of the pull request;
  - the bots collapsed, every finding of a review bot answered all the same;
  - each item classified: accept, discuss, defer (`pdkit defer new`), reject. A
    rejected approach is a rework, `pdkit issue rework`; work to land first, a
    blocker; pull requests to join, a re-cut in `/pd:slice`;
  - decided with the person, a question per row, then kept with
    `pdkit pr decisions`, which starts the round;
  - a row decided `block`: `pdkit issue draft-blocker`, then
    `pdkit issue block` once the person has opened it;
  - an amendment, for a row that changes what the plan decided;
  - the fixes, a task at a time, committed on the slice's branch; then the
    replies drafted. A round that adds a file to the pull request, or gives
    one back to the base, cuts the graph again from where the fixes are,
    `pdkit slice re-cut`, which moves no state; a squash, only when a
    reviewer asks for one, is made on the slice's branch, never rebuilt from
    the cut on record;
  - the cascade, when a fix touched a slice others are stacked on;
  - preflight, both passes, with upstream's review of the commit and the body
    between them. When `e2e-stability` asks — the round's fixes, or a rebase
    `/pd:resume` left, changed the files of the slice that ships the codified
    spec — the e2e runs here, on the slice's branch: the build,
    `pdkit validate run`, `pdkit e2e stability`, then pass one again. The
    round is not handed to `/pd:validate`;
  - publish: `pdkit pr diff` shown, the push with `pdkit publish --pr`, then
    the replies on a reply token. The push is measured from the commit pdkit
    last pushed, and leased on the head it measured; commits somebody else
    pushed since that the branch does not have are brought in first — a
    rebase onto the head, a cherry-pick, or a merge — and `publish --pr`
    refuses before its token until they are;
  - record, `pdkit pr render`; with nothing pushed, the round ended by
    `pdkit state <n> --to pr-open`.
- **Dispatches** `pd-upstream-review`, on an adopted issue's first round and
  between the two passes of preflight; `pd-implementer`, one per group of rows
  under a task and a concern; `pd-thread-resolver`, once every fix is
  committed, for the replies; `pd-conflict-analyst`, when a cascade's rebase
  conflicts.
- **The person decides** each row, before any code changes; an amendment, and
  its approval; opening a blocker upstream; how to bring in commits somebody
  else pushed to the pull request; the push, after the diff; the replies,
  every draft read, asked apart from the push.
- **Leaves it** `review-in-progress` while the round runs, and `pr-open` at its
  end — through `preflight-green` at the push, or by its last step when
  nothing was pushed; `triaged`, on a rework.

### `/pd:quickfix`

- **Runs from** `triaged`, on the quickfix route; or `quickfix`, when a review
  found something in the code and `pdkit next` sent the issue back.
- **Steps**
  - the branch, `pdkit branch create`, then the move;
  - upstream's rules read whole, and the implementer's rules besides: this
    session writes the fix, and no implementer runs on this route;
  - the tests listed before the fix, under `## Tests` in `issue.md`;
  - the fix, and exactly those cases;
  - the `maintainer-rules` grep;
  - a commit, squashed;
  - upstream's review of the branch, `pdkit self-review target --whole` and
    `record`, a new round after each fix, until nothing is open;
  - the hand-over to `/pd:preflight`. A fix that outgrows the thresholds, at
    any step, is escalated with `pdkit issue escalate`, and `/pd:triage` runs
    again.
- **Dispatches** `pd-upstream-review`, for each round of the review of the
  branch.
- **The person decides** past the round limit, whether to go on, to escalate
  or to stop.
- **Leaves it** `quickfix`; `triaged`, when it is escalated, the route cleared
  for `/pd:triage`, which allocates the R-IDs the route had none of.

### `/pd:resume`

- **Runs from** any state with work out, after a break; `pr-open`,
  `slices-approved` or `preflight-green`, for a slice still on the end of one
  whose pull request merged, opened or not, which `pdkit next` names; `new`,
  for work that predates the plugin, which `pdkit issue adopt` takes in first —
  a record written, no edge taken. Not over a publish under way: while
  `pdkit next` names `/pd:pr` for one, it stops before anything is fetched or
  rebased, since a branch rebased after its push is one `pdkit publish`
  cannot push. A pushed slice whose slice below merged since is named for
  this phase instead, `pr create` refusing it where it was pushed: it is
  moved past the merge like any slice on a merged slice's end, and `/pd:pr`
  finishes its publish by hand.
- **Steps**
  - a checkpoint;
  - what it was waiting on, `pdkit issue blocks --check`; a blocker that has
    merged lifted with `pdkit issue unblock`;
  - fetch, and the local main brought up to date, fast-forward only;
  - the drift, `pdkit drift`: what landed under each slice, and in the lines
    the plan cites;
  - the rebase, slice by slice in merge order, each conflict classified: in
    form, resolved and journaled; in code, upstream's side kept for the task
    that owns the file; semantic, the rebase aborted for an amendment;
  - verified again from scratch: the tasks whose files kept upstream's side
    made again, the slices verified, preflight; the plan's reading again when
    the rebase touched what the plan stands on;
  - the hand-over to `/pd:pr-sync`, which pushes: `pdkit next` names it, with
    the pull request, while a branch no longer stands where its pull request
    does — of several, the first in merge order. Where the rebase changed the
    files of the slice that ships the codified spec, `/pd:pr-sync` runs the
    e2e on it before the push. A slice moved past a merge with no pull
    request yet goes to `/pd:pr`, which `pdkit next` names after them.
- **Dispatches** `pd-conflict-analyst`, for every conflict of the rebase;
  `pd-implementer`, for each change a conflict in code left on upstream's side
  and for what is red after the rebase; `pd-auditor`, when the rebase touched
  what the plan stands on.
- **The person decides** a blocker closed without merging; a local main ahead
  of upstream; an amendment; the auditor's findings.
- **Leaves it** where it was: nothing is pushed, and no state moves.

### `/pd:close`

- **Runs from** `pr-open` or `review-in-progress`, every pull request merged;
  `answered`, once the reporter or a maintainer confirmed.
- **Steps**
  - the facts, `pdkit close <n> --json`, every pull request the record calls
    open read again;
  - the rollup: finished only when every pull request has landed;
  - the look back, `/pd:retro`, suggested before the finish;
  - the finish, `pdkit close <n> --finish`, the session out of the tree first,
    and the issue's trees removed.
- **Dispatches** nothing.
- **The person decides** whether the look back comes first; `--force` for a
  tree holding commits not merged; for an answer, who confirmed it,
  `--confirmed`.
- **Leaves it** `merged`; for an answer, `resolved`.

### `/pd:retro`

- **Runs from** any state with a record — before the finish of `/pd:close`, or
  before a reset's confirmation.
- **Steps**
  - the facts, `pdkit retro facts`, from the clone;
  - the records behind the strongest signals, and only those;
  - the candidates, each classified by where its change goes, the most severe
    first;
  - the person's decisions, in one round;
  - record, `pdkit retro record`, and the drafts written for the plugin's own
    repository.
- **Dispatches** nothing.
- **The person decides** each candidate.
- **Leaves it** where it was: a retro moves no state.

### Outside the chain

- `/pd:doctor` — the environment, the hooks, and the gate's self-test.
- `/pd:sync` — the fork against upstream, and every worktree. Read-only.
- `/pd:editor`, `/pd:open` — an issue's tree in the IDE, or a directory in the
  file manager.
- `/pd:review-pr` — someone else's pull request, read by upstream's review
  skill through `pd-upstream-review`. Nothing is published, and no state moves.
- `/pd:knowledge` — the shipped knowledge base revised against recent work,
  periodically rather than per issue.
- `/pd:reset` — one issue started over: its record removed, not moved.
- `/pd:package-map`, `/pd:upstream-rules`, `/pd:worktree-kit` — loaded by what
  is asked as well as typed.

## Branches and returns

Each is a scenario of its own, with the commands and the sessions.

- **The quickfix route, and its escalation.** `/pd:quickfix` instead of a plan,
  then `/pd:preflight` and `/pd:pr`; a fix that outgrows the thresholds goes
  back to `triaged` with `pdkit issue escalate`, and `/pd:triage` runs again
  before anything else: the requirements derived from the issue, their R-IDs
  allocated, the route chosen again —
  [2 · A one-line fix](../02-one-line-fix.md). Escalate runs from `quickfix`
  alone: once the pull request is open, the way back is a rework. To plan the
  issue instead before `/pd:quickfix` has run, `/pd:triage` clears the route
  on your yes and chooses it again, R-IDs allocated on the new one: the move
  to `planned` refuses the quickfix route.
- **An answer instead of a diff.** From `new`, when triage finds it, from
  `triaged`, mostly through `/pd:diagnose`, or from `planned`, to `answered`;
  then `resolved`, `abandoned`, or on to the product work the answer implied:
  back to `triaged` through `/pd:triage`, which settles its requirements and
  route, or straight back to `planned` over the R-IDs a triage before the
  answer allocated — [6 · An issue that ends in an answer](../06-ends-in-an-answer.md).
- **A rework.** The reviewer rejected the approach: `pdkit issue rework`, back
  to `triaged` from `pr-open` or `review-in-progress`, and `/pd:triage` again
  before `/pd:plan` —
  [9 · The reviewer rejected the approach](../09-approach-rejected.md). From
  any other state it refuses before anything moves, and names what applies
  there; from a plan, going back to triage is the person's own move.
- **A re-cut.** An approved or published graph cut again, back to `sliced`, and
  approved again — [11 · Splitting an open pull request](../11-split-open-pr.md),
  [11a · Joining open pull requests](../11a-join-open-prs.md). Not
  `pdkit slice re-cut`, which reads the same graph from the slice branches
  where review fixes land, and takes no edge.
- **An amendment to the plan.** Raised in `/pd:exec`, `/pd:validate`,
  `/pd:audit`, `/pd:pr-sync` or `/pd:resume`; reviewed in `/pd:plan` when it
  adds or replaces tasks, approved by command, its tasks run in `/pd:exec`. No
  state moves — [7 · A pull request that has gone stale](../07-stale-pr.md),
  [15 · A task that has failed three times](../15-task-failed-three-times.md).
- **A round of fixes.** `/pd:audit`, `/pd:validate` or `/pd:pr` found
  something in the code: it is fixed in `/pd:exec` (in `/pd:quickfix` on its
  route), and the phase that found it runs again. No state moves. Before the
  cut the fix moves the tree the validation ran on, so `/pd:validate` runs
  again on it before the audit — [1 · A bug fix](../01-bug-fix.md).
- **Resuming.** Back after a break: `/pd:resume`, then `/pd:pr-sync` —
  [8 · Coming back after a break](../08-coming-back.md); a phase gone wrong
  rolled back to its checkpoint —
  [9 · Going back to the start of a phase](../09-approach-rejected.md#going-back-to-the-start-of-a-phase).
- **Abandoning, or starting over.** `abandoned` says the work was dropped, and
  why; `pdkit reset` forgets the issue, and triage starts it from nothing —
  [16 · Starting one issue over](../16-starting-over.md).

---

**The design** — [1 · The state machine](../../specification/01-domain-model.md#the-state-machine), [3 · Commands](../../specification/03-commands.md), [4 · Contracts](../../specification/04-contracts/README.md), [architecture · The lifecycle](../../architecture/03-lifecycle.md)

← [16 · Starting one issue over](../16-starting-over.md) · [Reference](README.md) · [What preflight actually runs](preflight.md) →
