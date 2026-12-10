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

// What a task's tests showed red, kept from the implementer's report for the
// body of the pull request, and `pdkit task red`.
//
// The report ends with the session that read it, and /pd:pr runs in another:
// without a record, the proof a body starts with — the test that fails
// without the change — was seen once and could only be asserted after.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { keep, normalize, read } from '../lib/red.js';

const exec = promisify(execFile);
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');
const ISSUE = 5001;

let home;

/** An issue whose plan has these tasks. */
async function tasks(...ids) {
  const dir = join(home, 'issues', String(ISSUE), 'tasks');
  await mkdir(dir, { recursive: true });
  for (const id of ids) await writeFile(join(dir, `${id}.md`), `# TASK ${id}\n`);
}

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-red-'));
});

beforeEach(async () => {
  await rm(join(home, 'issues'), { recursive: true, force: true });
});

after(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('red lines', () => {
  test("a report's line is kept without the red: it was written after", () => {
    assert.equal(normalize('red: a second quit while disposing — expected quit not to be called'), 'a second quit while disposing — expected quit not to be called');
    assert.equal(normalize('  RED:   spaced  '), 'spaced');
    assert.equal(normalize('no prefix — kept as it is'), 'no prefix — kept as it is');
  });

  test('kept with the task and the commit, and read back oldest first', async () => {
    await tasks('T1', 'T2');
    const now = new Date('2026-12-01T10:00:00Z');

    const first = await keep({ issue: ISSUE, taskId: 'T1', lines: ['red: the empty list — expected [] to have length 1'], commit: 'a'.repeat(40), home, now });
    assert.deepEqual(first, {
      ok: true,
      kept: [{ task: 'T1', line: 'the empty list — expected [] to have length 1', commit: 'a'.repeat(40), at: '2026-12-01T10:00:00.000Z' }],
    });

    await keep({ issue: ISSUE, taskId: 'T2', lines: ['one', 'two'], home, now });
    assert.deepEqual(
      (await read(ISSUE, { home })).map((entry) => `${entry.task} ${entry.line} ${entry.commit}`),
      [`T1 the empty list — expected [] to have length 1 ${'a'.repeat(40)}`, 'T2 one null', 'T2 two null'],
    );
  });

  // A round of fixes takes a task again, and its earlier lines are what the
  // change showed before the round: kept beside the new ones, not replaced.
  test('a task kept again keeps what it showed before', async () => {
    await tasks('T1');
    await keep({ issue: ISSUE, taskId: 'T1', lines: ['before the round'], commit: 'b'.repeat(40), home });
    await keep({ issue: ISSUE, taskId: 'T1', lines: ['the fix'], commit: 'c'.repeat(40), home });

    assert.deepEqual((await read(ISSUE, { home })).map((entry) => entry.line), ['before the round', 'the fix']);
  });

  // Append-only: a line under a mistyped task would stay there for good.
  test('refused for a task the issue does not have, and for no line', async () => {
    await tasks('T1');

    assert.deepEqual(await keep({ issue: ISSUE, taskId: 'T9', lines: ['x'], home }), {
      ok: false,
      error: `T9 is not a task of issue ${ISSUE}: tasks/T9.md does not exist`,
    });
    assert.match((await keep({ issue: ISSUE, taskId: 'one', lines: ['x'], home })).error, /expected a task such as T1/);
    assert.match((await keep({ issue: ISSUE, taskId: 'T1', lines: ['red:', '  '], home })).error, /once for each red: line/);
    assert.deepEqual(await read(ISSUE, { home }), [], 'nothing was written');
  });

  test('an issue with nothing kept reads as nothing', async () => {
    assert.deepEqual(await read(ISSUE, { home }), []);
  });
});

describe('pdkit task red', () => {
  async function pdkit(...args) {
    try {
      const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], { cwd: home, env: { ...process.env, PDKIT_HOME: home }, encoding: 'utf8' });
      return { code: 0, stdout, stderr };
    } catch (error) {
      return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
    }
  }

  test('keeps a --line each, then lists them by task', async () => {
    await tasks('T1', 'T2');

    const kept = await pdkit('task', 'red', '--issue', String(ISSUE), '--task', 'T1', '--line', 'red: the guard — quit was called twice', '--line', 'the order — expected disposal first');
    assert.equal(kept.code, 0, kept.stderr);
    assert.equal(kept.stdout, 'kept 2 red line(s) for T1\n', 'outside a git tree there is no commit to name');
    await pdkit('task', 'red', '--issue', String(ISSUE), '--task', 'T2', '--line', 'the empty state — no rows');

    const all = await pdkit('task', 'red', '--issue', String(ISSUE));
    assert.equal(all.stdout, 'T1  —  the guard — quit was called twice\nT1  —  the order — expected disposal first\nT2  —  the empty state — no rows\n');

    const one = await pdkit('task', 'red', '--issue', String(ISSUE), '--task', 'T2', '--json');
    assert.deepEqual(JSON.parse(one.stdout).map((entry) => entry.line), ['the empty state — no rows']);

    const stored = JSON.parse(await readFile(join(home, 'issues', String(ISSUE), 'red.json'), 'utf8'));
    assert.equal(stored.lines.length, 3);
  });

  test('says when nothing is kept, and refuses a line with no task', async () => {
    await tasks('T1');

    assert.equal((await pdkit('task', 'red', '--issue', String(ISSUE))).stdout, `issue ${ISSUE}: no red line kept\n`);

    const untasked = await pdkit('task', 'red', '--issue', String(ISSUE), '--line', 'x');
    assert.notEqual(untasked.code, 0);
    assert.match(untasked.stderr, /--task <T> is required to keep lines/);

    const unknown = await pdkit('task', 'red', '--issue', String(ISSUE), '--task', 'T7', '--line', 'x');
    assert.notEqual(unknown.code, 0);
    assert.match(unknown.stderr, /T7 is not a task of issue/);
  });
});
