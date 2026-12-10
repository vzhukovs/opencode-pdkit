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

// The retro on record: retro.md, what was proposed and what the person
// decided, kept beside the record it was read from.
//
// Its shape is checked, not its judgment. A candidate without evidence, or
// without a file of the plugin and a change to it, is the "be more careful"
// a retro exists not to write; an accepted draft is written for a repository
// everybody installs, so it may carry no local path and no issue number.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { read as readJournal } from '../lib/journal.js';
import { CLASSES, RECORDED, pluginRoots, problemsOf, record } from '../lib/retro-record.js';

const exec = promisify(execFile);
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');
const ISSUE = 5301;

/** A candidate the person accepted, whole. */
const accepted = (over = {}) => ({
  title: 'reproduction notes have no home',
  class: 'artifact',
  evidence: ['issues/<n>/reproduction.md', 'journal 2026-11-03T10:00:00Z amendment-proposed A1'],
  file: 'skills/diagnose/SKILL.md',
  change: 'keep the loop and its runs where the plan reads them',
  decision: 'accepted',
  draft: 'In step 2, write the loop to diagnosis.md under ## Loop.',
  ...over,
});

let home;

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-retro-record-'));
  const dir = join(home, 'issues', String(ISSUE));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'state.json'), JSON.stringify({ issue: ISSUE, state: 'abandoned', createdAt: '2026-11-01T00:00:00Z', history: [] }));
});

