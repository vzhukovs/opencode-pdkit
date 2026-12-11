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

// What a plan has to show before an approval of it is recorded: a requirement
// set to trace, and a plan.md under the issue that passes the mechanical
// checks `pdkit plan check` makes, read with the task files they read a
// task's tests from.
//
// Two readers, one answer. The entry rule of `plan-approved` refuses the move
// on a plan that fails them, and `pdkit ids freeze`, which runs first in the
// approval line, refuses to freeze on one: a set frozen on a refused plan
// cannot take the requirement a fix may need, and nothing unfreezes it short
// of a rework. Read from disk at the moment it is asked, not taken from an
// earlier run: a plan edited after its check is the plan being approved.
//
// The set comes first in both, in the words below. Whether it is empty is the
// record's to say (`unallocated` in lib/state/machine.js), and the readers ask
// it: this module is a leaf, and reads no record of its own. Asked after the
// plan, an empty set was one of the plan's failures, worded as a plan to be
// redone, when what it lacks is the R-IDs.
//
// A leaf, and on purpose. The checks are lib/artefacts.js's, which reaches
// gate.js through render.js and gh.js, and gate.js imports lib/state.js, whose
// entry rule reads this. So the caller hands them in: lib/state.js loads
// artefacts.js at run time, as it already does for amendments, and a command
// imports it like any other module.
//
// Facts only. Whether the plan is any good is the review's, and the person's.

import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { issueDir, resolveHome } from './config.js';

/**
 * The functions of lib/artefacts.js this reads a plan and its task files with.
 *
 * @typedef {object} PlanChecks
 * @property {typeof import('./artefacts.js').parsePlan} parsePlan
 * @property {typeof import('./artefacts.js').parseTask} parseTask
 * @property {typeof import('./artefacts.js').checkPlan} checkPlan
 */

/**
 * The task files of an issue, parsed, by the task each file is named for:
 * what `plan check` reads a task's `## Tests` from. A file that cannot be read
 * is left out, and its task is then read from its block in plan.md.
 *
 * @param {string} dir   the issue's directory
 * @param {PlanChecks['parseTask']} parseTask
 * @returns {Promise<Record<string, import('./artefacts.js').Task>>}
 */
export async function taskFiles(dir, parseTask) {
  const names = await readdir(join(dir, 'tasks')).catch(() => []);
  /** @type {Record<string, import('./artefacts.js').Task>} */
  const found = {};
  for (const name of names.filter((entry) => /^T\d+\.md$/.test(entry))) {
    const text = await readFile(join(dir, 'tasks', name), 'utf8').catch(() => null);
    if (text !== null) found[name.slice(0, -'.md'.length)] = parseTask(text);
  }
  return found;
}

/**
 * The plan's mechanical failures, as `plan check` names them.
 *
 * The probe is not read: its warnings never block, and a plan approved with a
 * `Done when` nobody ran is the review's to weigh, not this rule's.
 *
 * @param {number} issue
 * @param {{record: {requirements?: {ids: string[], frozen: boolean}, withdrawn?: Record<string, unknown>}, checks: PlanChecks, home?: string}} options
 * @returns {Promise<{ok: boolean, path: string, problems: import('./artefacts.js').Problem[]}>}
 */
export async function planProblems(issue, options) {
  const dir = issueDir(options.home ?? resolveHome(), issue);
  const path = join(dir, 'plan.md');
  const content = await readFile(path, 'utf8').catch(() => null);
  if (content === null) return { ok: false, path, problems: [{ check: 'plan', detail: `there is no plan at ${path}` }] };

  const result = await options.checks.checkPlan({
    plan: options.checks.parsePlan(content),
    content,
    record: options.record,
    tasks: await taskFiles(dir, options.checks.parseTask),
  });
  return { ok: result.ok, path, problems: result.problems };
}

/**
 * The refusal for a plan over an empty requirement set, in the words both
 * readers use.
 *
 * Neither move into `planned` takes an issue there with no R-ID, so the plan
 * is an adopted one, or one kept from before those moves asked: its R-IDs are
 * the requirements it already lists, and the person allocates them. Where
 * none is agreed yet, that is a question for /pd:triage, which the move back
 * to `triaged` leads to; the line names the allocation, which is what the
 * approval asks.
 *
 * @param {number} issue
 * @param {string} refused   what is refused, as the end of a sentence: "it cannot be approved"
 * @returns {string}
 */
export function emptySet(issue, refused) {
  return (
    `issue ${issue} has no requirement allocated, so ${refused}: an approved plan traces each task to an R-ID, ` +
    'and an empty set frozen would trace nothing, nor take an R-ID after it.\n' +
    `  Run: pdkit ids requirement ${issue}, once for each requirement the plan lists, in its order; then this command again.`
  );
}

/**
 * The refusal for a plan that fails its checks, in the words both readers use.
 *
 * @param {number} issue
 * @param {string} refused   what is refused, as the end of a sentence: "it cannot be approved"
 * @param {Awaited<ReturnType<typeof planProblems>>} found
 * @returns {string}
 */
export function refusal(issue, refused, found) {
  return (
    `issue ${issue}: the plan fails its mechanical checks, so ${refused}:\n` +
    found.problems.map((problem) => `    ${problem.check}: ${problem.detail}\n`).join('') +
    `  Run: pdkit plan check ${issue}. These get a plan redone rather than patched, and the approval comes after.`
  );
}
