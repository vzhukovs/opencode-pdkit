---
name: pr
description: "Create branches and pull requests. The only command that writes to GitHub."
argument-hint: "<issue-number> [slice]"
disable-model-invocation: true
model: claude-agent/sonnet#medium
---

The only command in this plugin that writes to someone else's repository.
Order matters and is not negotiable.

**It changes no code.** The code a pull request carries was written in
`/pd:exec`, reviewed there by upstream's own review skill — the one a
maintainer runs on every pull request — and read again by the audit. This
command cuts the branch, writes the title and the body, has the same skill
read exactly what is about to be published, and publishes. A finding about the
code sends the work back to `/pd:exec`; only the text this command writes is
fixed here.

## Sliced or single

`pdkit slice show --issue <n>` says which this is.

**A publish that stopped after its push**, in an earlier session —
`pdkit next <n>` says `publish is under way`: `slice #<i>'s` under a graph,
`its` on an issue with no graph, the quickfix route's among them. That publish
comes first. Read `${CLAUDE_PLUGIN_ROOT}/skills/pr/stopped.md` and follow it.

**With a graph**, the whole of what follows runs once per slice, in merge
order, and finishes each slice before starting the next — including the human
confirmation. Collecting three bodies and asking once turns the gate into the
reflex it exists to prevent. The token is per branch for the same reason.

Step 1 becomes `pdkit slice materialize --issue <n> --slice <i> --subject
"<type>(<scope>): <description>"`, which cuts the branch from the slice's base,
applies the slice and makes the single commit — no squash needed, and the
working branch is left where it was. Steps 3, 5 and 6 take `--slice <i>`, or infer
it from the branch you are standing on. Above a slice whose pull request closed
without merging it refuses a first cut, naming a new cut, `/pd:slice <n>`: stop
there, and tell the person.

**After a round of fixes in `/pd:exec`**, which committed the fixes on the
slice's branch: read `${CLAUDE_PLUGIN_ROOT}/skills/pr/after-fixes.md` and
follow it.

**A slice with `commits`** (`pdkit slice show` lists them): read
`${CLAUDE_PLUGIN_ROOT}/skills/pr/commits.md` and follow it.

**A slice that `supersedes` pull requests** (made by `pdkit slice join`): read
`${CLAUDE_PLUGIN_ROOT}/skills/pr/supersedes.md` and follow it.

**Without one**, it runs once, as below.

## Steps

1. **Branch.** `pdkit branch create --issue <n> --slug <slug>`. Idempotent —
   re-running after a preflight failure, or after a round of fixes in
   `/pd:exec`, is the normal case.

2. **Squash.** `git reset --soft <base> && git commit`. Never `rebase -i`: the
   husky `commit-msg` hook appends `Signed-off-by` to a message that already
   carries one from the commits being squashed, then rejects the duplicate it
   just created. This surprises everybody exactly once.

3. **Preflight, pass one.** `pdkit preflight <n>`. Runs the repository's real
   test, lint and typecheck scripts — minutes, not seconds, unless a run of
   this issue already passed them on the same tree: the squash of step 2 makes
   a new commit, not a new tree, and the report names the run it took. Red
   stops everything. Note what three checks report, since step 4 writes from
   them: `ci-blind-spots` and `body-must-disclose` decide what `Notes for
   reviewers` has to say — the areas CI cannot judge, and each line of the
   plan's `Body must disclose` for this pull request — and `ui-evidence` lists
   the components this pull request changes and the screenshots the
   validation took.

   `maintainer-rules` fails on one of upstream's rules that a grep can see
   and that has no exception. That is code the earlier phases let through:
   it goes back to `/pd:exec` as a round of fixes, as a finding about the code
   does in step 5, and there is no way to wave a hit through. Its warnings are
   rules with a condition of their own, and the review in step 5 rules on
   each.

   On a slice this also reads the stored verification, and fails if the branch
   has drifted from what was verified. Re-verify rather than arguing with it:
   that check is the only thing standing between "verified" and "was verified
   once".

   On the slice that ships the codified spec, `e2e-stability` fails while no
   series of the spec on record ran on the slice's files as its branch has
   them: a round of fixes changed them, or the base moved under them. Running
   the e2e is the validation's, not this command's: stop, and
   `/pd:validate <n>` runs it on the slice's branch in a new session —
   `pdkit next <n>` names it — then this command from step 1.

