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

// The read model: what `pdkit state <n> --json` and `pdkit next <n> --json`
// print for a program that only reads pdkit, and section 3 of the
// specification, which lists the fields and what a version promises.
//
// A skill that reads a `--json` changes in the same commit as the command. A
// program over many issues does not: a field renamed in passing breaks it, and
// nothing in this repository would notice. So the two documents are held here
// to their version and their fields, end to end through bin/pdkit, and section
// 3 to what they print: a field printed that it does not name, or one it
// promises that is not printed, fails here.

import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { block, unblock } from '../lib/blocks.js';
import { READ_MODEL_SCHEMA } from '../lib/commands/support.js';
import { allocateRequirement, read, transition } from '../lib/state.js';

const exec = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BIN = join(ROOT, 'bin', 'pdkit');
const SECTION_3 = join(ROOT, 'docs', 'specification', '03-commands.md');

const ISSUE = 4651;

let home;
const homes = [];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-read-model-'));
  homes.push(home);
});

after(async () => {
  for (const dir of homes) await rm(dir, { recursive: true, force: true });
});

/** @param {...string} args */
async function pdkit(...args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], { cwd: home, env: { ...process.env, PDKIT_HOME: home }, encoding: 'utf8' });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

/**
 * A command's `--json`, parsed. The parse is part of what is checked: a line
 * of text printed beside the document would fail it.
 *
 * @param {...string} args
 */
async function document(...args) {
  const out = await pdkit(...args, '--json');
  assert.equal(out.code, 0, out.stderr);
  return JSON.parse(out.stdout);
}

/**
 * A move a fixture makes on its way to the state a test is about; one the
 * machine refuses is the fixture's mistake, said as that.
 *
 * @param {string} to
 * @param {object} [meta]
 */
async function move(to, meta = {}) {
  const result = await transition(ISSUE, /** @type {any} */ (to), { home, ...meta });
  assert.equal(result.ok, true, result.error);
}

/** Triaged on the standard route with an R-ID, as triage's record step leaves it: the step is /pd:plan. */
async function triaged() {
  await move('triaged', { route: 'standard', reason: 'a fixture' });
  assert.equal((await allocateRequirement(ISSUE, { home })).ok, true);
}

describe('pdkit state --json', () => {
  test('is the record as it was read, with the version of the read model first', async () => {
    await triaged();

    const doc = await document('state', String(ISSUE));

    assert.equal(Object.keys(doc)[0], 'schema');
    assert.equal(doc.schema, READ_MODEL_SCHEMA);
    const { schema: _version, ...record } = doc;
    assert.deepEqual(record, await read(ISSUE, { home }));
  });

  // The version is of what the command prints, not of the file: nothing is
  // written to state.json to print it, and a `schema` somebody put in the file
  // is not the contract's.
  test("writes nothing to state.json, and the version is never the file's", async () => {
    await triaged();
    const file = join(home, 'issues', String(ISSUE), 'state.json');
    const before = await readFile(file, 'utf8');

    await document('state', String(ISSUE));

    assert.equal(await readFile(file, 'utf8'), before);
    assert.equal(Object.hasOwn(JSON.parse(before), 'schema'), false);

    await writeFile(file, JSON.stringify({ ...JSON.parse(before), schema: READ_MODEL_SCHEMA + 41 }));
    assert.equal((await document('state', String(ISSUE))).schema, READ_MODEL_SCHEMA);
  });

  // Section 3 says reading writes nothing. A board reads every issue it
  // shows, and one that created a record by looking would make "which issues
  // are being worked on" unanswerable.
  test('an issue nothing was recorded about reads as new, and neither reading writes anything', async () => {
    const doc = await document('state', String(ISSUE));
    const next = await document('next', String(ISSUE));

    assert.equal(doc.schema, READ_MODEL_SCHEMA);
    assert.equal(doc.state, 'new');
    assert.equal(doc.createdAt, null);
    assert.equal(next.state, 'new');
    assert.deepEqual(await readdir(home), []);
  });
});

