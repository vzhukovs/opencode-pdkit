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

// Contract for lib/worktree.js.
//
// Two properties carry weight here and neither is about convenience:
//
//   removal must not lose commits — a worktree holding an unmerged branch takes
//   the branch with it, and nothing afterwards says it happened;
//
//   prepare must leave a tree that contains the base and nothing else, with the
//   single exception of node_modules. A standalone verification that passed
//   because of a leftover file from the previous slice is a false green, and
//   false greens are the only kind of failure this whole design cannot survive.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { cleanup, commitAll, git, initRepo, seedWorkspace, writeFiles } from './helpers/repo-fixture.js';
import { treeHasLanded } from '../lib/commands/support.js';
import { belongsTo, create, list, prepare, remove, rootFor, verifyName } from '../lib/worktree.js';
import { read as readJournal } from '../lib/journal.js';
import { markMerged, register as registerPr } from '../lib/pr.js';

let repo;
let home;
let trees;

/** package_manager: echo turns "install" into a command that exists everywhere. */
const CONFIG = {
  repo: { base_branch: 'main', package_manager: 'echo' },
  worktrees: { enabled: true, root: null, copy_files: ['.env', '.env.local'] },
  slicing: { verify: { worktree: 'reuse', install: 'on-lockfile-change' } },
};

/** @returns {object} the config with worktrees.root pointing beside the fixture */
function config() {
  return { ...CONFIG, worktrees: { ...CONFIG.worktrees, root: trees } };
}

before(async () => {
  repo = await initRepo('pdkit-worktree-');
  home = await initRepo('pdkit-worktree-home-');
  trees = join(repo, '..', `${basename(repo)}-trees`);

  await seedWorkspace(repo);
  await writeFiles(repo, { '.env': 'SECRET=1\n' });
  await writeFile(join(repo, '.gitignore'), '.env\nnode_modules/\n');
  await commitAll(repo, 'chore: seed');
});

after(async () => {
  await cleanup(repo, home, trees, `${trees}-by-another-name`);
});

