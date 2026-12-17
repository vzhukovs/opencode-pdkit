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

// Tests for lib/state.js.
//
// canTransition and the TRANSITIONS table are real code already, so most of
// this file is a real test rather than a contract. That is deliberate: the
// transition table is the thing that makes "the gate only opens from
// preflight-green" a property of the system instead of a promise, and a typo in
// it would be invisible until the wrong push succeeded.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import * as stateModule from '../lib/state.js';
import {
  TRANSITIONS,
  GATE_ELIGIBLE,
  JOIN_ELIGIBLE,
  MATERIALIZE_ELIGIBLE,
  adopt,
  allocateCounter,
  allocateRequirement,
  amendRequirements,
  amendedRequirements,
  canTransition,
  checkTransition,
  dropTasks,
  exists,
  freezeRequirements,
  movesFrom,
  nextSkill,
  nextStep,
  read,
  setOwns,
  transition,
} from '../lib/state.js';
import { read as readJournal } from '../lib/journal.js';
import { BODY_DEPENDENT, CHECK_IDS } from '../lib/preflight/index.js';
import { write } from '../lib/preflight/record.js';
import { ENTRY_RULES } from '../lib/state/entry.js';
import * as selfReview from '../lib/self-review.js';
import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed, skillReport } from './helpers/audit-review.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { VALIDATED_TREE, validationFinished } from './helpers/validation-record.js';

let home;

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-state-'));
});

after(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('transition table integrity', () => {
  test('every target state is itself a known state', () => {
    const known = new Set(Object.keys(TRANSITIONS));
    for (const [from, targets] of Object.entries(TRANSITIONS)) {
      for (const to of targets) {
        assert.ok(known.has(to), `${from} -> ${to}: "${to}" is not a state`);
      }
    }
  });

  test('terminal states have no way out', () => {
    assert.deepEqual(TRANSITIONS.merged, []);
    assert.deepEqual(TRANSITIONS.abandoned, []);
  });

  test('every non-terminal state is reachable from new', () => {
    const reached = new Set(['new']);
    const queue = ['new'];
    while (queue.length) {
      for (const next of TRANSITIONS[queue.shift()]) {
        if (!reached.has(next)) {
          reached.add(next);
          queue.push(next);
        }
      }
    }
    for (const state of Object.keys(TRANSITIONS)) {
      assert.ok(reached.has(state), `${state} is unreachable from new`);
    }
  });

  test('gate-eligible states exist in the table, for every kind of write', () => {
    for (const [kind, states] of Object.entries(GATE_ELIGIBLE)) {
      assert.ok(states.length > 0, `${kind} can never be issued`);
      for (const state of states) {
        assert.ok(state in TRANSITIONS, `${state} is gate-eligible for ${kind} but not a state`);
      }
    }
  });

  test('join- and materialize-eligible states exist in the table', () => {
    for (const [name, states] of Object.entries({ JOIN_ELIGIBLE, MATERIALIZE_ELIGIBLE })) {
      assert.ok(states.length > 0, `${name} is empty`);
      for (const state of states) {
        assert.ok(state in TRANSITIONS, `${state} is in ${name} but not a state`);
      }
    }
  });
});

// The conditions for entering a state are a list, in the order their refusals
// are reported. What each one refuses is covered where the rule is exercised;
// this only holds the shape a seventeenth rule has to take.
describe('the conditions for entering a state', () => {
  test('are sixteen rules, each saying when it applies and what it refuses', () => {
    assert.equal(ENTRY_RULES.length, 16);
    for (const rule of ENTRY_RULES) {
      assert.equal(typeof rule.applies, 'function');
      assert.equal(typeof rule.refuse, 'function');
    }
  });
});

describe('canTransition', () => {
  test('allows the documented path', () => {
    assert.equal(canTransition('new', 'triaged'), true);
    assert.equal(canTransition('preflight-green', 'pr-open'), true);
    assert.equal(canTransition('pr-open', 'merged'), true);
  });

  // The point of the machine: no shortcut from triage to an open PR, however
  // convinced anything is that the change is trivial.
  test('refuses to skip the middle', () => {
    assert.equal(canTransition('triaged', 'pr-open'), false);
    assert.equal(canTransition('planned', 'implemented'), false);
    assert.equal(canTransition('new', 'merged'), false);
  });

  test('refuses to leave a terminal state', () => {
    assert.equal(canTransition('merged', 'pr-open'), false);
    assert.equal(canTransition('abandoned', 'triaged'), false);
  });

  // `new` is left by the three moves a triage ends in, and by nothing else: a
  // route chosen, an answer instead of a diff, an issue not to be worked on.
  // None of them starts the work halfway, which is what a reset relies on when
  // it leaves an issue at `new`.
  test('new is left only by the moves a triage ends in', () => {
    assert.deepEqual(TRANSITIONS.new, ['triaged', 'answered', 'abandoned']);
    assert.deepEqual(movesFrom('new'), ['triaged', 'answered', 'abandoned']);
    for (const to of ['quickfix', 'planned', 'plan-approved', 'resolved']) {
      assert.equal(canTransition('new', to), false, `new -> ${to}`);
    }
  });

  test('an unknown state is not a crash', () => {
    assert.equal(canTransition('nonsense', 'triaged'), false);
  });

  test('the quickfix route still passes through preflight-green', () => {
    assert.equal(canTransition('triaged', 'quickfix'), true);
    assert.equal(canTransition('quickfix', 'preflight-green'), true);
    assert.equal(canTransition('quickfix', 'pr-open'), false);
  });

  // Escalation: a quickfix that outgrew its thresholds goes back to triage
  // rather than sideways into planning, so requirements are rebuilt from the
  // issue instead of from the diff that already exists.
  test('quickfix can only escalate backwards to triaged', () => {
    assert.equal(canTransition('quickfix', 'triaged'), true);
    assert.equal(canTransition('quickfix', 'planned'), false);
  });
});

describe('persistence', () => {
  // Reading an issue nobody has touched must not create anything: a state
  // directory that appears because someone looked at it makes "which issues am
  // I working on" unanswerable.
  test('an unknown issue reads as new without being created', async () => {
    const record = await read(101, { home });
    assert.equal(record.state, 'new');
    assert.equal(record.createdAt, null);
    assert.equal(await exists(101, { home }), false);
  });

  test('read returns the stored record', async () => {
    await transition(101, 'triaged', { home, reason: 'bug, standard' });

    const record = await read(101, { home });
    assert.equal(record.state, 'triaged');
    assert.equal(record.issue, 101);
    assert.ok(record.createdAt);
    assert.deepEqual(
      record.history.map((step) => `${step.from}->${step.to}`),
      ['new->triaged'],
    );
  });

  test('transition rejects a move the table forbids', async () => {
    const result = await transition(101, 'merged', { home });
    assert.equal(result.ok, false);
    assert.match(result.error, /not an allowed transition/);
    // And the refusal changed nothing.
    assert.equal((await read(101, { home })).state, 'triaged');
  });

  test('an unknown target state is refused by name', async () => {
    const result = await transition(101, 'shipped-it', { home });
    assert.equal(result.ok, false);
    assert.match(result.error, /is not a state/);
  });

  test('an accepted transition lands in the journal', async () => {
    const entries = await readJournal({ issue: 101 }, { home });
    assert.deepEqual(
      entries.map((entry) => entry.event),
      ['triaged'],
    );
    assert.match(entries[0].detail, /bug, standard/);
  });

  test('approvals are recorded with who gave them', async () => {
    await approvablePlan(101, { home });
    await transition(101, 'planned', { home });
    await transition(101, 'plan-approved', { home, approvedBy: 'human' });

    const record = await read(101, { home });
    assert.equal(record.approvals['plan-approved'].by, 'human');
    assert.ok(record.approvals['plan-approved'].at);
  });

  test('a corrupted record is an error, not an empty state', async () => {
    await mkdir(join(home, 'issues', '102'), { recursive: true });
    await writeFile(join(home, 'issues', '102', 'state.json'), '{ not json');

    await assert.rejects(() => read(102, { home }), /not readable JSON/);
  });
});

describe('the route', () => {
  test('taking the quickfix route records it', async () => {
    await transition(201, 'triaged', { home });
    await transition(201, 'quickfix', { home });
    assert.equal((await read(201, { home })).route, 'quickfix');
  });

  // Escalation has to clear the route, or an issue that outgrew quickfix could
  // never allocate the R-IDs it now needs.
  test('escalating back to triage clears it', async () => {
    await transition(201, 'triaged', { home, reason: 'outgrew the thresholds' });
    assert.equal((await read(201, { home })).route, null);
  });

  // A move to triaged that named no route, and no move back cleared one: the
  // plan records the standard route. After the escalation above, the move
  // waits for triage to choose the route again instead (below).
  test('planning records the standard route', async () => {
    await transition(205, 'triaged', { home });
    await allocateRequirement(205, { home });
    const moved = await transition(205, 'planned', { home });
    assert.equal(moved.ok, true, moved.error);
    assert.equal((await read(205, { home })).route, 'standard');
  });

  test('triage can name a route, and only a real one', async () => {
    await transition(202, 'triaged', { home, route: 'multi-slice' });
    await allocateRequirement(202, { home });
    assert.equal((await read(202, { home })).route, 'multi-slice');

    const refused = await transition(202, 'planned', { home, route: 'sideways' });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /not a route/);
  });

  // Overwriting it with `standard` would erase the one thing that makes this
  // issue's history legible: that the work has been tried before.
  test('planning keeps the route triage chose', async () => {
    assert.equal((await read(202, { home })).route, 'multi-slice');
    await transition(202, 'planned', { home });
    assert.equal((await read(202, { home })).route, 'multi-slice');
  });
});

describe('the redo route cannot skip the archaeology', () => {
  test('planning is refused until the previous attempt has been looked up', async () => {
    await transition(203, 'triaged', { home, route: 'redo' });
    await allocateRequirement(203, { home });

    const refused = await transition(203, 'planned', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /the previous attempt has not been looked up/);
    assert.match(refused.error, /pdkit issue history 203/);

    // And the issue did not move.
    assert.equal((await read(203, { home })).state, 'triaged');
  });

  test('the quickfix route is refused for the same reason', async () => {
    const refused = await transition(203, 'quickfix', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /has not been looked up/);
  });

  test('once the facts exist the route proceeds', async () => {
    // Written by `pdkit issue history`, and only from a real lookup: prose
    // cannot produce this file, which is what the ordering rests on.
    await mkdir(join(home, 'issues', '203'), { recursive: true });
    await writeFile(join(home, 'issues', '203', 'archaeology.json'), JSON.stringify({ issue: 203, attempt: null }));

    const moved = await transition(203, 'planned', { home });
    assert.equal(moved.ok, true);
    assert.equal((await read(203, { home })).route, 'redo');
  });

  test('nothing else is held up by it', async () => {
    await transition(204, 'triaged', { home, route: 'standard' });
    await allocateRequirement(204, { home });
    assert.equal((await transition(204, 'planned', { home })).ok, true);
  });
});

// Measured on #18284: a real, reproducible bug in podman-desktop whose cause is
// a version skew between the podman client and the machine it drives. Nothing
// in this repository to change, and a reproduction, a detector and a workaround
// to publish. Walking it through the machine as it stood produced "not finished
// — no pull request was ever opened", which is true and about nothing.
describe('an issue whose deliverable is an answer, not a diff', () => {
  const captured = async (issue) => {
    await mkdir(join(home, 'issues', String(issue), 'validation'), { recursive: true });
    await writeFile(join(home, 'issues', String(issue), 'validation', 'V1.md'), '# RECEIPT V1\n');
  };

  test('answered is refused while nothing has been captured', async () => {
    await transition(601, 'triaged', { home, route: 'standard' });

    const refused = await transition(601, 'answered', { home, reason: 'client/server skew' });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /nothing captured/);
    assert.match(refused.error, /pdkit validate attach/);
    assert.equal((await read(601, { home })).state, 'triaged');
  });

  test('and refused without a reason once it has been', async () => {
    await captured(601);

    const refused = await transition(601, 'answered', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /--reason is required/);
  });

  test('with both, the issue can say what it is', async () => {
    const moved = await transition(601, 'answered', { home, reason: 'version skew across the machine boundary' });
    assert.equal(moved.ok, true);
  });

  // The correction the measurement made to the design. The obvious move was a
  // terminal state meaning "settled without a diff", and the moment findings
  // are posted the issue is not settled — it is waiting on the reporter, which
  // is exactly where #18284 sits. The fourth exit takes the product work an
  // answer implies back to triage, which settles its requirements and route.
  test('answered is not terminal, and its exits are the four that happen', () => {
    assert.deepEqual(TRANSITIONS['answered'], ['resolved', 'planned', 'triaged', 'abandoned']);
  });

  test('resolved is terminal and is not merged', async () => {
    assert.deepEqual(TRANSITIONS['resolved'], []);

    const moved = await transition(601, 'resolved', { home, reason: 'the reporter confirmed' });
    assert.equal(moved.ok, true);
    assert.equal((await read(601, { home })).state, 'resolved');
    assert.equal((await transition(601, 'merged', { home })).ok, false, 'terminal is terminal');
  });

  // An answer that implies product work is not the end of the issue. Straight
  // back to planning over the R-IDs triage allocated before the answer; with
  // none, through triage (below).
  test('the other exit leads back to planning', async () => {
    await transition(602, 'triaged', { home, route: 'standard' });
    await allocateRequirement(602, { home });
    await captured(602);
    await transition(602, 'answered', { home, reason: 'environmental, and the product says nothing about it' });

    assert.equal((await transition(602, 'planned', { home })).ok, true);
  });

  test('nothing else has to be captured to move', async () => {
    await transition(603, 'triaged', { home, route: 'standard' });
    await allocateRequirement(603, { home });
    assert.equal((await transition(603, 'planned', { home })).ok, true, 'the demand belongs to `answered` alone');
  });
});

// /pd:triage runs on an issue in `new`, and two of its endings record no route:
// an issue not to be worked on, and an answer instead of a diff. Both moves
// were refused there, since `new` had `triaged` alone, and taking `triaged`
// first would have written a route nobody chose.
describe('a triage that ends without a route', () => {
  const captured = async (issue) => {
    await mkdir(join(home, 'issues', String(issue), 'validation'), { recursive: true });
    await writeFile(join(home, 'issues', String(issue), 'validation', 'V1.md'), '# RECEIPT V1\n');
  };

  test('an issue not to be worked on is abandoned from new, with its reason and no route', async () => {
    const moved = await transition(604, 'abandoned', { home, reason: 'a duplicate of an issue already fixed' });
    assert.equal(moved.ok, true, moved.error);

    const record = await read(604, { home });
    assert.equal(record.state, 'abandoned');
    assert.equal(record.route, null, 'no route was chosen, so none is recorded');
    assert.deepEqual(
      record.history.map((move) => `${move.from} -> ${move.to}: ${move.reason}`),
      ['new -> abandoned: a duplicate of an issue already fixed'],
    );
    const entries = await readJournal({ issue: 604 }, { home });
    assert.deepEqual(
      entries.map((entry) => `${entry.event}: ${entry.detail}`),
      ['abandoned: a duplicate of an issue already fixed'],
    );
  });

  test('an answer is recorded from new once something is captured, with what the answer is', async () => {
    await captured(605);

    const moved = await transition(605, 'answered', { home, reason: 'version skew between the client and the machine it drives' });
    assert.equal(moved.ok, true, moved.error);

    const record = await read(605, { home });
    assert.equal(record.state, 'answered');
    assert.equal(record.route, null, 'an answer is not a route');
    assert.deepEqual(record.history.map((move) => `${move.from} -> ${move.to}`), ['new -> answered']);
  });

  // The edge is new; the rule on entering `answered` is the one it always was.
  test('from new as from triaged, an answer is refused while nothing is captured, and nothing is written', async () => {
    const refused = await transition(606, 'answered', { home, reason: 'version skew' });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /nothing captured/);
    assert.match(refused.error, /pdkit validate attach --issue 606/);
    assert.equal(await exists(606, { home }), false, 'a refused move leaves no record behind');
  });

  test('and refused without a reason once something is', async () => {
    await captured(607);

    const refused = await transition(607, 'answered', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /--reason is required/);
    assert.equal((await read(607, { home })).state, 'new');
  });
});

