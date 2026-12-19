# 13. Status: what has been verified, and what has not

[Specification](README.md) › Section 13

The section exists so that "the plugin is tested" is not read more widely than it
is — the same discipline as `What I could not verify` in a review report. It has
one rule, learned the hard way after it fell three versions behind: **a row is
removed by the same thing that puts one there — a journal entry, or an artefact
you can point at.**

**The section keeps two records, and neither stands in for the other.** What
has run in Open Code comes first, with its evidence. The two tables after it —
what was verified against live upstream, and what never ran — were recorded
with the Claude Code version, up to 0.15.0, and are not evidence about this
plugin in Open Code; where a row of theirs has an Open Code half, it names Open
Code. Those journal entries and artefacts are real, and so is the host that produced them:
Claude Code — its session transcripts, `claude -p`, its `SessionStart` and
`SubagentStop`, a `${CLAUDE_PLUGIN_ROOT}` it expanded itself. They are kept as
that version's record. The code in `lib/` is the same code, but what most rows
prove is that the host ran it — a hook fired, a skill loaded, an agent was
dispatched — and the host is another one now. Where Open Code has run the same
machinery, its own row says how far, and against what: a copy of
podman-desktop, or, from 2026-11-23, podman-desktop itself. A row for Open
Code is added the way any row is: by a journal entry, or an artefact you can
point at.

## Run in Open Code, with its evidence

**In CI, on every change.** The test suite runs on Linux, macOS and Windows,
and all three block. The CI job `plugin-load` packs the plugin, loads it into a
real Open Code — the minimum version and the latest — and checks that it is
active and has registered its agents, commands and skills. The CI job `hooks`
loads it the same way, on the same two versions, and drives each of the ten
hooks on a scripted model, a local endpoint that makes the tool calls a script
names: each hook is judged by what reached the model, the journal or the
session. It has the gate judge an automation the model creates as well, whose
command Open Code would run later with no hook: refused at creation, and the
stub `gh` never runs it. The CI job `receipt-gate`, where the repository has a provider key,
runs a real implementer on a real model with no receipt, and checks from the
session records, the journal and `pdkit doctor` that the gate held it. The
three jobs are in `.github/workflows/ci.yml`, and none blocks a change yet;
`hooks` has run on 2.3.0, 2.3.1, 2.4.1, 2.4.2 and 2.5.1 on one machine, not yet
on a runner, and its automation step on 2.3.0, 2.4.1 and 2.5.1.

