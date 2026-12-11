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

// Contract for preflight's `e2e-stability` on a slice that ships the codified
// spec: a series of the e2e stands for the slice only on a tree that holds the
// slice's files — its own and those of the slices it stands on — exactly as
// the slice's branch has them.
//
// After the cut the branch is the slice. A fix in a round of review lands on
// it, and the working branch the slices were cut from stays where the cut left
// it. The check compared the spec's digest on disk and nothing else, so a
// series run before the fix went on satisfying it, about code the pull request
// no longer carried, and a series run on the working branch's tree could never
// be told from one run on the slice's.
//
// What is defended here: the series the validation ran before the cut stands
// for a slice cut cleanly from its tree, with no run made again; a fix on the
// branch, its own or one below it in a stack, asks for the series again, on
// the branch; a squash keeps the files and asks for nothing; a slice that
// ships no spec is held to nothing new; and a run that names no tree stands
// for none.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { emits } from './helpers/commands.js';
import { cleanup, commitAll, git, initRepo, packageMap, seedWorkspace, writeFiles } from './helpers/repo-fixture.js';
import { loadChecks, prepare, run } from '../lib/preflight/index.js';
import * as slice from '../lib/slice.js';
import * as state from '../lib/state.js';
import * as validation from '../lib/validation.js';

const EXEC = 'packages/main/src/exec.ts';
const THEME = 'packages/ui/src/theme.ts';
const SPEC = 'tests/playwright/src/specs/theme.spec.ts';

const CHANGE = {
  [EXEC]: '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme; }\n',
  [THEME]: '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "dark";\n',
  [SPEC]: '// SPDX-License-Identifier: Apache-2.0\ntest("the dark theme", async () => {});\n',
};
const FIXED = '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme.trim(); }\n';

const CONFIG = {
  repo: { base_branch: 'main', package_manager: 'npm' },
  branches: { single: 'DESKTOP-{issue}/{slug}', sliced: 'DESKTOP-{issue}/{index}-{slug}' },
  slicing: { strategy: 'prefer-independent', max_files_per_slice: 12, layer_order: ['main', 'ui', 'tests'], verify: { worktree: 'reuse', install: 'never' } },
  worktrees: { root: null, copy_files: [] },
  // The spec's run is a command that passes; the series is what is measured.
  preflight: { scripts: { e2e_spec: `${emits('1 passed\n')} {spec}` } },
};

let repo;
let home;

before(async () => {
  repo = await initRepo('pdkit-e2e-series-');
  home = await initRepo('pdkit-e2e-series-home-');
  await seedWorkspace(repo);
  await commitAll(repo, 'chore: seed');
});

after(async () => {
  await cleanup(repo, home);
});

/** @param {number} issue */
const working = (issue) => `DESKTOP-${issue}/work`;

/** @param {string} sha */
const short = (sha) => sha.slice(0, 8);

/** A path as a regular expression matches it. */
const pattern = (path) => path.replaceAll('/', '\\/').replaceAll('.', '\\.');

/**
 * An issue whose change set — a main file, a ui file and the e2e spec — is on
 * its working branch, cut as `slices` and approved, with the spec codified and
 * the tree on the working branch.
 *
 * The base moves on after the working branch forks, as upstream does between
 * a validation and the cut: a slice cut onto it is a tree of its own, with
 * the slice's files as the working branch has them.
 *
 * @param {number} issue
 * @param {Array<object>} slices
 */
async function shippedIssue(issue, slices) {
  await git(['checkout', '-q', '-B', working(issue), 'main'], repo);
  await writeFiles(repo, CHANGE);
  await commitAll(repo, 'feat: the whole change set');
  await git(['checkout', '-q', 'main'], repo);
  await writeFiles(repo, { [`docs/upstream-${issue}.md`]: 'meanwhile, upstream\n' });
  await commitAll(repo, 'docs: something upstream landed');
  await git(['checkout', '-q', working(issue)], repo);

  const adopted = await state.adopt(issue, { state: 'slices-approved', reason: 'a fixture', home });
  assert.equal(adopted.ok, true, adopted.error);

  const facts = await slice.facts({ issue, repoRoot: repo, home, config: CONFIG, packageMap: packageMap(repo), ref: working(issue) });
  const set = await slice.set({ issue, config: CONFIG, home, facts, proposal: { strategy: 'prefer-independent', slices } });
  assert.equal(set.ok, true, JSON.stringify(set.problems));

  const codified = await validation.codify({ issue, home, repoRoot: repo, spec: SPEC });
  assert.equal(codified.ok, true, codified.error);
}

