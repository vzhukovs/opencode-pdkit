/**********************************************************************
 * Copyright (C) 2026 Red Hat, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 ***********************************************************************/

// pre-bash handler: the gate, before every command the model runs.
//
// One event, all rules here. The plugin hands the gate every tool call that
// carries a command, whatever the tool (opencode/server.js), and nothing
// before it reads what the command says (spec section 6), so this module
// parses it and decides. The payload is the one the handler was written
// against, Claude Code's PreToolUse on Bash, which the hook bridge builds
// (opencode/bridge/payload.js).
//
// Which rule applies is decided by lib/hooks/rules.js, on the commands
// lib/hooks/resolve.js reads the line into: what git will run, an alias
// expanded into what it runs and a push read with the configuration it is sent
// with. What this module adds is the part that needs the world: which branch
// the write would land on, whether a consent token exists for it, and spending
// that token so it cannot be used twice.
//
// FAILING CLOSED. A crash while checking the gate must not read as consent. On
// this event a handler that cannot be loaded, throws or gives no answer is
// already refused: pre-bash is in FAIL_CLOSED (lib/hooks/events.js), which
// runHook in lib/cli.js and decide in lib/hooks/runner.js both apply; every
// other event fails open, so a half-built plugin does not brick the session.
// Every failure after a rule matched is still caught here (scope.js answers its
// own with "inside", and the gate goes on), because a refusal from here says
// more: which check failed and on what command, and handle() writes it to the
// journal as `denied` under the rule. runHook's refusal only says the handler
// failed, and the journal never hears of it.

import { current } from '../active.js';
import * as gate from '../gate.js';
import { append } from '../journal.js';
import { currentBranch } from '../repo.js';
import { optionValue } from './command-parse.js';
import { expansions, resolve } from './resolve.js';
import { judge } from './rules.js';
import { scope } from './scope.js';

/**
 * What a handler tells the host to do about one tool call.
 *
 * `block: true` becomes exit 2, the one exit code the hook protocol has for a
 * refusal, and exit 0 lets the call through (lib/hooks/runner.js reads both
 * back for the hook bridge). Under Claude Code any other code let it through
 * too; the runner reads one as no answer, which on pre-bash is a refusal
 * (FAIL_CLOSED in lib/hooks/events.js). `reason` is written for the model
 * rather than for a log: it is the sentence that has to stop the next attempt
 * being the same command spelled differently, so it says what to do instead.
 * `message` is for the allowing case, where there is something worth saying
 * and nothing worth stopping.
 *
 * @typedef {object} Decision
 * @property {boolean} block
 * @property {string} [reason]   shown to the model when blocking
 * @property {string} [rule]     which rule fired
 * @property {string} [message]  shown when allowing — to the model, as context
 * @property {string} [notice]   for the person, not the model: sent as
 *   systemMessage, which Claude Code showed the person. Open Code gives the
 *   plugin no way to the person, and the hook bridge lists it as dropped
 *   (opencode/bridge/answer.js). For what only a person can act on; no handler
 *   returns one since the prompt hook stopped checking the session's model
 *   (D12)
 */

/**
 * The branch a write would land on.
 *
 * Explicit beats implicit: `git push origin main` is a push to main even from a
 * feature branch, and gating it against the current branch would find a token
 * that was never meant for it.
 *
 * Commands with no branch of their own — `gh issue comment`, `gh api` — fall
 * back to the current branch. They are still gated, and the token is still
 * spent; what they cannot do is carry consent that was granted while standing
 * somewhere else.
 *
 * A push that names no refspec lands where its configuration sends it:
 * push.default=upstream sent a branch tracking main to main, on the token for
 * the branch HEAD is on. resolve.js read that where the push runs, `-C`
 * included.
 *
 * @param {import('./resolve.js').ResolvedCommand} command
 * @param {string} cwd
 * @returns {Promise<string|null>}
 */
async function targetBranch(command, cwd) {
  const head = optionValue(command, ['--head', '-H']);
  if (head) return head;

  if (command.program === 'git' && command.args[0] === 'push') {
    const positional = command.args.slice(1).filter((arg) => !arg.startsWith('-'));
    // `git push <remote> <refspec>`; the refspec may be `HEAD:branch`.
    const refspec = positional[1];
    if (refspec) return refspec.split(':').pop();
    if (command.push) return command.push.target;
  }

  return currentBranch({ cwd });
}

