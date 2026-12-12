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

// Tests for lib/reset.js.
//
// The command deletes things, so most of this file is about what it does NOT
// delete. Two of those are promises rather than conveniences — the neighboring
// issue and the append-only journal — and a regression in either would be found
// by the person it happened to, after it happened, with nothing to restore.

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { cleanup, commitAll, git, initRepo, writeFiles } from './helpers/repo-fixture.js';
import * as active from '../lib/active.js';
import { issueDir, paths } from '../lib/config.js';
import { defer, open as openDeferrals } from '../lib/deferrals.js';
import * as gate from '../lib/gate.js';
import { append as appendJournal, read as readJournal } from '../lib/journal.js';
import { register } from '../lib/pr.js';
import { EVENT, apply, collect, format } from '../lib/reset.js';
import { read as readState, transition } from '../lib/state.js';
import { list } from '../lib/worktree.js';
import { status as attemptStatus } from '../lib/attempts.js';
import { preflightGreen } from './helpers/preflight-evidence.js';

let home;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-reset-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

/**
 * An issue with something in every store: a record, artefacts, a pull request,
 * a consent token, an active pointer and journal history.
 *
 * @param {number} issue
 * @returns {Promise<void>}
 */
async function furnish(issue) {
  await transition(issue, 'triaged', { home, route: 'quickfix' });
  await transition(issue, 'quickfix', { home });
  await preflightGreen(issue, { home });
  await transition(issue, 'preflight-green', { home });

  const dir = issueDir(home, issue);
  await mkdir(join(dir, 'receipts'), { recursive: true });
  await writeFile(join(dir, 'research.md'), `scouts for ${issue}\n`);
  await writeFile(join(dir, 'plan.md'), `plan for ${issue}\n`);
  await writeFile(join(dir, 'receipts', 'T1.md'), 'captured\n');

  await register({ issue, number: 1000 + issue, branch: `DESKTOP-${issue}/fix`, home });
  await gate.open({ issue, branch: `DESKTOP-${issue}/fix`, home });
  await active.start({ issue, taskId: 'T1', worktree: join(home, 'trees', String(issue)), home });
}