// `abandoned` is terminal, and the line its move carries is all the history
// and the journal keep of why the work was dropped: /pd:retro reads it there.
// The skills and section 1 pass one with the move, and a move typed without
// it was accepted all the same. So the move is held to it from every state
// with an edge into it, read off TRANSITIONS so that an edge added later is
// held too.
describe('a move to abandoned takes its reason', () => {
  const INTO = Object.keys(TRANSITIONS).filter((from) => TRANSITIONS[/** @type {keyof typeof TRANSITIONS} */ (from)].includes('abandoned'));
  const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');

  /**
   * An issue standing at `from`: a fresh one for `new`, adopted there
   * otherwise. The rule reads the move and nothing else.
   *
   * @param {number} issue
   * @param {string} from
   */
  async function at(issue, from) {
    if (from === 'new') return;
    const adopted = await adopt(issue, { state: /** @type {any} */ (from), reason: 'a fixture', home });
    assert.equal(adopted.ok, true, `fixture: ${adopted.error}`);
  }

  test('six states lead to it', () => {
    assert.deepEqual(INTO, ['new', 'triaged', 'pr-open', 'review-in-progress', 'answered', 'part-merged']);
  });

  test('refused from each without a reason, or with a blank one, and nothing is written', async () => {
    for (const [index, from] of INTO.entries()) {
      const issue = 8801 + index;
      await at(issue, from);
      const before = await read(issue, { home });
      const journal = await readJournal({ issue }, { home });

      for (const reason of [undefined, '', '   ']) {
        const refused = await transition(issue, 'abandoned', { home, ...(reason === undefined ? {} : { reason }) });
        assert.equal(refused.ok, false, `${from}, reason ${JSON.stringify(reason)}`);
        assert.match(refused.error ?? '', new RegExp(`^issue ${issue}: --reason is required — why the work is dropped`), from);
        // An entry rule's own sentence, not the edge's: the commands that
        // print it add the rollback and the reset after an edge refusal.
        assert.doesNotMatch(refused.error ?? '', /is not an allowed transition|is terminal; no transition is allowed/, from);
      }
      assert.deepEqual(await read(issue, { home }), before, `${from}: a refused move changes nothing`);
      assert.deepEqual(await readJournal({ issue }, { home }), journal, `${from}: a refused move journals nothing`);
    }
  });

  test('accepted from each with one, and the reason is in the record and the journal', async () => {
    for (const [index, from] of INTO.entries()) {
      const issue = 8811 + index;
      await at(issue, from);
      const reason = `nobody is to work on it, from ${from}`;

      const moved = await transition(issue, 'abandoned', { home, reason });
      assert.equal(moved.ok, true, `${from}: ${moved.error}`);

      const record = await read(issue, { home });
      assert.equal(record.state, 'abandoned');
      const last = record.history.at(-1);
      assert.deepEqual([last?.from, last?.to, last?.reason], [from, 'abandoned', reason]);
      const journaled = (await readJournal({ issue }, { home })).at(-1);
      assert.deepEqual([journaled?.event, journaled?.detail], ['abandoned', reason]);
    }
  });

  // What a person types, and what they read when it is refused.
  test('pdkit state refuses it without --reason, naming the flag, and takes it with one', async () => {
    const run = async (...args) => {
      try {
        const { stdout, stderr } = await promisify(execFile)(process.execPath, [BIN, ...args], { env: { ...process.env, PDKIT_HOME: home }, encoding: 'utf8' });
        return { code: 0, stdout, stderr };
      } catch (error) {
        return { code: error.code, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
      }
    };

    const refused = await run('state', '8821', '--to', 'abandoned');
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /^pdkit state: issue 8821: --reason is required — why the work is dropped/);
    assert.equal(await exists(8821, { home }), false, 'a refused move leaves no record behind');

    const moved = await run('state', '8821', '--to', 'abandoned', '--reason', 'a duplicate of an issue already fixed');
    assert.equal(moved.code, 0, moved.stderr);
    assert.equal(moved.stdout, 'issue 8821: new -> abandoned\n');
    assert.equal((await read(8821, { home })).history.at(-1)?.reason, 'a duplicate of an issue already fixed');
  });

  // The rule holds the move, not the record: an issue abandoned before it,
  // with no reason, reads as it did. /pd:retro says none was recorded
  // (test/retro.test.js).
  test('a record abandoned before the rule, with no reason, still reads', async () => {
    const dir = join(home, 'issues', '8822');
    await mkdir(dir, { recursive: true });
    const history = [{ at: '2026-11-01T09:00:00.000Z', from: 'pr-open', to: 'abandoned', reason: null }];
    await writeFile(join(dir, 'state.json'), JSON.stringify({ issue: 8822, state: 'abandoned', route: 'standard', createdAt: '2026-10-01T09:00:00.000Z', history }));

    const record = await read(8822, { home });
    assert.equal(record.state, 'abandoned');
    assert.deepEqual(record.history, history);
    assert.equal(nextStep(record), null);
  });
});