/**
 * The pull request a review write would land on.
 *
 * `gh pr review 17577`, `gh pr comment 17577 --body …` — the number is the
 * first positional after the subcommand. A raw GraphQL mutation carries a
 * thread id and nothing else, so there is no number to find, and that case is
 * handled by the caller rather than guessed at here.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {number|null}
 */
function targetPullRequest(command) {
  if (command.program !== 'gh' || command.args[0] !== 'pr') return null;

  const positional = command.args.slice(2).find((arg) => /^\d+$/.test(arg));
  return positional ? Number.parseInt(positional, 10) : null;
}

/**
 * A refusal: the reason, the line naming what this command tripped when the
 * rule has one, the aliases the command went through — what was typed is not
 * what was judged — and the command as typed.
 *
 * @param {{rule: import('./rules.js').Rule, command: import('./resolve.js').ResolvedCommand}} hit
 * @param {string} reason
 * @returns {Decision}
 */
function refuse(hit, reason) {
  const detail = hit.rule.detail?.(hit.command);
  const through = (hit.command.via ?? []).map((step) => `git ${step.alias} = ${step.value}`).join('; ');
  return {
    block: true,
    rule: hit.rule.id,
    reason: `pdkit: ${reason}${detail ? `\n  ${detail}` : ''}${through ? `\n  through: ${through}` : ''}\n  command: ${hit.command.raw}`,
  };
}

/**
 * Decide whether a command may run.
 *
 * @param {{tool_name?: string, tool_input?: {command?: string}, cwd?: string}|null} payload
 * @param {{event: string, pluginRoot: string}} [_context]
 * @returns {Promise<Decision>}
 */
export async function handle(payload, _context) {
  const decision = await decide(payload);
  if (decision.block) await note(decision, payload);
  return decision;
}

/**
 * Record a refusal in the journal.
 *
 * Refusals only. This handler runs on every command, and an entry per `ls`
 * would bury the six lines a month that matter under a session's worth of
 * noise. A refusal is rare and is the whole point of the gate.
 *
 * Why it is worth writing down at all: until this existed, a gate that fired
 * and a gate that was never wired left the same trace, which is none. The
 * failure section 13 names — "a gate that did not connect looks exactly like a
 * gate with nothing to forbid" — was undetectable after the fact by design.
 * Now an empty `pdkit journal --event denied` after a session in which
 * something was refused means the wiring, not the rules.
 *
 * Never throws, and never changes the decision. The refusal has already been
 * made; a journal that cannot be written is a worse day, not a reason to let
 * the command through.
 *
 * @param {Decision} decision
 * @param {object} payload
 * @returns {Promise<void>}
 */
async function note(decision, payload) {
  try {
    const active = await current({ cwd: payload?.cwd ?? process.cwd() });
    const command = String(payload?.tool_input?.command ?? '').replace(/\s+/g, ' ').slice(0, 200);

    await append({
      issue: active?.issue,
      event: 'denied',
      detail: `${decision.rule ?? 'unknown'}: ${command}`,
    });
  } catch {
    // The gate has already refused. Losing the note is not worth a second
    // failure on top of it, and there is nowhere useful to report it from
    // inside a hook.
  }
}

/**
 * Record a matched command let through because it acts outside podman-desktop.
 *
 * Written for the reason refusals are: a gate that stood aside and a gate that
 * never ran would otherwise leave the same trace, which is none. Rare by
 * construction — it runs only when a rule matched.
 *
 * @param {{rule: {id: string}}} hit
 * @param {import('./scope.js').Scope} where
 * @param {string} commandLine
 * @returns {Promise<void>}
 */
async function noteOutside(hit, where, commandLine) {
  try {
    await append({
      event: 'allowed-outside',
      detail: `${hit.rule.id}: ${where.reason}: ${commandLine.replace(/\s+/g, ' ').slice(0, 200)}`,
    });
  } catch {
    // Bookkeeping; the decision is already made.
  }
}

