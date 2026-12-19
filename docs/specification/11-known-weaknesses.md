# 11. Known weaknesses of this design

[Specification](README.md) › Section 11

Stated here rather than discovered later.

1. **A fresh-context auditor of the same model is not a different model.**
   Different models fail differently, and the divergence is the signal. Fresh
   context catches drift from the plan; it does not catch blind spots the model
   shares with itself. Mitigation: the auditor sees only the diff and the plan,
   never the implementer's reasoning. If a genuine second opinion is ever wanted,
   there is exactly one extension point: `pd-auditor`, through an external CLI.

2. **Slicing after the fact costs more than it looks.** Cutting an interleaved
   diff into atomic pull requests is comparable work to implementing it again.
   Hence `Slice hypothesis` in the plan and the task ordering that follows from
   it. If the hypothesis was never stated, `/pd:slice` will honestly return
   "slicing requires rewriting the history of tasks T2–T4" — and that is the
   right answer, not a failure.

3. **A stack of pull requests is fragile.** After slice #1 merges, #2 needs its
   base switched and rebased, and its review threads start pointing at moved
   lines. Hence `prefer-independent` as the default; a stack is the exception and
   every stacked slice must carry a justification.

4. **What `validate` cannot show without Playwright is a gap, not a pass.**
   Without the server `pd-validator` has no browser tools, and a step it cannot
   back with an artefact stays `unverified`, a checklist for a human. The plugin
   must not pretend it validated. The rule is explicit in the skill: PASS may
   never be set from reading source.

5. **Overhead on small things is the main risk of the whole idea.** The
   `quickfix` threshold is a defense against ceremony, not an optimization: if
   the diff fits in one sentence, planning is not needed at all.

6. **The consent gate degrades into a reflex.** In a month you will be pressing
   yes without reading. Mitigation: the gate prints the exact PR body and branch
   list rather than a yes/no prompt — the thing worth reading — and the ten-minute
   TTL means consent cannot be accumulated.

7. **State outside the repository can be lost.** `$PDKIT_HOME` should be its own
   git repository, and committing to it is its owner's job: `pdkit` writes the
   files and commits nothing.

8. **`Patch comes off` is a textual check, and is named for what it measures.**
   Whether the build survives a revert costs +100% per slice (+26% narrowed to
   typecheck) and is deliberately not bought: a revert lands weeks later against
   a tree that has moved, so a build proved green on the day of slicing answers
   about a tree that will not exist. What does not decay is whether the diff is
   self-contained enough to come off.

9. **Lists in the config replace rather than merge**, so a list copied by `init`
   and never edited stops tracking the shipped default. `doctor` reports it;
   nothing prevents it, because silently re-extending a list somebody edited
   would be worse.

10. **In a type-change refactor the flip cannot be cut, but the groundwork can —
    and only if the cut owns everything that breaks because of it.** Changing the
    type a store holds happens on one line and every consumer stops typechecking
    at that instant, so no subset of the flip is independently green. What *is*
    separable is the additive half: new fields on the UI type, the converter that
    populates them, **and every existing file that stops compiling when a required
    field appears**. That last clause is the whole of it, and it is measurable
    rather than arguable — adding the field and running the repository's own
    typecheck names the files exactly.

    This item was first written as "the answer is always one slice", and that was
    wrong. It generalized from a plan that claimed a purely additive first slice
    while owning none of the six fixture files the new fields broke; review
    rejected that plan, the next one withdrew to a single slice, and the
    withdrawal was read as a property of the class. A later plan on the same issue
    proposed two slices again with the fixture files inside the first, and the
    measurement backs it: nine typecheck errors, seven files, all of them in that
    slice.

    So the honest rule is narrower and more useful than the one it replaces: an
    additive slice is independent exactly when the set of files it owns is closed
    under "what fails to compile without this change". `/pd:slice` verifies that
    by running the build; the plan is where it has to be got right, because a
    slice hypothesis that claims additivity without the closure is the specific
    error that has now been made once and caught once.

11. **The tree guard covers some commands, not all.** `preflight`, `audit`,
    `validate`, `e2e stability`, `task start` and the `slice` commands that read
    the tree (`suggest`, `set`, `join`, `materialize`, `cascade`) refuse to run in
    another issue's tree and print the line that would run them in the right
    one. `publish`, `pr reply`, `defer` and `amendment` do not check: for them
    the `prompt-submit` hook is the only guard. When a `/pd:` command sends its
    prompt from another issue's tree, the hook attaches to that prompt where
    the issue's work is and tells the session to move before the skill starts
    — and a hook that instructs is a prompt, not a gate. The way it would show
    is a reply or a deferral sent for the right issue from the wrong tree.

12. **Materializing a slice moves the tree the session stands in.**
    `slice materialize` checks the slice's branch out in the issue's tree, and
    `slice cascade` does the same for each dependent it rebases, so
    after `/pd:pr` on a graph of several slices that tree stands on the branch
    of the last one published, not on the working branch. With one slice that is
    exactly what the review round needs. With several, the next phase starts
    on a slice branch it may not expect. Building
    slice branches in `verify-DESKTOP-<n>`, which already exists for
    verification, would leave the issue's tree alone.