describe('what a reset finds before it touches anything', () => {
  test('an issue nobody has worked on has nothing to clear', async () => {
    const facts = await collect({ issue: 4242, home });

    assert.equal(facts.state, 'new');
    assert.equal(facts.anything, false);
    assert.equal(facts.dir, null);
    assert.match(format(facts), /nothing to clear/);
  });

  test('the artefacts, tokens, pointers and pull requests are all listed', async () => {
    await furnish(4670);
    const facts = await collect({ issue: 4670, home });

    assert.equal(facts.state, 'preflight-green');
    assert.equal(facts.route, 'quickfix');
    assert.equal(facts.anything, true);
    // preflight.json is in the list because reaching preflight-green now
    // requires it, and a reset that left it behind would hand the next cycle a
    // green run of a diff that no longer exists.
    assert.deepEqual(
      facts.artefacts.sort(),
      ['plan.md', 'preflight.json', 'receipts/ (1)', 'research.md', 'prs.json', 'state.json'].sort(),
    );
    assert.deepEqual(facts.tokens, ['push:DESKTOP-4670/fix']);
    assert.deepEqual(
      facts.active.map((pointer) => pointer.taskId),
      ['T1'],
    );
    assert.deepEqual(facts.openPullRequests, [5670]);
  });

  test('the dry run says the open pull request is not closed by this', async () => {
    await furnish(4670);
    const text = format(await collect({ issue: 4670, home }));

    assert.match(text, /#5670 — OPEN UPSTREAM/);
    assert.match(text, /does not close them/);
  });
});

describe('what a reset removes', () => {
  test('the record is gone, so the machine reads the issue as new again', async () => {
    await furnish(4670);
    await apply({ issue: 4670, home });

    const record = await readState(4670, { home });
    assert.equal(record.state, 'new');
    assert.equal(record.createdAt, null);
    assert.deepEqual(record.history, []);
  });

  test('the artefacts are archived outside issues/, and can be moved back', async () => {
    await furnish(4670);
    const outcome = await apply({ issue: 4670, home });

    assert.equal(outcome.removed, true);
    assert.ok(outcome.archived, 'an archive path is reported');
    assert.ok(!outcome.archived.startsWith(paths(home).issues), 'the archive is not inside issues/');

    // Inside issues/ it would be found by the two commands that resolve an
    // issue by calling Number.parseInt on a directory name.
    assert.deepEqual(await readdir(paths(home).issues), []);
    assert.equal(await readFile(join(outcome.archived, 'plan.md'), 'utf8'), 'plan for 4670\n');
    assert.equal(await readFile(join(outcome.archived, 'receipts', 'T1.md'), 'utf8'), 'captured\n');
  });

  test('--purge leaves no archive', async () => {
    await furnish(4670);
    const outcome = await apply({ issue: 4670, home, purge: true });

    assert.equal(outcome.archived, null);
    assert.equal(outcome.purged, true);
    assert.deepEqual(await readdir(paths(home).archive).catch(() => []), []);
  });

  test('two resets of the same issue do not land on one another', async () => {
    await furnish(4670);
    const first = await apply({ issue: 4670, home });

    await furnish(4670);
    const second = await apply({ issue: 4670, home });

    assert.notEqual(first.archived, second.archived);
    assert.equal(await readFile(join(first.archived, 'plan.md'), 'utf8'), 'plan for 4670\n');
    assert.equal((await readdir(join(paths(home).archive, '4670'))).length, 2);
  });

  test('the consent token goes, so it cannot outlive the record that justified it', async () => {
    await furnish(4670);
    assert.equal((await gate.verify({ branch: 'DESKTOP-4670/fix', home })).valid, true);

    await apply({ issue: 4670, home });

    assert.equal((await gate.verify({ branch: 'DESKTOP-4670/fix', home })).valid, false);
    assert.deepEqual(await gate.issuedFor(4670, { home }), []);
  });

  test('the active pointer goes, so no hook is left holding a task whose file is gone', async () => {
    await furnish(4670);
    const worktree = join(home, 'trees', '4670');
    assert.ok(await active.current({ worktree, home }));

    await apply({ issue: 4670, home });

    assert.equal(await active.current({ worktree, home }), null);
  });
});

describe('what a reset must not touch', () => {
  test('the neighboring issue keeps its record, its artefacts and its token', async () => {
    await furnish(4670);
    await furnish(4671);

    await apply({ issue: 4670, home, purge: true });

    const neighbor = await readState(4671, { home });
    assert.equal(neighbor.state, 'preflight-green');
    assert.equal(await readFile(join(issueDir(home, 4671), 'plan.md'), 'utf8'), 'plan for 4671\n');
    assert.equal((await gate.verify({ branch: 'DESKTOP-4671/fix', home })).valid, true);
    assert.ok(await active.current({ worktree: join(home, 'trees', '4671'), home }));
  });

  test('the journal keeps every entry, and gains one saying what happened', async () => {
    await furnish(4670);
    const before = await readJournal({ issue: 4670 }, { home });
    assert.ok(before.length > 0);

    await apply({ issue: 4670, home });

    const after = await readJournal({ issue: 4670 }, { home });
    // Every earlier entry survives; `task-stop` and the reset are what is new.
    for (const entry of before) {
      assert.ok(
        after.some((kept) => kept.at === entry.at && kept.event === entry.event && kept.detail === entry.detail),
        `the journal lost ${entry.event}`,
      );
    }

    const written = after.filter((entry) => entry.event === EVENT);
    assert.equal(written.length, 1);
    assert.match(written[0].detail, /was preflight-green \(quickfix\)/);
    assert.match(written[0].detail, /#5670 left open upstream/);
    assert.match(written[0].detail, /record archived to /);
  });

  test('a deferral survives, because a promise to a reviewer is not ours to withdraw', async () => {
    await furnish(4670);
    await defer({ issue: 4670, id: 'D1', what: 'truncate long commands', pr: 5670, raisedBy: 'someone', home });

    await apply({ issue: 4670, home, purge: true });

    const still = await openDeferrals({ issue: 4670, home });
    assert.equal(still.length, 1);
    assert.equal(still[0].id, 'D1');
  });
});

// --worktrees removes the issue's trees as `close --finish` does, and had the
// same slip: each was removed by its folder name in the worktrees root, so a
// tree outside the root took the one inside that shared its name — another
// issue's as readily. Each goes by the path git lists it at now, and a tree
// outside the root is kept, as no removal ever reached one.
describe('reset --worktrees: each tree by its path, and only in the worktrees root', () => {
  const ISSUE = 4670;
  let repo;
  let trees;
  let elsewhere;

  beforeEach(async () => {
    repo = await initRepo('pdkit-reset-repo-');
    trees = join(dirname(repo), `${basename(repo)}-trees`);
    elsewhere = join(dirname(repo), `${basename(repo)}-elsewhere`);
    await writeFiles(repo, { 'README.md': 'a fixture\n' });
    await commitAll(repo, 'chore: seed');

    // The issue's tree in the root, and one of its own outside it with the
    // same folder name; a tree of its own outside the root named like a tree
    // of another issue's in the root. Every branch stands on main, so each is
    // an ancestor of the base and nothing refuses for want of a landing.
    await git(['worktree', 'add', '-q', '-b', `DESKTOP-${ISSUE}/fix`, join(trees, `DESKTOP-${ISSUE}`), 'main'], repo);
    await git(['worktree', 'add', '-q', '-b', `DESKTOP-${ISSUE}/by-hand`, join(elsewhere, `DESKTOP-${ISSUE}`), 'main'], repo);
    await git(['worktree', 'add', '-q', '-b', `DESKTOP-${ISSUE}/scratch`, join(elsewhere, 'scratch'), 'main'], repo);
    await git(['worktree', 'add', '-q', '-b', 'DESKTOP-4671/scratch', join(trees, 'scratch'), 'main'], repo);
  });

  afterEach(async () => {
    await cleanup(repo, trees, elsewhere);
  });

  const config = () => ({ worktrees: { root: trees } });
  const registered = async () => (await list(repo)).filter((tree) => !tree.main).map((tree) => tree.path).sort();

  test('a tree outside the root takes nothing of a tree inside that shares its name, the issue\'s or another\'s', async () => {
    const facts = await collect({ issue: ISSUE, repoRoot: repo, config: config(), home });
    const outcome = await apply({ issue: ISSUE, facts, repoRoot: repo, config: config(), home, worktrees: true });

    const said = outcome.worktrees.map((tree) => ({ path: tree.path, removed: tree.removed })).sort((left, right) => left.path.localeCompare(right.path));
    assert.deepEqual(
      { said, left: await registered() },
      {
        said: [
          { path: join(elsewhere, `DESKTOP-${ISSUE}`), removed: false },
          { path: join(elsewhere, 'scratch'), removed: false },
          { path: join(trees, `DESKTOP-${ISSUE}`), removed: true },
        ],
        left: [join(elsewhere, `DESKTOP-${ISSUE}`), join(elsewhere, 'scratch'), join(trees, 'scratch')].sort(),
      },
    );
    for (const tree of outcome.worktrees.filter((entry) => !entry.removed)) {
      assert.equal(tree.error, `${basename(tree.path)} stands outside the worktrees root, ${trees}, the only place a removal reaches`);
    }
  });

  // The dry run is where this is meant to be read, so it does not offer to
  // remove what --worktrees will keep.
  test('the dry run says a tree outside the root stays', async () => {
    const facts = await collect({ issue: ISSUE, repoRoot: repo, config: config(), home });
    const lines = format(facts, { worktrees: true }).split('\n');

    assert.ok(lines.includes(`  would remove: ${join(trees, `DESKTOP-${ISSUE}`)} (DESKTOP-${ISSUE}/fix)`), lines.join('\n'));
    for (const [path, branch] of [[join(elsewhere, `DESKTOP-${ISSUE}`), 'by-hand'], [join(elsewhere, 'scratch'), 'scratch']]) {
      assert.ok(
        lines.includes(`  would keep: ${path} (DESKTOP-${ISSUE}/${branch}) — it stands outside the worktrees root, the only place a removal reaches`),
        lines.join('\n'),
      );
    }
    assert.ok(!lines.some((line) => line.startsWith('  would remove:') && line.includes(elsewhere)), lines.join('\n'));
    assert.ok(!lines.some((line) => line.includes('DESKTOP-4671')), 'another issue\'s tree is not this reset\'s');
  });
});

// What --worktrees says of each tree once it has run. `apply` kept two words of
// what `remove` answered, removed or not, and the error when there was one,
// and the command printed whatever was not removed as `kept` with that error.
// A tree no longer registered when the removal reached it has no error, and
// was printed `kept … — undefined`. The answer is kept whole now, in the shape
// `close --finish` reads, and each is said in words of its own.
describe('reset --worktrees: what it says of each tree', () => {
  const ISSUE = 4672;
  const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');
  let repo;
  let trees;
  let elsewhere;

  beforeEach(async () => {
    repo = await initRepo('pdkit-reset-said-');
    trees = join(dirname(repo), `${basename(repo)}-trees`);
    elsewhere = join(dirname(repo), `${basename(repo)}-elsewhere`);
    await writeFiles(repo, { 'README.md': 'a fixture\n', '.gitignore': '.pdkit.yaml\n' });
    await commitAll(repo, 'chore: seed');
    // Read by the command from the repository --repo names.
    await writeFile(join(repo, '.pdkit.yaml'), `worktrees:\n  root: ${trees}\n`);
    await git(['worktree', 'add', '-q', '-b', `DESKTOP-${ISSUE}/fix`, join(trees, `DESKTOP-${ISSUE}`), 'main'], repo);
    await git(['worktree', 'add', '-q', '-b', `DESKTOP-${ISSUE}/by-hand`, join(elsewhere, `DESKTOP-${ISSUE}-by-hand`), 'main'], repo);
  });

  afterEach(async () => {
    await cleanup(repo, trees, elsewhere);
  });

  const config = () => ({ worktrees: { root: trees } });

  // Through the command, as a person reads it after the run: the tree in the
  // root went, the one outside it stayed, and each line says which, and why.
  test('--confirm --worktrees says removed, or kept with its reason, and never "undefined"', async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [BIN, 'reset', String(ISSUE), '--confirm', '--worktrees', '--repo', repo], {
      cwd: home,
      env: { ...process.env, PDKIT_HOME: home },
      encoding: 'utf8',
    });

    const said = stdout.split('\n').filter((line) => /^ {2}(removed|not removed|kept|unregistered)\b/.test(line)).sort();
    assert.deepEqual(
      said,
      [
        `  kept        : ${join(elsewhere, `DESKTOP-${ISSUE}-by-hand`)} — DESKTOP-${ISSUE}-by-hand stands outside the worktrees root, ${trees}, the only place a removal reaches`,
        `  removed     : ${join(trees, `DESKTOP-${ISSUE}`)}`,
      ].sort(),
    );
    assert.doesNotMatch(stdout, /undefined/);
  });

  // The answer the line was wrong for: nothing registered at the path when the
  // removal reached it, a tree that went after the reset listed it.
  test('a tree already gone when the removal reaches it is said not to be there, not kept with "undefined"', async () => {
    const gone = join(trees, `DESKTOP-${ISSUE}`);
    const facts = await collect({ issue: ISSUE, repoRoot: repo, config: config(), home });
    await git(['worktree', 'remove', gone], repo);

    const outcome = await apply({ issue: ISSUE, facts, repoRoot: repo, config: config(), home, worktrees: true });
    const tree = outcome.worktrees.find((entry) => entry.path === gone);

    assert.deepEqual(tree, { ok: true, removed: false, path: gone });
    const { formatRemoval } = await import('../lib/reset.js');
    assert.equal(formatRemoval(tree), `  not removed : ${gone} — no tree is registered there\n`);
  });

  // Every answer `remove` gives, each with a line of its own, as `close --finish`
  // tells them apart: `kept` only of a tree git still has registered.
  test('each answer of a removal has its line, and none says "undefined"', async () => {
    const { formatRemoval } = await import('../lib/reset.js');
    const path = join(trees, 'x');

    assert.deepEqual(
      [
        { ok: true, removed: true, path },
        { ok: true, removed: true, leftover: true, path },
        { ok: true, removed: false, path },
        { ok: false, removed: false, path, error: 'x holds DESKTOP-1/x, which is not an ancestor of main' },
        { ok: false, removed: false, unregistered: true, path, error: 'fatal: failed to delete — EBUSY' },
      ].map((answer) => formatRemoval(answer)),
      [
        `  removed     : ${path}\n`,
        `  removed     : ${path} — git left files behind; deleted\n`,
        `  not removed : ${path} — no tree is registered there\n`,
        `  kept        : ${path} — x holds DESKTOP-1/x, which is not an ancestor of main\n`,
        `  unregistered: ${path} — still on disk: fatal: failed to delete — EBUSY\n` +
          '                git no longer tracks it, so nothing here will offer it again: delete it once you have looked\n',
      ],
    );
  });
});

