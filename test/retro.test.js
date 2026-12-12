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

// The facts of an issue's record for a look back over it (`pdkit retro
// facts`): read through the modules that own each record, facts only, and
// what the record cannot show said rather than left out.
//
// The issue that teaches most is the one that went sideways, so the fixture
// is one: a rework, an amendment raised by a stop report after the bug's
// diagnosis, a task that failed twice and was unblocked, review rounds of our
// own and a maintainer's, gate refusals, and files a session made because the
// plugin had no home for them.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { findingsListed } from '../lib/audit.js';
import { defer } from '../lib/deferrals.js';
import { append } from '../lib/journal.js';
import { agentReviewIn, decisionOf } from '../lib/pr.js';
import { measuredIn, run as runBodySize } from '../lib/preflight/checks/pr-body-size.js';
import { run as runUiEvidence, shownIn } from '../lib/preflight/checks/ui-evidence.js';
import { keep as keepRed } from '../lib/red.js';
import { RAISED_BY_KINDS, collect, format, raisedBy } from '../lib/retro.js';
import * as stops from '../lib/stops.js';

const exec = promisify(execFile);
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');
const ISSUE = 5201;
const SHA = (char) => char.repeat(40);

let home;
let dir;

/** A journal entry at a fixed time. */
const entry = (at, event, detail = '', extra = {}) => append({ at, issue: ISSUE, event, detail, ...extra }, { home });

