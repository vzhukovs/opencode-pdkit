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

// The gate's rule for a command an automation will run later: which payload
// is one, which of pdkit's own commands such a command must not start, and
// what a refusal of it says.
//
// Open Code runs an automation's shell command by itself when it falls due —
// no model, no tool call, and so no hook: the gate never sees it run (F361).
// What it sees is the call that creates the automation, and the hook bridge
// hands pre-bash the command from there, with where it found it
// (opencode/bridge/payload.js preSchedule). dispatch.js judges it as it
// judges any line, and with no token counted: a token is consent to a write
// now, and nobody is there to consent when the automation runs, whatever
// tokens happen to be open then or now. So what a rule would deny, and what
// it would let through only on a token, is refused; every other command is
// let through, outside podman-desktop as for any line, pdkit's own writes
// aside.
//
// pdkit's own writes match no rule: each opens or checks its token itself and
// writes from inside the pdkit process, which no hook sees (PDKIT_WRITES). So
// a command that starts one is refused as well, however it starts pdkit
// (pdkit-args.js), and in any tree: a token goes into $PDKIT_HOME, and a pull
// request, a reply or a close to repo.upstream, whatever directory the
// automation runs pdkit in, and a push from the clone --repo or repo.path
// names, or else from the checkout it runs in. A pdkit command whose command
// or action the gate cannot read where a write could stand is refused too:
// it could be one.
//
// Pure: no I/O, no host. dispatch.js decides; this says which payload, which
// commands and in what words.

import { pdkitCall } from './pdkit-args.js';

/** What a refusal says first, after where the command was found. */
export const LATER = 'would run this later, with nobody there to consent to it';

/**
 * pdkit's own writes: each command, or action of a command, that opens a
 * consent token or writes to GitHub by itself. A row without an action is the
 * whole command. Each reason names the write, why the gate lets it through
 * when the model runs it, and the flow in which a person reads it and says
 * yes just before.
 *
 * test/pdkit-writes.test.js holds the table to the commands pdkit has: every
 * command and action is a row here or reviewed there as writing nothing.
 *
 * @type {ReadonlyArray<{id: string, command: string, action?: string, reason: string}>}
 */
export const PDKIT_WRITES = Object.freeze([
  {
    id: 'pdkit-publish',
    command: 'publish',
    reason:
      'pdkit publish pushes a branch and opens its pull request, or with --pr pushes to one already open, on a token it opens and spends' +
      ' itself, so the gate lets it through when the model runs it. Its consent is a person reading the body and the branch, or the diff,' +
      ' and saying yes just before: publish in /pd:pr, or in /pd:pr-sync to a pull request already open.',
  },
  {
    id: 'pdkit-gate-open',
    command: 'gate',
    action: 'open',
    reason:
      'pdkit gate open issues a consent token: a person’s yes to what they have just read — the body and the branch in /pd:pr, the' +
      ' drafted replies or the closing comment in /pd:pr-sync. Issued later, it would stand for a reading nobody did, and what wrote after' +
      ' it would write on it: open it in /pd:pr or /pd:pr-sync, once the person has read what it covers.',
  },
  {
    id: 'pdkit-pr-create',
    command: 'pr',
    action: 'create',
    reason:
      'pdkit pr create opens a pull request on the push token it checks and spends itself, so the gate lets it through when the model' +
      ' runs it. Its consent is a person reading the body and the branch and saying yes just before: open it in /pd:pr.',
  },
  {
    id: 'pdkit-pr-reply',
    command: 'pr',
    action: 'reply',
    reason:
      'pdkit pr reply posts on a review thread on the reply token it checks itself, so the gate lets it through when the model runs it.' +
      ' Its consent is a person reading the batch of drafted replies and saying yes: send them in /pd:pr-sync.',
  },
  {
    id: 'pdkit-pr-supersede',
    command: 'pr',
    action: 'supersede',
    reason:
      'pdkit pr supersede closes a pull request on GitHub, with a comment pointing at the one that replaced it, on the reply token it' +
      ' checks itself, so the gate lets it through when the model runs it. Its consent is a person reading the comment and saying yes:' +
      ' close it in /pd:pr-sync, once the new pull request is open.',
  },
]);