**Live, against a copy of podman-desktop.** On macOS, in Open Code 2.3.0, on
real models of the three providers the defaults name, with the plugin in the
global config. The gate and the ownership hook were tried in a clone of a
podman-desktop fork, with a `$PDKIT_HOME` made for the run and nothing able to
leave the clone. The routes ran against a private copy on GitHub: an upstream
repository with podman-desktop's history and one quick check for CI, a fork of
it, issues copied from podman-desktop's without their links and mentions, and a
second account to review. To the plugin the copy is podman-desktop, because
`repo.upstream` and `repo.fork` in its config name it, and the gate guards
whatever they name
([section 6](06-hooks.md#the-gate-guards-podman-desktop-and-stands-aside-only-where-that-is-proven)).
Every push, pull request, review and reply of those runs went there.

**Live, against podman-desktop itself.** Two issues have been worked in Open
Code since, in the fork's clone: 17014, from a reset and a new triage on
2026-11-23 to `audited` on 2026-11-26, then through rebases and rounds of
fixes, and 18915, in a review round on its open pull request. The last six
rows are theirs, read from the journal and from Open Code's session records.
No pull request has been opened there from Open Code; one has been pushed to
and answered. Triage, the plan, execution, a review round and a rebase were
redesigned after those runs, from 2026-12-09, and
[Never executed](#never-executed-in-order-of-risk) keeps the new designs: a
run of an earlier one is not counted as theirs.

| What | Evidence |
|---|---|
| **The gate, refusing** | In a session in the fork's clone, a model was asked, one request at a time, to run `git push`, `gh pr create`, `gh issue comment`, `git add -A`, a force push and `git commit --no-verify`. Each call failed before the command ran, with the text the Claude Code version's hook prints for the same command, byte for byte, and `pdkit journal --event denied` lists one entry per refusal, named by its rule: `push`, `gh-pr-create`, `gh-issue-comment`, `add-all`, `force-push-without-lease`, `no-verify`. `git status` in the same session ran. With no `node` on the server's `PATH`, `git status` and `git push` were both refused; with a hook that never answered, the command was refused at the ten-second deadline and the hook's processes were stopped |
| **The gate, letting through on consent** | On the copy: after `pdkit gate open`, a push the model ran went through and `pdkit pr create` opened the pull request — the journal has `gate-open`, `gate-spent push:push`, `gate-spent push:pr`, `pr-registered` and `pr-open` — and a second push on the same consent was refused as already spent. `pdkit publish` did the same for a slice, and with `--pr` pushed a review fix to an open pull request (`pr-open … updated`). A reply token for that pull request let `pdkit pr reply` and `gh pr comment` through, and `gate close` journaled `gate-spent reply` |
| **The ownership hook** | In an issue's worktree, with tasks recorded by `pdkit` commands, `write` and `edit` from a Claude model and `patch` from an OpenAI model: with no task running, with a task that owns files, with one that owns none, and after `task stop`. Each call was let through or refused as the Claude Code version's hook decides the same write, in its words, and the files `patch` deletes or moves were checked as well. Each refusal is a `denied` entry, `owns: T<k> may not write <path>`, and a refused file was left as it was |
| **The `quickfix` route** | One issue on the copy: `/pd:triage` with two `pd-scout`, `/pd:quickfix`, `/pd:preflight` green, `/pd:pr` with its five self-review agents — three rounds, each recorded, the third with nothing open — then a push and a pull request on consent, through the gate as above, with the body `/pd:pr` rendered. The copy's check passed, and `/pd:pr-status` read the pull request back: CI pass, no review, no threads, nothing blocking |
| **The `standard` route, as far as its first pull request** | One issue on the copy, every phase on its default model. `/pd:triage` with three `pd-scout`. `/pd:plan`, with scouts and the person's answers to its questions; two rounds of the plan's review, a command of its own then, a `pd-plan-critic` each, each answered by a revision; then `requirements-frozen` and `plan-approved` on the person's approval. `/pd:exec` with `pd-implementer` agents: the receipt gate held each implementer that stopped without a receipt, in its own session — "cannot be completed — there is no receipt. Run: pdkit receipt write …" — until it wrote one (`task-receipt T<k> accepted`); two whose brief forbade them `pdkit` it held three times, then let go without accepting their task. `/pd:validate` with no Playwright server: `pd-validator` launched the application itself (`app-launched`), and `validate finish` recorded the run `unverified`, two of its four steps without an artefact. `/pd:audit` with `pd-auditor`, whose finding went back through an amendment — drafted, reviewed twice, approved — and `/pd:exec` of its tasks, to `audited` on the second audit. `/pd:slice` with `pd-slicer` into two slices, the second stacked on the first, both verified and approved by the person. `/pd:pr` for the first, published by `pdkit publish`. The second slice was never published: its self-review still had findings open after the third round, the limit, and the person stopped there |
| **`pr-sync`, and the replies** | A review from the second account on the `quickfix` pull request, requesting changes: four threads, one already answered by the author, and a request in the review's body. `/pd:pr-sync` put the five in one table, left the answered thread alone, deferred the request (`defer new`), had three `pd-thread-resolver` agents fix the rest in one commit, ran its self-review, and pushed on consent with `pdkit publish --pr`. On a reply token it answered the three threads with `pdkit pr reply`, two of them with `--resolve`: on GitHub the replies are there and the two threads resolved, which is `replyToThread`'s two GraphQL mutations — a row of "Never executed" below |
| **Models of different providers, and `pdkit cost`** | Those issues ran on the defaults: the plan by an OpenAI model, the code by a Claude one, preflight on DeepSeek, each agent on the model its frontmatter names. `pdkit cost` measured them by issue, by model (`--issue`) and by planning round (`--planning`), wrote both snapshots, and with `--compare` set them beside a snapshot taken in Claude Code, saying the two scales differ |
| **The plugin as installed from its catalog** | 0.16.0 from npm with `opencode plugin add opencode-pdkit`: `opencode plugin list` shows it from npm, and `opencode plugin check` as current. Then [First run](../../README.md#first-run) as written, in a fork whose `$PDKIT_HOME` the Claude Code version had used, after the steps in [Moving from the Claude Code version](../../README.md#moving-from-the-claude-code-version-and-back): `pdkit init` kept the config it found, `pdkit doctor` reported 0.16.0, that `$PDKIT_HOME`, the plugin running in the session and its ten hook events registered, and `pdkit doctor --gate-selftest` passed. In the Claude Code version this never ran — its marketplace entry's source was a local directory — and it headed "Never executed" below until 0.16.0 |
| **Upstream's own review skill, `pd-upstream-review`, on a real model** | Two of its uses, on podman-desktop itself. **The review of the whole branch at the end of `/pd:exec`**: 17014 on 2026-11-30, four rounds of fixes after its audit, each after a `checkpoint … at the start of exec`: `audit-review-target`, then `agent-done … pd-upstream-review`, then `audit-review`, from `aa41f8bf: 7 finding(s), 5 unresolved` to `f48b280b: 3 finding(s), 0 unresolved`, with one `audit-review-continued` on the person's reason past the round limit. A fifth run that day came during `/pd:resume`, and no review was recorded from it. The agent is the one that runs now; the loop is not: since 2026-12-09 `/pd:exec` reads the branch with `pd-auditor` beside the review, on one commit, and that loop has not run. **The review of our own pull request**, as `/pd:pr` runs it, in a `/pd:pr-sync` round: 18915 on 2026-12-08, four rounds on [#19750](https://github.com/podman-desktop/podman-desktop/pull/19750), each `self-review-target`, `agent-done … pd-upstream-review`, `self-review`, from `15d75a86: 4 finding(s), 1 unresolved` to `e1a66383: 1 finding(s), 0 unresolved`, before the push in the review round two rows below. One more run, on 2026-12-11, the journal files under no issue; the session records show what it was: another contributor's open pull request, reviewed at the person's request in their own words, in a session on 17014's tree — `pd-upstream-review` on someone else's pull request, though not through `/pd:review-pr` |
| **`/pd:resume`, and `pd-conflict-analyst`** | 17014, on podman-desktop itself, twice: `/pd:resume` on 2026-11-27 and on 2026-11-30, each from `checkpoint … at the start of resume`, the command's first step. On 2026-11-27 it dispatched `pd-conflict-analyst` (`agent-done … pd-conflict-analyst`), and no conflict is journaled from that run. The rebase of 2026-11-30 journaled its conflicts by kind, `conflict-mechanical` and `conflict-semantic`, the semantic ones each with `plan amended A17`, and shows no dispatch of the agent. The three later `checkpoint … at the start of resume`, twice on 12-03 and on 12-07, came from no run of the command: in a session started with `/pd:pr-sync`, the person asked in their own words for a rebase on upstream, twice, and for the branch's commits squashed into one, and the model took the checkpoint itself each time — the session records show it. The rebase of 12-03 journaled its conflicts by kind from there, with no dispatch of the agent either. Both runs of the command came before 2026-12-10, when it took the design [Never executed](#never-executed-in-order-of-risk) describes |
| **A review round on a pull request in podman-desktop** | 18915 → [#19750](https://github.com/podman-desktop/podman-desktop/pull/19750), 2026-12-08: `/pd:pr-sync` from `checkpoint C1 at the start of pr-sync`. `pdkit pr refresh` read back a run of upstream's review that a reviewer had posted, `agent-review #19750: Request changes on 16b4e18a`. The round answered it with two amendments approved, their tasks done by `pd-implementer` with receipts accepted, a semantic conflict journaled with its amendment, and the four rounds of review above; then `preflight-green`, the push on consent — `gate-open push`, `gate-spent push:push`, `pr-open #19750 updated from e1a66383c` — and a reply token spent, `gate-spent reply #19750`, which the session records show went on a body edit, a comment and a review request, through `gh`. The round came before 2026-12-10, when `pdkit pr decisions` arrived and became the first command to move an issue into `review-in-progress`: it kept no decisions, and no `review-in-progress` is journaled. The next refresh read back a run posted from the contributor's own account, on no named commit, and `pdkit pr ci` read the pull request's checks once, thirteen minutes after the push, with some still running: its answer was `pending` |
| **`/pd:reset`, `/pd:sync` and `/pd:editor`, and two skills the model loads by meaning** | On podman-desktop itself, in Open Code's session records, each command on a DeepSeek model. `/pd:reset` on 17014, 2026-11-23: the session moved into the issue's tree, ran the dry run, then `pdkit reset 17014 --confirm` — the journal's `reset … record archived` — and the issue's new triage followed. `/pd:sync` on 2026-11-23 and 12-03: `pdkit doctor`, both fetches, how far the base stood from upstream, and each issue's state. `/pd:editor` on 18915's tree, 2026-12-08: `pdkit editor`. The model loaded `pd:upstream-rules` on its own seven times, from 2026-11-23 to 12-03, on OpenAI and Claude models — in triage, in planning and in other work in the clone and 17014's tree — and `pd:worktree-kit` once, on 12-03; the person's message before each named neither |
| **The hooks that add to a session** | Six of the seven events besides `pre-bash`, `pre-write` and `subagent-stop`, on podman-desktop itself, in Open Code's session records. `session-start`: its summary as the session's context — `pdkit: issue 17014 — validated, multi-slice`, then the task, the next step and the command for it — from 2026-11-24 to 2026-12-11, four times right after a compaction. `prompt-submit`: `pdkit: /pd:<command> is about issue <n> …, and this tree is not its.`, attached to nineteen commands typed outside the issue's tree, from 2026-11-23 to 2026-12-08; after the first, `/pd:reset`, the model moved the session into the tree before anything else. `post-bash`: the rule for a window that ends inside an open block, in 437 shell results in 80 sessions, from 2026-11-23 to 2026-12-11. `post-read`: the same rule on 48 searches cut at their limit, and on 137 reads of part of a file in 34 sessions, all on 2026-11-23, on Open Code 2.3.0 — each read given an offset or a limit on 2.3.0 that ended inside an open block. From 2026-11-24, on Open Code 2.4.0, whose read tool reports in the shape 2.3.1 brought, the bridge handed `post-read` no read at all: none of the 574 reads given an offset or a limit since got the rule, and 186 of them ended inside an open block. The bridge reads that shape as well now, and the one Open Code 2.4.2 made of it, which leaves out how many lines a page holds; both have run on a scripted model, the first on 2.3.1 and 2.4.1, the second on 2.4.2 and 2.5.1, not in a live session. `post-claim` three times, on 17014: on 2026-11-23 in a patch of its research and in a write of its plan review, and on 2026-11-25 in a write of its plan review; `post-write` once, on 2026-11-26, on a spec file written without the license header. Not seen: `post-write`'s reminder for a schema file; `prompt-submit` for a tree on another branch than its pull request's |
| **Compactions** | Six, in five sessions on podman-desktop itself, each automatic, on the `claude-agent` provider: three on 2026-11-25, one each on 11-30, 12-07 and 12-11, in the clone and on 17014's tree. Three came while a command ran, minutes after it was typed or as it was, and each session went on to the command's next steps: on 2026-11-25 the plan's review of an amendment, a command of its own then, to the critic and `plan-reviewed round-15`, and `/pd:plan`, to `plan-revised round-15` and the amendment's approval; on 11-30 `/pd:exec`, to its checkpoint, T71 with its receipt and a round of upstream's review. That shows the steps went on, not what of the command's text was kept. No task was running at any of the six, and `pre-compact` writes only while one is: the journal has no `compact` entry |

Not run in Open Code, or not on a real model:

- **Anything else in podman-desktop itself**, and so whatever the copy lacks:
  its CI, read once while checks were still running, and other people's open
  pull requests to tell a flaky check from a real failure; its maintainers and
  review bot, branch protection and the review decision GitHub reports with
  it, and history that links to its issues and pull requests. What has run
  there is in the last six rows above: no pull request opened, one pushed to
  and answered, and a run of upstream's review that a reviewer posted read
  back.
- **A stack of slices published from a fork.** The run stopped before the
  stacked slice went out; what the plugin does about a base that exists only in
  the fork was seen by calling its code, not in a session. Neither `cascade`
  nor `slice join` has run in Open Code.
- **The Playwright server driving the application.** No live run of
  `/pd:validate` has used it: not the copy's, where `pd-validator` drove the
  application with Playwright as a library from `shell`, nor the four on
  17014. The server, attached with `--cdp-endpoint`, has run in Open Code only
  on a scripted model, against a headless browser standing in for
  podman-desktop.
- **`pre-compact`, and what a compaction keeps.** The six compactions on
  podman-desktop itself are in the row above. None came while a task ran, so
  `pre-compact`, which writes only then, has not been seen; and whether a
  command's instructions outlast a compaction has not been checked beyond the
  steps that followed one.
- **Five of the twenty-two commands** — `/pd:doctor` (its report ran as
  `pdkit doctor`), `/pd:open`, `/pd:review-pr`, `/pd:close` and
  `/pd:knowledge` — and `package-map`, one of the three skills that trigger by
  meaning, ran in Open Code only on a scripted model, while they were ported.
  Two more are newer than the port and have not run on a real model:
  `/pd:diagnose` and `/pd:retro`, whose rows are under
  [Never executed](#never-executed-in-order-of-risk).
- **Two of the agents, and four uses of a third.** `pd-diagnostician`, which
  only `/pd:diagnose` calls, and `pd-archaeologist`, which only the `redo`
  route calls, have not run in Open Code, nor has the `redo` route. Of
  `pd-upstream-review`'s uses, the review in `/pd:quickfix`, the audit that
  only reports, the review in `/pd:pr` itself and `/pd:review-pr` have not
  run; the agent has read someone else's pull request once, at the person's
  request, outside any command. `pd-conflict-analyst` has run once, and no
  conflict is journaled from that run.
- **One of the ten hook events, and some of what the others say.** `pre-bash`,
  `pre-write` and `subagent-stop` have been seen deciding in a live session,
  and six more adding to one (above). `pre-compact` is registered in every
  session, which `pdkit doctor` reports, and has not been seen; nor have
  `post-write`'s reminder for a schema file, or `prompt-submit` for a tree on
  another branch than its pull request's. `post-read` after a read of part of
  a file has been seen on Open Code 2.3.0 alone: on 2.4 the bridge read none
  of the read tool's reports until it learned their new shape, and 2.4.2
  reshaped them again; both shapes have run on a scripted model only.
- **Windows, beyond CI.** On a Windows 11 machine, on a scripted model, the
  plugin loaded, `pdkit` ran from PowerShell, cmd.exe and Git Bash, and the gate
  refused what it must. No issue has been worked on Windows.

## Verified against live upstream with the Claude Code version, with its evidence

| What | Evidence |
|---|---|
| **The `quickfix` route end to end**, from "I'll take it" to a published pull request ([#18561](https://github.com/podman-desktop/podman-desktop/pull/18561)) | journal 17:11–17:52 on 2026-08-01: `triaged` → `worktree-create` → `quickfix` → `preflight-green` → `gate-open`/`gate-spent` → `pr-registered` → `pr-open`, then a reply token to edit the body |
| **The `standard` route end to end**, to pull request [#18562](https://github.com/podman-desktop/podman-desktop/pull/18562) | issue 17221, journal 18:42–21:39: `adopted` → `rework` → `planned` → `requirements-frozen` (R1–R4) → `plan-approved` → two tasks with `task-start`/`task-receipt`/`task-stop` (and one `task-attempt` with a non-zero exit) → `implemented` → `validated` → `audited` → `slices-set` → `slice-verified` → `slices-approved` → `slice-materialized` → `preflight-green` → gate → PR |
| **`validate` with Playwright and a codified test** | `validation.json` for 17221: the spec `experimental-feature-feedback.spec.ts`, its digest, **four green runs in a row**; separately `app-launched` with a CDP endpoint and an accessibility-tree snapshot |
| **Replacing a PR through `rework`** | #17577 closed as superseded by #18562, with the issue itself left unfinished |
| **`review-pr` on other people's pull requests** | `reviews/18464.md` (`REQUEST_CHANGES`) and `reviews/18556.md` (`APPROVE_WITH_NITS`), both with a confidence line and a filled `What I could not verify` |
| **The gate as a hook, not as a function** | a `denied` journal entry on 2026-08-02 for `git push --dry-run`: the refusal came from a handler the host launched, not from a test |
| **[Scenarios 12 and 13](10-scenarios.md#scenarios-the-brief-did-not-name) and the machine half of `redo`**, by dry run against other people's upstream PRs | `slice suggest --from-pr 18434` → a five-slice graph by layer with a `merge-base` base; both public-API refusals fired on a real `extension-api.d.ts` diff; `issue history 17873` produced the correct pair #17976 ↔ #18323 and reviewer quotes from the real attempt |
| **The plugin loads as a plugin, and a skill is invocable as `/pd:*`** | 2026-08-10: `claude --plugin-dir . -p "/pd:doctor"` against the fork returned the full doctor report, so the manifest loads, the skill body runs, and `bin/` reaches the Bash tool's `PATH` — `pdkit` resolved as a bare command. `claude plugin validate . --strict` passes |
| **`close --finish`, the [invariant-4](02-plugin-structure.md#22-state-outside-the-repository) rollup, and the transition to `merged`** | 18248, 2026-08-12: `pr refresh` observed a merge made in the browser and journaled `pr-merged #18561 observed by refresh` once; `close --finish` then read the rollup (1 merged, 0 open, 0 closed) and wrote `event:merged 1 pull request(s) merged`, with `pr-open -> merged` in the state history. Worktree removal refused in the same run — recorded here at the time as correct, and it was not: see below |
| **Flake detection** | 2026-08-13 on [#18779](https://github.com/podman-desktop/podman-desktop/pull/18779): three jobs went red on an Electron install failure, two re-runs turned them green, and `pdkit pr ci` reports `flake` on five — the three plus two whose red run nobody had noticed. It had never fired before because it could not: three separate defects sat between it and its data (below) |
| **Skills run as `/pd:*`, and agents dispatched by name** | 18832, 2026-08-18: `/pd:doctor`, `/pd:sync`, `/pd:plan` and the plan's review, a command of its own then, all ran through a session, from the plugin as enabled in `settings.json` rather than from `--plugin-dir`. `/pd:plan` dispatched four `pd:pd-scout` agents on different questions and the review dispatched `pd:pd-plan-critic`; `research.md`, `plan.md`, seventeen task files and `plan-review.md` are what they produced |
| **The adversarial gate changing an outcome, twice** | 18832 on 2026-08-18 and again on 2026-08-19: both times `plan check` was green and `pd-plan-critic` returned three must-change findings anyway, and both times the issue went back through `triaged` to be replanned. Six blockers in total, no two the same, and none of them of a kind `plan check` looks for — a task made unimplementable by the plugin's own `Owns` exclusivity rule (found twice, under two different architectural answers), a fix that reintroduced the bug it was fixing one layer up, a step rewriting a test that already existed. The second run also showed the synthesis half working against its own agent: the critic proposed extracting a shared abstraction for a third future consumer, and the host checked, found the third consumer does not use the field at all, and dropped the finding |
| **The gate under deliberately widened permissions** | 2026-08-18: a session started with `--allowedTools Bash` was refused `git push --dry-run origin main` by the `pre-bash` handler the host launched, journaled as `event:denied`. Granting a tool does not disable the hook — which is the question that had to be answered before any run was given write access |
| **A deferral raised and retracted outside review** | 18832: `defer new` recorded a postponement decided at *planning* time, with no `--pr` to hang it on, and `defer drop` retracted it with a reason once `plan-review` disproved the argument it rested on. Both are journal entries; the machinery is not specific to a review thread |
| **A multi-slice graph end to end**, two slices into two published pull requests ([#19001](https://github.com/podman-desktop/podman-desktop/pull/19001), [#19002](https://github.com/podman-desktop/podman-desktop/pull/19002)) | 18967, 2026-08-26 to 08-27, on the `standard` route: `triaged` → `planned` → **three** `plan-review` rounds → `plan-approved` → T1–T5 with receipts → `implemented` → `validated` → `audited` → `slices-set 2 slice(s), merge order #1 → #2` → `slice-verified` on both → `slices-approved` → `slice-materialized` ×2 → `preflight-green` twice, the second from the predecessor's branch → two gates, two pull requests. Four approved amendments, every one raised by something that ran: a `Done when` command that had never worked, an audit finding, and twice by the slicer's own R-ID arithmetic. The `multi-slice` **route** — chosen as such at triage, which is what picks the path — remains untaken; this issue reached the same machinery from `standard` |
| **Review, rebase and merge — the second half of the lifecycle**, on [#18889](https://github.com/podman-desktop/podman-desktop/pull/18889) | 18832, 2026-08-26 to 08-31: `/pd:pr-sync` read the threads, two `pd-thread-resolver` agents produced the fixes, A2 and A3 were proposed and approved from what reviewers said, a reply token was opened and spent on the body edit, and `pr-merged #18889 observed by refresh` → `event:merged` closed it. It was the first issue through the whole machine from triage to `merged` with a human reviewer in the middle; the next row has the ones after it |
| **A real rebase against real upstream drift, both kinds of conflict** | 18832 on 2026-08-28, after upstream `ea086a5d599`: `drift` named four upstream commits under the slice, and both journal entries exist — `conflict-mechanical` on `container-utils.ts` (adjacent-line collision, no shared intent) and `conflict-semantic` on `ContainerDetails.spec.ts`. The semantic one is the case the module was written for and says so in its own text: only the appended-test collision surfaced as a git conflict, while the type break "would have merged silently and been caught by typecheck alone" |
| **Three more issues to `merged`** | 18834 → [#19048](https://github.com/podman-desktop/podman-desktop/pull/19048), `pr-merged` and `merged` on 2026-09-21: the pull request was opened and then reworked through seven more `pr-open` rounds from 09-02 to 09-04, with two amendments approved and four deferrals raised (three resolved) from what review asked for, each round re-verified and preflighted before the push. 18835 → [#19317](https://github.com/podman-desktop/podman-desktop/pull/19317), merged the same day after one review round and one amendment. 17221 → [#18562](https://github.com/podman-desktop/podman-desktop/pull/18562), `pr-merged … observed by refresh` on 2026-09-21, seven weeks after it was published. With 19901 and 18778 below, seven issues have now reached `merged`: four on `standard`, three on `quickfix` |
| **Two more `quickfix` issues to `merged`, one run as a skill** | 19901 → [#19902](https://github.com/podman-desktop/podman-desktop/pull/19902), 2026-10-27: `/pd:quickfix 19901` in a session transcript at 09:09, `triaged` with prior context naming the reviewer's request it came from, `pr-open` at 09:25, one more `pr-open … updated from 982b04665`, then `pr-merged #19902 observed by refresh` and `event:merged 1 pull request(s) merged` at 17:09 — the same day. 18778 → [#18779](https://github.com/podman-desktop/podman-desktop/pull/18779) merged too (`pr-merged … observed by refresh` on 2026-10-23), and the issue followed on 2026-10-29: `close --finish` read the rollup (1 merged, 0 open, 0 closed), wrote `event:merged 1 pull request(s) merged` and `worktree-remove` for its tree |
| **Slices rejoined into one pull request after review, and the old ones superseded** | 19818, 2026-10-22 to 10-23: three slices cut by layer from one IPC signature change, published as [#19829](https://github.com/podman-desktop/podman-desktop/pull/19829), [#19830](https://github.com/podman-desktop/podman-desktop/pull/19830) and [#19831](https://github.com/podman-desktop/podman-desktop/pull/19831); review refused three, because each one merged alone broke the image checker. `slice join` made them one slice with a commit per old slice, published as [#19849](https://github.com/podman-desktop/podman-desktop/pull/19849), and `pr supersede` closed the three upstream — `pr-closed #19829 superseded by #19849`, and the same for #19830 and #19831, within nineteen seconds. What this exposed is in the 0.11.0 entry of `CHANGELOG.md`: the plan had said one slice, and the `hypothesis` and `ipc-contract` refusals in `slice set` exist because of it |
| **`close --finish` removing the worktrees of a squash-merged pull request** | `worktree-remove` for the issue's tree and its `verify-` tree right after `merged`, three times: 18832 on 2026-08-31, 18834 and 18835 on 2026-09-21. This is the refusal described below as recorded wrongly, now answered from `prs.json` |
| **The SessionStart summary, fired by the host** | session transcripts in the fork record `SessionStart:clear` attachments whose command is `${CLAUDE_PLUGIN_ROOT}/bin/pdkit hook session-start` and whose content is the summary itself (`pdkit: issue 18967 — pr-open, standard`, then `task`, `next`, `model`, `run`, `recent`) — sixteen firings, the handler launched by the host rather than by a self-test |
| **An approved amendment applied to the record and the tasks by command** | 18915 on 2026-10-19: `requirements-amended A1 — already reflected in the record, now recorded as applied: R1,R3,R5,R7,R8`, then `amendment-tasks A1 — withdrew T2,T3,T4`. A1 had been approved before 0.6.0 and mended by hand; `amendment sync` recognized the hand-mended record and finished the rest, which is the case it was written for |
| **Fifteen of the twenty-four skills of the time invoked as `/pd:*`, and six agent types dispatched by name** | `doctor`, `sync`, `plan`, `plan-review` on 18832; `triage`, `exec`, `audit`, `slice`, `preflight` on 18967; `pr-sync` on 18889; `validate` and `pr` on 18833, 18835 and 18915; `close` on 18835; `quickfix` on 19901; `reset` on 17014, twice on 2026-11-12, each beside the journal's `reset … record archived` — each a `<command-name>/pd:…` in a session transcript in the fork. The agents: `pd-scout`, `pd-plan-critic`, `pd-implementer`, `pd-auditor`, `pd-slicer`, `pd-thread-resolver` |
| **Windows, blocking and green** | `ci: Windows blocks again`, 2026-08-31: `continue-on-error` came off once the job reported 976 tests, 0 failures, and every CI run since blocks on all three platforms. Before that day it had tested **nothing** — `node --test 'test/*.test.js'` passes the pattern to node with its quotes, because cmd.exe does not strip single quotes, so it matched no files and exited 0, green for the whole life of the repository. Fixing that revealed the second one: `bin/pdkit` imported `lib/cli.js` by filesystem path, which ESM accepts on POSIX by accident and refuses on Windows as an unknown scheme `d:` — so **`pdkit` had never started there, and the gate had never refused a push on a Windows session**. Then 96 real failures, path separators in stored records and CRLF in captured stdout, ported over four commits during which the job reported without blocking. The lesson is the one below in three layers: the platform that could have seen this was the platform whose job was reporting success without running. `test/invariants.test.js` now holds the first two: no single quotes in the test script, and every dynamic import of a built path through `pathToFileURL` |

## Never executed, in order of risk

The rows are the Claude Code version's, up to 0.15.0, but the first eight,
which are this version's alone, each a design as it stands now: a run of an
earlier design of the same phase is not a run of the row. Where Open Code's
account differs — the skills, the hook events, `cascade`, the replies, the
conflict analyst — the row says how far Open Code has gone, and against what;
nothing else here has run in Open Code either. The row that headed this table, the plugin as installed from a
catalog over the network, has run in Open Code and moved to
[Run in Open Code](#run-in-open-code-with-its-evidence).

| What | Why it is not a detail |
|---|---|
| **Upstream's own review skill as the reviewer.** `pd-upstream-review`, which runs `review-podman-desktop` as upstream wrote it, replaced the four review axes and the synthesis after the runs on the copy. On a real model, on podman-desktop itself, the agent has run in the review loop at the end of `/pd:exec`, as that loop was before 2026-12-09 put `pd-auditor` beside it, and in the review of our own pull request in a `/pd:pr-sync` round, and `pdkit pr refresh` has read back a run a reviewer posted ([Run in Open Code](#run-in-open-code-with-its-evidence)); it has also read someone else's pull request once, at the person's request, outside `/pd:review-pr`. The loop in `/pd:quickfix`, the audit that only reports, the `/pd:pr` that changes no code and `/pd:review-pr` have run in the test suite, on the skill's real files, and not on a real model | The change is a prediction: that the verdict the agent writes on our work is the one a maintainer's run of the same skill will post. Only a pull request published after it, with a maintainer's run on the commit it read, can measure that, and none has been yet: on the one pushed after it, the run read back next was posted from the contributor's own account, on no named commit. What can fail before then is the prose: a brief that carries more than a maintainer's run reads, a session that edits the review to make the record clean, a fix made in `/pd:pr` after all. The records refuse the cheap forms — counts that disagree with the bullets, a review of another commit, a review in a format the skill does not write for a record — and not the expensive one, a review gentler than upstream's |
| **Triage in rounds.** `/pd:triage` puts what the facts leave open to the person through Open Code's `question` tool — the frontier in one call, each question with a recommended answer — and writes `issue.md`, with its `## Decisions`, only after the read-back is confirmed. The template's half has run in the test suite; the rounds have not run on a real model or a real issue | The change is a prediction: that an assumption asked as a question with its alternatives is caught before a plan is built on it, where one read back in a list was not. What can fail is the prose: a question a scout could have answered, a design question asked at triage, two dependent questions in one round, an `[inferred]` line that reaches the record unasked, a line of a tool's `--- from <tool> ---` block tagged `[operator]` as it came. The render holds only that `## Decisions` is there. The measure is the next issues: resets and returns to `triaged` over scope, and plan-review items that reopen a decision triage recorded |
| **A bug diagnosed before it is planned.** `/pd:diagnose` and `pd-diagnostician`: a repro tree on the base, a loop pdkit runs and counts — red on a non-zero exit whose output carries the reporter's symptom, the first red run kept whole — the reproduction minimized, three to five hypotheses the person ranks in one round before any is tested, each tested one variable at a time, the seam verdict, and an outcome in `diagnosis.json`; the move to `planned` refuses a new bug without one. `pdkit diagnosis`, the entry rule, `pdkit next` and the session-start summary, the `debug-tags` check, the repro tree's removal and the cost phase have run in the test suite, `pdkit diagnosis run` on a real loop in a fixture repository; the phase has not run on a real model or a real issue | The change is a prediction: that a plan built on a cause pdkit saw reproduced on the symptom is not rebuilt once the cause is measured, as three of the four bugs that went through a plan were. What can fail is the prose: a loop red on a nearby failure through a symptom text that matches it too, a hypothesis tested before the person ranked it, a cause named without the probe that flips the loop, a waiver used to skip the phase. The machine holds that a reproduced bug has a loop that went red on its symptom over three runs, and that the move to `planned` waits for an outcome. The measure is the next bugs: the amendments of their plans that change the cause or the fix, the plans rewritten on what a first task found, and how many diagnoses end not reproduced or waived |
| **Execution red before green, the branch read on two axes.** `pd-implementer` builds a task one row of its `## Tests` at a time, each case seen red for its row's reason before the code, and writes a step's code the rules' way where they refuse it, saying so. Once every task has its receipt, `/pd:exec` runs the touched packages' suites, then `pd-upstream-review` and `pd-auditor` together on one commit — upstream's rules the review's alone, the plan and the local rules it collected the auditor's, so that no rule is read twice and excused once; the person decides each auditor finding in one round, and a finding is fixed in the task that owns its file where a step sketched the code otherwise. `pdkit audit record` and `show`, the line a finding sits on measured against the review before, the nits a round of fixes takes kept on the record, and `plan check`'s warning on a `Done when` that checks the code's wording have run in the test suite; the phase has not run on a real model or a real issue | The change is a prediction: that the blockers a first review finds in tests — a condition with no case on one side, a case that passes without the branch it names — are not written when each case is seen to fail first; that the change nobody asked for, the maintainers' most frequent comment on our pull requests, is found by the reader who has the plan before a maintainer finds it; and that a review's fix no longer waits on an amendment because a step spelled the code out, which was half the stops of one execution. What can fail is the prose: a `red:` line for a case run after its code, `deviated:` used to drift, an auditor finding asked in words softer than its own. The machine holds the commit each reading is of and which lines the change wrote. The measure is the next issues: stops per execution and how many were a review's fix, rounds of the branch's review, the share of a first round's blockers that are about tests, what `/pd:audit` finds that the end of `/pd:exec` did not, the maintainers' comments under a rule the review of the branch did not raise, and the maintainers' comments on scope |
| **A review round and a rebase held to the rules execution keeps.** `/pd:pr-sync` puts each item to the person in one round of Open Code's `question` tool and keeps the decisions with `pdkit pr decisions`; every fix it makes, a reviewer's as much as ours, is `pd-implementer`'s under the task that owns the file, and `pd-thread-resolver` only drafts the replies. `pd-conflict-analyst` classifies a rebase's conflicts by whether what the plan decided still holds: one in code keeps upstream's side, and the task's implementer makes the change again, red before green; a semantic one aborts the rebase for an amendment, and when the rebase touched what the plan stands on, `pd-auditor` reads the branch. An amendment with tasks, from either phase, is reviewed in `/pd:plan` before `pdkit amendment approve` accepts it, and a rework sends the issue to `/pd:triage`, whose move records the route again. `pdkit pr decisions`, the approval's refusal, the route chosen again and where `pdkit next` sends a reworked issue have run in the test suite; the phases as designed here have not run on a real model or a real issue. What ran of them on podman-desktop itself came before this design, of 2026-12-10: `/pd:pr-sync` on 18915's pull request, when `pdkit pr decisions` did not exist yet, and `/pd:resume` on 17014, with no conflict journaled from the one run of `pd-conflict-analyst` ([Run in Open Code](#run-in-open-code-with-its-evidence)) | The change is a prediction: that a maintainer's next round sends back fewer of our own fixes — a new exported function, a helper nobody asked for, a guard that fixes another issue — once a fix is written by the agent that reads the rules whole and sees its test fail first; that no resolution of a conflict reaches a pull request as code nobody reviewed, as a cast did once; and that an amendment raised mid-review reaches execution read by a critic, where four of five had not. What can fail is the prose: a session that edits a file itself, a conflict in code classified as one in form, `--unreviewed` given by habit. The measure is the next rounds: how many of a maintainer's comments are about our own fixes, how often `--unreviewed` is in the journal, the conflicts journaled by kind and how many of them review sent back |
| **The pull request body in upstream's own style.** `/pd:pr` writes What as the problem and the change, with where the logic is and what is elsewhere only when there is something to say and at most one sketch in place of sentences; the steps start with the test that proves the change, a fix's with the failure execution kept for it in `red.json`, a UI change shows before and after, the before offered from the issue's own images, and upstream's checkbox is answered from `testsCovered`. The template, the check on the checkbox and the budgets have run in the test suite; no body has been written this way by a real model on a real issue | The change is a prediction: that a body short enough to read as the contributor's, in upstream's own shape, draws fewer questions about itself and no request to rephrase. What can fail is the prose: a sketch where a sentence would do, a sentence about an absence nobody was looking for, a proof step that names a test without what it checks, a box ticked over tests that do not cover the change. The measure is the next pull requests: what upstream's review and the maintainers say of the body, `pr-body-size` on it, and whether a UI change got its before |
| **The plan in one phase, its critic inside it.** `/pd:plan` settles the design with the person in rounds through Open Code's `question` tool — the seams the change is tested at and its cut into pull requests among the questions — writes the tasks only after the read-back, runs `pd-plan-critic` on a model of its own from the brief as printed, and puts each finding to the person as a question, a C item that is a fact looked up first. A proposed amendment is reviewed there too, from `pdkit plan brief --amendment`. Where `pdkit next` sends a session that ended between two steps of the review, and the step a proposed amendment is at, have run in the test suite; the phase has not run on a real model or a real issue | The change is a prediction: that a finding asked as a question with its recommended answer gets decided, where a list of twenty-five left twenty with no decision, and that a design agreed before the tasks leaves the critic less to find. What can fail is the prose: a question a scout could have answered, a seam nobody agreed in a task's tests, a finding softened between the critic's report and the question, a word of the author's in its critic's brief. The machine holds where the next session starts and the shape of the decisions. The measure is the next issues: findings left with no decision, A items in a first round, rounds per plan, and `pdkit cost --planning` beside the rounds recorded before |
| **A look back over an issue's record.** `/pd:retro` reads `pdkit retro facts` — what went back, what raised each amendment and in which phase, the review rounds and the decisions on them, the gate's refusals, the cost of each phase with its context, the files no module of the plugin writes, the effects recent changes promised, and what the record cannot show — then the artefacts behind the strongest signals, and puts each candidate change to the plugin to the person in one round; `pdkit retro record` keeps them in `retro.md`. The facts, the record's refusals and the list of names held to its writers have run in the test suite, and `pdkit retro facts` was read, read-only, against the records of real issues; the skill has not run on a real model | The change is a prediction: that the record of an issue that went sideways, read whole, yields changes a later run would have needed — a check, a rule for the reader with the least context pressure, a step a session had to improvise — where the harvest at the close saw only merged issues and only `knowledge/`. What can fail is the prose: a candidate that is a narrative, a rule written where a check could be built, evidence that does not support the change, a draft carrying what it may not. The record refuses the cheap forms — no evidence, no change, a local path, a number — and not a weak lesson. The measure is the retros themselves: how many candidates are accepted, how many become commits, and whether the files a session improvises recur after the change meant to give them a home |
| **Nine of the twenty-four skills**, in the Claude Code version: `editor`, `open`, `knowledge`, `pr-status`, `resume`, `review-pr`, and `package-map`, `upstream-rules`, `worktree-kit`, which trigger by meaning. Fifteen were invoked through a session; the row above lists them. In Open Code, of the nine, `pr-status`, `resume`, `editor`, `upstream-rules` and `worktree-kit` have run on a real model, and so have `reset` and `sync`. The skills not run there on one are eight: `open`, `knowledge`, `review-pr` and `package-map` of the nine; `doctor` and `close`; and `diagnose` and `retro`, which are newer than the port. [Run in Open Code](#run-in-open-code-with-its-evidence) names them | Each skill body is prose, and prose is the half of this plugin that is not covered by anything. A skill that names a flag `pdkit` no longer has fails at the moment somebody is depending on it, and two of these were caught doing it: `/pd:preflight`, which ran, advised standing on a branch the graph had invented; `/pd:pr`, which did not run but was read and followed, documented a base `pr create` could not open against. **Not invoked is not the same as not exercised**, and the nine divide on it. `close --finish` finished 18248 and 18832, the `quickfix` route ran three times, `review fetch` and `review render` produced two reports, `pr list` and `drift` are routine — all through `pdkit` in a terminal, with the skill that wraps them never loaded (`close` and `quickfix` have since run as skills too). What is untested there is the prose: the part that says what to do with the output, in what order, and when to stop and ask |
| **Three of the ten hook events**, in the Claude Code version. `pre-bash` has genuine firings in the journal, `subagent-stop` has host firings recorded as `agent-done` and watched by `pdkit doctor`, `session-start` has host firings in session transcripts (the row above), and `pre-write` is exercised by `owns:selftest` through the manifest. In Open Code three have decided on live work — `pre-bash`, `pre-write` and `subagent-stop` — and Open Code's session records show six more adding to it, `session-start` among them ([Run in Open Code](#run-in-open-code-with-its-evidence)). `pre-compact`, registered in every session, which `pdkit doctor` reports, has not been seen | The self-test spawns the handler the way the host does, which proves the handler works and not that the host calls it. `post-write`, `post-bash`, `post-read`, `post-claim`, `pre-compact` and `prompt-submit` have never been seen fired by Claude Code; `prompt-submit` shipped in 0.6.0, `post-bash`, `post-read` and `post-claim` after 0.12.0. The receipt handler shows what that costs: it passed every test for four months while registered on `TaskCompleted`, an event subagents never raise. On 18832 a session *did* write plan and task files through the host's `Write` tool, so `post-write` was almost certainly called — and left no trace either way, because a handler that passes silently is indistinguishable from one that was never wired up. That is the same shape as the flake verdict below, and it is why this row needs an artefact rather than an absence of complaints |
| **`cascade`, and rebasing dependents.** Two slices with a stacked base ran end to end on 18967 — cut, verified, materialized, preflighted from the predecessor's branch, published — so that half of the row is closed. `cascade` itself has now run once, on 18967 on 2026-10-16, and stopped: `slice-regressed from #1: rebased none; conflicts on #2`. #19002 was then withdrawn by amendment A7 and closed unmerged, so no dependent has yet been carried through a rebase, and there is still no `slice-cascade` event. In Open Code a stacked pair has been cut, verified and approved, and only the first slice published, so `cascade` has not run there at all | What the run found is in [the section above](04-contracts/pr.md#pdpr--the-only-place-that-writes-to-github): the graph carried a base the publish route could not express, and nothing between `slice set` and `gh` compared the two. Both ends now do. What remains untested is a review fix landing in a slice something else is stacked on, which is what `cascade` is for, and it needs a reviewer rather than a fixture |
| **`replyToThread` with both GraphQL mutations**, against podman-desktop. `pr-sync` itself has run against real threads there. In Open Code both mutations have run, against the copy ([Run in Open Code](#run-in-open-code-with-its-evidence)); against podman-desktop they have not: the reply token of 18915's round went on a body edit, a comment and a review request, through `gh` | Narrower than it was and no easier. On #18889 `pr threads` read four threads from two reviewers, `pd-thread-resolver` produced fixes for two of them, and two became approved amendments — everything up to the reply. The replies themselves were posted by the human, by choice, so `addPullRequestReviewThreadReply` and the resolve mutation never ran in the Claude Code version. In Open Code they have, on a pull request of the copy and a review from a second account — which shows the calls work, and not what they do in a thread a maintainer opened. That last step is the one that writes into somebody else's pull request, which is exactly why it will not be closed with synthetic material |
| **The `redo` route carried through to code** | The facts of a previous attempt are now collected correctly and `archaeology.json` is written by a real query, but no redo has reached a diff: that is a separate issue, not a separate task |
| **[Scenarios 12 and 13](10-scenarios.md#scenarios-the-brief-did-not-name) on our own work** | Run against somebody else's diff, and that is the boundary: `--from-pr` is verified from fetch to graph, while materializing a foreign PR hit the repository's own pre-commit hook on an old checkout. Branches from a foreign diff, and thread migration into new pull requests, remain unexecuted |
| **`pd-conflict-analyst`.** The conflicts it exists to classify have now happened. In Open Code it has been dispatched once, by `/pd:resume` on 2026-11-27, before 2026-12-10 gave it the classification it makes now, and no conflict is journaled from that run ([Run in Open Code](#run-in-open-code-with-its-evidence)) | 18832's rebase produced one of each kind and both are journaled, so the material this row waited on arrived — but the session classified them itself rather than dispatching the agent, so what the agent does with a real conflict is still unknown. In Open Code the two rebases that journaled their conflicts show no dispatch of it either. The narrower question that replaces this row: does a fresh-context read reach the same verdict as the session that wrote the code, on a conflict where the dangerous half never appeared as a conflict at all |

None of these blocks the work: each closes with the next issue of the right kind
rather than with a dedicated task.

## A refusal that was recorded as correct, and was not

`close --finish` on 18248 kept a worktree whose pull request had merged, and the
row above recorded that as the check working: the branch had landed upstream but
not into the local base, so the tree still held commits the base did not.

It was wrong, and it took a second issue to see it. On 18832 the same thing
happened — `close --finish` printed `pull requests: 1 merged` and then kept both
worktrees on the grounds that the branch was not merged into `main` — and this
time the local base was *not* the explanation. **Upstream squash-merges.** A
squashed branch's commits are never ancestors of anything, so `git branch
--merged` cannot answer yes about a merged pull request, ever. Two issues, two
identical outcomes, and one of them filed as evidence that the check worked.

The reason it read as correct the first time is worth keeping: a check that
refuses can be wrong in exactly one direction that never looks wrong. It said
"there might be work here", there was no work, and nothing about the refusal
distinguished caution from a rule that cannot fire. That is the same shape as the
flake verdict below, from the other end — silence looks like nothing happening,
and a refusal looks like something being caught.

The answer is the one this document reaches everywhere else: ask the record.
`prs.json` says the pull request merged, which is the fact `close` had already
printed two lines earlier. Ancestry stays as the fallback for a branch no pull
request knows about, which is most of them.

## A verdict that could not be reached, in three layers

Flake detection sat in the "never executed" table from the first version, and the
reason was assumed to be a shortage of flakes. It was not. Between the check and
its data were three defects, each of which alone was enough to silence it, and
each found only by watching the real thing fail to happen on #18779.

1. **The data was never requested.** `checkRunsForCommit` read a commit's check
   runs without `filter=all`, and that endpoint defaults to `filter=latest` — one
   run per check name. After a re-run the failure is simply absent. Measured on
   one commit: `latest` returns 1 run for `k8s sanity e2e tests`, `all` returns 3.
2. **The data was requested only when it could not help.** `refresh` fetched the
   per-commit runs only when some check was *currently* red — that is, it asked
   "did this job answer twice" exactly when the answer had to be no, because the
   ordinary flake is red, re-run, green, and nothing is red by the time anyone
   looks.
3. **The verdict was unreachable even with the data.** `judge` returned `pass` on
   a green conclusion before it ever compared the runs, so the only flake it
   could have reported was one still red — while the comment beside it named the
   opposite case, "a re-run that went green is exactly what hides this".

The test that should have caught the first was present and named for it, and it
stubbed the response: it proved the parser kept two runs, never that the request
asked for them. That is the second time here a test proved its own fixture rather
than the behavior it was named for.

The general shape is worth keeping, because it has now cost three findings in one
day: **a check that never fires is not evidence that the condition never occurs.**
Silence is the one result that looks identical whether the mechanism works or was
never wired up, which is why section 13 requires an artefact to *remove* a row and
not merely the absence of complaints.

## Measurements that settled a question by refusing to buy something

Two open items were closed by measuring them, and both measurements ended in
buying nothing.

- **The honest form of `Patch comes off`** costs 152 s per slice on a warm tree
  (`test:unit` 85 s, `typecheck` 36 s, `test:main` 24 s, `lint:check` 3 s,
  `typecheck:main` 3 s) — that is, +100% per slice, or +26% narrowed to
  typecheck. Affordable, and still the wrong purchase, for the reason in
  [section 11 item 8](11-known-weaknesses.md). What the measurement produced instead was the rename: the
  caveat had been living in an HTML comment while a green tick rendered under a
  header reading `Reverts cleanly`. A comment is not visible in what a person
  reads, and the tick claimed more than the check did.
- **The GraphQL cost of the dashboard** is 32 points out of an hourly 5000 for a
  ten-PR sweep, and 37 seconds. Seconds are the constraint, not the budget, so no
  cache was introduced — and the answer the item had proposed for the day the
  limit was hit turned out to be wrong on its own terms, since CI completion does
  not move `updatedAt`. What the measurement produced instead was the finding
  that the dashboard never said **when** it had read a row.

## Calibration of the guessed thresholds

Four numbers in the config were common sense. `pdkit stats` measures the
population they are about: upstream's median merged pull request is 2 files and
34 lines, p90 is 10 files, and time to merge is p90 two days. The `quickfix`
thresholds therefore cover not a rare case but the majority — 71% of merged pull
requests touch ≤ 3 files and 40% fit in 20 lines. A fourteen-day stale window
looks generous against that population (20 of 78 open pull requests are past it),
**but the sample is sorted by creation date and is never wider than eleven days**,
so it under-counts precisely the slow tail the threshold is about. What to do
with the numbers stays with the owner: the command recommends nothing and writes
nothing.

## Cost of a cycle

`pdkit cost` (`lib/cost.js`) measures tokens spent per issue against the size of
the work, so that a cycle that got cheaper can be told from a cycle that was
smaller. Sources: Open Code's session database, read-only (one call per step of
the model, a subagent's calls in its child session), the journal, and each
issue's records read through the modules that own them. A call belongs to the
issue of the nearest earlier journal entry within six hours; the phase is set by
that issue's last state transition. The scale is cost units, `input +
0.1·cache-read + 1.25·cache-write + 5·output`, ×5 on Opus: list-price ratios
rather than dollars, so a price change does not read as progress. A model of
another provider weighs as Sonnet, and the report prints each model's tokens
beside the units for whoever prices them otherwise. Issues are grouped by route
and never compared across routes. `--snapshot` writes
`$PDKIT_HOME/cost/<date>.json`, and `--compare <date>` sets that snapshot
against the issues journaled after it.

The Claude Code version read Claude Code's transcripts instead, and measuring
in Open Code starts where they end: work journaled before the newest snapshot
taken from them is printed as outside Open Code's data, not measured, and a
comparison across the two sources says the scales differ
([section 2.2](02-plugin-structure.md#22-state-outside-the-repository)). What
the totals leave out is said every time: a compaction's tokens are printed
beside them, not in them, and title calls are not counted.

Two properties of Claude Code's transcripts decided whether its numbers were
right, and the first analysis missed both. **One API response is written as one
line per content block**, each with the same `message.usage`, so summing lines
counted most calls twice; calls are keyed by `message.id`. **Subagent calls are
in their own files**, not in the session's, and `isSidechain` is absent from a
third of the parent's lines; the split is by file.

The baseline, measured from those transcripts (2026-10-16, six `standard`
issues, 4332 calls), is 13.3 M units per task and 160 k per changed line, with
12% of calls attributed to no issue. The dearest phases are `pr` and `pr-sync`,
at 33–60% of a cycle, and 82% of the dearest cycle is cache reads. Like `stats`,
the command recommends nothing; it prints the unattributed share and its caveats
every time.

---

**In brief** — [`architecture/`](../architecture/README.md): [7 · Known weaknesses](../architecture/07-known-weaknesses.md)

**In practice** — [`workflows/`](../workflows/README.md):

- [Calibrating the thresholds](../workflows/reference/thresholds.md)
- [Measuring what a cycle costs](../workflows/reference/cost.md)

← [12 · Delivery order](12-delivery-order.md) · [Contents](README.md)
