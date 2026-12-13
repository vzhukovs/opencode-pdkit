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
// carries a command, whatever the tool (opencode/server.js), and the command
// a call schedules for later, which no token answers for (deferred.js); and
// nothing before it reads what the command says (spec section 6), so this
// module parses it and decides. The payload is the one the handler was
// written against, Claude Code's PreToolUse on Bash, which the hook bridge
// builds (opencode/bridge/payload.js).
//
// Which rule applies is decided by lib/hooks/rules.js, on the commands
// lib/hooks/resolve.js reads the line into: what git will run, an alias
// expanded into what it runs and a push read with the configuration it is sent
// with; deferred.js says, from the same commands, which of pdkit's own writes,
// which no rule matches, a command an automation will run later starts. What
// this module adds is the part that needs the world: which branches
// and pull requests the line's writes land on, whether the consent tokens open
// cover every one of them, and spending them so none can be used twice. The
// first write of a line used to stand for the line, and the first ref of a
// push for the push: on the token for one branch, `git push origin <b> && git
// push origin main` and `git push origin <b> main` both pushed main.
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
import { deferredReason, pdkitWrite, scheduledBy } from './deferred.js';
import { destinations } from './push-args.js';
import { expansions, pushedTo, resolve } from './resolve.js';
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

/** Why a write has no branch to check a token against. */
const NO_BRANCH = 'no branch to check: HEAD is detached or this is not a repository';

/**
 * One write a gated command makes, and the token that answers for it: a
 * branch's push token, spent per use — `push` for the push, `pr` for the pull
 * request it exists to open — or a pull request's reply token.
 *
 * @typedef {{hit: {rule: import('./rules.js').Rule, command: import('./resolve.js').ResolvedCommand}} & (
 *   {kind: 'push', branch: string, use: 'push'|'pr'} | {kind: 'reply', pr: number}
 * )} Write
 */

/**
 * The branches a push sends.
 *
 * Explicit beats implicit: `git push origin main` is a push to main even from a
 * feature branch, and gating it against the current branch would find a token
 * that was never meant for it. Every refspec on the line is a branch sent, and
 * a token has to cover each; `HEAD` is the branch HEAD is on.
 *
 * A push that names no refspec lands where its configuration sends it:
 * push.default=upstream sent a branch tracking main to main, on the token for
 * the branch HEAD is on. resolve.js read that where the push runs, `-C`
 * included.
 *
 * @param {import('./resolve.js').ResolvedCommand} command
 * @param {string} cwd
 * @returns {Promise<{refs: string[]} | {refused: string}>}
 */
