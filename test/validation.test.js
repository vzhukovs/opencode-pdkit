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

// Tests for lib/validation.js.
//
// One thing here is load-bearing and the rest follows from it: the status of a
// step is derived, never handed over. Every test below that looks like
// bookkeeping is really asking the same question — is there any input through
// which "it worked" can be asserted rather than shown.
//
// The second is the series digest. Three green runs against a spec that has
// since been edited is the same stale proof the slice diff digest exists to
// catch, and a test that only ever runs the happy path would not notice it
// missing.

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { platform, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed } from './helpers/audit-review.js';
import { emits, exits } from './helpers/commands.js';
import { cleanup, commitAll, git, initRepo, writeFiles } from './helpers/repo-fixture.js';
import { capture } from '../lib/evidence.js';
import { read as readJournal } from '../lib/journal.js';
import * as state from '../lib/state.js';
import { transition } from '../lib/state.js';
import * as validation from '../lib/validation.js';

const ISSUE = 8801;

/**
 * npm rather than pnpm, for the reason slice.test.js gives: the fixture's
 * scripts are plain node and the run has to actually happen.
 *
 * Passed explicitly, and that is the whole point. Without a config
 * `specCommand` falls back to `repo.package_manager ?? 'pnpm'`, so these tests
 * shelled out to pnpm and passed only on a machine that happened to have it.
 * The first CI run this repository ever had failed here on ubuntu and macOS
 * with `exit 127` — command not found — while the suite had been green locally
 * for a month. A dependency nothing declares is one the developer's laptop is
 * quietly satisfying.
 */
const CONFIG = { repo: { package_manager: 'npm' } };

let home;
let repo;

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-validation-'));
  repo = await mkdtemp(join(tmpdir(), 'pdkit-validation-repo-'));
});

beforeEach(async () => {
  await rm(join(home, 'issues'), { recursive: true, force: true });
  await rm(join(home, 'journal'), { recursive: true, force: true });
});

after(async () => {
  await rm(home, { recursive: true, force: true });
  await rm(repo, { recursive: true, force: true });
});

/**
 * @param {string} name
 * @param {string} contents
 * @returns {Promise<string>} the path relative to the repository
 */
async function writeSpec(name, contents) {
  await mkdir(join(repo, 'tests/playwright/src/specs'), { recursive: true });
  const relative = `tests/playwright/src/specs/${name}`;
  await writeFile(join(repo, relative), contents);
  return relative;
}

/**
 * Walk an issue to `implemented`, the state /pd:validate starts from.
 *
 * @param {number} issue
 * @returns {Promise<void>}
 */
async function atImplemented(issue) {
  await approvablePlan(issue, { home });
  for (const to of ['triaged', 'planned', 'plan-approved']) assert.ok((await transition(issue, to, { home })).ok, to);
  await auditReviewed(issue, { home });
  assert.ok((await transition(issue, 'implemented', { home })).ok);
}

describe('a step without an artefact', () => {
  test('an issue nobody validated reads as nothing, not as an error', async () => {
    assert.equal(await validation.read(ISSUE, { home }), null);
  });

  test('a described step with no artefact is unverified, not passed', async () => {
    const result = await validation.attach({
      issue: ISSUE,
      home,
      title: 'the dialog does not reappear',
      expected: 'no dialog on the second launch',
      observed: 'no dialog',
    });

    assert.equal(result.ok, true);
    assert.equal(validation.statusOf(result.step), 'unverified');
    assert.equal(validation.outcomeOf(await validation.read(ISSUE, { home })).outcome, 'unverified');
  });

  test('an artefact that cannot be read is refused rather than recorded', async () => {
    const result = await validation.attach({
      issue: ISSUE,
      home,
      title: 'contrast',
      evidence: join(repo, 'no-such-screenshot.png'),
      observed: '4.6:1',
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /cannot be read/);
    assert.equal(await validation.read(ISSUE, { home }), null);
  });

  test('an artefact with nothing said about it does not count as evidence', async () => {
    const shot = join(repo, 'shot.png');
    await writeFile(shot, 'not really a png');

    const result = await validation.attach({ issue: ISSUE, home, repoRoot: repo, title: 'contrast', evidence: shot });

    assert.equal(result.ok, true);
    assert.equal(result.step.evidence.kind, 'artefact');
    assert.equal(validation.statusOf(result.step), 'unverified');
  });

  // The artefact is copied in beside the record rather than referenced where it
  // lies. A screenshot taken into a temporary directory is gone by the next
  // reboot, and one taken outside the repository produced a path of five `..`
  // segments describing it as part of the fork.
  test('an artefact plus an observation is evidence, and the file is kept with the record', async () => {
    const shot = join(repo, 'shot.png');
    await writeFile(shot, 'not really a png');

    const result = await validation.attach({
      issue: ISSUE,
      home,
      repoRoot: repo,
      title: 'contrast',
      evidence: shot,
      observed: 'measured 4.6:1',
    });

    assert.equal(validation.statusOf(result.step), 'observed');
    assert.equal(result.step.evidence.path, 'validation/artefacts/V1.png');
    assert.equal(result.step.evidence.from, shot);
    assert.match(result.step.evidence.digest, /^sha256:[0-9a-f]{64}$/);

    const kept = await readFile(join(home, 'issues', String(ISSUE), 'validation', 'artefacts', 'V1.png'), 'utf8');
    assert.equal(kept, 'not really a png');
  });

  test('an artefact outside the repository is kept too, without a path of dot-dots', async () => {
    const elsewhere = join(tmpdir(), `pdkit-outside-${process.pid}.json`);
    await writeFile(elsewhere, '{"targets":1}');

    const result = await validation.attach({
      issue: ISSUE,
      home,
      repoRoot: repo,
      title: 'the window is up',
      evidence: elsewhere,
      observed: 'one page target',
    });

    assert.equal(result.step.evidence.path, 'validation/artefacts/V1.json');
    assert.equal(result.step.evidence.path.includes('..'), false);

    await rm(elsewhere, { force: true });
    // Deleting the source does not touch the evidence: that is the point of
    // keeping a copy.
    assert.equal((await validation.evidenceIntact({ repoRoot: repo, home, issue: ISSUE, step: result.step })).ok, true);
  });
});

describe('a step with a captured run', () => {
  test('a green run passes and its transcript is written where the receipt validator can find it', async () => {
    const command = emits('validated\n');
    const run = await capture({ command });
    const result = await validation.attach({ issue: ISSUE, home, title: 'the spec passes', run });

    assert.equal(validation.statusOf(result.step), 'pass');
    assert.equal(result.step.evidence.path, 'validation/V1.md');

    const artefact = await readFile(join(home, 'issues', String(ISSUE), 'validation', 'V1.md'), 'utf8');
    // The command it names and the output it produced: a transcript missing
    // either is not evidence that this ran.
    assert.ok(artefact.includes(command));
    assert.match(artefact, /validated/);
  });

  test('a red run is a fail, and the evidence is kept — it is the useful half', async () => {
    const run = await capture({ command: exits(3, { err: 'broken\n' }) });
    const result = await validation.attach({ issue: ISSUE, home, title: 'the spec passes', run });

    assert.equal(validation.statusOf(result.step), 'fail');
    assert.equal(result.step.exitCode, 3);
    assert.equal(result.step.evidence.kind, 'run');
  });

  test('there is no way to hand a step its status', () => {
    // Not a formality. The whole discipline is that the input does not exist,
    // so a signature that grew one would be a silent regression.
    const source = validation.attach.toString();
    assert.equal(/\bstatus\b/.test(source), false);
  });
});

describe('the outcome of the whole validation', () => {
  test('the worst step wins, and a failure outranks a gap', async () => {
    const green = await capture({ command: emits('ok\n') });
    await validation.attach({ issue: ISSUE, home, title: 'first', run: green });
    await validation.attach({ issue: ISSUE, home, title: 'second, undemonstrated' });

    assert.equal(validation.outcomeOf(await validation.read(ISSUE, { home })).outcome, 'unverified');

    const red = await capture({ command: exits(1) });
    await validation.attach({ issue: ISSUE, home, title: 'third', run: red });

    assert.equal(validation.outcomeOf(await validation.read(ISSUE, { home })).outcome, 'fail');
  });

  test('observations roll up into pass; only missing artefacts do not', async () => {
    const shot = join(repo, 'rollup.png');
    await writeFile(shot, 'bytes');
    await validation.attach({ issue: ISSUE, home, repoRoot: repo, title: 'looked right', evidence: shot, observed: '4.6:1' });

    const record = await validation.read(ISSUE, { home });
    assert.equal(validation.outcomeOf(record).outcome, 'pass');
    assert.equal(validation.outcomeOf(record).gaps.length, 0);
  });

  test('no steps at all is empty, which is not the same as passing', () => {
    assert.equal(validation.outcomeOf(null).outcome, 'empty');
    assert.equal(validation.outcomeOf({ steps: [] }).outcome, 'empty');
  });

  test('the gaps are named, because that is what has to reach the reviewer', async () => {
    await validation.attach({ issue: ISSUE, home, title: 'needs a real container engine' });
    const { gaps } = validation.outcomeOf(await validation.read(ISSUE, { home }));

    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].title, 'needs a real container engine');
  });
});

// A step shows more than one thing at a time: one screenshot of a list carries
// the new column, the sort order and the empty state. The record held exactly
// one R-ID, so the other two were described in prose and traced by nobody.
describe('the R-IDs a step demonstrates', () => {
  test('several of them, listed or written as one string', async () => {
    const first = await validation.attach({ issue: ISSUE, home, title: 'the list', requirements: ['R1', 'R2'] });
    const second = await validation.attach({ issue: ISSUE, home, title: 'the details', requirements: 'R2, R3' });

    assert.deepEqual(first.step.requirements, ['R1', 'R2']);
    assert.deepEqual(second.step.requirements, ['R2', 'R3']);
  });

  test('written however they arrive, and never twice', () => {
    assert.deepEqual(validation.requirementsOf('r1, R2 R2'), ['R1', 'R2']);
    assert.deepEqual(validation.requirementsOf(['R3', ' r4 ']), ['R3', 'R4']);
    assert.deepEqual(validation.requirementsOf(null), []);
    assert.deepEqual(validation.requirementsOf(true), [], 'a flag typed without a value is not an R-ID');
  });

  test('a record written when a step could hold one is read as the list it meant', async () => {
    await validation.attach({ issue: ISSUE, home, title: 'from an older version' });

    const file = join(home, 'issues', String(ISSUE), 'validation.json');
    const raw = JSON.parse(await readFile(file, 'utf8'));
    delete raw.steps[0].requirements;
    raw.steps[0].requirement = 'R7';
    await writeFile(file, JSON.stringify(raw, null, 2));

    const record = await validation.read(ISSUE, { home });
    assert.deepEqual(record.steps[0].requirements, ['R7']);

    // And the singular key does not survive the next write, so two fields never
    // end up answering the same question.
    await validation.attach({ issue: ISSUE, home, title: 'and one written now' });
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal('requirement' in saved.steps[0], false);
    assert.deepEqual(saved.steps[0].requirements, ['R7']);
  });

  test('the table names all of them', async () => {
    await validation.attach({ issue: ISSUE, home, title: 'the list', requirements: ['R1', 'R2'] });
    const rendered = await validation.render({ issue: ISSUE, home });

    assert.match(await readFile(rendered.path, 'utf8'), /\| R1, R2 \| the list/);
  });
});