/**
 * The gate's decision about one command.
 *
 * Five ways to reach `block: false`, and only the last two are judgments: a
 * payload naming a tool other than Bash (the hook bridge names every call it
 * hands the gate Bash), no command in the payload, no rule matched, the line
 * is proven to act outside podman-desktop, or a rule matched and a valid
 * consent token answered it. Everything else blocks.
 *
 * The order matters as much as the outcome — the command is parsed before any
 * rule sees it, so `sudo`, a subshell and a substitution are resolved into what
 * will actually run rather than matched as text, and an alias into what it
 * runs.
 *
 * @param {object} payload
 * @returns {Promise<Decision>}
 */
async function decide(payload) {
  if (payload?.tool_name && payload.tool_name !== 'Bash') return { block: false };

  const commandLine = payload?.tool_input?.command;
  if (!commandLine) return { block: false };

  const cwd = payload?.cwd ?? process.cwd();
  const commands = await resolve(commandLine, { cwd });
  const hits = judge(commands);
  if (hits.length === 0) return { block: false };

  // Every rule here, deny and gate alike, guards podman-desktop and nothing
  // else. Outside it the line runs, but only where scope.js could prove
  // outside — see there for why the burden of proof sits on that side. Asked
  // first, so a person's own project is not held to podman-desktop's house
  // rules (Husky, explicit staging, no tracker writes) by a hook that is
  // global: the plugin is installed in Open Code's global config, the one
  // place that loads it in every tree an issue is worked in, as Claude Code's
  // hooks were global because that host offered no other kind.
  //
  // What an alias expands to is read with the line: it can name
  // podman-desktop, or move there, where the line as typed does neither.
  const where = await scope({ commandLine: [commandLine, ...expansions(commands)].join('\n'), cwd });
  if (where.outside) {
    const hit = hits[0];
    await noteOutside(hit, where, commandLine);
    return {
      block: false,
      rule: hit.rule.id,
      message: `pdkit: the gate guards podman-desktop, and this is not it — ${where.reason}`,
    };
  }

  // A denied command anywhere in the line refuses the line, before any gate is
  // asked: a token for the push in `git push && gh issue comment …` is not
  // consent for the comment.
  const denied = hits.find((candidate) => candidate.rule.action === 'deny');
  if (denied) return refuse(denied, denied.rule.reason);

  const hit = hits[0];

  try {
    if ((hit.rule.gate ?? 'push') === 'reply') {
      const pr = targetPullRequest(hit.command);
      if (!pr) {
        // Failing closed with a remedy. A reply token is issued for one pull
        // request, and a command that never names one cannot be checked
        // against it — so this is refused rather than matched against whatever
        // token happens to be lying around.
        return refuse(
          hit,
          `${hit.rule.reason}\n  this command does not name a pull request, so the gate cannot tell which one it writes to` +
            `\n  use: pdkit pr reply --pr <number> --thread <id> --body <file>`,
        );
      }

      const checked = await gate.verify({ pr, kind: 'reply' });
      if (!checked.valid) return refuse(hit, `${hit.rule.reason}\n  ${checked.reason}`);

      // Not spent. The unit of consent for replies is the batch the human read
      // in one go (section 4), and spending on the first of eight would refuse
      // the seven they just approved. The TTL is what bounds it.
      return { block: false, rule: hit.rule.id, message: `pdkit: reply token for #${pr} accepted` };
    }

    const branch = await targetBranch(hit.command, cwd);
    if (!branch) {
      return refuse(hit, `${hit.rule.reason}\n  no branch to check: HEAD is detached or this is not a repository`);
    }

    const checked = await gate.verify({ branch, kind: 'push', use: 'push' });
    if (!checked.valid) return refuse(hit, `${hit.rule.reason}\n  ${checked.reason}`);

    // Spent on allow, not after the command returns: this hook does not get to
    // see whether the push succeeded, and a token left unspent by a failed
    // push would still be a second push nobody confirmed.
    //
    // `use: 'push'` spends half of it. The other half is the pull request this
    // push exists to open, which the same consent covers and which `pr create`
    // spends separately — one reading, two writes, neither of them twice.
    const spent = await gate.close({ branch, kind: 'push' }, { use: 'push' });
    if (!spent.ok) return refuse(hit, `${hit.rule.reason}\n  ${spent.error}`);

    return { block: false, rule: hit.rule.id, message: `pdkit: consent token for ${branch} spent` };
  } catch (error) {
    return refuse(hit, `the consent gate could not be checked (${error.message}), so this is refused`);
  }
}
