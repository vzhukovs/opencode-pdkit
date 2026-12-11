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

// The diagnosis of a bug before it is planned: lib/diagnosis.js, the entry
// rule that holds a bug in `triaged` until one is recorded, what `pdkit next`
// names, and `pdkit diagnosis` end to end in a fixture repository.
//
// What these protect: that a `reproduced` outcome cannot be recorded without
// a loop pdkit itself saw go red on the symptom, over enough runs to be a
// rate; that the counts come from the captures and from nothing typed; and
// that the rule refuses new work only — an issue planned before it existed,
// an adopted one, an answer turned into product work, all move as they did.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import * as diagnosis from '../lib/diagnosis.js';
import { validateReceipt } from '../lib/evidence.js';
import { read as readJournal } from '../lib/journal.js';
import { nextContext } from '../lib/next-context.js';
import { render, validateSections } from '../lib/render.js';
import { adopt, allocateRequirement, nextSkill, nextStep, read as readState, transition } from '../lib/state.js';
import { cleanup, commitAll, initRepo, writeFiles } from './helpers/repo-fixture.js';

const exec = promisify(execFile);
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');

let home;

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-diagnosis-'));
});

after(async () => {
  await rm(home, { recursive: true, force: true });
});

/**
 * An issue triage recorded, of this nature, on this route — with its R-ID on a
 * route that plans, as triage's record step allocates it before the move.
 */
async function triaged(issue, nature, route = 'standard') {
  if (route !== 'quickfix') assert.equal((await allocateRequirement(issue, { home })).ok, true);
  await transition(issue, 'triaged', { home, route, reason: 'triaged for the test' });
  await mkdir(join(home, 'issues', String(issue)), { recursive: true });
  await writeFile(join(home, 'issues', String(issue), 'issue.md'), `# ISSUE ${issue}: a title\n\n- Route: ${route}\n- Nature: ${nature}            <!-- bug | feature -->\n- Size: standard\n`);
}

/** What capture() returns, for the counting alone. */
const run = (exitCode, output = '', durationMs = 10) => ({ exitCode, stdout: output, stderr: '', durationMs, complete: exitCode !== null });

/** The values of a reproduced bug, every part there. */
const REPRODUCED = {
  reported: '"After resume the machine shows Stopped while podman ps answers."',
  minimized: 'one machine, suspended once, the status polled once after resume',
  hypotheses: [
    { text: 'the status cache is not invalidated on resume', prediction: 'if so, clearing it on resume makes the status right', status: 'confirmed' },
    { text: 'the poll interval outlives the suspension', prediction: 'if so, a shorter interval makes it disappear', status: 'ruled-out' },
    { text: 'the socket reconnects late', prediction: 'if so, waiting for the socket makes it disappear', status: 'untested' },
  ],
  cause: { text: 'the cache keeps the status read before the suspension', at: ['packages/main/src/status.ts:120'] },
  seam: { verdict: 'exists', at: 'packages/main/src/status.spec.ts', why: 'the cache and its invalidation are both reached through the status provider' },
};

describe('the nature, read from issue.md', () => {
  test('the line triage writes, comment and all, and nothing else', () => {
    assert.equal(diagnosis.natureOf('# ISSUE 1: t\n\n- Route: standard            <!-- quickfix -->\n- Nature: bug          <!-- bug | feature -->\n'), 'bug');
    assert.equal(diagnosis.natureOf('- Nature: Tech-debt\n'), 'tech-debt');
    assert.equal(diagnosis.natureOf('The nature of this: bug\n'), null, 'only the header line counts');
    assert.equal(diagnosis.natureOf(''), null);
  });

  test('an issue with no issue.md has no nature, which is not a bug', async () => {
    assert.equal(await diagnosis.nature(7199, { home }), null);
  });
});

