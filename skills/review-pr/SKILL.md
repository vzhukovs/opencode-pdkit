---
name: review-pr
description: "Review someone else's pull request with upstream's own review skill, as a maintainer would run it."
argument-hint: "<pr-number>"
disable-model-invocation: true
model: claude-agent/opus#high
---

Outside the issue lifecycle entirely. Nothing here moves a state machine, and
nothing here is published.

The review is upstream's own: the skill podman-desktop keeps in its repository,
`review-podman-desktop`, which a maintainer runs on every pull request.
`pd-upstream-review` runs it as written. Nothing of the plugin's is added to
its judgment and nothing is taken out, so what lands in the report is what a
maintainer's run of the skill would most likely say.

## 1. The facts

```
pdkit review fetch <k>
```

Fetches `refs/pull/<k>/head` and reads the diff locally, from where the pull
request branched rather than from where upstream is now — against the tip it
would carry every commit that landed since, and the review would ask the author
about work they never did.

What comes back is mechanical and already done: files by layer, whether the
public API is touched, exported symbols that reach `extension-api.d.ts`,
schemas changed with nothing generated beside them, added files without a
license header, the threads reviewers have already opened, the linked issue
with its text — and, last, where upstream's review skill is kept and which
version, read from the base branch. These are for the person who reads the
report beside it. The review gathers what it reads itself, as its procedure
says.

If the skill cannot be read — the `review` line says why — stop there and say
so: a review written without it is not upstream's.

## 2. The review

One `pd-upstream-review`. Its brief is:

- the `review` line and the paths of `skill`, `procedure`, `rules` and
  `comment`, as `review fetch` printed them;
- `target: somebody else's open pull request, #<k>`, the commit its head was
  fetched as and the base it branched from, from the `diff` line.

Nothing else: not the facts above, not the threads. Upstream's procedure has
the review judge before it reads what others said, and mark what was already
raised afterwards; it reads the pull request itself, through `gh`.

Save the comment it returns, whole, to a file under `$PDKIT_HOME/reviews/`.

## 3. The report

```
pdkit review render <k> --report <that file> --reveal
```

Writes `reviews/<k>.md`: the verdict and the counts read out of the review,
the commit it read and the version of the skill, and the review itself as it
was written. A review whose counts disagree with its own bullets is refused —
ask `pd-upstream-review` for the review again rather than editing it.
`--reveal` opens it in the file manager, because the report lands under
`$PDKIT_HOME`, outside whatever window is already open; where there is no
desktop it says so on one line and the render still succeeds.

Then show the person the verdict, the counts, and the facts of step 1 that
the review did not speak to — a public API touched, a schema with nothing
generated, a missing license header. Those are for them to weigh. The review's
own "Not verified" section is what a human still has to check.

## Discipline

The verdict is the skill's. Do not re-review the diff in this session, do not
soften or harden a finding, and do not add one: a finding of the plugin's
beside the skill's is the second voice this command was rebuilt to remove. If
the review looks wrong, the person says so on the pull request, in their own
words.

## Publishing

Nobody publishes but you. The report lands in `reviews/<k>.md`; posting it is a
human action, in your own words and under your own account — upstream's AI
policy asks for exactly that. The hook refuses the write in any case: a review
comment needs a `reply` token, and reviewing someone else's pull request has no
issue and no state to issue one from.
