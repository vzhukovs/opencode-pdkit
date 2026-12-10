# `/pd:retro <issue>` — a look back over one issue's record, for the plugin

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:retro`

The issue that went sideways is the one with the most to teach — reworked,
reset, abandoned, amended again and again — and its record says where. Until
this command nothing read it: `/pd:close` proposed lessons only for
`knowledge/`, only when an issue merged, and only from what `pdkit close`
reports. The strongest sign of a missing step was on disk and unread: files a
session made at the top of an issue's directory because the plugin had no home
for them — reproduction notes, a baseline and its measurements, a list of
frozen interfaces, reply drafts, a copy of a record taken before editing it by
hand. One of those, reproduction notes, is what [`/pd:diagnose`](diagnose.md)
came from, found by reading the record by hand. And the changes made from such
readings each promised effects to measure on the next pull requests, which
nothing measured.

After the retro skill of mattpocock/skills. **It changes the plugin's
environment, never podman-desktop's code, and it is not a transition**: it runs
on any issue with a record, whatever its state, and moves none.

**The facts are pdkit's, the judgment the model's, the decision the person's.**

`pdkit retro facts --issue <n> [--json]` reads the record in `$PDKIT_HOME`, each
part through the module that owns it, and the cost of the issue's Open Code
sessions through `lib/cost.js`. Facts only — no score, no verdict, no ranking:

| Fact | From |
|---|---|
| the moves that went back: reworks, re-cuts, escalations, resets, an abandonment | the state record's history; the journal's `reset` entries |
| each amendment: its status, what its `Raised by:` line names — a stop report, a review, our review of the branch, upstream drift, a validation or audit finding — and the phase it was proposed in | the amendment files; `amendment-proposed` in the journal, placed in a phase as `pdkit cost` places a call |
| plan review rounds, their items by letter and the decisions on them | the review files, as `pdkit cost --planning` reads them |
| stop reports, failed captures, unblocks with their reasons; red lines, and the live tasks owning code that kept none | `stops/`, the journal, `red.json`, the task files |
| our reviews by upstream's skill — the whole branch and each pull request — per round: findings and how many stayed open; the latest one's blockers, nits and questions | the journal's rounds; `self-review.json` |
| the maintainers' posted runs of the same skill, the review state on GitHub as last read, and what the person decided in each review round | `prs.json`; `agent-review` in the journal |
| deferrals opened, resolved, dropped; the gate's refusals, by rule | the journal |
| the diagnosis: the nature, the outcome, the loops, and the amendments proposed after it | `issue.md`, `diagnosis.json`, the journal |
| the cost of each phase, with its average and peak context | Open Code's session database, through `lib/cost.js` |
| the files and directories at the top of the issue's directory that no module of the plugin writes | the directory, against the one list in `lib/issue-files.js` |
| the effects recent changes promised: a body's size against the `pr-body-size` budgets, what the UI section of a body showed, the auditor's findings and the decision written for each, under it or on a line that names it in a section after the answer | `preflight.json`'s runs that had the body; `audit.md` |

**What the record cannot show is said, never left out.** Session transcripts
are not read in this version, so a tool error, a retry, or what an agent looked
for and did not find is not in the facts, and the output says so; so is a cost
that could not be measured and why, the earlier cycles a reset archived, a
refusal the gate filed under no issue, which image in a body is the before, and
a record that is not readable JSON. A skip is never a pass.

**The names the plugin writes have one home.** `lib/issue-files.js` lists every
name the plugin writes at the top of an issue directory, with its writer: a
module, or the skill whose session writes the file where it is told to. Where
the owner already answers for its name — the state record and the slice graph,
which only their owners may name, the plan review's files, the kept audit
answers — the row asks the owner rather than spelling the name again.
`test/issue-files.test.js` holds the list to the writers both ways: a name a
row spells is in its writer's code or its skill's text, and every module of
`lib/` that writes into an issue directory is a row's writer or says why it
writes no name of its own.

**The skill reads the primary artefacts behind the strongest signals** — an
amendment's reason, a stop report, a maintainer's comment, an improvised file —
and proposes candidates, each classified as the retro skill classifies them: a
deterministic check for a mechanical mistake (build the check rather than write
the rule); a rule for the reader with the least context pressure, `pd-plan-critic`
or `pd-auditor`, or a `knowledge/` entry under its file's own bar, for a
judgment call — and a rule upstream ought to have is a draft for the person to
take there; a skill or agent text change; a new artifact or command where a
session improvised a file; tool economy; information access. Ordered by
severity, each with its evidence and the concrete change: which file of the
plugin, what.

**The person decides each in one round**, in the plugin's question form: the
recommended answer first, worded so a yes accepts it.

`pdkit retro record --issue <n> --values <f>` keeps what was proposed and
decided as `retro.md` under the issue, rendered from `templates/retro.md`, an
earlier one kept as `retro.r<k>.md`, and journals `retro-recorded`.
`lib/retro-record.js` alone writes it. It checks the shape, not the judgment: a
candidate without a class, evidence, a file and a change, or a decision is
refused, and so is an accepted one with no draft — and a draft naming a local
path, or an issue or pull request by number, since it is written for a
repository everybody installs. A name it cannot tell from a word; the skill
says that one is the session's to check.

An accepted draft is a commit to the plugin's own repository, never an edit
under the installed copy, which the next update replaces.

**Where it is offered.** `/pd:close` suggests it before `--finish`, and
`pdkit close` says so under its facts; `/pd:reset` offers it before the record
goes to the archive, which nothing reads; on a terminal state, `pdkit next`
names it as optional under the line it always printed.

---

← [`/pd:close`](close.md) · [Contents](../README.md) · [`/pd:reset`](reset.md) →
