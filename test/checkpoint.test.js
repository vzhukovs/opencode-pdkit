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

// Tests for lib/checkpoint.js.
//
// What a rollback must never do is lose work or fake history, so those are
// asserted first: a reset branch's tip stays reachable, the artefacts it
// replaces are archived rather than deleted, and a phase that moved the issue
// to another state is refused rather than written back.

import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import * as active from '../lib/active.js';
import * as checkpoint from '../lib/checkpoint.js';
import { read as readJournal } from '../lib/journal.js';
import * as pr from '../lib/pr.js';
import { adopt, allocateRequirement, read, transition } from '../lib/state.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { cleanup, commitAll, git, initRepo, writeFiles } from './helpers/repo-fixture.js';

const ISSUE = 4640;
const BRANCH = `DESKTOP-${ISSUE}/1-short-description`;

let home;
let repo;
const made = [];

const issueFile = (...parts) => join(home, 'issues', String(ISSUE), ...parts);
const head = async (ref) => (await git(['rev-parse', ref], repo)).trim();

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-checkpoint-'));
  repo = await initRepo('pdkit-checkpoint-repo-');
  made.push(home, repo);

  await writeFiles(repo, { 'a.ts': 'one\n' });
  await commitAll(repo, 'chore: base');
  await git(['branch', BRANCH], repo);

  await transition(ISSUE, 'triaged', { home, route: 'standard' });
  await allocateRequirement(ISSUE, { home });
  await writeFile(issueFile('plan.md'), 'plan as approved\n');
});

after(async () => {
  await cleanup(...made);
});

/** What 18833's pr-sync did: commits on the branch, a new branch, an amendment. */
async function wanderOff() {
  await git(['checkout', '-q', BRANCH], repo);
  await writeFiles(repo, { 'a.ts': 'two\n' });
  await commitAll(repo, 'refactor: stacked');
  await git(['checkout', '-q', 'main'], repo);
  await git(['branch', `DESKTOP-${ISSUE}/2-made-in-the-phase`], repo);

  await writeFile(issueFile('plan.md'), 'plan with A3 applied\n');
  await mkdir(issueFile('amendments'), { recursive: true });
  await writeFile(issueFile('amendments', 'A3.md'), 'A3\n');
  await allocateRequirement(ISSUE, { home });
}