// The live run this comes from: `validate launch` had the application up, the
// e2e spec could not start a second Electron instance — "An instance of Podman
// Desktop is already running" — and not one test executed. The same spec passed
// four times in a row once the window was closed. `finish` takes the worst
// status in the record, nothing could retire the step, and the issue moved only
// because somebody edited validation.json by hand.
describe('setting a step aside', () => {
  /** @returns {Promise<{red: string, green: string}>} */
  async function twoRuns() {
    const red = await validation.attach({
      issue: ISSUE,
      home,
      title: 'e2e: the volume list',
      requirements: ['R1', 'R2'],
      run: await capture({ command: exits(1) }),
    });
    const green = await validation.attach({
      issue: ISSUE,
      home,
      title: 'e2e: the volume list, with nothing holding the lock',
      requirements: ['R1'],
      run: await capture({ command: emits('ok\n') }),
    });

    return { red: red.step.id, green: green.step.id };
  }

  test('the outcome stops counting it, and the record still holds it', async () => {
    const { red, green } = await twoRuns();
    assert.equal(validation.outcomeOf(await validation.read(ISSUE, { home })).outcome, 'fail');

    const result = await validation.supersede({
      issue: ISSUE,
      home,
      step: red,
      by: green,
      reason: 'the application launched for exploration held the Electron single-instance lock; no test executed',
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.step.superseded.by, green);

    const record = await validation.read(ISSUE, { home });
    assert.equal(validation.outcomeOf(record).outcome, 'pass');
    assert.equal(record.steps.length, 2, 'nothing is deleted');
    assert.equal(validation.statusOf(record.steps[0]), 'fail', 'the step it was is the step it stays');
  });

  test('validation.md says which step replaced it and why', async () => {
    const { red, green } = await twoRuns();
    await validation.supersede({ issue: ISSUE, home, step: red, by: green, reason: 'the single-instance lock, not the change' });

    const document = await readFile((await validation.render({ issue: ISSUE, home })).path, 'utf8');

    assert.match(document, /## Set aside/);
    assert.match(document, new RegExp(`\\*\\*${red}\\*\\*.*→ \\*\\*${green}\\*\\*`));
    assert.match(document, /the single-instance lock, not the change/);
    assert.match(document, new RegExp(`fail, set aside for ${green}`), 'the steps table keeps the status it earned');
  });

  test('and the journal keeps the reason too', async () => {
    const { red, green } = await twoRuns();
    await validation.supersede({ issue: ISSUE, home, step: red, by: green, reason: 'the port was in use' });

    const entry = (await readJournal({ issue: ISSUE }, { home })).find((line) => line.event === 'validation-superseded');
    assert.ok(entry, 'a supersession that leaves no trace is an edit');
    assert.match(entry.detail, /the port was in use/);
  });

  // The whole risk of this command: it must not become a way of typing PASS.
  test('a step that showed nothing cannot set another one aside', async () => {
    const { red } = await twoRuns();
    const empty = await validation.attach({ issue: ISSUE, home, title: 'nothing attached' });

    const result = await validation.supersede({ issue: ISSUE, home, step: red, by: empty.step.id, reason: 'because' });

    assert.equal(result.ok, false);
    assert.match(result.error, /unverified/);
  });

  test('a reason is required, and it is a sentence a person writes', async () => {
    const { red, green } = await twoRuns();
    const result = await validation.supersede({ issue: ISSUE, home, step: red, by: green, reason: '  ' });

    assert.equal(result.ok, false);
    assert.match(result.error, /reason is required/);
  });

  test('a step that passed has nothing to set aside', async () => {
    const { red, green } = await twoRuns();
    const result = await validation.supersede({ issue: ISSUE, home, step: green, by: red, reason: 'no' });

    assert.equal(result.ok, false);
    assert.match(result.error, /passed/);
  });

  test('twice is refused, and so is a step that does not exist', async () => {
    const { red, green } = await twoRuns();
    await validation.supersede({ issue: ISSUE, home, step: red, by: green, reason: 'the lock' });

    const again = await validation.supersede({ issue: ISSUE, home, step: red, by: green, reason: 'the lock again' });
    assert.equal(again.ok, false);
    assert.match(again.error, new RegExp(`already superseded by ${green}`));

    const absent = await validation.supersede({ issue: ISSUE, home, step: 'V99', by: green, reason: 'the lock' });
    assert.equal(absent.ok, false);
    assert.match(absent.error, /V99 is not a step/);
  });

  // A failure set aside for a pass that was on record before it happened lets
  // a step that failed after a fix count as shown by the code before the fix.
  // What replaces a step is its re-run, which comes after it.
  test('a step is set aside only for a later one: a pass already on record did not stop it failing', async () => {
    const earlier = await validation.attach({ issue: ISSUE, home, title: 'e2e: the volume list', run: await capture({ command: emits('ok\n') }) });
    const red = await validation.attach({ issue: ISSUE, home, title: 'e2e: the volume list, after the fix', run: await capture({ command: exits(1) }) });

    const refused = await validation.supersede({ issue: ISSUE, home, step: red.step.id, by: earlier.step.id, reason: 'it passed before' });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /V1 was attached before V2/);
    assert.equal((await validation.read(ISSUE, { home })).steps[1].superseded, null, 'nothing was set aside');

    const rerun = await validation.attach({ issue: ISSUE, home, title: 'e2e: the volume list, run again', run: await capture({ command: emits('ok\n') }) });
    const accepted = await validation.supersede({ issue: ISSUE, home, step: red.step.id, by: rerun.step.id, reason: 'the port was in use' });
    assert.equal(accepted.ok, true, accepted.error);
  });

  // The one thing this can lose, and it is said at the moment it happens.
  test('an R-ID that only the set-aside step carried is named, and stops counting as covered', async () => {
    const { red, green } = await twoRuns();
    const result = await validation.supersede({ issue: ISSUE, home, step: red, by: green, reason: 'the lock' });

    assert.match(result.note, /R2/);

    const waiting = await validation.steps({ issue: ISSUE, home });
    assert.deepEqual(waiting.covered, ['R1']);
  });

  test('finish moves an issue whose only failure was set aside', async () => {
    await approvablePlan(ISSUE, { home });
    await transition(ISSUE, 'triaged', { home });
    await transition(ISSUE, 'planned', { home });
    await transition(ISSUE, 'plan-approved', { home });
    await auditReviewed(ISSUE, { home });
    await transition(ISSUE, 'implemented', { home });

    const { red, green } = await twoRuns();
    assert.equal((await validation.finish({ issue: ISSUE, home })).ok, false, 'the red step blocks it first');

    await validation.supersede({ issue: ISSUE, home, step: red, by: green, reason: 'the single-instance lock' });

    const finished = await validation.finish({ issue: ISSUE, home });
    assert.equal(finished.ok, true, finished.error);
    assert.equal(finished.outcome, 'pass');
    assert.equal(finished.moved, true);
  });
});

describe('ids and the journal', () => {
  test('steps are numbered once and do not restart', async () => {
    const first = await validation.attach({ issue: ISSUE, home, title: 'one' });
    const second = await validation.attach({ issue: ISSUE, home, title: 'two' });

    assert.equal(first.step.id, 'V1');
    assert.equal(second.step.id, 'V2');
  });

  test('every attachment is journaled with the status it earned', async () => {
    await validation.attach({ issue: ISSUE, home, title: 'undemonstrated' });
    const entries = await readJournal({ issue: ISSUE }, { home });

    const step = entries.find((entry) => entry.event === 'validation-step');
    assert.ok(step);
    assert.match(step.detail, /V1 unverified/);
  });
});

describe('the e2e candidate', () => {
  test('codifying records the spec and its digest', async () => {
    const spec = await writeSpec('one.spec.ts', 'test("a", () => {});\n');
    const result = await validation.codify({ issue: ISSUE, home, repoRoot: repo, spec });

    assert.equal(result.ok, true);
    assert.equal(result.record.e2e.spec, spec);
    assert.match(result.record.e2e.digest, /^sha256:/);
  });

  test('a spec that is not in the repository is refused', async () => {
    const result = await validation.codify({ issue: ISSUE, home, repoRoot: repo, spec: 'tests/playwright/src/specs/absent.spec.ts' });

    assert.equal(result.ok, false);
    assert.match(result.error, /no such file/);
  });

  test('three green runs in a row are counted; a red one in the middle resets the count', async () => {
    const spec = await writeSpec('series.spec.ts', 'test("b", () => {});\n');
    await validation.codify({ issue: ISSUE, home, repoRoot: repo, spec });

    for (const index of [1, 2]) {
      await validation.recordRun({ issue: ISSUE, home, index, run: await capture({ command: emits('pass\n') }) });
    }
    let record = await validation.read(ISSUE, { home });
    assert.equal(record.e2e.consecutive, 2);

    await validation.recordRun({ issue: ISSUE, home, index: 3, run: await capture({ command: exits(1) }) });
    record = await validation.read(ISSUE, { home });
    assert.equal(record.e2e.consecutive, 0);
    assert.equal(record.e2e.runs.length, 3);

    await validation.recordRun({ issue: ISSUE, home, index: 4, run: await capture({ command: emits('pass\n') }) });
    record = await validation.read(ISSUE, { home });
    assert.equal(record.e2e.consecutive, 1);
  });

  test('runs cannot be recorded before a candidate exists', async () => {
    const result = await validation.recordRun({ issue: ISSUE, home, index: 1, run: await capture({ command: emits('pass\n') }) });

    assert.equal(result.ok, false);
    assert.match(result.error, /codify/);
  });

  test('editing the spec after the runs makes the series stale, and the reason says so', async () => {
    const spec = await writeSpec('stale.spec.ts', 'test("c", () => {});\n');
    await validation.codify({ issue: ISSUE, home, repoRoot: repo, spec });
    await validation.recordRun({ issue: ISSUE, home, index: 1, run: await capture({ command: emits('pass\n') }) });

    assert.equal((await validation.seriesFreshness({ issue: ISSUE, home, repoRoot: repo })).fresh, true);

    await writeFile(join(repo, spec), 'test("c", () => { expect(1).toBe(2); });\n');
    const stale = await validation.seriesFreshness({ issue: ISSUE, home, repoRoot: repo });

    assert.equal(stale.fresh, false);
    assert.match(stale.reason, /changed after the runs/);
  });

  test('re-codifying a changed spec drops the runs recorded against the old one', async () => {
    const spec = await writeSpec('recodify.spec.ts', 'test("d", () => {});\n');
    await validation.codify({ issue: ISSUE, home, repoRoot: repo, spec });
    await validation.recordRun({ issue: ISSUE, home, index: 1, run: await capture({ command: emits('pass\n') }) });

    await writeFile(join(repo, spec), 'test("d", () => { /* changed */ });\n');
    const again = await validation.codify({ issue: ISSUE, home, repoRoot: repo, spec });

    assert.equal(again.record.e2e.runs.length, 0);
    assert.equal(again.record.e2e.consecutive, 0);
  });
});

describe('rendering', () => {
  test('validation.md carries the derived status and names the gaps', async () => {
    const run = await capture({ command: emits('ok\n') });
    await validation.attach({ issue: ISSUE, home, title: 'the spec passes', requirements: 'R1', run });
    await validation.attach({ issue: ISSUE, home, title: 'needs a real container engine' });

    const rendered = await validation.render({ issue: ISSUE, home });
    assert.equal(rendered.ok, true);
    assert.equal(rendered.outcome, 'unverified');

    const document = await readFile(rendered.path, 'utf8');
    assert.match(document, /Outcome: unverified/);
    assert.match(document, /\| R1 \| the spec passes/);
    assert.match(document, /needs a real container engine/);
    // No placeholder survives: render.js throws on one, so this asserts the
    // value map covers the template rather than that the file looks right.
    assert.equal(/\{\{/.test(document), false);
  });

  test('rendering an issue with no record is an answer, not a crash', async () => {
    const result = await validation.render({ issue: 999_999, home });
    assert.equal(result.ok, false);
  });
});

describe('what is waiting to be validated', () => {
  test('the requirements and the plan\'s e2e decision come back together', async () => {
    const issue = 8802;
    await transition(issue, 'triaged', { home });
    await state.allocateRequirement(issue, { home });
    await state.allocateRequirement(issue, { home });

    await mkdir(join(home, 'issues', String(issue)), { recursive: true });
    await writeFile(
      join(home, 'issues', String(issue), 'plan.md'),
      [
        '# PLAN: DESKTOP-8802',
        '',
        '- Requirements: R1, R2',
        '- e2e coverage: required — the dialog is the whole bug',
        '',
        '## Tasks',
        '',
        '### T1: stop the dialog',
        '- Satisfies: R1',
        '- Owns: packages/main/src/dialog.ts',
        '- Done when: `pnpm test:main -- dialog.spec.ts`',
        '',
      ].join('\n'),
    );

    const waiting = await validation.steps({ issue, home });

    assert.deepEqual(waiting.requirements, ['R1', 'R2']);
    assert.match(waiting.e2eCoverage, /^required/);
    assert.equal(waiting.tasks[0].command, 'pnpm test:main -- dialog.spec.ts');
    assert.deepEqual(waiting.covered, []);
  });

  test('a quickfix with no plan is answered, not refused — tracing goes by issue number there', async () => {
    const issue = 8803;
    await transition(issue, 'triaged', { home });

    const waiting = await validation.steps({ issue, home });

    assert.equal(waiting.e2eCoverage, null);
    assert.deepEqual(waiting.tasks, []);
  });
});

describe('running the codified test', () => {
  test('the e2e script is resolved from the repository, never hardcoded', async () => {
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': 'playwright test' } }));

    const resolved = await validation.specCommand({ repoRoot: repo, config: {}, spec: 'tests/a.spec.ts' });

    assert.equal(resolved.script, 'test:e2e:run');
    assert.equal(resolved.command, 'pnpm run test:e2e:run tests/a.spec.ts');
  });

  // podman-desktop's `test:e2e:run` already ends in a path. Appending our spec
  // gave Playwright two positional filters, so all forty-four specs ran and
  // were reported as this one — found when a three-second spec was still going
  // after ten minutes.
  test('a script that carries its own path is refused, not widened', async () => {
    await writeFile(
      join(repo, 'package.json'),
      JSON.stringify({
        scripts: { 'test:e2e:run': "xvfb-maybe -- npx playwright test tests/playwright/src/specs/ --grep-invert @k8s" },
      }),
    );

    const resolved = await validation.specCommand({ repoRoot: repo, config: {}, spec: 'tests/a.spec.ts' });

    assert.equal(resolved.command, null);
    assert.match(resolved.error, /widens the run instead of narrowing it/);
    assert.match(resolved.error, /preflight\.scripts\.e2e_spec/);
  });

  test('a repository that drives Playwright gets the runner, and only the spec', async () => {
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': 'echo suite' } }));
    await writeFile(join(repo, 'playwright.config.ts'), 'export default {};\n');

    try {
      const resolved = await validation.specCommand({ repoRoot: repo, config: {}, spec: 'tests/a.spec.ts' });

      assert.equal(resolved.command, 'pnpm exec playwright test tests/a.spec.ts');
      assert.equal(resolved.runner, 'playwright');
    } finally {
      await rm(join(repo, 'playwright.config.ts'), { force: true });
    }
  });

  test('a configured single-spec command wins over anything inferred', async () => {
    const resolved = await validation.specCommand({
      repoRoot: repo,
      config: { preflight: { scripts: { e2e_spec: 'make e2e SPEC={spec}' } } },
      spec: 'tests/a.spec.ts',
    });

    assert.equal(resolved.command, 'make e2e SPEC=tests/a.spec.ts');
  });

  test('a repository with no e2e script refuses rather than reporting green on nothing', async () => {
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));

    const resolved = await validation.specCommand({ repoRoot: repo, config: {}, spec: 'tests/a.spec.ts' });

    assert.equal(resolved.command, null);
    assert.match(resolved.error, /must not report green/);
  });

  test('the run becomes the step\'s evidence and counts towards the series at once', async () => {
    const spec = await writeSpec('run.spec.ts', 'test("e", () => {});\n');
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': 'true' } }));

    const result = await validation.runSpec({ issue: ISSUE, home, repoRoot: repo, spec, requirements: 'R1', config: CONFIG });

    assert.equal(result.ok, true, result.error);
    assert.equal(validation.statusOf(result.step), 'pass');
    assert.deepEqual(result.step.requirements, ['R1']);

    const record = await validation.read(ISSUE, { home });
    assert.equal(record.e2e.consecutive, 1);
    // One execution, one artefact, counted once in both places.
    assert.equal(record.e2e.runs[0].evidence, result.step.evidence.path);
  });

  test('a failing spec produces a failed step rather than an absent one', async () => {
    const spec = await writeSpec('red.spec.ts', 'test("f", () => {});\n');
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': 'false' } }));

    const result = await validation.runSpec({ issue: ISSUE, home, repoRoot: repo, spec, config: CONFIG });

    assert.equal(result.ok, true);
    assert.equal(validation.statusOf(result.step), 'fail');
    assert.equal((await validation.read(ISSUE, { home })).e2e.consecutive, 0);
  });
});

describe('stability', () => {
  test('three green runs in a row make a series, with three artefacts and not one summary', async () => {
    const issue = 8807;
    const spec = await writeSpec('stable.spec.ts', 'test("g", () => {});\n');
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': 'true' } }));
    await validation.codify({ issue, home, repoRoot: repo, spec });

    const result = await validation.stability({ issue, home, repoRoot: repo, runs: 3, config: CONFIG });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.consecutive, 3);
    assert.equal(result.performed, 3);

    for (const index of [1, 2, 3]) {
      const artefact = await readFile(join(home, 'issues', String(issue), 'validation', `e2e-${index}.md`), 'utf8');
      assert.match(artefact, /## Output/);
    }
  });

  test('the first red run ends the series instead of spending minutes to confirm it', async () => {
    const issue = 8808;
    const spec = await writeSpec('flaky.spec.ts', 'test("h", () => {});\n');
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': 'false' } }));
    await validation.codify({ issue, home, repoRoot: repo, spec });

    const result = await validation.stability({ issue, home, repoRoot: repo, runs: 3, config: CONFIG });

    assert.equal(result.ok, false);
    assert.equal(result.performed, 1);
    assert.equal(result.consecutive, 0);
    assert.match(result.error, /flaky test is not a stable one/);
  });

  test('a series cannot be run before a candidate exists', async () => {
    const result = await validation.stability({ issue: 999_996, home, repoRoot: repo, runs: 3, config: CONFIG });

    assert.equal(result.ok, false);
    assert.match(result.error, /codify/);
  });

  test('a spec edited since the last series is re-digested, so the runs describe what is on disk', async () => {
    const issue = 8809;
    const spec = await writeSpec('edited.spec.ts', 'test("i", () => {});\n');
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': 'true' } }));
    await validation.codify({ issue, home, repoRoot: repo, spec });
    await validation.stability({ issue, home, repoRoot: repo, runs: 1, config: CONFIG });

    await writeFile(join(repo, spec), 'test("i", () => { /* now different */ });\n');
    const again = await validation.stability({ issue, home, repoRoot: repo, runs: 2, config: CONFIG });

    assert.equal(again.ok, true, again.error);
    assert.equal(again.consecutive, 2, 'the run recorded against the old contents does not count towards the new series');
    assert.equal((await validation.seriesFreshness({ issue, home, repoRoot: repo })).fresh, true);
  });

  test('a spec deleted since it was codified is refused', async () => {
    const issue = 8810;
    const spec = await writeSpec('vanishing.spec.ts', 'test("j", () => {});\n');
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': 'true' } }));
    await validation.codify({ issue, home, repoRoot: repo, spec });
    await rm(join(repo, spec));

    const result = await validation.stability({ issue, home, repoRoot: repo, runs: 3, config: CONFIG });

    assert.equal(result.ok, false);
    assert.match(result.error, /no longer in the repository/);
  });

  // The failure this check exists to stop, which an exit code cannot see. Every
  // machine spec in this repository opens with
  // `test.skip(process.env.TEST_PODMAN_MACHINE !== 'true')`; run without it the
  // suite skips its whole body and exits 0, and three of those satisfied the
  // blocking e2e-stability gate on evidence of nothing.
  test('a run that skipped everything is not a green run', async () => {
    const issue = 8811;
    const spec = await writeSpec('gated.spec.ts', 'test.skip("k", () => {});\n');
    await writeFile(
      join(repo, 'package.json'),
      // The count is computed rather than written, so the summary this asserts
      // on can only have come from the run — npm echoes the script line, and a
      // literal "15 skipped" there would be matched as well as produced.
      JSON.stringify({ scripts: { 'test:e2e:run': 'node -e "console.log((5*3)+String.fromCharCode(32)+\'skipped\')"' } }),
    );
    await validation.codify({ issue, home, repoRoot: repo, spec });

    const result = await validation.stability({ issue, home, repoRoot: repo, runs: 3, config: CONFIG });

    assert.equal(result.ok, false);
    assert.equal(result.performed, 1, 'the series stops on the first one rather than repeating an empty suite');
    assert.equal(result.consecutive, 0);
    assert.match(result.error, /no test executed \(15 skipped\)/);
    assert.match(result.error, /gated on something this environment does not satisfy/);

    // The run still happened and its capture is on disk. What it is not is a pass.
    const artefact = await readFile(join(home, 'issues', String(issue), 'validation', 'e2e-1.md'), 'utf8');
    assert.match(artefact, /## Output/);
  });

  test('a run whose reporter says nothing recognizable is left alone', async () => {
    const issue = 8812;
    const spec = await writeSpec('quiet.spec.ts', 'test("l", () => {});\n');
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': 'true' } }));
    await validation.codify({ issue, home, repoRoot: repo, spec });

    const result = await validation.stability({ issue, home, repoRoot: repo, runs: 2, config: CONFIG });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.consecutive, 2, 'no summary means no claim, not a refusal');
  });
});

describe('outcomes', () => {
  test('reads what a run reported, and separates executed from skipped', () => {
    assert.deepEqual(validation.outcomes('\n  12 passed (3.1m)\n'), { executed: 12, skipped: 0 });
    assert.deepEqual(validation.outcomes('\n  15 skipped\n'), { executed: 0, skipped: 15 });
    assert.deepEqual(validation.outcomes('  2 flaky\n  1 skipped\n  9 passed (1m)\n'), { executed: 11, skipped: 1 });
  });

  test('output with no summary at all is null, not zero', () => {
    assert.equal(validation.outcomes(''), null);
    assert.equal(validation.outcomes('Everything is fine.'), null);
  });
});

describe('finishing', () => {
  test('a passing validation moves the issue and writes the document', async () => {
    const issue = 8804;
    await approvablePlan(issue, { home });
    await transition(issue, 'triaged', { home });
    await transition(issue, 'planned', { home });
    await transition(issue, 'plan-approved', { home });
    await auditReviewed(issue, { home });
    await transition(issue, 'implemented', { home });

    await validation.attach({ issue, home, title: 'the spec passes', run: await capture({ command: emits('ok\n') }) });
    const result = await validation.finish({ issue, home });

    assert.equal(result.ok, true);
    assert.equal(result.outcome, 'pass');
    assert.equal(result.moved, true);
    assert.equal((await state.read(issue, { home })).state, 'validated');
  });

  test('unverified still moves the issue — the gap is carried, not used as a wall', async () => {
    const issue = 8805;
    await approvablePlan(issue, { home });
    await transition(issue, 'triaged', { home });
    await transition(issue, 'planned', { home });
    await transition(issue, 'plan-approved', { home });
    await auditReviewed(issue, { home });
    await transition(issue, 'implemented', { home });

    await validation.attach({ issue, home, title: 'needs a real container engine' });
    const result = await validation.finish({ issue, home });

    assert.equal(result.ok, true);
    assert.equal(result.outcome, 'unverified');
    assert.equal(result.moved, true);
    assert.equal(result.gaps.length, 1);
    assert.equal((await state.read(issue, { home })).state, 'validated');
  });

  test('a failed step does not move the issue', async () => {
    const issue = 8806;
    await approvablePlan(issue, { home });
    await transition(issue, 'triaged', { home });
    await transition(issue, 'planned', { home });
    await transition(issue, 'plan-approved', { home });
    await auditReviewed(issue, { home });
    await transition(issue, 'implemented', { home });

    await validation.attach({ issue, home, title: 'the spec passes', run: await capture({ command: exits(2) }) });
    const result = await validation.finish({ issue, home });

    assert.equal(result.ok, false);
    assert.equal(result.outcome, 'fail');
    assert.equal((await state.read(issue, { home })).state, 'implemented');
    assert.ok(result.path, 'the document is written anyway: the red run is the useful half');
  });

  test('finishing with nothing recorded is refused', async () => {
    const result = await validation.finish({ issue: 999_997, home });

    assert.equal(result.ok, false);
    assert.match(result.error, /nothing validated/);
  });
});

// A validation stands for the tree it ran on. A round of fixes after it — an
// amendment's tasks, an audit finding fixed in /pd:exec — changed the code
// while the issue stayed `validated`, and nothing asked for the application to
// be driven again: on one issue, more than a dozen amendments and dozens of
// tasks ran after its validation, and the code that shipped was never
// validated. So each finish keeps the commit the branch stood on and its tree,
// `pdkit next` reads it, and `audited` is refused on another tree.
describe('the tree a validation stands for', () => {
  const HEAD = 'a'.repeat(40);
  const TREE = 'b'.repeat(40);
  const LATER = 'c'.repeat(40);
  const LATER_TREE = 'd'.repeat(40);
  const BRANCH = 'DESKTOP-8807/short-description';

  test('a finish keeps the commit, its tree and the branch it ran on', async () => {
    const issue = 8807;
    await atImplemented(issue);
    await validation.attach({ issue, home, title: 'the spec passes', run: await capture({ command: emits('ok\n') }) });

    const result = await validation.finish({ issue, home, head: HEAD, tree: TREE, branch: BRANCH });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.moved, true);

    const latest = await validation.latestFinish(issue, { home });
    assert.deepEqual(
      { outcome: latest?.outcome, head: latest?.head, tree: latest?.tree, branch: latest?.branch, failed: latest?.failed, attached: latest?.attached },
      { outcome: 'pass', head: HEAD, tree: TREE, branch: BRANCH, failed: [], attached: ['V1'] },
    );
    assert.equal(result.finish?.tree, TREE, 'what was recorded comes back to the caller');

    const document = await readFile(join(home, 'issues', String(issue), 'validation.md'), 'utf8');
    assert.match(document, new RegExp(`^- Ran on: tree ${TREE.slice(0, 12)} at ${HEAD.slice(0, 12)} on ${BRANCH}, `, 'm'));
  });

  test('from validated a finish records the run on the tree it ran on and moves nothing: validated to validated is no edge', async () => {
    const issue = 8808;
    await atImplemented(issue);
    await validation.attach({ issue, home, title: 'the spec passes', run: await capture({ command: emits('ok\n') }) });
    assert.ok((await validation.finish({ issue, home, head: HEAD, tree: TREE, branch: BRANCH })).ok);
    const before = (await readJournal({ issue, event: 'validated' }, { home })).length;

    await validation.attach({ issue, home, title: 'the spec passes, on the fixed tree', run: await capture({ command: emits('ok\n') }), head: LATER, tree: LATER_TREE });
    const again = await validation.finish({ issue, home, head: LATER, tree: LATER_TREE, branch: BRANCH });

    assert.equal(again.ok, true, again.error);
    assert.equal(again.moved, false);
    assert.equal(again.note, undefined, 'not a refused move: there was none to make');
    assert.equal((await state.read(issue, { home })).state, 'validated');
    assert.equal((await readJournal({ issue, event: 'validated' }, { home })).length, before, 'no transition was journaled');

    const record = await validation.read(issue, { home });
    assert.deepEqual(
      record?.finishes.map((entry) => [entry.tree, entry.attached]),
      [
        [TREE, ['V1']],
        [LATER_TREE, ['V2']],
      ],
    );
    const journaled = await readJournal({ issue, event: 'validation-finished' }, { home });
    assert.equal(journaled.length, 2);
    assert.match(journaled.at(-1)?.detail ?? '', new RegExp(`^pass on tree ${LATER_TREE.slice(0, 8)} at ${LATER.slice(0, 8)} \\(${BRANCH}\\)`));
  });

  test('a failed run is recorded too, with the steps that failed, and the issue stays where it is', async () => {
    const issue = 8809;
    await atImplemented(issue);
    await validation.attach({ issue, home, title: 'the spec passes', run: await capture({ command: emits('ok\n') }) });
    assert.ok((await validation.finish({ issue, home, head: HEAD, tree: TREE, branch: BRANCH })).ok);

    await validation.attach({ issue, home, title: 'the dialog does not reappear', run: await capture({ command: exits(1) }) });
    const failed = await validation.finish({ issue, home, head: HEAD, tree: TREE, branch: BRANCH });

    assert.equal(failed.ok, false);
    assert.equal(failed.outcome, 'fail');
    assert.equal((await state.read(issue, { home })).state, 'validated');
    const latest = await validation.latestFinish(issue, { home });
    assert.equal(latest?.outcome, 'fail');
    assert.deepEqual(latest?.failed, ['V2']);
  });

  test('nothing to finish records no finish, and a record written before finishes were kept has none', async () => {
    const issue = 8810;
    assert.equal(await validation.latestFinish(issue, { home }), null);

    const dir = join(home, 'issues', String(issue));
    await mkdir(dir, { recursive: true });
    const older = { issue, updatedAt: '2026-11-24T09:00:00.000Z', steps: [], e2e: { spec: null, digest: null, runs: [], consecutive: 0 }, app: null, launches: 1 };
    await writeFile(join(dir, 'validation.json'), `${JSON.stringify(older)}\n`);
    assert.equal(await validation.latestFinish(issue, { home }), null);

    assert.equal((await validation.finish({ issue, home, head: HEAD, tree: TREE, branch: BRANCH })).outcome, 'empty');
    assert.deepEqual((await validation.read(issue, { home }))?.finishes, []);
  });
});

