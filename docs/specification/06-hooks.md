# 6. Hooks — where a prompt does not guarantee

[Specification](README.md) › Section 6

Instructions in skills are advisory. Hooks are deterministic.

**The constraint that shapes the whole construction.** A hook is tied to a
point in the host — at most to a tool — never to a command string. In Open Code
a plugin's hook is a callback at a point of the server — before a tool runs,
after it, on a prompt, when a session is about to go idle — and it is called
for every call at that point, whatever the tool and whatever the command. Under Claude Code the
`matcher` of `hooks.json` was compared only against the tool name, so
`Bash(git push*)` could not be written either. Either way the conditions on the
command string are applied by code in `lib/hooks/`, and the hook itself stays
thin.

The ten events are one table, `lib/hooks/events.js`, with the handler each one
runs. Where each stands in Open Code is the hook bridge's (`WIRING` in
`opencode/bridge/hooks.js`), and a test holds the two to the same events. On
every call the bridge first filters by tool, so a call no event looks at
starts nothing; then it builds the payload Claude Code would have sent for the
same moment, starts `node <plugin>/bin/pdkit hook <event>` with it on stdin,
with a deadline of ten seconds, and turns the answer into what Open Code does
with the call. The handlers were written against that payload and did not
change: what changed is the host, not the rules.

