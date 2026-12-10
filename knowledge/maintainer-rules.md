# Maintainer rules — upstream's review skill, and where the plugin is stricter

Every pull request upstream is reviewed by podman-desktop's own review skill,
`review-podman-desktop`, which lives in the repository it reviews:

- `.agents/skills/review-podman-desktop/references/rules.md` — the rules,
  grouped by area and numbered by section, each tagged `issue:` (blocks) or
  `nit:` (does not);
- `.agents/skills/review-podman-desktop/references/procedure.md` — how a
  review gathers the pull request and applies the rules, the verdict table,
  and the calibration of what really blocks;
- `.agents/skills/review-podman-desktop/references/output-comment.md` — the
  comment a review writes.

A maintainer runs it on the pull request and posts what it says. A verdict of
Request changes goes up as a review that requests changes, and the pull
request waits until a later run approves.

**The plugin does not copy these files.** `pdkit rules path` reads them from
the base branch the work is cut from, `upstream/main`, keeps a snapshot under
`$PDKIT_HOME/review-skill/`, and prints where each file is and which version
it read. Every stage that writes or judges code reads them there, whole, and
the review that gates the work is that skill itself, run on the commit by
`pd-upstream-review`. `pdkit rules for <paths>` names the sections whose area
a set of files lies in; `pdkit rules check` says where the rules stopped
saying what the plugin assumes. When the base branch does not carry the
skill, the stage stops and says how to fetch it: a review against a stale
copy is the failure this arrangement exists to remove.

**They are rules, not suggestions.** A rule broken in the code comes back as
a review that requests changes on a pull request in someone else's
repository, and each one costs a round.

## Who reads what

| Reader | Reads |
|---|---|
| `/pd:triage` | §1 and the calibration: what has to be discussed in an issue before any code — a public API change, a new dependency, a new extensibility domain, a visible change that needs a designer's approval, platform work |
| `/pd:plan`, `pd-plan-critic` | all of `rules.md` and the calibration: the design a plan decides, and the `Rules:` line of each task |
| `pd-implementer`, `/pd:quickfix` | all of `rules.md`, the calibration, and this file, before a line is written |
| `pd-slicer` | §1: most of it is a rule about how to cut |
| `pd-auditor` | none of it: upstream's review holds the same commit to all of it. The auditor holds the diff to the plan, and to the local rules the plan collected |
| `pd-upstream-review` | the skill itself — `SKILL.md`, the procedure, the rules and the comment format — followed as written |

## Where the plugin is stricter

Three rules are the plugin's own. Each makes the code likelier to pass the
review the first time, and none relaxes anything upstream asks for.

- **No comments in the code.** Section 4 asks only that comments adding
  nothing be removed, as a `nit:`. The plugin allows none but the ones a rule
  asks for: a new file's license header, the extension API's JSDoc, the
  `eslint-disable` section 4 allows on an intentionally empty interface. Why
  a change was made goes in the commit message and the pull request body.
  `agents/pd-implementer.md` says so, and the `maintainer-rules` preflight
  check fails on any other comment a branch adds.
- **The scope is always written.** Upstream's contributing guide writes a
  conventional commit's scope as optional, and section 1 asks for a
  `(scope)`. On our own pull requests the title and every commit carry one.
  On somebody else's pull request, `/pd:review-pr` runs upstream's skill as
  written and reports what it reports.
- **"Style" waives no rule.** "Do not report what the linter already
  catches" never covers a rule upstream wrote: `??` over `||`, `toSorted()`
  and the like are rules a review raises, as `nit:` where the calibration
  says so, and the implementer follows them.

## The greppable part

The `maintainer-rules` preflight check holds the added lines to the rules a
grep can see. A **strict** pattern is a rule with no exception — `vi.spyOn` in
a new test, `as unknown as`, `!`, an exported function in `packages/main` — and
fails the check. A **judged** pattern is a rule with a condition of its own — a
`vi.mock` factory "when automocking suffices" — and warns; the review rules
on each line. Each pattern carries a phrase of the rule it stands for, and
the doctor's `review-skill` line names any pattern whose phrase upstream no
longer writes.

## What to add here

A rule the plugin holds beyond upstream's, with what made it necessary, and
nothing else. A rule a maintainer states belongs upstream, in its
`rules.md`, where it binds every contributor; a lesson the plugin learned
about this repository goes in `review-expectations.md` or `pitfalls.md`.