describe('whether a diagnosis is due', () => {
  const record = (overrides = {}) => ({ issue: 1, state: 'triaged', route: 'standard', adopted: null, history: [{ from: 'new', to: 'triaged' }], ...overrides });

  test('a bug never planned, on a route that plans', () => {
    for (const route of ['standard', 'multi-slice', 'redo']) assert.equal(diagnosis.due(record({ route }), 'bug'), true, route);
    // A rework or an escalation clears the route; the move records standard.
    assert.equal(diagnosis.due(record({ route: null }), 'bug'), true);
  });

  test('not on the quickfix route, not for another nature, not when the nature is unknown', () => {
    assert.equal(diagnosis.due(record({ route: 'quickfix' }), 'bug'), false);
    assert.equal(diagnosis.due(record(), 'feature'), false);
    assert.equal(diagnosis.due(record(), null), false);
  });

  // New work only: an issue planned before the rule existed, or adopted with
  // a history nobody recorded, moves as it did the day before.
  test('not for an issue planned before, nor for an adopted one', () => {
    const reworked = record({ history: [{ to: 'triaged' }, { to: 'planned' }, { to: 'plan-approved' }, { to: 'pr-open' }, { to: 'triaged' }] });
    assert.equal(diagnosis.due(reworked, 'bug'), false);
    assert.equal(diagnosis.due(record({ adopted: { state: 'pr-open' } }), 'bug'), false);
  });

  // Answered, and back for the product work the answer implied: the cause is
  // on record, in the answer's capture and its findings, and a diagnosis
  // would find it outside again — the answer already given. Before the edge
  // back to triage the work went straight to `planned`, and no diagnosis was
  // asked of it either.
  test('not for an issue answered before, back for the product work its answer implied', () => {
    const back = record({ history: [{ to: 'triaged' }, { to: 'answered' }, { to: 'triaged' }] });
    assert.equal(diagnosis.due(back, 'bug'), false);
    assert.equal(diagnosis.answered(back), true);
    assert.equal(diagnosis.answered(record()), false);
  });
});

describe('the runs of a loop, counted from what pdkit captured', () => {
  test('red is a non-zero exit whose output carries the symptom; the rest is counted apart', () => {
    const counted = diagnosis.tally(
      [run(0, 'all good'), run(1, 'error: freeze detected after 2400ms'), run(2, 'build failed'), run(null, 'freeze detected'), run(1, 'freeze detected')],
      'freeze detected',
    );
    assert.deepEqual(
      { red: counted.red, other: counted.other, green: counted.green, killed: counted.killed, kept: counted.kept },
      { red: 2, other: 1, green: 1, killed: 1, kept: 1 },
      'a killed run says nothing, even with the symptom in what it printed before',
    );
    assert.deepEqual(
      counted.each.map((entry) => entry.verdict),
      ['green', 'red', 'other', 'killed', 'red'],
    );
  });

  test('with no red run, the last one is kept', () => {
    assert.equal(diagnosis.tally([run(0), run(3, 'nope')], 'freeze').kept, 1);
  });

  test('only the lines that carry the symptom are quoted', () => {
    assert.deepEqual(diagnosis.symptomLines({ stdout: 'Authorization: Bearer x\nstatus: Stopped (expected Running)\nok\n' }, 'expected Running'), [
      'status: Stopped (expected Running)',
    ]);
  });

  test('a loop is kept with its counts, and the next one takes the next ID', async () => {
    const issue = 7101;
    const first = await diagnosis.addLoop({ issue, id: 'L1', command: 'node loop.mjs', symptom: 'freeze', captures: [run(1, 'freeze'), run(0)], commit: 'a'.repeat(40), modified: ['loop.mjs'], home });
    assert.equal(first.ok, true);
    assert.deepEqual({ runs: first.loop.runs, red: first.loop.red, green: first.loop.green, capture: first.loop.capture }, { runs: 2, red: 1, green: 1, capture: { path: 'diagnosis/L1.md', run: 1 } });

    assert.equal(diagnosis.nextLoopId(await diagnosis.read(issue, { home })), 'L2');
    assert.match((await diagnosis.addLoop({ issue, id: 'L1', command: 'x', symptom: 'y', captures: [run(0)], home })).error, /L1 is not the next loop/);
    assert.match((await diagnosis.addLoop({ issue, id: 'L2', command: 'x', symptom: '  ', captures: [run(0)], home })).error, /--symptom/);
  });
});