| Event | Where it stands in Open Code | What it looks at | Under Claude Code |
|---|---|---|---|
| `pre-bash` | `execute.before`, registered first, by the entry point | every call whose input has a string `command`: `shell`, and any other tool with such a field; and the command a call schedules for Open Code to run later ([below](#a-command-an-automation-runs-later)) | `PreToolUse` on `Bash` |
| `pre-write` | `execute.before`, after the gate | `write`, `edit`, `patch`: one run per file the call would touch | `PreToolUse` on `Write\|Edit` |
| `post-write` | `execute.after` | the same tools, a call that completed: each file it left on disk | `PostToolUse` on `Write\|Edit` |
| `post-claim` | `execute.after` | the same, markdown files only, with the text the call wrote | `PostToolUse` on `Write\|Edit` |
| `post-bash` | `execute.after` | `shell`, a command that exited 0 | `PostToolUse` on `Bash` |
| `post-read` | `execute.after` | a `read` that returned a page of a file; a `grep` cut at its limit | `PostToolUse` on `Read\|Grep` |
| `subagent-stop` | the session hook `experimental.idle` | a child session about to go idle | `SubagentStop` |
| `session-start` | the session hooks `prompt` and `fork`, and the event `session.compaction.ended` | a session's first prompt, a fork, a compaction that ended | `SessionStart` |
| `pre-compact` | the session hook `compaction` | a compaction, before the summary is asked for | `PreCompact` |
| `prompt-submit` | the session hook `prompt`, beside `session-start` | a prompt a `/pd:` command labeled as its own | `UserPromptSubmit` |

What a handler's answer becomes is the bridge's to say (`opencode/bridge/answer.js`):

- **a refusal before a tool** — exit 2 from `pre-bash` or `pre-write` — refuses
  the call, and the model gets the handler's reason as the call's error;
- **text after a tool** — `additionalContext`, and the reason of a `post-write`
  exit 2 — becomes the last text part of the tool's result, which is the one
  thing of a call Open Code hands the model; the call stays a success;
- **a refusal of a subagent's stop** goes into the child session as a message,
  and the subagent carries on with it ([below](#receipts-and-why-the-ceiling-holds));
- **the session summary** becomes an instruction entry of the session, which
  the model reads as `<context key="opencode-pdkit">`;
- **the context of `prompt-submit`** is attached to the prompt as a text file,
  `pdkit-context`;
- what has no way to anyone here — a message meant only for the person, what a
  handler wrote to stderr while it allowed, a handler that could not run on an
  event that fails open — is one line in the Open Code server's stderr, where
  Claude Code put the same lines: its debug log.

The rules the handlers apply:

| Handler | Rule | Behavior |
|---|---|---|
| `pre-bash` | `git push`, `gh pr create` | deny without a valid **`push`** token for every branch the line sends — each push of the line, each ref a push sends — otherwise allow and spend each: a push its token's push, `gh pr create` its pull request ([below](#every-write-of-a-line-every-ref-of-a-push)). Allowed without a token where the command is proven to act outside podman-desktop (below) |
| `pre-bash` | `git push --all`, `--branches`, a `:` or `*` refspec, `remote.<name>.push` set to a pattern, `push.default=matching` with no refspec | deny: it sends every branch, or every one a pattern matches, and a token covers one |
| `pre-bash` | `git push --tags`, `--follow-tags`, a refspec under `refs/tags/`, or `push.followTags` set where the push runs and no `--no-follow-tags` on the line | deny always: a push token is consent to publish one branch, and pdkit never pushes a tag |
| `pre-bash` | `gh pr edit/review/comment/close`, `gh api` with a mutation — a method other than GET or HEAD, or with none named a field or a body, its options read as gh reads them (`-XDELETE`, `-iX DELETE`, the last of `-X GET -X DELETE`, `--field=…`, `-fk=v`, `--input=…`), a graphql document that is a mutation or is read from a file | deny without a valid **`reply`** token for that PR — for each PR the line writes to. Such writes belong to no branch, and the token is not spent: the unit of consent is the batch. With GET named, gh sends the fields as the query string, and the call is a read |
| `pre-bash` | `gh pr merge`, `gh pr update-branch`, `gh pr revert`, `gh pr close --delete-branch`; `gh repo sync` with `--force`, a repository named or `--source`; `gh repo delete` | **deny always**: each writes or deletes a branch on GitHub — upstream's base, the pull request's own, the fork's — with no push, and no token answers for it. A bare `gh repo sync`, which fast-forwards the local clone, runs |
| `pre-bash` | `gh release create/new/edit/delete` | **deny always**: a release creates, moves or deletes a tag, and pdkit pushes no tag |
| `pre-bash` | `git send-pack`, `git http-push`, `git subtree push` | **deny always**: each updates a remote's refs without `git push`, past every rule a push is held to. A program named `git-<name>`, by path or not, is read as `git <name>`, and one ending in `.exe` as the program it names |
| `pre-bash` | `gh issue comment`, `gh issue create/new/edit/close`, `gh issue develop` | **deny always.** No state authorizes a write to the tracker, and the one route that produces issue text says a human posts it; `develop` makes a branch on GitHub besides. A gate that cannot open is worse than a refusal that says what to do |
| `pre-bash` | `git push --force`, `-f` | deny always: it replaces the branch whatever it holds, and overrides a lease written before it or after |
| `pre-bash` | `git push` with a lease that names no commit: `--force-with-lease` bare, `--force-with-lease=<ref>` alone, or a ref or a short id after the colon | deny always. Such a lease reads the remote-tracking ref, which any fetch moves onto somebody else's commits, and the push then drops them; git reads a ref or a short id after the colon through a ref as well. A forced push reaches the token check only as `--force-with-lease=<ref>:<whole commit id>`, the form `pdkit publish --pr` pushes. Which commit it names is not checked ([below](#a-forced-push-goes-through-only-leased-on-its-commit)) |
| `pre-bash` | `git push` with a `+` refspec, or with `remote.<name>.push` set to one by `-c` or in the configuration where the push runs | deny always: git lets a `+` override any lease, explicit or not, so it has no leased form. Set by `--config-env`, the value is out of sight and refused unread. The configuration is read for every remote the push may go to ([below](#what-git-reads-besides-the-line)), and the refusal names the setting |
| `pre-bash` | `git push --delete`, `-d`, `--prune`, a `:<branch>` refspec, or `remote.<name>.push` set to one | deny always: deleting the branch of an open pull request closes it, and a push token is consent to publish a branch. No phase deletes one, and after a merge no push token can be issued |
| `pre-bash` | `git push --mirror`, or `remote.<name>.mirror` set by `-c` or in the configuration where the push runs | deny always: it force-updates every ref on the remote and deletes those the clone lacks |
| `pre-bash` | a git alias: set by `-c`, by `GIT_CONFIG_*` in front of the command, or in any configuration file git reads | judged as what it runs, by these same rules: an alias of a plain push asks for the push token, an alias of a forced one is refused, `git st` runs. A `!` alias is the shell command it runs, with its arguments after it ([below](#what-git-reads-besides-the-line)) |
| `pre-bash` | a gh alias, at the top or under a group (`gh pr m`), in gh's configuration | judged as what it runs, by these same rules: an alias of `pr merge` is refused, an alias of `pr create` asks for the push token, `gh co` runs. A shell alias is the line `sh -c` runs, its arguments at `$1` and on ([below](#what-gh-reads-besides-the-line)) |
| `pre-bash` | a push, or a `gh` write a token would answer, inside a `!` alias of git or a shell alias of gh that reads its arguments (`"$@"`, `$1`) | deny always: which branch or pull request it writes to is the shell's to say, so no token answers for it |
| `pre-bash` | a gh command whose name is neither one gh ships nor an alias — an extension — and `gh extension exec` | deny: gh runs an extension's program, which the gate cannot read |
| `pre-bash` | `gh copilot`, which gh ships from 2.86 | **deny always**: it starts the GitHub Copilot CLI, an agent that runs commands of its own and writes to GitHub with the person's gh credentials, none of it through the gate. Refused by name: an alias named `copilot`, which such a gh does not run in its place, changes nothing |
| `pre-bash` | any other command gh added at the top after 2.83 — `licenses`, `skill`, `discussion`, `event` — which the table of what gh ships carries with the version that added it ([below](#what-gh-reads-besides-the-line)) | deny: the gate has not been taught what it reads or writes, and on an older gh its name runs an extension or an alias; each was refused as an extension before the table listed it. One added under a group — `repo read-file`, `issue artifact`, `extension uninstall` — is judged by the rules as written, and refused, unread, where an alias of its name stands, which a gh before it runs instead |
| `pre-bash` | a gh command whose subcommand the shell fills in, or whose aliases the gate cannot read | deny: what it runs could be a write, and the gate cannot read it. gh's configuration is read with what is in front of the command; a variable the line sets for the commands after it, a value the shell fills in, a chain past eight, a gh that cannot be run or cannot read it, refuse it. A command gh ships is never refused for this |
| `pre-bash` | `gh alias set` writing an alias that runs a command the gate refuses or holds to a token, or one out of its sight — from standard input, filled in by the shell, starting with a name gh does not ship; `gh alias import` | deny always: the gate reads an alias when it runs, but the alias outlives the session, and the person's own gh, where no gate stands, would run it as it says |
| `pre-bash` | a `git push` with a word the shell fills in when it runs — a variable, a substitution, arithmetic, a pattern — or with arguments `xargs`, `parallel` or `find -exec` add | deny always: which branch it sends, or how, is not on the line, and no token answers for it. `git push -u origin "$(git branch --show-current)"` among them: the refusal shows it with the branch spelled out ([below](#what-another-program-runs-and-what-the-shell-fills-in)) |
| `pre-bash` | a `gh` write a token would answer, with such a word: `--body "$(cat reply.md)"`, a number in a variable, a graphql document from a substitution | deny always, the same way; a body goes in with `--body-file` |
| `pre-bash` | a command whose program the shell fills in (`$(which git) push`, `"$GIT" push`, `eval "$CMD"`), a shell reading its commands from a pipe or a process substitution, a shell whose syntax the gate does not read running a string (`fish -c`, `pwsh -c`, `cmd /c`), command lines nested more than eight deep | deny: what it runs could be a gated write, and the gate cannot read it |
| `pre-bash` | a push, or a `gh` write a token would answer, inside a command git runs: `git rebase --exec`, `git bisect run`, `git submodule foreach`, `git difftool --extcmd`, a filter of `git filter-branch`, `git grep -O`, a pager, an editor, an ssh command, an external diff or a driver, a credential helper, `core.fsmonitor`, a remote's upload-pack or receive-pack — given by an option, by a setting on the line (`-c`, `--config-env`, `GIT_CONFIG_*`) or by a variable in front of the command (`GIT_PAGER`, `GIT_EDITOR`, `EDITOR`, `GIT_SSH_COMMAND`, …) | deny always: git runs it once for each commit, file or submodule, with words of its own after it, or only when its output goes to a terminal, and a token covers one push. Every other command in one is judged by these same rules, a forced push as forced ([below](#the-commands-git-runs)) |
| `pre-bash` | `core.hooksPath` set on the line, whatever the subcommand | deny always: git runs the hooks of that directory in place of the repository's — Husky's are skipped, as `--no-verify` skips them — and the gate cannot read them |
| `pre-bash` | a git command given a setting that may name a command and whose value the gate cannot read: `--config-env` naming a variable the line does not set, a key the shell fills in, `GIT_CONFIG_PARAMETERS` in a form git does not read, commands git runs nested more than eight deep | deny, a builtin included: what git runs from it could be a gated write |
| `pre-bash` | a `git push`, or a subcommand that is not a builtin, whose configuration the gate cannot read | deny: git could not read it, the shell fills in what decides it, the line changes directory to a place the gate cannot name or sets a variable for the commands after it, an alias chain runs past eight, a remote is defined by a file under `.git/remotes` or `.git/branches`. A builtin is never refused for this |
| `pre-bash` | `git config` setting an alias that runs a command the gate refuses or holds to a token, a command git runs — a pager, an editor, an ssh command, a credential helper ([below](#the-commands-git-runs)) — that is one or that the shell fills in, a forced or deleting `remote.<name>.push`, `remote.<name>.mirror` true, `core.hooksPath`, or an include; `git clone -c` or `--config` setting one in the repository it makes; `git remote add --mirror` | deny always: the setting outlives the session, and a command from a terminal where no gate stands — or a builtin, which reads no configuration — would run as it says |
| `pre-bash` | `git add -A`, `git add .` | deny always, with a hint to list paths |
| `pre-bash` | `git rebase -i` | deny, hint `git reset --soft <base>` — husky's `commit-msg` appends `Signed-off-by` and then rejects the duplicate it created. A rebase that is not interactive runs no `commit-msg` hook, `--exec` or not, and `git rebase --exec "npm test" <base>` runs |
| `pre-bash` | `git commit --no-verify` | deny |
| `pre-bash` | a command an automation would run later — an automation's shell action (Open Code 2.4.0 and later), a schedule's `if` or `until` check (2.3.0, behind its `schedules` flag) — read from the call that creates it | deny what a rule above would deny or let through only on a token, whatever tokens are open: Open Code runs it by itself, with no hook, and a token is consent to a write now. Deny as well, in any tree, one of pdkit's own writes — `pdkit publish`, `pdkit gate open`, `pdkit pr create`, `pr reply`, `pr supersede` — which no rule matches, since each opens or checks its token itself, and a pdkit command whose command or action the shell, or a program in front, fills in. No token is spent. Every other command is let through, and outside podman-desktop, where proven, any but those ([below](#a-command-an-automation-runs-later)) |
| `pre-write` | a path outside the active task's `Owns` | deny |
| `pre-write` | the active task's `Owns` is recorded and **empty** | deny every path: the plan made it a verification, and a verification writes nothing. Empty is not missing |
| `pre-write` | no `Owns` recorded for the active task | allow with a message naming `pdkit task sync` — nobody has synced the plan, so nothing is known rather than nothing is owned |
| `pre-write` | no active task in this working tree | allow — the restriction belongs to executing a planned task, not to having the plugin installed |
| `post-write` | a new file without the SPDX header | exit 2 with the text to paste |
| `post-write` | `*.ts` under schemas | remind about `generate:schemas`, mark `schemas_dirty` |
| `post-bash` | a command with a window (`grep -A/-B/-C`, `sed -n a,bp`, `awk` on `NR`, `head`/`tail` reading a file, itself or piped from `cat`, `bat`, `nl` or `git show`) whose output ends with more `{` opened than closed | add the context: the block was cut, what lies past the window is unread rather than absent, and the rule in `knowledge/pitfalls.md`. Never blocks. Runs in every repository: the rule is true anywhere, and the reads it exists for include a clone of a reference project. A message after a tool reaches the model only as part of the tool's result: `pdkit hook` sends it as `additionalContext`, and the bridge adds it to the result as its last text part |
| `post-read` | a `read` that returned a page of a file — it started past the first line, or lines follow it — or a `grep` whose matches were cut at its limit (`grep limit N`), whose output ends with more `{` opened than closed | the same context as `post-bash`, from the same module (`cut.js`), so the two cannot word the rule differently. Exists because files are read with the `read` and `grep` tools as much as with the shell, and a plain `read` of a file over 50 KB — from Open Code 2.4, of one over 2000 lines too — returns a page of at most 2000 lines. A page says where it starts and whether lines follow, not how many the file has; for one with lines after it the bridge counts the file on disk, as the tool counts it, and a file it cannot count gets no reminder. `grep` has no context lines (`-A`/`-B`/`-C`): context read through the shell is `post-bash`'s. Never blocks; runs in every repository |
| `post-claim` | a markdown write that says a backticked name is missing, asks whether a name is needed or should be added (any name: the question's premise is the absence), or proposes adding a dotted name (a member of something that exists), and the name matches nothing in podman-desktop outside that document | add the context: a name with no match is not yet evidence the concept is absent; translate a name borrowed from another project, search the concept, and write the search next to the claim as `searched: …`, per `knowledge/pitfalls.md`. A line that already cites its search, a query and an empty result (`searched: <query> -> 0`), is skipped; `searched: yes` is not a search. The wording of absence is read from `lib/absence.js`, which `plan check` uses too. Never blocks, never calls the claim false: a genuinely new name matches nothing too. All names in one `git grep`, with no cap on how many |
| `subagent-stop` | any agent other than `pd-implementer` finishing | allow, after counting it. Only the implementer's finish claims the active task; the implementer is known by the ID it is registered under (`pd:pd-implementer`, Claude Code's name for it, is read too), and a payload with no `agent_type` is treated as the implementer |
| `subagent-stop` | no `receipts/<TASK_ID>.md`, or it fails `validateReceipt` | exit 2 with the exact command to run |
| `subagent-stop` | a real receipt with `exitCode ≠ 0` | exit 2: the `Done when` command did not pass |
| `subagent-stop` | the same run has stopped `STALL_LIMIT` (3) times with no capture of the task between, e.g. `pdkit receipt write` cannot run because `Done when` is prose | the third refusal adds that the next stop is let go; the fourth stop is allowed with rule `stalled`. Nothing writes `task-receipt … accepted`, so the task stays unproven and the audit reports it. Without this, a failure that records no attempt would hold the agent forever |
| `subagent-stop` | this is the `exec.max_attempts`-th failure in a row | exit 2, with a **different** message: the task is blocked, and the question is not "fix it and capture again" but "what changed between the second attempt and the third". A refusal keeps the subagent running, so at its next stop, which the hook is told was held (`stop_hook_active`), it is let go with the same message rather than held for a fourth try |
| `session-start` | — | inject the summary: active issue, state, next step. This is re-anchoring. The step is the one `pdkit next` names, read from the same facts through `lib/next-context.js`, with a task running as between phases; a fact that will not read leaves the step the state names alone, and a line says what was not read. Runs on a session's first prompt, on a fork and after a compaction, and on each revokes the consent tokens of the issue its tree is for — the one whose task runs there and the one its `DESKTOP-<n>/…` branch names, both where they differ — and no other issue's: every session on the machine shares `$PDKIT_HOME`, and another issue's token was granted in another session, which may still be running. A tree that names no issue — the main checkout on its base branch, another project — revokes nothing, and a token left is ended by its TTL ([section 11](11-known-weaknesses.md)). A session continued as it was gets neither the summary nor a revocation (below) |
| `pre-compact` | — | flush the active state to the journal so compaction does not eat the task context. Open Code waits on this hook before it asks for the summary, so the entry is in the journal before `session-start` reads it after the compaction |
| `prompt-submit` | `/pd:<skill> <n>` whose argument-hint is an issue or a registered pull request, and the tree is another issue's while the issue's work is in a named worktree or branch | add the context: this tree, where the issue's work is, and that the number is not a typo. Never blocks — a block on this event would lose the prompt — and writes nothing. The hook does not see what the person typed: a `/pd:` command labels the prompt it sends with its name and arguments, and the bridge puts `/pd:<skill> <arguments>` back together from the label. A prompt with no label starts no process at all, because the hook runs on every message |

**Command recognition is not substring search.** `lib/hooks/command-parse.js`
strips leading assignments — whatever their value's quoting: `FOO="a b" git push`
was read as a program named `FOO=a b` with the push for its arguments, and
matched no rule — splits on `&&`, `||`, `;`, `$()` and backticks, sees
into subshells and brace groups, resolves a program named by path, unquotes
argv[0], takes a redirection and a comment for what they are rather than for
arguments, and reads **what another program runs**: a wrapper program, the
shell's keywords in front of a command (`if`, `then`, `!`), a shell's `-c`
string, `eval`'s words, `trap`'s action, the commands a shell reads from a
here-document or a here-string ([below](#what-another-program-runs-and-what-the-shell-fills-in)).
`lib/hooks/resolve.js` reads what git itself runs from a command's options
and settings — an `--exec`, a pager — the same way ([below](#the-commands-git-runs)).
That is not about any particular tool: the gate is global — the plugin is
loaded from the global config into every session on the machine — so a
wrapper can appear in this project without this project being told, and the
question is never "did somebody mean to wrap it" but "what is going to run".

It also moves **options written before the subcommand** — git's `-C`, `-c`,
`--git-dir`, `--work-tree`, gh's `-R` — out of the arguments and into a list of
their own. Every rule matches on an argument prefix, and until that was done
`git -C <dir> push` had `-C` where the prefix expects `push` and matched no rule
at all. The list is kept, not dropped, because it says where the command acts.

A **deny anywhere in the line refuses the line**, before any token is asked
about. A token for the push in `git push && gh issue comment …` is not consent
for the comment.

## The gate guards podman-desktop, and stands aside only where that is proven

The gate is global, so the token rules above used to apply in
every repository on the machine — this plugin's own checkout included, where
the only way to push was a `/pd:pr` flow built for somebody else's project.
`lib/hooks/scope.js` now lets a command any rule matched — a gated one (`push`
or `reply` kind) or a denied one — run **only when it is proven to act outside
podman-desktop**:

- the working tree has no remote whose slug is `repo.upstream` or `repo.fork`,
  or whose repository name is `podman-desktop` — the last one is what keeps a
  fork clone gated before `pdkit init` has filled `repo.fork`;
- the line names neither slug nor the name as a whole word (`podman-desktop.git`
  matches, `podman-desktop-kit` does not), so a URL or `gh -R` pointing there is
  gated;
- a push is not sent there: the URL it goes to, as git computes it from the
  configuration the push is sent with, names neither, wherever the tree
  fetches from ([below](#what-git-reads-besides-the-line));
- nothing in it moves where the command runs: no `cd`, `pushd` or `popd`, no
  `git -C`, `--git-dir` or `--work-tree`, no `GIT_DIR`, `GIT_WORK_TREE` or
  `GH_REPO` in the line or in the hook's environment;
- the configuration loaded and the working tree is a repository.

The burden of proof is on "outside" on purpose. A wrong "inside" is one refusal
in a repository that did not need guarding; a wrong "outside" is an ungated push
to upstream. So every failure — a config that does not load, a directory that
is not a repository, a `git` that cannot be run — is "inside", and the gate
decides as before. Deny rules follow the same scope. Force push, `--no-verify`,
`add -A`, `rebase -i` and tracker writes are podman-desktop's house rules — its
Husky hooks, its review habits, a tracker no state may write to — and held
everywhere they refused ordinary git work in a person's own projects. Inside
podman-desktop, or wherever outside is not proven, they are refused as before,
before any token is looked at. Each command
the gate stands aside for is written to the journal as `allowed-outside`, so
standing aside does not leave the same trace as never running.
`pdkit doctor --gate-selftest` probes both sides, in throwaway repositories, so
it does not depend on where it is run from. It runs each probe the way the
bridge runs the hook — through the same `invoke()` of `lib/hooks/runner.js`:
`node` from the PATH of the environment it was given (a session's shell hands
it the server's), `<plugin>/bin/pdkit hook pre-bash`, the deadline, and the
fail-closed policy — and counts a probe by what decided it. A forbidden command
passes only when the handler refused it: refused for want of an answer is the
policy standing in for a hook that did not run, and fails the check. An
ordinary command passes only when it was let through.

Two consequences of the rules living in code rather than in JSON: they are
versioned with the plugin, and they are unit-tested. For a circuit where a
mistake costs public noise in somebody else's repository, that is not a luxury.

## A command an automation runs later

Open Code can run a shell command by itself, later: from 2.4.0 an
automation's shell action, at a time, on an interval, on a cron or on an MCP
server's event; in 2.3.0, behind its `schedules` flag, a schedule's `if` or
`until` check, once when the schedule is made and on every slot after. When
the command runs there is no model and no tool call, so no hook either: the
gate never sees it run. In a probe, a `gh issue comment` scheduled this way
reached the stub `gh` first on the server's PATH.

What the gate does see is the call that creates it, which reaches
`execute.before` whether the model makes it or Code Mode does, with the
command as the model wrote it. So the entry point hands the bridge every call
whose input holds a command one level down, and the bridge reads it where a
shape it knows keeps it — `SCHEDULED_COMMANDS` in
`opencode/bridge/payload.js`, a row per shape, by shape rather than by the
tool's name — and gives it to `pre-bash` marked `scheduled`, with where it was
found. `lib/hooks/deferred.js` is the rule: the command is read as any line
is, aliases, configuration and scope included, and judged with no token
counted. A token is consent to a write now, and nobody is there to consent
when the automation runs, so what a rule would deny, and what it would let
through only on a token, is refused whatever tokens are open, and no token is
spent; every other command is let through, pdkit's own writes aside (below).
The refusal says why, with the
rule's own reason, and what to do instead: schedule a prompt that asks for the
write when it is due, so that a session asks for consent then, or make the
write now. The journal files it as `denied` under `scheduled: <rule>`.

**pdkit's own writes** match no rule, and the gate lets them through when the
model runs them: `pdkit publish`, `pdkit gate open`, and `pdkit pr create`,
`reply` and `supersede` open or check a token themselves, and push, open the
pull request, reply or close from inside the pdkit process, where no hook
looks. Scheduled, one would write, or issue the consent writes stand on, with
nobody there. So `PDKIT_WRITES` in `lib/hooks/deferred.js` lists them, a row
each, with the flow in which a person reads the write and says yes —
`/pd:pr`, `/pd:pr-sync` — and a scheduled line that starts one is refused,
under `scheduled: pdkit-<command>[-<action>]`. Before the scope is asked, and
in any tree: a token goes into `$PDKIT_HOME`, and a pull request, a reply or a
close to `repo.upstream`, whatever directory pdkit runs in, and a push from the
clone `--repo` or `repo.path` names, or else from the checkout it runs in.
`lib/hooks/pdkit-args.js` reads the line's commands as resolved, past
every wrapper the gate reads: pdkit started by its name, in any case, by a path
to `bin/pdkit`, through `npx`, or as the script `node` runs; its command and
action read by `lib/argv.js`, the function `lib/cli.js` dispatches on, so a
flag before the command or between it and its action is read as pdkit reads
it. Where the shell fills in a word before pdkit's command, or before the
action of `gate` or `pr`, whose actions the table names, or where `xargs`,
`parallel` or `find -exec` supply words, or the script `node` runs is filled
in, the line could start one of them, and is refused under
`scheduled: pdkit-unread`; a word filled in after them changes nothing, and
`pdkit next "$N"` is let through. Every other pdkit command is let
through, as when the model runs it; `test/pdkit-writes.test.js` holds every
command and action of pdkit to a row of the table or to a list of those read
and found to open no token and write nothing upstream.

A command there that the gate cannot read — not a string — is refused by the
bridge, as any failure of its own is. `pdkit doctor --gate-selftest` sends such
commands the way the bridge does, a push and a pull request with a token open
among them, `pdkit publish` and `pdkit gate open` too, and
`scripts/check-hooks.js` has a model create one through Code Mode on the
minimum and the latest Open Code. What else an automation does is not read:
[section 11](11-known-weaknesses.md).

## Two kinds of token

Until stage 4 every outward write was tied to a branch, and `gate.open` required
a branch name parsed as `DESKTOP-<n>/…`. A reply to a review thread and a
`resolve` are also writes into somebody else's repository, but they have no
branch at all, and at that moment the issue sits in `pr-open` — after the
round's push — or in `review-in-progress`, a round that answered without one,
or in `merged`, when a reviewer asks after the merge, rather than
`preflight-green`. No token of that shape could be issued.

Hence `--kind push` (per branch, only from `preflight-green`) and `--kind reply`
(per PR, from `pr-open`, `review-in-progress` and `merged`). The eligible states live in
code (`state.GATE_ELIGIBLE`, a map by kind), not in the config: the only thing a
config key could do is widen the list, and a widened push list is a token issued
before preflight.

**This also closed a hole nobody had seen.** For commands with no branch of their
own, `dispatch.js` fell back to the current branch. So the token issued to push
slice #1 also authorized a review reply, a comment in somebody else's tracker,
and any `gh api` mutation: one confirmation, given for publishing code, working
for writes nobody was asked about. Token kinds remove that not by adding a check
but by making keys of different kinds unfindable for one another.

A hand-written `gh api graphql` mutation is a separate case: the PR number is
nowhere in it, so there is nothing to check a token against. Such a command is
refused with a hint to use `pdkit pr reply --pr <n>` rather than matched against
whatever token happens to be lying around.

## One consent, two writes

Publishing a branch takes two commands — `git push`, then `gh pr create` — and
the push spent the token the pull request then needed. `/pd:pr` has documented
that exact pair since it was written, so **the documented sequence could not
work**, and it was found by running it: the refusal arrived after the push,
leaving the one state worse than either outcome — a public branch with no pull
request to explain it.

Issuing a second token was the other repair and it is the wrong one. What a human
reads at `gate open` is the body and the branch, together; asking again splits one
reading into two confirmations, which is the fatigue [section 4](04-contracts/README.md) says a gate cannot
afford — and the second confirmation would come after the irreversible half.

So a push token carries two **uses**, `push` and `pr`, spent separately. One
token, one push is untouched: a token that has pushed cannot push again, only do
the other thing it was granted for. The order is fixed and not symmetric —
opening the pull request spends the token whole, so a push may precede it and
never follow it. A token that had opened a pull request and kept its push would
put new commits on a branch already under review, with nobody confirming them in
the moment.

Reply tokens are unchanged: no uses, spent by the TTL rather than on first write,
because what they authorize is the batch of drafts somebody read in one go.

## Every write of a line, every ref of a push

The gate checked the first gated command of a line, and the first refspec of
a push, and the token for one branch answered for the rest: with it open, `git
push origin <b> && git push origin main` and `git push origin <b> main` both
pushed main, `--all` and `--branches` every branch, and `--tags` every tag. A
line runs all of its writes or none, so the gate now reads each:

- every gated command of the line, each push and each `gh pr create`, and
  each write to a pull request;
- every branch a push sends: each refspec's destination, `HEAD` the branch
  HEAD is on; with none on the line, each destination its configuration
  names. A push of every branch, or of a pattern, is refused: no token covers
  a set of branches;
- a redirection or a comment is no ref, and the value of an option written
  apart, `-o ci.skip`, is the option's.

Each must be covered by a token open for it, and they are checked whole before
any is spent. A push token covers one push of its branch and the pull request
it exists to open, the push first — `git push origin <b> && gh pr create --head
<b>` runs on one token, and `gh pr create` spends the pull request's half,
where it used to spend the push's and was refused after a push by hand — while
a second push of the branch, in the line or after it, is a second publication. A reply token covers its pull request as
often as the line writes to it. The refusal names each write no token covers.

**Tags do not ride along.** A push token is consent to publish one branch, and
no phase pushes a tag, so there is no tag a token could be issued for: `--tags`,
`--follow-tags`, a refspec under `refs/tags/`, and `push.followTags` set in the
configuration where the push runs are refused, whatever the branch beside
them. `--follow-tags` sends the annotated tags the pushed commits reach that
the remote lacks, which on a fork are upstream's releases; `--no-follow-tags`
on the line pushes the branch alone where the configuration follows them.
`pdkit publish` pushes outside the hook, which never sees its push, so it
writes `--no-follow-tags` itself, whatever the configuration says.

## A forced push goes through only leased on its commit

A push token answered for any shape of `git push`, and so for every way git has
of replacing a branch. `pdkit publish --pr` measures the pull request's head
before it pushes and leases the push on it,
`--force-with-lease=refs/heads/<b>:<head>`. Typed by hand, the same push with a
bare `--force-with-lease` went through the gate, and that lease reads the
remote-tracking ref. Any fetch moves that ref onto whatever the remote holds —
`pdkit pr diff` fetches the branch when it lacks the head — so once somebody
else had pushed, the lease held and the push dropped their commits without a
word. Run against a bare repository holding a commit a second clone pushed,
each of these dropped it: a bare lease; a lease on a ref with no commit; a ref
after the colon; a short id after it, shadowed by a tag of the same name; a `+`
refspec beside an explicit lease that was stale; `remote.<name>.push` set to a
`+` refspec by `-c`; and `--force-w`, which git takes for `--force-with-lease`,
as it takes any unambiguous prefix of a long option.

So a forced push reaches the token check only as
`--force-with-lease=<ref>:<whole commit id>`, and everything else that may drop
or delete a ref is refused before any token is asked about: `--force`, a lease
that names no commit, a `+` refspec, a deletion, a mirror.
`lib/hooks/push-args.js` reads a push's arguments as git reads them — a long
option by any prefix git takes for it, a prefix git calls ambiguous held to the
strictest option it begins, and what `-c` sets for a remote — and `rules.js`
decides on those readings.

Which commit the lease names is not checked. The hook could read the head on
record for the branch's pull request, locally and quickly. But once somebody
else's commits are brought in — a rebase onto their head, a cherry-pick, a
merge — the commit the push rightly replaces is their head, which the record
holds only after a refresh has read it: checked against the record, the gate
would refuse the push that keeps their work. And a commit that matches the
record says nothing of what the push drops beside it. That is measured where it
can be: `pdkit pr diff` shows it, and `pdkit publish --pr` refuses a push that
would drop a commit somebody else pushed. The explicit lease holds a push typed
by hand to the commit the person named.

These rules read the arguments as written, as every rule does. An argument a
substitution, a variable or `xargs` supplies when the command runs is not there
to read, so a push with one is refused whole
([below](#what-another-program-runs-and-what-the-shell-fills-in)). What git
itself reads from somewhere other than the line — an alias, and the
configuration a push is sent with — the gate reads as well.

## What git reads besides the line

The rules matched the command as written, and git does not run a command as
written. An alias was a push no rule matched: `git -c alias.p=push p`, `git p`
with the alias in the repository's, the global or the system configuration,
`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p`
in front of it, and a `!` alias running `git push --force` in a shell all went
through with no token. And the repository's own configuration, set earlier with
`git config`, turned a plain push the token answered into a forced one
(`remote.<name>.push` set to a `+` refspec) or a mirror (`remote.<name>.mirror`).

So `lib/hooks/resolve.js` reads the line as git will run it before any rule
looks, and the rules judge what will run:

- **A builtin is read as written.** git runs a builtin before it looks for an
  alias of its name, so `git status` reads no configuration and costs nothing.
  Every other subcommand may be an alias, and one
  `git config -z --get-regexp '^((alias|branch|push|remote|url|credential)\.|core\.sshcommand$)'` reads it, run
  where the command runs with what the command gives it: its own `-c`,
  `--config-env`, `-C`, `--git-dir` and `--work-tree`, and the variables in
  front of it that decide which configuration git reads (`GIT_CONFIG_*`,
  `HOME`, `XDG_CONFIG_HOME`, `GIT_DIR`, …). git does the reading, so includes,
  conditional includes and the quoting of `GIT_CONFIG_PARAMETERS` are git's.
  Refusing every subcommand that is not a builtin would refuse `git st`.
- **An alias is replaced by what it runs** (`lib/hooks/aliases.js`), matched in
  any case, its last value winning, as in git. A plain one is split as git
  splits it, quotes and backslashes and nothing else of the shell, and options
  in front of its subcommand join the line's: `alias.p = -c
  remote.origin.mirror=true push` mirror-pushed. A `!` one is the shell command
  it runs, with the alias's arguments after it, read by the same parser as any
  line. An alias of an alias is followed, eight deep.
- **A `!` alias that reads its arguments** — `"$@"` in a function, `$1` — hands
  each command in it whichever of them the shell decides. Every argument is put
  at every reference, a reading at least as wide as the shell's, so a `--force`
  passed to the alias is seen wherever it may land; and since that reading
  cannot say which branch or pull request a write lands on, a write a token
  would answer is refused there outright.
- **A push is read with the configuration it is sent with**
  (`lib/hooks/push-config.js`): the remote it goes to when the line names none,
  as git chooses it — the branch's `pushRemote`, `remote.pushDefault`, the
  branch's remote, the one remote there is, `origin` — and `remote.<name>.push`
  and `remote.<name>.mirror` for every remote it may go to. Which word of a line
  names the remote the line cannot always say (`-o ci.skip` reads as one), so
  each word it names is read with the remote git falls back to, and a forced,
  deleting or mirror setting on any of them refuses the push by the rules
  above, the refusal naming the setting. A setting that forces is refused even
  beside a refspec on the line, which git would push without it: the gate
  holds a push to that remote while it stands.
- **The token is checked against the branches the push lands on.** A push that
  names no refspec goes where its configuration sends it: each destination in
  `remote.<name>.push`, or, under `push.default=upstream`, the branch HEAD
  tracks — a branch made from `origin/main` pushed to `main`, on the token for
  the branch HEAD is on. A pattern there, or `push.default=matching`, sends
  every branch, and is refused as `--all` is
  ([above](#every-write-of-a-line-every-ref-of-a-push)).
- **What an alias expands to is read with the line** by the scope of the gate
  ([above](#the-gate-guards-podman-desktop-and-stands-aside-only-where-that-is-proven)):
  an alias that pushes to podman-desktop's URL, or moves into its clone, is
  inside wherever it runs from.
- **A push is where its push URL says.** The scope read the remotes by the
  URL they fetch from, and from a tree that fetched from somebody else's
  project a push went to podman-desktop, or to the fork, past the gate: git
  sends it to `remote.<name>.pushurl`, rewritten by `url.<base>.insteadOf`
  and never by `pushInsteadOf`; with none, to `remote.<name>.url`, or the word
  itself when the line names no remote of that name, those a
  `url.<base>.pushInsteadOf` begins rewritten by it and the others not pushed
  to, or with none that begins any, each rewritten by `insteadOf`. Of the
  prefixes that begin a URL the longest wins, and of two as long the one whose
  base git read first; an empty value empties the list before it. That is
  what `git remote get-url --push --all` says for a remote, and where a real
  push landed in every case tried with git 2.54; `git ls-remote --get-url`
  names the fetch URL, `insteadOf` applied and `pushInsteadOf` not. The gate
  computes it from the read above, `url.` among its sections, for every remote
  the push may go to, so it costs no process more; a URL that names
  podman-desktop or the fork keeps the gate on.

**Failing closed.** Where the gate needs the configuration and cannot read it,
it refuses a `git push`, and a subcommand that could be an alias of one, saying
why: git could not read the configuration (a file it cannot parse, a
`--config-env` variable that is not set); the shell fills in what decides it (a
value in front of the command or of `-C`, the subcommand itself, `git $(echo
push)` among them, which read as `git origin main` while a substitution left no
word behind) — read by the word the parser marks, so a `$` in single quotes is
a character of a path and not a refusal; a wrapper runs the command in another
directory (`env -C <dir>`, `sudo -D`, `pnpm -C`); the line changes
directory to a place the gate cannot name (`cd $DIR`, `cd -`, `popd`), to one
that does not exist yet — the line makes it, and what git reads there is what
the line wrote, as `git clone -c alias.p=push <url> r && cd r && git p` does —
or to one where the command would mean something else — an alias set
otherwise, a push that names no branch landing on another — since the gate
does not follow the order the shell runs a line in and reads its commands in
every directory it names, a worktree of the same repository reading the same;
the line sets a variable that decides the configuration for the commands after
it (`export GIT_CONFIG_COUNT=…`) rather than in front of one; an alias chain
runs past eight; a remote the push may go to is defined by a file under
`.git/remotes` or `.git/branches`, which git 2.54 still reads, with forcing
`Push:` lines, and `git config` does not show. A builtin other than `push` is
never refused for any of this: it reads nothing. What git runs from a setting
the line gives it is the subject of its own section
([below](#the-commands-git-runs)).

**What it costs.** Measured on macOS with git 2.54, where starting git takes
15 to 20 ms, the hook run as the bridge runs it, against the hook before this
change: no git process and no measurable difference for a builtin or a command
that is not git; for a subcommand that may be an alias, one `git config`, 18 ms
in the handler and 27 ms end to end; for a push, the `git config` and two reads
of where HEAD is, started together, 16 ms in the handler and 30 ms end to end
for `git push origin <branch>`, and no measurable difference for a bare
`git push`, whose read of the branch replaces the one the gate made before.

**Writing such a setting is refused as well.** The read at run time holds the
commands a session runs. A setting outlives the session: the person's own
`git p`, or their plain `git push`, in a terminal where no gate stands, would
run as it says. So `git config` may not set an alias that runs a command the
gate refuses or holds to a token, a forced or deleting `remote.<name>.push`, or
`remote.<name>.mirror` true; `git clone` may not write one into the repository
it makes with `-c` or `--config`; and `git remote add --mirror`, which sets the
last, is refused. Every other setting is written as before, `alias.st = status`
among them. A setting written by other means — an editor, a file written whole
— is not refused, and the read at run time is what holds it.

Not read: a program named `git-<name>` on the exec path or the PATH, which git
runs before an alias of that name — the gate reads the alias instead, which at
worst refuses a command git would not have run as one; and what a sourced file
supplies when the command runs, as with every rule. What `eval` and a variable
supply is the next section's.

## What gh reads besides the line

gh does not run a command as written either. Its rules matched gh's words, and
each of these went through with no rule matching: `gh p` with `gh alias set p
'pr create …'`, an alias of a write; `gh pr m 1` with `gh alias set 'pr m' 'pr
merge'`, an alias under a group, which gh documents (`gh alias set 'issue mine'
…`); `gh ship` with a shell alias, `gh alias set --shell ship 'git push --force
…'`; aliases loaded in bulk with `gh alias import`; `gh <name>` running an
extension, a program gh runs from its extensions directory; and `gh pr -R o/r
merge 1`, gh's own merge, with the rule looking for `merge` where `-R` stood.
`lib/hooks/resolve.js` reads a gh command as gh runs it before any rule looks,
with `lib/hooks/gh-aliases.js` and `gh-config.js`:

- **A command is found as gh finds it**, cobra's way: a word at a time through
  the commands gh ships, each option in front of a subcommand skipped with the
  word after it — but `--help`, and `--version` at the top, which take none.
  The words that name the command go first and the options after them, where
  gh reads them as well, so `gh pr -R o/r merge 1` is judged as `gh pr merge -R
  o/r 1`. Which commands gh ships, and which of them run nothing of their own —
  groups, such as `pr` or `repo autolink`, where an alias may stand — is a
  table of gh 2.83's commands, with gh's other names for them (`pr co`,
  `release new`, `ext`), and of those gh added up to 2.107, each with the
  version that added it (`copilot@2.86.0`, `repo read-file@2.95.0`), held by
  `test/gh-aliases.test.js` to the gh the suite runs on, both ways, a name a
  later gh added only from that version on: a command missing from it would
  be refused as an extension, and a name it lists with no version that an
  older gh lacks is an alias of that name the gate does not read on that gh.
- **A command gh ships is read as written**, and reads nothing: gh runs one
  before an alias of its name, and installs no alias or extension under one,
  so `gh pr view` and `gh api` cost nothing.
- **Any other word may be an alias**, at the top or under a group. One `gh
  alias list` reads them, through `lib/gh.js`, run with the environment the
  command runs with: `GH_CONFIG_DIR`, then `XDG_CONFIG_HOME`, then the home
  directory, in gh's order, with the variables written in front of the
  command. gh does the reading, so its YAML is read as gh reads it — an anchor,
  a folded block — and the gate takes apart what `gh alias list` prints, in the
  forms gh writes, each held to gh by a test that sets it through gh and reads
  it back. An alias's name is split as gh splits it, and matched under the
  command it names by any of its names.
- **A plain alias is replaced as gh replaces it**: each argument put as text
  where its placeholder stands, `$1` and on, while any `$` is left; the
  arguments appended once none is; the whole split with quotes and
  backslashes, `#` beginning a comment. An argument the shell fills in stays
  filled in the words it lands in. A placeholder left without its argument, or
  a quote left open, runs nothing.
- **A shell alias is the line `sh -c` runs** — one starting with `!`, or set
  with `--shell` — and gh hands it its arguments as its positional parameters
  and nowhere else: unlike git's `!` alias, nothing is appended. Every argument
  is put at every reference, as for git, and a push or a gh write a token would
  answer inside one that reads them is refused. A chain of aliases is followed,
  eight deep, and what each expands to is read with the line by the scope of the
  gate.
- **An extension is not read, and inside podman-desktop it is refused.** A
  word at the top that is neither a command gh ships nor an alias is an
  extension, `gh-<name>` in gh's extensions directory, which gh runs before an
  alias of its name — or nothing, and gh says it knows no such command. Either
  way the gate cannot read what runs: an extension is a program, installed to
  work with GitHub and run with the person's gh credentials, which can write
  anything the gate guards. A handler that cannot decide denies, and refusing a
  name gh would not run costs nothing. `gh extension exec <name>`, which runs
  one by a command gh ships, is refused the same way. Outside podman-desktop
  the gate stands aside, as for every rule. Under a group there is no
  extension: a word that is neither is a command a later gh ships, or one gh
  says it does not know, and it is let be.
- **A command a later gh added is not taken on trust.** The gate does not ask
  gh its version, so it reads a name the table carries with one as a gh that
  has it runs it: before an alias of its name. At the top, `gh copilot` — the
  GitHub Copilot CLI, an agent that runs commands and writes to GitHub where
  the gate cannot see — is refused by name, and every other command added
  there (`licenses`, `skill`, `discussion`, `event`) as one the gate has not
  been taught, as each was refused as an extension before the table listed
  it. Under a group such a command is judged by the rules as written, as an
  unknown word there was; where gh's configuration sets an alias of its name,
  which a gh before it runs instead, it is refused, unread, at the cost of one
  `gh alias list`.

**Failing closed.** Where the gate needs gh's configuration and cannot read it
— gh cannot be run, cannot read its configuration, or prints what the gate does
not read; the shell fills in a value in front of the command that decides which
configuration gh reads (`GH_CONFIG_DIR=$D gh p`), or the subcommand itself (`gh
pr $(echo merge) 1`); the line sets such a variable for the commands after it;
an alias chain runs past eight; a hand-written configuration names one alias
twice — the command is refused, saying why. A command gh ships never is.

**What it costs.** Measured on macOS with gh 2.83, where starting gh takes about
30 ms, the hook run as the bridge runs it, against the hook before this change,
the medians of 60 runs of each, interleaved: nothing for a command gh ships —
0.05 ms in the handler for `gh pr view 12` against 0.04, and end to end 81 ms
against 84 — and one `gh alias list` for an alias, 31 ms in the handler and 113
ms end to end for `gh pv 12` against 83, where it was read as written.

**Writing such an alias is refused as well**, as `git config` may not write
one: the read at run time holds the commands a session runs, and an alias
outlives the session. `gh alias set` may not write one that runs a command the
gate refuses or holds to a token, read as gh would run it, nor one out of its
sight: an expansion from standard input or the shell, or one starting with a
name gh does not ship, an alias or an extension the gate reads only when it
runs. `gh alias import`, which sets the aliases of a file or of standard input,
is refused: each can be set with `gh alias set`, which the gate reads. An
everyday alias, `gh alias set pv 'pr view'`, is written as before.
`gh extension install` is not refused: an extension changes no command the
person already runs — gh installs none under the name of a command or an
alias — running one inside podman-desktop is refused, and what a person runs
elsewhere is theirs.

Not read: an extension directory put in place by hand under an alias's name,
where gh runs the extension and the gate judges the alias; gh's own installer
refuses that name, and so does `gh alias set` the other way round.

## What another program runs, and what the shell fills in

A command another program runs was one no rule was about, and each of these
went through with no token: `bash -c "git push --force origin main"`, the same
in `sh`, `zsh`, `/bin/bash` or `$SHELL`; `eval git push --force …`; `timeout 60
git push --force …` and `exec git push …`, whose programs the wrapper list did
not name; `if git push --force …; then`, `! git push …`, the shell's keywords
read as the program; `bash <<'EOF'` with the push in the here-document, whose
body the parser dropped as data; `echo '…' | bash`. And a word the shell fills
in was read as written: `git $(echo push) origin main` parsed as `git origin
main`, the substitution leaving no word behind, and `echo main | xargs git push
origin` was a push to the branch HEAD is on, the token's, which git sent to
main.

`lib/hooks/runners.js` is the table of programs that run another command, and
where in their arguments it stands, one row each: the shell's keywords; the
programs whose words after their options are the command — `timeout` with its
duration, `exec`, `builtin`, `command`, `time`, `nohup`, `nice`, `env`, `sudo`,
`doas`, `stdbuf`, `setsid`, `flock`, `caffeinate`, `strace` and the rest, and
the runners of the package managers (`pnpm exec`, `npx`, `npm exec`, `uv run`,
`direnv exec`); the ones that add arguments of their own (`xargs`, `parallel`,
`find -exec`); the ones handed a command line as one value (`env -S`, `su -c`,
`flock -c`, `npx -c`, `watch`); `eval`, whose words joined are one, and
`trap`, whose action is; and the shells. Each row knows which of its options
take a value, which says where its program stands; once a wrapper is in play
every later bare word may be the program as well, so a row whose options go
stale still lets no literal push past.

A POSIX shell's -c string, and the commands it reads from a here-document or a
here-string, are command lines, read by the same parser and judged by the same
rules, with the variables and the directory of the command that runs them. A
shell reading its commands from a pipe or a process substitution is refused,
and so is one whose syntax the parser does not read running a string — fish's
`(…)` is a substitution, a backtick is PowerShell's escape. A script file a
shell runs is not read, nor code in another language (`python -c`, `node -e`),
a Makefile or a package.json script: they are files, as a sourced one is
([section 11](11-known-weaknesses.md) says what holds without them).

**What the shell fills in** is kept in the word as written and marked: a
parameter (`$B`, `${B}`, `"$@"`), a substitution (`$(…)`, a backtick), arithmetic,
a pattern it expands (`*`, `?`, `[…]`, `{a,b}`), and in a string a shell runs,
whatever the outer shell filled in, however the inner one quotes it. A `$` in
single quotes or behind a backslash is a character; ANSI-C quoting, `$'…'`, is
decoded as bash decodes it. On that mark:

- a `git push` with any such word, or behind `xargs`, `parallel` or `find -exec`,
  is refused: which branch it sends is not on the line. That includes
  `git push -u origin "$(git branch --show-current)"`, and the refusal shows it
  with the branch spelled out;
- so is a `gh` write a token would answer, and a graphql document the shell
  fills in is read as a mutation;
- a command whose program the shell fills in is refused, `$SHELL` aside, read
  as a POSIX shell; behind a wrapper, only where the row says its program
  stands, since elsewhere such a word is more likely an option's value;
- a subcommand of git, a value in front of a command, a `-C`, `cd`'s target are
  unread where git's configuration is needed, as [above](#what-git-reads-besides-the-line);
- `git config` setting a guarded key whose key or value the shell fills in is
  refused as the setting it may be.

A read, a commit message from a substitution — `git commit -m "$(cat msg)"` —
and every command no rule is about are untouched.

**What it costs**: measured as the bridge runs the hook, on the same machine
and the same lines, against the hook before this change, 1 to 6 µs more in the
handler for an ordinary command and for a wrapped one (`bash -c "npm test"`,
`timeout 60 npm test`), and no measurable difference end to end — the medians
of 120 runs of each, interleaved, within 2 ms of each other either way, where
starting `node` takes about 85 ms. A push of one branch costs what it did.

## The commands git runs

git runs commands of its own, and a push in one went through with no rule
matching it, a token open or none: `git rebase --exec "git push --force
origin main" main`, the same push in `git submodule foreach` and in `git
bisect run`, and in a pager given on the line, `git -c core.pager='git push
--force origin main' log`. The parser read each as the git command written,
and none of those is a push.

`lib/hooks/git-runners.js` is the table of the commands git runs that a line
gives it, and of how git runs each, one row each. Every row was checked against
git 2.54 by running a marker command through it in a repository of its own,
and `test/git-runners.test.js` holds the main ones to the git the suite runs
on:

- **an option of a subcommand**: `git rebase --exec` and `-x`, once for each
  commit it replays, with HEAD detached; `git bisect run`, once for each commit
  it tests, its words a command as written; `git submodule foreach`, in each
  submodule, one word a shell command line and several a command whose first
  word the shell reads; `git difftool --extcmd` and `-x`, once for each file,
  the two versions after it; each filter of `git filter-branch` and its
  `--setup`, once for each commit; `git grep -O<pager>`, the files it found
  after it; and, for a remote on this machine — a path, a `file://` URL — the
  program at the other end, which git starts itself through a shell:
  `--upload-pack` of `fetch`, `pull`, `ls-remote`, `clone` and `fetch-pack`,
  `--receive-pack` and `--exec` of `push`, `--exec` of `archive`. Each option
  by any prefix git takes for it, in a cluster of flags, joined to its value
  or apart, before the upstream or after it;
- **a setting given on the line** — with `-c`, with `--config-env` and the
  variable it names in front of the command, in `GIT_CONFIG_COUNT` and its
  keys, in `GIT_CONFIG_PARAMETERS` read in git's quoting: `core.pager` and
  `pager.<cmd>`, `core.editor` and `sequence.editor`, `core.sshCommand`,
  `diff.external`, `diff.<driver>.command` and `.textconv`,
  `filter.<driver>.clean`, `.smudge` and `.process`, `merge.<driver>.driver`,
  `credential.helper` and `credential.<url>.helper` — the line after `!`, an
  absolute path and its words, or `git credential-<name>`, which may be an
  alias —, `core.fsmonitor` that is not a boolean, `difftool.<tool>.cmd`,
  `mergetool.<tool>.cmd`, `submodule.<name>.update` starting with `!`,
  `remote.<name>.uploadpack` and `.receivepack`; and an `ext::` URL, whose
  helper runs it as a command, on the line or in a setting;
- **a variable in front of the command**, or one the line sets for the
  commands after it, which may reach it: `GIT_PAGER`, `PAGER`, `GIT_EDITOR`,
  `VISUAL`, `EDITOR`, `GIT_SEQUENCE_EDITOR`, `GIT_SSH_COMMAND`,
  `GIT_EXTERNAL_DIFF`.

Each is read as a command line, through the same parser and rules as a
shell's `-c` string, by `lib/hooks/resolve.js`, which hands it what git hands a
command it runs: the variables and the `-c` of the git that runs it, and where
it runs. So `git rebase --exec "git add -A" main` is refused as `git add -A`
is, `git -c alias.p=push rebase --exec "git p …" main` as the push its alias
is, and `git rebase --exec "npm test" main` runs. A setting is read for every
git command it is given to, whether or not that subcommand would run it: a
pager given to `git status`, which pages nothing, is held to what it is. Each
is read once a line: a command git runs is handed the `-c` that gave it, and
a pager that is `git log` would read itself again.

**A push git runs is refused, token or not.** git runs it once for each
commit, file or submodule, with words of its own after it — the file to edit,
the host, seven words of a diff — with HEAD detached, or only when its output
goes to a terminal: never once, where the gate could say so, and a token
covers one push of its branch ([above](#every-write-of-a-line-every-ref-of-a-push)).
So is a `gh` write a token would answer. Every other command in one is judged
as it would be on the line, a forced push refused as forced, and the refusal
names what ran it, `through: git rebase --exec: git push …`, and how git runs
it.

**`core.hooksPath` set on the line is refused**, whatever the subcommand: git
runs the hooks of that directory in place of the repository's. Set to
`/dev/null`, `git commit` ran no hook at all — Husky's `commit-msg` and
`pre-commit` skipped as `--no-verify` skips them — and what runs from another
directory are programs the gate cannot read. In a configuration file it is the
repository's own, as Husky sets it, and is let be.

**A submodule is a repository of its own.** What `git submodule foreach`
runs, and a submodule's `update` command, run there, so a push or a
subcommand that may be an alias in one is unread, as behind `env -C`, and the
gate does not stand aside for the line: the remotes of the tree it starts in
say nothing of the submodule's.

**Failing closed.** A setting the line gives that may name a command, and
whose value the gate cannot read, refuses the git command, a builtin
included: `--config-env` naming a variable the line does not set, a key the
shell fills in (`git -c "$K=…"`), `GIT_CONFIG_PARAMETERS` in a form git does
not read, commands git runs nested more than eight deep. A value the shell
fills in is read as one: `git rebase --exec "$CMD" main` runs a program the
shell fills in, and is refused as `bash -c "$CMD"` is.

**What it costs**: the reading is of the line, and starts no process.
Measured as the bridge runs the hook, on macOS with git 2.54, against the hook
before this change, the medians of 120 runs of each, interleaved: 10 µs more
in the handler for `git status`, and about 30 µs for a line with a command git
runs (`git rebase --exec "npm test" main`, `git -c core.pager=less log`); end
to end 0.6 to 1.3 ms more, the cost of loading one more module, where starting
`node` takes about 83 ms.

**In a configuration file** the same settings outlive the session, as an
alias does: the person's own `git log`, in a terminal where no gate stands,
would run the pager a session wrote. Reading them when every git command runs
would cost each one a `git config`: measured as the bridge runs the hook, a
subcommand that may be an alias, which reads it, takes 22 ms more in the
handler than `git status`, and 24 ms more end to end, where `git status` takes
85. So the gate does both of the cheaper things:

- **writing one is refused** where its command would be: `git config`, and
  `git clone -c` or `--config`, may not set a setting git runs as a command
  whose command the gate refuses or holds to a token — read by the same row,
  and through what git runs from it, so `alias.r = rebase --exec "git push …"`
  is refused as the push it is — nor one whose value the shell fills in;
  `core.hooksPath` and an include (`include.path`, `includeIf.<cond>.path`)
  are refused whatever their value, the directory of programs and the file of
  settings being nothing the gate can judge when they are written. A pager, an
  editor, a credential helper that are what they say are written as before;
- **a push reads the ones it runs** — `core.sshCommand`, the credential
  helpers, a remote's `receivepack`, an `ext::` URL it may be sent to — from
  the configuration it already reads, with the sections the read asks for
  widened to them: no process more, and no measurable difference end to end,
  135.0 ms against 135.8 for `git push origin <branch>`, the medians of 120.

A builtin other than push reads none of them, and a setting written by other
means than `git config` — an editor, a file written whole, an include written
by hand — is not refused, as an alias written so is not
([section 11](11-known-weaknesses.md)).

Not read: what git runs by its path rather than as a command line —
`GIT_SSH`, `GIT_ASKPASS` and `core.askPass`, `gpg.program`, `core.gitProxy`,
a program on the exec path (`--exec-path`, `GIT_EXEC_PATH`) — which is a
program, as a script is; and the hooks of the repository.

## Receipts, and why the ceiling holds

The two `subagent-stop` rows rest not on the strictness of the validator but on
**who produces the receipt**. `pdkit` does: `pdkit receipt write --issue <n>
--task T1` reads the command out of the task's `## Done when`, runs it through
`lib/evidence.js` (by spawning it directly, so nothing can sit between the
command and its output), and records what it printed. There is no parameter
through which an agent could hand over text — the "summarize the run
convincingly" path is closed by the absence of an input, not by a check. The
validator catches the remainder: a file edited by hand (the digest over the
`## Output` block stops matching) and a truncated capture (`complete: false`).

**The attempt ceiling holds by the same device.** What increments the count is a
capture with a non-zero exit — the same input that decides everything else about
completion. There is no input through which an agent could declare "this was the
first attempt". Two things reset it, and both mean somebody went through the
task: a green capture, and an explicit unblock with a reason. The config
(`exec.max_attempts`) can only weaken it — zero switches blocking off entirely —
and that is deliberate: somebody who decides a fourth attempt is sensible says so
once, rather than learning to scroll past a message.

The separation of duties is strict: `validateReceipt` answers only "is this a
real capture", not "did the run succeed". A red `pnpm test:main` produces a
**valid** receipt — it is the proof that matters most — and the hook decides "the
task is not done" by reading `exitCode`. A validator that rejected evidence for
proving a failure would return us to receipts it is profitable not to attach.

**How a stop is held in Open Code.** Claude Code had an event for a subagent
finishing, and a hook that exited 2 on it kept the subagent running with the
reason as its next instruction. Open Code 2.3.0 has no stable counterpart. What
it has is `experimental.idle`, a session hook it calls when a session has
finished its model work and has nothing waiting — for a subagent, before its
report reaches the caller — and a session that has a message waiting after the
hook goes on instead of stopping. So the bridge stands there: for a child
session (one with a parent; a session a person drives starts no process) it
builds the payload — `agent_id` the child's session ID, `agent_type` the agent
it runs, `session_id` the session at the top of its chain of parents, `cwd`
its directory — and runs `subagent-stop`. A refusal becomes a `synthetic`
message in the child, the reason as its text and the plugin as its source, and
the subagent carries on in the same run; the caller gets one report, after it
is let go. Anything else lets it go.

Two things Claude Code gave the handler, the bridge has to keep itself. Whether
it held this subagent's last stop (`stop_hook_active`) is the bridge's memory,
per loaded instance of the plugin: set after a hold, cleared when the subagent
is let go or its run fails or is interrupted. And the ceiling: Claude Code let a
subagent go after 8 refusals in a row whatever the hook said, and Open Code
leaves bounding the loop to the plugin, so the bridge lets the ninth stop in a
row go with a line in the log. Without it, `exec.max_attempts: 0` would hold an
implementer whose capture stays red for ever.

Both carry a cost the [deviations below](#where-open-code-differs-and-what-stands-in) name. The memory is lost when the plugin
reloads mid-round — an update, `opencode reload`, an edit of a loaded checkout —
and the next stop reads as the first: on the attempt ceiling that is one more
hold, saying the task is blocked, and the stop after it is let go. The error
is on the side of holding, which is the gate's default. And the hook is
experimental by name: a later Open Code that renames it would switch the gate
and the `agent-done` count off without a word from the host. What stands guard
is the minimum version the plugin loads on, the CI job `receipt-gate`, which —
where the repository has a provider key — runs a real implementer without a
receipt on a real model, on the minimum and the latest Open Code, and checks
that it was held; and `pdkit doctor`, which fails `hooks:agent-done` when
a subagent of the plugin stopped and wrote no entry
([section 2.3](02-plugin-structure.md#23-the-journal)).

## Where Open Code differs, and what stands in

The rules above are the same rules. What follows is every place where the hooks
behave otherwise than under Claude Code 0.15.0, because the host does — each
agreed before it was built, and each with what stands in.

- **No plugin in the session, no gate.** Open Code starts a session without a
  plugin that is switched off in a config, has not finished installing, or
  threw while loading; there is no "required plugin". Claude Code had the same
  boundary — hooks switched off, no `node`, a `lib/cli.js` that did not load —
  and here it is narrowed: the entry point registers the gate before it loads
  anything else, so a bridge that fails to load refuses every command rather
  than letting it through, and `pdkit doctor` checks that the plugin is
  loaded, which events it registered, and that the server finds `node`.
- **A command another plugin rewrites.** A plugin loaded after this one can
  change a command the gate let through. The gate guards against the model, not
  against code in the server, and nothing checks the command again.
- **More than the shell tool is read.** The gate reads every call whose input
  has a string `command`, so a command sent through an MCP tool or another
  plugin's is held to the same rules; Claude Code's matcher saw only its Bash.
- **No answer is a refusal.** On `pre-bash`, a hook that gave no decision — no
  `node`, an exit other than 0 or 2, a signal, a missing directory, no answer
  within ten seconds — refuses the command, with the reason. Under Claude Code
  any exit but 2 let it through.
- **A patch is checked whole.** `pre-write` on `patch` checks every file the
  patch touches, a deleted file and both ends of a move included; one outside
  `Owns` refuses the call. Claude Code's `Write` and `Edit` could not delete or
  move.
- **What a post hook says is part of the result.** The model gets it as the last
  text part of the tool's result, not as a block of its own, and a person may
  see it where Open Code shows a tool's output: after `write` in
  `opencode run`, or a `shell` result opened in the TUI. Under Claude Code it
  never showed.
- **A page of a file the bridge cannot count gets no reminder.** Above, under
  `post-read`.
- **`session-start` does not run on a continued session.** Open Code says
  nothing when a session is continued (`--continue`, `--session`, a session
  reopened in the TUI), so the summary is not recomputed and the consent tokens
  are not revoked there; a token lives to its TTL. The summary is an entry of
  the session's instructions, not a message: the model sees it on every
  request, it survives a compaction, and a new one arrives as an update that
  supersedes it; an empty one withdraws it. A cleared session is a new one.
- **The context of `prompt-submit` is an attachment.** The person sees a
  `pdkit-context` file under their message, not its text; the model reads it
  after their text, introduced as added by pdkit and not by the person.
  Claude Code showed the person nothing.
- **The receipt gate holds through an experimental hook, with the bridge's
  memory.** Above, under the receipts.
- **A schema file is recognized on Windows.** `post-write` reads a path with
  `\` as it reads one with `/`, so a file under `schemas/` gets its reminder on
  Windows too; 0.15.0 never matched there.

Grep's context lines are not on the list: Open Code's `grep` has none, so that
read cannot happen, and context read through the shell is `post-bash`'s.

---

**In brief** — [`architecture/`](../architecture/README.md): [6 · Hooks](../architecture/06-hooks.md)

**In practice** — [`workflows/`](../workflows/README.md):

- [The push gate](../workflows/reference/push-gate.md)
- [The ownership hook](../workflows/reference/ownership.md)
- [Receipts](../workflows/reference/receipts.md)
- [§15 — A task that has failed three times](../workflows/15-task-failed-three-times.md)

← [5 · Agents and model routing](05-agents.md) · [Contents](README.md) · [7 · Preflight](07-preflight.md) →