// A bare finish passed. Run again from `validated` with nothing driven or run,
// `finish` recorded the tree the branch had moved to, and the move to
// `audited` then took that finish for a validation of the code: the skill
// asked for the codified e2e and its stability again, and nothing held it. So
// each run and step keeps the tree it was measured on, and a finish asks for
// what ran on its own tree: the codified e2e, a `validate run` and its series;
// with no spec, from `validated`, a step with an artefact. The rest is carried
// over and listed with the tree it was measured on.
describe('what a finish stands on', () => {
  const HEAD = '1'.repeat(40);
  const TREE = '2'.repeat(40);
  const LATER = '3'.repeat(40);
  const LATER_TREE = '4'.repeat(40);
  const ON = { head: HEAD, tree: TREE };
  const ON_LATER = { head: LATER, tree: LATER_TREE };

  /** A spec in the fixture repository, codified, and a script that runs it green — or red. */
  async function codified(issue, name, options = {}) {
    const spec = await writeSpec(name, `test("${name}", () => {});\n`);
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:run': options.red ? 'false' : 'true' } }));
    const result = await validation.codify({ issue, home, repoRoot: repo, spec });
    assert.ok(result.ok, result.error);
    return spec;
  }

  /** `pdkit validate run`, then the series, on one tree. */
  async function e2eOn(issue, standing, options = {}) {
    if (options.run !== false) {
      const ran = await validation.runSpec({ issue, home, repoRoot: repo, config: CONFIG, ...standing });
      assert.ok(ran.ok, ran.error);
    }
    const runs = options.series ?? 3;
    if (runs > 0) {
      const series = await validation.stability({ issue, home, repoRoot: repo, config: CONFIG, runs, ...standing });
      assert.ok(series.ok, series.error);
    }
  }

  /** A screenshot with what it shows, attached on a tree. */
  async function observedOn(issue, title, standing) {
    const shot = join(repo, `${issue}-${title.length}.png`);
    await writeFile(shot, title);
    const attached = await validation.attach({ issue, home, repoRoot: repo, title, evidence: shot, observed: `${title}, as expected`, ...standing });
    assert.ok(attached.ok, attached.error);
    return attached.step;
  }

  test('a step keeps the commit and the tree it was attached on; one attached where none was read keeps neither', async () => {
    const kept = await validation.attach({ issue: ISSUE, home, title: 'the list', run: await capture({ command: emits('ok\n') }), ...ON });
    assert.deepEqual([kept.step?.head, kept.step?.tree], [HEAD, TREE]);

    const unread = await validation.attach({ issue: ISSUE, home, title: 'described, nowhere in particular' });
    assert.deepEqual([unread.step?.head, unread.step?.tree], [null, null]);
  });

  test('each run of the codified test keeps the tree it ran on: validate run, and every run of the series', async () => {
    const issue = 8820;
    await codified(issue, 'kept.spec.ts');

    const ran = await validation.runSpec({ issue, home, repoRoot: repo, config: CONFIG, ...ON });
    assert.ok(ran.ok, ran.error);
    assert.deepEqual([ran.step?.head, ran.step?.tree], [HEAD, TREE]);
    assert.ok((await validation.stability({ issue, home, repoRoot: repo, config: CONFIG, runs: 2, ...ON_LATER })).ok);

    const runs = (await validation.read(issue, { home }))?.e2e.runs ?? [];
    assert.deepEqual(
      runs.map((run) => [run.head, run.tree]),
      [
        [HEAD, TREE],
        [LATER, LATER_TREE],
        [LATER, LATER_TREE],
      ],
    );
  });

  test('from implemented, the codified e2e has to have run green on the tree the finish records: runs before the last commit are not on it', async () => {
    const issue = 8821;
    await atImplemented(issue);
    await codified(issue, 'committed.spec.ts');
    // Run while the spec was still uncommitted: the commit after it is the tree the finish records.
    await e2eOn(issue, ON);

    const refused = await validation.finish({ issue, home, stabilityRuns: 3, ...ON_LATER });
    assert.equal(refused.ok, false);
    assert.equal(refused.moved, false);
    assert.match(refused.error, new RegExp(`tree ${LATER_TREE.slice(0, 8)} at ${LATER.slice(0, 8)}`));
    assert.match(refused.error, /tests\/playwright\/src\/specs\/committed\.spec\.ts/);
    assert.match(refused.error, /pdkit validate run --issue 8821/);
    assert.match(refused.error, /pdkit e2e stability --issue 8821/);
    assert.deepEqual((await validation.read(issue, { home }))?.finishes, [], 'a refused finish keeps nothing');
    assert.equal((await state.read(issue, { home })).state, 'implemented');

    await e2eOn(issue, ON_LATER);
    const finished = await validation.finish({ issue, home, stabilityRuns: 3, ...ON_LATER });
    assert.equal(finished.ok, true, finished.error);
    assert.equal(finished.moved, true);
  });

  test('the run PASS rests on and its series are each asked for, and the refusal names only what is missing', async () => {
    const runOnly = 8822;
    await atImplemented(runOnly);
    await codified(runOnly, 'run-only.spec.ts');
    await e2eOn(runOnly, ON, { series: 0 });

    const noSeries = await validation.finish({ issue: runOnly, home, stabilityRuns: 3, ...ON });
    assert.equal(noSeries.ok, false);
    assert.match(noSeries.error, /1 of 3 green in a row/);
    assert.match(noSeries.error, /pdkit e2e stability --issue 8822/);
    assert.doesNotMatch(noSeries.error, /pdkit validate run --issue/);

    const seriesOnly = 8823;
    await atImplemented(seriesOnly);
    await observedOn(seriesOnly, 'the empty state', ON);
    await codified(seriesOnly, 'series-only.spec.ts');
    await e2eOn(seriesOnly, ON, { run: false });

    const noRun = await validation.finish({ issue: seriesOnly, home, stabilityRuns: 3, ...ON });
    assert.equal(noRun.ok, false);
    assert.match(noRun.error, /pdkit validate run --issue 8823/);
    assert.doesNotMatch(noRun.error, /pdkit e2e stability --issue/);

    await e2eOn(seriesOnly, ON, { series: 0 });
    const finished = await validation.finish({ issue: seriesOnly, home, stabilityRuns: 3, ...ON });
    assert.equal(finished.ok, true, finished.error);
  });

  test('from validated, a finish on a tree nothing ran on is refused, naming what to run, and keeps nothing', async () => {
    const issue = 8824;
    await atImplemented(issue);
    await codified(issue, 'again.spec.ts');
    await e2eOn(issue, ON);
    assert.equal((await validation.finish({ issue, home, stabilityRuns: 3, ...ON })).moved, true);

    const bare = await validation.finish({ issue, home, stabilityRuns: 3, ...ON_LATER });
    assert.equal(bare.ok, false);
    assert.equal(bare.outcome, 'pass', 'what was on record passed; what is missing is a run on this tree');
    assert.match(bare.error, /pdkit validate run --issue 8824/);
    assert.match(bare.error, /pdkit e2e stability --issue 8824/);
    assert.equal((await validation.latestFinish(issue, { home }))?.tree, TREE, 'the finish on record is still the one on the tree it ran on');
    assert.equal((await readJournal({ issue, event: 'validation-finished' }, { home })).length, 1);

    await e2eOn(issue, ON_LATER);
    const again = await validation.finish({ issue, home, stabilityRuns: 3, ...ON_LATER });
    assert.equal(again.ok, true, again.error);
    assert.equal(again.revalidated, true);
    assert.equal((await validation.latestFinish(issue, { home }))?.tree, LATER_TREE);
  });

  test('steps measured on an older tree are carried over, and validation.md lists each with the tree it was measured on', async () => {
    const issue = 8825;
    await atImplemented(issue);
    await observedOn(issue, 'the empty state', ON);
    await codified(issue, 'carried.spec.ts');
    await e2eOn(issue, ON);
    assert.equal((await validation.finish({ issue, home, stabilityRuns: 3, ...ON })).ok, true);

    await e2eOn(issue, ON_LATER);
    const again = await validation.finish({ issue, home, stabilityRuns: 3, ...ON_LATER });
    assert.equal(again.ok, true, again.error);
    assert.deepEqual(again.finish?.carried, [
      { id: 'V1', head: HEAD, tree: TREE },
      { id: 'V2', head: HEAD, tree: TREE },
    ]);

    const document = await readFile(join(home, 'issues', String(issue), 'validation.md'), 'utf8');
    const carried = document.split('## Carried over')[1]?.split('\n## ')[0] ?? '';
    assert.match(carried, new RegExp(`- \\*\\*V1\\*\\* the empty state \\(observed\\) — measured on tree ${TREE.slice(0, 12)} at ${HEAD.slice(0, 12)}`));
    assert.match(carried, /- \*\*V2\*\* e2e: tests\/playwright\/src\/specs\/carried\.spec\.ts \(pass\)/);
    assert.doesNotMatch(carried, /\*\*V3\*\*/, 'the run on the tree the finish ran on is not carried over');
    assert.match(document, /carried over: V1, V2/);
    assert.match(document, new RegExp(`exit 0 — \`validation/e2e-[0-9]+\\.md\` on tree ${LATER_TREE.slice(0, 12)}`));
  });

  test('with no spec codified, a finish from validated stands on a step with an artefact measured on its tree', async () => {
    const issue = 8826;
    await atImplemented(issue);
    await validation.attach({ issue, home, title: 'the dialog does not reappear', run: await capture({ command: emits('ok\n') }), ...ON });
    assert.equal((await validation.finish({ issue, home, ...ON })).moved, true);

    const bare = await validation.finish({ issue, home, ...ON_LATER });
    assert.equal(bare.ok, false);
    assert.match(bare.error, new RegExp(`nothing on record was measured on tree ${LATER_TREE.slice(0, 8)} at ${LATER.slice(0, 8)}`));
    assert.match(bare.error, new RegExp(`V1 on tree ${TREE.slice(0, 8)}`));
    assert.match(bare.error, /pdkit validate attach --issue 8826/);

    // A step that shows nothing measured nothing.
    await validation.attach({ issue, home, title: 'the dialog, with no engine to reach it', ...ON_LATER });
    assert.equal((await validation.finish({ issue, home, ...ON_LATER })).ok, false);

    await observedOn(issue, 'the dialog, on the second launch', ON_LATER);
    const again = await validation.finish({ issue, home, ...ON_LATER });
    assert.equal(again.ok, true, again.error);
    assert.equal(again.revalidated, true);
  });

  // After the cut a fix lands on the slice's branch, and the validation runs
  // again there. Its finish attempted the move to `validated`, which no state
  // after it has an edge back to, and printed the refusal as though the finish
  // had gone wrong. It is kept and moves nothing, as from `validated`, and
  // with no spec it asks for a step measured on its tree, as from there.
  test('from the states after validated, a finish is kept and the issue stays where it is', async () => {
    const issue = 8828;
    assert.ok((await state.adopt(issue, { state: 'pr-open', reason: 'a fixture', home })).ok);
    await validation.attach({ issue, home, title: 'the dialog', run: await capture({ command: emits('ok\n') }), ...ON });
    assert.equal((await validation.finish({ issue, home, ...ON })).stays, 'pr-open');

    const bare = await validation.finish({ issue, home, ...ON_LATER });
    assert.equal(bare.ok, false);
    assert.match(bare.error, new RegExp(`nothing on record was measured on tree ${LATER_TREE.slice(0, 8)} at ${LATER.slice(0, 8)}`));
    assert.match(bare.error, /pdkit validate attach --issue 8828/);

    await observedOn(issue, 'the dialog, after the fix', ON_LATER);
    const finished = await validation.finish({ issue, home, ...ON_LATER });
    assert.equal(finished.ok, true, finished.error);
    assert.deepEqual([finished.moved, finished.stays, finished.note], [false, 'pr-open', undefined]);
    assert.equal((await state.read(issue, { home })).state, 'pr-open');
    assert.equal((await validation.latestFinish(issue, { home }))?.tree, LATER_TREE);
    assert.equal((await readJournal({ issue, event: 'validation-finished' }, { home })).length, 2);

    for (const [index, at] of ['audited', 'sliced', 'slices-approved', 'preflight-green', 'review-in-progress'].entries()) {
      const other = 8840 + index;
      assert.ok((await state.adopt(other, { state: at, reason: 'a fixture', home })).ok);
      await observedOn(other, `the dialog in ${at}`, ON);
      const kept = await validation.finish({ issue: other, home, ...ON });
      assert.deepEqual([kept.ok, kept.moved, kept.stays, kept.note], [true, false, at, undefined], at);
      assert.equal((await state.read(other, { home })).state, at);
    }
  });

  test('from implemented with no spec, the finish keeps its rules: a step measured on another tree is carried over, not refused', async () => {
    const issue = 8827;
    await atImplemented(issue);
    await validation.attach({ issue, home, title: 'the list', run: await capture({ command: emits('ok\n') }), ...ON });

    const finished = await validation.finish({ issue, home, ...ON_LATER });
    assert.equal(finished.ok, true, finished.error);
    assert.equal(finished.moved, true);
    assert.deepEqual(finished.finish?.carried, [{ id: 'V1', head: HEAD, tree: TREE }]);
  });

  test('a red run on the tree the finish records is kept as a failed finish, not refused: it is a finding about the change', async () => {
    const issue = 8828;
    await atImplemented(issue);
    await codified(issue, 'regressed.spec.ts');
    await e2eOn(issue, ON);
    assert.equal((await validation.finish({ issue, home, stabilityRuns: 3, ...ON })).moved, true);

    await codified(issue, 'regressed.spec.ts', { red: true });
    const red = await validation.runSpec({ issue, home, repoRoot: repo, config: CONFIG, ...ON_LATER });
    assert.equal(red.step && validation.statusOf(red.step), 'fail');

    const failed = await validation.finish({ issue, home, stabilityRuns: 3, ...ON_LATER });
    assert.equal(failed.ok, false);
    assert.equal(failed.outcome, 'fail');
    assert.match(failed.error, /a step failed/);
    const latest = await validation.latestFinish(issue, { home });
    assert.deepEqual([latest?.tree, latest?.failed], [LATER_TREE, ['V2']]);
  });

  test('a codified spec the tree no longer holds asks for no run of it', async () => {
    const issue = 8829;
    const SPEC = 'tests/playwright/src/specs/held.spec.ts';
    const root = await initRepo('pdkit-validation-held-');
    try {
      await writeFiles(root, { [SPEC]: 'test("held", () => {});\n', 'README.md': 'x\n' });
      const head = await commitAll(root, 'test: the scenario');
      const tree = await git(['rev-parse', 'HEAD^{tree}'], root);
      await atImplemented(issue);
      assert.ok((await validation.codify({ issue, home, repoRoot: root, spec: SPEC })).ok);
      await validation.attach({ issue, home, title: 'the list', run: await capture({ command: emits('ok\n') }), head, tree });

      const held = await validation.finish({ issue, home, repoRoot: root, head, tree });
      assert.equal(held.ok, false, 'the tree holds the spec, and nothing ran it');
      assert.match(held.error, /pdkit validate run --issue 8829/);

      await git(['rm', '-q', SPEC], root);
      const dropped = await commitAll(root, 'test: drop the scenario');
      const droppedTree = await git(['rev-parse', 'HEAD^{tree}'], root);
      const finished = await validation.finish({ issue, home, repoRoot: root, head: dropped, tree: droppedTree });
      assert.equal(finished.ok, true, finished.error);
      assert.equal(finished.moved, true);
    } finally {
      await cleanup(root);
    }
  });
});