describe('checkpoint and rollback', () => {
  test('brings back branches, artefacts and the record, and loses nothing', async () => {
    const before = await head(BRANCH);
    const taken = await checkpoint.take({ issue: ISSUE, phase: 'pr-sync', repoRoot: repo, home });
    assert.equal(taken.meta.id, 'C1');

    await wanderOff();
    const wandered = await head(BRANCH);
    const report = await checkpoint.plan({ issue: ISSUE, repoRoot: repo, home });

    assert.equal(report.stateMoved, null);
    assert.deepEqual(report.branches.reset.map((entry) => entry.branch), [BRANCH]);
    assert.deepEqual(report.branches.drop.map((entry) => entry.branch), [`DESKTOP-${ISSUE}/2-made-in-the-phase`]);
    assert.deepEqual(report.artefacts.map((entry) => `${entry.change} ${entry.file}`).sort(), ['archived amendments/A3.md', 'reverted plan.md']);

    const outcome = await checkpoint.apply({ issue: ISSUE, plan: report, repoRoot: repo, home });
    assert.equal(outcome.ok, true, outcome.error);

    assert.equal(await head(BRANCH), before);
    assert.equal(await head(outcome.backups[0]), wandered, 'the tip the phase left is still reachable');
    assert.equal(await readFile(issueFile('plan.md'), 'utf8'), 'plan as approved\n');
    assert.equal(await readFile(join(outcome.archived, 'amendments', 'A3.md'), 'utf8'), 'A3\n', 'archived, not deleted');
    assert.equal((await read(ISSUE, { home })).requirements.ids.length, 1, 'the record is back as it was');
    await assert.rejects(head(`refs/heads/DESKTOP-${ISSUE}/2-made-in-the-phase`), 'a branch made during the phase is deleted');
    assert.equal(outcome.backups.length, 2, 'and its tip is kept with the reset one');

    const [entry] = await readJournal({ issue: ISSUE, event: checkpoint.EVENTS.rolledBack }, { home });
    assert.match(entry.detail, /^to C1 \(start of pr-sync\)/);
  });

  // No edge goes backwards in the machine, and a rollback must not invent one.
  test('a phase that moved the issue to another state is refused, and nothing moves', async () => {
    await checkpoint.take({ issue: ISSUE, phase: 'pr-sync', repoRoot: repo, home });
    await wanderOff();
    await transition(ISSUE, 'planned', { home });

    const report = await checkpoint.plan({ issue: ISSUE, repoRoot: repo, home });
    assert.deepEqual(report.stateMoved, { from: 'triaged', to: 'planned' });

    const outcome = await checkpoint.apply({ issue: ISSUE, plan: report, repoRoot: repo, home });
    assert.equal(outcome.ok, false);
    assert.match(outcome.error, /a transition is not undone by rewriting the record/);
    assert.equal(await readFile(issueFile('plan.md'), 'utf8'), 'plan with A3 applied\n');
    // Nothing of this issue is published, so starting it over is still a way.
    assert.match(outcome.error, /checkpoint taken in planned .*or use pdkit reset to start the issue over/);
  });

  test('a branch with uncommitted changes in its tree is refused, by name', async () => {
    await checkpoint.take({ issue: ISSUE, phase: 'pr-sync', repoRoot: repo, home });
    await wanderOff();
    await git(['checkout', '-q', BRANCH], repo);
    await writeFiles(repo, { 'a.ts': 'dirty\n' });

    const report = await checkpoint.plan({ issue: ISSUE, repoRoot: repo, home });

    assert.match(report.branches.refused[0].reason, /uncommitted changes/);
    assert.equal((await checkpoint.apply({ issue: ISSUE, plan: report, repoRoot: repo, home })).ok, false);
  });

  test('an unknown phase is refused, and checkpoints number up', async () => {
    assert.match((await checkpoint.take({ issue: ISSUE, phase: 'whatever', repoRoot: repo, home })).error, /--phase must be one of/);
    await checkpoint.take({ issue: ISSUE, phase: 'exec', repoRoot: repo, home });
    await checkpoint.take({ issue: ISSUE, phase: 'slice', repoRoot: repo, home });

    assert.deepEqual((await checkpoint.list({ issue: ISSUE, home })).map((entry) => entry.id), ['C1', 'C2']);
  });
});