after(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('what a retro on record must hold', () => {
  const roots = ['skills', 'agents', 'lib', 'knowledge', 'templates', 'docs', 'test'];

  test('a whole candidate, accepted or rejected, is recorded', () => {
    assert.deepEqual(problemsOf({ candidates: [accepted(), { ...accepted({ decision: 'rejected', draft: undefined }), note: 'not this time' }] }, { roots }), []);
  });

  test('every class the skill names is one the record takes', () => {
    for (const kind of CLASSES) assert.deepEqual(problemsOf({ candidates: [accepted({ class: kind })] }, { roots }), [], kind);
    assert.match(problemsOf({ candidates: [accepted({ class: 'lesson' })] }, { roots })[0], /"class" is one of check, reader-rule/);
  });

  test('no evidence, no change, no decision: refused, each by name', () => {
    const problems = problemsOf({ candidates: [accepted({ evidence: [], change: ' ', decision: 'maybe' })] }, { roots });
    assert.equal(problems.length, 3);
    assert.match(problems[0], /"evidence" lists where the record shows it/);
    assert.match(problems[1], /"change" says what changes, not "be more careful"/);
    assert.match(problems[2], /"decision" is the person's: accepted or rejected/);
  });

  test("a file that is not the plugin's is refused: a retro changes the plugin, never podman-desktop", () => {
    assert.match(problemsOf({ candidates: [accepted({ file: 'packages/main/src/index.ts' })] }, { roots })[0], /its repository has no packages; a change to podman-desktop is not a retro's/);
    assert.match(problemsOf({ candidates: [accepted({ file: '/opt/plugin/skills/x/SKILL.md' })] }, { roots })[0], /relative to its root/);
    assert.match(problemsOf({ candidates: [accepted({ file: 'skills/../../etc' })] }, { roots })[0], /relative to its root/);
  });

  test("a rule upstream ought to have names upstream's file, and is a draft for the person to take there", () => {
    const upstream = accepted({ class: 'upstream-draft', file: '.agents/skills/review/rules.md', draft: 'A rule, as the review in #7001 applied it.' });
    assert.deepEqual(problemsOf({ candidates: [upstream] }, { roots }), []);
  });

  test('an accepted draft carries no local path and no issue or pull request by number', () => {
    const local = problemsOf({ candidates: [accepted({ draft: 'Read /home/contributor3/.pdkit/podman-desktop/issues/1/plan.md first.' })] }, { roots });
    assert.match(local[0], /the draft carries a local path/);

    for (const draft of ['As on #7001, keep it short.', 'As said on podman-desktop#7001.', 'DESKTOP-5301 showed it.', 'See https://github.com/podman-desktop/podman-desktop/pull/7001.']) {
      assert.match(problemsOf({ candidates: [accepted({ draft })] }, { roots })[0] ?? '', /names an issue or a pull request by number/, draft);
    }
    // A slice is `#2` in the plugin's own prose.
    assert.deepEqual(problemsOf({ candidates: [accepted({ draft: 'Slice #2 waits for slice #1.' })] }, { roots }), []);
    assert.match(problemsOf({ candidates: [accepted({ draft: ' ' })] }, { roots })[0], /is accepted and has no "draft"/);
  });

  test('no candidate at all says why the record taught nothing', () => {
    assert.match(problemsOf({ candidates: [] }, { roots })[0], /"none" does not say why/);
    assert.deepEqual(problemsOf({ candidates: [], none: 'a one-line fix that went as planned' }, { roots }), []);
    assert.match(problemsOf({}, { roots })[0], /"candidates" is a list/);
  });

  test("the plugin's roots are its own top-level entries, and what the repository keeps besides", async () => {
    const found = await pluginRoots();
    for (const name of ['skills', 'agents', 'lib', 'knowledge', 'templates', 'docs', 'test', 'scripts']) assert.ok(found.includes(name), name);
  });
});

describe('recording it', () => {
  test('renders retro.md, journals it, and keeps the one before it', async () => {
    const first = await record({ issue: ISSUE, state: 'abandoned', home, values: { candidates: [accepted()], unshown: ['session transcripts were not read'] }, now: new Date('2026-12-01T10:00:00Z') });
    assert.equal(first.ok, true);
    const text = await readFile(join(home, 'issues', String(ISSUE), 'retro.md'), 'utf8');
    assert.match(text, /^# RETRO: DESKTOP-5301$/m);
    assert.match(text, /^- State: abandoned$/m);
    assert.match(text, /^- Candidates: 1: 1 accepted, 0 rejected$/m);
    assert.match(text, /^### C1\. reproduction notes have no home$/m);
    assert.match(text, /^- Change: `skills\/diagnose\/SKILL\.md` — keep the loop/m);
    assert.match(text, /^```\nIn step 2, write the loop to diagnosis\.md under ## Loop\.\n```$/m);
    assert.match(text, /^- session transcripts were not read$/m);

    const second = await record({ issue: ISSUE, state: 'abandoned', home, values: { candidates: [], none: 'nothing new since the last one' } });
    assert.equal(second.ok, true);
    assert.match(/** @type {any} */ (second).kept, /retro\.r1\.md$/);
    assert.match(await readFile(join(home, 'issues', String(ISSUE), 'retro.md'), 'utf8'), /^None: nothing new since the last one$/m);

    const entries = await readJournal({ issue: ISSUE, event: RECORDED }, { home });
    assert.deepEqual(
      entries.map((entry) => entry.detail),
      ['1 candidate(s): 1 accepted, 0 rejected', 'no candidate'],
    );
  });

  test('a draft holding backticks gets a longer fence', async () => {
    const done = await record({ issue: ISSUE, state: 'abandoned', home, values: { candidates: [accepted({ draft: 'Run:\n\n```\npdkit retro facts --issue <n>\n```' })] } });
    assert.equal(done.ok, true);
    assert.match(await readFile(join(home, 'issues', String(ISSUE), 'retro.md'), 'utf8'), /^````\nRun:/m);
  });

  test('refused values write nothing', async () => {
    const before = await readdir(join(home, 'issues', String(ISSUE)));
    const refused = await record({ issue: ISSUE, state: 'abandoned', home, values: { candidates: [accepted({ evidence: [] })] } });
    assert.equal(refused.ok, false);
    assert.deepEqual(await readdir(join(home, 'issues', String(ISSUE))), before);
  });
});

describe('pdkit retro record', () => {
  const run = (args) => exec(process.execPath, [BIN, ...args], { env: { ...process.env, PDKIT_HOME: home } });

  test('records from a values file, and says nothing was applied', async () => {
    const values = join(home, 'values.json');
    await writeFile(values, JSON.stringify({ candidates: [accepted({ decision: 'rejected', draft: undefined })] }));
    const { stdout } = await run(['retro', 'record', '--issue', String(ISSUE), '--values', values]);
    assert.match(stdout, /retro\.md\n/);
    assert.match(stdout, /0 accepted, 1 rejected\. An accepted draft is a commit to the plugin's own repository; nothing was applied here\./);
  });

  test('refuses without values, for an issue with no record, and lists every problem', async () => {
    await assert.rejects(run(['retro', 'record', '--issue', String(ISSUE)]), (error) => /--values <file\.json> is required/.test(error.stderr));
    const values = join(home, 'bad.json');
    await writeFile(values, JSON.stringify({ candidates: [accepted({ evidence: [], file: 'packages/x.ts' })] }));
    await assert.rejects(run(['retro', 'record', '--issue', '5399', '--values', values]), (error) => /no record to keep a retro beside/.test(error.stderr));
    await assert.rejects(run(['retro', 'record', '--issue', String(ISSUE), '--values', values]), (error) => /refused — 2 problem\(s\)/.test(error.stderr));
  });
});