describe('what an outcome needs', () => {
  const loop = (overrides = {}) => ({ id: 'L1', red: 3, runs: 3, other: 0, green: 0, killed: 0, each: [], lines: [], modified: [], commit: null, command: 'c', symptom: 's', capture: { path: 'diagnosis/L1.md', run: 1 }, at: '', ...overrides });

  test('reproduced stands on a loop pdkit saw go red, over three runs at least', () => {
    assert.deepEqual(diagnosis.problemsOf('reproduced', REPRODUCED, { loops: [loop()], outcomes: [] }), []);

    assert.match(diagnosis.problemsOf('reproduced', REPRODUCED, { loops: [], outcomes: [] }).join('\n'), /no loop went red on its symptom over 3 runs/);
    assert.match(diagnosis.problemsOf('reproduced', { ...REPRODUCED, loop: 'L1' }, { loops: [loop({ red: 0 })], outcomes: [] }).join('\n'), /went red on its symptom in 0 of 3/);
    assert.match(diagnosis.problemsOf('reproduced', { ...REPRODUCED, loop: 'L1' }, { loops: [loop({ runs: 1, red: 1 })], outcomes: [] }).join('\n'), /ran 1 time/);
    assert.match(diagnosis.problemsOf('reproduced', { ...REPRODUCED, loop: 'L4' }, { loops: [loop()], outcomes: [] }).join('\n'), /L4 is not a loop/);
  });

  test('three hypotheses at least, one confirmed, the cause at file:line, and the seam verdict', () => {
    const record = { loops: [loop()], outcomes: [] };
    const problems = (values) => diagnosis.problemsOf('reproduced', { ...REPRODUCED, ...values }, record).join('\n');

    assert.match(problems({ hypotheses: REPRODUCED.hypotheses.slice(0, 2) }), /3 at least/);
    assert.match(problems({ hypotheses: REPRODUCED.hypotheses.map((entry) => ({ ...entry, status: 'untested' })) }), /none is confirmed/);
    assert.match(problems({ hypotheses: [...REPRODUCED.hypotheses, { text: 'x', prediction: '', status: 'maybe' }] }), /hypotheses\[3\]\.prediction[\s\S]*hypotheses\[3\]\.status/);
    assert.match(problems({ cause: { text: 'it', at: ['somewhere in main'] } }), /cause\.at/);
    assert.match(problems({ seam: { verdict: 'exists', why: 'reached' } }), /seam\.at/);
    assert.match(problems({ seam: { verdict: 'maybe' } }), /seam\.verdict/);
    assert.match(problems({ minimized: '' }), /"minimized"/);
    assert.match(problems({ reported: ' ' }), /"reported"/);
  });

  test('not reproduced: what was tried, why not here, and the comment — and nothing confirmed', () => {
    const values = { reported: 'q', tried: ['a loop on macOS'], why: 'needs Windows with Hyper-V', established: ['it is not the poll'], needed: ['the log after resume'] };
    assert.deepEqual(diagnosis.problemsOf('not-reproduced', values, { loops: [], outcomes: [] }), []);
    assert.match(diagnosis.problemsOf('not-reproduced', { ...values, needed: [] }, { loops: [], outcomes: [] }).join('\n'), /"needed"/);
    assert.match(
      diagnosis.problemsOf('not-reproduced', { ...values, hypotheses: [{ text: 't', prediction: 'p', status: 'confirmed' }] }, { loops: [], outcomes: [] }).join('\n'),
      /nothing is confirmed without a loop/,
    );
  });

  test('out of the repository: the component and the versions; and waived is never recorded here', () => {
    assert.deepEqual(diagnosis.problemsOf('out-of-repo', { reported: 'q', cause: { text: 'the podman 6 client against a 5.8 machine' } }, { loops: [], outcomes: [] }), []);
    assert.match(diagnosis.problemsOf('out-of-repo', { reported: 'q' }, { loops: [], outcomes: [] }).join('\n'), /cause\.text/);
    assert.match(diagnosis.problemsOf('waived', {}, { loops: [], outcomes: [] }).join('\n'), /pdkit diagnosis waive/);
    assert.match(diagnosis.problemsOf('fixed', {}, { loops: [], outcomes: [] }).join('\n'), /expected reproduced, not-reproduced, out-of-repo/);
  });
});

