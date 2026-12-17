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

// The one list of what the plugin writes at the top of an issue directory,
// held to the writers.
//
// `pdkit retro facts` lists what a session wrote there that no module of the
// plugin does — the strongest sign of a step the plugin did not have. A list
// that fell behind its writers would report the plugin's own files as a
// session's improvisation, and one that kept a name nobody writes any more
// would hide a session's file under it. So both directions are held here: a
// name a row spells is in its writer's code or its skill's text, and every
// module of lib/ that writes into an issue directory is the writer of a row,
// or says here why it writes no name of its own. A skill's text is its
// SKILL.md and the files beside it: a branch only some runs take — the redo
// route's archaeology, an amendment's values — sits in a file of its own that
// the body points to, and the session that follows the pointer writes what
// that file says.
//
// What this does not catch: a module already in the list that starts writing
// a second name. That is a row to add, and a review's to see.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WRITTEN, unwrittenIn, writerOf } from '../lib/issue-files.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** Source without comments, so a name explained in prose is not taken for one written. */
function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

/** Every module of lib/, by its path from the repository root. */
async function libModules(dir = join(ROOT, 'lib'), prefix = 'lib') {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...(await libModules(join(dir, entry.name), `${prefix}/${entry.name}`)));
    else if (entry.name.endsWith('.js')) found.push({ name: `${prefix}/${entry.name}`, code: code(await readFile(join(dir, entry.name), 'utf8')) });
  }
  return found;
}

/**
 * What a row's writer is read for: a module's source; a skill's SKILL.md and
 * every file beside it (test/invariants.test.js holds each of those to a
 * pointer in the body).
 *
 * @param {string} writer   a path from the repository root
 * @returns {Promise<{text: string, skill: boolean}>}
 */
async function writerText(writer) {
  const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(writer);
  if (!skill) return { text: await readFile(join(ROOT, writer), 'utf8'), skill: false };
  const dir = join(ROOT, 'skills', skill[1]);
  const names = (await readdir(dir, { recursive: true })).filter((name) => name.endsWith('.md')).sort();
  return { text: (await Promise.all(names.map((name) => readFile(join(dir, name), 'utf8')))).join('\n'), skill: true };
}

