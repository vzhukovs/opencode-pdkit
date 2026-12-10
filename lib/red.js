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

// What a task's tests showed red before its code: the `red:` lines of the
// implementer's report, kept by the session that read the report, for the
// pull request body to quote.
//
// The report is the one place they are written, and it lives as long as the
// session that read it. /pd:pr runs in a session of its own, and the proof a
// body starts with — the test that fails without the change — was seen during
// execution and nowhere since. So the session that reads the report keeps
// its lines here, as the implementer wrote them.
//
// They are what the implementer said it saw, not a capture: pdkit did not run
// the case red, and nothing here says it did. A body quotes one as a step the
// reviewer runs — undo the change, see this — not as a result to take on
// trust.
//
// Owns `red.json`. Appended to, never rewritten: a task taken again for a
// round of fixes keeps what its tests showed before, and each line carries the
// commit it was kept at, so a reader can tell the lines of the change on the
// branch from those of a change a later round replaced.

import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { issueDir, resolveHome } from './config.js';

/** The record, in the issue's directory. */
const FILE = 'red.json';

/** `T1`, `T12`: a task as the plan numbers it. */
const TASK_ID = /^T\d+$/;

/**
 * @typedef {object} RedLine
 * @property {string} task           the task whose report it came from
 * @property {string} line           `<case> — <the line of the failure that showed its reason>`
 * @property {string|null} commit    HEAD of the tree it was kept from, or null outside one
 * @property {string} at             when it was kept
 */

/**
 * A line of the report as the record keeps it: without the `red:` the report
 * writes before it, which says what the line is and is not part of it.
 *
 * @param {unknown} line
 * @returns {string}
 */
export function normalize(line) {
  return String(line ?? '')
    .trim()
    .replace(/^red:\s*/i, '')
    .trim();
}

/**
 * Keep the red lines of one task's report.
 *
 * Refused for a task the issue does not have — `tasks/<T>.md` missing — since
 * the record is append-only and a line kept under a mistyped task is a line
 * nobody can take back; and for no line at all, which keeps nothing and would
 * read as done.
 *
 * @param {{issue: number, taskId: string, lines: unknown[], commit?: string|null, home?: string, now?: Date}} input
 * @returns {Promise<{ok: true, kept: RedLine[]} | {ok: false, error: string}>}
 */
export async function keep(input) {
  const taskId = String(input.taskId ?? '').trim();
  if (!TASK_ID.test(taskId)) return { ok: false, error: `--task ${taskId || '<missing>'}: expected a task such as T1` };

  const lines = (input.lines ?? []).map(normalize).filter((line) => line !== '');
  if (lines.length === 0) {
    return { ok: false, error: '--line "<case> — <the failure that showed its reason>" is required, once for each red: line of the report' };
  }

  const home = input.home ?? resolveHome();
  const dir = issueDir(home, input.issue);
  try {
    await access(join(dir, 'tasks', `${taskId}.md`));
  } catch {
    return { ok: false, error: `${taskId} is not a task of issue ${input.issue}: tasks/${taskId}.md does not exist` };
  }

  const at = (input.now ?? new Date()).toISOString();
  const kept = lines.map((line) => ({ task: taskId, line, commit: input.commit ?? null, at }));

  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, FILE), `${JSON.stringify({ lines: [...(await read(input.issue, { home })), ...kept] }, null, 2)}\n`);

  return { ok: true, kept };
}

/**
 * Every red line kept for an issue, oldest first.
 *
 * @param {number} issue
 * @param {{home?: string}} [options]
 * @returns {Promise<RedLine[]>}
 */
export async function read(issue, options = {}) {
  let text;
  try {
    text = await readFile(join(issueDir(options.home ?? resolveHome(), issue), FILE), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const parsed = JSON.parse(text);
  return Array.isArray(parsed?.lines) ? parsed.lines : [];
}