const write = async (path, text) => {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`);
};

/** A body in upstream's four sections, with what the UI section shows. */
const body = (ui) =>
  [
    '### What does this PR do?',
    '',
    'x'.repeat(1000),
    '',
    '### Screenshot / video of UI',
    '',
    ui,
    '',
    '### What issues does this PR fix or reference?',
    '',
    'Fixes the issue.',
    '',
    '### How to test this PR?',
    '',
    '1. Run it.',
  ].join('\n');

async function seed() {
  await write('state.json', {
    issue: ISSUE,
    state: 'pr-open',
    route: 'standard',
    createdAt: '2026-11-01T09:00:00Z',
    updatedAt: '2026-11-12T09:00:00Z',
    adopted: null,
    approvals: {},
    requirements: { ids: ['R1', 'R2'], next: 3, frozen: true },
    counters: { task: 4, slice: 1, amendment: 2, validation: 1, deferral: 2 },
    owns: {},
    withdrawn: { T2: { amendment: 'A1', replacedBy: ['T3'], at: '2026-11-05T09:00:00Z' } },
    history: [
      { at: '2026-11-01T09:00:00Z', from: 'new', to: 'triaged', reason: null },
      { at: '2026-11-02T09:00:00Z', from: 'triaged', to: 'planned', reason: null },
      { at: '2026-11-03T09:00:00Z', from: 'planned', to: 'plan-approved', reason: null },
      { at: '2026-11-08T09:00:00Z', from: 'preflight-green', to: 'pr-open', reason: null },
      { at: '2026-11-09T09:00:00Z', from: 'pr-open', to: 'triaged', reason: 'rework: the maintainer asked for the check one layer down' },
      { at: '2026-11-12T09:00:00Z', from: 'preflight-green', to: 'pr-open', reason: null },
    ],
  });
  await write('issue.md', '# ISSUE: DESKTOP-5201\n\n- Nature: bug\n');
  await write('tasks/T1.md', '# T1: the guard\n\n- Issue: 5201\n- Satisfies: R1\n- Status: done\n\n## Owns\n- packages/main/src/guard.ts\n');
  await write('tasks/T2.md', '# T2: the old guard\n\n- Issue: 5201\n- Satisfies: R1\n- Status: withdrawn by A1\n\n## Owns\n- packages/main/src/old.ts\n');
  await write('tasks/T3.md', '# T3: the guard, one layer down\n\n- Issue: 5201\n- Satisfies: R2\n- Status: done\n\n## Owns\n- packages/main/src/layer.ts\n- website/docs/guide.md\n');
  await write(
    'amendments/A1.md',
    '# AMENDMENT A1: DESKTOP-5201\n\n- Raised by: stop report T1-1 during /pd:exec     <!-- review thread, upstream drift, validation finding -->\n- Date: 2026-11-04\n- Status: approved\n\n## What changed upstream or in review\nThe seam.\n',
  );
  await write(
    'plan-review.md',
    '# Plan review — round 1\n\nMode: full\n\n## A\n\n### A1. The seam is wrong\n\n## B\n\n### B1. A name\n\n### B2. Another\n\n## C\n\n## Operator decisions (round 1)\n\n- A1: accepted\n- B1: rejected — not worth it\n- B2: accepted\n',
  );
  await write('diagnosis.json', {
    loops: [{ id: 'L1', command: 'pnpm vitest run x', symptom: 'stalls', runs: 5, red: 4, other: 0, green: 1, killed: 0, each: [] }],
    outcomes: [{ outcome: 'reproduced', at: '2026-11-02T08:00:00Z', hypotheses: [{ status: 'confirmed' }, { status: 'ruled-out' }, { status: 'untested' }], seam: { verdict: 'exists', at: 'a.ts:3', why: 'the call site' } }],
  });
  await write('self-review.json', {
    issue: ISSUE,
    entries: {
      audit: {
        sha: SHA('b'),
        bodyDigest: null,
        verdict: 'accepted-with-nits',
        verdictText: 'Accepted with nits',
        counts: { blockers: 0, nits: 1, questions: 0, filesReviewed: 2, filesTotal: 2 },
        findings: [{ label: 'nit', text: 'a name', path: 'a.ts', line: 3, preExisting: false, written: true }],
        recordedAt: '2026-11-06T10:00:00Z',
      },
    },
  });
  await write('prs.json', {
    issue: ISSUE,
    updatedAt: '2026-11-12T09:00:00Z',
    prs: [
      {
        number: 7001,
        slice: null,
        branch: 'DESKTOP-5201/guard',
        state: 'open',
        refreshedAt: '2026-11-12T09:00:00Z',
        review: {
          decision: 'CHANGES_REQUESTED',
          threadsOpen: 1,
          threadsTotal: 3,
          agent: { verdictText: 'Request changes', blockers: 2, nits: 1, questions: 0, commit: SHA('c'), author: 'maintainer1', at: '2026-11-09T08:00:00Z' },
        },
        ci: { verdict: 'pass', checkedAt: null, jobs: [] },
        decisions: [
          {
            at: '2026-11-09T10:00:00Z',
            head: SHA('c'),
            lines: ['#1 · maintainer1, guard.ts:3 → accept: one layer down · recommended', '#2 · maintainer1, guard.ts:9 → defer: D1 · own'],
          },
        ],
      },
    ],
  });

  const size = await runBodySize({ prBody: body('![after](https://example.invalid/after.png) ![before](https://example.invalid/before.png)') });
  const ui = await runUiEvidence({ changedFiles: ['packages/renderer/src/A.svelte', 'packages/renderer/src/B.svelte'], prBody: body('![after](https://example.invalid/after.png) ![before](https://example.invalid/before.png)') });
  await write('preflight.json', {
    issue: ISSUE,
    updatedAt: '2026-11-12T08:00:00Z',
    runs: [
      { at: '2026-11-08T08:00:00Z', ok: true, branch: null, slice: null, head: SHA('d'), body: false, results: [{ id: 'pr-body-size', status: 'skip', blocking: false, bodyDependent: true, summary: 'the PR body is not drafted yet' }] },
      {
        at: '2026-11-12T08:00:00Z',
        ok: true,
        branch: null,
        slice: null,
        head: SHA('e'),
        body: true,
        results: [
          { id: size.id, status: size.status, blocking: false, bodyDependent: true, summary: size.summary },
          { id: ui.id, status: ui.status, blocking: true, bodyDependent: true, summary: ui.summary },
        ],
      },
    ],
  });
  await write(
    'audit.md',
    [
      '# Audit — issue 5201',
      '',
      `Commit: ${SHA('f')}`,
      'Recorded: 2026-11-07T10:00:00Z',
      '',
      '## Findings',
      '',
      '- [Q1] packages/main/src/guard.ts:3 — T1 — it logs with console.log',
      '  Decision: fixed in the code',
      '- [Q3] plan.md:10 — A1 — the plan still lists T2 — amend the plan',
      '- [Q5] packages/main/src/guard.spec.ts:1 — T1 — the test asserts nothing',
      '  Decision: accepted — the assertion is in the helper',
      '',
      '## Could not be judged by reading',
      '',
      '- Runtime.',
      '',
      '## Decisions',
      '',
      '- Q3: a plan change — A2 carries it',
      '',
    ].join('\n'),
  );
  await write('audit.r1.md', '# Audit — issue 5201\n\n## Findings\n\nnone\n');
  // What sessions made because the plugin had nowhere for it.
  await write('reproduction.md', 'runs 1-20\n');
  await write('replies/maintainer1.md', 'draft\n');
  await write('replies/maintainer2.md', 'draft\n');
  await write('state.json.bak-before-edit', '{}\n');
  await write('.DS_Store', '');

  await entry('2026-11-01T09:00:00Z', 'triaged');
  await entry('2026-11-01T10:00:00Z', 'diagnosis-started', 'repro-DESKTOP-5201 at upstream/main');
  await entry('2026-11-02T08:00:00Z', 'diagnosed', 'reproduced');
  await entry('2026-11-02T09:00:00Z', 'planned');
  await entry('2026-11-02T10:00:00Z', 'plan-reviewed', 'round-1 full A1 B2 C0');
  await entry('2026-11-03T09:00:00Z', 'plan-approved');
  await entry('2026-11-03T10:00:00Z', 'task-attempt', 'T1 exit 1');
  await entry('2026-11-03T11:00:00Z', 'task-attempt', 'T1 exit 1');
  await entry('2026-11-03T12:00:00Z', 'task-unblocked', 'T1 the fixture was stale');
  await entry('2026-11-03T13:00:00Z', 'task-receipt', 'T1 exit 0');
  await entry('2026-11-04T09:00:00Z', 'amendment-proposed', 'A1 — awaiting approval');
  await entry('2026-11-04T10:00:00Z', 'amendment-approved', 'A1 — maintainer1');
  await entry('2026-11-05T09:00:00Z', 'audit-review-target', 'aaaaaaaa');
  await entry('2026-11-05T10:00:00Z', 'audit-review', 'aaaaaaaa: 3 finding(s), 1 unresolved');
  await entry('2026-11-06T09:00:00Z', 'audit-review-target', 'bbbbbbbb');
  await entry('2026-11-06T10:00:00Z', 'audit-review', 'bbbbbbbb: 1 finding(s), 0 unresolved');
  await entry('2026-11-06T11:00:00Z', 'denied', 'owns: T1 may not write packages/main/src/other.ts');
  await entry('2026-11-08T08:30:00Z', 'denied', 'pr-create: gh pr create --title x');
  await entry('2026-11-08T09:00:00Z', 'pr-open');
  await entry('2026-11-09T08:00:00Z', 'agent-review', `#7001: Request changes on cccccccc by maintainer1`);
  await entry('2026-11-09T09:00:00Z', 'triaged', 'rework: the maintainer asked for the check one layer down');
  await entry('2026-11-12T09:00:00Z', 'pr-open');

  await stops.write({ issue: ISSUE, taskId: 'T1', values: { wrong: 'the Done when runs the wrong suite, plan.md:12', evidence: 'vitest: no test found', decision: '—', proposal: 'run the main suite' }, home });
  await keepRed({ issue: ISSUE, taskId: 'T1', lines: ['red: the second quit — expected one call'], commit: SHA('a'), home });
  await defer({ issue: ISSUE, id: 'D1', what: 'the log level of the old guard', pr: 7001, raisedBy: 'maintainer1', home });
}