/**
 * `pdkit e2e stability` where the tree stands, each run kept with the commit
 * and the tree it ran on, as the command reads them; none, with `untreed`, as
 * a run recorded before runs kept their tree.
 *
 * @param {number} issue
 * @param {{runs?: number, untreed?: boolean}} [options]
 * @returns {Promise<string>} the tree the series ran on
 */
async function series(issue, options = {}) {
  const head = await git(['rev-parse', 'HEAD'], repo);
  const tree = await git(['rev-parse', 'HEAD^{tree}'], repo);
  const standing = options.untreed ? {} : { head, tree };
  const ran = await validation.stability({ issue, home, repoRoot: repo, runs: options.runs ?? 3, config: CONFIG, ...standing });
  assert.equal(ran.ok, true, ran.error);
  return tree;
}

/**
 * @param {number} issue
 * @param {number} index
 * @param {string} subject
 */
async function materialize(issue, index, subject) {
  const made = await slice.materialize({ issue, index, repoRoot: repo, subject, home, config: CONFIG });
  assert.equal(made.ok, true, made.error);
}

/**
 * `e2e-stability` alone, as `pdkit preflight <n> --slice <i>` runs it.
 *
 * @param {number} issue
 * @param {number} index
 */
async function check(issue, index) {
  const context = await prepare({ issue, slice: index, repoRoot: repo, home });
  assert.equal(context.problem, null, String(context.problem));
  return (await run(context, await loadChecks(['e2e-stability']))).results[0];
}

/** @param {number} issue */
async function runsOnRecord(issue) {
  return (await validation.read(issue, { home }))?.e2e.runs.length ?? 0;
}

describe('one slice, cut from the tree the validation ran its series on', () => {
  const ISSUE = 4701;
  const BRANCH = `DESKTOP-${ISSUE}/1-dark-theme`;
  let validated = '';

  before(async () => {
    await shippedIssue(ISSUE, [{ slug: 'dark-theme', title: 'a dark theme', files: [EXEC, THEME, SPEC] }]);
    validated = await series(ISSUE);
    await materialize(ISSUE, 1, 'feat(ui): a dark theme');
  });

  // The review moved before the validation so that the application is not
  // driven twice: the cut adds no run of its own.
  test('the first push passes on the series of the validated tree, with no run made again', async () => {
    const runs = await runsOnRecord(ISSUE);
    assert.notEqual(await git(['rev-parse', `${BRANCH}^{tree}`], repo), validated, 'the slice branch is a tree of its own');

    const result = await check(ISSUE, 1);

    assert.equal(result.status, 'pass', result.summary);
    assert.match(result.summary, new RegExp(`^${pattern(SPEC)} passed 3 times in a row on tree ${short(validated)}, which has the 3 file\\(s\\) ${BRANCH} ships as the branch has them$`));
    assert.equal(await runsOnRecord(ISSUE), runs);
  });

  test('a fix on the branch fails it, naming the file, until the series runs on the branch', async () => {
    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme, as the reviewer asked');

    const refused = await check(ISSUE, 1);

    assert.equal(refused.status, 'fail');
    assert.equal(refused.blocking, true);
    assert.match(refused.summary, new RegExp(`no series of ${pattern(SPEC)} ran on the code ${BRANCH} ships: the latest, 3 green in a row on tree ${short(validated)}, differs in ${pattern(EXEC)}$`));
    assert.equal(refused.remedy, `on ${BRANCH}, from the issue's tree: pdkit validate run --issue ${ISSUE}, then pdkit e2e stability --issue ${ISSUE}`);

    const fixed = await series(ISSUE);
    const result = await check(ISSUE, 1);

    assert.equal(result.status, 'pass', result.summary);
    assert.match(result.summary, new RegExp(`passed 3 times in a row on tree ${short(fixed)}, `));
  });

  test('a squash keeps the files, and the series on them still stands', async () => {
    const before = await git(['rev-parse', 'HEAD'], repo);
    const tree = await git(['rev-parse', 'HEAD^{tree}'], repo);
    await git(['reset', '-q', '--soft', await git(['merge-base', 'HEAD', 'main'], repo)], repo);
    await git(['commit', '-q', '-m', 'feat(ui): a dark theme'], repo);
    assert.notEqual(await git(['rev-parse', 'HEAD'], repo), before);

    const result = await check(ISSUE, 1);

    assert.equal(result.status, 'pass', result.summary);
    assert.match(result.summary, new RegExp(`passed 3 times in a row on tree ${short(tree)}, `));
  });

  // The spec is one of the slice's files, which is what made the digest of the
  // spec on disk a comparison of its own no longer needed.
  test('the spec edited on the branch is a file that differs, until the series runs on it', async () => {
    await writeFiles(repo, { [SPEC]: `${CHANGE[SPEC]}test("the light theme too", async () => {});\n` });
    await commitAll(repo, 'test(e2e): the light theme too');

    const refused = await check(ISSUE, 1);
    assert.equal(refused.status, 'fail');
    assert.match(refused.summary, new RegExp(`differs in ${pattern(SPEC)}$`));

    await series(ISSUE);
    assert.equal((await check(ISSUE, 1)).status, 'pass');
  });

  test('a series on the files, short of the runs wanted, says how many', async () => {
    await writeFiles(repo, { [THEME]: '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "darker";\n' });
    await commitAll(repo, 'fix(ui): a darker theme');
    const tree = await series(ISSUE, { runs: 2 });

    const result = await check(ISSUE, 1);

    assert.equal(result.status, 'fail');
    assert.match(result.summary, new RegExp(`^2 of 3 green in a row on tree ${short(tree)}, which has the 3 file\\(s\\) ${BRANCH} ships as the branch has them$`));
  });
});