/** Why a pdkit command whose command or action the gate cannot read is refused. */
const UNREAD = {
  id: 'pdkit-unread',
  reason:
    'pdkit’s own writes — publish, gate open, pr create, pr reply and pr supersede — open or check a token themselves, and the gate cannot' +
    ' read which command or action pdkit runs here, so it cannot tell this is none of them. Write the command and its action out: one that' +
    ' writes nothing upstream is let through, and one of these is made now, in /pd:pr or /pd:pr-sync.',
};

/**
 * Where the bridge found the command, for a payload that is a command an
 * automation will run later; null for a command the model runs now, and for
 * anything else.
 *
 * @param {unknown} payload  a pre-bash payload
 * @returns {string|null}
 */
export function scheduledBy(payload) {
  const where = /** @type {any} */ (payload)?.tool_input?.scheduled;
  return typeof where === 'string' && where !== '' ? where : null;
}

/**
 * The first of pdkit's own writes the commands of a line start, or the first
 * pdkit command whose command or action the gate cannot read where a write
 * could stand; null when there is neither. Shaped as a hit of rules.js, so
 * dispatch.js refuses it as it refuses one: the row's reason, and under it,
 * as a rule's detail, what the gate read or could not.
 *
 * pdkit with no command runs none — it prints its usage or its version — and
 * a command with actions given none, or one that is none of them, refuses
 * itself.
 *
 * @param {import('./resolve.js').ResolvedCommand[]} commands
 * @returns {{rule: {id: string, program: string, argPrefix: string[], action: 'deny', reason: string, detail: () => string|null}, command: import('./resolve.js').ResolvedCommand}|null}
 */
export function pdkitWrite(commands) {
  for (const command of commands) {
    const call = pdkitCall(command);
    if (!call) continue;

    const hit = (row, detail) => ({
      rule: { id: row.id, program: 'pdkit', argPrefix: [], action: /** @type {'deny'} */ ('deny'), reason: row.reason, detail: () => detail },
      command,
    });
    const unread = () => hit(UNREAD, call.unread);
    const started = call.script === null ? null : `node runs ${call.script}, which is pdkit`;

    if (call.name === undefined) {
      if (call.unread) return unread();
      continue;
    }
    const rows = PDKIT_WRITES.filter((row) => row.command === call.name);
    const whole = rows.find((row) => row.action === undefined);
    if (whole) return hit(whole, started);
    if (rows.length === 0) continue;
    if (call.action === undefined) {
      if (call.unread) return unread();
      continue;
    }
    const row = rows.find((each) => each.action === call.action);
    if (row) return hit(row, started);
  }
  return null;
}

/**
 * The reason of a refusal: where the command was found and why a later run
 * is refused, the rule's own words for what the command is, and what to do
 * instead. dispatch.js puts the command and what it was read through after it.
 *
 * @param {string} where  scheduledBy's
 * @param {string} ruleReason  the reason of the rule the command tripped, or of the row of PDKIT_WRITES it is
 * @returns {string}
 */
export function deferredReason(where, ruleReason) {
  return (
    `${where} ${LATER}: a deferred write needs consent at the time it happens, and a token open now is consent to a write now,` +
    ' so the gate refuses what it would refuse, what it would let through only on a token, and pdkit’s own writes, which open or check' +
    ' a token themselves, whatever tokens are open.' +
    `\n  ${ruleReason}` +
    '\n  instead: schedule a prompt that asks for the write when it is due, so it is made in a session where the gate asks for' +
    ' consent then, or make it now through the flow the reason above names; schedule only what writes nothing upstream.'
  );
}
