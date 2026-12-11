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

// `pdkit issue rework` and `pdkit issue escalate`, the two commands that send
// an issue back to triage, each from the states of its own situation; and the
// way back neither takes, before /pd:quickfix has run, where triage clears the
// quickfix route itself.
//
// The machine has the edge to `triaged` from more states than either command
// is for, and both took whichever edge they found: an escalation from an open
// pull request went down as a rework whose reason said "escalated from
// quickfix", and a rework from a plan wrote "rework: …" on an issue with no
// pull request. So a refusal here is held to what did not happen as well — the
// record and the journal as they were — and each command still moves from its
// own states.

import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { read as readJournal } from '../lib/journal.js';
import { allocateRequirement, read, transition } from '../lib/state.js';
import { approvablePlan } from './helpers/approvable-plan.js';
import { preflightGreen } from './helpers/preflight-evidence.js';

const exec = promisify(execFile);
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');

let home;
const homes = [];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-back-to-triage-'));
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
 * A move a fixture makes on its way to the state a test is about; one the
 * machine refuses is the fixture's mistake, said as that.
 *
 * @param {number} issue
 * @param {string} to
 * @param {object} [meta]
 */
async function move(issue, to, meta = {}) {
  const result = await transition(issue, /** @type {any} */ (to), { home, ...meta });
  assert.equal(result.ok, true, `fixture: ${result.error}`);
}

/** @param {number} issue */
async function quickfix(issue) {
  await move(issue, 'triaged', { route: 'quickfix', reason: 'a one-line fix' });
  await move(issue, 'quickfix');
}

/** @param {number} issue */
async function planned(issue) {
  await move(issue, 'triaged', { route: 'standard', reason: 'a feature' });
  assert.equal((await allocateRequirement(issue, { home })).ok, true);
  await move(issue, 'planned');
}

/** @param {number} issue */
async function prOpen(issue) {
  await quickfix(issue);
  await preflightGreen(issue, { home });
  await move(issue, 'preflight-green');
  await move(issue, 'pr-open');
}

/** @param {number} issue */
async function reviewInProgress(issue) {
  await prOpen(issue);
  await move(issue, 'review-in-progress', { reason: 'the round on the pull request' });
}

/**
 * What a refusal must leave as it was: the record, and the journal's entries
 * for the issue.
 *
 * @param {number} issue
 */
async function snapshot(issue) {
  return { record: await read(issue, { home }), journal: await readJournal({ issue }, { home }) };
}