describe('create', () => {
  test('makes a detached tree at the configured root and copies the extras', async () => {
    const result = await create({ repoRoot: repo, name: 'wt-basic', config: config(), home });

    assert.equal(result.ok, true);
    assert.equal(result.created, true);
    assert.equal(result.path, join(await rootFor({ repoRoot: repo, config: config() }), 'wt-basic'));
    assert.deepEqual(result.copied, ['.env']);

    await access(join(result.path, '.env'));
    assert.equal(await readFile(join(result.path, 'packages/main/src/exec.ts'), 'utf8'), await readFile(join(repo, 'packages/main/src/exec.ts'), 'utf8'));
  });

  // The tree the work actually happens in is the one that needs a branch, and
  // finding that out at preflight costs an amend: by then there are commits on a
  // detached HEAD and the gate is the next step. Found on a live run that way.
  test('starts on the branch it is given, and says so in the journal', async () => {
    const result = await create({
      repoRoot: repo,
      name: 'wt-on-branch',
      branch: 'DESKTOP-4680/short-description',
      issue: 4680,
      config: config(),
      home,
    });

    assert.equal(result.ok, true);

    assert.equal(await git(['rev-parse', '--abbrev-ref', 'HEAD'], result.path), 'DESKTOP-4680/short-description');

    const [entry] = (await readJournal({ issue: 4680 }, { home })).filter((line) => line.event === 'worktree-create');
    assert.match(entry.detail, /on DESKTOP-4680\/short-description/);
  });

  // Asked for a branch that is already there, check it out. `-b` creates, and
  // creating one twice is a fatal from git — which is what somebody rebasing
  // work already under review once got, having named the only branch the issue
  // had.
  test('a branch that already exists is checked out, not created again', async () => {
    await git(['branch', 'DESKTOP-4681/already-here', 'main'], repo);

    const result = await create({ repoRoot: repo, name: 'wt-existing', branch: 'DESKTOP-4681/already-here', issue: 4681, config: config(), home });

    assert.equal(result.ok, true, result.error);
    assert.equal(await git(['rev-parse', '--abbrev-ref', 'HEAD'], result.path), 'DESKTOP-4681/already-here');

    const [entry] = (await readJournal({ issue: 4681 }, { home })).filter((line) => line.event === 'worktree-create');
    assert.match(entry.detail, /on DESKTOP-4681\/already-here \(existing\)/, 'the journal says it was adopted, not cut');
  });

  // Detached stays available: looking around before naming the work is a
  // legitimate thing to want, so this reports rather than refuses. What changed
  // is that the journal says which it was.
  test('a tree with no branch is recorded as detached', async () => {
    await create({ repoRoot: repo, name: 'wt-detached', issue: 18779, config: config(), home });

    const [entry] = (await readJournal({ issue: 18779 }, { home })).filter((line) => line.event === 'worktree-create');
    assert.match(entry.detail, /\(detached\)/);
  });

  // Re-running a flow after fixing something is the normal case. A command that
  // only works once gets worked around rather than used.
  test('adopts a tree that is already there instead of failing', async () => {
    const again = await create({ repoRoot: repo, name: 'wt-basic', config: config(), home });

    assert.equal(again.ok, true);
    assert.equal(again.created, false);
  });

  // git reports trees with symlinks resolved and the configured root usually is
  // not. Comparing the strings makes an existing tree invisible, and the next
  // `worktree add` fails with "already exists" for a tree just declared absent.
  // Found by running the CLI, not by this suite — the fixtures resolve their
  // own paths, so both sides used to agree by accident.
  test('finds a tree again through a symlinked root', async () => {
    const real = await create({ repoRoot: repo, name: 'wt-symlink', config: config(), home });
    assert.equal(real.created, true);

    const link = `${trees}-by-another-name`;
    await rm(link, { recursive: true, force: true });
    await symlink(trees, link);

    const viaLink = await create({
      repoRoot: repo,
      name: 'wt-symlink',
      config: { ...CONFIG, worktrees: { ...CONFIG.worktrees, root: link } },
      home,
    });

    assert.equal(viaLink.ok, true, viaLink.error);
    assert.equal(viaLink.created, false, 'the same tree, reached by another name');
    await rm(link, { force: true });
  });

  test('reports git errors rather than swallowing them', async () => {
    const result = await create({ repoRoot: repo, name: 'wt-nonsense', ref: 'refs/heads/does-not-exist', config: config(), home });

    assert.equal(result.ok, false);
    assert.match(result.error, /does-not-exist/);
  });
});

describe('list', () => {
  test('reports the main tree first and marks it', async () => {
    const trees = await list(repo);

    assert.equal(trees[0].path, repo);
    assert.equal(trees[0].main, true);
    assert.equal(trees[0].branch, 'main');
  });

  test('a detached tree has no branch', async () => {
    const entry = (await list(repo)).find((tree) => tree.path.endsWith('wt-basic'));

    assert.ok(entry);
    assert.equal(entry.branch, null);
    assert.equal(entry.main, false);
    assert.match(entry.head, /^[0-9a-f]{40}$/);
  });
});

// The one rule `close --finish` and `reset --worktrees` remove trees by. Both
// promise to touch one issue, and `path.includes("DESKTOP-123")` is true of
// every tree of issue 1234: `close` matched that way, and took them.
describe('belongsTo: which trees are an issue\'s', () => {
  /** @param {string} path @param {string|null} [branch] */
  const tree = (path, branch = null) => ({ path, branch, head: null, main: false });

  test('a prefix of another issue number is not a match, under any of the names', () => {
    for (const name of ['DESKTOP-1234', 'verify-DESKTOP-1234', 'repro-DESKTOP-1234']) {
      assert.equal(belongsTo(tree(`/w/${name}`), 123), false, `${name} is not issue 123's`);
      assert.equal(belongsTo(tree(`/w/${name}`), 1234), true, `${name} is issue 1234's`);
    }
    assert.equal(belongsTo(tree('/w/scratch', 'DESKTOP-1234/fix'), 123), false);
  });

  test('the work tree and the detached verify and repro trees are matched by their names', () => {
    for (const name of ['DESKTOP-123', 'verify-DESKTOP-123', 'repro-DESKTOP-123']) {
      assert.equal(belongsTo(tree(`/w/${name}`), 123), true, `${name} is issue 123's`);
    }
  });

  test('a tree under any name is matched by the branch it holds', () => {
    assert.equal(belongsTo(tree('/w/scratch', 'DESKTOP-123/2-fix'), 123), true);
    assert.equal(belongsTo(tree('/w/scratch', 'DESKTOP-124/2-fix'), 123), false);
  });
});