const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');

/**
 * `pdkit` in a directory, with a home of its own.
 *
 * @param {string} home
 * @param {string} cwd
 * @param {...string} args
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
async function pdkitAt(home, cwd, ...args) {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, PDKIT_HOME: home }, encoding: 'utf8' });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

// Through the command, in a real repository: the commit and the tree are read
// where the issue's work is, not typed, and the move to `audited` reads the
// tree the issue's tree stands on the same way.
describe('pdkit validate finish, in the issue\'s tree', () => {
  const ISSUE_TREE = 8811;
  let cliHome;
  let clone;
  let issueTree;

  /** `pdkit` in a directory, with this describe's home. */
  const pdkitIn = (cwd, ...args) => pdkitAt(cliHome, cwd, ...args);

  before(async () => {
    cliHome = await realpath(await mkdtemp(join(tmpdir(), 'pdkit-validation-cli-')));
    clone = await initRepo('pdkit-validation-clone-');
    await writeFiles(clone, { 'README.md': 'x\n' });
    await commitAll(clone, 'chore: start');
    issueTree = join(await realpath(await mkdtemp(join(tmpdir(), 'pdkit-validation-trees-'))), `DESKTOP-${ISSUE_TREE}`);
    await git(['worktree', 'add', '-q', '-b', `DESKTOP-${ISSUE_TREE}/short-description`, issueTree, 'main'], clone);
    await writeFiles(issueTree, { 'fix.ts': 'export const fixed = 1;\n' });
    await commitAll(issueTree, 'fix(main): the thing');

    const adopted = await state.adopt(ISSUE_TREE, { home: cliHome, state: 'implemented', reason: 'a fixture' });
    assert.ok(adopted.ok, adopted.error);
  });

  after(async () => {
    await git(['worktree', 'remove', '--force', issueTree], clone).catch(() => {});
    await cleanup(cliHome, clone, dirname(issueTree));
  });

  test('records the commit and the tree it was run on, and holds the move to audited to that tree', async () => {
    const run = await capture({ command: emits('ok\n') });
    assert.ok((await validation.attach({ issue: ISSUE_TREE, home: cliHome, title: 'the spec passes', run })).ok);

    const elsewhere = await pdkitIn(clone, 'validate', 'finish', '--issue', String(ISSUE_TREE));
    assert.equal(elsewhere.code, 1, 'the main checkout is not the issue\'s tree');
    assert.match(elsewhere.stderr, new RegExp(`this tree is not DESKTOP-${ISSUE_TREE}'s, so nothing was run`));

    const finished = await pdkitIn(issueTree, 'validate', 'finish', '--issue', String(ISSUE_TREE));
    assert.equal(finished.code, 0, finished.stderr);
    const head = await git(['rev-parse', 'HEAD'], issueTree);
    const tree = await git(['rev-parse', 'HEAD^{tree}'], issueTree);
    assert.match(finished.stdout, new RegExp(`ran on  : tree ${tree.slice(0, 12)} at ${head.slice(0, 12)} on DESKTOP-${ISSUE_TREE}/short-description`));
    assert.match(finished.stdout, /issue moved to validated/);

    const latest = await validation.latestFinish(ISSUE_TREE, { home: cliHome });
    assert.deepEqual([latest?.head, latest?.tree, latest?.branch], [head, tree, `DESKTOP-${ISSUE_TREE}/short-description`]);
    assert.match((await pdkitIn(issueTree, 'next', String(ISSUE_TREE))).stdout, new RegExp(`^/pd:audit ${ISSUE_TREE} — `));

    // A fix after the validation: a new tree, and the review of the commit
    // it is on, so the review's rule is not what refuses.
    await writeFiles(issueTree, { 'fix.ts': 'export const fixed = 2;\n' });
    const fixed = await commitAll(issueTree, 'fix(main): the thing, fixed again');
    await auditReviewed(ISSUE_TREE, { home: cliHome, sha: fixed });

    const next = await pdkitIn(issueTree, 'next', String(ISSUE_TREE));
    assert.match(next.stdout, new RegExp(`^/pd:validate ${ISSUE_TREE} — `));
    const refused = await pdkitIn(issueTree, 'state', String(ISSUE_TREE), '--to', 'audited');
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, new RegExp(`the validation ran on tree ${tree.slice(0, 8)} at ${head.slice(0, 8)}, and the tree here is [0-9a-f]{8} at ${fixed.slice(0, 8)}`));
    assert.match(refused.stderr, new RegExp(`/pd:validate ${ISSUE_TREE}`));

    // Finished again with nothing measured on the tree it stands on now: no
    // spec is codified, so what is asked for is a step, and nothing is kept.
    const bare = await pdkitIn(issueTree, 'validate', 'finish', '--issue', String(ISSUE_TREE));
    assert.equal(bare.code, 1);
    assert.match(bare.stderr, new RegExp(`nothing on record was measured on tree [0-9a-f]{8} at ${fixed.slice(0, 8)}`));
    assert.match(bare.stderr, new RegExp(`pdkit validate attach --issue ${ISSUE_TREE}`));
    assert.equal((await validation.latestFinish(ISSUE_TREE, { home: cliHome }))?.tree, tree);

    // Validated again on the tree it stands on now: the step keeps that tree,
    // the finish is recorded without a move, and the move to audited is the
    // audit's again.
    const attached = await pdkitIn(issueTree, 'validate', 'attach', '--issue', String(ISSUE_TREE), '--title', 'the spec passes, fixed', '--run', emits('ok\n'));
    assert.equal(attached.code, 0, attached.stderr);
    const fixedTree = await git(['rev-parse', 'HEAD^{tree}'], issueTree);
    const step = (await validation.read(ISSUE_TREE, { home: cliHome }))?.steps.at(-1);
    assert.deepEqual([step?.head, step?.tree], [fixed, fixedTree]);

    const again = await pdkitIn(issueTree, 'validate', 'finish', '--issue', String(ISSUE_TREE));
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /issue stays validated: the finish is kept, and it stands for tree [0-9a-f]{12}/);
    assert.equal((await state.read(ISSUE_TREE, { home: cliHome })).state, 'validated');

    const earned = await pdkitIn(issueTree, 'state', String(ISSUE_TREE), '--to', 'audited');
    assert.equal(earned.code, 0, earned.stderr);
  });

  test('attach keeps the tree it was attached on, so it is held to the issue\'s tree as finish is', async () => {
    const elsewhere = await pdkitIn(clone, 'validate', 'attach', '--issue', String(ISSUE_TREE), '--title', 'from the main checkout');
    assert.equal(elsewhere.code, 1, 'a step attached here would carry the main checkout\'s tree');
    assert.match(elsewhere.stderr, new RegExp(`this tree is not DESKTOP-${ISSUE_TREE}'s, so nothing was run`));
    assert.equal((await validation.read(ISSUE_TREE, { home: cliHome }))?.steps.some((entry) => entry.title === 'from the main checkout'), false);
  });

  test('outside a repository there is no tree to record, and nothing is finished', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'pdkit-validation-outside-'));
    try {
      const refused = await pdkitIn(outside, 'validate', 'finish', '--issue', String(ISSUE_TREE));
      assert.equal(refused.code, 1);
      assert.match(refused.stderr, /a validation stands for the tree it ran on, and there is no repository here to read it from/);
    } finally {
      await cleanup(outside);
    }
  });
});

