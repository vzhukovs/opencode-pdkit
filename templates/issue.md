# ISSUE {{issue}}: {{title}}

- Route: {{route}}            <!-- quickfix | standard | multi-slice | redo | invalid -->
- Nature: {{nature}}          <!-- bug | feature | enhancement | tech-debt | dep-bump | docs -->
- Size: {{size}}              <!-- trivial | standard | multi-slice -->
- Triaged: {{triagedAt}}

## Summary
{{summary}}

## Prior context
<!-- What arrived with the command, verbatim: anything after the first line
     of `/pd:triage <n>` is recorded here as it was written.

     Verbatim and not summarized. A summary is the plugin's reading of it, and
     a wrong reading does not stay in one place — it reaches the plan, the
     tasks and the audit as a record everything downstream trusts. The same
     reason this whole file is read back to the person before it is written.

     What belongs here: work already related to this one, an approach to repeat
     or to avoid, a trap somebody hit last time, pull requests worth reading
     first. What does not: anything the issue itself says — that is Summary.

     A line `--- from <tool> ---` starts a block a tool sent when it started
     the triage itself, and the block runs to the end. It stays here as it
     came, marker included. Nobody typed it for this triage: a requirement
     drawn from it is [inferred], put to the person under Decisions, and never
     [operator] without that question's number.

     `none given` when nothing came with the command. Most triages will say
     that, and it is an answer; an empty section reads as forgotten rather than
     as absent. -->
{{priorContext}}

## Dedup
<!-- Open PRs referencing this issue, closed PRs, reverts. An existing PR or a
     revert changes the route before any analysis happens. -->
{{dedup}}

## Affected packages
{{packages}}

## Requirements
<!-- Source tag on every line. A line a question settled carries the
     question's number after its tag — `[inferred] Q3` when the person took
     the recommendation, `[operator] Q3` when they chose otherwise — and the
     question is under Decisions. No [inferred] line goes without one: an
     assumption nobody was asked about is a requirement the plugin invented
     rather than found.
     On the quickfix route this section is empty: tracing goes by issue
     number and no R-IDs are allocated. -->

| R-ID | Requirement | Source |
|------|-------------|--------|
{{requirements}}
<!-- One row per requirement, tag included: `| R1 | … | [issue] |`. The table
     used to hard-code a single row with the tag baked in, which meant the R-set
     — the thing the whole trace hangs on — could only be written down for an
     issue that had exactly one requirement, and most issues have several.

     Two sources beyond the issue itself. A rework brings `[review]` — a
     requirement stated by a reviewer rather than by the issue. The person
     brings `[operator]` — one they typed with the command, above any tool's
     block, or as their own answer to a question of the triage. Both belong
     in the table for the same reason the first three do: where a requirement
     came from decides how much argument it takes to change it. Neither may be
     folded into `[issue]`, which means the issue text says it and a maintainer
     can be pointed at the line. -->
<!-- [issue] stated in the issue · [paraphrase] reworded · [inferred] concluded
     by the plugin or drawn from a tool's block, and put to the person as a
     question before this file was written · [review] stated by a reviewer on
     a pull request · [operator] stated by the person: with the command that
     started this triage, recorded under Prior context above any
     `--- from <tool> ---` line, or as their own answer to a question under
     Decisions -->


## Decisions
<!-- Every question the triage put to the person, in the order asked, a line
     each: `Q<k> · <question> → <answer> · recommended | own · <evidence>`.
     `recommended` when the person took the answer the plugin recommended,
     `own` when they chose another or wrote their own.

     Only what changes the requirements, the route, or whether upstream is
     asked before any code. How the change is built is the plan's, and waits
     under Open questions.

     A decision is the person's, and no later phase reopens it on its own:
     /pd:plan does not ask it again, and a fact that says it was wrong goes
     back to the person as exactly that. -->
{{decisions}}

## Open questions
<!-- Two kinds, and only these: what is left for /pd:plan — how the change is
     built — with the evidence that raised it; and what waits on the reporter
     or a maintainer, with the draft comment that asks. A fact the triage
     could have looked up is not an open question: it was looked up. -->
{{questions}}

## Verdict
{{verdict}}