describe('pdkit next --json', () => {
  // The step is the line a person is given, word for word: a program shows
  // it, and the version does not hold its wording.
  test('an ordinary step: the line pdkit next prints, nothing waiting, not over', async () => {
    await triaged();

    const doc = await document('next', String(ISSUE));

    assert.deepEqual(doc, { schema: READ_MODEL_SCHEMA, issue: ISSUE, state: 'triaged', step: `/pd:plan ${ISSUE}`, waits: [], terminal: false });
    assert.equal(Object.keys(doc)[0], 'schema');
    assert.equal((await pdkit('next', String(ISSUE))).stdout, `${doc.step}\n`);
  });

  // Where the lines say that nothing follows and offer the look back, the
  // document says it with a null step and `terminal`, read from the one place
  // the lines read it.
  test('a terminal state: no step, and terminal', async () => {
    await move('abandoned', { reason: 'a fixture: not to be worked on' });

    const doc = await document('next', String(ISSUE));

    assert.deepEqual(doc, { schema: READ_MODEL_SCHEMA, issue: ISSUE, state: 'abandoned', step: null, waits: [], terminal: true });
    assert.match((await pdkit('next', String(ISSUE))).stdout, new RegExp(`\\n {2}optional: /pd:retro ${ISSUE} — `));
  });

  // The lines put the blockers before the step; the document gives them as a
  // field and keeps the step, since what does not depend on a blocker can
  // still move. A lifted block is no longer waited on, and a block carries
  // only the two fields section 3 lists.
  test('waiting on a blocker: the blocks still open, and the step still named', async () => {
    await triaged();
    assert.equal((await block({ issue: ISSUE, by: 4701, reason: 'the checker API', home })).ok, true);
    assert.equal((await block({ issue: ISSUE, by: 4702, reason: 'the empty-tags fix', home })).ok, true);
    assert.equal((await unblock({ issue: ISSUE, by: 4702, reason: 'merged', home })).ok, true);

    const doc = await document('next', String(ISSUE));

    assert.deepEqual(doc, {
      schema: READ_MODEL_SCHEMA,
      issue: ISSUE,
      state: 'triaged',
      step: `/pd:plan ${ISSUE}`,
      waits: [{ by: 4701, reason: 'the checker API' }],
      terminal: false,
    });
  });
});

describe('section 3 lists what the two commands print', () => {
  /**
   * The text of section 3 under a heading, up to the next heading of its
   * level or above.
   *
   * @param {string} heading  the whole line
   * @returns {Promise<string>}
   */
  async function under(heading) {
    const lines = (await readFile(SECTION_3, 'utf8')).split('\n');
    const start = lines.indexOf(heading);
    assert.notEqual(start, -1, `section 3 has no line "${heading}"`);
    const level = heading.indexOf(' ');
    const end = lines.findIndex((line, index) => index > start && /^#{1,6} /.test(line) && line.indexOf(' ') <= level);
    return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
  }

  /**
   * The fields a section's table lists: every name in backticks in its first
   * column, so a row for two fields names both.
   *
   * @param {string} section
   * @returns {string[]}
   */
  const listed = (section) =>
    section
      .split('\n')
      .filter((line) => line.startsWith('| `'))
      .flatMap((line) => [...line.split('|')[1].matchAll(/`([^`]+)`/g)].map((match) => match[1]));

  /**
   * The row of the table for `schema`, which says which version the section
   * describes.
   *
   * @param {string} section
   * @returns {string}
   */
  const schemaRow = (section) => section.split('\n').find((line) => line.startsWith('| `schema` |')) ?? '';

  test('next --json prints the fields its table lists and no other, at the version it names', async () => {
    const section = await under('### `pdkit next <n> --json`');
    await triaged();

    const doc = await document('next', String(ISSUE));

    assert.deepEqual(listed(section).sort(), Object.keys(doc).sort());
    assert.ok(schemaRow(section).startsWith(`| \`schema\` | \`${READ_MODEL_SCHEMA}\``), schemaRow(section));
  });

  // Not every field of the record is promised: the machine's own bookkeeping
  // is printed as kept, and section 3 says so by name. A field the record
  // gains is named there one way or the other before this passes.
  test('state --json prints every field its table lists, and the section names every field it prints', async () => {
    const section = await under('### `pdkit state <n> --json`');
    await triaged();

    const doc = await document('state', String(ISSUE));

    assert.deepEqual(
      listed(section).filter((field) => !Object.hasOwn(doc, field)),
      [],
      'section 3 promises these, and state --json does not print them',
    );
    assert.deepEqual(
      Object.keys(doc).filter((field) => !section.includes(`\`${field}\``)),
      [],
      'state --json prints these, and section 3 names them neither as the contract nor as bookkeeping',
    );
    assert.ok(schemaRow(section).startsWith(`| \`schema\` | \`${READ_MODEL_SCHEMA}\``), schemaRow(section));
  });
});
