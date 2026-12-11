# 3. Commands

[Specification](README.md) › Section 3

Every orchestrating skill is `disable-model-invocation: true`. Nothing starts on
its own.

Open Code reads no skills from a plugin's directory, so the plugin registers
them itself (`opencode/commands.js`): every `skills/<name>/SKILL.md` becomes the
command `/pd:<name>`, and only a skill without `disable-model-invocation`
becomes a skill too — one the model can load by its description. The key keeps
its meaning by deciding what is registered: an orchestrating skill exists only
as a command a person types, and the model is never offered it.

| Command | In | Out | State | Model | Gate |
|---|---|---|---|---|---|
| `/pd:doctor` | — | environment report | — | flash#low | — |
| `/pd:sync` | — | fork and worktree status | — | flash#low | — |
| `/pd:editor [<issue>]` | issue, or the current branch's | the issue's worktree opened in `editor.path` | — | flash#none | — |
| `/pd:open home\|issue\|tree [<issue>]` | target, issue | `$PDKIT_HOME`, `issues/<n>` or the worktree opened in the file manager | — | flash#none | — |
| `/pd:triage [<issue>]` | number/URL on the first line, any further lines as prior context; or nothing | with a number: `issue.md` including what came with the command, the R-set and route the person settled, each question with its answer, and the scouts' map in `research.md`. Without: a backlog shortlist, and nothing is written | `triaged`, from `new`, from `triaged` after a move back, or from `answered` for the product work an answer implied; or, with no route, `answered` or `abandoned` / — | sol#high | human: the rounds of questions, and the read-back before anything is written |
| `/pd:diagnose <issue>` | a triaged bug | the repro tree `repro-DESKTOP-<n>` on the base, thrown away; the loops pdkit ran there, with how often each went red on the reporter's symptom, and the outcome — reproduced, not reproduced, a cause outside this repository, or waived — in `diagnosis.json`, rendered to `diagnosis.md`. No code reaches the branch | — (what lets a new bug enter `planned`); `answered`, for a cause outside | sol#high + opus diagnostician | human: the hypotheses ranked in one round, the answer instead of a plan, a waiver |
| `/pd:plan <issue>` | issue; or a proposed amendment of it | `research.md`; `plan.md` with the design the person settled, the task files; `plan-review.md`, each critic's round with the person's decisions. For an amendment, its review and the decisions applied to it | `planned`, from `triaged` or `answered`, either with its R-IDs allocated | astra#xhigh + sonnet scouts, opus#xhigh critic, fresh | human: the design's questions in rounds, the read-back, each finding, and the approval |
| `/pd:exec <issue> [T*]` | issue/task | code, commits, `receipts/*`; the branch read on two axes — upstream's review of the whole branch in `self-review.json`, `pd-auditor`'s answer in `audit.md` with the person's decisions — and the commits that fix what they found; later, a round of fixes for what a later phase found | `implemented` | sonnet#high + sonnet workers, opus upstream review and sol auditor | — |
| `/pd:validate <issue>` | issue; or a validated issue whose branch moved off the tree its validation ran on; or, after the cut, one whose slice that ships the codified spec has files no series ran on | `validation.md` + artefacts; each step, e2e run and finish in `validation.json` with the commit and the tree it ran on, each finish with the steps it carried over from another tree | `validated`; from `validated` or after the cut, none — the run recorded on the new tree, once something ran on it | terra#medium | — |
| `/pd:audit <issue>` | issue | `audit.md`, upstream's review of the whole branch in `self-review.json`; no code — a finding goes back to `/pd:exec` | `audited` | opus#high + sol auditor and opus upstream review, fresh | — |
| `/pd:slice <issue>` | issue | `slices.md` — the PR graph | `sliced`, and again on a re-cut | opus#high + opus slicer, fresh | human: approval |
| `/pd:preflight <issue\|slice>` | issue/slice | pass/fail + output, kept in `preflight.json` | — (its run is what `pdkit publish` earns `preflight-green` from) | flash#low | — |
| `/pd:pr <issue> [slice]` | issue | branches, PR bodies, upstream's review of each pull request, open PRs; no code — a finding in it goes back to `/pd:exec` | `preflight-green`, then `pr-open`, both in `pdkit publish` | sonnet#medium + opus upstream review | **push gate** |
| `/pd:pr-status` | — | dashboard across open PRs | — | flash#low | — |
| `/pd:pr-sync <pr#>` | PR, and a maintainer's posted run of upstream's review | decisions in a round, kept by `pr decisions` → plan amendment → fixes by implementers → upstream's review of the pushed commit → `pr diff` → replies | `review-in-progress` once the decisions are kept; `pr-open` again through `preflight-green` at the push, or in its last step when nothing was pushed; `triaged` on a rework | opus#high + sonnet implementers and resolver, opus upstream review | human: the decisions, the amendment; **push gate** after the diff; replies |
| `/pd:resume <issue>` | issue | drift analysis, rebase, conflicts classified by what the plan decided, a change in code made again by its task, amendment | — | opus#high + opus conflict analyst, sonnet implementers, sol auditor when the rebase touched what the plan stands on | human: an amendment, the auditor's findings |
| `/pd:review-pr <pr#>` | PR | `reviews/<pr>.md`: upstream's review skill on it, in the comment format | — | opus#high + opus upstream review | — |
| `/pd:quickfix <issue>` | issue | fix, and upstream's review of it until nothing blocks | `quickfix`; `triaged` on an escalation | sonnet#high + opus upstream review | — |
| `/pd:close <issue>` | issue | the facts at the close, the rollup, worktree cleanup; the look back is `/pd:retro`'s, suggested before the finish | `merged`, or `resolved` for an answer | flash#low | — |
| `/pd:retro <issue>` | an issue with a record, in any state | the facts of its record (`pdkit retro facts`); candidate changes to the plugin, each classified, with its evidence and the change; `retro.md` with what the person decided and the accepted drafts, for the plugin's own repository. Nothing in podman-desktop | — | opus#medium | human: each candidate, in one round |
| `/pd:reset <issue>` | issue | what would go and what would stay; with `--confirm`, one issue forgotten | record removed, so `new` | flash#low | human: `--confirm` |
| `/pd:knowledge` | — | revision of `knowledge/` | — | opus#medium | — |