describe('escalate runs from quickfix, and from nowhere else', () => {
  test('from quickfix it sends the issue back to triage, with the route cleared', async () => {
    await quickfix(9101);

    const result = await pdkit('issue', 'escalate', '9101');
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /issue 9101: quickfix -> triaged, route cleared/);
    // Triage runs again, and only it allocates the R-IDs the route had none
    // of: the command names the step `pdkit next` names, not planning.
    const next = await pdkit('next', '9101');
    assert.match(next.stdout, /^\/pd:triage 9101 — the quickfix was escalated/);
    assert.ok(result.stdout.split('\n').includes(`  next: ${next.stdout.trimEnd()}`), result.stdout);

    const record = await read(9101, { home });
    assert.equal(record.state, 'triaged');
    assert.equal(record.route, null);
    assert.deepEqual(
      { from: record.history.at(-1).from, to: record.history.at(-1).to, reason: record.history.at(-1).reason },
      { from: 'quickfix', to: 'triaged', reason: 'escalated from quickfix' },
    );
    const last = (await readJournal({ issue: 9101 }, { home })).at(-1);
    assert.equal(last.event, 'triaged');
    assert.match(last.detail, /escalated from quickfix/);
  });

  // From an open pull request the edge back is a rework's, and the rework rule
  // asked only for a reason, which escalate's default supplied: the issue went
  // down as a rework the person never wrote a reason for.
  for (const [name, walk, issue] of /** @type {const} */ ([
    ['pr-open', prOpen, 9102],
    ['review-in-progress', reviewInProgress, 9103],
  ])) {
    test(`from ${name} it is refused, nothing moved and nothing journaled, and the rework is named`, async () => {
      await walk(issue);
      const before = await snapshot(issue);

      const result = await pdkit('issue', 'escalate', String(issue));
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, new RegExp(`issue ${issue} is ${name}`));
      assert.match(result.stderr, /escalate is for a quickfix that outgrew its thresholds: it runs from quickfix/);
      assert.match(result.stderr, /Nothing moved/);
      assert.match(result.stderr, new RegExp(`pdkit issue rework ${issue} --reason`));

      assert.deepEqual(await snapshot(issue), before);
    });
  }

  // Nothing sends a plan to escalate: the edge back from `planned` is the
  // person's own move, and a quickfix's default reason on it would be a record
  // of something that did not happen.
  test("from planned it is refused, and going back from a plan is named as the person's own move", async () => {
    await planned(9104);
    const before = await snapshot(9104);

    const result = await pdkit('issue', 'escalate', '9104', '--reason', 'the plan is bigger than the issue');
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /issue 9104 is planned/);
    assert.match(result.stderr, /it runs from quickfix/);
    assert.match(result.stderr, /pdkit state 9104 --to triaged --reason/);

    assert.deepEqual(await snapshot(9104), before);
  });

  // escalate printed the machine's refusal and nothing else, so from a state
  // with no edge back it named no way back at all.
  test('from a state with no edge back, the refusal names the way back', async () => {
    await move(9105, 'triaged', { route: 'standard', reason: 'a feature' });
    await approvablePlan(9105, { home });
    await move(9105, 'planned');
    await move(9105, 'plan-approved', { approvedBy: 'maintainer1' });
    const before = await snapshot(9105);

    const result = await pdkit('issue', 'escalate', '9105');
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /issue 9105 is plan-approved/);
    assert.match(result.stderr, /pdkit rollback 9105 /);
    assert.match(result.stderr, /pdkit reset 9105 /);

    assert.deepEqual(await snapshot(9105), before);
  });
});

describe('rework runs from an open pull request, and from nowhere else', () => {
  for (const [name, walk, issue] of /** @type {const} */ ([
    ['pr-open', prOpen, 9201],
    ['review-in-progress', reviewInProgress, 9202],
  ])) {
    test(`from ${name} it sends the issue back to triage with its reason, the route cleared`, async () => {
      await walk(issue);

      const result = await pdkit('issue', 'rework', String(issue), '--reason', 'the maintainer wants it in the provider');
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, new RegExp(`issue ${issue}: ${name} -> triaged, route cleared`));

      const record = await read(issue, { home });
      assert.equal(record.state, 'triaged');
      assert.equal(record.route, null);
      assert.equal(record.requirements.frozen, false);
      assert.equal(record.history.at(-1).reason, 'rework: the maintainer wants it in the provider');
    });
  }

  // The move was accepted from a plan, so a rework went on record for an issue
  // with no pull request; the refusal after a refused move came too late.
  test('from planned it is refused before any move, with or without a reason', async () => {
    await planned(9203);
    const before = await snapshot(9203);

    const result = await pdkit('issue', 'rework', '9203', '--reason', 'the critic disliked the design');
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /issue 9203 is planned/);
    assert.match(result.stderr, /rework is for a pull request the review rejected: it runs from pr-open or review-in-progress/);
    assert.match(result.stderr, /Nothing moved/);
    assert.match(result.stderr, /\/pd:plan 9203/);
    assert.match(result.stderr, /pdkit state 9203 --to triaged --reason/);
    assert.deepEqual(await snapshot(9203), before);

    // Where it starts is asked first: a reason written for a move that is not
    // this command's would be written for nothing.
    const bare = await pdkit('issue', 'rework', '9203');
    assert.notEqual(bare.code, 0);
    assert.match(bare.stderr, /issue 9203 is planned/);
    assert.doesNotMatch(bare.stderr, /--reason "<what the review rejected>" is required/);
    assert.deepEqual(await snapshot(9203), before);
  });

  test('from quickfix it is refused, and the escalation is named', async () => {
    await quickfix(9204);
    const before = await snapshot(9204);

    const result = await pdkit('issue', 'rework', '9204', '--reason', 'too big');
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /issue 9204 is quickfix/);
    assert.match(result.stderr, /pdkit issue escalate 9204/);

    assert.deepEqual(await snapshot(9204), before);
  });
});