4. **Body.** `pdkit render prBody --issue <n> --values <f> --strip-comments`.
   Write it to a file with `--path <file>`: it lands under
   `$PDKIT_HOME/issues/<n>/`, where the review of step 5 can read it. The four
   upstream headings are not ours to rearrange — a podman-desktop reviewer
   scans for their own, and upstream's bodies carry nothing else: no heading
   of ours, and no bold label but `Notes for reviewers`. The values are
   `what`, `uiEvidence`, `issueReferences`, `steps`, `notes` and
   `testsCovered`; the template's comments say what each holds.

   **The body is for the reviewer; the record is for us.** Anything needed only
   to service this pull request — R-IDs, the requirement trace, the review
   history, the reasoning that produced the change — lives in the plan and in
   `$PDKIT_HOME/issues/<n>/prs/<k>.md`, and is not published. Reviewers have
   asked for exactly this, and named the part to drop: the list of changes
   per file.

   **Short, and in podman-desktop's words.** Upstream's policy on AI-assisted
   contributions asks for pull request text a maintainer can tell from a
   bot's: short, specific, and the contributor's own understanding. No
   preamble, and nothing of this plugin's process — the plan, a task, a slice
   by number, a receipt. The names are podman-desktop's: the labels on screen
   as the application shows them, the identifiers as the code spells them.

   Budgets, in characters, which `pr-body-size` measures and does not enforce:

   | Section | Budget |
   |---|---|
   | `What does this PR do?` | 900 — two to four sentences, and what follows them only when there is something to say |
   | `Screenshot / video of UI` | 200 |
   | `What issues does this PR fix or reference?` | 200 |
   | `Notes for reviewers` | 400 |
   | `How to test this PR?` | **none — do not shorten this one** |

   - `What does this PR do?`: the problem and the change, in two to four
     sentences — upstream's review holds a body to the problem, not only the
     solution. For a bug, the problem is the confirmed cause `diagnosis.md`
     names — what goes wrong, and where — said in the reviewer's words, not
     the symptom alone; one the diagnosis did not reproduce says so, as the
     plan's `Body must disclose` asks. Then a sentence on where the logic
     is, only when the diff mixes it with edits that just follow from it,
     and a sentence on what is elsewhere, only when something is: on a
     sliced issue, the slices the rest
     went to, by branch — that is what stops a reviewer looking for the other
     half — or a follow-up already filed. A single pull request says nothing
     about a half it does not have. At most one sketch, in place of
     sentences: a fenced `diff`, `ts` or `text` block of up to eight lines
     showing the one shape the change is about — a signature across the
     layers, the order of two events, a state that changes. Never a diagram,
     a file tree or the changes file by file: upstream's bodies use none of
     them.
   - `Closes #<n>` in the last slice to merge, `Part of #<n>` in the rest;
     on the quickfix route, a single `Fixes #<n>`. **No requirement table** —
     R-IDs say nothing to somebody who has the issue and the diff, and the
     trace they carry is already in the record.
   - **No merge order between slices the graph calls independent.** "Merge #A →
     #B → #C" is a dependency the graph does not have, and main is broken
     between those merges; `merge-order` fails the body that says it. If the
     order is real, the cut is wrong: go back to `/pd:slice`. A stacked slice
     names the slice it stands on, and that is the only order a body states.
   - `Steps to check`: at least three numbered steps, each with an expected
     result. Preflight enforces this, including on quickfix. **The proof
     first**: step one is the test that shows the change works — its command,
     and what it checks. For a fix it also says how to see the test fail
     without the change — what to undo, and what comes back — quoting a
     failure `pdkit task red --issue <n>` lists for a task whose files this
     pull request carries; with none kept for it, the step names the test and
     claims no failure. A bug `diagnosis.md` records as reproduced starts
     from its loop: what shows the reporter's symptom on the base, as pdkit
     counted it, and that it is gone on the branch — the loop itself when it
     is a test the pull request carries, the scenario it minimized when it
     ran in the repro tree. Then one command for the specs the pull request
     touches rather than a step per spec, then the application. Not the
     typecheck, the lint or the formatter: CI runs them on every push. **This
     is the section to be generous with**: commands to paste, fixtures to
     create, what should come back, and the cleanup afterwards.
   - `testsCovered`: `x` when the pull request carries the tests that cover
     the change — for a fix, a case that fails without it — and one space when
     it does not, with the reason in `Notes for reviewers`. Upstream's
     authors tick it when it is true; an empty box over tests that cover the
     change reads, to a reviewer, as no tests.
   - `Notes for reviewers`: mandatory when preflight flagged something CI
     cannot judge — that, plus the platform you checked on — and when
     `body-must-disclose` listed lines of the plan's `Body must disclose`: each
     one, in a sentence of the reviewer's words, with no R-ID and no slice
     number. They are what the plan decided a reviewer has to be told — a
     behavior that changes without being asked for, a duplication kept on
     purpose, a decision the person made, what a revert of the pull request
     would not undo — and a reviewer who is not told asks, and the person
     answers on the pull request what was settled before any code. A
     maintainer's review reads the body and nothing of the plan, so a question
     the review of the branch asked in `/pd:exec` (`pdkit self-review show
     --issue <n> --whole` lists them) is answered here too, when the plan
     settled it. The plan's other decisions stay in the plan. Not the review
     history, not residual risks, not behavior nuance nobody can act on.
     Otherwise one line: the platform you checked on, which upstream's review
     asks of every change.
   - `Screenshot / video of UI`: when `ui-evidence` lists components this pull
     request changes, show the change, before and after: upstream's review
     rules ask a UI change for both. The after is the validation's — the
     screenshots it took are listed with their files. The before is the
     issue's own screenshot of the same screen — `ui-evidence` lists the
     images the issue and its comments carry, after the validation's — and
     otherwise one the person takes. Nothing in the plugin can upload an
     image, so ask the person to drag each file into any comment box on
     GitHub, copy the link it writes without posting it, and give you the
     links; an image already on the issue is a link GitHub serves as it is.
     Each goes in under a line of what it shows, `Before:` and `After:`, the
     way upstream's bodies label them. Until the links come, a visible
     placeholder per file, `**[SCREENSHOT V1 — <what it shows>: replace this
     line by dragging in V1.png]**`; never "in a comment" or "in the
     description": a screenshot promised for later is one the reviewer does
     not have, and preflight refuses a placeholder. If nothing visible
     changed, `n/a — <why>`.

   Then `pdkit preflight <n> --body-only --body <file>`, before step 5: every
   check but `self-review` is green before the review reads the body — that
   one waits for the record step 5 writes — and the links of the screenshots
   are in. A body changed after the review is recorded is a body the review
   reads again.