/** Reaches an issue directory: by name, or through a writer that resolves it. */
const REACHES = /\bissueDir\s*\(|\.issues\b|\b(?:render\.write|writeArtefact|writeReceipt)\s*\(/;
/** Writes a file or moves one. */
const WRITES = /\b(?:writeFile|appendFile|rename|cp|copyFile|rm)\s*\(|\b(?:render\.write|writeArtefact|writeReceipt)\s*\(/;

/**
 * Modules that write into an issue directory and are no row's writer, and why
 * that is right. A module listed here that stops writing there fails too: an
 * excuse with nothing to excuse is how a list like this stops meaning anything.
 */
const NO_NAME_OF_THEIR_OWN = {
  'lib/render.js': 'the means: every path it writes is the one its caller names',
  'lib/evidence.js': "the means: a receipt's path is the one its caller names",
  'lib/commands/render.js': '`pdkit render --path` writes the path a skill names; that skill is the row\'s writer',
  'lib/reset.js': 'moves the whole directory into the archive',
  'lib/part.js': 'moves the landed part\'s record into the archive, every name but the state record, which it copies',
  'lib/checkpoint.js': 'copies the whole directory out, and back',
  'lib/cost.js': 'writes under cost/; it only reads under an issue',
  'lib/review.js': "writes under reviews/: a review of somebody else's pull request is about no issue of ours",
  'lib/commands/init.js': 'creates $PDKIT_HOME and its issues/ directory, nothing in one',
};

let home;

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-issue-files-'));
});

after(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('the names the plugin writes in an issue directory', () => {
  test('every writer a row names exists', async () => {
    const missing = [];
    for (const row of WRITTEN) {
      for (const writer of row.by) {
        try {
          await stat(join(ROOT, writer));
        } catch {
          missing.push(writer);
        }
      }
    }
    assert.deepEqual(missing, []);
  });

  test('a name a row spells is in its writer: in the code of a module, in the text of a skill', async () => {
    const problems = [];
    for (const row of WRITTEN) {
      const spelled = row.stem ?? row.name;
      if (spelled === undefined) continue; // the owner's own predicate: nothing spelled twice
      for (const writer of row.by) {
        const { text, skill } = await writerText(writer);
        const found = writer.endsWith('.md') ? text.includes(spelled) : new RegExp(`['"\`]${spelled.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(code(text));
        if (!found) problems.push(`${writer}${skill ? ', with the files beside it,' : ''} does not name ${spelled}`);
      }
    }
    assert.deepEqual(problems, [], `rows that have drifted from their writers:\n  ${problems.join('\n  ')}`);
  });

  test('every module of lib/ that writes into an issue directory is a row\'s writer, or says why not', async () => {
    const writers = new Set(WRITTEN.flatMap((row) => row.by));
    const modules = await libModules();
    const writing = modules.filter((module) => REACHES.test(module.code) && WRITES.test(module.code)).map((module) => module.name);

    const unlisted = writing.filter((name) => !writers.has(name) && !Object.hasOwn(NO_NAME_OF_THEIR_OWN, name));
    assert.deepEqual(unlisted, [], `these write into an issue directory and no row names them: add the names they write to WRITTEN in lib/issue-files.js`);

    const stale = Object.keys(NO_NAME_OF_THEIR_OWN).filter((name) => !writing.includes(name));
    assert.deepEqual(stale, [], 'excused here, and writing nothing into an issue directory any more');
  });

  test('the files only their owners may name are answered by the owners', () => {
    assert.ok(writerOf('state.json', 'file'));
    assert.ok(writerOf('slices.json', 'file'));
    assert.equal(writerOf('state.json', 'dir'), null);
    assert.equal(writerOf('state.json.bak-before-A1', 'file'), null, 'a copy of the record a session took before editing it is not the record');
  });

  test('families: the plan review, the kept answers, the body, the reviews saved for record', () => {
    for (const name of ['plan-review.md', 'plan-review.r3.md', 'audit.r2.md', 'retro.r1.md', 'pr-body.md', 'pr-body-2.md', 'upstream-review-whole.md', 'upstream-review-slice-2.md']) {
      assert.ok(writerOf(name, 'file'), name);
    }
    for (const name of ['upstream-review-whole.1234abcd.md', 'plan-review-notes.md', 'retro-notes.md']) {
      assert.equal(writerOf(name, 'file'), null, name);
    }
  });

  test('a directory and a file of one name are not the same entry', () => {
    assert.ok(writerOf('validation', 'dir'));
    assert.ok(writerOf('validation.json', 'file'));
    assert.equal(writerOf('validation', 'file'), null);
    assert.equal(writerOf('tasks.md', 'file'), null);
  });
});

describe('unwrittenIn', () => {
  test('lists what no row writes, directories with their count, and leaves dotfiles out', async () => {
    const dir = join(home, 'issues', '5101');
    await mkdir(join(dir, 'tasks'), { recursive: true });
    await mkdir(join(dir, 'replies'), { recursive: true });
    for (const name of ['state.json', 'plan.md', 'audit.md', 'reproduction.md', 'baseline.md', '.DS_Store']) await writeFile(join(dir, name), '');
    for (const name of ['first-reviewer.md', 'second-reviewer.md', '.hidden']) await writeFile(join(dir, 'replies', name), '');

    assert.deepEqual(await unwrittenIn(dir), [
      { name: 'baseline.md', kind: 'file', entries: null },
      { name: 'replies', kind: 'dir', entries: 2 },
      { name: 'reproduction.md', kind: 'file', entries: null },
    ]);
  });

  test('says there is no directory rather than that it is empty', async () => {
    assert.equal(await unwrittenIn(join(home, 'issues', '5102')), null);
    await mkdir(join(home, 'issues', '5103'), { recursive: true });
    assert.deepEqual(await unwrittenIn(join(home, 'issues', '5103')), []);
  });
});
