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

// lib/lease.js: what a push to an open pull request would take off it, and
// which of that is not ours to take.
//
// A maintainer can push to a pull request's branch, and so can the
// contributor from another clone. A force-push replaces whatever is there, and
// the bare --force-with-lease it used leased on the remote-tracking ref, which
// the fetch before it had moved onto their commits: the push dropped them, and
// nothing said so. Each shape a round can leave is here, built in one clone:
// what the pull request holds is a commit of it, as it would be once fetched.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as lease from '../lib/lease.js';
import { cleanup, commitAll, git, initRepo, writeFiles } from './helpers/repo-fixture.js';

let repo;
/** @type {Record<string, string>} */
const sha = {};

/** Commit as somebody else: the author is what the list shows. */
async function commitAs(author, message) {
  await git(['add', '-A'], repo);
  await git(['commit', '-q', `--author=${author} <${author}@example.test>`, '-m', message], repo);
  return git(['rev-parse', 'HEAD'], repo);
}

/** A local branch built from `start` by `build`, and where it ends. */
async function branch(name, start, build = async () => {}) {
  await git(['checkout', '-q', '-B', name, start], repo);
  await build();
  return git(['rev-parse', 'HEAD'], repo);
}

const measure = (input) => lease.measure({ cwd: repo, base: sha.main, ...input });

before(async () => {
  repo = await initRepo('pdkit-lease-');
  await writeFiles(repo, { 'a.ts': 'export const a = 1;\n' });
  sha.base = await commitAll(repo, 'chore: base');

  // Our last push: the commit `pdkit publish` recorded.
  await git(['checkout', '-q', '-b', 'pushed'], repo);
  await writeFiles(repo, { 'a.ts': 'export const a = 2;\n' });
  sha.ours = await commitAll(repo, 'fix(main): ours');

  // Somebody pushed on top of it.
  await writeFiles(repo, { 'b.ts': 'export const b = 1;\n' });
  sha.theirs = await commitAs('maintainer1', 'fix(main): their change');

  // Upstream moved on.
  await git(['checkout', '-q', 'main'], repo);
  await writeFiles(repo, { 'upstream.ts': 'export const moved = true;\n' });
  sha.main = await commitAll(repo, 'chore: upstream moved');

  // GitHub's "Update branch" on the pull request: a merge of the base into it.
  await git(['checkout', '-q', '--detach', sha.ours], repo);
  await git(['merge', '-q', '--no-edit', '--no-ff', sha.main], repo);
  sha.updated = await git(['rev-parse', 'HEAD'], repo);
  await git(['checkout', '-q', 'main'], repo);
});

after(async () => {
  await cleanup(repo);
});

