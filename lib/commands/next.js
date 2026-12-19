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

// `pdkit next`: what to run next for an issue, as one line — or, with
// `--json`, as a document of the read model.
//
// The handler only. Argument parsing and dispatch stay in lib/cli.js, which
// registers this module in REGISTRY; what more than one handler needs is in
// ./support.js.

import * as blocks from '../blocks.js';
import { nextContext } from '../next-context.js';
import * as state from '../state.js';
import { EXIT, printReadModel } from './support.js';

export const flags = ['issue'];

/**
 * What to run next for an issue, as one line.
 *
 * The same answer `pdkit state` and the session-start summary give, without the
 * rest of either. It exists for the moment a phase has just ended in another
 * session: the next one opens empty, and a restart has to be cheaper than
 * carrying on not only in tokens but in effort — typing this beats remembering.
 *
 * With `--json`, the same answer for a program: a document of the read model
 * (section 3), printed instead of the lines.
 *
 * @param {string[]} args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
export async function run(args, flags) {
  const issue = Number.parseInt(String(args[0] ?? flags.issue), 10);
  if (!Number.isInteger(issue)) {
    process.stderr.write('pdkit next: an issue number is required\n');
    return EXIT.ERROR;
  }

  const record = await state.read(issue);
  // A review whose decisions have not reached the plan sends `planned` back to
  // /pd:plan, which reads them from plan-review.md itself; once they have, what
  // the revision changed decides between another round and the approval.
  const context = await nextContext(record);
  const step = state.nextStep(record, context);
  const waiting = await blocks.open({ issue });
  // No move out of the state: the work is over, and the look back below is all
  // that is left to offer. One reading for both outputs, so the field and the
  // line cannot disagree.
  const terminal = (state.TRANSITIONS[record.state] ?? []).length === 0;

  if (flags.json) {
    // The step stays the sentence a person reads; what the text says around
    // it — the blockers, whether anything follows — is fields here, so a
    // program does not parse the lines. Only `by` and `reason` of a block: a
    // field printed is a field promised for the life of the version.
    printReadModel({
      issue,
      state: record.state,
      step,
      waits: waiting.map((entry) => ({ by: entry.by, reason: entry.reason })),
      terminal,
    });
    return EXIT.OK;
  }

  // Said before the step, not instead of it: what does not depend on the
  // blocker can still move, and the step is how it does.
  for (const entry of waiting) {
    process.stdout.write(
      `waiting on #${entry.by} — ${entry.reason}\n` +
        `  once it has merged: pdkit issue unblock ${issue} --by ${entry.by}, then /pd:resume ${issue}\n`,
    );
  }

  // Null is an answer, not a gap — but an empty line is not one anybody can
  // read as "nothing follows", so it is said in words.
  if (!step) {
    process.stdout.write(`nothing — issue ${issue} is ${record.state}, and nothing follows from there\n`);
    // Not a step of the machine: a terminal state has none, and the look back
    // is not a transition. Said where the work ends, since a finished issue —
    // and an abandoned one most — is the one with the most to teach.
    if (terminal) {
      process.stdout.write(`  optional: /pd:retro ${issue} — a look back over the record, for what the plugin could do better\n`);
    }
    return EXIT.OK;
  }

  // No model line: the command the step names switches the session to its
  // own model, and the session keeps it for the phase.
  process.stdout.write(`${step}\n`);
  return EXIT.OK;
}
