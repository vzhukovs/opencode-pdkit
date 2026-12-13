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
`pr-open`. Either push says `--no-follow-tags`, so a configuration that
follows tags sends none with the branch.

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
  substitution, named by absolute path, behind a wrapper program (`env`, `sudo`,
  `nice`, `nohup`, `timeout`, `exec`, `pnpm exec`, …) or a keyword (`if`, `!`),
  in a shell's `-c` string or a here-document a shell reads, or in `eval`'s
  words
- a git alias that runs one: set by `-c` (`git -c alias.p=push p`), in
  `GIT_CONFIG_*` in front of the command, or in any configuration file git
  reads, and a `!` alias whose shell command pushes. The gate reads the alias
  where the command runs and judges what it runs, by every rule on this page
- a push from a tree that fetches from somebody else's project, sent to
  podman-desktop or the fork by `remote.<r>.pushurl`, `url.<base>.pushInsteadOf`
  or `insteadOf`: the gate reads where a push goes as git computes it, not
  where the tree fetches from
- `gh pr create|new|edit|review|comment|close`; `gh issue create|new|comment|close|develop`
  are refused always. A gh alias of one — `gh p` with `gh alias set p 'pr
  create …'`, or under a group, `gh pr m` — is judged as what it runs, a shell
  alias (`--shell`, `!`) as the line it runs; and an option in front of the
  subcommand hides nothing: `gh pr -R <repo> merge 1` is the merge it is
- `gh api` with a mutating method, or with none named a field or a body, in
  any spelling gh takes (`-XDELETE`, `-iX DELETE`, `--field=…`; of two
  methods, the last), and `gh api graphql` carrying a mutation or reading its
  document from a file. With GET named the fields are a query: `gh api -X GET
  -f q=… search/issues` reads

A push that names no refspec is checked against the branch its configuration
sends it to: under `push.default=upstream`, the branch HEAD tracks, which for a
branch made from `origin/main` is `main`.

Every write of a line needs its token, checked before any is spent: `git push
origin DESKTOP-12345/slug && git push origin main` is refused for main on the
token for the slice, and so is `git push origin DESKTOP-12345/slug main`. The
refusal names each branch no token covers. The push and the pull request it
opens go on one token in one line as in two, the push first.

Refused **always**, token or not:

- `git push --force` and `-f`, whatever lease stands beside them
- `git push --force-with-lease` that names no commit: bare, `=<ref>` alone, or
  a ref or a short id after the colon
- a `+` refspec — `+<b>`, `+HEAD:<b>`, `+refs/heads/<b>:refs/heads/<b>` — which
  git lets override any lease, and `remote.<name>.push` set to one by `-c` or in
  the repository's configuration: a push to that remote that names no refspec is
  forced with it, and the gate refuses a push there while it stands
- a push that deletes: `--delete`, `-d`, `--prune`, a `:<b>` refspec, or
  `remote.<name>.push` set to one. Delete a branch on GitHub, beside the pull
  request it carries
- `git push --mirror`, and `remote.<name>.mirror` set by `-c` or in the
  configuration
- a push of every branch, or of a pattern: `--all`, `--branches`, `:`, a `*`
  refspec, and with no refspec `remote.<name>.push` set to a pattern or
  `push.default=matching`. A token covers one branch: push it by name
- a push that sends tags: `--tags`, `--follow-tags`, a refspec under
  `refs/tags/`, or `push.followTags` set in the configuration, unless the line
  says `--no-follow-tags`. pdkit never pushes a tag, and a token is consent
  for the branch alone
- a push without `git push`: `git send-pack`, `git http-push`, `git subtree
  push`; and `git-push` called by its own name is `git push`
- a branch written through gh, which no push token answers for: `gh pr merge`,
  `gh pr update-branch`, `gh pr revert`, `gh pr close --delete-branch`, `gh
  repo sync` with `--force`, a repository named or `--source`, `gh repo
  delete`, and `gh release create|edit|delete`, which write tags. A bare `gh
  repo sync`, which fast-forwards the local clone, runs
- each of those abbreviated: git takes `--force-w` for `--force-with-lease`,
  `--m` for `--mirror`, `--de` for `--delete`, and the gate reads them as git
  does; and each of them through an alias
- a push inside a `!` alias that hands it its arguments through the shell
  (`"$@"`, `$1`): which branch it lands on is the shell's to say