// After the cut, through the command: the finish of a validation run again on
// the slice's branch is kept, the command says the issue stays where it is,
// and it no longer prints the move to `validated` it was refused.
describe('pdkit validate finish after the cut, in the issue\'s tree', () => {
  const ISSUE_CUT = 8812;
  let cliHome;
  let clone;
  let issueTree;

  const pdkitIn = (cwd, ...args) => pdkitAt(cliHome, cwd, ...args);

  before(async () => {
    cliHome = await realpath(await mkdtemp(join(tmpdir(), 'pdkit-validation-cut-')));
    clone = await initRepo('pdkit-validation-cut-clone-');
    await writeFiles(clone, { 'README.md': 'x\n' });
    await commitAll(clone, 'chore: start');
    issueTree = join(await realpath(await mkdtemp(join(tmpdir(), 'pdkit-validation-cut-trees-'))), `DESKTOP-${ISSUE_CUT}`);
    await git(['worktree', 'add', '-q', '-b', `DESKTOP-${ISSUE_CUT}/1-short-description`, issueTree, 'main'], clone);
    await writeFiles(issueTree, { 'fix.ts': 'export const fixed = 1;\n' });
    await commitAll(issueTree, 'fix(main): the thing, as a reviewer asked');

    const adopted = await state.adopt(ISSUE_CUT, { home: cliHome, state: 'pr-open', reason: 'a fixture' });
    assert.ok(adopted.ok, adopted.error);
  });

  after(async () => {
    await git(['worktree', 'remove', '--force', issueTree], clone).catch(() => {});
    await cleanup(cliHome, clone, dirname(issueTree));
  });

  test('keeps the finish, and says the issue stays where it is', async () => {
    const issue = String(ISSUE_CUT);
    const attached = await pdkitIn(issueTree, 'validate', 'attach', '--issue', issue, '--title', 'the thing, after the fix', '--run', emits('ok\n'));
    assert.equal(attached.code, 0, attached.stderr);

    const finished = await pdkitIn(issueTree, 'validate', 'finish', '--issue', issue);

    assert.equal(finished.code, 0, finished.stderr);
    const tree = await git(['rev-parse', 'HEAD^{tree}'], issueTree);
    assert.match(finished.stdout, new RegExp(`issue stays pr-open: the finish is kept, and it stands for tree ${tree.slice(0, 12)}`));
    assert.doesNotMatch(finished.stdout, /state unchanged|not an allowed transition/);
    assert.equal((await state.read(ISSUE_CUT, { home: cliHome })).state, 'pr-open');
    assert.equal((await validation.latestFinish(ISSUE_CUT, { home: cliHome }))?.tree, tree);
  });
});