// Before /pd:quickfix has run there is no fix to escalate, and the way back to
// triage is the third: /pd:triage, on the person's yes, clears the route and
// chooses it again. The move to `planned` took the issue into a plan the
// quickfix route could never approve — no R-IDs to freeze — and escalate,
// typed there, named the rollback and the reset, which start the work over.
describe('before /pd:quickfix, the route is chosen again by triage', () => {
  test('state --to planned is refused on the quickfix route, naming /pd:quickfix and /pd:triage', async () => {
    await move(9301, 'triaged', { route: 'quickfix', reason: 'a one-line fix' });
    const before = await snapshot(9301);

    const result = await pdkit('state', '9301', '--to', 'planned');
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /issue 9301 is on the quickfix route/);
    assert.match(result.stderr, /\/pd:quickfix 9301/);
    assert.match(result.stderr, /\/pd:triage 9301/);
    assert.doesNotMatch(result.stderr, /pdkit rollback|pdkit reset/);

    assert.deepEqual(await snapshot(9301), before);
  });

  for (const [action, issue] of /** @type {const} */ ([
    ['escalate', 9302],
    ['rework', 9303],
  ])) {
    test(`${action} from triaged on the quickfix route is refused, and /pd:triage is named`, async () => {
      await move(issue, 'triaged', { route: 'quickfix', reason: 'a one-line fix' });
      const before = await snapshot(issue);

      const result = await pdkit('issue', action, String(issue), '--reason', 'bigger than it looked');
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, new RegExp(`issue ${issue} is triaged`));
      assert.match(result.stderr, /Nothing moved/);
      assert.match(result.stderr, new RegExp(`/pd:triage ${issue}\\b`));
      assert.doesNotMatch(result.stderr, /pdkit rollback|pdkit reset/);

      assert.deepEqual(await snapshot(issue), before);
    });
  }

  test('the move that clears the route names /pd:triage next', async () => {
    await move(9304, 'triaged', { route: 'quickfix', reason: 'a one-line fix' });

    const result = await pdkit('state', '9304', '--to', 'triaged', '--reason', 'planned after all');
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /issue 9304: triaged -> triaged/);
    assert.match(result.stdout, /next: \/pd:triage 9304 — the quickfix route was cleared with no code written/);
    assert.equal((await read(9304, { home })).route, null);
  });
});

// From `answered`, the product work the answer implied goes back to triage
// through triage itself: its record step takes the edge and records the
// route. Neither command is for it, and with the edge there the machine's
// refusal for want of a route named nothing at all.
describe('from answered, the way back to triage is /pd:triage', () => {
  for (const [action, issue] of /** @type {const} */ ([
    ['rework', 9401],
    ['escalate', 9402],
  ])) {
    test(`${action} from answered is refused, and /pd:triage is named`, async () => {
      await mkdir(join(home, 'issues', String(issue), 'validation'), { recursive: true });
      await writeFile(join(home, 'issues', String(issue), 'validation', 'V1.md'), '# RECEIPT V1\n');
      await move(issue, 'answered', { reason: 'version skew' });
      const before = await snapshot(issue);

      const result = await pdkit('issue', action, String(issue), '--reason', 'the product should warn');
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, new RegExp(`issue ${issue} is answered`));
      assert.match(result.stderr, /Nothing moved/);
      assert.match(result.stderr, new RegExp(`From answered, the product work the answer implied goes back to triage through triage itself`));
      assert.match(result.stderr, new RegExp(`/pd:triage ${issue}\\b`));
      assert.doesNotMatch(result.stderr, /pdkit rollback|pdkit reset/);

      assert.deepEqual(await snapshot(issue), before);
    });
  }
});
