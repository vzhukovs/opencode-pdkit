# `/pd:review-pr <pr#>` — reviewing somebody else's pull request

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:review-pr`

The machine goes first here as well. `pdkit review fetch <k> [--json]`:

| Collected | Why |
|---|---|
| the diff `merge-base...refs/pull/<k>/head`, locally | against the tip of `main` it would carry every commit landed since, and the review would ask the author about work they never did |
| files → packages → layers | how many layers are mixed in one PR is the main cause of slow review |
| whether `extension-api.d.ts` is touched; diff exports found in it | the `RunOptions` trap in somebody else's PR is the same trap as in ours |
| schemas changed without `generate:schemas` | an upstream rule, living in `lib/upstream.js` |
| SPDX on added files | the same |
| the linked issue and its text | without it, `Requirement fit` is filled with nothing but guesses |
| review threads that already exist | for the person reading the report: what reviewers said already |
| CI status | a red CI is not a reviewer's finding, but it is context for one |
| where upstream's review skill is kept, and which version | read from `upstream/main`: the review that follows is the skill's, and refuses to run without it |

**Commit scope is not checked here.** Upstream does not require it; scope is our
own discipline, and spending an author's attention on a rule their project does
not have is how a review loses the standing to raise the ones it does.

Then the review itself, which is upstream's: `pd-upstream-review` runs
`review-podman-desktop`, the skill podman-desktop's maintainers run on every
pull request, as it is written — its procedure, its rules, its verdict table and
its calibration of what blocks in practice, and its comment format. Its brief
is where the skill is kept and the pull request with the commit its head was
fetched as; not the facts above, and not the threads. The procedure has the
review judge before it reads what others said, and mark what was already
raised afterwards.

**Nothing of the plugin's is added to its judgment.** The review used to be the
plugin's own: four axes in parallel and a synthesis, each with prompts of the
plugin's. That was a second reviewer beside the one a maintainer runs, and the
two disagreed — a pull request the axes passed came back with Request changes
from upstream's run. Now the verdict is the skill's, and this command neither
softens nor hardens a finding, nor adds one. Its own `Not verified` section is
what a human still has to check.

`pdkit review render <k> --report <file>` writes `reviews/<pr>.md`: the verdict
and the counts read out of the review, the commit it read and the version of
the skill, and the review as it was written. A review whose counts disagree
with its own bullets is refused, rather than written with numbers nobody can
trust.

The report lands in `reviews/<pr>.md` and **is not published**. A comment on
somebody else's PR is an outward write, which needs a `reply` token, and a review
of a foreign PR is tied to no issue and therefore to no state such a token could
be issued from. A human publishes it, in their own words and under their own
account.

---

**In practice** — [`workflows/`](../../workflows/README.md):

- [§13 — Reviewing someone else's pull request](../../workflows/13-reviewing-others-pr.md)

← [`/pd:reset`](reset.md) · [Contents](../README.md) · [`/pd:knowledge`](knowledge.md) →
