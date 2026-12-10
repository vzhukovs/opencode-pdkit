# Model selection

[Configuration](README.md) › 5 of 8

Not in `config.yaml`. Each command and each agent names its default model in
its own frontmatter — `model:` in `skills/*/SKILL.md` and `agents/*.md` — the
way Open Code names a model: `provider/model#variant`, the variant being the
effort. What you choose instead goes in one place outside this repository: a
map in the plugin's entry of Open Code's global config.

This is deliberate. `$PDKIT_HOME/config.yaml` has no `routing:` block, because
changing `pd-auditor`'s model changes what acceptance is worth, and that should
not turn on a key nobody notices. The map sits beside the plugin it configures,
and `pdkit doctor` shows, for every agent and command, the model it runs on and
where that came from.

## Where a model comes from

The first one set wins:

| For | Order |
|---|---|
| an agent | `agents.<id>.model` in an Open Code config, a project's over the global one → `options.models.<id>` → `model:` in `agents/<id>.md` |
| a command | `options.models["pd:<skill>"]` → `model:` in `skills/<skill>/SKILL.md` |

`agents.<id>.model` is Open Code's own key, and the plugin cannot turn it off:
for an agent it wins over the map. `package-map`, `upstream-rules` and
`worktree-kit` name no model, and their commands run on the session's.

## The map

`opencode plugin add opencode-pdkit` writes the plugin's entry as a string:

```json
{
  "plugins": ["opencode-pdkit"]
}
```

Write it as an object instead, with the same package name, and give it
`options.models`:

```json
{
  "plugins": [
    {
      "package": "opencode-pdkit",
      "options": {
        "models": {
          "pd:plan": "openai/gpt-6.1-terra#high",
          "pd-plan-critic": "openai/gpt-6.1-terra#high",
          "pd:exec": "deepseek/deepseek-flash#high",
          "pd-implementer": "deepseek/deepseek-flash#high"
        }
      }
    }
  ]
}
```

A key is a command as you type it, without the slash, or an agent's ID. A
command and the agents it calls are separate keys: mapping `pd:exec` leaves
`pd-implementer` on its default. Open Code's plugin commands know the object:
`opencode plugin add` again says the plugin is already configured,
`opencode plugin update` leaves the object and its options as they are, and
`opencode plugin remove opencode-pdkit` takes the whole entry, map included.

A running server picks the edit up within a second; there is nothing to
restart. What cannot be read is dropped and the default stays: a key that names
no agent or command of the plugin, a value that is not
`provider/model#variant`, any key of `options` other than `models`. Each one is
a line in the server's log and in `pdkit doctor`.

Keep the entry in the global config, `~/.config/opencode/opencode.json`. A
project config in the fork is a file git does not ignore there, and it reaches
none of the issue worktrees, each a directory of its own.

**Open Code 1 reads the same file.** If it runs on this machine again, it skips
`plugins` with a line in its log, and refuses the whole file when it finds a
`permissions` key, at the top level or under an agent. Nothing on this page
needs one.

## What the defaults are