13. **After the cut, the codified e2e holds one slice.** Preflight's
    `e2e-stability` asks the slice that ships the spec for a series on its
    files and those of the slices it stands on, as its branch has them
    ([section 7](07-preflight.md)). A fix to an independent slice beside it
    asks for no run: no branch holds both, and the spec on its own branch does
    not drive that code. Running the e2e on a tree that holds every slice as
    its branch has it would close the gap, at the price of a tree nobody
    pushes. Nor does the series show which build it ran: the skills build
    before the runs, and nothing records that they did.

14. **The push gate reads command lines, not programs, and is no sandbox.**
    It guards against a session's mistakes: a push nobody consented to, a
    forced one, a write to the tracker, one of podman-desktop's house rules
    broken. It reads what a line runs, through wrappers, shells and `eval`,
    through aliases of git and gh, and through the commands git itself runs
    from its options and settings, and refuses what it cannot read where that
    could hide a gated write ([section 6](06-hooks.md)). It does not read
    what a program decides to run once it is started:

    - code in another language: `python -c`, `node -e`, `perl -e`, which can
      start `git push` through a process call of their own;
    - a script, a Makefile, a `package.json` script run by `pnpm run`, a
      sourced file: the line names the file, and the command is in it;
    - a program run by its path — `./push.sh`, `GIT_SSH`, an askpass or a
      gpg program, a program on git's exec path — and the hooks git runs from
      `.git/hooks` or from the `core.hooksPath` of a configuration file;
    - `ssh` to another host, and a container: what they run runs elsewhere;
    - a setting that runs a command — a pager, an editor, a credential
      helper — written into a configuration file by other means than `git
      config`: an editor, a file written whole, an include. A push reads the
      ssh command, the credential helpers and the receive-pack its
      configuration gives it; any other command reads none of these from a
      file, which would cost a `git config` on every `git status`.

    Reading them would take an interpreter for each language and a reader for
    every file a command can load, and would still be no sandbox: a session
    set on pushing past the gate can write a program that does. What holds
    whatever the line runs: a push token is issued only for an issue in
    `preflight-green`, for one branch, for `gates.push_ttl` — ten minutes
    unless the person sets it otherwise; the skills push only through `pdkit
    publish`, which checks and spends the token itself, or through `pdkit
    gate open` and a `git push` the gate reads; and every refusal is in the
    journal. A push that went around the gate through one of these would land
    unconfirmed, with no token spent: the gate makes that a deliberate act
    rather than a slip, and no more.

15. **An automation is read once, when it is created, and only for its shell
    command.** Open Code runs that command later with no hook, so the gate
    judges it at the call that creates it
    ([section 6](06-hooks.md#a-command-an-automation-runs-later)). Nothing
    else of an automation is verified:

    - **A code action's tool calls.** A probe of 2.4.1 and 2.5.1 with full
      Code Mode on saw each reach `execute.before` when it ran, and the gate
      refuse `gh issue comment` there, and `gh pr create` for want of a token.
      A token open at that moment would count; nothing more was tried.
    - **A prompt action.** In the same probe, the session it steered ran its
      shell call through the gate, which refused it. Nothing more was tried.
    - **A change after creation.** Neither the tools nor the server's routes of
      2.4.1 and 2.5.1 edit an automation's action: pause, resume and 2.5's run
      only stop or start it. Nothing beyond that list was looked at.
    - **What a pdkit command runs.** pdkit's own writes are refused at
      creation ([section 6](06-hooks.md#a-command-an-automation-runs-later)),
      and every other pdkit command is let through, as when the model runs
      it. A few of those run a command line of their own — the loop
      `pdkit diagnosis run --command` is given, the line
      `pdkit validate attach --run` is given, a task's `Done when` under
      `pdkit receipt write` and `pdkit plan probe` — which the gate reads
      neither now nor scheduled.
    - **An automation made another way.** Created through the server's HTTP
      API from a shell command, it is a command line the gate reads, not the
      automation it sends.

16. **A token can outlive a session that crashed, until its TTL.** A session
    start revokes the consent tokens of the issue its tree is for, and no
    other issue's ([section 6](06-hooks.md)): every session on the machine
    shares `$PDKIT_HOME`, and a start that revoked every token cut short a
    review round answering in another tree, its remaining replies refused.
    So a crashed session's tokens are revoked only when the next session
    starts in the issue's tree. Started anywhere else — in the main checkout,
    where `opencode` is started and a `/pd:` command moves the session into
    the issue's tree after its start, or in another issue's tree — it leaves
    them to `gates.push_ttl`, ten minutes unless the person sets it
    otherwise, and until then the gate lets through the write each was
    granted for, in the new session as in the old. The skills ask for a yes
    again in a new session and open a token of their own, so what such a
    token lets through unconfirmed is a write made before that.
    `pdkit gate revoke` drops every token at once. The boundary is the
    issue, not the session: two sessions of one issue still revoke each
    other's tokens at their start.

---

**In brief** — [`architecture/`](../architecture/README.md): [7 · Known weaknesses](../architecture/07-known-weaknesses.md)

← [10 · Scenario coverage](10-scenarios.md) · [Contents](README.md) · [12 · Delivery order](12-delivery-order.md) →