describe('the journal is read differently after a reset', () => {
  test('a task numbered T1 again is not born blocked by the old T1', async () => {
    const config = { exec: { max_attempts: 3 } };
    await furnish(4670);

    for (let n = 0; n < 3; n += 1) {
      await appendJournal({ issue: 4670, event: 'task-attempt', detail: `T1 failed (${n})` }, { home });
    }
    const before = await attemptStatus({ issue: 4670, taskId: 'T1', config, home });
    assert.equal(before.blocked, true);

    await apply({ issue: 4670, home, purge: true });

    const after = await attemptStatus({ issue: 4670, taskId: 'T1', config, home });
    assert.equal(after.attempts, 0);
    assert.equal(after.blocked, false);
  });

  test('failures after the reset still count', async () => {
    const config = { exec: { max_attempts: 3 } };
    await furnish(4670);
    await appendJournal({ issue: 4670, event: 'task-attempt', detail: 'T1 failed (old)' }, { home });

    await apply({ issue: 4670, home, purge: true });
    await appendJournal({ issue: 4670, event: 'task-attempt', detail: 'T1 failed (new)' }, { home });

    const status = await attemptStatus({ issue: 4670, taskId: 'T1', config, home });
    assert.equal(status.attempts, 1);
    assert.deepEqual(status.details, ['T1 failed (new)']);
  });
});

