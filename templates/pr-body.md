### What does this PR do?

<!-- Two to four sentences: what was wrong, what this changes, and why this way
     rather than the obvious alternative. Upstream's review holds a body to
     explaining the problem, not only the solution.

     Then a sentence for each of these, only when there is one to write:
     - where the logic is, and what may be skimmed, when the diff mixes the
       change with edits that only follow from it: "the logic is 40 lines of
       one function; the rest passes its new signature through". The value is
       what a reviewer may SKIP, which is the opposite of listing the changes
       per file — the diff shows those, and upstream asked us not to restate
       them. On a two-file change there is nothing to point at;
     - what is elsewhere: on a sliced issue, the slices the rest went to, by
       branch, or by pull request once it is open — what stops a reviewer
       looking for the other half; a follow-up already filed. A single pull
       request with nothing elsewhere says nothing about it.

     At most one sketch, and only in place of sentences: a fenced `diff`, `ts`
     or `text` block of up to eight lines showing the one shape the change is
     about — a signature across the layers, the order of two events, a state
     that changes. Never a diagram, a file tree or the changes file by file:
     upstream's bodies use none of them.

     A measured before and after, when the change has one — a count, a ratio,
     a time — in a sentence.

     Not the reasoning trail. The analysis that got here is the plan, the plan
     is not published, and a reviewer who wanted it would ask. This section
     has run past four thousand characters of numbered argument for a change
     explainable in four sentences, and the four are what gets read.

     Budget: 900 characters. -->
{{what}}

### Screenshot / video of UI

<!-- Required when the PR changes UI, and then before and after: upstream's
     review rules ask a UI change for both, and its policy on AI-assisted
     contributions asks for a screenshot or a short video as the proof that a
     person ran the change. Each one under a line of what it shows, the way
     upstream's own bodies label them:

       Before: the dialog opens behind the main window.
       <the link GitHub wrote for it>

       After: the dialog opens in front of it.
       <the link GitHub wrote for it>

     The after is the validation's: preflight lists its screenshots, with
     their files. The before is the issue's own screenshot of the same screen,
     which preflight lists after them, where the issue has one; otherwise ask
     the person for one. Nothing in the plugin can upload an image, so each
     goes in as the link GitHub writes when the person drags the file into a
     comment box, and before the self-review reads the body. Never "in a
     comment" or "later": a screenshot promised for later is one the reviewer
     does not have.

     When the PR does not change UI, say so and why rather than leaving the
     section empty: "n/a — no UI change" is an answer, an empty heading is a
     reviewer wondering whether it was forgotten. A description of a behavior
     change is not a screenshot, and this section is not where behavior notes
     go.

     Budget: 200 characters. -->
{{uiEvidence}}

### What issues does this PR fix or reference?

{{issueReferences}}
<!-- The closing line, and nothing else.

       Closes #12345      <!-- last slice of a stack; "Part of #12345" in the rest
       Fixes #12345       <!-- quickfix route

     No requirement table. R-IDs are how this plugin tracks its own work — they
     mean nothing to a reviewer, who has the issue and the diff — and a table
     mapping them to files lists the changes file by file, which upstream asked
     us to drop.
     The trace lives in the issue record and in `prs/<k>.md`, where the people
     who need it can read it.

     Budget: 200 characters. -->

### How to test this PR?

<!-- Each step is an action and an expected result. A reviewer should not have
     to guess what they are looking for. Required regardless of diff size: a
     small change does not make a reviewer better at guessing.

     The proof first: step one is the test that shows the change works — the
     command, and what it checks; for a fix, how to see it fail without the
     change, with the failure execution kept for it (`pdkit task red`), and no
     failure claimed where none was kept. Then one command for the specs this pull
     request touches rather than a step per spec, naming a case only where the
     diff does not make it plain. Then the application: what to open, what to
     do, what should come back, and the cleanup afterwards. Not the typecheck,
     the lint or the formatter: CI runs them on every push, and a reviewer who
     runs them learns nothing CI did not already say.

     THE ONE SECTION WITH NO BUDGET. Everything else here is being cut; this is
     not. A reviewer executes this section rather than reading it, which is why
     it is the last place to save room.

     This is a comment rather than a blockquote on purpose. A blockquote
     renders, and a reviewer would be reading instructions addressed to the
     author. -->
{{steps}}

**Notes for reviewers**
<!-- What CI could not judge, and the platform you checked it on: CI passing on
     something it never exercised reads as proof, which is worse than CI
     failing, and upstream's review asks every change which platforms it was
     verified on. And what the plan decided this body has to disclose — each
     line its `Body must disclose` names for this pull request, in a sentence
     of the reviewer's words: a behavior that changes without being asked for,
     a duplication kept on purpose, a decision the person made, what a revert
     of this pull request would not undo. A reviewer who is not told asks, and
     the person answers on the pull request what was settled before any code.
     And, when the box below stays empty, why, in a clause.

     Mandatory when preflight flagged build, packaging or platform-specific
     behavior, or listed lines the plan's `Body must disclose` names for this
     pull request; otherwise one line, the platform.

     What does NOT go here, and where it goes instead: the review history
     (the pull request conversation has it), residual risks and design
     alternatives (a review comment, or the issue), behavior nuance a reviewer
     cannot act on (nowhere). This section has passed four thousand characters
     that way.

     Budget: 400 characters. -->
{{notes}}

<!-- Upstream's line, word for word, and the author's to answer: `testsCovered`
     is `x` when this pull request carries the tests that cover the change —
     for a fix, a case that fails without it — and one space when it does not,
     with the reason in Notes for reviewers. An empty box under tests that do
     cover the change tells a reviewer they do not. -->
- [{{testsCovered}}] Tests are covering the bug fix or the new feature

<!-- Filled in for you. The login comes from the `origin` remote of this clone,
     which `pdkit init` already read, so there is nothing to type and nothing to
     keep in step. When no login can be established the clause is left out
     rather than rendered empty: a footer may say less than usual, and must
     never name somebody who did not look.

     It is stated at all because a reviewer is entitled to know how a change
     reached them, and because the second half is the part that matters — a
     named person read this before it was opened.

     The harness is filled in too, after the plugin's name: preflight checks a
     pull request that is already open against this template again, and one
     opened under another harness names that one there. -->
<sub>Prepared with podman-desktop-kit{{harness}}{{reviewedBy}}</sub>