- a push with a word the shell fills in — a variable, a substitution, a
  pattern — or behind `xargs`: `git push -u origin "$(git branch
  --show-current)"` is refused, and is written `git push -u origin
  DESKTOP-12345/slug`, the name `git branch --show-current` prints. A `gh`
  write with such a word is refused the same way; a body goes in with
  `--body-file`
- a command whose program the shell fills in (`$(which git) push`, `eval
  "$CMD"`), and a shell reading its commands from a pipe (`… | bash`), or one
  whose syntax the gate does not read running a string (`fish -c`): what it
  runs could be a push, and the gate cannot read it
- a push, or a `gh` write a token would answer, inside a command git runs:
  `git rebase --exec`, `git bisect run`, `git submodule foreach`, `git
  difftool --extcmd`, a filter of `git filter-branch`, and a pager, an
  editor, an ssh command or a credential helper given on the line (`git -c
  core.pager=…`, `GIT_EDITOR=… git commit`). git runs it once for each
  commit, file or submodule, or only when its output goes to a terminal, and
  a token covers one push: push on a line of its own. A forced push in one is
  refused as forced, and the refusal names what ran it
- `core.hooksPath` set on the line: git runs the hooks of that directory in
  place of the repository's, and Husky's are skipped as `--no-verify` skips
  them
- a push, or a subcommand that may be an alias of one, whose configuration the
  gate cannot read: a file git cannot parse, a value in front of the command the
  shell fills in, `cd` to a place the gate cannot name or one the line makes, a
  variable `export`ed for the commands after it, a remote defined by a file
  under `.git/remotes`. The refusal says which. A builtin such as `git status`
  is never refused for it
- `git config` setting an alias that runs a push or anything else refused here,
  a command git runs from a setting — a pager, an editor, an ssh command, a
  credential helper — that is one, a forced or deleting `remote.<name>.push`,
  `remote.<name>.mirror`, `core.hooksPath`, or an include; `git clone -c` or
  `--config` setting one in the clone; and `git remote add --mirror`. The
  setting stays behind, and a command from a terminal where no gate stands, or
  a builtin, which reads no configuration, would run as it says. A push reads
  the ssh command and the credential helpers it runs from its configuration
- `gh alias set` writing an alias that runs anything refused or gated here, or
  one the gate cannot read (from standard input, from a variable, starting
  with an alias or an extension), and `gh alias import`, which reads a file the
  gate does not: set each alias with `gh alias set`
- a gh extension — `gh <name>` that is neither a command gh ships nor an alias —
  and `gh extension exec`: an extension is a program the gate cannot read. Run
  it yourself, outside the session, if it is yours to run; installing one is not
  refused
- `gh copilot`, which starts the GitHub Copilot CLI: an agent that runs
  commands and writes to GitHub where the gate cannot see. Do the work in the
  session; Copilot CLI is yours to run, outside it
- any other command gh added at the top after 2.83 — `gh licenses`, `gh
  skill`, `gh discussion`, `gh event` — which the gate has not been taught:
  `gh api` reads what you need
- a command gh added under a group after 2.83 — `gh repo read-file`, `gh issue
  artifact` — while gh's configuration sets an alias of its name, which an
  older gh runs instead
- a gh command whose subcommand the shell fills in (`gh pr "$SUB" 1`), or
  whose aliases cannot be read — a `GH_CONFIG_DIR` the shell fills in, or
  exported for the commands after it
- `git add -A` and `git add .`
- `git rebase -i` — the husky `commit-msg` hook adds `Signed-off-by` to a message
  that already has one, then rejects the duplicate it created. Squash with
  `git reset --soft <base> && git commit`
- `git commit --no-verify`

Ordinary work is untouched: `git status`, `git add <path>`, `git commit -m`,
`git commit -m "$(cat msg)"`, `gh pr view`, `gh api` reads, an everyday alias
such as `git st` or `gh co 12`, `bash -c "npm test"`, `timeout 60 npm test`,
`git rebase --exec "npm test" <base>`, `git -c core.pager=less log`,
`GIT_EDITOR=true git rebase --continue`. If a refusal looks wrong, `pdkit doctor
--gate-selftest` says whether the gate is behaving; rephrasing the command is not a
fix, and the parser was written for exactly that attempt.

---

**The design** — [6 · Hooks](../../specification/06-hooks.md), [`/pd:pr`](../../specification/04-contracts/pr.md), [architecture · Hooks](../../architecture/06-hooks.md)

← [What preflight actually runs](preflight.md) · [Reference](README.md) · [The ownership hook](ownership.md) →