describe('what a push drops, and whose it is', () => {
  test('a commit somebody pushed after ours is dropped, is not ours, and the branch does not have it', async () => {
    const local = await branch('round', sha.ours, async () => {
      await writeFiles(repo, { 'c.ts': 'export const c = 1;\n' });
      await commitAll(repo, 'fix(main): the round');
    });

    const measured = await measure({ head: sha.theirs, local, ours: sha.ours });

    assert.equal(measured.ok, true, measured.error);
    assert.equal(measured.known, true);
    assert.equal(measured.buildsOnOurs, true);
    assert.deepEqual(measured.dropped, [
      { sha: sha.theirs, subject: 'fix(main): their change', author: 'maintainer1', email: 'maintainer1@example.test', merge: false, ours: false, equivalent: false },
    ]);
    assert.deepEqual(lease.foreign(measured).map((commit) => commit.sha), [sha.theirs]);
  });

  // The rebase /pd:resume makes, and the amend of a round: the commits it
  // replaces are ours, and replacing them is the point of the push.
  test('our own amend drops only our own commit, which is no refusal', async () => {
    const local = await branch('amended', sha.base, async () => {
      await writeFiles(repo, { 'a.ts': 'export const a = 3;\n' });
      await commitAll(repo, 'fix(main): ours');
    });

    const measured = await measure({ head: sha.ours, local, ours: sha.ours });

    assert.deepEqual(
      measured.dropped.map((commit) => [commit.sha, commit.ours, commit.equivalent]),
      [[sha.ours, true, false]],
    );
    assert.equal(measured.buildsOnOurs, false);
    assert.deepEqual(lease.foreign(measured), []);
  });

  test('our own rebase onto upstream drops only our own commit, which is no refusal', async () => {
    const local = await branch('rebased', sha.main, async () => {
      await git(['cherry-pick', sha.ours], repo);
    });

    const measured = await measure({ head: sha.ours, local, ours: sha.ours });

    assert.deepEqual(measured.dropped.map((commit) => commit.sha), [sha.ours]);
    assert.equal(measured.dropped[0].ours, true);
    assert.deepEqual(lease.foreign(measured), []);
  });

  test('their commits rebased in are the branch\'s ancestors: nothing is dropped', async () => {
    const local = await branch('taken-in', sha.theirs, async () => {
      await writeFiles(repo, { 'c.ts': 'export const c = 1;\n' });
      await commitAll(repo, 'fix(main): the round');
    });

    const measured = await measure({ head: sha.theirs, local, ours: sha.ours });

    assert.deepEqual(measured.dropped, []);
    assert.deepEqual(lease.foreign(measured), []);
  });

  // After a rewrite, a rebase onto their head would replay what the rewrite
  // replaced; their commits are taken onto the branch instead, as new commits
  // with the same patch, which is what git itself counts as already applied.
  test('their commit taken onto a rewritten branch with the same patch counts as the branch having it', async () => {
    const local = await branch('picked', sha.base, async () => {
      await writeFiles(repo, { 'a.ts': 'export const a = 3;\n' });
      await commitAll(repo, 'fix(main): ours');
      await git(['cherry-pick', sha.theirs], repo);
    });

    const measured = await measure({ head: sha.theirs, local, ours: sha.ours });

    assert.deepEqual(
      measured.dropped.map((commit) => [commit.sha, commit.ours, commit.equivalent]),
      [
        [sha.ours, true, false],
        [sha.theirs, false, true],
      ],
    );
    assert.deepEqual(lease.foreign(measured), []);
  });

  // A merge has no patch of its own to compare, so only the branch holding it
  // counts. What it merged from the base is upstream's, and not listed.
  test('a merge somebody made on the pull request is theirs, and the base it brought in is not listed', async () => {
    const local = await branch('round-2', sha.ours, async () => {
      await writeFiles(repo, { 'c.ts': 'export const c = 1;\n' });
      await commitAll(repo, 'fix(main): the round');
    });

    const measured = await measure({ head: sha.updated, local, ours: sha.ours });

    assert.deepEqual(
      measured.dropped.map((commit) => [commit.sha, commit.merge, commit.ours, commit.equivalent]),
      [[sha.updated, true, false, false]],
    );
    assert.deepEqual(lease.foreign(measured).map((commit) => commit.sha), [sha.updated]);
  });

  test('with no base to measure from, upstream\'s commits on the head are listed too', async () => {
    const local = await branch('round-3', sha.ours, async () => {
      await writeFiles(repo, { 'c.ts': 'export const c = 1;\n' });
      await commitAll(repo, 'fix(main): the round');
    });

    const measured = await lease.measure({ cwd: repo, head: sha.updated, local, ours: sha.ours, base: null });

    assert.deepEqual(measured.dropped.map((commit) => commit.sha), [sha.main, sha.updated]);
  });
});