describe('remove', () => {
  test('refuses while the tree holds a branch that has not landed', async () => {
    await create({ repoRoot: repo, name: 'wt-branch', branch: 'DESKTOP-1/work', config: config(), home });
    await writeFiles(join(trees, 'wt-branch'), { 'packages/ui/src/theme.ts': 'export const theme = "dark";\n' });
    await commitAll(join(trees, 'wt-branch'), 'feat(ui): dark');

    const refused = await remove({ repoRoot: repo, path: join(trees, 'wt-branch'), config: config(), home });

    assert.equal(refused.ok, false);
    assert.match(refused.error, /not an ancestor of main and has no merged pull request recorded/);
    // And it is still there: a refusal that removed the tree anyway would be
    // the worst of both.
    assert.ok((await list(repo)).some((tree) => tree.path.endsWith('wt-branch')));
  });

  // The other half of "landed", and the only one that works upstream: a
  // squash-merged branch is never an ancestor of the base, so ancestry can
  // never say yes about one. Once `close --finish` reported one merged pull
  // request and then kept the worktree it had just finished with.
  test('a branch whose pull request landed is removable without --force', async () => {
    await create({ repoRoot: repo, name: 'wt-landed', branch: 'DESKTOP-2/shipped', config: config(), home });
    await writeFiles(join(trees, 'wt-landed'), { 'packages/ui/src/shipped.ts': 'export const shipped = true;\n' });
    await commitAll(join(trees, 'wt-landed'), 'feat(ui): shipped');

    const removed = await remove({ repoRoot: repo, path: join(trees, 'wt-landed'), landed: true, issue: 2, config: config(), home });

    assert.equal(removed.ok, true, removed.error);
    assert.equal(removed.removed, true);
    assert.equal(
      (await list(repo)).some((tree) => tree.path.endsWith('wt-landed')),
      false,
    );
  });

  test('--force removes it, and says so in the journal', async () => {
    const forced = await remove({ repoRoot: repo, path: join(trees, 'wt-branch'), force: true, issue: 1, config: config(), home });

    assert.equal(forced.ok, true);
    assert.equal(forced.removed, true);
    assert.equal((await list(repo)).some((tree) => tree.path.endsWith('wt-branch')), false);

    const journal = await readFile(join(home, 'journal', `${new Date().toISOString().slice(0, 7)}.md`), 'utf8');
    assert.match(journal, /event:worktree-remove\s+wt-branch \(DESKTOP-1\/work\)/);
  });

  test('a merged branch goes without a fight', async () => {
    await create({ repoRoot: repo, name: 'wt-merged', branch: 'merged-already', config: config(), home });

    const result = await remove({ repoRoot: repo, path: join(trees, 'wt-merged'), config: config(), home });
    assert.equal(result.ok, true);
  });

  // Seen once on a live run, and the reason this needs an injected git: the
  // failure does not reproduce on demand. `git worktree remove` failed with
  // "failed to delete '<path>': Directory not empty" after it had already
  // deleted .git/worktrees/<name> — git removes the administrative directory
  // first — so 1.1 GB sat on disk, unregistered, invisible to `worktree list`
  // and therefore to the next `close`, while the command reported it as kept.
  // A second `rm -rf` by hand worked immediately; nothing explained the first.
  test('a removal git abandoned halfway is finished, not reported as kept', async () => {
    await create({ repoRoot: repo, name: 'wt-partial', branch: 'DESKTOP-3/partial', config: config(), home });
    const path = join(trees, 'wt-partial');

    const exec = async (file, args) => {
      assert.deepEqual(args.slice(0, 2), ['worktree', 'remove'], 'only the removal itself is stubbed');
      // What git did: the registration is gone, the tree is not, and it failed.
      await rm(join(repo, '.git', 'worktrees', 'wt-partial'), { recursive: true, force: true });
      throw Object.assign(new Error('git exited 128'), {
        stderr: `fatal: failed to delete '${path}': Directory not empty`,
      });
    };

    const result = await remove({ repoRoot: repo, path, landed: true, issue: 3, config: config(), home, exec });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.removed, true);
    assert.equal(result.leftover, true, 'git needed help, and that is a fact the caller reports differently');

    await assert.rejects(access(path), 'the directory git left behind is gone');
    assert.equal((await list(repo)).some((tree) => tree.path.endsWith('wt-partial')), false);

    // The decision to remove was taken and carried out. A journal that recorded
    // only the tidy half of that would be a record of what was intended.
    const entries = await readJournal({ issue: 3 }, { home });
    assert.match(entries.at(-1).detail, /wt-partial \(DESKTOP-3\/partial\) — git left the directory behind; deleted/);
  });

  // The other half, and the reason the check is `find` rather than a guess at
  // which errors mean what: a tree git still has registered was not removed,
  // and deleting its files here would be the removal the refusal just refused.
  test('a refusal that leaves the tree registered deletes nothing', async () => {
    await create({ repoRoot: repo, name: 'wt-refused', branch: 'DESKTOP-4/refused', config: config(), home });
    const path = join(trees, 'wt-refused');

    const exec = async () => {
      throw Object.assign(new Error('git exited 128'), { stderr: 'fatal: working tree is dirty, use --force to delete it' });
    };

    const result = await remove({ repoRoot: repo, path, landed: true, issue: 4, config: config(), home, exec });

    assert.equal(result.ok, false);
    assert.equal(result.unregistered, undefined, 'git still has it; nothing was unregistered');
    assert.match(result.error, /working tree is dirty/);

    await access(path);
    assert.ok((await list(repo)).some((tree) => tree.path.endsWith('wt-refused')));
  });

  // A refusal git gave no words to: it exited non-zero with nothing on either
  // stream. The answer still says why the tree was kept, so no caller prints
  // an empty reason after its dash, nor `undefined`.
  test('a refusal git said nothing about still carries a reason', async () => {
    await create({ repoRoot: repo, name: 'wt-silent', branch: 'DESKTOP-6/silent', config: config(), home });
    const path = join(trees, 'wt-silent');

    const exec = async () => {
      throw Object.assign(new Error('git exited 1'), { stdout: '', stderr: '' });
    };

    const result = await remove({ repoRoot: repo, path, landed: true, issue: 6, config: config(), home, exec });

    assert.deepEqual(result, { ok: false, path, error: 'git worktree remove failed, and said nothing about why' });
    await access(path);
  });

  // Not an error, and not a removal either: the answer names the path, so a
  // caller that listed the tree can say what happened to it.
  test('removing what is not there is not an error', async () => {
    const result = await remove({ repoRoot: repo, path: join(trees, 'wt-never-existed'), config: config(), home });

    assert.equal(result.ok, true);
    assert.equal(result.removed, false);
    assert.equal(result.path, join(trees, 'wt-never-existed'));
  });

  // A tree is the path git has it registered at, not its folder name. Removed
  // by its name in the worktrees root, a tree listed elsewhere took the one in
  // the root that shared its name. And removal never reached a tree outside the
  // root, which is still so: it is kept, and the answer says why.
  test('takes the tree at the path it is given and no other of its name, and keeps one outside the root', async () => {
    const elsewhere = `${trees}-elsewhere`;
    const inside = join(trees, 'wt-same-name');
    const outside = join(elsewhere, 'wt-same-name');
    await git(['worktree', 'add', '-q', '--detach', inside, 'main'], repo);
    await git(['worktree', 'add', '-q', '--detach', outside, 'main'], repo);
    const registered = async () => (await list(repo)).map((tree) => tree.path).filter((path) => basename(path) === 'wt-same-name').sort();

    try {
      const kept = await remove({ repoRoot: repo, path: outside, config: config(), home });
      assert.deepEqual(kept, { ok: false, path: outside, error: `wt-same-name stands outside the worktrees root, ${trees}, the only place a removal reaches` });
      assert.deepEqual(await registered(), [inside, outside].sort(), 'neither tree went');

      const removed = await remove({ repoRoot: repo, path: inside, config: config(), home });
      assert.deepEqual(removed, { ok: true, removed: true, path: inside });
      assert.deepEqual(await registered(), [outside], 'the tree outside the root is still there');
      await access(outside);
    } finally {
      await git(['worktree', 'remove', '--force', outside], repo).catch(() => {});
      await cleanup(elsewhere);
    }
  });

  // Git does not register two trees at one directory, but a gitdir file edited
  // by hand, or a symlink moved under a registered path, leaves two entries
  // that resolve to one. Taking the first would be a guess at which was meant.
  test('two registrations that resolve to one path are refused, not chosen between', async () => {
    const target = join(trees, 'wt-twice');
    const other = join(trees, 'wt-twice-other');
    const alias = `${trees}-alias`;
    await git(['worktree', 'add', '-q', '--detach', target, 'main'], repo);
    await git(['worktree', 'add', '-q', '--detach', other, 'main'], repo);
    await symlink(trees, alias, 'junction');
    // The second registration made to name the first tree, through the alias.
    // Written as git writes it, `/` between the parts on Windows too: git
    // strips the `/.git` a gitdir ends with, and a `\.git` it keeps, which
    // made the registration name the tree's .git rather than the tree.
    const gitdir = join(repo, '.git', 'worktrees', 'wt-twice-other', 'gitdir');
    const was = await readFile(gitdir, 'utf8');
    await writeFile(gitdir, `${join(alias, 'wt-twice', '.git').split(sep).join('/')}\n`);
    const entries = async () => (await list(repo)).map((tree) => tree.path).filter((path) => basename(path) === 'wt-twice').sort();

    try {
      assert.deepEqual(await entries(), [target, join(alias, 'wt-twice')].sort(), 'the fixture: two entries, one directory');

      const result = await remove({ repoRoot: repo, path: target, config: config(), home });

      assert.equal(result.ok, false);
      assert.equal(result.removed, undefined);
      assert.match(result.error, /^git has 2 trees registered at .*wt-twice \(.*\), and which one to remove is not a thing to guess$/);
      await access(target);
      assert.deepEqual(await entries(), [target, join(alias, 'wt-twice')].sort(), 'both entries are still there');
    } finally {
      await writeFile(gitdir, was);
      await rm(alias, { force: true });
      await git(['worktree', 'remove', '--force', target], repo).catch(() => {});
      await git(['worktree', 'remove', '--force', other], repo).catch(() => {});
    }
  });
});