/** Every file under a directory with a digest of its content: what "wrote nothing" is checked against. */
async function snapshot(root) {
  const found = {};
  for (const name of (await readdir(root, { recursive: true, withFileTypes: true })).filter((one) => one.isFile())) {
    const path = join(name.parentPath ?? name.path, name.name);
    found[path.slice(root.length)] = createHash('sha256').update(await readFile(path)).digest('hex');
  }
  return found;
}

/** A session scan with calls in the issue's phases, for the cost. */
const scan = () => ({
  calls: [
    { at: '2026-11-02T09:30:00Z', model: 'claude-opus-5', sessionId: 's1', agent: null, usage: { input: 100, cacheRead: 1000, cacheWrite: 0, output: 10 } },
    { at: '2026-11-03T10:30:00Z', model: 'claude-sonnet-5', sessionId: 's2', agent: null, usage: { input: 0, cacheRead: 9000, cacheWrite: 0, output: 10 } },
    { at: '2026-11-03T10:40:00Z', model: 'claude-sonnet-5', sessionId: 's2', agent: 'a1', usage: { input: 0, cacheRead: 3000, cacheWrite: 0, output: 10 } },
  ],
  compactions: [],
  source: { db: '/fixture/opencode.db', sessions: 2, subagentSessions: 1, steps: 3, unfinishedSteps: 0, forkCopies: 0, elsewhereSteps: 0, lastMessageInputSteps: 0 },
  skip: null,
});

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-retro-'));
  dir = join(home, 'issues', String(ISSUE));
  await seed();
});

