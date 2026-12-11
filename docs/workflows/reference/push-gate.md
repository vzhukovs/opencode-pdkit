# The push gate

[Workflows](../README.md) › [Reference](README.md)

Nothing reaches GitHub without a consent token, and a token is issued for one
branch, expires in ten minutes, and is spent on first use.

```
pdkit gate open --issue 12345 --branch DESKTOP-12345/slug
git push origin DESKTOP-12345/slug
pdkit pr create --issue 12345 --branch DESKTOP-12345/slug --title … --body body.md
```

`pdkit publish --issue 12345 --branch DESKTOP-12345/slug --title … --body body.md`
is the same sequence, with `pdkit state 12345 --to preflight-green` in front, as
one command. It asks nothing — the reading happens before it — and has no flag
that skips or loosens a step. It checks a stacked slice's base before pushing
rather than after, and if it stops between the push and the pull request it
says so: the branch is public, the token has its pull-request half left, and
the `pdkit pr create` to finish with is printed. With `--pr <k>` instead of a
title and body it updates an open pull request: a force-push, then back to
`pr-open`.

A force-push drops whatever the branch does not hold, and the branch of an
open pull request is not ours alone: a maintainer may push to it, and so may
the author from another clone. So `--pr` first reads the head the fork holds
and measures it as `pdkit pr diff` does, from the commit `pdkit publish` last
pushed. A commit pushed since that the local branch does not have — as an
ancestor, or as a commit with the same patch — refuses the push before the
token, with the commits and the git commands that bring them in: a rebase
onto the head, a cherry-pick onto a branch rewritten since, or a merge. With
no push of pdkit's on record, the head `pdkit pr refresh` last read stands in
for it; with neither, a push that would drop anything is refused until a
refresh. The push is then leased on the head it measured,
`--force-with-lease=refs/heads/<b>:<head>`, so git refuses it if the branch
moves in between. A bare `--force-with-lease` leases on the remote-tracking
ref; any fetch moves that ref onto somebody else's commits, and the push then
drops them without a word.

By hand, the gate lets a forced push through in that form alone, with a token,
and `<head>` the whole commit id:

```
git push --force-with-lease=refs/heads/DESKTOP-12345/slug:<40-character commit> origin DESKTOP-12345/slug
```

A lease with no commit after the colon, or with a ref or a short id there, is
refused as the bare one is: git reads all of them through a ref. Which commit
you name the gate does not check. After somebody else's commits are brought in,
the right one is their head, and nothing on record holds it until a refresh
reads it; a check against the record would refuse the very push that keeps
them. What a push would drop is what `pdkit pr diff` shows and `pdkit publish
--pr` refuses on, which is why the command is the better way to push to an open
pull request.

`gate open` refuses unless the issue is in `preflight-green` and the branch belongs
to that issue. Both are checked inside `pdkit` rather than asked of the caller.

Refused without a token, and refused the same way whether you type it or an agent
does:

- `git push` in any shape — chained behind `&&`, in a subshell, in a command
  substitution, named by absolute path, or behind a wrapper program (`env`, `sudo`,
  `nice`, `nohup`, …)
- `gh pr create|edit|merge|review`, `gh issue create|comment|close`
- `gh api` with a mutating method, and `gh api graphql` carrying a mutation

Refused **always**, token or not:

- `git push --force` and `-f`, whatever lease stands beside them
- `git push --force-with-lease` that names no commit: bare, `=<ref>` alone, or
  a ref or a short id after the colon
- a `+` refspec — `+<b>`, `+HEAD:<b>`, `+refs/heads/<b>:refs/heads/<b>` — which
  git lets override any lease, and `remote.<name>.push` set to one by `-c`
- a push that deletes: `--delete`, `-d`, `--prune`, a `:<b>` refspec. Delete a
  branch on GitHub, beside the pull request it carries
- `git push --mirror`, and `remote.<name>.mirror` set by `-c`
- each of those abbreviated: git takes `--force-w` for `--force-with-lease`,
  `--m` for `--mirror`, `--de` for `--delete`, and the gate reads them as git
  does
- `git add -A` and `git add .`
- `git rebase -i` — the husky `commit-msg` hook adds `Signed-off-by` to a message
  that already has one, then rejects the duplicate it created. Squash with
  `git reset --soft <base> && git commit`
- `git commit --no-verify`

Ordinary work is untouched: `git status`, `git add <path>`, `git commit -m`,
`gh pr view`, `gh api` reads. If a refusal looks wrong, `pdkit doctor
--gate-selftest` says whether the gate is behaving; rephrasing the command is not a
fix, and the parser was written for exactly that attempt.

---

**The design** — [6 · Hooks](../../specification/06-hooks.md), [`/pd:pr`](../../specification/04-contracts/pr.md), [architecture · Hooks](../../architecture/06-hooks.md)

← [What preflight actually runs](preflight.md) · [Reference](README.md) · [The ownership hook](ownership.md) →