// `pdkit worktree remove` is the caller that has only a name, and a name is a
// place in the worktrees root: the tree registered there goes, and a tree
// elsewhere that shares the name is not reached, nor is a name that leads out
// of the root.
describe('pdkit worktree remove: a name is a place in the worktrees root', () => {
  const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');

  /** @param {string} cwd @param {...string} args */
  const pdkit = async (cwd, ...args) => {
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });
      return { code: 0, stdout, stderr };
    } catch (error) {
      return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
    }
  };

  test('removes the tree at its name in the root and no other of that name', async () => {
    const fork = await initRepo('pdkit-worktree-cli-');
    const root = join(dirname(fork), `${basename(fork)}-trees`);
    const elsewhere = join(dirname(fork), `${basename(fork)}-elsewhere`);
    try {
      await writeFiles(fork, { 'README.md': 'a fixture\n', '.gitignore': '.pdkit.yaml\n' });
      await commitAll(fork, 'chore: seed');
      await writeFile(join(fork, '.pdkit.yaml'), `worktrees:\n  root: ${root}\n`);
      await git(['worktree', 'add', '-q', '--detach', join(root, 'wt-cli'), 'main'], fork);
      await git(['worktree', 'add', '-q', '--detach', join(elsewhere, 'wt-cli'), 'main'], fork);
      const left = async () => (await list(fork)).filter((tree) => !tree.main).map((tree) => tree.path).sort();

      assert.deepEqual(await pdkit(fork, 'worktree', 'remove', '--name', 'wt-cli', '--repo', fork), { code: 0, stdout: 'wt-cli removed\n', stderr: '' });
      assert.deepEqual(await left(), [join(elsewhere, 'wt-cli')]);

      assert.deepEqual(await pdkit(fork, 'worktree', 'remove', '--name', 'wt-cli', '--repo', fork), { code: 0, stdout: 'wt-cli was not there\n', stderr: '' });

      const out = await pdkit(fork, 'worktree', 'remove', '--name', join('..', basename(elsewhere), 'wt-cli'), '--repo', fork);
      assert.equal(out.code, 1);
      assert.equal(out.stderr, `pdkit worktree remove: wt-cli stands outside the worktrees root, ${root}, the only place a removal reaches\n`);
      assert.deepEqual(await left(), [join(elsewhere, 'wt-cli')], 'the tree outside the root is still there');
    } finally {
      await cleanup(fork, root, elsewhere);
    }
  });
});