// A session at plan-approved tried `issue rework`, then `state --to triaged`,
// and was told twice that the edge did not exist — never which command does go
// back. The refusal names rollback and reset now; these hold that.
describe('a refused move back names the way back', () => {
  test('wayBack: an edge refusal toward planning names rollback and reset', async () => {
    const { wayBack } = await import('../lib/commands/support.js');
    const refused = { ok: false, from: 'plan-approved', to: 'triaged', error: 'plan-approved -> triaged is not an allowed transition (from plan-approved: implemented)' };
    const text = wayBack(17001, refused);
    assert.match(text, /pdkit rollback 17001 .*the state stays plan-approved/);
    assert.match(text, /pdkit reset 17001 .*\/pd:reset 17001/);
  });

  test('wayBack: nothing for a forward move, an entry rule, or an accepted move', async () => {
    const { wayBack } = await import('../lib/commands/support.js');
    assert.equal(wayBack(1, { ok: false, from: 'triaged', to: 'pr-open', error: 'triaged -> pr-open is not an allowed transition (from triaged: planned)' }), '');
    assert.equal(wayBack(1, { ok: false, from: 'pr-open', to: 'triaged', error: 'issue 1: a rework needs --reason "<what the review rejected>".' }), '');
    assert.equal(wayBack(1, { ok: true, from: 'planned', to: 'triaged' }), '');
  });

  test('issue rework outside a pull request says what rework is for, and where the way back is', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { fileURLToPath } = await import('node:url');
    const { dirname } = await import('node:path');
    const bin = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');
    const home = await mkdtemp(join(tmpdir(), 'pdkit-wayback-'));
    try {
      await transition(17002, 'triaged', { home, route: 'standard' });
      const run = promisify(execFile)(process.execPath, [bin, 'issue', 'rework', '17002', '--reason', 'start over'], { cwd: home, env: { ...process.env, PDKIT_HOME: home } });
      const error = await run.then(() => null, (failure) => failure);
      assert.notEqual(error, null);
      assert.match(error.stderr, /issue 17002 is triaged/);
      assert.match(error.stderr, /rework is for a pull request the review rejected/);
      assert.match(error.stderr, /There is no edge back from triaged/);
      assert.match(error.stderr, /pdkit reset 17002 /);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