The State column is where a command leaves the issue. Every edge of the
machine, and the command or step that takes it, is the table in
[section 1](01-domain-model.md#every-edge-and-what-takes-it).

The Model column is the command's default — `model:` in its `SKILL.md`, in
short, with the effort as the variant after `#` — and the model of the agents it
calls, whose own defaults are in [section 5](05-agents.md). `opus` and `sonnet`
are `claude-agent/opus` and `claude-agent/sonnet`; `astra`, `sol` and `terra`,
`openai/gpt-6-astra`, `openai/gpt-6.1-sol` and `openai/gpt-6.1-terra`; `flash`,
`deepseek/deepseek-flash`. A command
checks its model against the ones Open Code can use and switches the session to
it for the phase; `options.models` in the plugin's entry overrides it.

## Phrase-triggered skills

Three skills carry no slash discipline and fire by meaning:

- `package-map` — "which package owns X", "which layer is responsible for Y"
- `upstream-rules` — fires when a commit or a new file enters the context;
  reminds about SPDX, scope, and squashing with `git reset --soft`
- `worktree-kit` — create / list / switch / clean up, copying `.env`, sharing the
  pnpm store

They live in the same directories as the orchestrating skills, so they are
registered as commands too and can be invoked explicitly (`/pd:package-map`),
with the same body and arguments; they name no model, so the command runs on the
session's. The only difference is frontmatter: they carry no
`disable-model-invocation`, so the plugin registers them as skills as well,
under the IDs `pd:package-map`, `pd:upstream-rules` and `pd:worktree-kit`, with
the description and the `when_to_use` lines joined into the one line the model
picks a skill by. A skill of the same ID in a person's or a project's skills
directory would replace the plugin's without a word, and `pdkit doctor` looks
for that.

---

← [2 · Plugin structure](02-plugin-structure.md) · [Contents](README.md) · [4 · Contracts of the key commands](04-contracts/README.md) →