// `close --finish` and `pdkit worktree remove` pass `remove` whether the
// tree's branch landed, read from prs.json for the tree at the path they
// remove. It was read for the tree at the name's place in the root, by string:
// a tree listed elsewhere had another tree's branch read for it, and a root
// reached through a symlink matched no tree at all.
describe('treeHasLanded: read for the tree at the path a removal is given', () => {
  test('the branch of the tree at that path, by real path, and of no other', async () => {
    await create({ repoRoot: repo, name: 'wt-squashed', branch: 'DESKTOP-5/squashed', config: config(), home });
    await registerPr({ issue: 5, number: 905, branch: 'DESKTOP-5/squashed', home });
    await markMerged({ issue: 5, number: 905, home });

    const alias = `${trees}-landed-alias`;
    await symlink(trees, alias, 'junction');
    try {
      assert.equal(await treeHasLanded(repo, join(trees, 'wt-squashed'), 5, home), true);
      assert.equal(await treeHasLanded(repo, join(alias, 'wt-squashed'), 5, home), true, 'the same tree, reached through a symlink');
      assert.equal(await treeHasLanded(repo, join(`${trees}-elsewhere`, 'wt-squashed'), 5, home), false, 'nothing is registered there');
      assert.equal(await treeHasLanded(repo, join(trees, 'wt-squashed'), 6, home), false, 'another issue has no such pull request');
    } finally {
      await rm(alias, { force: true });
    }
  });
});