describe('when nothing says which commits are ours', () => {
  test('no commit on record: every commit dropped that the branch does not have is held against the push', async () => {
    const local = await branch('amended-2', sha.base, async () => {
      await writeFiles(repo, { 'a.ts': 'export const a = 4;\n' });
      await commitAll(repo, 'fix(main): ours');
    });

    const measured = await measure({ head: sha.theirs, local, ours: null });

    assert.equal(measured.known, false);
    assert.equal(measured.buildsOnOurs, null);
    assert.deepEqual(
      measured.dropped.map((commit) => [commit.sha, commit.ours]),
      [
        [sha.ours, null],
        [sha.theirs, null],
      ],
    );
    assert.deepEqual(lease.foreign(measured).map((commit) => commit.sha), [sha.ours, sha.theirs]);
  });

  test('a commit on record that this clone does not have tells nothing either', async () => {
    const local = await branch('amended-3', sha.base, async () => {
      await writeFiles(repo, { 'a.ts': 'export const a = 5;\n' });
      await commitAll(repo, 'fix(main): ours');
    });

    const measured = await measure({ head: sha.theirs, local, ours: '0123456789abcdef0123456789abcdef01234567' });

    assert.equal(measured.known, false);
    assert.deepEqual(lease.foreign(measured).map((commit) => commit.sha), [sha.ours, sha.theirs]);
  });

  // The way out when nothing is on record: a branch that holds the head
  // drops nothing, whoever pushed what.
  test('a branch that holds the head drops nothing, with or without a record', async () => {
    const local = await branch('ahead', sha.theirs, async () => {
      await writeFiles(repo, { 'd.ts': 'export const d = 1;\n' });
      await commitAll(repo, 'fix(main): on top');
    });

    const measured = await measure({ head: sha.theirs, local, ours: null });

    assert.deepEqual(measured.dropped, []);
    assert.deepEqual(lease.foreign(measured), []);
  });
});

describe('the lease', () => {
  // git's documented form for an explicit lease is <refname>:<expect>: the
  // remote ref must hold <expect>, whatever the remote-tracking ref says, and
  // the bare form leases on the tracking ref, which a fetch moves.
  test('names the ref the push updates, in full, and the commit it must still hold', () => {
    assert.equal(
      lease.leaseFlag('DESKTOP-4242/fix-thing', 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'),
      '--force-with-lease=refs/heads/DESKTOP-4242/fix-thing:a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    );
  });

  test('a head that is not a whole commit id is refused rather than leased on', () => {
    assert.throws(() => lease.leaseFlag('DESKTOP-4242/fix-thing', 'a1b2c3d'), /whole commit/);
    assert.throws(() => lease.leaseFlag('DESKTOP-4242/fix-thing', ''), /whole commit/);
  });

  describe('where the branch stands on the remote', () => {
    let fork;

    before(async () => {
      fork = await mkdtemp(join(tmpdir(), 'pdkit-lease-fork-'));
      await git(['init', '-q', '--bare', '-b', 'main', fork], fork);
      await git(['remote', 'add', 'fork', fork], repo);
      await git(['push', '-q', 'fork', `${sha.theirs}:refs/heads/DESKTOP-4242/fix-thing`, `${sha.ours}:refs/heads/other/DESKTOP-4242/fix-thing`], repo);
    });

    after(async () => {
      await git(['remote', 'remove', 'fork'], repo);
      await cleanup(fork);
    });

    test('is read from the remote itself, the ref named in full', async () => {
      assert.deepEqual(await lease.remoteHead({ cwd: repo, remote: 'fork', branch: 'DESKTOP-4242/fix-thing' }), { ok: true, head: sha.theirs });
    });

    test('a branch the remote does not have is no head, not an error', async () => {
      assert.deepEqual(await lease.remoteHead({ cwd: repo, remote: 'fork', branch: 'DESKTOP-4242/gone' }), { ok: true, head: null });
    });

    test('a remote that cannot be read is said, with what git said', async () => {
      const result = await lease.remoteHead({ cwd: repo, remote: 'nowhere', branch: 'DESKTOP-4242/fix-thing' });
      assert.equal(result.ok, false);
      assert.match(result.error, /nowhere/);
    });
  });
});