async function pushed(command, cwd) {
  const branch = command.push ? command.push.branch : await currentBranch({ cwd });
  const line = destinations(command, branch);
  if ('every' in line) return { refused: `${line.every}, and a token covers one branch: push it by name, git push <remote> <branch>` };
  if (line.detached) return { refused: NO_BRANCH };
  if (line.refs.length > 0) return { refs: line.refs };

  if (command.push?.every) return { refused: `${command.push.every}, and a token covers one branch: push it by name, git push <remote> <branch>` };
  const refs = command.push ? (command.push.targets ?? []) : branch ? [branch] : [];
  return refs.length > 0 ? { refs } : { refused: NO_BRANCH };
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
 * Every write one gated command makes, or why the gate cannot say what it
 * writes to.
 *
 * Commands with no branch of their own — `gh pr create` without `--head` —
 * fall back to the current branch. They are still gated, and the token is
 * still spent; what they cannot do is carry consent that was granted while
 * standing somewhere else.
 *
 * @param {{rule: import('./rules.js').Rule, command: import('./resolve.js').ResolvedCommand}} hit
 * @param {string} cwd
 * @returns {Promise<{writes: Write[]} | {refused: string}>}
 */
async function writesOf(hit, cwd) {
  const { rule, command } = hit;

  if ((rule.gate ?? 'push') === 'reply') {
    const pr = targetPullRequest(command);
    // Failing closed with a remedy. A reply token is issued for one pull
    // request, and a command that never names one cannot be checked against
    // it — so this is refused rather than matched against whatever token
    // happens to be lying around.
    if (!pr) {
      return {
        refused:
          'this command does not name a pull request, so the gate cannot tell which one it writes to' +
          '\n  use: pdkit pr reply --pr <number> --thread <id> --body <file>',
      };
    }
    return { writes: [{ hit, kind: 'reply', pr }] };
  }

  if (command.program === 'git' && command.args[0] === 'push') {
    const sent = await pushed(command, cwd);
    if ('refused' in sent) return sent;
    return { writes: sent.refs.map((branch) => ({ hit, kind: 'push', branch, use: 'push' })) };
  }

  // gh pr create: the pull request the push token's second use is for.
  const branch = optionValue(command, ['--head', '-H']) ?? (await currentBranch({ cwd }));
  if (!branch) return { refused: NO_BRANCH };
  return { writes: [{ hit, kind: 'push', branch, use: 'pr' }] };
}

/**
 * The writes of a line no open token covers, each with why, checked whole
 * before any token is spent: a line runs all of its writes or none.
 *
 * A push token covers one push of its branch and the pull request that push
 * exists to open, the push first — opening the pull request spends the token
 * whole. Two pushes of one branch are two publications, as two lines would be.
 * A reply token covers its pull request, as often as the line writes to it.
 *
 * @param {Write[]} writes  in the order the line runs them
 * @returns {Promise<Array<{write: Write, why: string}>>}
 */
async function uncovered(writes) {
  /** @type {Array<{write: Write, why: string}>} */
  const found = [];

  /** @type {Map<string, Write[]>} */
  const byBranch = new Map();
  for (const write of writes) {
    if (write.kind === 'push') byBranch.set(write.branch, [...(byBranch.get(write.branch) ?? []), write]);
  }
  for (const [branch, uses] of byBranch) {
    const pushes = uses.filter((write) => write.use === 'push');
    const prs = uses.filter((write) => write.use === 'pr');
    if (pushes.length > 1) {
      found.push({ write: pushes[1], why: `${branch} is pushed by ${pushes.length} commands of this line, and a token covers one push` });
      continue;
    }
    if (prs.length > 1) {
      found.push({ write: prs[1], why: `a pull request for ${branch} is opened by ${prs.length} commands of this line, and a token covers one` });
      continue;
    }
    if (pushes.length === 1 && prs.length === 1 && uses.indexOf(prs[0]) < uses.indexOf(pushes[0])) {
      found.push({ write: pushes[0], why: `the pull request for ${branch} is opened before it is pushed, and opening it spends the token whole` });
      continue;
    }
    for (const write of uses) {
      const checked = await gate.verify({ branch, kind: 'push', use: write.use });
      if (!checked.valid) found.push({ write, why: checked.reason });
    }
  }

  const replies = writes.filter((write) => write.kind === 'reply');
  for (const pr of new Set(replies.map((write) => write.pr))) {
    const checked = await gate.verify({ pr, kind: 'reply' });
    if (!checked.valid) found.push({ write: replies.find((write) => write.pr === pr), why: checked.reason });
  }

  return found;
}

/**
 * A refusal: the reason, the line naming what this command tripped when the
 * rule has one, the aliases it went through and the commands git ran it from
 * — what was typed is not what was judged — and the command as typed.
 *
 * @param {{rule: import('./rules.js').Rule, command: import('./resolve.js').ResolvedCommand}} hit
 * @param {string} reason
 * @returns {Decision}
 */
function refuse(hit, reason) {
  const detail = hit.rule.detail?.(hit.command);
  const step = (each) => ('runner' in each ? `${each.runner}: ${each.value}` : `${each.program ?? 'git'} ${each.alias} = ${each.value}`);
  const through = (hit.command.via ?? []).map(step).join('; ');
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
 * hands the gate Bash), no command in the payload, no rule matched (and, in a
 * command an automation will run later, none of pdkit's own writes), the line
 * is proven to act outside podman-desktop, or a rule matched and a valid
 * consent token answered it — never for a command an automation will run
 * later (deferred.js). Everything else blocks.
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

  // pdkit's own writes, in a command an automation will run later. No rule
  // matches them — pdkit opens or checks the token itself — so they are asked
  // about before a line no rule matched is let through, and before the scope,
  // which judges the line's tree: a token, a pull request, a reply land where
  // pdkit's configuration says, whatever tree the line runs in (deferred.js).
  const later = scheduledBy(payload);
  if (later) {
    const own = pdkitWrite(commands);
    if (own) return { ...refuse(own, deferredReason(later, own.rule.reason)), rule: `scheduled: ${own.rule.id}` };
  }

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
  // podman-desktop, or move there, where the line as typed does neither. And
  // a push is where its push URL says, which the configuration decides.
  const where = await scope({ commandLine: [commandLine, ...expansions(commands)].join('\n'), cwd, destinations: pushedTo(commands) });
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

  // A command an automation will run later, unattended: no token answers for
  // it, whatever is open, so a gated write is refused as a denied one is
  // (deferred.js). The journal files it under the rule it tripped.
  if (later) {
    const hit = denied ?? hits[0];
    return { ...refuse(hit, deferredReason(later, hit.rule.reason)), rule: `scheduled: ${hit.rule.id}` };
  }

  if (denied) return refuse(denied, denied.rule.reason);

  let checking = hits[0];
  try {
    // Every write of every gated command, each checked before any is spent.
    /** @type {Write[]} */
    const writes = [];
    for (const hit of hits) {
      checking = hit;
      const found = await writesOf(hit, cwd);
      if ('refused' in found) return refuse(hit, `${hit.rule.reason}\n  ${found.refused}`);
      writes.push(...found.writes);
    }

    const missing = await uncovered(writes);
    if (missing.length > 0) {
      const [{ write }] = missing;
      checking = write.hit;
      return refuse(write.hit, `${write.hit.rule.reason}\n  ${missing.map((each) => each.why).join('\n  ')}`);
    }

    // Spent on allow, not after the command returns: this hook does not get to
    // see whether the push succeeded, and a token left unspent by a failed
    // push would still be a second push nobody confirmed.
    //
    // A push spends its token's `push` use, and the pull request the push
    // exists to open its `pr` use, which spends the token whole — one reading,
    // two writes, neither of them twice. A reply token is not spent: the unit
    // of consent for replies is the batch the human read in one go (section
    // 4), and spending on the first of eight would refuse the seven they just
    // approved. The TTL is what bounds it.
    /** @type {string[]} */
    const said = [];
    for (const write of writes) {
      checking = write.hit;
      if (write.kind === 'reply') {
        if (!said.includes(`reply token for #${write.pr} accepted`)) said.push(`reply token for #${write.pr} accepted`);
        continue;
      }
      const spent = await gate.close({ branch: write.branch, kind: 'push' }, { use: write.use });
      if (!spent.ok) return refuse(write.hit, `${write.hit.rule.reason}\n  ${spent.error}`);
      said.push(write.use === 'push' ? `consent token for ${write.branch} spent` : `consent token for ${write.branch} spent on its pull request`);
    }

    return { block: false, rule: hits[0].rule.id, message: `pdkit: ${said.join('; ')}` };
  } catch (error) {
    return refuse(checking, `the consent gate could not be checked (${error.message}), so this is refused`);
  }
}