after(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('what raised an amendment', () => {
  test('read from the words of its Raised by line, every kind it names', () => {
    assert.deepEqual(raisedBy('stop reports T4-1 and T6-1 during /pd:exec'), ['stop-report']);
    assert.deepEqual(raisedBy('review thread: maintainer1 on #123, items a.ts:3'), ['review']);
    assert.deepEqual(raisedBy('review: maintainer1 on #123, CHANGES_REQUESTED, plus upstream drift (#456 moved index.ts)'), ['review', 'upstream-drift']);
    assert.deepEqual(raisedBy("self-review: upstream's review skill (review-podman-desktop) on the unpushed commit"), ['self-review']);
    assert.deepEqual(raisedBy('stop report T2-1, raised from the upstream review of the branch at 1234abc'), ['stop-report', 'self-review']);
    assert.deepEqual(raisedBy('validation finding — a local reproduction attempt'), ['validation']);
    assert.deepEqual(raisedBy('rebase onto upstream/main — a semantic conflict'), ['upstream-drift']);
    assert.deepEqual(raisedBy('audit findings F1, F2'), ['audit']);
  });

  test('a stop report raised with the issue audited or validated is not an audit or a validation finding', () => {
    assert.deepEqual(raisedBy('stop report T9-1, raised with the issue still validated'), ['stop-report']);
    assert.deepEqual(raisedBy('stop reports T1-2, after the tasks were done, with the issue audited'), ['stop-report']);
  });

  test('one that names none of them is other, not dropped', () => {
    assert.deepEqual(raisedBy('slice graph refusal'), ['other']);
    assert.deepEqual(raisedBy(''), ['other']);
  });

  // The comment beside the line in the template is what a session reads
  // before it writes one, and it named three sources while amendments were
  // raised by six: most by a stop report, others by our review of the branch
  // and by the audit. Held both ways: each label it names is read as one kind,
  // and each kind the facts read has its label there.
  test('the template names every source the facts read, each as that source alone', async () => {
    const template = await readFile(join(dirname(dirname(fileURLToPath(import.meta.url))), 'templates', 'plan-amendment.md'), 'utf8');
    const comment = /^- Raised by: \{\{source\}\}\s*<!--\s*(.+?)\s*-->$/m.exec(template);
    assert.ok(comment, 'the Raised by line keeps its comment');

    const labels = comment[1].split(/,\s*/);
    for (const label of labels) assert.equal(raisedBy(label).length, 1, `"${label}" is read as ${raisedBy(label).join(' and ')}`);
    assert.deepEqual(labels.map((label) => raisedBy(label)[0]).sort(), [...RAISED_BY_KINDS].sort());
  });
});

describe('the summaries the facts read back are parsed beside the checks that write them', () => {
  test('the body size, from what pr-body-size wrote', async () => {
    const result = await runBodySize({ prBody: body('n/a: no UI') });
    // What, 1000; the UI section, 10; the references, 16. The steps are not counted.
    assert.deepEqual(measuredIn(result.summary), { chars: 1026, budget: 1700, steps: 10, over: 1 });
    assert.equal(measuredIn('the PR body is not drafted yet'), null);
  });

  test('the UI evidence, from what ui-evidence wrote', async () => {
    const shown = await runUiEvidence({ changedFiles: ['a/B.svelte'], prBody: body('![one](https://example.invalid/1.png) ![two](https://example.invalid/2.png)') });
    assert.deepEqual(shownIn(shown.summary), { components: 1, media: 2, notApplicable: false, placeholder: false });

    const none = await runUiEvidence({ changedFiles: ['a/b.ts'], prBody: body('n/a') });
    assert.deepEqual(shownIn(none.summary), { components: 0, media: null, notApplicable: false, placeholder: false });

    const said = await runUiEvidence({ changedFiles: ['a/B.svelte'], prBody: body('n/a: the change is not visible') });
    assert.deepEqual(shownIn(said.summary), { components: 1, media: 0, notApplicable: true, placeholder: false });

    const left = await runUiEvidence({ changedFiles: ['a/B.svelte'], prBody: body('**[SCREENSHOT: after]**') });
    assert.deepEqual(shownIn(left.summary), { components: null, media: null, notApplicable: false, placeholder: true });
  });

  test("a maintainer's posted run, from the journal line refresh writes", () => {
    assert.deepEqual(agentReviewIn('#7001: Request changes on cccccccc by maintainer1'), { number: 7001, verdictText: 'Request changes', commit: 'cccccccc', author: 'maintainer1' });
    assert.deepEqual(agentReviewIn('#7001: Approve on an unnamed commit'), { number: 7001, verdictText: 'Approve', commit: null, author: null });
    assert.equal(agentReviewIn('something else'), null);
  });

  test("a review round's decision line, as pr decisions keeps it", () => {
    assert.deepEqual(decisionOf('#1 · maintainer1, guard.ts:3 → accept: one layer down · recommended'), { verb: 'accept', taken: 'recommended' });
    assert.deepEqual(decisionOf('#2 · maintainer1, guard.ts:9 → defer: D1 · own · D1'), { verb: 'defer', taken: 'own' });
    assert.equal(decisionOf('not a decision line'), null);
  });

  test('the auditor\'s findings, with what was written under each', () => {
    assert.deepEqual(findingsListed('## Findings\n\n- [Q1] a.ts:3 — T1 — x\n  Decision: fixed in the code\n- [Q3] plan.md:1 — A1 — y — unclear\n\n## Other\n\n- not a finding\n'), [
      { label: 'Q1', line: '- [Q1] a.ts:3 — T1 — x', under: ['Decision: fixed in the code'], apart: [] },
      { label: 'Q3', line: '- [Q3] plan.md:1 — A1 — y — unclear', under: [], apart: [] },
    ]);
    assert.deepEqual(findingsListed('no findings section'), []);
  });

  // "Write each decision under its finding; the answer above it stays as it
  // came back": a session that leaves the answer whole writes the decision in
  // a section of its own after it, naming the finding, and records of real
  // issues do. Read there too, the finding's own sections aside.
  test('and the lines that name each in a section after the answer, by its label, and by its place where a label is shared', () => {
    const text = [
      '## Findings',
      '',
      '- [Q1] a.ts:3 — T1 — x',
      '- [Q1] b.ts:9 — T2 — y',
      '- [Q3] plan.md:1 — A1 — z — amend the plan',
      '',
      '## Could not verify',
      '',
      '- Q3 at runtime',
      '',
      '## Resolution (written by the session)',
      '',
      '- Q3: a plan change, A2',
      '- Q1: fixed in the code',
      '- Q1 b.ts:9: accepted — the helper asserts it',
      '- Q31 is no finding of these',
      '',
    ].join('\n');
    const section = 'Resolution (written by the session)';

    assert.deepEqual(
      findingsListed(text).map((finding) => [finding.line, finding.apart]),
      [
        ['- [Q1] a.ts:3 — T1 — x', [{ section, line: '- Q1: fixed in the code', shared: true }]],
        [
          '- [Q1] b.ts:9 — T2 — y',
          [
            { section, line: '- Q1: fixed in the code', shared: true },
            { section, line: '- Q1 b.ts:9: accepted — the helper asserts it', shared: false },
          ],
        ],
        ['- [Q3] plan.md:1 — A1 — z — amend the plan', [{ section, line: '- Q3: a plan change, A2', shared: false }]],
      ],
    );
  });
});

describe('the facts of an issue that went sideways', () => {
  /** @type {any} */
  let facts;
  /** @type {Record<string, string>} */
  let before;

  test('are read, and nothing in $PDKIT_HOME is written', async () => {
    before = await snapshot(home);
    const collected = await collect({ issue: ISSUE, home, repoRoot: '/clone', config: {}, read: async () => scan(), now: new Date('2026-12-01T00:00:00Z') });
    assert.equal(collected.ok, true);
    facts = /** @type {any} */ (collected).facts;
    assert.deepEqual(await snapshot(home), before);
  });

  test('the moves that went back, and the state as it is', () => {
    assert.equal(facts.state, 'pr-open');
    assert.equal(facts.moves.transitions, 6);
    assert.deepEqual(facts.moves.reworks, [{ at: '2026-11-09T09:00:00Z', from: 'pr-open', to: 'triaged', reason: 'rework: the maintainer asked for the check one layer down' }]);
    assert.deepEqual(facts.moves.escalations, []);
    assert.deepEqual(facts.cycle.resets, []);
  });

  test('each amendment: what raised it, the phase it came in, how it ended', () => {
    assert.equal(facts.amendments.length, 1);
    const [a] = facts.amendments;
    assert.equal(a.id, 'A1');
    assert.equal(a.status, 'approved');
    assert.deepEqual(a.kinds, ['stop-report']);
    assert.equal(a.raisedBy, 'stop report T1-1 during /pd:exec');
    assert.equal(a.phase, 'exec');
    assert.equal(a.proposedAt, '2026-11-04T09:00:00Z');
    assert.match(a.outcome, /^A1 — approved \(maintainer1\)$/);
  });

  test('the plan review rounds, with their items and decisions', () => {
    assert.equal(facts.planReview.rounds.length, 1);
    const [round] = facts.planReview.rounds;
    assert.equal(round.mode, 'full');
    assert.deepEqual(round.items, { A: 1, B: 2, C: 0 });
    assert.equal(round.decisions.accepted, 2);
    assert.equal(round.decisions.rejected, 1);
  });

  test('tasks, stop reports, failed captures, unblocks and red lines', () => {
    assert.deepEqual(facts.tasks, { total: 3, withdrawn: ['T2'], ownCode: ['T1', 'T3'] });
    assert.equal(facts.stops.length, 1);
    assert.equal(facts.stops[0].id, 'T1-1');
    assert.equal(facts.stops[0].status, 'open');
    assert.equal(facts.stops[0].wrong, 'the Done when runs the wrong suite, plan.md:12');
    assert.deepEqual(facts.attempts.failed, [{ taskId: 'T1', failed: 2 }]);
    assert.deepEqual(facts.attempts.unblocked, [{ at: '2026-11-03T12:00:00Z', task: 'T1', reason: 'the fixture was stale' }]);
    assert.deepEqual(facts.red, { lines: 1, tasks: ['T1'], ownCodeWithout: ['T3'] });
  });

  test("our review rounds of the whole branch, and the maintainers' runs and the decisions on a pull request", () => {
    assert.equal(facts.reviews.ours.length, 1);
    const [whole] = facts.reviews.ours;
    assert.equal(whole.whole, true);
    assert.deepEqual(
      whole.rounds.map((round) => [round.commit, round.findings, round.open]),
      [
        ['aaaaaaaa', 3, 1],
        ['bbbbbbbb', 1, 0],
      ],
    );
    assert.deepEqual(whole.unrecorded, []);
    assert.deepEqual({ ...whole.latest, recordedAt: undefined }, { commit: 'bbbbbbbb', verdictText: 'Accepted with nits', blockers: 0, nits: 1, questions: 0, open: 0, recordedAt: undefined });

    const [pull] = facts.reviews.pullRequests;
    assert.equal(pull.number, 7001);
    assert.equal(pull.reviewDecision, 'CHANGES_REQUESTED');
    assert.deepEqual(pull.runs, [{ at: '2026-11-09T08:00:00Z', verdictText: 'Request changes', commit: 'cccccccc', author: 'maintainer1' }]);
    assert.equal(pull.latestRun.blockers, 2);
    assert.deepEqual(pull.decisions, [{ at: '2026-11-09T10:00:00Z', head: 'cccccccc', lines: 2, recommended: 1, own: 1, verbs: { accept: 1, defer: 1 } }]);
  });

  test('deferrals, gate refusals by rule, the diagnosis and the amendment after it', () => {
    assert.equal(facts.deferrals.opened, 1);
    assert.equal(facts.deferrals.items[0].status, 'open');
    assert.deepEqual(facts.denials.byRule, { owns: 1, 'pr-create': 1 });
    assert.equal(facts.diagnosis.nature, 'bug');
    assert.equal(facts.diagnosis.outcome, 'reproduced');
    assert.deepEqual(facts.diagnosis.loops, [{ id: 'L1', runs: 5, red: 4, other: 0, green: 1, killed: 0 }]);
    assert.deepEqual(facts.diagnosis.hypotheses, ['confirmed', 'ruled-out', 'untested']);
    assert.equal(facts.diagnosis.seam, 'exists');
    assert.deepEqual(facts.diagnosis.amendedAfter, ['A1']);
  });

  test('the cost by phase, with the context each carried', () => {
    assert.equal(facts.cost.measured, true);
    assert.deepEqual(
      facts.cost.phases.map((phase) => [phase.phase, phase.calls, phase.avgContext, phase.peakContext]),
      [
        ['plan-review', 1, 1100, 1100],
        ['exec', 2, 6000, 9000],
      ],
    );
    assert.equal(facts.cost.totals.agentRuns, 1);
  });

  test('the files a session made that no module of the plugin writes', () => {
    assert.deepEqual(facts.files.unwritten, [
      { name: 'replies', kind: 'dir', entries: 2 },
      { name: 'reproduction.md', kind: 'file', entries: null },
      { name: 'state.json.bak-before-edit', kind: 'file', entries: null },
    ]);
  });

  test('the effects to watch: the body against its budgets, what the UI section showed, the audit and its decisions', () => {
    const [size] = facts.effects.prBody;
    assert.equal(size.head, 'eeeeeeee');
    assert.equal(size.status, 'warn');
    assert.equal(size.measured.budget, 1700);
    assert.equal(size.measured.over, 1);
    assert.equal(facts.effects.bodyRuns, 1);

    const [ui] = facts.effects.uiEvidence;
    assert.deepEqual(ui.shown, { components: 2, media: 2, notApplicable: false, placeholder: false });

    const audit = facts.effects.audit;
    assert.equal(audit.commit, 'ffffffff');
    assert.equal(audit.count, 3);
    assert.equal(audit.kept, 1);
    // Two decided under their findings, one in a section after the answer.
    assert.deepEqual(
      audit.findings.map(({ label, answer, decision, where }) => ({ label, answer, decision, where })),
      [
        { label: 'Q1', answer: null, decision: 'fixed in the code', where: 'under it' },
        { label: 'Q3', answer: 'amend the plan', decision: 'a plan change', where: 'Decisions' },
        { label: 'Q5', answer: null, decision: 'accepted', where: 'under it' },
      ],
    );
  });

  test('and say what the record cannot show', () => {
    assert.ok(facts.unshown.some((line) => /^Session transcripts are not read/.test(line)));
    assert.ok(facts.unshown.some((line) => /^Only the top level of the issue directory/.test(line)));
    assert.ok(facts.unshown.some((line) => /^Which image in a body is the before is not recorded/.test(line)));
    assert.ok(facts.unshown.some((line) => /^Our reviews per round/.test(line)));
    assert.ok(!facts.unshown.some((line) => /cost is not measured/.test(line)));
  });

  test('no score and no verdict: facts only', () => {
    const keys = new Set();
    const walk = (value) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) (keys.add(key), walk(inner));
    };
    walk(facts);
    for (const word of ['score', 'recommendation', 'severity', 'lesson']) assert.equal(keys.has(word), false, word);
  });

  test('printed, every section is there, empty or not', () => {
    const text = format(facts);
    for (const heading of [
      /^retro facts: DESKTOP-5201 — pr-open, standard route$/m,
      /^moves: 6 transition\(s\)$/m,
      /^ {2}rework {6}2026-11-09 09:00 {2}pr-open → triaged — rework: /m,
      /^amendments: 1$/m,
      /^plan review: 1 round\(s\), 0 revision\(s\) applied$/m,
      /^tasks: 3 file\(s\), 1 withdrawn \(T2\); 2 live task\(s\) own code$/m,
      /^reviews by upstream's skill of our own work$/m,
      /^pull requests: 1$/m,
      /^deferrals: 1 — 1 open, 0 resolved, 0 dropped$/m,
      /^gate refusals: 2 — owns 1, pr-create 1$/m,
      /^diagnosis: nature bug; reproduced 2026-11-02 08:00$/m,
      /^ {2}amended after it: A1$/m,
      /^cost: .* units in 3 call\(s\) \(1 in subagents\)/m,
      /^effects to watch$/m,
      /^ {4}Q1 → fixed in the code$/m,
      /^ {4}Q3 \(amend the plan\) → a plan change, under "Decisions"$/m,
      /^files no module of the plugin writes, at the top of the issue directory: 3$/m,
      /^ {2}replies\/ \(2\)$/m,
      /^not shown by the record$/m,
    ]) {
      assert.match(text, heading);
    }
  });
});