// The codified e2e through the commands: `validate run` and `e2e stability`
// read the tree where the issue's work is, as `finish` does, and `finish` asks
// for both on the tree it records — once from `implemented`, and again after a
// change moved the branch.
describe('the codified e2e through the commands, in the issue\'s tree', () => {
  const ISSUE_E2E = 8830;
  const SPEC = 'tests/playwright/src/specs/list.spec.ts';
  let cliHome;
  let clone;
  let issueTree;

  const pdkitIn = (cwd, ...args) => pdkitAt(cliHome, cwd, ...args);

  before(async () => {
    cliHome = await realpath(await mkdtemp(join(tmpdir(), 'pdkit-validation-e2e-')));
    // npm for the reason CONFIG gives, and a series of two to keep the runs few.
    await writeFile(join(cliHome, 'config.yaml'), 'repo:\n  package_manager: npm\nvalidation:\n  e2e_stability_runs: 2\n');
    clone = await initRepo('pdkit-validation-e2e-clone-');
    await writeFiles(clone, { 'README.md': 'x\n' });
    await commitAll(clone, 'chore: start');
    issueTree = join(await realpath(await mkdtemp(join(tmpdir(), 'pdkit-validation-e2e-trees-'))), `DESKTOP-${ISSUE_E2E}`);
    await git(['worktree', 'add', '-q', '-b', `DESKTOP-${ISSUE_E2E}/short-description`, issueTree, 'main'], clone);
    await writeFiles(issueTree, {
      'package.json': `${JSON.stringify({ scripts: { 'test:e2e:run': 'node -e "process.exit(0)"' } })}\n`,
      [SPEC]: 'test("the list", () => {});\n',
    });
    await commitAll(issueTree, 'test(e2e): the list');

    const adopted = await state.adopt(ISSUE_E2E, { home: cliHome, state: 'implemented', reason: 'a fixture' });
    assert.ok(adopted.ok, adopted.error);
  });

  after(async () => {
    await git(['worktree', 'remove', '--force', issueTree], clone).catch(() => {});
    await cleanup(cliHome, clone, dirname(issueTree));
  });

  test('validate run and e2e stability keep the tree they ran on, and finish asks for both on its own', async () => {
    const issue = String(ISSUE_E2E);
    const tree = await git(['rev-parse', 'HEAD^{tree}'], issueTree);
    const codified = await pdkitIn(issueTree, 'validate', 'codify', '--issue', issue, '--spec', SPEC);
    assert.equal(codified.code, 0, codified.stderr);

    const ran = await pdkitIn(issueTree, 'validate', 'run', '--issue', issue);
    assert.equal(ran.code, 0, `${ran.stdout}${ran.stderr}`);
    const series = await pdkitIn(issueTree, 'e2e', 'stability', '--issue', issue);
    assert.equal(series.code, 0, `${series.stdout}${series.stderr}`);
    const record = await validation.read(ISSUE_E2E, { home: cliHome });
    assert.deepEqual(record?.e2e.runs.map((run) => run.tree), [tree, tree, tree]);
    assert.equal(record?.steps[0]?.tree, tree);

    const finished = await pdkitIn(issueTree, 'validate', 'finish', '--issue', issue);
    assert.equal(finished.code, 0, finished.stderr);
    assert.match(finished.stdout, /issue moved to validated/);

    // A change after the validation: a new tree, and nothing ran on it.
    await writeFiles(issueTree, { 'fix.ts': 'export const fixed = 1;\n' });
    const fixed = await commitAll(issueTree, 'fix(main): after the validation');
    const bare = await pdkitIn(issueTree, 'validate', 'finish', '--issue', issue);
    assert.equal(bare.code, 1);
    assert.match(bare.stderr, new RegExp(`tree [0-9a-f]{8} at ${fixed.slice(0, 8)}`));
    assert.match(bare.stderr, new RegExp(`pdkit validate run --issue ${issue}`));
    assert.match(bare.stderr, new RegExp(`pdkit e2e stability --issue ${issue}`));

    assert.equal((await pdkitIn(issueTree, 'validate', 'run', '--issue', issue)).code, 0);
    assert.equal((await pdkitIn(issueTree, 'e2e', 'stability', '--issue', issue)).code, 0);
    const again = await pdkitIn(issueTree, 'validate', 'finish', '--issue', issue);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /issue stays validated/);
  });
});