// A stacked branch carries the slices below it, and the spec on it drives
// them too: a fix below, cascaded up, changes the code the spec ran on.
describe('stacked slices: the spec on the slice above, run on the code below it too', () => {
  const ISSUE = 4702;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-dark-theme`;
  let validated = '';

  before(async () => {
    await shippedIssue(ISSUE, [
      { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
      { slug: 'dark-theme', title: 'a dark theme', files: [THEME, SPEC], baseSlice: 1 },
    ]);
    validated = await series(ISSUE);
    await materialize(ISSUE, 1, 'feat(main): exec takes a theme');
    await materialize(ISSUE, 2, 'feat(ui): a dark theme');
  });

  test('the slice above passes on the validated tree, holding the files of the slice below as well', async () => {
    const result = await check(ISSUE, 2);

    assert.equal(result.status, 'pass', result.summary);
    assert.match(result.summary, new RegExp(`passed 3 times in a row on tree ${short(validated)}, which has the 3 file\\(s\\) ${UPPER} ships as the branch has them$`));
  });

  test('a fix on the slice below, cascaded up, fails the slice above until the series runs on it; the slice below ships no spec', async () => {
    await git(['checkout', '-q', LOWER], repo);
    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme');
    await git(['checkout', '-q', UPPER], repo);
    await git(['rebase', '-q', LOWER], repo);

    const below = await check(ISSUE, 1);
    assert.equal(below.status, 'pass');
    assert.equal(below.summary, 'no e2e test in this diff');

    const refused = await check(ISSUE, 2);
    assert.equal(refused.status, 'fail');
    assert.match(refused.summary, new RegExp(`no series of ${pattern(SPEC)} ran on the code ${UPPER} ships: the latest, 3 green in a row on tree ${short(validated)}, differs in ${pattern(EXEC)}$`));

    const fixed = await series(ISSUE);
    const result = await check(ISSUE, 2);
    assert.equal(result.status, 'pass', result.summary);
    assert.match(result.summary, new RegExp(`on tree ${short(fixed)}, `));
  });
});

// Independent slices: the slice without the spec is held to nothing new, and
// a fix to it asks the slice that ships the spec for nothing either — its
// branch does not hold that code, and the spec on it does not drive it.
describe('a slice that ships no spec', () => {
  const ISSUE = 4703;
  const MAIN = `DESKTOP-${ISSUE}/1-main-exec`;

  before(async () => {
    await shippedIssue(ISSUE, [
      { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
      { slug: 'dark-theme', title: 'a dark theme', files: [THEME, SPEC] },
    ]);
    await series(ISSUE);
    await materialize(ISSUE, 1, 'feat(main): exec takes a theme');
    await materialize(ISSUE, 2, 'feat(ui): a dark theme');
  });

  test('passes as before, a fix on it included, and asks the slice with the spec for no run', async () => {
    await git(['checkout', '-q', MAIN], repo);
    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme');
    const runs = await runsOnRecord(ISSUE);

    const own = await check(ISSUE, 1);
    assert.equal(own.status, 'pass');
    assert.equal(own.summary, 'no e2e test in this diff');

    assert.equal((await check(ISSUE, 2)).status, 'pass');
    assert.equal(await runsOnRecord(ISSUE), runs);
  });
});

// Runs recorded before runs kept their tree say nothing about which code they
// ran on, and an issue in progress has such runs.
describe('runs that name no tree', () => {
  const ISSUE = 4704;
  const BRANCH = `DESKTOP-${ISSUE}/1-dark-theme`;

  before(async () => {
    await shippedIssue(ISSUE, [{ slug: 'dark-theme', title: 'a dark theme', files: [EXEC, THEME, SPEC] }]);
    await series(ISSUE, { untreed: true });
    await materialize(ISSUE, 1, 'feat(ui): a dark theme');
  });

  test('stand for no tree: the check fails, and counts them', async () => {
    const result = await check(ISSUE, 1);

    assert.equal(result.status, 'fail');
    assert.equal(result.summary, `the 3 run(s) of ${SPEC} on record name no tree, so none stands for the code on ${BRANCH}`);
    assert.equal(result.remedy, `on ${BRANCH}, from the issue's tree: pdkit validate run --issue ${ISSUE}, then pdkit e2e stability --issue ${ISSUE}`);
  });

  test('and do not lengthen a series on a tree beside them', async () => {
    const tree = await series(ISSUE, { runs: 1 });

    const short1 = await check(ISSUE, 1);
    assert.equal(short1.status, 'fail');
    assert.match(short1.summary, new RegExp(`^1 of 3 green in a row on tree ${short(tree)}, `));

    await series(ISSUE, { runs: 2 });
    assert.equal((await check(ISSUE, 1)).status, 'pass');
  });
});