5. **Upstream's review of the pull request: read, never fixed here.** A
   maintainer runs `review-podman-desktop` on this pull request: the title and
   the body first, then every changed file, against upstream's rules. The code
   was reviewed by the same skill before `/pd:exec` ended, and the audit read
   it again; this step runs it once more, on exactly what is about to be
   published — this commit, this title, this body — and changes no code,
   whatever it says.

   ```
   pdkit self-review target --issue <n> [--slice <i>] --title "<title>" --body <file>
   ```

   It prints where the skill is and which version, the diff of this pull
   request and its commits, the title and the body file, what ran locally,
   and where to save the review, and starts a round. Before the round it runs
   `maintainer-rules` on that commit and refuses one the grep fails: code the
   earlier phases let through, which goes back to `/pd:exec` like a finding
   about the code below. A warning is a rule with a condition of its own;
   `target` prints its lines, and the review rules on them. Then:

   - one `pd-upstream-review`, given what `target` printed, as it printed it,
     and nothing else — not the plan, not the triage record, not this
     session's account. A maintainer's run has none of them;
   - its comment saved whole to the file `target` named on its `save:` line;
   - `pdkit self-review record --issue <n> [--slice <i>] --report <that file>
     --body <file> --title "<title>"`. It refuses a review whose counts
     disagree with its bullets, and counts what is open about the code apart
     from what is open about the title, the body and the commits.

   Then act on the verdict. **Arguing is not one of the options:**

   - **Nothing open** — `✅ Accepted`, `✅ Accepted with nits` or `⚠️ Needs
     human check`: go on to step 6. A `question:` is answered in the body when
     the body can answer it — in `Notes for reviewers`, in the reviewer's
     words — and that is a new body, so the review reads it again: the same
     commit, the same round. What the review lists as not verified goes to
     the person in step 7, and the platforms that were checked go in `Notes
     for reviewers`. A `nit:` stays in the record; step 7 shows it.
   - **Open, about the title, the body or the commit messages** — a finding
     that names no file of the diff. This command writes those, so it fixes
     them: the body file; the title; a commit subject, with `pdkit slice
     materialize --issue <n> --slice <i> --subject "<…>" --force`, or the
     squash of step 2 again. Then step 3 if the commit changed, and this step
     again.
   - **Open, about the code** — a finding on a file of the diff, or a
     Rejected verdict for what the code does: **stop.** Every change is made in
     `/pd:exec`, by an implementer under the task that owns the file, and the
     review of a pull request is the last check before a push, not a place to
     write code. Do not start an implementer, and do not edit a file. Tell the
     person what the review found, with the task `record` named for each, and
     the next command: `/pd:exec <n>`, a round of fixes, in a new session —
     after it, the slice verified again and this command from step 1. On the
     quickfix route, which has no tasks, the round of fixes is
     `/pd:quickfix <n>`.
   - a `nit:` marked pre-existing, or any nit: leave it here. Fixing one here
     is a code change, and an unasked one is the drive-by change upstream's
     rules reject. When the work goes back to `/pd:exec` for an open finding,
     the nits `record` lists apart — under a rule, on a line the change wrote
     — go with it, and `/pd:exec` fixes them in the same round.
   - a finding that looks wrong: say so to the person, with the code that
     answers it. A new round on the same commit reads it again; if the review
     keeps it, it stands, and it is fixed in `/pd:exec`. Arguing it away here
     is how it comes back on the pull request, from a maintainer.

   **Never edit the review to make the record clean.** The record is what the
   review said. The `self-review` check in pass two fails unless that record
   is for this commit and this body, by upstream's skill, with nothing open.
   A green pass two therefore means the skill a maintainer runs found nothing
   it would reject the pull request for, on what is about to be pushed.

   **The rounds end.** A round starts when `pdkit self-review target` hands
   the review a commit, recorded or not, and the rounds count until a review
   leaves nothing open. At `review.self_review_rounds` — three by default —
   the next round is refused: stop and ask the person. Show what is still
   open; whether to go on, to go back to `/pd:exec`, or to stop is theirs to
   decide, and going on is theirs to word:

   ```
   pdkit self-review continue --issue <n> [--slice <i>] --reason "<what is different this time>"
   ```

