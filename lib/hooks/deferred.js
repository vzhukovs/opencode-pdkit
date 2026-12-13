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
// is one, and what a refusal of it says.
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
// let through, outside podman-desktop as for any line.
//
// Pure: no I/O, no host. dispatch.js decides; this says which payload and in
// what words.

/** What a refusal says first, after where the command was found. */
export const LATER = 'would run this later, with nobody there to consent to it';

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
 * The reason of a refusal: where the command was found and why a later run
 * is refused, the rule's own words for what the command is, and what to do
 * instead. dispatch.js puts the command and what it was read through after it.
 *
 * @param {string} where  scheduledBy's
 * @param {string} ruleReason  the reason of the rule the command tripped
 * @returns {string}
 */
export function deferredReason(where, ruleReason) {
  return (
    `${where} ${LATER}: a deferred write needs consent at the time it happens, and a token open now is consent to a write now,` +
    ' so the gate refuses what it would refuse, and what it would let through only on a token, whatever tokens are open.' +
    `\n  ${ruleReason}` +
    '\n  instead: schedule a prompt that asks for the write when it is due, so it is made in a session where the gate asks for' +
    ' consent then, or make it now through the flow the reason above names; schedule only what writes nothing upstream.'
  );
}