// Seen on a live run: exec ran in the main checkout, created a branch there by
// hand and committed T1, with T2 still running when the rollback was wanted.
// The checkpoint, taken first, had no branch and no tree to record.
describe('a phase that worked in the main checkout', () => {
  const HAND = 'DESKTOP-4640';

  // git keeps `DESKTOP-<n>` and `DESKTOP-<n>/…` apart only by not allowing
  // both, and that issue had no branch of its own before exec made one.
  beforeEach(async () => {
    await git(['branch', '-D', BRANCH], repo);
  });

  async function strayIntoMain() {
    await git(['switch', '-q', '-c', HAND], repo);
    await writeFiles(repo, { 'a.ts': 'T1\n' });
    await commitAll(repo, 'feat(main): T1');
    await active.start({ issue: ISSUE, taskId: 'T2', worktree: repo, session: null, home });
  }

  test('the branch it named by hand is seen, deleted with its tip kept, and the checkout goes back', async () => {
    await checkpoint.take({ issue: ISSUE, phase: 'exec', repoRoot: repo, home });
    await strayIntoMain();
    const t1 = await head(HAND);

    const report = await checkpoint.plan({ issue: ISSUE, repoRoot: repo, home });
    assert.deepEqual(report.branches.drop.map((entry) => entry.branch), [HAND]);
    assert.deepEqual(report.trees.switchMain && [report.trees.switchMain.from, report.trees.switchMain.to], [HAND, 'main']);
    assert.deepEqual(report.tasks.map((task) => task.taskId), ['T2']);
    assert.match(checkpoint.format(report), /main checkout {2}DESKTOP-4640 -> main/);

    const outcome = await checkpoint.apply({ issue: ISSUE, plan: report, repoRoot: repo, home });
    assert.equal(outcome.ok, true, outcome.error);

    assert.equal((await git(['branch', '--show-current'], repo)).trim(), 'main');
    await assert.rejects(head(`refs/heads/${HAND}`));
    assert.equal(await head(outcome.backups.find((ref) => ref.endsWith(`/${HAND}`))), t1, 'T1 is still reachable');
    assert.equal(await active.current({ worktree: repo, home }), null, 'the running task is stopped');
  });

  test('uncommitted work in the main checkout refuses it, and nothing moves', async () => {
    await checkpoint.take({ issue: ISSUE, phase: 'exec', repoRoot: repo, home });
    await strayIntoMain();
    await writeFiles(repo, { 'a.ts': 'T2 in progress\n' });

    const report = await checkpoint.plan({ issue: ISSUE, repoRoot: repo, home });
    assert.match(report.branches.refused[0].reason, /main checkout .* uncommitted changes/);

    assert.equal((await checkpoint.apply({ issue: ISSUE, plan: report, repoRoot: repo, home })).ok, false);
    assert.equal((await git(['branch', '--show-current'], repo)).trim(), HAND);
    assert.ok(await active.current({ worktree: repo, home }), 'the task is not stopped by a refused rollback');
  });
});

// How exec starts since 0.10.3: the issue's tree first, then the checkpoint.
describe('a phase that worked in the issue\'s tree', () => {
  let tree;
  const SLICE = `DESKTOP-${ISSUE}/2-made-in-the-phase`;

  beforeEach(async () => {
    tree = join(dirname(repo), `${basename(repo)}-trees`, `DESKTOP-${ISSUE}`);
    await git(['worktree', 'add', '-q', tree, BRANCH], repo);
  });

  test('the tree stays, and its branch goes back to its base', async () => {
    const base = await head(BRANCH);
    const taken = await checkpoint.take({ issue: ISSUE, phase: 'exec', repoRoot: repo, home });
    assert.deepEqual(taken.meta.trees.map((entry) => [entry.path, entry.branch]), [[await realpathOf(tree), BRANCH]]);
    assert.equal(taken.meta.main.branch, 'main');

    await writeFiles(tree, { 'a.ts': 'T1\n' });
    await commitAll(tree, 'feat(main): T1');

    const report = await checkpoint.plan({ issue: ISSUE, repoRoot: repo, home });
    assert.equal(report.branches.reset[0].tree, await realpathOf(tree));
    assert.equal((await checkpoint.apply({ issue: ISSUE, plan: report, repoRoot: repo, home })).ok, true);

    assert.equal(await head(BRANCH), base);
    assert.equal((await readFile(join(tree, 'a.ts'), 'utf8')), 'one\n', 'the tree is on the base, not just the ref');
  });

  test('a tree the phase created goes with its branch, and one it removed comes back', async () => {
    await checkpoint.take({ issue: ISSUE, phase: 'slice', repoRoot: repo, home });
    const extra = join(dirname(tree), `DESKTOP-${ISSUE}-2`);
    await git(['worktree', 'add', '-q', '-b', SLICE, extra, BRANCH], repo);
    await git(['worktree', 'remove', tree], repo);

    const report = await checkpoint.plan({ issue: ISSUE, repoRoot: repo, home });
    assert.deepEqual(report.trees.remove.map((entry) => entry.branch), [SLICE]);
    assert.deepEqual(report.trees.add.map((entry) => entry.branch), [BRANCH]);
    assert.equal((await checkpoint.apply({ issue: ISSUE, plan: report, repoRoot: repo, home })).ok, true);

    const listed = await git(['worktree', 'list', '--porcelain'], repo);
    assert.match(listed, new RegExp(`branch refs/heads/${BRANCH}`));
    assert.doesNotMatch(listed, /2-made-in-the-phase/);
    await assert.rejects(head(`refs/heads/${SLICE}`));
  });

  test('a tree created during the phase with untracked work in it refuses the rollback', async () => {
    await checkpoint.take({ issue: ISSUE, phase: 'slice', repoRoot: repo, home });
    const extra = join(dirname(tree), `DESKTOP-${ISSUE}-2`);
    await git(['worktree', 'add', '-q', '-b', SLICE, extra, BRANCH], repo);
    await writeFiles(extra, { 'notes.txt': 'not committed anywhere\n' });

    const report = await checkpoint.plan({ issue: ISSUE, repoRoot: repo, home });
    assert.match(report.branches.refused[0].reason, /untracked files/);
  });
});