6. **Preflight, pass two.** `pdkit preflight <n> --body-only --body <file>`.
   The body-dependent checks could only skip on pass one; the command says how
   many there are. **Green here is what the gate is issued from** — pass one
   alone is not enough.

7. **Show the user, and stop.** The exact push command, the exact branch, and
   the full body as it will appear. Not a summary of it: the gate exists so a
   human reads the thing being published, and a summary defeats that as
   thoroughly as no gate at all.

   The words are the person's to change. Upstream's policy on AI-assisted
   contributions asks for pull request text in the contributor's own words,
   so say where the body file is: an edit there is a new body, and steps 5
   and 6 read it again before anything is pushed.

   Then the review as recorded, `pdkit self-review show --issue <n>
   [--slice <i>]`: the verdict a maintainer's run of the same skill is most
   likely to reach, the nits it left, and what it says a human has to check.
   The nits do not hold the push; a maintainer's run may raise them again.
   Fixing one first is the person's call, and it is a code change: a round of
   fixes in `/pd:exec`, then this command from step 1.

8. **Wait for explicit confirmation in this same turn.** Not implied by an
   earlier "go ahead", not carried from another slice. Confirmation for slice
   #1 is not confirmation for #2 — the token is issued per branch.

9. **Then, and only then:**

   ```
   pdkit publish --issue <n> --branch <b> --title <t> --body <file> [--slice <i>]
   ```

   It is these four, in this order, and stops at the first that refuses:

   ```
   pdkit state <n> --to preflight-green    # from quickfix or slices-approved
   pdkit gate open --issue <n> --branch <b>
   git push origin <b>
   pdkit pr create --issue <n> --branch <b> --title <t> --body <file>
   ```

   `publish` asks nothing and is not consent: steps 7 and 8 are, and they come
   first. It has no flag to skip preflight, force a push or stretch the token,
   and none is coming — if one seems needed, say so rather than working around
   it. The four commands still work alone; use them when `publish` stopped
   partway and told you which one is left.

   If it stops after the push — `IS PUSHED … NOT opened` — the branch is public
   and the token is half spent. Do not push again; run the `pdkit pr create` it
   prints. Until it has run, nothing moves the branch. If the push itself
   failed, nothing was published: show the person why, and after they confirm
   again run the same `publish`, which re-reads the preflight record for the
   commit now checked out. Left for a later session, either is what
   `pdkit next <n>` then names first. But refused as not a fast-forward, the
   push is refused the same every time: the fork holds a commit the branch
   does not build on, and the refusal names the way on, by hand. When that
   commit is an earlier push of this branch whose pull request never opened,
   read `${CLAUDE_PLUGIN_ROOT}/skills/pr/stopped.md` and follow it.

   **One token covers those two writes**, once each: the push spends half, and
   the pull request the push exists for spends the rest. That is one reading —
   the body and the branch you just showed — rather than two confirmations, and
   the second one would have arrived after the branch was already public.

   The order is fixed and not symmetric. Opening the pull request spends the
   token whole, so a push may come before it and never after: new commits on a
   branch already under review are their own publication and need their own
   token.

   `pdkit state <n> --to preflight-green` is **earned, not asserted**. It reads
   what `pdkit preflight` wrote — for this commit, with every check green and
   the body-dependent checks having actually seen a body. If it refuses, the
   answer is a preflight run, never a different way of setting the state.

   `pdkit pr create` verifies and spends the token itself, and so does
   `publish` for its push — the hook never sees a push that `publish` runs. If
   you open the PR any other way, do it after `gate open` and expect the hook to
   spend the token on the `gh` call.

   On a stacked slice — one the graph builds on another slice's branch rather
   than on `main` — read `${CLAUDE_PLUGIN_ROOT}/skills/pr/stacked.md` and
   follow it.

   Then start the next slice at step 1. The issue returns to
   `preflight-green` for each; an issue with three slices passes through that
   state three times.