/**
 * Whether `launch` would refuse before spawning anything.
 *
 * The same question `displayProblem` answers, asked of this process rather than
 * of a hypothetical one — and asked because these seven tests cannot run where
 * the answer is yes. A headless Linux runner has neither DISPLAY nor
 * WAYLAND_DISPLAY, so the application would start and exit before CDP came up,
 * which is exactly what the library refuses to pretend it can do.
 *
 * Skipped rather than adapted: the refusal itself is covered by
 * `displayProblem`'s own test below, and the thing these seven exist to
 * exercise — a real detached spawn, polled and then killed — has no meaning
 * without something to spawn into. `xvfb-run -a npm test` runs them on Linux.
 */
const headless = validation.displayProblem(process.env, process.platform) !== null;

/**
 * For the tests that actually start something, and only those.
 *
 * Skipping the whole block was the first attempt and it was too broad in a way
 * the numbers showed: ubuntu reported **962** tests where macOS and Windows
 * reported 976. A skipped `describe` does not enumerate its subtests, so
 * fourteen were neither run nor reported — the same shape as a CI job that goes
 * green having executed nothing, which is the failure this repository keeps
 * meeting. Seven of those fourteen never needed a display at all, including the
 * test of `displayProblem` itself.
 *
 * At test level the runner counts them as skipped, so the three platforms agree
 * on the total and the report says which ones did not run.
 */
const needsDisplay = { skip: headless ? 'no display: run under xvfb-run to exercise this' : false };

