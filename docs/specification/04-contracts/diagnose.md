# `/pd:diagnose <issue>` — a bug reproduced before it is planned

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:diagnose`

A bug used to go from triage to a plan designed from the scouts' map, with
nothing in between that had seen it fail. In the plugin's own record, three of
the four bugs that went through a plan had that plan rebuilt once the cause was
finally measured: a plan carrying two hypotheses whose first task reproduced the
stall half the time and blamed the other one, the amendments after it changing
the fix and then searching for a seam a test could hold it at; a plan whose
first task was to attribute a freeze, rewritten on what it found; and two
amendments retracting a cause because the measurement could not tell the user's
symptom from a look-alike. The reproduction notes and the throwaway tree of the
first were improvised by hand.

The phase is the method of the diagnosing-bugs skill of mattpocock/skills,
adapted: a feedback loop first, then the reproduction minimized, hypotheses
ranked with the person, tested one variable at a time, and whether a correct
seam exists for the regression test. Fixing is not part of it.

| The plugin | The person |
|---|---|
| the repro tree, on the base, thrown away | — |
| the loop, built, tightened and run by pdkit, counted from its own captures | — |
| the reproduction minimized, the hypotheses drafted with their evidence | — |
| — | the hypotheses ranked, added to, ruled out, in one round before any is tested |
| each tested one variable at a time, the cause at `file:line`, the seam verdict | — |
| the outcome recorded; for a bug not reproduced, the comment to the reporter drafted | the comment, edited and posted in their words |
| — | an answer instead of a plan, when the cause is outside; a waiver, with its reason |

1. **The repro tree.** `pdkit diagnosis start --issue <n>` creates
   `repro-DESKTOP-<n>` on the base — `upstream/main` where the clone has it —
   detached, and journals `diagnosis-started`, where `pdkit cost` begins the
   phase. The loop, its harness and the tagged instrumentation are written
   there and never reach the issue's branch: no tree check takes it for the
   issue's (`claims` in `lib/worktree.js`), and `pdkit close --finish` and
   `pdkit reset --worktrees` remove it whatever it holds.
2. **The loop**, by `pd-diagnostician` (opus#high, its own context): one
   command that goes red on the reporter's exact symptom, deterministic or at
   a pinned rate, fast, runnable unattended. The ways, in this order: a failing
   test at the seam that reaches the bug; a CLI or HTTP call against the podman
   API; Playwright against a build of the base through `pdkit validate launch`;
   a captured trace replayed; a throwaway harness; a bisection harness when a
   known-good state exists; a differential loop. A performance bug measures a
   baseline first, and the measurement has to separate the symptom from its
   look-alikes.
3. **pdkit runs it.** `pdkit diagnosis run --issue <n> --command <loop>
   --symptom <text> --runs <N>` runs the command N times in the repro tree, one
   after another, as `validate attach --run` runs its command. A run is red
   when it exits non-zero and its output carries the symptom text; non-zero
   without it is counted apart, as red on something else, and a run killed or
   cut short says nothing either way. The first red run is kept whole in
   `diagnosis/L<k>.md`, the receipt format, digested; the counts go into
   `diagnosis.json`, and there is no input through which a count could be
   handed in.
4. **Reproduce and minimize**, until every element left is load-bearing.
5. **Hypotheses**: three to five, ranked, each falsifiable, put to the person in
   one question round before any is tested, in the form of triage's rounds.
6. **One variable at a time.** Debug logs tagged `[DEBUG-<4 hex>]`, one tag for
   the diagnosis; the `debug-tags` check of [section 7](../07-preflight.md)
   blocks a branch that carries one. A hypothesis is confirmed when the change
   its prediction names turns the loop green and taking it back turns it red.
7. **The seam verdict**: whether a correct seam exists for the regression test.
   None is itself the finding, and the plan decides it.
8. **The outcome**, `pdkit diagnosis record --issue <n> --outcome <o> --values
   <f>`, rendered to `diagnosis.md` from `templates/diagnosis.md`:
   - `reproduced` — the loop, its red lines and its count, the symptom quoted,
     the minimized scenario, the hypotheses with prediction and status, the
     confirmed cause at `file:line`, the seam verdict. Refused without a loop
     pdkit saw go red on its symptom over three runs or more, with fewer than
     three hypotheses or none confirmed, or a cause with no `file:line`;
   - `not-reproduced` — what was tried, why the loop could not be built here,
     the hypotheses left with none confirmed, and the comment to the reporter:
     "What we've established so far" / "What we still need from you", a draft
     for the person to post in their own words. The plan carries the cause as
     a hypothesis, and its `Body must disclose` says the bug was not
     reproduced;
   - `out-of-repo` — the cause outside this repository; what follows is the
     answered route of [triage](triage.md), not a plan;
   - `waived` — the person's, through `pdkit diagnosis waive --issue <n>
     --reason <why>`, required and journaled, as `task unblock` takes its
     reason. `record` refuses it.

   Each outcome is appended, and journaled as `diagnosed`; the last one is the
   diagnosis, and an earlier one stays beside it.

## What holds it

**The entry rule.** `pdkit state <n> --to planned` from `triaged` is refused for
an issue whose `issue.md` says `Nature: bug`, on the standard, multi-slice or
redo route, until `diagnosis.json` holds an outcome — any outcome. The refusal
names `/pd:diagnose <n>` and the waiver. The nature is read from `issue.md`
rather than recorded a second time in `state.json`: it is the line triage wrote
after reading it back to the person, and two copies of one fact disagree after
the next triage renders `issue.md` again. An issue with no such line is not a
bug to the rule; it refuses what it knows.

**New work only.** The rule holds an issue that has never been planned nor
answered, and was not adopted. An issue planned before the phase existed — a
pull request reworked back to triage — is not held by it: the rule asks
nothing of a record whose history has been to `planned`. An issue answered
before is not held either, back at `triaged` for the product work its answer
implied, or planned straight from `answered` over the R-IDs on record: the
answer measured the cause, outside the repository, and a diagnosis would find
it there again. An adopted issue's history before adoption was never
recorded, so it cannot say the issue was not planned.

**What runs next.** `pdkit next`, `pdkit state` and the session-start summary
name `/pd:diagnose <n>` after triage for such a bug — after `/pd:triage`
where no R-ID is allocated yet — `/pd:plan <n>` once an outcome is recorded,
and `/pd:diagnose <n>` again after an `out-of-repo` one, for the answer, until
the answer is given: an issue back from `answered` is back for the product
work, and goes to `/pd:plan`. The quickfix route is untouched.

**What it does not hold.** That the cause recorded is the right one. A
`reproduced` outcome stands on a red run pdkit saw on the reporter's symptom;
the cause, the minimized scenario and the seam verdict are the diagnosis's
reading, kept as it was written — the boundary [invariant 5](../02-plugin-structure.md#22-state-outside-the-repository)
draws around PASS.

---

**In practice** — [`workflows/`](../../workflows/README.md):

- [§1 — A bug fix](../../workflows/01-bug-fix.md)
- [§6 — An issue that ends in an answer](../../workflows/06-ends-in-an-answer.md)

← [`/pd:triage`](triage.md) · [Contents](../README.md) · [`/pd:plan`](plan.md) →