// A /pd:pr-sync round takes its checkpoint in pr-open, and `pdkit pr
// decisions` moves the issue to review-in-progress once the round's decisions
// are kept. The rollback took no change of state back, so a round rolled back
// after its decisions was refused. It now ends the round itself, by the edge
// back to pr-open: a move the history keeps, not the record rewritten.
describe('a review round the phase began', () => {
  const ROUND = 7170;
  const ROUND_BRANCH = `DESKTOP-${ROUND}/fix-label`;
  const NUMBER = 4001;
  const DECIDED = ['#1 · reviewer1, a.ts:1 → accept: rename it · recommended'];

  beforeEach(async () => {
    await git(['branch', ROUND_BRANCH], repo);
    assert.equal((await adopt(ROUND, { state: 'pr-open', branch: ROUND_BRANCH, reason: 'a fixture', home })).ok, true);
  });

  /** A commit on the round's branch, as a fix of the round makes one. */
  async function fix(content) {
    await git(['checkout', '-q', ROUND_BRANCH], repo);
    await writeFiles(repo, { 'a.ts': content });
    await commitAll(repo, `fix(main): ${content.trim()}`);
    await git(['checkout', '-q', 'main'], repo);
  }

  /** The round as /pd:pr-sync runs it: the decisions kept, the move they make, a fix. */
  async function round() {
    await pr.register({ issue: ROUND, number: NUMBER, branch: ROUND_BRANCH, home });
    assert.equal((await pr.recordDecisions({ issue: ROUND, number: NUMBER, lines: DECIDED, home })).ok, true);
    assert.equal((await transition(ROUND, 'review-in-progress', { home, reason: `review round on #${NUMBER}: 1 decision(s) kept` })).ok, true);
    await fix('fixed\n');
  }

  test('rolled back after its decisions, the round ends at pr-open, with the move in the history', async () => {
    const before = await head(ROUND_BRANCH);
    await checkpoint.take({ issue: ROUND, phase: 'pr-sync', repoRoot: repo, home });
    await round();

    const report = await checkpoint.plan({ issue: ROUND, repoRoot: repo, home });
    assert.equal(report.stateMoved, null);
    assert.deepEqual(report.transition, {
      from: 'review-in-progress',
      to: 'pr-open',
      reason: 'rolled back to C1, the start of pr-sync: the review round begun since is undone',
    });

    const outcome = await checkpoint.apply({ issue: ROUND, plan: report, repoRoot: repo, home });
    assert.equal(outcome.ok, true, outcome.error);
    assert.deepEqual(outcome.moved, { from: 'review-in-progress', to: 'pr-open' });

    const record = await read(ROUND, { home });
    assert.equal(record.state, 'pr-open');
    assert.deepEqual(
      record.history.map((move) => `${move.from} -> ${move.to}`),
      ['new -> pr-open', 'pr-open -> review-in-progress', 'review-in-progress -> pr-open'],
      'the round and its end are both in the history: nothing was rewritten',
    );
    assert.equal(record.history.at(-1).reason, report.transition.reason);

    assert.equal(await head(ROUND_BRANCH), before, 'the round\'s fix is off the branch');
    // prs.json comes back as the checkpoint had it, and with it the round's
    // decisions go to the archive: the round is undone, not merely closed.
    const book = await pr.read(ROUND, { home });
    assert.equal(book, null, 'the pull request was registered during the round');
    assert.match(await readFile(join(outcome.archived, 'prs.json'), 'utf8'), /accept: rename it/);

    const [ended] = (await readJournal({ issue: ROUND, event: 'pr-open' }, { home })).slice(-1);
    assert.equal(ended.detail, report.transition.reason);
    const [rolled] = await readJournal({ issue: ROUND, event: checkpoint.EVENTS.rolledBack }, { home });
    assert.match(rolled.detail, /^to C1 \(start of pr-sync\) — the issue review-in-progress -> pr-open, 1 branch\(es\) reset/);
  });

  test('the dry run shows the move with the rest of what comes back', async () => {
    await checkpoint.take({ issue: ROUND, phase: 'pr-sync', repoRoot: repo, home });
    await round();

    const text = checkpoint.format(await checkpoint.plan({ issue: ROUND, repoRoot: repo, home }));
    assert.match(text, /would bring back:\n {4}the issue {2}review-in-progress -> pr-open — the review round begun since ends, a move the history keeps\n/);
    assert.match(text, new RegExp(`\n {4}branch ${ROUND_BRANCH} `));
    assert.doesNotMatch(text, /refused/);
  });

  // The order is chosen for what a failure partway leaves. The move is made
  // last, once branches and artefacts are back, so a step that fails before it
  // leaves the issue in the round, as the present has it, and a second
  // rollback finishes the job and makes the move.
  test('a step that fails partway leaves the issue in its round, and the next rollback ends it', async () => {
    const before = await head(ROUND_BRANCH);
    await checkpoint.take({ issue: ROUND, phase: 'pr-sync', repoRoot: repo, home });
    await round();

    const stale = await checkpoint.plan({ issue: ROUND, repoRoot: repo, home });
    // The branch moves after the dry run read it: its reset is refused by git.
    await fix('fixed again\n');
    const failed = await checkpoint.apply({ issue: ROUND, plan: stale, repoRoot: repo, home });
    assert.equal(failed.ok, false);
    assert.match(failed.error ?? '', new RegExp(`^${ROUND_BRANCH}: `), 'the branch reset is the step that failed');
    assert.equal((await read(ROUND, { home })).state, 'review-in-progress', 'the record is the present\'s: no rollback is claimed in it');
    assert.equal((await read(ROUND, { home })).history.length, 2);

    const again = await checkpoint.apply({ issue: ROUND, plan: await checkpoint.plan({ issue: ROUND, repoRoot: repo, home }), repoRoot: repo, home });
    assert.equal(again.ok, true, again.error);
    assert.equal((await read(ROUND, { home })).state, 'pr-open');
    assert.equal(await head(ROUND_BRANCH), before);
  });

  // Only the round's own move is taken back. A rework, a publish that stopped
  // at preflight-green, a round that pushed: each is a transition the phase
  // made on purpose, and a rollback does not undo one.
  test('any other change of state during the phase is still refused, and nothing moves', async () => {
    await checkpoint.take({ issue: ROUND, phase: 'pr-sync', repoRoot: repo, home });
    await round();
    const moved = await head(ROUND_BRANCH);
    assert.equal((await transition(ROUND, 'triaged', { home, reason: 'rework: the approach was refused' })).ok, true);

    const reworked = await checkpoint.plan({ issue: ROUND, repoRoot: repo, home });
    assert.deepEqual(reworked.stateMoved && [reworked.stateMoved.from, reworked.stateMoved.to], ['pr-open', 'triaged']);
    assert.equal(reworked.transition, null);
    const outcome = await checkpoint.apply({ issue: ROUND, plan: reworked, repoRoot: repo, home });
    assert.equal(outcome.ok, false);
    assert.equal((await read(ROUND, { home })).state, 'triaged');
    assert.equal(await head(ROUND_BRANCH), moved, 'a refused rollback moves no branch');
  });

  test('a publish that stopped at preflight-green, and a round checkpointed under way that pushed, are refused too', async () => {
    await checkpoint.take({ issue: ROUND, phase: 'pr-sync', repoRoot: repo, home });
    await round();
    await preflightGreen(ROUND, { home });
    assert.equal((await transition(ROUND, 'preflight-green', { home })).ok, true);
    const stopped = await checkpoint.plan({ issue: ROUND, repoRoot: repo, home });
    assert.deepEqual(stopped.stateMoved && [stopped.stateMoved.from, stopped.stateMoved.to], ['pr-open', 'preflight-green']);
    assert.equal(stopped.transition, null);

    assert.equal((await transition(ROUND, 'pr-open', { home, reason: 'pushed' })).ok, true);
    assert.equal((await transition(ROUND, 'review-in-progress', { home, reason: 'the next round' })).ok, true);
    await checkpoint.take({ issue: ROUND, phase: 'pr-sync', repoRoot: repo, home });
    assert.equal((await transition(ROUND, 'pr-open', { home, reason: 'round answered, nothing pushed' })).ok, true);
    const ended = await checkpoint.plan({ issue: ROUND, repoRoot: repo, home });
    assert.deepEqual(ended.stateMoved && [ended.stateMoved.from, ended.stateMoved.to], ['review-in-progress', 'pr-open']);
    assert.equal(ended.transition, null);
  });

  // `pdkit reset` forgets the issue, and its pull request stays open upstream
  // with nothing here to answer for it. The refusal used to offer it all the
  // same; for published work it names what applies instead.
  test('the refusal for an issue whose work is published names no reset, and says what applies', async () => {
    await checkpoint.take({ issue: ROUND, phase: 'pr-sync', repoRoot: repo, home });
    await round();
    await transition(ROUND, 'triaged', { home, reason: 'rework: the approach was refused' });

    const report = await checkpoint.plan({ issue: ROUND, repoRoot: repo, home });
    const outcome = await checkpoint.apply({ issue: ROUND, plan: report, repoRoot: repo, home });
    for (const text of [outcome.error ?? '', checkpoint.format(report)]) {
      assert.doesNotMatch(text, /reset/);
      assert.match(text, new RegExp(`#${NUMBER} is open`));
      assert.match(text, new RegExp(`checkpoint taken in triaged \\(pdkit checkpoint list ${ROUND}\\)`));
      assert.match(text, new RegExp(`carry on from triaged, as pdkit next ${ROUND} names`));
    }
  });

  test('where prs.json cannot be read, nothing says the work is unpublished, and reset is not offered', async () => {
    await checkpoint.take({ issue: ISSUE, phase: 'exec', repoRoot: repo, home });
    await transition(ISSUE, 'planned', { home });
    await writeFile(issueFile('prs.json'), '{ not json');

    const report = await checkpoint.plan({ issue: ISSUE, repoRoot: repo, home });
    assert.equal(report.openPullRequests, null);
    const text = checkpoint.format(report);
    assert.doesNotMatch(text, /reset/);
    assert.match(text, /prs\.json could not be read, so whether its work is published is not known/);
  });

  test('published by its state alone, with no pull request on record, the refusal names no reset either', async () => {
    assert.equal((await transition(ROUND, 'review-in-progress', { home, reason: 'moved by hand' })).ok, true);
    await checkpoint.take({ issue: ROUND, phase: 'pr-sync', repoRoot: repo, home });
    assert.equal((await transition(ROUND, 'pr-open', { home, reason: 'round answered, nothing pushed' })).ok, true);

    const report = await checkpoint.plan({ issue: ROUND, repoRoot: repo, home });
    const outcome = await checkpoint.apply({ issue: ROUND, plan: report, repoRoot: repo, home });
    assert.equal(outcome.ok, false);
    assert.doesNotMatch(outcome.error ?? '', /reset/);
    assert.match(outcome.error ?? '', /its pull request is open/);
  });
});

/** git reports trees by their real path, and a temp dir on macOS is a symlink. */
async function realpathOf(path) {
  const { realpath } = await import('node:fs/promises');
  return realpath(path);
}