describe('launching the application under CDP', () => {
  // A real process, spawned the way the real one is, answering on /json/version
  // the way Electron does. Only the application is a stand-in — everything the
  // code under test does (detached spawn, polling, killing) is the real thing,
  // and a mocked spawn would only confirm what the mock believes.

  /** @type {string[]} */
  let stubs;

  /**
   * @param {string} name
   * @param {string} body   the script, minus the shebang
   * @returns {Promise<string>}
   */
  // A plain script run by this process's own node, rather than an executable
  // with a shebang. Windows has neither shebangs nor an execute bit, so the
  // old stub spawned as `EFTYPE` and took all seven of these tests with it —
  // and the obvious repair, a `.cmd` shim, would put cmd.exe between the test
  // and the process it then asserts `stop` kills.
  //
  // What it returns is what `validation.app.binary` and `.app.args` take, so
  // the launch path under test is the real one on every platform.
  async function stub(name, body) {
    const path = join(repo, name);
    await writeFile(path, body);
    stubs.push(path);
    return { binary: process.execPath, args: [path] };
  }

  /** A free port, found by letting the OS pick one and handing it back. */
  async function freePort() {
    const server = createServer();
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address();
    await new Promise((done) => server.close(done));
    return port;
  }

  const APP = `
const { createServer } = require('node:http');
const port = Number(process.argv.find((a) => a.startsWith('--remote-debugging-port=')).split('=')[1]);
const delay = Number(process.env.STUB_DELAY_MS ?? 0);
setTimeout(() => {
  createServer((req, res) => {
    if (req.url === '/json/version') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"Browser":"stub"}'); }
    else { res.writeHead(404); res.end(); }
  }).listen(port, '127.0.0.1');
}, delay);
`;

  /** Every application this block started, so none outlives the run. */
  /** @type {number[]} */
  let spawned;

  /**
   * launch(), remembering the pid.
   *
   * `validation.stop` can only stop what the record holds, and the record holds
   * one application — the last one. Tests that launch on different ports left
   * every earlier process running: 240 of them were still alive before anyone
   * looked, holding ports and filling the process table.
   *
   * @param {object} input
   */
  async function launch(input) {
    const result = await validation.launch(input);
    if (result.app?.pid) spawned.push(result.app.pid);
    return result;
  }

  before(() => {
    stubs = [];
    spawned = [];
  });

  beforeEach(async () => {
    await validation.stop({ issue: ISSUE, home });
  });

  after(async () => {
    await validation.stop({ issue: ISSUE, home });
    for (const pid of spawned) {
      try {
        process.kill(pid);
      } catch {
        // Already gone, which is the usual case and the desired one.
      }
    }
  });

  test('the binary is resolved from config, then the environment, then the working tree', async () => {
    // A program of the fixture's own rather than process.execPath: on the
    // ubuntu runner node lives in a tool cache every user can write, which the
    // check below rightly refuses. An .exe on Windows, where only that runs.
    const windows = platform() === 'win32';
    const program = join(repo, windows ? 'podman-desktop.exe' : 'podman-desktop');
    await writeFile(program, windows ? 'MZ\n' : '#!/bin/sh\nexit 0\n');
    if (!windows) await chmod(program, 0o755);

    try {
      const configured = await validation.resolveBinary({
        repoRoot: repo,
        app: { binary: program, args: ['--flag'] },
        env: { PODMAN_DESKTOP_BINARY: program },
      });
      assert.equal(configured.command, await realpath(program));
      assert.equal(configured.source, 'validation.app.binary');
      assert.deepEqual(configured.args, ['--flag']);

      const fromEnv = await validation.resolveBinary({ repoRoot: repo, app: {}, env: { PODMAN_DESKTOP_BINARY: program } });
      assert.equal(fromEnv.source, 'PODMAN_DESKTOP_BINARY');
      assert.deepEqual(fromEnv.args, []);
    } finally {
      await rm(program);
    }
  });

  // Launched from the working tree, where Windows looks for a bare name first.
  test('a bare name or a relative path is refused, from config and from the environment', async () => {
    const fromConfig = await validation.resolveBinary({ repoRoot: repo, app: { binary: 'podman-desktop' }, env: {} });
    assert.equal(fromConfig.ok, false);
    assert.match(fromConfig.error, /validation\.app\.binary podman-desktop .*absolute path/);

    const fromEnv = await validation.resolveBinary({ repoRoot: repo, app: {}, env: { PODMAN_DESKTOP_BINARY: './dist/podman-desktop' } });
    assert.equal(fromEnv.ok, false);
    assert.match(fromEnv.error, /PODMAN_DESKTOP_BINARY .*absolute path/);
  });

  test('a configured binary that is not there is named, not spawned', async () => {
    const missing = platform() === 'win32' ? 'C:\\nowhere\\podman-desktop.exe' : '/nowhere/podman-desktop';
    const resolved = await validation.resolveBinary({ repoRoot: repo, app: { binary: missing }, env: {} });

    assert.equal(resolved.ok, false);
    assert.match(resolved.error, /which does not exist/);
  });

  // Anyone on the machine could then choose what validate launch starts.
  test('a binary every user can write is refused', { skip: platform() === 'win32' && 'no mode bits on Windows' }, async () => {
    const shared = join(repo, 'shared-binary');
    await writeFile(shared, '#!/bin/sh\n');
    await chmod(shared, 0o777);
    try {
      const resolved = await validation.resolveBinary({ repoRoot: repo, app: { binary: shared }, env: {} });
      assert.match(resolved.error, /writable by every user/);
    } finally {
      await rm(shared);
    }
  });

  test('a working tree with electron installed needs no packaged binary', async () => {
    // What npm installs is not the same file on both platforms, and only one of
    // them can be spawned. On POSIX `.bin/electron` is the executable; on
    // Windows it is a shell script beside `electron.cmd`, and the program is
    // `electron/dist/electron.exe`. The fixture installs whichever one this
    // platform would actually launch.
    const windows = platform() === 'win32';
    const electron = windows
      ? join(repo, 'node_modules', 'electron', 'dist', 'electron.exe')
      : join(repo, 'node_modules', '.bin', 'electron');

    await mkdir(dirname(electron), { recursive: true });
    await writeFile(electron, windows ? 'MZ\n' : '#!/bin/sh\nexit 0\n');
    if (!windows) await chmod(electron, 0o755);

    const resolved = await validation.resolveBinary({ repoRoot: repo, env: {} });

    assert.equal(resolved.command, electron);
    assert.deepEqual(resolved.args, ['.'], 'the development build is run as `electron .`, which is what pnpm build produces');

    await rm(join(repo, 'node_modules'), { recursive: true, force: true });
  });

  test('nothing to drive is an explanation, not a stack trace', async () => {
    const resolved = await validation.resolveBinary({ repoRoot: repo, env: {} });

    assert.equal(resolved.ok, false);
    assert.match(resolved.error, /PODMAN_DESKTOP_BINARY/);
  });

  test('a launched application is recorded with its endpoint, and answers there', needsDisplay, async () => {
    const app = await stub('app.js', APP);
    const port = await freePort();

    const result = await launch({
      issue: ISSUE,
      home,
      repoRoot: repo,
      port,
      app,
      timeoutMs: 20_000,
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.app.port, port);
    assert.equal(result.app.endpoint, `http://127.0.0.1:${port}`);
    assert.equal(validation.alive(result.app.pid), true);

    const response = await fetch(`${result.app.endpoint}/json/version`);
    assert.equal(response.ok, true);

    const record = await validation.read(ISSUE, { home });
    assert.equal(record.app.pid, result.app.pid);
  });

  test('launching twice does not start a second copy on the same port', needsDisplay, async () => {
    const app = await stub('app-twice.js', APP);
    const port = await freePort();
    const input = { issue: ISSUE, home, repoRoot: repo, port, app, timeoutMs: 20_000 };

    const first = await launch(input);
    const second = await launch(input);

    assert.equal(second.ok, true, second.error);
    assert.equal(second.alreadyRunning, true);
    assert.equal(second.app.pid, first.app.pid);
  });

  test('a port someone else is holding is refused rather than fought over', async () => {
    const app = await stub('app-busy.js', APP);
    const server = createServer((_, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"Browser":"someone else"}');
    });
    const port = await freePort();
    await new Promise((done) => server.listen(port, '127.0.0.1', done));

    try {
      const result = await launch({
        issue: ISSUE,
        home,
        repoRoot: repo,
        port,
        app,
        timeoutMs: 5000,
      });

      assert.equal(result.ok, false);
      assert.match(result.error, /already answering CDP/);
    } finally {
      await new Promise((done) => server.close(done));
    }
  });

  test('an application that dies before CDP comes up says so, without waiting out the timeout', needsDisplay, async () => {
    const app = await stub('app-dies.js', 'process.exit(7);\n');
    const port = await freePort();

    const started = Date.now();
    const result = await launch({
      issue: ISSUE,
      home,
      repoRoot: repo,
      port,
      app,
      timeoutMs: 30_000,
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /exited before the CDP endpoint came up/);
    assert.ok(Date.now() - started < 10_000, 'the death is the finding; waiting out 30s to report it would hide the cause');
  });

  test('an application that never answers is killed rather than left running', needsDisplay, async () => {
    const app = await stub('app-silent.js', 'setInterval(() => {}, 1000);\n');
    const port = await freePort();

    const result = await launch({
      issue: ISSUE,
      home,
      repoRoot: repo,
      port,
      app,
      timeoutMs: 1500,
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /did not answer within/);
    assert.equal((await validation.read(ISSUE, { home }))?.app ?? null, null, 'a failed launch records no running app');
  });

  test('stopping kills the process and clears the record', needsDisplay, async () => {
    const app = await stub('app-stop.js', APP);
    const port = await freePort();

    const launched = await launch({
      issue: ISSUE,
      home,
      repoRoot: repo,
      port,
      app,
      timeoutMs: 20_000,
    });
    assert.equal(launched.ok, true, launched.error);

    const stopped = await validation.stop({ issue: ISSUE, home });

    assert.equal(stopped.ok, true);
    assert.equal(stopped.stopped, true);
    assert.equal(validation.alive(launched.app.pid), false);
    assert.equal((await validation.read(ISSUE, { home })).app, null);
  });

  test('stopping what was never started is fine', async () => {
    const result = await validation.stop({ issue: 999_998, home, port: await freePort() });

    assert.equal(result.ok, true);
    assert.equal(result.stopped, false);
  });

  // Observed on the first live run, and the report was wrong in the direction
  // that matters: the record had been removed while the application was still
  // up, and `stop` said "nothing was running" about a live Electron process
  // holding the debug port.
  test('a lost record does not turn a running application into "nothing was running"', needsDisplay, async () => {
    const app = await stub('app-orphan.js', APP);
    const port = await freePort();

    const launched = await launch({
      issue: ISSUE,
      home,
      repoRoot: repo,
      port,
      app,
      timeoutMs: 20_000,
    });
    assert.equal(launched.ok, true, launched.error);

    await rm(join(home, 'issues', String(ISSUE)), { recursive: true, force: true });
    const result = await validation.stop({ issue: ISSUE, home, port });

    assert.equal(result.ok, false);
    assert.match(result.error, /still answering CDP/);

    process.kill(launched.app.pid);
  });

  // Found by leaving one behind. An application that holds the port and answers
  // nothing is not the same as a free port, and until 2026-08-02, in the Claude
  // Code version, the difference cost a full startup_timeout of silence and a
  // message blaming the build.
  test('a port held by something that never answers is refused, and quickly', async () => {
    const port = await freePort();
    const wedged = createServer(() => {
      // Accept, and never reply. This is what a dying Electron does.
    });
    await new Promise((done) => wedged.listen(port, '127.0.0.1', done));

    try {
      const started = Date.now();
      const result = await launch({
        issue: ISSUE,
        home,
        repoRoot: repo,
        port,
        app: await stub('never-used.js', APP),
        timeoutMs: 60_000,
      });

      assert.equal(result.ok, false);
      assert.match(result.error, new RegExp(`holds port ${port} without answering`));
      assert.match(result.error, /lsof/);
      // The point of the whole change: it must not wait out the launch budget.
      assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started}ms`);
    } finally {
      await new Promise((done) => wedged.close(done));
    }
  });

  // The relaunch caveat, which is only worth printing the second time round.
  test('a second launch is marked as a relaunch, and the first is not', needsDisplay, async () => {
    const app = await stub('relaunch.js', APP);
    const port = await freePort();
    const input = { issue: ISSUE, home, repoRoot: repo, port, app, timeoutMs: 20_000 };

    const first = await launch(input);
    assert.equal(first.ok, true, first.error);
    assert.equal(first.relaunch, false, 'nothing can be holding a window that never existed');

    await validation.stop({ issue: ISSUE, home, port });

    const second = await launch(input);
    assert.equal(second.ok, true, second.error);
    assert.equal(second.relaunch, true, 'survives stop, which clears app but not the count');

    await validation.stop({ issue: ISSUE, home, port });
  });

  // Linux is the only platform this can be answered on, and only in one
  // direction. Refusing on macOS or Windows because no variable proves a
  // desktop would break the platform that works to guess about the others.
  test('a Linux session with no display is named, and the other platforms are left alone', () => {
    assert.match(validation.displayProblem({}, 'linux'), /DISPLAY/);
    assert.match(validation.displayProblem({}, 'linux'), /xvfb-run/);
    assert.equal(validation.displayProblem({ DISPLAY: ':0' }, 'linux'), null);
    assert.equal(validation.displayProblem({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux'), null);
    assert.equal(validation.displayProblem({}, 'darwin'), null);
    assert.equal(validation.displayProblem({}, 'win32'), null);
  });

});

describe('evidence that moved after it was attached', () => {
  test('a changed screenshot stops being intact', async () => {
    const shot = join(repo, 'moved.png');
    await writeFile(shot, 'first');
    const attached = await validation.attach({
      issue: ISSUE,
      home,
      repoRoot: repo,
      title: 'contrast',
      evidence: shot,
      observed: '4.6:1',
    });

    assert.equal((await validation.evidenceIntact({ repoRoot: repo, home, issue: ISSUE, step: attached.step })).ok, true);

    // The kept copy, not the source — editing the original proves nothing, and
    // this is what an auditor would open.
    await writeFile(join(home, 'issues', String(ISSUE), 'validation', 'artefacts', 'V1.png'), 'second');
    const after = await validation.evidenceIntact({ repoRoot: repo, home, issue: ISSUE, step: attached.step });

    assert.equal(after.ok, false);
    assert.match(after.reason, /changed after it was attached/);
  });

  test('a deleted artefact is reported as gone rather than as intact', async () => {
    const shot = join(repo, 'deleted.png');
    await writeFile(shot, 'bytes');
    const attached = await validation.attach({
      issue: ISSUE,
      home,
      repoRoot: repo,
      title: 'contrast',
      evidence: shot,
      observed: '4.6:1',
    });

    await rm(join(home, 'issues', String(ISSUE), 'validation', 'artefacts', 'V1.png'));
    const after = await validation.evidenceIntact({ repoRoot: repo, home, issue: ISSUE, step: attached.step });

    assert.equal(after.ok, false);
    assert.match(after.reason, /gone/);
  });
});