describe('no slice graph: the branch is the whole change', () => {
  const ISSUE = 4705;
  const BRANCH = `DESKTOP-${ISSUE}/fix`;

  before(async () => {
    await git(['checkout', '-q', '-B', BRANCH, 'main'], repo);
    await writeFiles(repo, CHANGE);
    await commitAll(repo, 'fix(ui): a dark theme');
    const adopted = await state.adopt(ISSUE, { state: 'quickfix', route: 'quickfix', reason: 'a fixture', home });
    assert.equal(adopted.ok, true, adopted.error);
    assert.equal((await validation.codify({ issue: ISSUE, home, repoRoot: repo, spec: SPEC })).ok, true);
  });

  test('the series stands on a tree that holds every file of the diff as the branch does', async () => {
    const tree = await series(ISSUE);
    const context = await prepare({ issue: ISSUE, repoRoot: repo, home });

    const result = (await run(context, await loadChecks(['e2e-stability']))).results[0];

    assert.equal(result.status, 'pass', result.summary);
    assert.match(result.summary, new RegExp(`on tree ${short(tree)}, which has the 3 file\\(s\\) ${BRANCH} ships as the branch has them$`));

    await writeFiles(repo, { [THEME]: '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "darker";\n' });
    await commitAll(repo, 'fix(ui): darker');
    const moved = (await run(await prepare({ issue: ISSUE, repoRoot: repo, home }), await loadChecks(['e2e-stability']))).results[0];
    assert.equal(moved.status, 'fail');
    assert.match(moved.summary, new RegExp(`differs in ${pattern(THEME)}$`));
  });
});