describe('when the record says less', () => {
  // A finding with nothing written for it, and one a later section names in
  // words none of the three decisions has: the first is said to have no
  // decision, as far as it was read; the second is shown as written, not read
  // as a decision and not as the absence of one.
  test('an audit finding is said to have no decision only when nothing names it', async () => {
    const other = join(home, 'issues', '5203');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'state.json'), `${JSON.stringify({ issue: 5203, state: 'audited', createdAt: '2026-11-01T09:00:00Z', history: [] })}\n`);
    await writeFile(
      join(other, 'audit.md'),
      ['## Findings', '', '- [Q1] a.ts:3 — T1 — x', '- [Q3] plan.md:1 — A1 — y — amend the plan', '', '## Resolution (post-audit)', '', '- Q3 plan drift: addressed, the plan amended to match A1', ''].join('\n'),
    );

    const text = format(/** @type {any} */ (await collect({ issue: 5203, home })).facts);
    assert.match(text, /^ {4}Q1 → no decision written under it, and no line after the answer names it$/m);
    assert.match(text, /^ {4}Q3 \(amend the plan\) → "Resolution \(post-audit\)" names it, in none of the decisions' words: Q3 plan drift: addressed, the plan amended to match A1$/m);
  });

  test('an issue with no record and no journal entry has nothing to look back over', async () => {
    const collected = await collect({ issue: 5299, home });
    assert.equal(collected.ok, false);
    assert.match(/** @type {any} */ (collected).error, /no record and no journal entry/);
  });

  test('an issue reset: its journal is read, its files are gone, and both are said', async () => {
    await append({ at: '2026-10-01T09:00:00Z', issue: 5202, event: 'triaged' }, { home });
    await append({ at: '2026-10-02T09:00:00Z', issue: 5202, event: 'reset', detail: 'was planned (standard); record archived to /archive/5202/x' }, { home });

    const collected = /** @type {any} */ (await collect({ issue: 5202, home }));
    assert.equal(collected.ok, true);
    const facts = collected.facts;
    assert.equal(facts.recorded, false);
    assert.equal(facts.cycle.resets.length, 1);
    assert.equal(facts.files.unwritten, null);
    assert.equal(facts.cost.measured, false);
    assert.ok(facts.unshown.some((line) => /^There is no state record/.test(line)));
    assert.ok(facts.unshown.some((line) => /^1 earlier cycle\(s\) ended in pdkit reset/.test(line)));
    assert.ok(facts.unshown.some((line) => /^The issue directory is not there/.test(line)));
    assert.match(format(facts), /^ {2}reset {7}2026-10-02 09:00 {2}was planned/m);
  });

  test('a cost that cannot be read says why, and the rest stands', async () => {
    const elsewhere = /** @type {any} */ (await collect({ issue: ISSUE, home, costUnavailable: 'not the configured clone' })).facts;
    assert.deepEqual(elsewhere.cost, { measured: false, reason: 'not the configured clone' });
    assert.ok(elsewhere.unshown.includes('The cost is not measured: not the configured clone.'));
    assert.equal(elsewhere.amendments.length, 1);

    const failing = /** @type {any} */ (
      await collect({
        issue: ISSUE,
        home,
        repoRoot: '/clone',
        read: async () => {
          throw new Error('database is locked');
        },
      })
    ).facts;
    assert.deepEqual(failing.cost, { measured: false, reason: 'database is locked' });
    assert.match(format(failing), /^cost: not measured — database is locked$/m);
  });

  // Two reasons a body has no result of a check, and the message may not be
  // wider than the one that holds: here a run had the body, before the check.
  test('a body run that came before a check is not a run that never had the body', async () => {
    const other = join(home, 'issues', '5205');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'state.json'), JSON.stringify({ issue: 5205, state: 'pr-open', createdAt: '2026-11-01T00:00:00Z', history: [] }));
    const size = await runBodySize({ prBody: body('n/a') });
    await writeFile(
      join(other, 'preflight.json'),
      JSON.stringify({ issue: 5205, updatedAt: null, runs: [{ at: '2026-11-02T00:00:00Z', ok: true, branch: null, slice: null, head: SHA('9'), body: true, results: [{ id: size.id, status: size.status, blocking: false, bodyDependent: true, summary: size.summary }] }] }),
    );

    const facts = /** @type {any} */ (await collect({ issue: 5205, home })).facts;
    const text = format(facts);
    assert.match(text, /^ {2}UI evidence: not shown — no run with the body has a ui-evidence result$/m);
    assert.doesNotMatch(text, /no preflight run had the body in hand/);
    assert.ok(facts.unshown.includes('No run with a body has a ui-evidence result: what the UI section of the body showed is not shown.'));
  });

  test('an issue worked before Open Code has no call in it, and that is said, not read as a cost of nothing', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'pdkit-retro-boundary-'));
    try {
      await mkdir(join(elsewhere, 'cost'), { recursive: true });
      await writeFile(join(elsewhere, 'cost', '2026-11-20.json'), JSON.stringify({ generatedAt: '2026-11-20T00:00:00.000Z', transcripts: { dirs: [] }, issues: [] }));
      await append({ at: '2026-11-01T09:00:00Z', issue: 5206, event: 'triaged' }, { home: elsewhere });

      const facts = /** @type {any} */ (await collect({ issue: 5206, home: elsewhere, repoRoot: '/clone', read: async () => ({ ...scan(), calls: [] }) })).facts;
      assert.equal(facts.cost.measured, false);
      assert.equal(facts.cost.reason, "no call of Open Code was attributed to this issue since 2026-11-20T00:00:00.000Z, where Open Code's data starts; what came before is not in it");
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  // The move to abandoned takes its reason now. An issue abandoned before it
  // has none on record, and is read as it is, saying so.
  test('an abandonment recorded before the move took a reason says none was recorded', async () => {
    const other = join(home, 'issues', '5207');
    await mkdir(other, { recursive: true });
    const move = { at: '2026-11-03T10:00:00Z', from: 'pr-open', to: 'abandoned', reason: null };
    await writeFile(join(other, 'state.json'), JSON.stringify({ issue: 5207, state: 'abandoned', createdAt: '2026-11-01T00:00:00Z', history: [move] }));

    const facts = /** @type {any} */ (await collect({ issue: 5207, home })).facts;
    assert.deepEqual(facts.moves.abandoned, move);
    assert.match(format(facts), /^ {2}abandoned {3}2026-11-03 10:00 {2}no reason recorded$/m);
  });

  test('a record that is not readable JSON is said, and read as nothing', async () => {
    const other = join(home, 'issues', '5203');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'state.json'), JSON.stringify({ issue: 5203, state: 'planned', createdAt: '2026-11-01T00:00:00Z', history: [] }));
    await writeFile(join(other, 'self-review.json'), '{ not json');

    const facts = /** @type {any} */ (await collect({ issue: 5203, home })).facts;
    assert.deepEqual(facts.reviews.ours, []);
    assert.ok(facts.unshown.some((line) => /^self-review\.json could not be read, and is read as nothing/.test(line)));
  });
});