## What the gate will refuse, and why arguing with it is wrong

- No token → the push is blocked. Ask, do not rephrase the command.
- A token for another branch → blocked. That is the point of one token per
  branch. So is a line that pushes another branch beside it, a push of two
  refs, `--all`, and tags: `--tags`, `--follow-tags`.
- An expired token → blocked. Ten minutes, so consent cannot be accumulated.
- `--force`, a `--force-with-lease` that names no commit, a `+` refspec, a
  deletion, `--mirror` → blocked always, token or not. The one forced push
  let through is `--force-with-lease=refs/heads/<b>:<whole commit id>`, with
  the token.
- A git alias is judged as the push it runs, and a push with the
  configuration it is sent with: one the repository's configuration forces or
  mirrors is blocked always, the setting named in the refusal. A gh alias is
  judged as what it runs too, and a gh extension, which the gate cannot read,
  is blocked: open the pull request with `pdkit publish`, not through one.
- A push with a word the shell fills in → blocked always: write
  `git push origin <b>` with the branch spelled out, never
  `"$(git branch --show-current)"`. A push inside `bash -c`, `eval` or behind
  a wrapper is judged as the push it is.

If a refusal looks wrong, `pdkit doctor --gate-selftest` answers whether the
gate is working. A refusal that is genuinely wrong is a bug worth a report;
working around it by spelling the command differently is not a fix, and the
parser was written for exactly that attempt.

## Step 7 does not compress

The one failure mode this whole design cannot prevent is a human pressing yes
without reading. It is mitigated by showing something worth reading — the
actual body, the actual branch — and by a TTL short enough that consent cannot
be banked. Printing "ready to push?" instead would hand that mitigation back.

## When the phase runs long

When this phase has gone past `budget.turns.pr`, its ceiling in turns, read
`${CLAUDE_PLUGIN_ROOT}/skills/pr/long-phase.md` and follow it.

## Next

`/pd:pr-status` — CI, review and idleness across every open pull request. When a
reviewer answers, `/pd:pr-sync <pr>`. With a slice left to open, this command
again once it can — from a fork, a slice stacked on one still open waits for
that one's merge.

**Each in a new session**, and this is the boundary that matters most. On the
issues measured, `pr` and `pr-sync` were a third to over half of what a whole
cycle cost, because they ran at the end of the session that had done everything
else and re-read all of it on every turn. A review answer arrives days later.
Nothing from this session needs to be in context then: `prs.json` and
`prs/<k>.md` are. `pdkit next <issue>` prints the line.