describe('prepare', () => {
  const name = verifyName(4242);
  let path;

  test('creates the tree at the base and installs once', async () => {
    const result = await prepare({ repoRoot: repo, name, base: 'main', issue: 4242, config: config(), home });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.installed, true);
    path = result.path;

    assert.match(await readFile(join(path, 'node_modules/.pdkit-install'), 'utf8'), /^pnpm-lock\.yaml:19:lockfileVersion: 1\n$/);
  });

  test('the second run installs nothing, because the lockfile did not move', async () => {
    const result = await prepare({ repoRoot: repo, name, base: 'main', issue: 4242, config: config(), home });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.installed, false);
  });

  // The whole reason the tree is reused rather than recreated.
  test('resets and cleans, and node_modules survives it', async () => {
    await mkdir(join(path, 'node_modules', 'left-alone'), { recursive: true });
    await writeFile(join(path, 'node_modules', 'left-alone', 'index.js'), 'module.exports = 1;\n');
    // Two kinds of debris the previous slice could leave: a tracked file edited
    // and an untracked file no commit contains.
    await writeFile(join(path, 'packages/ui/src/theme.ts'), 'export const theme = "leftover";\n');
    await writeFile(join(path, 'packages/ui/src/stray.ts'), 'export const stray = true;\n');

    const result = await prepare({ repoRoot: repo, name, base: 'main', config: config(), home });
    assert.equal(result.ok, true, result.error);

    assert.equal(
      await readFile(join(path, 'packages/ui/src/theme.ts'), 'utf8'),
      '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "light";\n',
    );
    await assert.rejects(access(join(path, 'packages/ui/src/stray.ts')));
    assert.equal(await readFile(join(path, 'node_modules/left-alone/index.js'), 'utf8'), 'module.exports = 1;\n');
  });

  // What a standalone verify leaves: the slice applied with `--index` on top of
  // main. The next verify of the materialized branch checks that branch out, and
  // once review has moved it the staged file no longer matches — a checkout
  // ahead of the reset refused to switch and the verify went red on debris.
  test('staged debris does not block a base that changes the same file', async () => {
    await git(['checkout', '-q', '-b', 'DESKTOP-4242/1-moved', 'main'], repo);
    await writeFile(join(repo, 'packages/ui/src/theme.ts'), '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "dark";\n');
    await commitAll(repo, 'refactor(ui): move the theme');
    await git(['checkout', '-q', 'main'], repo);

    await writeFile(join(path, 'packages/ui/src/theme.ts'), 'export const theme = "staged";\n');
    await git(['add', 'packages/ui/src/theme.ts'], path);

    const result = await prepare({ repoRoot: repo, name, base: 'DESKTOP-4242/1-moved', config: config(), home });
    assert.equal(result.ok, true, result.error);

    assert.equal(
      await readFile(join(path, 'packages/ui/src/theme.ts'), 'utf8'),
      '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "dark";\n',
    );
    assert.equal(await git(['status', '--porcelain', '--untracked-files=no'], path), '');
  });

  test('the extras clean took away are copied back', async () => {
    await access(join(path, '.env'));
  });

  test('a moved lockfile installs again', async () => {
    await writeFile(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 2\nchanged: true\n');
    await commitAll(repo, 'chore: bump the lockfile');

    const result = await prepare({ repoRoot: repo, name, base: 'main', config: config(), home });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.installed, true);
  });

  test('install: never skips it whatever the lockfile says', async () => {
    await writeFile(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 3\n');
    await commitAll(repo, 'chore: bump again');

    const never = { ...config(), slicing: { verify: { install: 'never' } } };
    const result = await prepare({ repoRoot: repo, name, base: 'main', config: never, home });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.installed, false);
  });

  // The build a fresh tree needs before anything in it can be checked. Runs
  // after every clean rather than after every install: the output is untracked,
  // so `clean -fdx` takes it each time.
  test('prepare scripts run, and only the ones the repository defines', async () => {
    const withPrepare = {
      ...config(),
      repo: { base_branch: 'main', package_manager: 'npm' },
      slicing: { verify: { install: 'never', prepare: ['build:marker', 'build:does-not-exist'] } },
    };

    const result = await prepare({ repoRoot: repo, name, base: 'main', config: withPrepare, home });

    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.prepared, ['build:marker']);
    assert.equal(await readFile(join(path, 'built-marker.txt'), 'utf8'), 'built\n');
  });

  test('a prepare script that fails stops the tree from being used', async () => {
    const broken = {
      ...config(),
      repo: { base_branch: 'main', package_manager: 'npm' },
      slicing: { verify: { install: 'never', prepare: ['build:broken'] } },
    };

    const result = await prepare({ repoRoot: repo, name, base: 'main', config: broken, home });

    assert.equal(result.ok, false);
    assert.match(result.error, /cannot verify anything in this state/);
  });

  test('a failing install is reported, not passed over', async () => {
    const broken = {
      ...config(),
      repo: { base_branch: 'main', package_manager: 'exit 7 #' },
      slicing: { verify: { install: 'always' } },
    };

    const result = await prepare({ repoRoot: repo, name, base: 'main', config: broken, home });

    assert.equal(result.ok, false);
    assert.match(result.error, /exit 7/);
  });
});