describe('where the look back is offered', () => {
  const run = (args) => exec(process.execPath, [BIN, ...args], { env: { ...process.env, PDKIT_HOME: home } });

  // An addition to what `next` said: the line about nothing following stays
  // as it was, and the look back is offered under it, as optional.
  test('pdkit next, on a terminal state, offers /pd:retro under the line it always printed', async () => {
    const other = join(home, 'issues', '5204');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'state.json'), JSON.stringify({ issue: 5204, state: 'abandoned', createdAt: '2026-11-01T00:00:00Z', history: [] }));

    const { stdout } = await run(['next', '5204']);
    assert.equal(
      stdout,
      'nothing — issue 5204 is abandoned, and nothing follows from there\n' +
        '  optional: /pd:retro 5204 — a look back over the record, for what the plugin could do better\n',
    );
  });

  test('and says nothing of it on a state that leads somewhere', async () => {
    const { stdout } = await run(['next', String(ISSUE)]);
    assert.doesNotMatch(stdout, /\/pd:retro/);
  });
});

describe('pdkit retro facts', () => {
  const run = (args) => exec(process.execPath, [BIN, ...args], { env: { ...process.env, PDKIT_HOME: home } });

  test('prints the facts, and --json gives them whole', async () => {
    const { stdout } = await run(['retro', 'facts', '--issue', String(ISSUE)]);
    assert.match(stdout, /^retro facts: DESKTOP-5201 — pr-open, standard route$/m);
    assert.match(stdout, /^cost: not measured — /m);

    const json = JSON.parse((await run(['retro', 'facts', '--issue', String(ISSUE), '--json'])).stdout);
    assert.equal(json.issue, ISSUE);
    assert.deepEqual(
      json.files.unwritten.map((one) => one.name),
      ['replies', 'reproduction.md', 'state.json.bak-before-edit'],
    );
  });

  test('refuses an unknown action, and an issue it was not given', async () => {
    await assert.rejects(run(['retro', 'harvest', '--issue', String(ISSUE)]), (error) => /unknown action "harvest" \(facts, record\)/.test(error.stderr));
    await assert.rejects(run(['retro', 'facts']), (error) => /--issue <n> is required/.test(error.stderr));
    await assert.rejects(run(['retro', 'facts', '--issue', '5298']), (error) => /no record and no journal entry/.test(error.stderr));
  });
});