describe('allocation', () => {
  test('requirement numbers are handed out in order', async () => {
    await transition(301, 'triaged', { home });
    assert.deepEqual(await allocateRequirement(301, { home }), { ok: true, value: 1 });
    assert.deepEqual(await allocateRequirement(301, { home }), { ok: true, value: 2 });
    assert.deepEqual((await read(301, { home })).requirements.ids, ['R1', 'R2']);
  });

  test('freezing refuses further allocation', async () => {
    const frozen = await freezeRequirements(301, { home });
    assert.deepEqual(frozen.ids, ['R1', 'R2']);

    const refused = await allocateRequirement(301, { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /frozen/);
  });

  // The counter is monotonic and the id list is what was actually handed out,
  // so a requirement dropped during planning leaves a gap that stays a gap.
  test('a gap left by a dropped requirement is never refilled', async () => {
    const file = join(home, 'issues', '301', 'state.json');
    const record = JSON.parse(await readFile(file, 'utf8'));
    record.requirements = { ids: ['R1'], next: 3, frozen: false };
    await writeFile(file, JSON.stringify(record));

    assert.deepEqual(await allocateRequirement(301, { home }), { ok: true, value: 3 });
  });

  test('the quickfix route allocates nothing', async () => {
    await transition(302, 'triaged', { home });
    await transition(302, 'quickfix', { home });

    const refused = await allocateRequirement(302, { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /quickfix/);
  });

  test('task and slice counters start at one', async () => {
    assert.deepEqual(await allocateCounter(303, 'task', { home }), { ok: true, value: 1 });
    assert.deepEqual(await allocateCounter(303, 'task', { home }), { ok: true, value: 2 });
    assert.deepEqual(await allocateCounter(303, 'slice', { home }), { ok: true, value: 1 });
  });

  test('an unknown counter is refused, naming the ones there are', async () => {
    const refused = await allocateCounter(303, 'sprint', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /task, slice, amendment, validation, deferral/);
  });

  // Seen on a live run: /pd:plan wrote T1..T6 straight into tasks/, the
  // counter stayed at 2, and `ids task` handed out T2 — a live task.
  test('a task counter behind tasks/ hands out the number after the highest file', async () => {
    const dir = join(home, 'issues', '304');
    await mkdir(join(dir, 'tasks'), { recursive: true });
    for (const k of [1, 2, 3, 4, 5, 6]) await writeFile(join(dir, 'tasks', `T${k}.md`), `# T${k}\n`);
    await allocateCounter(304, 'task', { home });

    const record = await read(304, { home });
    await writeFile(join(dir, 'state.json'), JSON.stringify({ ...record, counters: { ...record.counters, task: 2 } }));

    assert.deepEqual(await allocateCounter(304, 'task', { home }), { ok: true, value: 7 });
    assert.equal((await read(304, { home })).counters.task, 8);
  });

  test('a counter ahead of the disk is kept: a spent number is not handed out again', async () => {
    const dir = join(home, 'issues', '305');
    await mkdir(join(dir, 'amendments'), { recursive: true });
    await writeFile(join(dir, 'amendments', 'A1.md'), '# A1\n');
    const record = await read(305, { home });
    await writeFile(join(dir, 'state.json'), JSON.stringify({ ...record, counters: { ...record.counters, amendment: 4 } }));

    assert.deepEqual(await allocateCounter(305, 'amendment', { home }), { ok: true, value: 4 });
  });

  test('every kind reads its own place on disk', async () => {
    const dir = join(home, 'issues', '306');
    await mkdir(join(dir, 'amendments'), { recursive: true });
    await mkdir(join(dir, 'deferrals'), { recursive: true });
    await mkdir(join(dir, 'validation'), { recursive: true });
    await writeFile(join(dir, 'amendments', 'A2.md'), '');
    await writeFile(join(dir, 'deferrals', 'D3.md'), '');
    await writeFile(join(dir, 'validation', 'V5.md'), '');
    await writeFile(join(dir, 'validation.json'), JSON.stringify({ steps: [{ id: 'V1' }, { id: 'V4' }] }));
    await writeFile(join(dir, 'slices.json'), JSON.stringify({ slices: [{ index: 1 }, { index: 2 }] }));

    assert.equal((await allocateCounter(306, 'amendment', { home })).value, 3);
    assert.equal((await allocateCounter(306, 'deferral', { home })).value, 4);
    assert.equal((await allocateCounter(306, 'validation', { home })).value, 6);
    assert.equal((await allocateCounter(306, 'slice', { home })).value, 3);
    assert.equal((await allocateCounter(306, 'task', { home })).value, 1);
  });

  test('owns is recorded per task', async () => {
    await setOwns(303, 'T1', ['packages/main/src/a.ts'], { home });
    assert.deepEqual((await read(303, { home })).owns.T1, ['packages/main/src/a.ts']);
  });

  // A draft synced T4, a revision deleted it, and its claim stayed for the
  // rest of the cycle: self-review named T4 as an owner of a file another
  // task had. The claim was also the last trace of the ID, so the counter
  // takes it over.
  test('a task dropped before the approval loses its files, and its ID stays spent', async () => {
    await transition(307, 'triaged', { home, route: 'standard' });
    await setOwns(307, 'T1', ['packages/main/src/a.ts'], { home });
    await setOwns(307, 'T4', ['packages/main/src/b.ts'], { home });

    assert.deepEqual(await dropTasks(307, ['T4', 'T9'], { home }), { dropped: ['T4'] });
    const record = await read(307, { home });
    assert.deepEqual(record.owns, { T1: ['packages/main/src/a.ts'] });
    assert.deepEqual(await allocateCounter(307, 'task', { home }), { ok: true, value: 5 });
    assert.deepEqual(await dropTasks(307, ['T4'], { home }), { dropped: [] });
  });

  test('after the approval nothing is dropped: a task leaves the plan by withdrawal', async () => {
    await setOwns(308, 'T2', ['packages/main/src/c.ts'], { home });
    const record = await read(308, { home });
    await writeFile(join(home, 'issues', '308', 'state.json'), JSON.stringify({ ...record, state: 'plan-approved' }));

    assert.deepEqual(await dropTasks(308, ['T2'], { home }), { dropped: [] });
    assert.deepEqual((await read(308, { home })).owns, { T2: ['packages/main/src/c.ts'] });
  });
});

describe('adopting work that predates the plugin', () => {
  // Scenario 5 assumes an issue the plugin has been carrying. The common case
  // is the opposite: #17577 was open for two months while its issue read `new`,
  // and walking it through the chain to make the record agree would have meant
  // writing a plan nobody planned.
  test('records what is true and says the artefacts were never produced', async () => {
    const adopted = await adopt(401, {
      state: 'pr-open',
      pr: 17577,
      branch: 'DESKTOP-401/work',
      reason: 'opened before the plugin existed',
      home,
    });

    assert.equal(adopted.ok, true);

    const record = await read(401, { home });
    assert.equal(record.state, 'pr-open');
    assert.equal(record.route, 'standard');
    assert.equal(record.adopted.pr, 17577);
    assert.match(record.adopted.reason, /before the plugin existed/);

    // The history says the machine met the work here. It does not claim the
    // states in between were passed.
    assert.equal(record.history.length, 1);
    assert.equal(record.history[0].from, 'new');
    assert.match(record.history[0].reason, /^adopted:/);

    // And nothing was invented on the way.
    assert.deepEqual(record.requirements.ids, []);
    assert.deepEqual(record.owns, {});
  });

  test('the reason is required, because it is the only account of where the work came from', async () => {
    const refused = await adopt(402, { state: 'pr-open', reason: '   ', home });

    assert.equal(refused.ok, false);
    assert.match(refused.error, /needs a reason/);
    assert.equal((await read(402, { home })).state, 'new');
  });

  test('a live record is never adopted over', async () => {
    await transition(403, 'triaged', { home });
    const refused = await adopt(403, { state: 'pr-open', reason: 'looks similar', home });

    assert.equal(refused.ok, false);
    assert.match(refused.error, /already at triaged/);
    assert.equal((await read(403, { home })).state, 'triaged', 'the record it refused to move is untouched');
  });

  test('the state and route have to be real', async () => {
    assert.match((await adopt(404, { state: 'halfway', reason: 'x', home })).error, /not a state/);
    assert.match((await adopt(404, { state: 'pr-open', route: 'sideways', reason: 'x', home })).error, /not a route/);
  });

  test('an adopted issue moves on like any other', async () => {
    await adopt(405, { state: 'pr-open', reason: 'pre-existing', home });
    const moved = await transition(405, 'review-in-progress', { home });

    assert.equal(moved.ok, true);
    // The mark stays: it is why there is no plan, and that stays true.
    assert.ok((await read(405, { home })).adopted);
  });
});

// `implemented` and `audited` read as whatever a session typed. Both now rest
// on upstream's own review skill run on the whole branch: /pd:exec runs it once
// every task has its receipt and fixes what it rejects, /pd:audit reads the
// branch again and only reports. Neither state is reachable by skipping the
// review, nor with a review that left something open, nor with a review of a
// commit the branch no longer stands on.
describe('implemented and audited have to be earned', () => {
  const SHA = 'a'.repeat(40);
  const LATER = 'b'.repeat(40);

  /** Walk to `plan-approved`, the state /pd:exec runs in. */
  async function atApproved(issue) {
    await approvablePlan(issue, { home });
    for (const to of ['triaged', 'planned', 'plan-approved']) {
      const result = await transition(issue, to, { home });
      assert.ok(result.ok, `${to}: ${result.error}`);
    }
  }

  /**
   * Walk to `validated`, the state the audit runs in, on a clean review of SHA
   * and a validation of its tree: the move to `audited` reads both.
   */
  async function atValidated(issue) {
    await atApproved(issue);
    await review(issue);
    await validationFinished(issue, { home, head: SHA });
    for (const to of ['implemented', 'validated']) {
      const result = await transition(issue, to, { home, head: SHA });
      assert.ok(result.ok, `${to}: ${result.error}`);
    }
  }

  const review = (issue, options = {}, sha = SHA) => selfReview.record({ issue, whole: true, sha, report: skillReport(options), home });

  test('implemented is refused until upstream\'s skill reviewed the branch, and says how', async () => {
    await atApproved(719);

    const result = await transition(719, 'implemented', { home, head: SHA });
    assert.equal(result.ok, false);
    assert.match(result.error, /issue 719: the whole branch has not been reviewed by upstream's skill \(\/pd:exec, once every task has its receipt\)/);
    assert.match(result.error, /pdkit self-review target --issue 719 --whole/);
    assert.match(result.error, /pdkit self-review record --issue 719 --whole --report/);
    assert.equal((await read(719, { home })).state, 'plan-approved');
  });

  test('audited is refused until the branch was reviewed', async () => {
    await atApproved(720);
    await review(720);
    assert.ok((await transition(720, 'implemented', { home, head: SHA })).ok);
    assert.ok((await transition(720, 'validated', { home })).ok);
    await writeFile(join(home, 'issues', '720', 'self-review.json'), '{"issue":720,"entries":{}}\n');

    const result = await transition(720, 'audited', { home, head: SHA });
    assert.equal(result.ok, false);
    assert.match(result.error, /the whole branch has not been reviewed by upstream's skill \(\/pd:audit\)/);
  });

  test('a review that left an issue open is refused, and the fix is /pd:exec\'s', async () => {
    await atValidated(721);
    await review(721, { findings: ['`packages/renderer/src/A.svelte:3` — issue: logic in the component', 'question: why amd64?'] });

    const result = await transition(721, 'audited', { home, head: SHA });
    assert.equal(result.ok, false);
    assert.match(result.error, /❌ Rejected — 1 blocker\(s\) on aaaaaaaa, 1 finding\(s\) open/);
    assert.match(result.error, /Every change is made in \/pd:exec 721/);
  });

  test('a review of another commit than the one the branch stands on is refused', async () => {
    await atValidated(722);

    const result = await transition(722, 'audited', { home, head: LATER });
    assert.equal(result.ok, false);
    assert.match(result.error, /the review read aaaaaaaa, and HEAD here is bbbbbbbb/);
  });

  test('a Rejected verdict with no blocker listed is refused all the same', async () => {
    await atValidated(723);
    await review(723, { verdict: '❌ Rejected — the diff does more than the body says', counts: { blockers: 0, nits: 0, questions: 0 }, scope: 'a drive-by rename' });

    const result = await transition(723, 'audited', { home, head: SHA });
    assert.equal(result.ok, false);
    assert.match(result.error, /1 finding\(s\) open/);
  });

  test('a review that left nothing open earns it, nits and questions included', async () => {
    await atValidated(724);
    await review(724, { findings: ['`packages/main/src/a.ts:1` — nit: a name', 'question: why amd64?'] });

    assert.equal((await transition(724, 'audited', { home, head: SHA })).ok, true);
  });

  test("a pull request's review is not the whole branch's", async () => {
    await atApproved(725);
    await selfReview.record({ issue: 725, sha: SHA, body: 'x', report: skillReport(), home });

    const result = await transition(725, 'implemented', { home, head: SHA });
    assert.equal(result.ok, false);
    assert.match(result.error, /the whole branch has not been reviewed by upstream's skill/);
  });

  test('a review recorded before upstream\'s skill was the reviewer is not one', async () => {
    await atApproved(726);
    const dir = join(home, 'issues', '726');
    await mkdir(dir, { recursive: true });
    const old = { sha: SHA, bodyDigest: null, axes: ['architecture', 'api-compat', 'tests', 'product'], findings: [], recordedAt: '2026-11-20T00:00:00.000Z' };
    await writeFile(join(dir, 'self-review.json'), `${JSON.stringify({ issue: 726, entries: { audit: old } })}\n`);

    const result = await transition(726, 'implemented', { home, head: SHA });
    assert.equal(result.ok, false);
    assert.match(result.error, /predates upstream's skill/);
  });
});

// The validation stands for the tree it ran on. A round of fixes after it —
// an amendment's tasks, an audit finding fixed in /pd:exec — runs with the
// issue still `validated`, so the move out of it is what has to read the
// tree: `audited` is refused unless the latest finish of the validation ran on
// the tree the branch stands on, and did not fail. Trees, not commits: a
// squash or a reworded message keeps what the application was built from.
describe('audited stands on the tree the validation ran on', () => {
  const HEAD = 'a'.repeat(40);
  const SQUASHED = 'b'.repeat(40);
  const FIXED = 'c'.repeat(40);
  const TREE = VALIDATED_TREE;
  const FIXED_TREE = 'd'.repeat(40);

  /** Walk to `validated` on a clean review of `head`, with no validation recorded. */
  async function unvalidated(issue, head = HEAD) {
    await approvablePlan(issue, { home });
    await selfReview.record({ issue, whole: true, sha: head, report: skillReport(), home });
    for (const to of ['triaged', 'planned', 'plan-approved', 'implemented', 'validated']) {
      const result = await transition(issue, to, { home });
      assert.ok(result.ok, `${to}: ${result.error}`);
    }
  }

  test('with no validation on record, it is refused, and the validation is what comes first', async () => {
    await unvalidated(760);

    const result = await transition(760, 'audited', { home, head: HEAD, tree: TREE });
    assert.equal(result.ok, false);
    assert.match(result.error, /issue 760: no validation on record names the tree it ran on/);
    assert.match(result.error, /\/pd:validate 760/);
  });

  test('a validation that names no tree stands for none', async () => {
    await unvalidated(761);
    await validationFinished(761, { home, head: HEAD, tree: null });

    const result = await transition(761, 'audited', { home, head: HEAD, tree: TREE });
    assert.equal(result.ok, false);
    assert.match(result.error, /issue 761: no validation on record names the tree it ran on/);
  });

  test('on a tree the validation did not run on, it is refused, saying both trees', async () => {
    await unvalidated(762, FIXED);
    await validationFinished(762, { home, head: HEAD, tree: TREE });

    const result = await transition(762, 'audited', { home, head: FIXED, tree: FIXED_TREE });
    assert.equal(result.ok, false);
    assert.match(result.error, /issue 762: the validation ran on tree ffffffff at aaaaaaaa, and the tree here is dddddddd at cccccccc/);
    assert.match(result.error, /\/pd:validate 762/);
    assert.equal((await read(762, { home })).state, 'validated');
  });

  test('accepted once the validation has run again on the tree the branch stands on', async () => {
    await unvalidated(763, FIXED);
    await validationFinished(763, { home, head: HEAD, tree: TREE });
    assert.equal((await transition(763, 'audited', { home, head: FIXED, tree: FIXED_TREE })).ok, false);

    await validationFinished(763, { home, head: FIXED, tree: FIXED_TREE });
    const result = await transition(763, 'audited', { home, head: FIXED, tree: FIXED_TREE });
    assert.equal(result.ok, true, result.error);
  });

  test('a squash keeps it standing: another commit, the same tree', async () => {
    await unvalidated(764, SQUASHED);
    await validationFinished(764, { home, head: HEAD, tree: TREE });

    const result = await transition(764, 'audited', { home, head: SQUASHED, tree: TREE });
    assert.equal(result.ok, true, result.error);
  });

  test('a validation of this tree that failed is refused, and the fix is /pd:exec\'s', async () => {
    await unvalidated(765);
    await validationFinished(765, { home, head: HEAD, tree: TREE });
    await validationFinished(765, { home, head: HEAD, tree: TREE, failing: true });

    const result = await transition(765, 'audited', { home, head: HEAD, tree: TREE });
    assert.equal(result.ok, false);
    assert.match(result.error, /issue 765: the validation of tree ffffffff at aaaaaaaa failed V2/);
    assert.match(result.error, /\/pd:exec 765/);
  });

  test('the review comes first: an open finding is fixed before the tree is validated again', async () => {
    await unvalidated(766);
    await selfReview.record({ issue: 766, whole: true, sha: FIXED, report: skillReport({ findings: ['`packages/main/src/a.ts:1` — issue: a leak'] }), home });

    const result = await transition(766, 'audited', { home, head: FIXED, tree: FIXED_TREE });
    assert.equal(result.ok, false);
    assert.match(result.error, /1 finding\(s\) open/);
  });
});

// `pdkit next` in `validated`, from what lib/next-context.js reads of the
// validation: the audit while the latest finish stands for the tree the branch
// is on, the validation again once the tree moved, and a round of fixes once a
// validation of this tree failed. After an open review of the branch, which
// goes to /pd:exec first: its fix moves the tree again.
describe('what runs next in validated', () => {
  const ISSUE = 12345;
  const record = { issue: ISSUE, state: 'validated', route: 'standard', history: [] };
  const HEAD = '1a2b3c4d'.repeat(5);
  const TREE = '5e6f7a8b'.repeat(5);
  const TIP = '9c0d1e2f'.repeat(5);
  const TIP_TREE = '3a4b5c6d'.repeat(5);
  const BRANCH = `DESKTOP-${ISSUE}/short-description`;
  const finish = (over = {}) => ({ at: '2026-12-11T10:00:00.000Z', outcome: 'pass', head: HEAD, tree: TREE, branch: BRANCH, failed: [], attached: ['V1'], tip: HEAD, tipTree: TREE, moved: false, ...over });

  test('the validation stands for the tree the branch is on: /pd:audit, saying so', () => {
    const context = { validation: finish() };
    assert.equal(nextSkill(record, context), 'audit');
    assert.equal(nextStep(record, context), `/pd:audit ${ISSUE} — the validation on record (pass) ran on tree 5e6f7a8b, where ${BRANCH} stands`);
  });

  test('a squash keeps it standing, at another commit', () => {
    const context = { validation: finish({ tip: TIP }) };
    assert.equal(nextSkill(record, context), 'audit');
    assert.equal(nextStep(record, context), `/pd:audit ${ISSUE} — the validation on record (pass) ran on tree 5e6f7a8b, and ${BRANCH} stands on the same tree at 9c0d1e2f`);
  });

  test('the tree moved since: /pd:validate, naming the tree validated and where the branch stands', () => {
    const context = { validation: finish({ tip: TIP, tipTree: TIP_TREE, moved: true }) };
    assert.equal(nextSkill(record, context), 'validate');
    assert.equal(
      nextStep(record, context),
      `/pd:validate ${ISSUE} — the validation ran on tree 5e6f7a8b at 1a2b3c4d, and ${BRANCH} stands on tree 3a4b5c6d at 9c0d1e2f: the code moved since`,
    );
  });

  test('no validation on record, or one that names no tree: /pd:validate', () => {
    for (const validation of [null, finish({ tree: null, head: null, tip: null, tipTree: null })]) {
      assert.equal(nextSkill(record, { validation }), 'validate');
      assert.equal(nextStep(record, { validation }), `/pd:validate ${ISSUE} — no validation on record names the tree it ran on, so none stands for the code on ${validation?.branch ?? 'the branch'}`);
    }
  });

  test('a validation of this tree that failed: a round of fixes in /pd:exec, then the validation again', () => {
    const context = { validation: finish({ outcome: 'fail', failed: ['V3', 'V5'] }) };
    assert.equal(nextSkill(record, context), 'exec');
    assert.equal(
      nextStep(record, context),
      `/pd:exec ${ISSUE} — the validation of tree 5e6f7a8b at 1a2b3c4d failed V3, V5: a failure is a finding about the change, fixed there, then /pd:validate ${ISSUE} again`,
    );
  });

  test('a failure on a tree the branch has left is not this tree\'s: the validation again', () => {
    const context = { validation: finish({ outcome: 'fail', failed: ['V3'], tip: TIP, tipTree: TIP_TREE, moved: true }) };
    assert.equal(nextSkill(record, context), 'validate');
  });

  test('where the branch stands was not read: /pd:audit, saying it was not', () => {
    const context = { validation: finish({ tip: null, tipTree: null }) };
    assert.equal(nextSkill(record, context), 'audit');
    assert.equal(nextStep(record, context), `/pd:audit ${ISSUE} — the validation on record (pass) ran on tree 5e6f7a8b at 1a2b3c4d; where ${BRANCH} stands now was not read here`);
  });

  test('an open review of the branch comes first, and its fix is validated again before the audit', () => {
    const context = { wholeReview: { open: 1, verdictText: '❌ Rejected — 1 blocker(s)', sha: TIP }, validation: finish({ tip: TIP, tipTree: TIP_TREE, moved: true }) };
    assert.equal(nextSkill(record, context), 'exec');
    assert.equal(
      nextStep(record, context),
      `/pd:exec ${ISSUE} — upstream's review of the branch left 1 finding(s) open on 9c0d1e2f (❌ Rejected — 1 blocker(s)): they are fixed there, then /pd:validate ${ISSUE} and /pd:audit ${ISSUE} again`,
    );
  });

  test('from the state alone, with nothing read, the line is the bare audit', () => {
    assert.equal(nextStep(record), `/pd:audit ${ISSUE}`);
  });
});

// The hole under the hard rule. Section 1 says a push token is issued from
// `preflight-green` and nowhere else, and the gate did check it — but nothing
// checked that the state was true. `slices-approved -> preflight-green` is a
// legal move, so the whole chain of gates could be replaced by typing the name
// of its outcome. Walked into on a live run, where a session set it by hand
// after the slice graph landed, opened a token, and pushed.
describe('preflight-green has to be earned', () => {
  /** Walk to the state just before it, without producing any evidence. */
  async function atSlicesApproved(issue) {
    await approvablePlan(issue, { home });
    await auditReviewed(issue, { home });
    await validationFinished(issue, { home });
    for (const to of ['triaged', 'planned', 'plan-approved', 'implemented', 'validated', 'audited', 'sliced', 'slices-approved']) {
      const result = await transition(issue, to, { home });
      assert.ok(result.ok, `${to}: ${result.error}`);
    }
  }

  test('typing the name of the state is refused', async () => {
    await atSlicesApproved(700);

    const result = await transition(700, 'preflight-green', { home });
    assert.equal(result.ok, false);
    assert.match(result.error, /has not been shown to be ready to publish/);
    assert.match(result.error, /preflight has never run/);
    // And it says what to run, because a refusal that does not is a refusal
    // people work around rather than satisfy.
    assert.match(result.error, /pdkit preflight 700/);
  });

  test('a green run with the body earns it', async () => {
    await atSlicesApproved(701);
    await preflightGreen(701, { home });

    assert.equal((await transition(701, 'preflight-green', { home })).ok, true);
  });

  // The second pass is what makes a green, and the first alone does not: four
  // checks read the pull request body, and without it they have judged nothing.
  test('a green run that never saw the pull request body does not', async () => {
    await atSlicesApproved(702);
    await write({
      issue: 702,
      report: { ok: true, results: CHECK_IDS.map((id) => ({ id, status: 'pass', blocking: true, summary: 'ok' })) },
      context: { branch: null, slice: null, headSha: null, baseInfo: null, prBody: null },
      bodyDependent: BODY_DEPENDENT,
      home,
    });

    const result = await transition(702, 'preflight-green', { home });
    assert.equal(result.ok, false);
    assert.match(result.error, /only ever run without the pull request body/);
  });

  test('a blocking failure is not readiness, however recent', async () => {
    await atSlicesApproved(703);
    await write({
      issue: 703,
      report: {
        ok: false,
        results: CHECK_IDS.map((id) => ({ id, status: id === 'tests' ? 'fail' : 'pass', blocking: true, summary: id === 'tests' ? 'two specs red' : 'ok' })),
      },
      context: { branch: null, slice: null, headSha: null, baseInfo: null, prBody: 'body' },
      bodyDependent: BODY_DEPENDENT,
      home,
    });

    const result = await transition(703, 'preflight-green', { home });
    assert.equal(result.ok, false);
    assert.match(result.error, /tests failed: two specs red/);
  });

  // Green on a diff that has since moved is the false evidence lib/evidence.js
  // was written against, and the slice verifier already refuses it by digest.
  test('a green run of a commit that is no longer checked out does not count', async () => {
    await atSlicesApproved(704);
    await preflightGreen(704, { home, head: 'a'.repeat(40) });

    const stale = await transition(704, 'preflight-green', { home, head: 'b'.repeat(40) });
    assert.equal(stale.ok, false);
    assert.match(stale.error, /a green run of a diff that has since moved/);

    // The same evidence, asked about the commit it was taken on.
    assert.equal((await transition(704, 'preflight-green', { home, head: 'a'.repeat(40) })).ok, true);
  });

  // Two passes, neither complete alone: the merged view is the question.
  test('the body pass completes the first one rather than replacing it', async () => {
    await atSlicesApproved(705);
    const head = 'c'.repeat(40);

    await write({
      issue: 705,
      report: { ok: true, results: CHECK_IDS.map((id) => ({ id, status: 'pass', blocking: true, summary: 'ok' })) },
      context: { branch: null, slice: null, headSha: head, baseInfo: null, prBody: null },
      bodyDependent: BODY_DEPENDENT,
      home,
    });
    assert.equal((await transition(705, 'preflight-green', { home, head })).ok, false);

    // --body-only re-runs exactly the four, with the body in hand.
    await write({
      issue: 705,
      report: { ok: true, results: BODY_DEPENDENT.map((id) => ({ id, status: 'pass', blocking: true, summary: 'ok' })) },
      context: { branch: null, slice: null, headSha: head, baseInfo: null, prBody: 'body' },
      bodyDependent: BODY_DEPENDENT,
      home,
    });

    assert.equal((await transition(705, 'preflight-green', { home, head })).ok, true);
  });

  // The same two passes the other way round. The full pass runs the
  // body-dependent checks too and, with no body, they skip — which used to
  // overwrite the verdicts the body pass had just recorded.
  test('the body pass counts when it ran first', async () => {
    await atSlicesApproved(707);
    const head = 'd'.repeat(40);

    await write({
      issue: 707,
      report: { ok: true, results: BODY_DEPENDENT.map((id) => ({ id, status: 'pass', blocking: true, summary: 'ok' })) },
      context: { branch: null, slice: null, headSha: head, baseInfo: null, prBody: 'body' },
      bodyDependent: BODY_DEPENDENT,
      home,
    });
    await write({
      issue: 707,
      report: {
        ok: true,
        results: CHECK_IDS.map((id) => ({ id, status: BODY_DEPENDENT.includes(id) ? 'skip' : 'pass', blocking: true, summary: 'ok' })),
      },
      context: { branch: null, slice: null, headSha: head, baseInfo: null, prBody: null },
      bodyDependent: BODY_DEPENDENT,
      home,
    });

    const moved = await transition(707, 'preflight-green', { home, head });
    assert.equal(moved.ok, true, moved.error);
  });

  // Adoption is the deliberate exception: work that predates the plugin never
  // ran preflight, and inventing the artefacts of the states it skipped is the
  // thing `adopt` exists not to do.
  test('adopted work is not asked for evidence it was never going to have', async () => {
    const adopted = await adopt(706, { state: 'preflight-green', reason: 'pushed before the plugin existed', home });
    assert.equal(adopted.ok, true);
    assert.equal((await read(706, { home })).state, 'preflight-green');
  });
});

describe('the review rejected the approach', () => {
  /** Walk an issue to an open pull request with a frozen requirement set. */
  async function published(issue) {
    // preflight-green is on the way, and it is no longer free.
    await preflightGreen(issue, { home });
    await transition(issue, 'triaged', { home });
    await allocateRequirement(issue, { home });
    await allocateRequirement(issue, { home });
    await transition(issue, 'planned', { home });
    await freezeRequirements(issue, { home });
    await approvablePlan(issue, { home });
    await auditReviewed(issue, { home });
    await validationFinished(issue, { home });
    for (const to of ['plan-approved', 'implemented', 'validated', 'audited', 'sliced', 'slices-approved', 'preflight-green', 'pr-open']) {
      await transition(issue, to, { home });
    }
  }

  // #17577: a maintainer named a different design in the review body. The only
  // moves the machine had were "push again", which assumes the design survived,
  // and "abandon", which throws away an issue still worth doing.
  test('an open pull request can go back to triage', async () => {
    await published(501);

    const back = await transition(501, 'triaged', { home, reason: 'rework: the approach was refused' });
    assert.equal(back.ok, true);

    const record = await read(501, { home });
    assert.equal(record.state, 'triaged');
    assert.equal(record.route, null, 'the route is chosen again, from the issue');
  });

  test('the requirement set thaws, and keeps every number it had', async () => {
    const record = await read(501, { home });

    assert.equal(record.requirements.frozen, false);
    // An R-ID means one thing forever; a rework may add to the set and may
    // never renumber it.
    assert.deepEqual(record.requirements.ids, ['R1', 'R2']);
    assert.equal(record.requirements.next, 3);
  });

  test('it is refused without a reason, because nothing else on disk says why', async () => {
    await published(502);

    const refused = await transition(502, 'triaged', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /a rework needs --reason/);
    assert.equal((await read(502, { home })).state, 'pr-open', 'a refused transition changes nothing');
  });

  test('the same door exists from review-in-progress', async () => {
    await published(503);
    await transition(503, 'review-in-progress', { home });

    assert.equal((await transition(503, 'triaged', { home, reason: 'rework: wrong layer' })).ok, true);
  });

  // Planning has to start from the issue, not from the diff that was refused.
  test('it lands on triaged rather than jumping into planning', async () => {
    assert.ok(!TRANSITIONS['pr-open'].includes('planned'));
    assert.ok(!TRANSITIONS['review-in-progress'].includes('planned'));
  });

  test('an ordinary transition still needs no reason', async () => {
    await published(504);
    assert.equal((await transition(504, 'review-in-progress', { home })).ok, true);
  });
});

// The objection a rework brings back is a requirement nobody wrote down, and
// the route it cleared is chosen again: both are triage's. Triage marks the
// objection [review]; it was sent to /pd:plan instead, and its own last move,
// to triaged, was an edge the machine did not have from triaged.
describe('after a rework, triage runs again', () => {
  async function reworked(issue) {
    await preflightGreen(issue, { home });
    await transition(issue, 'triaged', { home });
    await allocateRequirement(issue, { home });
    await transition(issue, 'planned', { home });
    await freezeRequirements(issue, { home });
    await approvablePlan(issue, { home });
    await auditReviewed(issue, { home });
    await validationFinished(issue, { home });
    for (const to of ['plan-approved', 'implemented', 'validated', 'audited', 'sliced', 'slices-approved', 'preflight-green', 'pr-open']) {
      await transition(issue, to, { home });
    }
    assert.equal((await transition(issue, 'triaged', { home, reason: 'rework: the approach was refused' })).ok, true);
    return read(issue, { home });
  }

  test('pdkit next names /pd:triage, and says why', async () => {
    const record = await reworked(511);

    assert.equal(nextSkill(record), 'triage');
    assert.match(nextStep(record), /^\/pd:triage 511 — the review rejected the approach: what it objected to becomes a \[review\] requirement, and the route is chosen again$/);
  });

  test('triage records the route it chose by moving to triaged again, and planning is next', async () => {
    await reworked(512);

    const again = await transition(512, 'triaged', { home, route: 'multi-slice', reason: 'the provider owns it now; Q1–Q4 decided' });
    assert.equal(again.ok, true, again.error);

    const record = await read(512, { home });
    assert.equal(record.route, 'multi-slice');
    assert.equal(record.requirements.frozen, false, 'the set stays thawed for the requirement triage adds');
    assert.equal(record.history.at(-1).from, 'triaged');
    assert.equal(record.history.at(-1).to, 'triaged');
    assert.equal(nextSkill(record), 'plan');
  });

  // `pdkit next` named /pd:triage, and the move to `planned` went through all
  // the same, on a route nobody had chosen again — recorded as `standard` —
  // and without the requirement triage writes for the objection.
  test('planning waits for it: the move to planned is refused until triage has recorded the route', async () => {
    await reworked(515);

    const early = await transition(515, 'planned', { home });
    assert.equal(early.ok, false);
    assert.match(early.error, /^issue 515 waits for triage to run again — the review rejected the approach: /);
    assert.match(early.error, /Run: \/pd:triage 515\./);
    assert.equal((await read(515, { home })).state, 'triaged', 'a refused move changes nothing');

    assert.equal((await transition(515, 'triaged', { home, route: 'standard', reason: 'the objection is a [review] requirement; Q1 decided' })).ok, true);
    const planned = await transition(515, 'planned', { home });
    assert.equal(planned.ok, true, planned.error);
    assert.equal((await read(515, { home })).route, 'standard');
  });

  test('the move asks for the route and the reason', async () => {
    await reworked(513);

    assert.match((await transition(513, 'triaged', { home, reason: 'decided' })).error, /--route <route> is required/);
    assert.match((await transition(513, 'triaged', { home, route: 'standard' })).error, /--reason is required/);
    assert.equal((await read(513, { home })).route, null, 'a refused move changes nothing');
  });

  test('an issue that has its route is not triaged over: the edge refusal, as for any move that is not there', async () => {
    await transition(514, 'triaged', { home, route: 'standard' });

    const refused = await transition(514, 'triaged', { home, route: 'quickfix', reason: 'changed my mind' });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /^triaged -> triaged is not an allowed transition for issue 514 while it has its route \(standard\)/);
    assert.equal((await read(514, { home })).route, 'standard');
  });

  // The edge records a choice; it is not a move to offer on every triaged issue.
  test('the moves offered from triaged do not include triaged', () => {
    assert.ok(TRANSITIONS.triaged.includes('triaged'));
    assert.deepEqual(movesFrom('triaged'), ['quickfix', 'planned', 'answered', 'abandoned']);
    assert.deepEqual(movesFrom('pr-open'), TRANSITIONS['pr-open']);
  });
});

// An escalated quickfix is back on triaged with its route cleared, as a
// reworked issue is, and what it lacks is its requirements: the quickfix route
// allocates no R-IDs, and only triage allocates them. `pdkit next` named
// /pd:plan all the same, and a plan begun there had no requirement set to
// freeze, so it could not reach its approval.
describe('after an escalation, triage runs again', () => {
  /** A quickfix, escalated: back on `triaged`, the route cleared. */
  async function escalated(issue) {
    assert.equal((await transition(issue, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' })).ok, true);
    assert.equal((await transition(issue, 'quickfix', { home })).ok, true);
    assert.equal((await transition(issue, 'triaged', { home, reason: 'escalated from quickfix' })).ok, true);
    return read(issue, { home });
  }

  test('pdkit next names /pd:triage, and says what triage does there', async () => {
    const record = await escalated(541);

    assert.equal(record.route, null);
    assert.equal(nextSkill(record), 'triage');
    assert.equal(
      nextStep(record),
      '/pd:triage 541 — the quickfix was escalated: the requirements are derived from the issue, ' +
        'with the code written as evidence rather than the answer, their R-IDs allocated, and the route chosen again',
    );
  });

  // A bug is diagnosed on a route that plans, and the route is triage's to
  // choose again: with none recorded, the diagnosis would run on a guess.
  test('a bug due its diagnosis goes to triage first', async () => {
    const record = await escalated(542);
    assert.equal(nextSkill(record, { diagnosis: { due: true, outcome: null } }), 'triage');
  });

  // The order /pd:triage records in: the R-IDs, then the move that records
  // the route. The record an escalation leaves takes both.
  test('triage allocates R-IDs on the record the escalation left, its move records the route, and planning is next', async () => {
    await escalated(543);

    assert.equal((await allocateRequirement(543, { home })).value, 1);
    assert.equal((await allocateRequirement(543, { home })).value, 2);
    assert.match(nextStep(await read(543, { home })), /^\/pd:triage 543 — the quickfix was escalated/, 'triage has not recorded its route yet');

    const again = await transition(543, 'triaged', { home, route: 'standard', reason: 'the requirements from the issue, the fix as evidence; Q1 decided' });
    assert.equal(again.ok, true, again.error);

    const record = await read(543, { home });
    assert.equal(record.route, 'standard');
    assert.deepEqual(record.requirements.ids, ['R1', 'R2']);
    assert.equal(nextSkill(record), 'plan');
    assert.equal(nextStep(record), '/pd:plan 543');
  });

  // A plan begun here has no requirement set to freeze, and the move to
  // `planned` recorded `standard`, a route nobody had chosen again.
  test('planning waits for it: the move to planned is refused until triage has recorded the route', async () => {
    await escalated(547);

    const early = await transition(547, 'planned', { home });
    assert.equal(early.ok, false);
    assert.match(early.error, /^issue 547 waits for triage to run again — the quickfix was escalated: /);
    assert.match(early.error, /Run: \/pd:triage 547\./);
    assert.equal((await read(547, { home })).route, null, 'a refused move changes nothing');

    assert.equal((await allocateRequirement(547, { home })).value, 1);
    assert.equal((await transition(547, 'triaged', { home, route: 'standard', reason: 'R1 from the issue; Q1 decided' })).ok, true);
    const planned = await transition(547, 'planned', { home });
    assert.equal(planned.ok, true, planned.error);
    assert.deepEqual((await read(547, { home })).requirements.ids, ['R1']);
  });

  // Before the diagnosis's rule, as nextSkill names triage before it: a
  // bug's diagnosis runs on a route that plans, and the route is triage's to
  // choose again. With none recorded, lib/diagnosis.js reads it as standard.
  test('a bug due its diagnosis is sent to triage first, not to the diagnosis', async () => {
    await escalated(548);
    await writeFile(join(home, 'issues', '548', 'issue.md'), '# ISSUE 548: a title\n\n- Route: quickfix\n- Nature: bug\n');

    const refused = await transition(548, 'planned', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /Run: \/pd:triage 548\./);
    assert.doesNotMatch(refused.error, /\/pd:diagnose/);
  });

  test('the move asks for the route and the reason, as after a rework', async () => {
    await escalated(544);

    assert.match((await transition(544, 'triaged', { home, reason: 'decided' })).error, /--route <route> is required/);
    assert.match((await transition(544, 'triaged', { home, route: 'standard' })).error, /--reason is required/);
    assert.equal((await read(544, { home })).route, null, 'a refused move changes nothing');
  });

  // The route is the person's answer, and once recorded it decides what comes
  // next: kept, there is nothing to allocate.
  test('triage may keep the quickfix route: no R-IDs, and /pd:quickfix is next', async () => {
    await escalated(545);

    assert.equal((await transition(545, 'triaged', { home, route: 'quickfix', reason: 'it fits the route after all; Q1 decided' })).ok, true);
    assert.equal(nextSkill(await read(545, { home })), 'quickfix');
    assert.equal((await allocateRequirement(545, { home })).ok, false);
  });

  // Each move back names what triage does after it: the rework's line speaks
  // of the rejected approach, and the escalation's of the requirements.
  test('a rework keeps its own line', () => {
    /** @param {string} from */
    const back = (from) => /** @type {any} */ ({ issue: 546, state: 'triaged', route: null, history: [{ at: '', from, to: 'triaged', reason: 'back' }] });

    for (const from of ['pr-open', 'review-in-progress']) {
      assert.match(nextStep(back(from)), /^\/pd:triage 546 — the review rejected the approach: what it objected to becomes a \[review\] requirement/, from);
    }
    assert.match(nextStep(back('quickfix')), /^\/pd:triage 546 — the quickfix was escalated: /);
    assert.match(nextStep(back('triaged')), /^\/pd:triage 546 — the quickfix route was cleared with no code written: /);
  });
});

// A triaged issue on the quickfix route could be planned — by /pd:plan, which
// did not ask the route, or by a move typed by hand — and the route stayed
// `quickfix`. Triage allocates no R-IDs there, and `ids requirement` and `ids
// freeze` refuse the route, so the plan could never be approved; nothing
// refused the way in, and nothing chose the route again.
describe('a triaged issue on the quickfix route is not planned', () => {
  test('the move to planned is refused, naming /pd:quickfix and the way to choose the route again', async () => {
    await transition(551, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' });
    const journal = await readJournal({ issue: 551 }, { home });

    const refused = await transition(551, 'planned', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /^issue 551 is on the quickfix route, which allocates no R-IDs: /);
    assert.match(refused.error, /Run: \/pd:quickfix 551 — the route triage chose\./);
    assert.match(refused.error, /To plan it instead, the route is chosen again: \/pd:triage 551, /);
    // Worded as no edge refusal: the commands printing it add the rollback
    // and the reset after one, and neither is the way here.
    assert.doesNotMatch(refused.error, /is not an allowed transition/);

    const record = await read(551, { home });
    assert.equal(record.state, 'triaged');
    assert.equal(record.route, 'quickfix');
    assert.deepEqual(await readJournal({ issue: 551 }, { home }), journal, 'a refused move journals nothing');
  });

  test('a route that plans is planned as before, the redo route once its last attempt is looked up', async () => {
    for (const [issue, route] of /** @type {const} */ ([
      [552, 'standard'],
      [553, 'multi-slice'],
      [554, 'redo'],
    ])) {
      await transition(issue, 'triaged', { home, route, reason: 'decided' });
      await allocateRequirement(issue, { home });
      if (route === 'redo') {
        assert.match((await transition(issue, 'planned', { home })).error, /the previous attempt has not been looked up/, 'the redo rule still holds');
        await writeFile(join(home, 'issues', String(issue), 'archaeology.json'), JSON.stringify({ issue, attempt: null }));
      }
      const moved = await transition(issue, 'planned', { home });
      assert.equal(moved.ok, true, `${route}: ${moved.error}`);
      assert.equal((await read(issue, { home })).route, route);
    }
  });
});

// The way to plan it instead. /pd:triage, on the person's yes, clears the
// route with a move from `triaged` to itself that names none, and runs again
// as after an escalation, with no code to read: the R-IDs need a route other
// than quickfix to be allocated on, and its record step records the route
// once they are.
describe('a quickfix route cleared before any code', () => {
  /**
   * Triaged for the quickfix route, then cleared, as /pd:triage clears it.
   *
   * @param {number} issue
   */
  async function cleared(issue) {
    assert.equal((await transition(issue, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' })).ok, true);
    const moved = await transition(issue, 'triaged', { home, reason: 'planned after all: the fix reaches three packages' });
    assert.equal(moved.ok, true, moved.error);
    return read(issue, { home });
  }

  test('the move from triaged to itself with no --route clears it, and pdkit next names /pd:triage', async () => {
    const record = await cleared(561);

    assert.equal(record.state, 'triaged');
    assert.equal(record.route, null);
    assert.deepEqual(
      { from: record.history.at(-1).from, to: record.history.at(-1).to, reason: record.history.at(-1).reason },
      { from: 'triaged', to: 'triaged', reason: 'planned after all: the fix reaches three packages' },
    );
    const last = (await readJournal({ issue: 561 }, { home })).at(-1);
    assert.equal(last.event, 'triaged');
    assert.match(last.detail, /planned after all/);

    assert.equal(nextSkill(record), 'triage');
    assert.equal(
      nextStep(record),
      '/pd:triage 561 — the quickfix route was cleared with no code written: the route is chosen again, and R-IDs are allocated on the new one',
    );
  });

  test('it takes a reason', async () => {
    await transition(562, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' });

    const refused = await transition(562, 'triaged', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /^issue 562: --reason is required/);
    assert.equal((await read(562, { home })).route, 'quickfix', 'a refused move changes nothing');
  });

  // Exactly that case and nothing wider. A route is recorded only once the
  // quickfix route is cleared: the R-IDs are allocated in between, and the
  // quickfix route takes none.
  test('a quickfix route is not replaced by another in one move', async () => {
    await transition(563, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' });

    for (const route of ['standard', 'quickfix']) {
      const refused = await transition(563, 'triaged', { home, route, reason: 'plan it' });
      assert.equal(refused.ok, false, route);
      assert.match(refused.error, /^issue 563 is on the quickfix route, and triage records a route only once it is cleared/, route);
      assert.match(refused.error, /pdkit state 563 --to triaged --reason "<why the route is chosen again>", with no --route/, route);
      assert.match(refused.error, /\/pd:triage 563/, route);
      assert.doesNotMatch(refused.error, /is not an allowed transition/, route);
    }
    assert.equal((await read(563, { home })).route, 'quickfix');
  });

  test('no other route is cleared this way', async () => {
    for (const [issue, route] of /** @type {const} */ ([
      [564, 'standard'],
      [565, 'multi-slice'],
      [566, 'redo'],
    ])) {
      await transition(issue, 'triaged', { home, route, reason: 'decided' });

      const refused = await transition(issue, 'triaged', { home, reason: 'choose the route again' });
      assert.equal(refused.ok, false, route);
      assert.match(refused.error, new RegExp(`^triaged -> triaged is not an allowed transition for issue ${issue} while it has its route \\(${route}\\)`), route);
      assert.equal((await read(issue, { home })).route, route);
    }
  });

  test('planning waits for triage, which allocates the R-IDs and records the route; planning follows', async () => {
    await cleared(567);

    const early = await transition(567, 'planned', { home });
    assert.equal(early.ok, false);
    assert.match(early.error, /^issue 567 waits for triage to run again — the quickfix route was cleared with no code written: /);
    assert.match(early.error, /Run: \/pd:triage 567\./);

    assert.equal((await allocateRequirement(567, { home })).value, 1);
    assert.equal((await allocateRequirement(567, { home })).value, 2);
    assert.match(nextStep(await read(567, { home })), /^\/pd:triage 567 — the quickfix route was cleared/, 'triage has not recorded its route yet');

    const again = await transition(567, 'triaged', { home, route: 'standard', reason: 'R1 and R2 from the issue; Q1–Q3 decided' });
    assert.equal(again.ok, true, again.error);
    assert.equal(nextStep(await read(567, { home })), '/pd:plan 567');

    const planned = await transition(567, 'planned', { home });
    assert.equal(planned.ok, true, planned.error);
    const record = await read(567, { home });
    assert.equal(record.route, 'standard');
    assert.deepEqual(record.requirements.ids, ['R1', 'R2']);
  });

  // The person may keep the route after all: then there is nothing to
  // allocate, and /pd:quickfix is next.
  test('triage may record the quickfix route again', async () => {
    await cleared(568);

    assert.equal((await transition(568, 'triaged', { home, route: 'quickfix', reason: 'one sentence after all; Q1 decided' })).ok, true);
    assert.equal(nextStep(await read(568, { home })), '/pd:quickfix 568');
  });
});

// A plan traces each task to an R-ID, and only triage allocates them. A record
// on a route that plans could reach `planned` with none — a move to `triaged`
// typed with a route and nothing allocated, a move back from a plan that had
// none — and its plan was approved over an empty set: `plan check` skipped its
// cross-check, `ids freeze` froze nothing, and every reader of the set after
// it read nothing. The move to `planned` waits for the R-IDs now, and `pdkit
// next` names triage while it does.
describe('a plan waits for the requirements it traces', () => {
  test('the move to planned is refused with no R-ID allocated, naming /pd:triage — on a route that plans and on none', async () => {
    for (const [issue, route] of /** @type {const} */ ([
      [571, 'standard'],
      [572, null],
    ])) {
      await transition(issue, 'triaged', { home, ...(route ? { route } : {}), reason: 'typed by hand' });
      const journal = await readJournal({ issue }, { home });

      const refused = await transition(issue, 'planned', { home });
      assert.equal(refused.ok, false, String(route));
      assert.match(refused.error, new RegExp(`^issue ${issue} has no requirement allocated, and a plan traces each task to one`), String(route));
      assert.match(refused.error, new RegExp(`Run: /pd:triage ${issue}\\. Its record step allocates the R-IDs`), String(route));
      // Worded as no edge refusal: the commands printing it add the rollback
      // and the reset after one, and neither is the way here.
      assert.doesNotMatch(refused.error, /is not an allowed transition/);

      assert.equal((await read(issue, { home })).state, 'triaged', 'a refused move changes nothing');
      assert.deepEqual(await readJournal({ issue }, { home }), journal, 'a refused move journals nothing');
    }
  });

  test('pdkit next names /pd:triage while none is allocated, and /pd:plan once one is, which the move then takes', async () => {
    await transition(573, 'triaged', { home, route: 'standard', reason: 'typed by hand' });
    const before = await read(573, { home });
    assert.equal(nextSkill(before), 'triage');
    assert.equal(
      nextStep(before),
      '/pd:triage 573 — no requirement is allocated, and a plan traces each task to one: triage allocates the R-IDs in its record step',
    );

    assert.equal((await allocateRequirement(573, { home })).value, 1);
    const after = await read(573, { home });
    assert.equal(nextSkill(after), 'plan');
    assert.equal(nextStep(after), '/pd:plan 573');
    const moved = await transition(573, 'planned', { home });
    assert.equal(moved.ok, true, moved.error);
  });

  // Before the diagnosis, as a move back's own line is: a diagnosis is for a
  // plan, and a plan waits for the R-IDs it traces.
  test('a bug with no R-ID goes to triage first, not to the diagnosis', async () => {
    await transition(574, 'triaged', { home, route: 'standard', reason: 'typed by hand' });
    await writeFile(join(home, 'issues', '574', 'issue.md'), '# ISSUE 574: a title\n\n- Route: standard\n- Nature: bug\n');
    const record = await read(574, { home });

    assert.equal(nextSkill(record, { diagnosis: { due: true, outcome: null } }), 'triage');
    const refused = await transition(574, 'planned', { home });
    assert.match(refused.error, /Run: \/pd:triage 574\./);
    assert.doesNotMatch(refused.error, /\/pd:diagnose/);
  });

  // The more specific line: a move back names what triage does after it.
  test('after a move back that cleared the route, its own line comes first', async () => {
    await transition(575, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' });
    await transition(575, 'quickfix', { home });
    await transition(575, 'triaged', { home, reason: 'escalated from quickfix' });

    assert.match((await transition(575, 'planned', { home })).error, /^issue 575 waits for triage to run again — the quickfix was escalated: /);
    assert.match(nextStep(await read(575, { home })), /^\/pd:triage 575 — the quickfix was escalated: /);
  });

  // The quickfix route allocates none, and is not planned: its own refusal
  // and its own next step, as before.
  test('the quickfix route is untouched', async () => {
    await transition(576, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' });
    const record = await read(576, { home });

    assert.equal(nextStep(record), '/pd:quickfix 576');
    const refused = await transition(576, 'planned', { home });
    assert.match(refused.error, /^issue 576 is on the quickfix route, which allocates no R-IDs: /);
    assert.doesNotMatch(refused.error, /has no requirement allocated/);
    assert.equal((await transition(576, 'quickfix', { home })).ok, true);
  });

  // Back from a plan to `triaged`, by hand, clears the route and keeps the
  // R-IDs: planning goes on, and no triage is asked for. A plan that had none
  // — an adopted one — goes to triage, which allocates them and records the
  // route the move cleared.
  test('back from a plan by hand: /pd:plan with R-IDs on record, /pd:triage with none', async () => {
    await transition(577, 'triaged', { home, route: 'standard', reason: 'decided' });
    await allocateRequirement(577, { home });
    await transition(577, 'planned', { home });
    assert.equal((await transition(577, 'triaged', { home, reason: 'the plan is redone' })).ok, true);
    assert.equal(nextStep(await read(577, { home })), '/pd:plan 577');
    assert.equal((await transition(577, 'planned', { home })).ok, true);

    assert.equal((await adopt(578, { home, state: 'planned', reason: 'planned before the plugin' })).ok, true);
    assert.equal((await transition(578, 'triaged', { home, reason: 'its requirements are settled first' })).ok, true);
    const record = await read(578, { home });
    assert.equal(record.route, null);
    assert.match(nextStep(record), /^\/pd:triage 578 — no requirement is allocated/);
    assert.match((await transition(578, 'planned', { home })).error, /Run: \/pd:triage 578\./);

    assert.equal((await allocateRequirement(578, { home })).value, 1);
    assert.equal((await transition(578, 'triaged', { home, route: 'standard', reason: 'R1 agreed; Q1 decided' })).ok, true);
    assert.equal((await transition(578, 'planned', { home })).ok, true);
  });

  // The set is not history from before the adoption: the plan traces it from
  // now on, and every reader after the approval reads it.
  test('an issue adopted at triaged is held as any other, and sent to /pd:triage', async () => {
    assert.equal((await adopt(579, { home, state: 'triaged', reason: 'triaged before the plugin' })).ok, true);

    const refused = await transition(579, 'planned', { home });
    assert.match(refused.error, /^issue 579 has no requirement allocated/);
    assert.match(refused.error, /Run: \/pd:triage 579\./);
    assert.equal(nextSkill(await read(579, { home })), 'triage');
  });

  // An adopted plan is the one plan still written with none: the approval
  // refuses the empty set, so the line names what comes before it, ahead of
  // any step of the plan's review.
  test('on a plan with none, pdkit next names the allocation, ahead of the review and the approval', async () => {
    assert.equal((await adopt(580, { home, state: 'planned', reason: 'planned before the plugin' })).ok, true);
    const record = await read(580, { home });
    const line =
      'pdkit ids requirement 580 — no requirement is allocated, and the approval refuses an empty set: ' +
      'once for each requirement the plan lists, in its order';

    assert.equal(nextSkill(record), null, 'a command, not a phase');
    assert.equal(nextStep(record), line);
    assert.equal(nextStep(record, { undecided: { round: 1 } }), line);

    assert.equal((await allocateRequirement(580, { home })).value, 1);
    assert.equal(nextStep(await read(580, { home })), '/pd:plan 580 — the plan is written, and the critic\'s round comes next');
  });
});

// The product work an answer implies is new scope: on the issue the branch was
// measured on, the product drove a client and a machine on two versions and
// said nothing. Its requirements and route are triage's to settle, and
// `answered` had no edge back to it: the move to `planned` took the issue
// straight from the answer, with the R-IDs a first triage had allocated for
// the report, or with none when triage found the answer itself and recorded
// nothing. Triage takes it back now, from `answered` to `triaged`, and the
// direct move stays for a record that holds R-IDs.
describe('an answer that implies product work', () => {
  const captured = async (issue) => {
    await mkdir(join(home, 'issues', String(issue), 'validation'), { recursive: true });
    await writeFile(join(home, 'issues', String(issue), 'validation', 'V1.md'), '# RECEIPT V1\n');
  };

  /** Answered from new: triage found the answer itself, and recorded no route and no R-ID. */
  async function answeredFromNew(issue) {
    await captured(issue);
    assert.equal((await transition(issue, 'answered', { home, reason: 'version skew' })).ok, true);
    return read(issue, { home });
  }

  test('pdkit next names /pd:triage for it while no R-ID is allocated, after /pd:close', async () => {
    const record = await answeredFromNew(581);

    assert.equal(nextSkill(record), null, 'what follows is a decision: the reporter confirms, or the work goes on');
    assert.equal(
      nextStep(record),
      '/pd:close 581 — once the reporter confirms; /pd:triage 581 if the answer implied product work: ' +
        'no requirement is allocated for it, and triage settles its requirements and route',
    );
  });

  test('the move to planned is refused there, naming /pd:triage', async () => {
    await answeredFromNew(582);
    const journal = await readJournal({ issue: 582 }, { home });

    const refused = await transition(582, 'planned', { home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /^issue 582 was answered with no requirement allocated, and the product work the answer implies is new scope/);
    assert.match(refused.error, /Run: \/pd:triage 582\./);
    assert.doesNotMatch(refused.error, /is not an allowed transition/);
    assert.equal((await read(582, { home })).state, 'answered', 'a refused move changes nothing');
    assert.deepEqual(await readJournal({ issue: 582 }, { home }), journal, 'a refused move journals nothing');
  });

  // Triage's record step: the R-IDs first, then the move, which records the
  // route — as from `triaged` to itself after a move back cleared one.
  test('triage takes it back from answered with the route and the reason, after the R-IDs, and planning follows', async () => {
    await answeredFromNew(583);

    assert.match((await transition(583, 'triaged', { home, reason: 'decided' })).error, /^issue 583: --route <route> is required/);
    assert.match((await transition(583, 'triaged', { home, route: 'standard' })).error, /^issue 583: --reason is required/);
    assert.equal((await read(583, { home })).state, 'answered', 'a refused move changes nothing');

    assert.equal((await allocateRequirement(583, { home })).value, 1);
    const moved = await transition(583, 'triaged', { home, route: 'multi-slice', reason: 'the product work: warn on the skew; Q1–Q3 decided' });
    assert.equal(moved.ok, true, moved.error);

    const record = await read(583, { home });
    assert.equal(record.route, 'multi-slice');
    assert.deepEqual(
      record.history.map((move) => `${move.from} -> ${move.to}`),
      ['new -> answered', 'answered -> triaged'],
    );
    const last = (await readJournal({ issue: 583 }, { home })).at(-1);
    assert.equal(last.event, 'triaged');
    assert.match(last.detail, /warn on the skew/);

    assert.equal(nextStep(record), '/pd:plan 583');
    assert.equal((await transition(583, 'planned', { home })).ok, true);
    assert.equal((await read(583, { home })).route, 'multi-slice');
  });

  // An answer given after a triage that allocated R-IDs: the direct move stays,
  // and the line names it as before.
  test('a record that holds R-IDs goes straight back to planned, and pdkit next names /pd:plan', async () => {
    await transition(584, 'triaged', { home, route: 'standard', reason: 'decided' });
    await allocateRequirement(584, { home });
    await captured(584);
    await transition(584, 'answered', { home, reason: 'environmental' });

    assert.equal(nextStep(await read(584, { home })), '/pd:close 584 — once the reporter confirms; back to /pd:plan 584 if the answer implied product work');
    assert.equal((await transition(584, 'planned', { home })).ok, true);
  });

  // A plan on the quickfix route has no requirement set to freeze, and could
  // never be approved: the record a hand-typed answer on that route leaves.
  test('on the quickfix route the move to planned is refused as well, and /pd:triage named', async () => {
    await transition(585, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' });
    await captured(585);
    await transition(585, 'answered', { home, reason: 'environmental after all' });

    const refused = await transition(585, 'planned', { home });
    assert.match(refused.error, /^issue 585 was answered with no requirement allocated, on the quickfix route/);
    assert.match(refused.error, /Run: \/pd:triage 585\./);
    assert.match(nextStep(await read(585, { home })), /; \/pd:triage 585 if the answer implied product work/);
  });

  test('an issue adopted at answered is held as any other', async () => {
    assert.equal((await adopt(586, { home, state: 'answered', reason: 'answered before the plugin' })).ok, true);
    assert.match((await transition(586, 'planned', { home })).error, /Run: \/pd:triage 586\./);
  });

  test('the moves offered from answered include triage', () => {
    assert.deepEqual(movesFrom('answered'), ['resolved', 'planned', 'triaged', 'abandoned']);
  });
});

describe('the skill the next step runs', () => {
  test('an ordinary state names its skill', () => {
    assert.equal(nextSkill({ issue: 1, state: 'plan-approved', route: 'standard' }), 'exec');
    assert.equal(nextSkill({ issue: 1, state: 'triaged', route: 'quickfix' }), 'quickfix');
  });

  // nextStep has a line for both, but what follows is a decision, not a phase.
  test('sliced names none: the approval is a human one', () => {
    assert.equal(nextSkill({ issue: 1, state: 'sliced', route: 'standard' }), null);
  });

  // /pd:preflight here runs before any slice branch exists: /pd:pr cuts it and
  // runs preflight as its own step.
  test('an approved graph goes to /pd:pr, which materializes before preflight', () => {
    assert.equal(nextSkill({ issue: 1, state: 'slices-approved', route: 'standard' }), 'pr');
  });

  test('answered names none: closing waits on the reporter', () => {
    assert.equal(nextSkill({ issue: 1, state: 'answered', route: 'standard' }), null);
  });

  test('a terminal state names none', () => {
    assert.equal(nextSkill({ issue: 1, state: 'merged', route: 'standard' }), null);
  });
});

// An open pull request is in one of two states, and they say whose turn it
// is: `pr-open` waits on its reviewer, `review-in-progress` is a round of ours
// under way. `pdkit pr decisions` starts the round, and nothing entered the
// state before it. A round that pushes comes back through preflight-green,
// which `publish --pr` earns and leaves for pr-open; one that answered without
// a push needs a way back of its own, or the issue stays in a round that is
// over and `pdkit next` keeps naming it.
describe('a review round has a state of its own', () => {
  const record = (state) => ({ issue: 77, state, route: 'standard', history: [] });
  const ROUND = { number: 2871, at: '2026-12-10T14:02:11.000Z' };
  const AGENT = { number: 2872, verdictText: '❌ Rejected — 1 blocker(s)', blockers: 1, commit: 'c'.repeat(40), author: 'maintainer1' };

  /** The line, held to name the skill nextSkill names, as a caller prepares the phase from either. */
  const step = (state, context) => {
    const line = nextStep(/** @type {any} */ (record(state)), context);
    assert.equal(line?.match(/^\/pd:([a-z-]+)/)?.[1], nextSkill(/** @type {any} */ (record(state)), context), `nextStep says ${line}`);
    return line;
  };

  test('a round that answered without a push goes back to pr-open, with its reason', async () => {
    await adopt(520, { state: 'pr-open', reason: 'a fixture', home });
    assert.equal((await transition(520, 'review-in-progress', { home, reason: 'review round on #2871: 3 decision(s) kept' })).ok, true);

    const back = await transition(520, 'pr-open', { home, reason: 'round on #2871 answered, nothing pushed' });
    assert.equal(back.ok, true, back.error);

    const saved = await read(520, { home });
    assert.equal(saved.state, 'pr-open');
    assert.deepEqual(
      saved.history.slice(-2).map((move) => `${move.from} -> ${move.to}: ${move.reason}`),
      ['pr-open -> review-in-progress: review round on #2871: 3 decision(s) kept', 'review-in-progress -> pr-open: round on #2871 answered, nothing pushed'],
    );
  });

  test('a round that pushes still goes through preflight-green, which is earned', () => {
    assert.equal(canTransition('review-in-progress', 'preflight-green'), true);
    assert.equal(canTransition('preflight-green', 'pr-open'), true);
    assert.deepEqual(movesFrom('review-in-progress'), ['preflight-green', 'pr-open', 'sliced', 'triaged', 'part-merged', 'merged', 'abandoned']);
  });

  test('pr-open waits on the reviewer: /pd:pr-status, and a round is not read there', () => {
    assert.equal(step('pr-open', {}), '/pd:pr-status');
    assert.equal(step('pr-open', { reviewRound: ROUND }), '/pd:pr-status');
  });

  test('a round under way names /pd:pr-sync with the pull request its decisions were kept on', () => {
    assert.equal(step('review-in-progress', { reviewRound: ROUND }), '/pd:pr-sync 2871 — the round on #2871 is under way: its decisions were last kept 2026-12-10 14:02');
  });

  // The number lives in prs.json, and a round can begin by a move typed by
  // hand: then nothing says which pull request it is on, and a number guessed
  // here would be wrong on any issue with more than one.
  test('a round whose pull request cannot be told keeps the placeholder', () => {
    assert.equal(step('review-in-progress', {}), '/pd:pr-sync <pr>');
    assert.equal(step('review-in-progress', { reviewRound: null }), '/pd:pr-sync <pr>');
  });

  test("a posted run of upstream's review that requested changes still comes first, in either state", () => {
    for (const state of ['pr-open', 'review-in-progress']) {
      assert.match(step(state, { reviewRound: ROUND, agentReview: AGENT }) ?? '', /^\/pd:pr-sync 2872 — upstream's review skill, run by maintainer1, requested changes on cccccccc/);
    }
  });
});

// /pd:resume rebases an open pull request's branch and pushes nothing: the
// rebased branch reaches its pull request in /pd:pr-sync's publish step, and
// the issue is `pr-open` the whole time. Read from the state alone, the line
// named /pd:pr-status, the dashboard, while the skill names /pd:pr-sync, so a
// branch waiting for its push was invisible to the session after it.
// lib/next-context.js hands in each open pull request's local branch beside
// the head prs.json last recorded for it, in merge order.
describe('a branch that no longer stands where its pull request does', () => {
  const record = (state) => ({ issue: 77, state, route: 'standard', history: [] });
  const BRANCH = 'DESKTOP-77/fix-label';
  const HEAD = 'a'.repeat(40);
  const TIP = 'b'.repeat(40);
  /** One open pull request and its branch, moved unless told otherwise. */
  const branch = (over = {}) => ({ number: 2871, branch: BRANCH, head: HEAD, at: '2026-12-01T10:00:00.000Z', source: 'read', tip: TIP, moved: true, ...over });
  const MOVED = `/pd:pr-sync 2871 — ${BRANCH} no longer stands where #2871 does: bbbbbbbb here, aaaaaaaa on the pull request as read from GitHub 2026-12-01 10:00`;

  /** The line, held to name the skill nextSkill names, as a caller prepares the phase from either. */
  const step = (state, context) => {
    const line = nextStep(/** @type {any} */ (record(state)), context);
    assert.equal(line?.match(/^\/pd:([a-z-]+)/)?.[1], nextSkill(/** @type {any} */ (record(state)), context), `nextStep says ${line}`);
    return line;
  };

  test('from pr-open, /pd:pr-sync with the pull request and both commits', () => {
    assert.equal(step('pr-open', { branches: [branch()] }), MOVED);
  });

  // `pdkit publish` keeps the commit it pushed, and the line says which of
  // the two the pull request's commit comes from.
  test('a head publish pushed is named as pushed', () => {
    assert.equal(
      step('pr-open', { branches: [branch({ source: 'pushed' })] }),
      `/pd:pr-sync 2871 — ${BRANCH} no longer stands where #2871 does: bbbbbbbb here, aaaaaaaa on the pull request as pushed 2026-12-01 10:00`,
    );
  });

  test('a branch where its pull request stands is not a case: /pd:pr-status, as before', () => {
    assert.equal(step('pr-open', { branches: [branch({ tip: HEAD, moved: false })] }), '/pd:pr-status');
    assert.equal(step('pr-open', { branches: [] }), '/pd:pr-status');
    assert.equal(step('pr-open', {}), '/pd:pr-status');
  });

  // A skip is never a pass: the bare line would claim every branch was read.
  test('a branch git did not answer for is said, and the step stays the dashboard', () => {
    assert.equal(
      step('pr-open', { branches: [branch({ tip: null, moved: false })] }),
      `/pd:pr-status — whether a branch waits for /pd:pr-sync is not known: ${BRANCH} was not read here`,
    );
    assert.equal(
      step('pr-open', { branches: [branch({ tip: null, moved: false }), branch({ number: 2872, branch: 'DESKTOP-77/2-second', tip: null, moved: false })] }),
      `/pd:pr-status — whether a branch waits for /pd:pr-sync is not known: ${BRANCH} and DESKTOP-77/2-second were not read here`,
    );
  });

  test('a pull request with no head on record is said, with the command that reads one', () => {
    assert.equal(
      step('pr-open', { branches: [branch({ head: null, at: null, source: null, moved: false })] }),
      '/pd:pr-status — whether a branch waits for /pd:pr-sync is not known: #2871 has no head on record (pdkit pr refresh 2871)',
    );
    assert.equal(
      step('pr-open', { branches: [branch({ tip: null, moved: false }), branch({ number: 2872, head: null, at: null, source: null, moved: false })] }),
      `/pd:pr-status — whether a branch waits for /pd:pr-sync is not known: ${BRANCH} was not read here; #2872 has no head on record (pdkit pr refresh 2872)`,
    );
  });

  // A stack /pd:resume rebased: the first in merge order is pushed first, and
  // the line says which come after it. The order is the one handed in.
  test('of several that moved, the first is named and the rest follow it', () => {
    const first = branch({ number: 2873, branch: 'DESKTOP-77/1-first' });
    const second = branch({ number: 2871, branch: 'DESKTOP-77/2-second' });
    const third = branch({ number: 2872, branch: 'DESKTOP-77/3-third' });
    const prefix = '/pd:pr-sync 2873 — DESKTOP-77/1-first no longer stands where #2873 does: bbbbbbbb here, aaaaaaaa on the pull request as read from GitHub 2026-12-01 10:00';

    assert.equal(step('pr-open', { branches: [first, second] }), `${prefix}; then #2871, whose branch has moved too`);
    assert.equal(step('pr-open', { branches: [first, second, third] }), `${prefix}; then #2871 and #2872, whose branches have moved too`);
    assert.equal(step('pr-open', { branches: [branch({ tip: null, moved: false }), first, branch({ number: 2874, tip: HEAD, moved: false })] }), prefix);
  });

  // A maintainer's rejection on the head is a review round, and the push of
  // that round carries the rebase with it.
  test("a maintainer's posted rejection on the head still comes first", () => {
    const agentReview = { number: 2872, verdictText: '❌ Rejected — 1 blocker(s)', blockers: 1, commit: 'c'.repeat(40), author: 'maintainer1' };
    assert.match(step('pr-open', { agentReview, branches: [branch()] }) ?? '', /^\/pd:pr-sync 2872 — upstream's review skill, run by maintainer1, requested changes on cccccccc/);
  });

  // The round's own pull request comes first: its fixes are committed before
  // they are pushed, so a branch ahead of it is the round itself. With none
  // told — a round begun by a move typed by hand — the branch that moved
  // names the pull request rather than the placeholder.
  test('in a round under way the round comes first; with no round told, the branch names the pull request', () => {
    const ROUND = { number: 2870, at: '2026-12-10T14:02:11.000Z' };
    assert.equal(step('review-in-progress', { reviewRound: ROUND, branches: [branch()] }), '/pd:pr-sync 2870 — the round on #2870 is under way: its decisions were last kept 2026-12-10 14:02');
    assert.equal(step('review-in-progress', { reviewRound: null, branches: [branch()] }), MOVED);
    assert.equal(step('review-in-progress', { reviewRound: null, branches: [branch({ tip: null, moved: false })] }), '/pd:pr-sync <pr>');
  });

  test('a proposed amendment still comes before it', () => {
    const amendment = { id: 'A1', tasks: true };
    assert.equal(step('pr-open', { amendment, branches: [branch()] }), '/pd:plan 77 — amendment A1 adds or replaces tasks: it is reviewed as a plan before you approve it');
  });

  test('no other state reads it', () => {
    assert.equal(nextStep(/** @type {any} */ (record('preflight-green')), { branches: [branch()] }), '/pd:pr 77');
    assert.equal(nextStep(/** @type {any} */ (record('slices-approved')), { branches: [branch()] }), '/pd:pr 77');
    assert.equal(nextSkill(/** @type {any} */ (record('merged')), { branches: [branch()] }), null);
  });
});

// After the cut the slice's branch is the slice: a fix lands on it, and the
// working branch the slices were cut from stays at the cut. The series of the
// codified e2e stands for the slice that ships the spec only where its files
// are as that branch has them, which lib/next-context.js reads. Before a push
// that no round of /pd:pr-sync makes, a series that does not stand is
// /pd:validate's. A round under way, and the push /pd:pr-sync makes of a
// rebase, run the e2e at their own preflight step, so they come first: a round
// handed to /pd:validate and back would cost a session each way.
describe('after the cut, the codified e2e is held to the slice that ships it', () => {
  const record = (state) => ({ issue: 77, state, route: 'standard', history: [] });
  const SPEC = 'tests/playwright/src/specs/theme.spec.ts';
  const BRANCH = 'DESKTOP-77/2-dark-theme';
  const TREE = 'a'.repeat(40);
  /** The series against the slice, not standing unless told otherwise. */
  const series = (over = {}) => ({
    slice: 2,
    branch: BRANCH,
    ref: BRANCH,
    spec: SPEC,
    wanted: 3,
    standing: null,
    trees: [{ tree: TREE, consecutive: 3, differs: ['packages/main/src/exec.ts'] }],
    untreed: 0,
    read: true,
    ...over,
  });
  const stands = series({ standing: { tree: TREE, consecutive: 3 }, trees: [{ tree: TREE, consecutive: 3, differs: [] }] });
  const DUE = `/pd:validate 77 — slice #2 ships ${SPEC}, and no series of 3 green runs on record ran on its files as ${BRANCH} has them: the latest, 3 green in a row on tree aaaaaaaa, differs in packages/main/src/exec.ts`;
  const pushed = { number: 2871, branch: BRANCH, head: 'b'.repeat(40), at: '2026-12-01T10:00:00.000Z', source: 'pushed', tip: 'b'.repeat(40), moved: false };

  /** The line, held to name the skill nextSkill names, as a caller prepares the phase from either. */
  const step = (state, context) => {
    const line = nextStep(/** @type {any} */ (record(state)), context);
    assert.equal(line?.match(/^\/pd:([a-z-]+)/)?.[1], nextSkill(/** @type {any} */ (record(state)), context), `nextStep says ${line}`);
    return line;
  };

  test('before its pull request is open, /pd:validate comes before /pd:pr', () => {
    assert.equal(step('slices-approved', { e2e: series() }), DUE);
    assert.equal(step('preflight-green', { e2e: series() }), DUE);
  });

  test('in pr-open, with nothing else waiting, /pd:validate comes before the dashboard', () => {
    assert.equal(step('pr-open', { e2e: series(), branches: [pushed] }), DUE);
  });

  test('a series that stands names the step it did before', () => {
    assert.equal(step('slices-approved', { e2e: stands }), '/pd:pr 77');
    assert.equal(step('preflight-green', { e2e: stands }), '/pd:pr 77');
    assert.equal(step('pr-open', { e2e: stands, branches: [pushed] }), '/pd:pr-status');
    assert.equal(step('slices-approved', { e2e: null }), '/pd:pr 77');
    assert.equal(step('pr-open', {}), '/pd:pr-status');
  });

  test("a maintainer's rejection comes first: its round moves the code again", () => {
    const agentReview = { number: 2872, verdictText: '❌ Rejected — 1 blocker(s)', blockers: 1, commit: 'c'.repeat(40), author: 'maintainer1' };
    for (const state of ['pr-open', 'review-in-progress']) {
      assert.match(step(state, { agentReview, e2e: series() }) ?? '', /^\/pd:pr-sync 2872 — upstream's review skill, run by maintainer1, requested changes on cccccccc/);
    }
  });

  test('a round under way comes first, and the rebase /pd:pr-sync pushes: it runs the e2e at its preflight', () => {
    const reviewRound = { number: 2871, at: '2026-12-10T14:02:11.000Z' };
    const rebased = { ...pushed, tip: 'd'.repeat(40), moved: true };
    assert.equal(step('review-in-progress', { reviewRound, e2e: series() }), '/pd:pr-sync 2871 — the round on #2871 is under way: its decisions were last kept 2026-12-10 14:02');
    assert.equal(step('review-in-progress', { e2e: series() }), '/pd:pr-sync <pr>');
    assert.match(step('pr-open', { branches: [rebased], e2e: series() }) ?? '', new RegExp(`^/pd:pr-sync 2871 — ${BRANCH} no longer stands where #2871 does`));
    assert.match(step('review-in-progress', { branches: [rebased], e2e: series() }) ?? '', new RegExp(`^/pd:pr-sync 2871 — ${BRANCH} no longer stands where #2871 does`));
  });

  test('a proposed amendment comes first', () => {
    const amendment = { id: 'A1', tasks: true };
    assert.equal(step('preflight-green', { amendment, e2e: series() }), '/pd:plan 77 — amendment A1 adds or replaces tasks: it is reviewed as a plan before you approve it');
  });

  // No more than was measured: which runs there are, on which trees, and
  // which of the slice's files each one differs in.
  test('the line says why the series does not stand', () => {
    const why = (over) => step('slices-approved', { e2e: series(over) })?.split(' has them: ')[1];

    assert.equal(why({ trees: [], untreed: 4 }), 'the 4 run(s) on record name no tree');
    assert.equal(why({ trees: [] }), 'none is on record');
    assert.equal(
      why({ trees: [{ tree: TREE, consecutive: 1, differs: [] }, { tree: 'b'.repeat(40), consecutive: 3, differs: ['a.ts'] }] }),
      '1 of 3 green in a row on tree aaaaaaaa, which holds them',
    );
    assert.equal(why({ trees: [{ tree: TREE, consecutive: 2, differs: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'] }] }), 'the latest, 2 green in a row on tree aaaaaaaa, differs in a.ts, b.ts, c.ts and 2 more');
    assert.equal(why({ trees: [{ tree: TREE, consecutive: 3, differs: null }] }), 'the latest, 3 green in a row on tree aaaaaaaa, could not be compared here');
  });

  test('before the slice is cut, the commit it is cut from is what was read', () => {
    assert.equal(
      step('slices-approved', { e2e: series({ branch: null, ref: 'c'.repeat(40), trees: [] }) }),
      `/pd:validate 77 — slice #2 ships ${SPEC}, and no series of 3 green runs on record ran on its files as cccccccc, the commit the slices are cut from, has them: none is on record`,
    );
  });

  // A skip is never a pass, and nothing unread sends anybody to a phase.
  test('a series git could not compare is said on /pd:pr, and sends nobody to /pd:validate', () => {
    assert.equal(
      step('slices-approved', { e2e: series({ read: false }) }),
      `/pd:pr 77 — whether a series of ${SPEC} on record ran on slice #2's files as ${BRANCH} has them was not read here`,
    );
    assert.equal(step('pr-open', { e2e: series({ read: false }), branches: [pushed] }), '/pd:pr-status');
  });

  test('no other state reads it', () => {
    assert.equal(step('audited', { e2e: series() }), '/pd:slice 77');
    assert.equal(step('review-in-progress', { e2e: series() }), '/pd:pr-sync <pr>');
    assert.equal(nextStep(/** @type {any} */ (record('sliced')), { e2e: series() }), 'pdkit state 77 --to slices-approved — approval is yours; branches are cut from it');
    assert.equal(nextSkill(/** @type {any} */ (record('merged')), { e2e: series() }), null);
  });
});

// From `pr-open` the line named the dashboard whatever the graph held: never
// /pd:pr for a slice with no pull request yet, though /pd:pr runs from there
// for the next slice, and never /pd:resume for a slice still standing on the
// end of one that squash-merged, though `pr create` refuses it naming
// /pd:resume. lib/next-context.js hands in, for `pr-open`, what
// pullRequestBase would answer for each slice, short of upstream: the slices
// on a settled slice's end, the first that opens now, and what it could not
// tell. Each case below is one line the machine writes from them, and each
// pair that competes is held in its order. `slices-approved` and
// `preflight-green` read the slices on a settled end too, and what could not
// be told: /pd:pr there met the refusal pdkit next could have named.
describe('from pr-open, the slices of a graph: the next one, and one on a settled slice\'s end', () => {
  const record = (state) => ({ issue: 77, state, route: 'standard', history: [] });
  const SECOND = 'DESKTOP-77/2-second';
  const THIRD = 'DESKTOP-77/3-third';
  const END = 'e'.repeat(40);
  /** The slices' facts, nothing in them unless told. */
  const stack = (over = {}) => ({ ends: [], next: null, pushed: null, unknown: [], ...over });
  const NEXT = { index: 2, branch: SECOND, base: 'main', cut: false, below: null, on: null };
  // A publish that stopped after its push: the gate let slice #3's push
  // through, and no pull request on record opens from it.
  const PUSHED = { index: 3, branch: THIRD, at: '2026-12-12T09:30:00Z', base: 'main' };
  const PUBLISHING = `/pd:pr 77 — slice #3's publish is under way: the gate let a push of ${THIRD} through 2026-12-12 09:30, and no pull request on record opens from it; it opens against main`;
  const MERGED = { index: 2, branch: SECOND, pr: null, below: { index: 1, pr: 2870, state: 'merged' }, base: END, baseBranch: 'upstream/main', cut: true, onBase: false };
  const CLOSED = { index: 3, branch: THIRD, pr: 2873, below: { index: 1, pr: 2870, state: 'closed' }, base: END, baseBranch: 'upstream/main', cut: true, onBase: false };
  const OPENS = `/pd:pr 77 — slice #2 has no pull request yet, and opens against main`;
  const RESUME = `/pd:resume 77 — ${SECOND} stands on eeeeeeee, where slice #1 ended, and #2870 merged: upstream/main does not have that commit, and the branch moves onto it past the merge`;
  const RECUT = `/pd:slice 77 — slice #1's pull request #2870 closed without merging: its work will not land, and ${THIRD} stands on it: what slice #3 carries is a new cut, approved again`;
  const CLOSED_BELOW = "/pd:slice 77 — slice #1's pull request #2870 closed without merging: its work will not land, and slice #3 is stacked on it";
  const AGENT = { number: 2872, verdictText: '❌ Rejected — 1 blocker(s)', blockers: 1, commit: 'c'.repeat(40), author: 'maintainer1' };
  const REJECTED = /^\/pd:pr-sync 2872 — upstream's review skill, run by maintainer1, requested changes on cccccccc/;
  const moved = { number: 2871, branch: 'DESKTOP-77/1-first', head: 'a'.repeat(40), at: '2026-12-01T10:00:00.000Z', source: 'read', tip: 'b'.repeat(40), moved: true };
  const MOVED = /^\/pd:pr-sync 2871 — DESKTOP-77\/1-first no longer stands where #2871 does/;
  const SPEC = 'tests/playwright/src/specs/theme.spec.ts';
  const due = { slice: 2, branch: SECOND, ref: SECOND, spec: SPEC, wanted: 3, standing: null, trees: [{ tree: 'f'.repeat(40), consecutive: 3, differs: ['a.ts'] }], untreed: 0, read: true };

  /** The line, held to name the skill nextSkill names, as a caller prepares the phase from either. */
  const step = (state, context) => {
    const line = nextStep(/** @type {any} */ (record(state)), context);
    assert.equal(line?.match(/^\/pd:([a-z-]+)/)?.[1], nextSkill(/** @type {any} */ (record(state)), context), `nextStep says ${line}`);
    return line;
  };

  test('a slice with no pull request that opens now: /pd:pr, naming it and what it opens against', () => {
    assert.equal(step('pr-open', { stack: stack({ next: NEXT }) }), OPENS);
    assert.equal(step('pr-open', { stack: stack({ next: { ...NEXT, base: 'DESKTOP-77/1-first' } }) }), '/pd:pr 77 — slice #2 has no pull request yet, and opens against DESKTOP-77/1-first');
  });

  // No more than was measured: where the branch stands, or, not cut yet,
  // where /pd:pr's first cut stands, which standingOf says. Only above a slice
  // that merged: above one closed without merging no slice opens, cut or not
  // (below).
  test('above a slice whose pull request merged, the line says where it stands, or where it is cut', () => {
    const merged = { index: 1, pr: 2870, state: 'merged' };
    assert.equal(
      step('pr-open', { stack: stack({ next: { ...NEXT, below: merged, cut: true, on: 'upstream/main' } }) }),
      `${OPENS}: #1 below it merged (#2870), and ${SECOND} stands on a commit upstream/main has`,
    );
    assert.equal(
      step('pr-open', { stack: stack({ next: { ...NEXT, below: merged, cut: false, on: 'upstream/main' } }) }),
      `${OPENS}: #1 below it merged (#2870), and it is cut on upstream/main`,
    );
  });

  test('a slice still on the end of one that merged: /pd:resume, as the refusal to open it names', () => {
    assert.equal(step('pr-open', { stack: stack({ ends: [MERGED] }) }), RESUME);
    assert.equal(step('pr-open', { stack: stack({ ends: [{ ...MERGED, pr: 2874 }] }) }), RESUME, 'its pull request open or not');
  });

  test('a slice on the end of one closed without merging: /pd:slice, a new cut, as the refusal to open it names', () => {
    assert.equal(step('pr-open', { stack: stack({ ends: [CLOSED] }) }), RECUT);
  });

  // The cut approved stacks it on work that will not land, wherever its branch
  // stands: on main, as materialize cut it before it refused to, it goes
  // without that work; not cut, a first cut on main would too. The line says
  // which, no wider than measured.
  test('above a slice closed without merging, cut on the base branch or not cut here: /pd:slice too, saying which', () => {
    assert.equal(
      step('pr-open', { stack: stack({ ends: [{ ...CLOSED, pr: null, onBase: true }] }) }),
      `${CLOSED_BELOW}, though ${THIRD} stands on a commit upstream/main has, without that work: what slice #3 carries is a new cut, approved again`,
    );
    assert.equal(
      step('pr-open', { stack: stack({ ends: [{ ...CLOSED, pr: null, base: null, cut: false, onBase: true }] }) }),
      `${CLOSED_BELOW}, with no branch here: what slice #3 carries is a new cut, approved again`,
    );
  });

  test('nothing to open and nothing on a settled end: the dashboard, as before', () => {
    assert.equal(step('pr-open', { stack: stack() }), '/pd:pr-status');
    assert.equal(step('pr-open', { stack: null }), '/pd:pr-status');
    assert.equal(step('pr-open', {}), '/pd:pr-status');
  });

  // A skip is never a pass: a slice whose standing was not read may be one
  // /pd:resume or /pd:pr was for, and the bare line would claim none is.
  test('what could not be told is said, on the dashboard and on /pd:pr', () => {
    const standing = { kind: 'standing', index: 2, error: 'where slice #1 ended is not known here: nothing records it' };
    const fork = { kind: 'fork', index: 2, base: 'DESKTOP-77/1-first' };
    const strays = { kind: 'strays', prs: [2875] };
    assert.equal(step('pr-open', { stack: stack({ unknown: [standing] }) }), '/pd:pr-status — slice #2: where slice #1 ended is not known here: nothing records it');
    assert.equal(
      step('pr-open', { stack: stack({ unknown: [fork] }) }),
      '/pd:pr-status — whether slice #2 opens now is not known: repo.fork is not set, so whether upstream has DESKTOP-77/1-first is not on record',
    );
    assert.equal(step('pr-open', { stack: stack({ unknown: [strays] }) }), '/pd:pr-status — which slice has no pull request yet is not known: #2875 is open on no slice of the graph');
    assert.equal(
      step('pr-open', { stack: stack({ next: { ...NEXT, index: 3, branch: THIRD }, unknown: [standing] }) }),
      '/pd:pr 77 — slice #3 has no pull request yet, and opens against main; slice #2: where slice #1 ended is not known here: nothing records it',
    );
    assert.equal(
      step('pr-open', { branches: [{ ...moved, tip: null, moved: false }], stack: stack({ unknown: [standing] }) }),
      '/pd:pr-status — whether a branch waits for /pd:pr-sync is not known: DESKTOP-77/1-first was not read here; slice #2: where slice #1 ended is not known here: nothing records it',
    );
    assert.equal(
      step('pr-open', { branches: [{ ...moved, tip: null, moved: false }], stack: stack({ next: NEXT }) }),
      `${OPENS}; whether a branch waits for /pd:pr-sync is not known: DESKTOP-77/1-first was not read here`,
    );
  });

  // The order. A round on an open pull request comes first: a maintainer's
  // run that requested changes, a round under way, a push waiting — each is
  // /pd:pr-sync's, and its push carries the branch as it stands, as a round
  // above a merged slice does (skills/pr-sync/cascade.md). Then a slice on a
  // settled slice's end, /pd:resume before /pd:slice: /pd:resume moves the
  // first and stops on the second for the person, and a re-cut is read from
  // branches that stand on today's upstream. Then the series of the e2e, which
  // /pd:resume and a re-cut would make due again. Then the next slice; then
  // the dashboard.
  test("a maintainer's posted rejection comes before every one of them", () => {
    for (const facts of [{ next: NEXT }, { ends: [MERGED] }, { ends: [CLOSED] }]) {
      assert.match(step('pr-open', { agentReview: AGENT, stack: stack(facts) }) ?? '', REJECTED);
    }
  });

  test('a round under way comes first: review-in-progress reads none of them', () => {
    const reviewRound = { number: 2871, at: '2026-12-10T14:02:11.000Z' };
    for (const facts of [{ next: NEXT }, { ends: [MERGED] }, { ends: [CLOSED] }, { pushed: PUSHED }]) {
      assert.equal(step('review-in-progress', { reviewRound, stack: stack(facts) }), '/pd:pr-sync 2871 — the round on #2871 is under way: its decisions were last kept 2026-12-10 14:02');
      assert.equal(step('review-in-progress', { stack: stack(facts) }), '/pd:pr-sync <pr>');
    }
  });

  test('a branch that no longer stands where its pull request does comes before every one of them', () => {
    for (const facts of [{ next: NEXT }, { ends: [MERGED] }, { ends: [CLOSED] }]) {
      assert.match(step('pr-open', { branches: [moved], stack: stack(facts) }) ?? '', MOVED);
    }
  });

  test('/pd:resume before /pd:slice, whichever merges first', () => {
    assert.equal(step('pr-open', { stack: stack({ ends: [{ ...CLOSED, index: 2 }, { ...MERGED, index: 3 }] }) }), RESUME);
    assert.match(step('pr-open', { stack: stack({ ends: [{ ...CLOSED, index: 2 }, { ...MERGED, index: 3, branch: THIRD }] }) }) ?? '', /^\/pd:resume 77 — DESKTOP-77\/3-third stands on/);
  });

  test('a slice on a settled end comes before the next slice, /pd:pr for it included', () => {
    assert.equal(step('pr-open', { stack: stack({ ends: [MERGED], next: { ...NEXT, index: 3, branch: THIRD } }) }), RESUME);
    assert.equal(step('pr-open', { stack: stack({ ends: [CLOSED], next: NEXT }) }), RECUT);
  });

  test('a slice on a settled end comes before the series of the e2e; the series before the next slice', () => {
    assert.equal(step('pr-open', { e2e: due, stack: stack({ ends: [MERGED] }) }), RESUME);
    assert.equal(step('pr-open', { e2e: due, stack: stack({ ends: [CLOSED] }) }), RECUT);
    assert.match(step('pr-open', { e2e: due, stack: stack({ next: NEXT }) }) ?? '', /^\/pd:validate 77 — slice #2 ships /);
  });

  // The series line for /pd:pr is about the slice that ships the spec: on the
  // next slice it is said; on one already open it is not, as before.
  test('a series not read is said on /pd:pr when the next slice ships the spec', () => {
    assert.equal(
      step('pr-open', { e2e: { ...due, read: false }, stack: stack({ next: NEXT }) }),
      `/pd:pr 77 — whether a series of ${SPEC} on record ran on slice #2's files as ${SECOND} has them was not read here`,
    );
    assert.equal(step('pr-open', { e2e: { ...due, slice: 1, read: false }, stack: stack({ next: NEXT }) }), OPENS);
  });

  // The series' line is the one /pd:pr gets there, in place of the next
  // slice's, and it dropped what could not be told, which the next slice's
  // line says — an open pull request's branch not read, a slice whose
  // standing was not, a fork not set. 32add84 had the two other states say it
  // on that line; `pr-open` says it the same way, from the same list.
  test('and with it what could not be told, as the next slice\'s line says it', () => {
    const SERIES = `/pd:pr 77 — whether a series of ${SPEC} on record ran on slice #2's files as ${SECOND} has them was not read here`;
    const standing = { kind: 'standing', index: 3, error: 'where slice #1 ended is not known here: nothing records it' };
    const fork = { kind: 'fork', index: 3, base: 'DESKTOP-77/1-first' };
    assert.equal(
      step('pr-open', { e2e: { ...due, read: false }, stack: stack({ next: NEXT, unknown: [standing] }) }),
      `${SERIES}; slice #3: where slice #1 ended is not known here: nothing records it`,
    );
    assert.equal(
      step('pr-open', { branches: [{ ...moved, tip: null, moved: false }], e2e: { ...due, read: false }, stack: stack({ next: NEXT, unknown: [fork] }) }),
      `${SERIES}; whether a branch waits for /pd:pr-sync is not known: DESKTOP-77/1-first was not read here; ` +
        'whether slice #3 opens now is not known: repo.fork is not set, so whether upstream has DESKTOP-77/1-first is not on record',
    );
  });

  test('a proposed amendment still comes first', () => {
    const amendment = { id: 'A1', tasks: true };
    for (const state of ['pr-open', 'slices-approved', 'preflight-green']) {
      for (const facts of [{ next: NEXT }, { ends: [MERGED] }, { ends: [CLOSED] }, { pushed: PUSHED, ends: [MERGED] }, { pushed: { ...PUSHED, index: null } }]) {
        assert.equal(step(state, { amendment, stack: stack(facts) }), '/pd:plan 77 — amendment A1 adds or replaces tasks: it is reviewed as a plan before you approve it');
      }
    }
  });

  // A re-cut brings an issue back to `slices-approved` with its pull requests
  // kept, and after a slice merged or closed one stacked on it can still stand
  // on its end; `preflight-green` is a publish that stopped partway, and
  // publish refuses such a slice from it as from anywhere. So both name what
  // the refusal names, before the series and before the state's own /pd:pr,
  // in the order pr-open names them. What does not apply is left out: a round
  // on an open pull request — /pd:pr-sync runs from `pr-open` and
  // `review-in-progress` only — and the next slice, since /pd:pr is these
  // states' own step.
  test('slices-approved and preflight-green name a slice on a settled end, in pr-open\'s order', () => {
    for (const state of ['slices-approved', 'preflight-green']) {
      assert.equal(step(state, { stack: stack({ ends: [MERGED] }) }), RESUME, state);
      assert.equal(step(state, { stack: stack({ ends: [CLOSED] }) }), RECUT, state);
      assert.equal(step(state, { stack: stack({ ends: [{ ...CLOSED, pr: null, base: null, cut: false, onBase: true }] }) }), `${CLOSED_BELOW}, with no branch here: what slice #3 carries is a new cut, approved again`);
      assert.equal(step(state, { stack: stack({ ends: [{ ...CLOSED, index: 2 }, { ...MERGED, index: 3 }] }) }), RESUME, '/pd:resume before /pd:slice');
      assert.equal(step(state, { e2e: due, stack: stack({ ends: [CLOSED] }) }), RECUT, 'before the series');
      assert.equal(step(state, { stack: stack({ ends: [MERGED], next: NEXT }) }), RESUME, 'before /pd:pr');
    }
  });

  test('there a round on an open pull request is not read, nor the next slice: /pd:pr stays the state\'s own line', () => {
    for (const state of ['slices-approved', 'preflight-green']) {
      assert.equal(step(state, { agentReview: AGENT, stack: stack({ ends: [MERGED] }) }), RESUME, state);
      assert.equal(step(state, { branches: [moved], stack: stack({ ends: [CLOSED] }) }), RECUT, state);
      assert.equal(step(state, { stack: stack({ next: NEXT }) }), '/pd:pr 77', state);
      assert.equal(step(state, { stack: stack() }), '/pd:pr 77', state);
      assert.equal(step(state, {}), '/pd:pr 77', state);
      assert.match(step(state, { e2e: due, stack: stack() }) ?? '', /^\/pd:validate 77 — slice #2 ships /, state);
    }
  });

  // A skip is never a pass: a slice whose standing was not read may be one
  // the refusal would name — on the series' line too, when /pd:pr says the
  // series was not read either.
  test('there what could not be told is said on /pd:pr', () => {
    const standing = { kind: 'standing', index: 2, error: 'where slice #1 ended is not known here: nothing records it' };
    for (const state of ['slices-approved', 'preflight-green']) {
      assert.equal(step(state, { stack: stack({ unknown: [standing] }) }), '/pd:pr 77 — slice #2: where slice #1 ended is not known here: nothing records it', state);
      assert.equal(
        step(state, { e2e: { ...due, read: false }, stack: stack({ unknown: [standing] }) }),
        `/pd:pr 77 — whether a series of ${SPEC} on record ran on slice #2's files as ${SECOND} has them was not read here; ` +
          'slice #2: where slice #1 ended is not known here: nothing records it',
        state,
      );
    }
  });

  // A publish that stopped after its push: /pd:pr's publish for a slice had
  // the gate let its push through, then stopped before the pull request
  // opened. Its branch is on the fork as pushed, and `pdkit publish` pushes
  // without a lease, so whatever moves the branch first — /pd:resume's rebase,
  // a new cut, a round's cascade — leaves a branch no pdkit command can push.
  // 32add84 had preflight-green name /pd:resume or /pd:slice first. Finishing
  // the publish comes before them, in all three states, and from `pr-open`
  // before a round on an open pull request too: a cascade restacks a slice
  // stacked on the one a round fixes. Only a proposed amendment, which moves
  // no branch, comes first.
  test('a publish under way: /pd:pr for its slice, saying what the journal and the record show', () => {
    for (const state of ['slices-approved', 'preflight-green', 'pr-open']) {
      assert.equal(step(state, { stack: stack({ pushed: PUSHED }) }), PUBLISHING, state);
    }
  });

  test('in slices-approved and preflight-green it comes before a slice on a settled end, the series and the state\'s own /pd:pr', () => {
    for (const state of ['slices-approved', 'preflight-green']) {
      assert.equal(step(state, { stack: stack({ ends: [MERGED], pushed: PUSHED }) }), PUBLISHING, `${state}: before /pd:resume`);
      assert.equal(step(state, { stack: stack({ ends: [{ ...CLOSED, index: 2, branch: SECOND }], pushed: PUSHED }) }), PUBLISHING, `${state}: before /pd:slice`);
      assert.equal(step(state, { e2e: due, stack: stack({ pushed: PUSHED }) }), PUBLISHING, `${state}: before the series`);
      assert.equal(step(state, { e2e: { ...due, read: false }, stack: stack({ pushed: PUSHED }) }), PUBLISHING, `${state}: before the series not read`);
    }
  });

  test('from pr-open it comes before a round on an open pull request too, and before the next slice', () => {
    assert.equal(step('pr-open', { agentReview: AGENT, stack: stack({ pushed: PUSHED }) }), PUBLISHING, "before a maintainer's rejection");
    assert.equal(step('pr-open', { branches: [moved], stack: stack({ pushed: PUSHED }) }), PUBLISHING, 'before a push waiting');
    assert.equal(step('pr-open', { stack: stack({ ends: [MERGED], pushed: PUSHED }) }), PUBLISHING, 'before /pd:resume');
    assert.equal(step('pr-open', { e2e: due, stack: stack({ next: NEXT, pushed: PUSHED }) }), PUBLISHING, 'before the series');
    assert.equal(step('pr-open', { stack: stack({ next: NEXT, pushed: PUSHED }) }), PUBLISHING, 'before the next slice');
  });

  // A skip is never a pass, here as on every /pd:pr line of these states.
  test('what could not be told is said on it', () => {
    const standing = { kind: 'standing', index: 2, error: 'where slice #1 ended is not known here: nothing records it' };
    for (const state of ['slices-approved', 'preflight-green', 'pr-open']) {
      assert.equal(
        step(state, { stack: stack({ pushed: PUSHED, unknown: [standing] }) }),
        `${PUBLISHING}; slice #2: where slice #1 ended is not known here: nothing records it`,
        state,
      );
    }
    assert.equal(
      step('pr-open', { branches: [{ ...moved, tip: null, moved: false }], stack: stack({ pushed: PUSHED }) }),
      `${PUBLISHING}; whether a branch waits for /pd:pr-sync is not known: DESKTOP-77/1-first was not read here`,
    );
  });

  // An issue with one branch to open — a graph of one slice, or none, as on
  // the quickfix route — had no publish under way read at all: the next /pd:pr
  // started over, and the squash of its step 2 moved the branch the stopped
  // push had left on the fork, so publish's plain push was refused.
  // lib/next-context.js reads it for those too, and a graph of one slice
  // names its slice, #1, in PUBLISHING's words. With no graph there is no
  // slice to name: the publish is the issue's own, and the rest of the line
  // is the same.
  test('with no graph the publish under way is the issue\'s own, in the same words', () => {
    const own = { index: null, branch: 'DESKTOP-77/fix', at: '2026-12-12T09:30:00Z', base: 'main' };
    const ITS =
      '/pd:pr 77 — its publish is under way: the gate let a push of DESKTOP-77/fix through 2026-12-12 09:30, ' +
      'and no pull request on record opens from it; it opens against main';
    for (const state of ['slices-approved', 'preflight-green', 'pr-open']) {
      assert.equal(step(state, { stack: stack({ pushed: own }) }), ITS, state);
    }
    assert.equal(
      step('pr-open', { branches: [{ ...moved, tip: null, moved: false }], stack: stack({ pushed: own }) }),
      `${ITS}; whether a branch waits for /pd:pr-sync is not known: DESKTOP-77/1-first was not read here`,
      'what could not be told, said on it as on a slice\'s',
    );
    assert.equal(step('pr-open', { agentReview: AGENT, stack: stack({ pushed: own }) }), ITS, "before a maintainer's rejection, as a slice's");
  });

  test('no other state reads them', () => {
    const facts = stack({ ends: [MERGED, CLOSED], next: NEXT, pushed: PUSHED, unknown: [{ kind: 'strays', prs: [2875] }] });
    assert.equal(step('audited', { stack: facts }), '/pd:slice 77');
    assert.equal(step('validated', { stack: facts }), '/pd:audit 77');
    assert.equal(nextSkill(/** @type {any} */ (record('sliced')), { stack: facts }), null);
    assert.equal(nextSkill(/** @type {any} */ (record('merged')), { stack: facts }), null);
  });

  test('the skill that moves a slice on from a settled slice\'s end is one table, which the refusals name too', () => {
    assert.deepEqual(stateModule.ABOVE_SETTLED, { merged: 'resume', closed: 'slice' });
    assert.ok(Object.isFrozen(stateModule.ABOVE_SETTLED));
  });
});

// A rollback that ends a review round plans the move with everything else it
// puts back, and has to know before it starts that the machine will take it:
// a refusal found halfway is half a rollback. The check is transition()'s
// own, without the writes.
describe('a transition checked without being made', () => {
  test('answers as transition() would, and writes nothing', async () => {
    await adopt(530, { state: 'pr-open', reason: 'a fixture', home });
    const before = await read(530, { home });
    const journaled = (await readJournal({ issue: 530 }, { home })).length;

    const accepted = await checkTransition(530, 'review-in-progress', { home, reason: 'review round on #1: 1 decision(s) kept' });
    assert.deepEqual([accepted.ok, accepted.from, accepted.to, accepted.error], [true, 'pr-open', 'review-in-progress', undefined]);

    const noEdge = await checkTransition(530, 'planned', { home });
    assert.equal(noEdge.ok, false);
    assert.match(noEdge.error ?? '', /^pr-open -> planned is not an allowed transition/);

    // An entry rule, not the edge: a rework needs its reason.
    const unreasoned = await checkTransition(530, 'triaged', { home });
    assert.equal(unreasoned.ok, false);
    assert.equal(unreasoned.error, (await transition(530, 'triaged', { home })).error);

    assert.deepEqual(await read(530, { home }), before, 'the record is as it was');
    assert.equal((await readJournal({ issue: 530 }, { home })).length, journaled, 'and the journal');
  });
});

// The quickfix route is /pd:quickfix, then /pd:preflight, then /pd:pr, and
// /pd:preflight moves no state: preflight-green is earned in /pd:pr's publish.
// So the issue is `quickfix` on both sides of /pd:preflight, and `pdkit next`
// named /pd:preflight again after a green run while the skill named /pd:pr.
// The run on record tells the two sides apart; lib/next-context.js reads it.
describe('the quickfix route reaches /pd:pr through /pd:preflight', () => {
  const record = { issue: 42, state: 'quickfix', route: 'quickfix', history: [] };
  const HEAD = 'a'.repeat(40);
  const SQUASHED = 'b'.repeat(40);
  const BRANCH = 'DESKTOP-42/fix-label';
  const green = (over = {}) => ({
    preflight: { head: HEAD, branch: BRANCH, at: '2026-12-10T10:00:00.000Z', failed: [], tip: HEAD, moved: false, ...over },
  });

  /** The line, held to name the skill nextSkill names: a caller prepares the phase from either. */
  const step = (context) => {
    const line = nextStep(/** @type {any} */ (record), context);
    assert.equal(line?.match(/^\/pd:([a-z-]+)/)?.[1], nextSkill(/** @type {any} */ (record), context), `nextStep says ${line}`);
    return line;
  };

  test('/pd:preflight while no full run is on record', () => {
    assert.equal(step({}), '/pd:preflight 42');
    assert.equal(step({ preflight: null }), '/pd:preflight 42');
  });

  test('/pd:pr once a full run found nothing that blocks, naming the commit it ran on', () => {
    assert.equal(step(green()), `/pd:pr 42 — a full preflight run found nothing that blocks on aaaaaaaa, where ${BRANCH} stands`);
  });

  // A squash makes a new commit on the same tree, and /pd:pr's preflight takes
  // the tree's pass: nothing new to measure, so no run in between.
  test('a new commit on the same tree goes to /pd:pr, and the line names both', () => {
    assert.equal(
      step(green({ tip: SQUASHED })),
      `/pd:pr 42 — a full preflight run found nothing that blocks on aaaaaaaa, and ${BRANCH} stands on the same tree at bbbbbbbb`,
    );
  });

  // Run outside a checkout of the fork, nothing says where the branch is. The
  // line names the run and says what was not read, rather than sending the
  // issue back to a preflight that would leave the answer as it is.
  test('where the branch stands, unread, is said, and the run still names /pd:pr', () => {
    assert.equal(step(green({ tip: null })), `/pd:pr 42 — a full preflight run found nothing that blocks on aaaaaaaa; where ${BRANCH} stands now was not read here`);
  });

  // A round of fixes after the run: the green is about code the branch no
  // longer holds, and /pd:pr would test the new tree on its own model.
  test('a branch moved off the tree the run measured goes back to /pd:preflight', () => {
    assert.equal(step(green({ tip: SQUASHED, moved: true })), `/pd:preflight 42 — ${BRANCH} has moved to bbbbbbbb since the full run on aaaaaaaa`);
  });

  test('a blocking failure is not green: /pd:preflight, naming the checks', () => {
    assert.equal(step(green({ failed: ['tests', 'lint'] })), '/pd:preflight 42 — the latest full run, on aaaaaaaa, failed tests, lint');
  });

  // The code changes in /pd:quickfix alone, so an open review of the branch
  // sends it there whatever preflight said.
  test('an open review of the whole branch still comes first', () => {
    const line = step({ ...green(), wholeReview: { open: 2, verdictText: '❌ Rejected — 2 blocker(s)', sha: HEAD } });
    assert.match(line ?? '', /^\/pd:quickfix 42 — upstream's review of the branch left 2 finding\(s\) open on aaaaaaaa/);
  });

  test('no other state reads it', () => {
    assert.equal(nextStep({ issue: 42, state: 'slices-approved', route: 'standard' }, green()), '/pd:pr 42');
    assert.equal(nextStep({ issue: 42, state: 'triaged', route: 'quickfix' }, green()), '/pd:quickfix 42');
  });
});

// The one write the freeze lets through. 18915: A1 approved, the record still R1–R6
// frozen at next 7, and the only way to make it say R1, R3, R5, R7, R8 was
// `node -e` on state.json. These are that issue's numbers.
describe('amending a frozen requirement set', () => {
  const row = (ids, change, by = null, line = 1) => ({ ids, change, by, detail: '', wrote: by ? `${change} by ${by}` : change, line, problem: null });
  const A1 = [
    row(['R7'], 'added'),
    row(['R8'], 'added'),
    row(['R2', 'R6'], 'withdrawn'),
    row(['R4'], 'superseded', 'R8'),
    row(['R1', 'R3', 'R5'], 'unchanged'),
  ];
  const SIX = { ids: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'], next: 7, frozen: true };

  test('adds, removes and moves the counter on', () => {
    const result = amendedRequirements(SIX, A1);

    assert.equal(result.ok, true, result.problems.join('; '));
    assert.deepEqual(result.after, ['R1', 'R3', 'R5', 'R7', 'R8']);
    assert.equal(result.next, 9);
    assert.deepEqual(result.added, ['R7', 'R8']);
    assert.deepEqual(result.removed, ['R2', 'R4', 'R6']);
  });

  test('an unrecognized row refuses the whole table and names its line', () => {
    const result = amendedRequirements(SIX, [...A1, { ...row(['R3'], null, null, 24), wrote: 'dropped', problem: '"dropped" is not a change' }]);

    assert.equal(result.ok, false);
    assert.deepEqual(result.after, SIX.ids, 'nothing is half-applied');
    assert.match(result.problems.join(), /line 24: "dropped"/);
  });

  test('new R-IDs continue the numbering: no gap, no reuse', () => {
    assert.match(amendedRequirements(SIX, [row(['R9'], 'added')]).problems.join(), /R9 is added where R7 comes next/);
    // R2 was allocated once and means that requirement forever.
    const reused = amendedRequirements({ ids: ['R1'], next: 3 }, [row(['R2'], 'added')]);
    assert.match(reused.problems.join(), /means one requirement forever/);
  });

  test('a requirement given way to has to exist afterwards', () => {
    assert.match(amendedRequirements(SIX, [row(['R4'], 'replaced', 'R9')]).problems.join(), /gives way to R9/);
    assert.match(amendedRequirements(SIX, [row(['R7'], 'added'), row(['R7'], 'withdrawn')]).problems.join(), /one row per requirement/);
  });

  test('withdrawing or keeping what the set does not have is refused', () => {
    assert.match(amendedRequirements(SIX, [row(['R12'], 'withdrawn')]).problems.join(), /has no R12/);
    assert.match(amendedRequirements(SIX, [row(['R12'], 'unchanged')]).problems.join(), /has no R12/);
  });

  // What 18915 looks like now: the record already mended by hand. Applying the
  // table again would refuse on its own added IDs, so it is recognized instead.
  test('a set that already says what the table says is reflected, not reapplied', () => {
    const result = amendedRequirements({ ids: ['R1', 'R3', 'R5', 'R7', 'R8'], next: 9 }, A1);

    assert.equal(result.ok, true);
    assert.equal(result.reflected, true);
    assert.deepEqual(result.after, ['R1', 'R3', 'R5', 'R7', 'R8']);
    assert.equal(result.next, 9);
  });

  describe('amendRequirements', () => {
    const ISSUE = 4620;
    const amendment = (status) => `# AMENDMENT A1: DESKTOP-${ISSUE}

- Status: ${status}        <!-- proposed | approved | rejected -->

## Requirements affected
| R-ID | Change | Detail |
|------|--------|--------|
| R7 | added | x |
| R8 | added | x |
| R2, R6 | withdrawn | x |
| R4 | superseded by R8 | x |
| R1, R3, R5 | unchanged | x |
`;
    const write = async (status) => {
      await mkdir(join(home, 'issues', String(ISSUE), 'amendments'), { recursive: true });
      await writeFile(join(home, 'issues', String(ISSUE), 'amendments', 'A1.md'), amendment(status));
    };

    before(async () => {
      await transition(ISSUE, 'triaged', { home, route: 'standard' });
      for (let k = 0; k < 6; k++) await allocateRequirement(ISSUE, { home });
      await freezeRequirements(ISSUE, { home });
    });

    // There is no argument through which a caller hands it a set: the only way
    // in is the name of an amendment that says `approved` on disk.
    test('without an amendment named, nothing moves', async () => {
      const refused = await amendRequirements(ISSUE, { home });

      assert.equal(refused.ok, false);
      assert.match(refused.error, /only through an approved amendment/);
      assert.equal((await read(ISSUE, { home })).requirements.next, 7);
    });

    test('a proposed amendment is not applied', async () => {
      await write('proposed');
      const refused = await amendRequirements(ISSUE, { home, amendment: 'A1' });

      assert.equal(refused.ok, false);
      assert.match(refused.error, /proposed, not approved/);
      assert.deepEqual((await read(ISSUE, { home })).requirements.ids, ['R1', 'R2', 'R3', 'R4', 'R5', 'R6']);
    });

    test('an approved one is applied to the frozen set, and journaled as such', async () => {
      await write('approved');
      const applied = await amendRequirements(ISSUE, { home, amendment: 'A1' });

      assert.equal(applied.ok, true, applied.error);
      assert.deepEqual((await read(ISSUE, { home })).requirements, {
        ids: ['R1', 'R3', 'R5', 'R7', 'R8'],
        next: 9,
        frozen: true,
        amendments: ['A1'],
      });

      const entries = (await readJournal({ issue: ISSUE, event: 'requirements-amended' }, { home }));
      assert.equal(entries.length, 1);
      assert.equal(entries[0].detail, 'A1 — R1,R2,R3,R4,R5,R6 → R1,R3,R5,R7,R8 (added R7,R8; removed R2,R4,R6)');
    });

    test('and only once', async () => {
      const again = await amendRequirements(ISSUE, { home, amendment: 'A1' });

      assert.equal(again.ok, true);
      assert.equal(again.already, true);
      assert.equal((await read(ISSUE, { home })).requirements.next, 9);
      const entries = (await readJournal({ issue: ISSUE, event: 'requirements-amended' }, { home }));
      assert.equal(entries.length, 1, 'a second application writes nothing');
    });

    test('the freeze still holds against everything else', async () => {
      assert.equal((await allocateRequirement(ISSUE, { home })).ok, false);
    });
  });
});

describe('a part of the issue landed, and the issue goes on', () => {
  /** An issue whose first part has an open pull request, R1 and R2 traced. */
  async function partOpen(issue) {
    assert.equal((await adopt(issue, { home, state: 'pr-open', reason: 'the first part of an epic, opened before' })).ok, true);
    await allocateRequirement(issue, { home });
    await allocateRequirement(issue, { home });
    await setOwns(issue, 'T1', ['packages/main/src/a.ts'], { home });
  }

  test('part-merged is not terminal, and its exits are the next part, the end, and a drop', () => {
    assert.deepEqual(TRANSITIONS['part-merged'], ['triaged', 'merged', 'abandoned']);
    assert.ok(TRANSITIONS['pr-open'].includes('part-merged'));
    assert.ok(TRANSITIONS['review-in-progress'].includes('part-merged'));
  });

  test('only close --part makes the move: typed by hand, it is refused', async () => {
    await partOpen(97101);

    const moved = await transition(97101, 'part-merged', { home, reason: 'by hand' });

    assert.equal(moved.ok, false);
    assert.match(moved.error, /pdkit close 97101 --part makes this move/);
  });

  test('the landed part leaves the record: its R-IDs, route, ownership and approvals', async () => {
    await partOpen(97102);

    const moved = await transition(97102, 'part-merged', { home, landed: true, reason: '#1 merged' });

    assert.equal(moved.ok, true);
    const record = await read(97102, { home });
    assert.equal(record.route, null);
    assert.deepEqual(record.requirements, { ids: [], next: 3, frozen: false, landed: ['R1', 'R2'] });
    assert.deepEqual(record.owns, {});
    assert.deepEqual(record.approvals, {});
  });

  test('the next part continues the numbering and takes its route at triage', async () => {
    await partOpen(97103);
    await transition(97103, 'part-merged', { home, landed: true, reason: '#1 merged' });

    assert.equal((await allocateRequirement(97103, { home })).value, 3);
    assert.match((await transition(97103, 'triaged', { home, reason: 'the second part' })).error, /--route <route> is required/);
    assert.match((await transition(97103, 'triaged', { home, route: 'standard' })).error, /--reason is required/);

    const moved = await transition(97103, 'triaged', { home, route: 'standard', reason: 'the second part, planned' });
    assert.equal(moved.ok, true);
    assert.deepEqual((await read(97103, { home })).requirements.ids, ['R3']);
  });

  test('the next step names triage, and the close for an issue that ended', () => {
    assert.equal(nextSkill({ issue: 97105, state: 'part-merged', route: null }), 'triage');
    assert.match(nextStep({ issue: 97105, state: 'part-merged', route: null }), /^\/pd:triage 97105 — the next part of the issue; \/pd:close 97105 once upstream closed the issue$/);
  });
});