The defaults name models of three providers: Open Code's Claude Agent provider
(a Claude subscription), OpenAI and DeepSeek. Every command and agent runs as
shipped only with all three connected in Open Code (`opencode auth login`);
with fewer, see [One provider only](#one-provider-only).

As shipped, what one provider's model writes, another's checks. The plan is
written by an OpenAI model and reviewed by a Claude one before any code. The
code is written by a Claude model and audited by an OpenAI one, while upstream's
own review skill reads it on a Claude model.

| Default | Where | What is decided there |
|---|---|---|
| `openai/gpt-6-astra#xhigh` | `pd:plan` | how to build it. The model recommends; the person decides the design in rounds, and each of the critic's findings. It writes the plan, runs the critic's rounds and applies the decisions, and a person approves it |
| `openai/gpt-6.1-sol#high` | `pd:triage` | what the issue is and which route it takes. The model recommends; the person decides every open question, the route among them, and confirms the record before anything is allocated |
| `openai/gpt-6.1-sol#high` | `pd:diagnose` | what the diagnosis of a bug concludes, from what `pd-diagnostician` measured. pdkit runs the loop and counts its red runs, and refuses a reproduced outcome without one on the symptom; the person ranks the hypotheses before any is tested, and decides an answer instead of a plan, or a waiver |
| `openai/gpt-6.1-sol#high` | `pd-auditor` | acceptance of the finished diff against the plan, at the end of `/pd:exec` beside upstream's review and in `/pd:audit` when the branch moved. `pdkit audit` settles ownership, receipts and orphans first; the rest is the agent's verdict, the person decides what each finding becomes, and no machine re-checks it |
| `openai/gpt-6.1-sol#high` | `pd-archaeologist` | what the history says: reverts, regressions, why an earlier attempt failed. Findings, not a verdict |
| `claude-agent/opus#high` | `pd-upstream-review` | the verdict upstream's own review skill reaches on our work and on someone else's, as a maintainer's run would. The skill's rules and verdict table decide; `pdkit` refuses a review whose counts disagree with its bullets, and nothing re-checks the judgment |
| `claude-agent/opus#high` | `pd-diagnostician` | the loop that reproduces a bug, what is load-bearing in it, which hypothesis its probes confirm, and whether a seam can hold the test. The loop's runs are pdkit's to count; the cause is the agent's reading, and the plan builds on it |
| `claude-agent/opus#xhigh` | `pd-plan-critic` | whether the plan holds before any code: the adversarial review, cold, of a plan another provider's model wrote. What of it the plan takes is the person's |
| `claude-agent/opus#high` | `pd:pr-sync` | a machine checks that a review fix compiles and passes, not which of a reviewer's alternatives to recommend, nor whether a reply answers what was asked. Its fixes are `pd-implementer`'s and its replies `pd-thread-resolver`'s, both on `claude-agent/sonnet#high`: they carry out decisions the person has already taken |
| `claude-agent/opus#high` | `pd:review-pr` | a review of someone else's pull request is outside the issue's lifecycle, and no machine checks it |
| `claude-agent/opus#high` | `pd:resume`, `pd-conflict-analyst` | whether what the plan decided still holds on upstream's code — the semantic conflict merges cleanly: the build is green, and the code no longer does what the plan intended. A conflict in code is not resolved here but by `pd-implementer` under the task that owns the file |
| `claude-agent/opus#high` | `pd:slice`, `pd-slicer` | the cut into pull requests. `pdkit slice verify` accepts each slice; which change belongs with which is the model's |
| `claude-agent/opus#high` | `pd:audit` | it dispatches `pd-auditor` and `pd-upstream-review`, and reports; the verdicts are the agents', and every fix is `/pd:exec`'s |
| `claude-agent/opus#medium` | `pd:knowledge`, `pd:retro` | every later issue reads the knowledge base, and nobody re-derives what it states as settled; a retro judges what one issue's record taught, and what it proposes becomes a rule every later run lives under |
| `claude-agent/sonnet#high` | `pd:exec`, `pd-implementer`, `pd:quickfix` | the code, and every fix of it. Receipts accept a task, upstream's review and the auditor the branch, and preflight the push |
| `claude-agent/sonnet#high` | `pd-scout` | the map of the code a plan is built on. Findings, not a verdict |
| `claude-agent/sonnet#medium` | `pd:pr` | the pull request's title and body, the push and the pull request, after upstream's review, a green preflight and your confirmation. It changes no code |
| `openai/gpt-6.1-terra#medium` | `pd:validate`, `pd-validator` | the running application, driven through Playwright. The outcome of a step comes from the evidence attached to it, never from the model's word |
| `deepseek/deepseek-flash#low` | `pd:preflight`, `pd:doctor`, `pd:sync`, `pd:pr-status`, `pd:close`, `pd:reset` | they run `pdkit` and report what it printed. The checks decide in preflight, `pdkit close --finish` refuses while a pull request is open, `pdkit reset` removes nothing without `--confirm`, and what `pd:close` proposes for the knowledge base a person approves |
| `deepseek/deepseek-flash#none` | `pd:editor`, `pd:open` | they open a directory |

`pdkit doctor` does not judge whether a model is strong enough: that is a
judgment, not a fact. A release that moves a default to a cheaper class or a
smaller variant says in [CHANGELOG.md](../../CHANGELOG.md) what decides in that
phase instead of the model; your own map is yours.

`pdkit cost` weighs a model by Anthropic's list prices — any model without
"opus" in its name, of any provider, as Sonnet — and prints the tokens of each
model beside the totals, for whoever prices them otherwise
([workflows · cost](../workflows/reference/cost.md)).

## Trying another model

To see what another model makes of one phase or one agent, and to go back.
Nothing is restarted, and nothing in the fork or in `$PDKIT_HOME` changes.

1. **Name the key.** A command as you type it, without the slash — `pd:plan` —
   or an agent's ID — `pd-auditor`. `!pdkit doctor` lists all thirty-three under
   its `models` line, with the model each runs on now.
2. **Name the model**, as `provider/model#variant`. `opencode models` lists the
   models your providers offer; `opencode api GET /api/model` has the variants
   of each.
3. **Add one line to the map**, in the plugin's entry of
   `~/.config/opencode/opencode.json` ([The map](#the-map) has the whole
   entry), and save the file:

   ```json
   "models": {
     "pd-auditor": "claude-agent/opus#high"
   }
   ```

4. **Check it** with `!pdkit doctor`. The row reads
   `pd-auditor  claude-agent/opus#high  options.models  in the catalog`. When
   Open Code cannot use the model, the last column says why — no such model
   here, a disabled one, or a variant the model lacks, with the ones it has —
   and a key or a value the plugin dropped is named on the `models` line.
5. **Run the phase.** The running server reads the edit within a second. A
   command takes the model the next time you run it; an agent, the next time it
   is called. A phase already under way stays on the model its command switched
   it to: to change that one, pick another in `/models`.
6. **Compare.** What the phase wrote is under `$PDKIT_HOME/issues/<n>/`, and
   `pdkit cost --issue <n>` prints the tokens of each model apart
   ([workflows · cost](../workflows/reference/cost.md)).
7. **Go back** by deleting the line. The default returns as the edit arrived,
   within a second.

What to keep in mind:

- **A command and the agents it calls are separate keys.** `pd:exec` is the
  session that hands the tasks out, `pd-implementer` the agent that writes the
  code: to try a model on the code, map `pd-implementer`.
- **The effort alone is the same key with another variant**:
  `"pd-implementer": "claude-agent/sonnet#xhigh"`.
- **`/models` is for one phase, and only for the session.** Your pick there
  holds until the next command, and reaches no agent. An agent's model changes
  in the map, or in Open Code's own `agents.<id>.model`, which wins over the
  map — the doctor names a map entry it beats.
- **A provider that stops answering — out of quota, say — is the same edit.**
  Its models stay in the catalog, so neither the doctor nor a command can tell
  beforehand, and the plugin does not fall back to another model. Map the key
  to a model of a provider that answers, and run the command again.

## One provider only

With one or two of the three providers, map what is left to models you have.
The rows the doctor's table marks as not in the catalog are the keys to map.

For a Claude subscription alone, these fifteen put the rest on the Claude Agent
provider too, each on the class it had in the Claude Code version — a command
at the effort it had there, an agent at the effort of the command that calls
it — and `pd:diagnose`, which that version did not have, as `pd:triage`, whose
default it shares:

```json
"models": {
  "pd:plan": "claude-agent/opus#high",
  "pd:triage": "claude-agent/opus#high",
  "pd:diagnose": "claude-agent/opus#high",
  "pd-auditor": "claude-agent/opus#high",
  "pd-archaeologist": "claude-agent/sonnet#high",
  "pd:validate": "claude-agent/sonnet#medium",
  "pd-validator": "claude-agent/sonnet#medium",
  "pd:preflight": "claude-agent/sonnet#medium",
  "pd:doctor": "claude-agent/sonnet#medium",
  "pd:sync": "claude-agent/sonnet#medium",
  "pd:pr-status": "claude-agent/sonnet#medium",
  "pd:close": "claude-agent/sonnet#medium",
  "pd:reset": "claude-agent/sonnet#medium",
  "pd:editor": "claude-agent/haiku#low",
  "pd:open": "claude-agent/haiku#low"
}
```

The other eighteen name the Claude Agent provider already. With an Anthropic
API key instead of a subscription, the provider is `anthropic` and a model is
named by its ID, `anthropic/claude-opus-5-5#high`: map all thirty-three.

## Variants: the effort

The variant is part of the model: `#high`, `#medium`, `#low`, or none. Which
variants exist is up to each model, not its provider: `deepseek/deepseek-flash`
has `none`, `low`, `high` and `max`, and no `medium`; some models have none at
all. `opencode models` lists only `provider/model`; `opencode api GET
/api/model` has each model's `variants`, and the doctor's table names the ones
a model has when yours is not among them. Without a variant, the provider's own
default applies.

There is no effort level for everything, as there was under Claude Code with
`effortLevel` and `CLAUDE_CODE_EFFORT_LEVEL`: each agent and each command
carries its own. An agent's variant is part of its model, so nothing in the
session reaches it — `pd-auditor` runs at `high` whatever the session is set
to, and a different effort for an agent is a different value in the map. Not
checked: whether `CLAUDE_CODE_EFFORT_LEVEL` in the environment of the Open Code
server still reaches the calls of the `claude-agent` provider, which runs
Claude through the Claude Agent SDK. Under Claude Code it overrode even a
skill's own effort, so leave it unset there.

## How long a command's model holds

**For the phase.** Running `/pd:<skill>` checks the command's model and variant
against the ones Open Code can use here, then switches the session to it before
its instructions reach the model. The session stays on it — every later
message, a restart of the TUI, `opencode run --session` — until you pick
another or run the next command. There is no `/model` to type before a phase,
and nothing reminds you to.

**A model Open Code cannot use is refused, not replaced.** The command does not
start: the TUI says why, naming the model and where it came from, your input
stays in the field, and the session stays on its model. An agent on such a
model fails when it is called.

**Your pick in `/models` is yours.** Choose another model mid-phase and it
applies from your next message until the next command, as typing a model in
the middle of a phase always did. `/variants` — also `/effort`, `/thinking`,
or `ctrl+t` — changes the session's variant the same way. Open Code remembers
your variant for that model in `~/.local/state/opencode/model.json`, and in a
new session it wins over a variant in your config.

**Outside the phases, the model is yours.** Before the first command, in a
conversation of your own, and in the three phrase-triggered skills, the session
runs on what you chose: a new session takes its agent's model, then `model` in
your Open Code config, then the model you last picked in `/models`. Nothing is
written into the fork for it. A `model` the Claude Code version's `pdkit init`
wrote into the fork's `.claude/settings.local.json` is Claude Code's: Open Code
does not read it, and this version neither writes nor removes it.

**`/new` and `/clear` carry the model, not its variant.** The new session
starts on the current one's model; its variant comes again from what you last
picked for that model, or from your config, until the next command sets its
own.

## What the doctor shows

The `models` line of `pdkit doctor` asks the running Open Code about the
directory it runs in: the config documents it read, the agents as registered,
and the models it can use there. The line counts the thirty-three — eleven
agents, twenty-two commands with a model — by where each model came from, says
how many are missing from the catalog, and names every key it dropped or that
does nothing; a table under it has a row each. For the map above, with a variant
DeepSeek does not have:

```
optional:
  ! models                 33 agents and commands: 29 by their frontmatter, 4 by options.models in ~/.config/opencode/opencode.json; 2 not in Open Code's catalog for ~/podman-desktop, as the table says — an agent on such a model fails when it is called, a command refuses to run; pd:package-map, pd:upstream-rules, pd:worktree-kit set no model and run on the session's
      pd-archaeologist        openai/gpt-6.1-sol#high         frontmatter     in the catalog
      pd-auditor              openai/gpt-6.1-sol#high         frontmatter     in the catalog
      …
      pd-implementer          deepseek/deepseek-flash#medium  options.models  deepseek/deepseek-flash has no variant medium, only none, low, high, max
      pd-plan-critic          openai/gpt-6.1-terra#high       options.models  in the catalog
      …
      pd:exec                 deepseek/deepseek-flash#medium  options.models  deepseek/deepseek-flash has no variant medium, only none, low, high, max
      …
```

| Column | What it says |
|---|---|
| model | the one an agent runs on, as Open Code reports it; for a command, the one it switches the session to |
| source | `frontmatter`, `options.models` or `agents.<id>.model`; `unknown` when something after the plugin changed an agent's model — an agent file `<id>.md` in an Open Code config directory, or another plugin — and the line names the model it expected; `not registered` for an agent Open Code does not list here |
| catalog | `in the catalog`, or why not: no such model for this directory, the model is disabled, or no such variant |

It warns on any model not in the catalog and on any finding: a dropped key, a
map entry that `agents.<id>.model` wins over, an agent on a model none of the
plugin's sources gave it. It reports a skip, with the reason, when it cannot
ask Open Code — the background service is not running, or the plugin is not
loaded for the directory, which the `plugin` line explains.

---

**The design** — [5 · Agents and model routing](../specification/05-agents.md), [workflows · Which session, which model](../workflows/reference/sessions.md#which-session-which-model)

← [The package map](04-package-map.md) · [Contents](README.md) · [MCP servers](06-mcp-servers.md) →
