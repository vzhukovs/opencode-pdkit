---
name: quickfix
description: "Small fix without the planning ceremony, reviewed by upstream's own review skill before it is published."
argument-hint: "<issue-number>"
disable-model-invocation: true
model: claude-agent/sonnet#high
---

Planning is skipped deliberately: if the diff fits in one sentence, a plan is
overhead. Everything else about the discipline is unchanged.

**On this route, this is the phase where code changes, and the only one.** No
implementer runs and no audit reads the branch: this session writes the fix,
and has it read by upstream's own review skill — the one a maintainer runs on
every pull request — until the skill does not reject it. `/pd:pr` reads the
pull request again and changes no code; what it finds in the code comes back
here.

## Preconditions

`pdkit state <issue>` says `triaged` and the route is `quickfix`. If triage
did not say that, this is the wrong command — go back to `/pd:triage`.

Or it says `quickfix`, and `pdkit next` sent the issue back here: the review
of the branch, or of its pull request in `/pd:pr`, found something in the
code. Start at step 2, then fix what `pdkit self-review show --issue <n>
--whole` (or without `--whole`, for the pull request's review) lists.

## Steps

1. `pdkit branch create --issue <n> --slug <short-description>`, then
   `pdkit state <n> --to quickfix`.

   The state move is not bookkeeping. `preflight-green` is reachable from
   `quickfix` and not from `triaged`, and the push gate is issued from
   `preflight-green` only — so an issue left in `triaged` reaches a green
   preflight and then cannot open the gate at all. Found on the first live run,
   after both passes were green.
2. **Read upstream's rules first, all of them.** `pdkit rules path` prints
   where upstream's review skill is kept, read from the base branch: read its
   `rules.md` whole and its `procedure.md`, the calibration of what blocks.
   The review that will read this fix applies every one of them to a
   three-line fix exactly as it would to a three-hundred-line feature. No
   `pd-implementer` runs on this route, so the discipline written in
   `${CLAUDE_PLUGIN_ROOT}/agents/pd-implementer.md` under "Write it the way
   the maintainer reviews it" is this session's to follow, and so are the
   plugin's stricter rules in `${CLAUDE_PLUGIN_ROOT}/knowledge/maintainer-rules.md`
   — no comment in the code among them. Read both. If `rules path` refuses,
   stop and do what it says: a fix written without the rules is the fix the
   review sends back.
3. **List the tests before the fix**, as `## Tests` at the end of
   `$PDKIT_HOME/issues/<n>/issue.md`, in the table a planned task carries
   (`${CLAUDE_PLUGIN_ROOT}/templates/task.md`): a row per case, with the
   behavior or path, the conditions, what the test asserts and why it fails
   without the fix. Every path the fix changes, the error path included; both
   sides of a condition it adds, and a change of state across it; every side
   effect; for anything asynchronous, an assertion on completion rather than
   on a halfway state.
4. Make the fix, and write exactly those cases: "too small to test" is how a
   reviewer's first comment gets written for them. A case the fix turns out to
   need beyond the list goes into the list too, with why.
5. `pdkit preflight <n> --only maintainer-rules`. A fail is a rule with no
   exception: change the code. A warning is a rule with its own condition:
   say in one sentence why the condition holds, or change the code. The
   review reads the line either way.
6. Commit with a conventional subject and one `Signed-off-by`. Squash with
   `git reset --soft <base> && git commit` — never `rebase -i`, which the
   husky hook rejects for the duplicate sign-off it just created.
7. **Upstream's review of the branch.**

   ```
   pdkit self-review target --issue <n> --whole
   ```

   It prints where the skill is, the diff and its commits, the commit under
   review, what ran locally, and where to save the review, and starts a
   round. Then one `pd-upstream-review`, given what `target` printed, as it
   printed it, and nothing else; its comment saved whole to the file on the
   `save:` line; then

   ```
   pdkit self-review record --issue <n> --whole --report <that file>
   ```

   - **Nothing open**: go on. Each `question:` it asks is one the body of the
     pull request answers, so say it to the person now; `/pd:pr` writes the
     body. The nits stay in the record: no round starts for nits alone.
   - **Something open**: fix it here, in the code and in its tests, as in
     steps 4 to 6 — a new commit, squashed — and step 7 again: a new round.
     A finding is answered in the code, never by a comment beside it. The
     nits `record` lists apart go with it: under a rule, on a line the fix
     wrote, which a later run may weigh as an `issue:`. A pre-existing one is
     left.

   **Never edit the review to make the record clean.** A finding that looks
   wrong goes to a new round with the code that answers it; if the review
   keeps it, it is fixed. At `review.self_review_rounds` the next round is
   refused: stop and ask the person — to go on (`pdkit self-review continue
   --issue <n> --whole --reason "<what is different this time>"`), to
   escalate (below), or to stop.
8. Hand over to `/pd:preflight` (below). The full set of checks is not run
   here: step 5 ran the one this session needs before its review, and the
   rest — the repository's test, lint and typecheck scripts among them — is
   `/pd:preflight`'s.

## The thresholds are the point

From `quickfix` in the config: 20 changed lines, 3 files, and nothing under
`packages/extension-api/**` or matching `**/*.schema.*`.

If the fix outgrows them — the review's fixes included — **stop and
escalate**: `pdkit issue escalate <n>`. That returns the issue to `triaged`
and clears the route, and `/pd:triage <n>` runs again, in a new session —
`pdkit next` names it, not `/pd:plan`. Triage alone allocates R-IDs: it
derives the requirements from the issue, allocates their R-IDs, and puts the
route to the person again, and planning runs properly after it.

The ordering matters and is not bureaucracy: R-IDs derived from a diff you
have already written describe what you built, not what was required, and the
whole trace becomes self-confirming. Escalating means re-deriving requirements
from the issue, with the code you wrote as evidence rather than as the answer.

## What does not change on this route

- `Steps to check` in the PR body, at least three, each with an expected
  result. Size does not make a reviewer better at guessing.
- Every preflight check, `maintainer-rules` and `self-review` included. None of
  them is waived by the route being small.
- The PR body carries `Fixes #<n>`, and tracing goes by issue number.
- No e2e test. It inflates both review and CI time, which contradicts the one
  thing a small PR is for.

## Next

`/pd:preflight <issue>`, then `/pd:pr <issue>` — the same preflight, the same
gate, the same body, and the same review once more, on the pull request with
its title and body. What was skipped is planning, not publishing.

**Each in a new session**, small as this was. The full preflight runs the
repository's real test, lint and typecheck scripts, minutes on podman-desktop,
and `/pd:preflight` runs them on its own model, a cheap one by default, in a
session that holds nothing else — not here, on this session's model with the
fix, the review and the test output in context. `/pd:pr` runs preflight again
after its squash, which makes a new commit and keeps the tree, and takes the
scripts' pass from `/pd:preflight`'s run instead of running them again: a
tree is tested once, as `/pd:preflight` says. Neither phase needs what this
session read: the branch, the commit, `self-review.json` and `preflight.json`
are on disk. And publishing is where a person reads the push command, which
is better done at the start of a short session than at the end of a longer
one.

`pdkit next <issue>` prints the line: `/pd:preflight` until a full run found
nothing that blocks on the tree the branch stands on, then `/pd:pr`.