describe('recording an outcome', () => {
  test('appended, journaled, and rendered by the template whole', async () => {
    const issue = 7102;
    await diagnosis.addLoop({ issue, id: 'L1', command: 'node loop.mjs', symptom: 'Stopped', captures: [run(1, 'status: Stopped'), run(1, 'status: Stopped'), run(0)], home });

    const recorded = await diagnosis.recordOutcome({ issue, outcome: 'reproduced', values: REPRODUCED, home });
    assert.equal(recorded.ok, true);
    assert.equal(recorded.entry.loop, 'L1', 'the latest loop red over enough runs, when none is named');
    assert.equal(diagnosis.current(await diagnosis.read(issue, { home }))?.outcome, 'reproduced');

    const journal = await readJournal({ issue }, { home });
    assert.match(journal.find((entry) => entry.event === 'diagnosed')?.detail ?? '', /reproduced: L1 red on its symptom in 2 of 3; cause at packages\/main\/src\/status\.ts:120; seam exists/);

    const text = await render('diagnosis', /** @type {any} */ (diagnosis.renderValues(issue, recorded.record)));
    assert.deepEqual((await validateSections('diagnosis', text)).missing, []);
    assert.match(text, /L1: red on its symptom in 2 of 3 run\(s\)/);
    assert.match(text, /^ {4}status: Stopped$/m, 'the line that carries the symptom, quoted');
    assert.match(text, /1\. \[confirmed\] the status cache is not invalidated on resume/);
    assert.match(text, /At: packages\/main\/src\/status\.ts:120/);
  });

  test('a diagnosis taken again keeps the earlier one, and the last is the diagnosis', async () => {
    const issue = 7103;
    const values = { reported: 'q', tried: ['a'], why: 'b', established: ['c'], needed: ['d', 'e'] };
    await diagnosis.recordOutcome({ issue, outcome: 'not-reproduced', values, home });
    const second = await diagnosis.recordOutcome({ issue, outcome: 'out-of-repo', values: { reported: 'q', cause: { text: 'the host' } }, home });
    assert.equal(second.ok, true);
    assert.deepEqual(second.record.outcomes.map((entry) => entry.outcome), ['not-reproduced', 'out-of-repo']);
  });

  test('the comment to the reporter, in the form the person edits', async () => {
    const issue = 7104;
    const recorded = await diagnosis.recordOutcome({
      issue,
      outcome: 'not-reproduced',
      values: { reported: 'q', tried: ['twenty resumes on macOS'], why: 'only seen on Windows', established: ['the status poll is not it'], needed: ['your podman version', 'the log after resume'] },
      home,
    });
    const text = await render('diagnosis', /** @type {any} */ (diagnosis.renderValues(issue, /** @type {any} */ (recorded).record)));
    assert.match(text, /\*\*What we've established so far\*\*\n\n- the status poll is not it\n\n\*\*What we still need from you\*\*\n\n1\. your podman version\n2\. the log after resume/);
    assert.match(text, /Why not here: only seen on Windows/);
  });

  test("a waiver takes the person's reason, and journals it", async () => {
    const issue = 7105;
    assert.match((/** @type {any} */ (await diagnosis.waive({ issue, reason: '  ', home }))).error, /--reason/);
    const waived = await diagnosis.waive({ issue, reason: 'the reporter attached a trace that shows it', home });
    assert.equal(waived.ok, true);
    const journal = await readJournal({ issue }, { home });
    assert.equal(journal.at(-1)?.detail, 'waived: the reporter attached a trace that shows it');
  });
});

describe('the move to planned', () => {
  test('a bug never planned is held in triaged until a diagnosis is recorded', async () => {
    await triaged(7110, 'bug');

    const refused = await transition(7110, 'planned', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? '', /issue 7110 is a bug, and nothing has reproduced it yet/);
    assert.match(refused.error ?? '', /Run: \/pd:diagnose 7110/);
    assert.match(refused.error ?? '', /pdkit diagnosis waive --issue 7110 --reason/);
    assert.equal((await readState(7110, { home })).state, 'triaged');

    // Any outcome lets it go: the waiver is one.
    await diagnosis.waive({ issue: 7110, reason: 'reproduced by the reporter with a trace', home });
    assert.equal((await transition(7110, 'planned', { home })).ok, true);
  });

  test('a loop alone is not a diagnosis', async () => {
    await triaged(7111, 'bug');
    await diagnosis.addLoop({ issue: 7111, id: 'L1', command: 'c', symptom: 's', captures: [run(0)], home });
    assert.equal((await transition(7111, 'planned', { home })).ok, false);
  });

  test('nothing but a bug is held, and not on the quickfix route', async () => {
    await triaged(7112, 'feature');
    assert.equal((await transition(7112, 'planned', { home })).ok, true);

    await triaged(7113, 'bug', 'quickfix');
    assert.equal((await transition(7113, 'quickfix', { home })).ok, true);
  });

  // The moves the issues in progress can make today, each of them kept.
  test('a bug planned before moves back to planned as it did', async () => {
    await triaged(7114, 'feature');
    assert.equal((await transition(7114, 'planned', { home })).ok, true);
    await writeFile(join(home, 'issues', '7114', 'issue.md'), '- Nature: bug\n');
    assert.equal((await transition(7114, 'triaged', { home, reason: 'back to triage' })).ok, true);
    assert.equal((await transition(7114, 'planned', { home })).ok, true);
  });

  test('an answered bug goes back to planned for product work as it did', async () => {
    await triaged(7115, 'bug');
    await mkdir(join(home, 'issues', '7115', 'validation'), { recursive: true });
    await writeFile(join(home, 'issues', '7115', 'validation', 'V1.md'), '# RECEIPT V1\n');
    assert.equal((await transition(7115, 'answered', { home, reason: 'a workaround' })).ok, true);
    assert.equal((await transition(7115, 'planned', { home })).ok, true);
  });

  // The rework waits for triage to record the route again, as any rework now
  // does (lib/state/entry.js); after it, no diagnosis is asked for.
  test('an adopted bug reworked back to triage moves to planned as it did, once triage has recorded the route', async () => {
    assert.equal((await adopt(7116, { state: 'pr-open', reason: 'predates the plugin', home })).ok, true);
    assert.equal((await transition(7116, 'triaged', { home, reason: 'rework: the approach' })).ok, true);
    await writeFile(join(home, 'issues', '7116', 'issue.md'), '- Nature: bug\n');
    assert.equal((await allocateRequirement(7116, { home })).ok, true, 'the objection, allocated in triage\'s record step');
    assert.equal((await transition(7116, 'triaged', { home, route: 'standard', reason: 'the objection as a requirement; Q1 decided' })).ok, true);
    const moved = await transition(7116, 'planned', { home });
    assert.equal(moved.ok, true, moved.error);
  });
});

describe('what runs next', () => {
  const triagedRecord = { issue: 7120, state: 'triaged', route: 'standard', history: [] };

  test('a bug due a diagnosis goes to /pd:diagnose, and to /pd:plan once one is recorded', () => {
    assert.equal(nextSkill(triagedRecord, { diagnosis: { due: true, outcome: null } }), 'diagnose');
    assert.match(nextStep(triagedRecord, { diagnosis: { due: true, outcome: null } }) ?? '', /^\/pd:diagnose 7120 — a bug, and nothing has reproduced it yet/);
    for (const outcome of ['reproduced', 'not-reproduced', 'waived']) {
      assert.equal(nextStep(triagedRecord, { diagnosis: { due: true, outcome } }), '/pd:plan 7120', outcome);
    }
  });

  test('a cause outside the repository goes back to /pd:diagnose for the answer', () => {
    assert.match(nextStep(triagedRecord, { diagnosis: { due: true, outcome: 'out-of-repo' } }) ?? '', /^\/pd:diagnose 7120 — the cause is outside this repository/);
  });

  // Until the answer is given. After it, what brings the issue back to
  // `triaged` is the product work the answer implied, and that is planned.
  test('a cause outside the repository, once answered, is not sent back for another answer', () => {
    const context = { diagnosis: { due: false, outcome: 'out-of-repo', answered: true } };
    assert.equal(nextSkill(triagedRecord, context), 'plan');
    assert.equal(nextStep(triagedRecord, context), '/pd:plan 7120');
  });

  test('a bug answered after its diagnosis comes back for the product work: planned, not diagnosed again', async () => {
    await triaged(7122, 'bug');
    const recorded = await diagnosis.recordOutcome({ issue: 7122, outcome: 'out-of-repo', values: { reported: 'q', cause: { text: 'the podman 6 client against a 5.8 machine' } }, home });
    assert.equal(recorded.ok, true);
    await mkdir(join(home, 'issues', '7122', 'validation'), { recursive: true });
    await writeFile(join(home, 'issues', '7122', 'validation', 'V1.md'), '# RECEIPT V1\n');
    assert.equal((await transition(7122, 'answered', { home, reason: 'version skew' })).ok, true);
    assert.equal((await transition(7122, 'triaged', { home, route: 'standard', reason: 'warn on the skew; Q1 decided' })).ok, true);

    const record = await readState(7122, { home });
    const context = await nextContext(record, { home });
    assert.deepEqual(context.diagnosis, { due: false, outcome: 'out-of-repo', answered: true });
    assert.equal(nextStep(record, context), '/pd:plan 7122');
    assert.equal((await transition(7122, 'planned', { home })).ok, true);
  });

  test('a bug triage answered itself, back for the product work, is not held for a diagnosis', async () => {
    await mkdir(join(home, 'issues', '7123', 'validation'), { recursive: true });
    await writeFile(join(home, 'issues', '7123', 'validation', 'V1.md'), '# RECEIPT V1\n');
    assert.equal((await transition(7123, 'answered', { home, reason: 'version skew' })).ok, true);
    // Triage's record step, for the product work: the R-IDs, issue.md, the move.
    assert.equal((await allocateRequirement(7123, { home })).ok, true);
    await writeFile(join(home, 'issues', '7123', 'issue.md'), '# ISSUE 7123: a title\n\n- Route: standard\n- Nature: bug\n');
    assert.equal((await transition(7123, 'triaged', { home, route: 'standard', reason: 'warn on the skew; Q1 decided' })).ok, true);

    const record = await readState(7123, { home });
    assert.equal(nextStep(record, await nextContext(record, { home })), '/pd:plan 7123');
    assert.equal((await transition(7123, 'planned', { home })).ok, true);
  });

  test('the quickfix route and a feature are as they were', () => {
    assert.equal(nextStep({ ...triagedRecord, route: 'quickfix' }, { diagnosis: { due: false, outcome: null } }), '/pd:quickfix 7120');
    assert.equal(nextStep(triagedRecord, { diagnosis: { due: false, outcome: null } }), '/pd:plan 7120');
    assert.equal(nextStep(triagedRecord), '/pd:plan 7120', 'with no facts, the machine alone');
  });

  test('the context is read for triaged and for no other state', async () => {
    await triaged(7121, 'bug');
    const record = await readState(7121, { home });
    assert.deepEqual((await nextContext(record, { home })).diagnosis, { due: true, outcome: null, answered: false });
    assert.equal((await nextContext({ ...record, state: 'planned' }, { home })).diagnosis, undefined);
  });
});

describe('pdkit diagnosis', () => {
  let repo;
  let trees;
  const env = () => ({ ...process.env, PDKIT_HOME: home });

  // `--repo` as well as the directory: the repository's .pdkit.yaml, which
  // puts the trees beside the fixture rather than in a shared pd-worktrees, is
  // read from the repository --repo names.
  async function pdkit(...args) {
    try {
      const { stdout, stderr } = await exec(process.execPath, [BIN, ...args, '--repo', repo], { cwd: repo, env: env(), encoding: 'utf8' });
      return { code: 0, stdout, stderr };
    } catch (error) {
      return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
    }
  }

  before(async () => {
    repo = await initRepo('pdkit-diagnosis-repo-');
    trees = join(dirname(repo), `${basename(repo)}-trees`);
    await writeFiles(repo, {
      // Red on even runs: a bug that shows half the time, and a rate to pin.
      'loop.mjs':
        "import { existsSync, readFileSync, writeFileSync } from 'node:fs';\n" +
        "const n = existsSync('count') ? Number(readFileSync('count', 'utf8')) : 0;\n" +
        "writeFileSync('count', String(n + 1));\n" +
        "if (n % 2 === 0) { console.log('status: Stopped (expected Running)'); process.exit(1); }\n",
      '.gitignore': '.pdkit.yaml\n',
    });
    await commitAll(repo, 'chore: seed');
    await writeFile(join(repo, '.pdkit.yaml'), `worktrees:\n  root: ${trees}\n`);
  });

  after(async () => {
    await cleanup(repo, trees);
  });

  test('refused for an issue triage never read', async () => {
    const refused = await pdkit('diagnosis', 'start', '--issue', '7130');
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /issue 7130 has no record — \/pd:triage 7130 comes first/);
  });

  test('start, run, record, show: the repro tree, the loop pdkit ran, the outcome', async () => {
    await triaged(7131, 'bug');

    const started = await pdkit('diagnosis', 'start', '--issue', '7131');
    assert.equal(started.code, 0, started.stderr);
    assert.match(started.stdout, new RegExp(`^${join(trees, 'repro-DESKTOP-7131').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`));
    assert.match(started.stdout, /detached at main/);

    const again = await pdkit('diagnosis', 'start', '--issue', '7131');
    assert.match(again.stdout, /\(already there\)/);

    const ran = await pdkit('diagnosis', 'run', '--issue', '7131', '--command', 'node loop.mjs', '--symptom', 'expected Running', '--runs', '4');
    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /^L1: red on the symptom in 2 of 4 run\(s\)\n {2}run 1 kept whole: /);

    const kept = await readFile(join(home, 'issues', '7131', 'diagnosis', 'L1.md'), 'utf8');
    assert.equal(validateReceipt(kept).ok, true, 'the kept run is a capture, digest and all');
    assert.equal(validateReceipt(kept).exitCode, 1);

    const values = join(home, 'values-7131.json');
    await writeFile(values, JSON.stringify(REPRODUCED));
    const recorded = await pdkit('diagnosis', 'record', '--issue', '7131', '--outcome', 'reproduced', '--values', values);
    assert.equal(recorded.code, 0, recorded.stderr);
    assert.match(recorded.stdout, /diagnosis\.md\n {2}reproduced, recorded /);
    assert.match(recorded.stdout, /next: \/pd:plan 7131/);

    const shown = await pdkit('diagnosis', 'show', '--issue', '7131');
    assert.match(shown.stdout, /^issue 7131: a bug, diagnosed before it is planned\n {2}L1 {2}red on the symptom in 2 of 4 {2}node loop\.mjs\n {2}reproduced, recorded /);

    const journal = await readJournal({ issue: 7131 }, { home });
    assert.deepEqual(
      journal.filter((entry) => ['diagnosis-started', 'diagnosed'].includes(entry.event)).map((entry) => entry.event),
      ['diagnosis-started', 'diagnosis-started', 'diagnosed'],
    );
    assert.equal((await transition(7131, 'planned', { home })).ok, true);
  });

  test('refused without the symptom, and with nowhere to run', async () => {
    await triaged(7132, 'bug');
    const unsymptomed = await pdkit('diagnosis', 'run', '--issue', '7132', '--command', 'node loop.mjs');
    assert.match(unsymptomed.stderr, /--symptom "<text a red run prints>" are required/);

    const treeless = await pdkit('diagnosis', 'run', '--issue', '7132', '--command', 'node loop.mjs', '--symptom', 'x');
    assert.match(treeless.stderr, /issue 7132 has no repro tree — pdkit diagnosis start --issue 7132/);

    const unreproduced = join(home, 'values-7132.json');
    await writeFile(unreproduced, JSON.stringify(REPRODUCED));
    const refused = await pdkit('diagnosis', 'record', '--issue', '7132', '--outcome', 'reproduced', '--values', unreproduced);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /nothing was recorded:\n {2}✘ no loop went red/);
  });

  test('waive renders the waiver, and the issue may be planned', async () => {
    await triaged(7133, 'bug');
    const waived = await pdkit('diagnosis', 'waive', '--issue', '7133', '--reason', 'the reporter bisected it to one commit');
    assert.equal(waived.code, 0, waived.stderr);
    assert.match(await readFile(join(home, 'issues', '7133', 'diagnosis.md'), 'utf8'), /## Waiver\n\n(?:<!--[\s\S]*?-->\n)?the reporter bisected it to one commit/);
    assert.equal((await transition(7133, 'planned', { home })).ok, true);
  });
});
