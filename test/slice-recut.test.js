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

// Contract for `pdkit slice re-cut`: the graph on record cut again from the
// slice branches, where a review fix lands after the cut.
//
// By hand it was the stored graph written to a file, its files edited, and
// `slice set --from` it with the slice's branch as the source; with several
// slices, every changed file brought into the working branch first. What is
// defended here: the one command keeps what the person approved — the slices,
// their order, the pull request each carries, the deviation from the plan, a
// joined slice's commits — and takes the content from where the fixes are;
// what reads the graph agrees with the branches afterwards; the rebuild after
// it is a reshape where the branch stands; and it refuses, naming the file,
// what would change the cut, and the states where a re-cut would be wrong,
// with nothing moved.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed } from './helpers/audit-review.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { cleanup, commitAll, git, initRepo, packageMap, seedWorkspace, writeFiles, writeTask } from './helpers/repo-fixture.js';
import { validationFinished } from './helpers/validation-record.js';
import { issueDir } from '../lib/config.js';
import * as journal from '../lib/journal.js';
import * as pr from '../lib/pr.js';
import * as slice from '../lib/slice.js';
import * as state from '../lib/state.js';
import * as threads from '../lib/threads.js';

const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');

const EXEC = 'packages/main/src/exec.ts';
const THEME = 'packages/ui/src/theme.ts';
const MAIN_SPEC = 'packages/main/src/exec.spec.ts';
const UI_SPEC = 'packages/ui/src/theme.spec.ts';
const E2E = 'tests/playwright/theme.spec.ts';
const LONG = 'packages/main/src/long.ts';

const CUT = {
  [EXEC]: '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme; }\n',
  [THEME]: '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "dark";\n',
};
const FIXED = '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme.trim(); }\n';
const DARKER = '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "darker";\n';
const SPEC = '// SPDX-License-Identifier: Apache-2.0\n// the case the reviewer asked for\n';

const CONFIG = {
  repo: { base_branch: 'main', package_manager: 'npm' },
  branches: { single: 'DESKTOP-{issue}/{slug}', sliced: 'DESKTOP-{issue}/{index}-{slug}' },
  slicing: { strategy: 'prefer-independent', max_files_per_slice: 12, layer_order: ['main', 'ui', 'tests'], verify: { worktree: 'reuse', install: 'never' } },
  worktrees: { root: null, copy_files: [] },
};

let repo;
let home;
let trees;
const config = () => ({ ...CONFIG, worktrees: { ...CONFIG.worktrees, root: trees } });

before(async () => {
  repo = await initRepo('pdkit-recut-');
  home = await initRepo('pdkit-recut-home-');
  trees = join(repo, '..', `${basename(repo)}-trees`);

  await seedWorkspace(repo);
  await commitAll(repo, 'chore: seed');
});

after(async () => {
  await cleanup(repo, home, trees);
});

/** @param {number} issue */
const working = (issue) => `DESKTOP-${issue}/work`;

/**
 * An issue whose change set is on its working branch, cut as `slices` and
 * approved, with the tree on the working branch.
 *
 * @param {number} issue
 * @param {{slices: Array<object>, hypothesis?: number, whyDeviates?: string, files?: Record<string, string>}} cut
 */
async function approvedIssue(issue, cut) {
  await git(['checkout', '-B', working(issue), 'main'], repo);
  await writeFiles(repo, cut.files ?? CUT);
  await commitAll(repo, 'feat: the whole change set');

  await approvablePlan(issue, { home, slices: cut.hypothesis ?? 1 });
  await writeTask({ home, issue, id: 'T1', satisfies: ['R1'], owns: [] });
  await auditReviewed(issue, { home });
  await validationFinished(issue, { home });
  for (const to of ['triaged', 'planned', 'plan-approved', 'implemented', 'validated', 'audited']) {
    const moved = await state.transition(issue, to, { home });
    assert.equal(moved.ok, true, moved.error);
  }

  const set = await slice.set({
    issue,
    config: config(),
    home,
    facts: await slice.facts({ issue, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), ref: working(issue) }),
    proposal: { strategy: 'prefer-independent', whyDeviates: cut.whyDeviates, slices: cut.slices },
  });
  assert.equal(set.ok, true, JSON.stringify(set.problems));

  await state.transition(issue, 'sliced', { home });
  const approved = await state.transition(issue, 'slices-approved', { home, approvedBy: 'the owner' });
  assert.equal(approved.ok, true, approved.error);
}

/**
 * Each slice cut into its branch, its pull request open, the issue in
 * `pr-open`, and the tree on the last branch cut.
 *
 * @param {number} issue
 * @param {Array<{index: number, subject?: string, pr: number}>} slices
 */
async function published(issue, slices) {
  for (const entry of slices) {
    const made = await slice.materialize({ issue, index: entry.index, repoRoot: repo, subject: entry.subject, home, config: config() });
    assert.equal(made.ok, true, made.error);
    await pr.register({ issue, number: entry.pr, slice: entry.index, branch: made.branch, base: 'main', home });
  }
  await preflightGreen(issue, { home });
  for (const to of ['preflight-green', 'pr-open']) {
    const moved = await state.transition(issue, to, { home });
    assert.equal(moved.ok, true, moved.error);
  }
}

/**
 * The slices whose pull requests merged or closed, as the command reads them
 * from prs.json and hands them over.
 *
 * @param {number} issue
 */
async function settledOf(issue) {
  return pr.settledSlices(await pr.read(issue, { home }), await slice.read(issue, { home }));
}

/**
 * @param {number} issue
 * @param {object} [extra]
 */
async function recut(issue, extra = {}) {
  return slice.recut({ issue, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), settled: await settledOf(issue), ...extra });
}

/**
 * A file long enough that upstream can change one line of it and a slice
 * another, each applying over the other.
 *
 * @param {Record<number, string>} [changes]  line number → its text
 */
const lines = (changes = {}) =>
  `${['// SPDX-License-Identifier: Apache-2.0', ...Array.from({ length: 20 }, (_, i) => changes[i + 1] ?? `export const line${i + 1} = ${i + 1};`)].join('\n')}\n`;

/** @param {number} issue */
const graphOnDisk = (issue) => readFile(join(issueDir(home, issue), 'slices.json'), 'utf8');

/**
 * Everything a refused re-cut leaves as it was: the graph, where each branch
 * points, and the state.
 *
 * @param {number} issue
 * @param {string[]} branches
 */
const untouched = async (issue, branches) => ({
  graph: await graphOnDisk(issue),
  heads: await Promise.all(branches.map((branch) => git(['rev-parse', branch], repo))),
  state: (await state.read(issue, { home })).state,
});

/**
 * What a file holds at each of `revs`.
 *
 * @param {string} path
 * @param {...string} revs
 */
const contents = (path, ...revs) => Promise.all(revs.map((rev) => git(['show', `${rev}:${path}`], repo)));

/**
 * The graph as it stands for branches cut before materialize kept a record of
 * the cut: no slice has one.
 *
 * @param {number} issue
 */
async function forgetTheCut(issue) {
  const path = join('issues', String(issue), 'slices.json');
  const graph = JSON.parse(await readFile(join(home, path), 'utf8'));
  for (const entry of graph.slices) delete entry.materialized;
  await writeFiles(home, { [path]: `${JSON.stringify(graph, null, 2)}\n` });
}

/**
 * A branch with no reflog, as a fresh clone has it, or git once it expired
 * the entries.
 *
 * @param {string} branch
 */
const forgetTheReflog = (branch) => git(['reflog', 'expire', '--expire=now', '--expire-unreachable=now', `refs/heads/${branch}`], repo);

/** @param {string} text  as a regular expression matching it */
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One slice, exec and the theme, cut before the record and published; a
 * round gives the theme back, and a squash made in place folds the give-back
 * into the branch's one commit. The tree is left on the branch.
 *
 * @param {number} issue
 * @param {number} number  its pull request
 * @returns {Promise<string>} the commit the cut made
 */
async function squashedGiveBack(issue, number) {
  const branch = `DESKTOP-${issue}/1-theme-everywhere`;
  await approvedIssue(issue, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
  await published(issue, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: number }]);
  await forgetTheCut(issue);
  const cut = await git(['rev-parse', branch], repo);

  await git(['checkout', 'main', '--', THEME], repo);
  await commitAll(repo, 'revert(ui): keep the light theme');
  await git(['reset', '--soft', await git(['merge-base', 'main', branch], repo)], repo);
  await git(['commit', '-q', '-m', 'feat(main): exec takes a theme'], repo);
  return cut;
}

describe('one slice: a fix and a test the reviewer asked for, on its branch', () => {
  const ISSUE = 4680;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;
  let published1;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 801 }]);
    published1 = await git(['rev-parse', BRANCH], repo);

    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme, as the reviewer asked');
    await writeFiles(repo, { [MAIN_SPEC]: SPEC });
    await commitAll(repo, 'test(main): cover a padded theme');
  });

  // Before the re-cut, the pull request carries a file the graph does not
  // give the slice: `pr diff` lists it as outside, and a thread on it maps to
  // no slice. Afterwards both read what the branch holds.
  test('the graph is read from the branch, keeping what was approved, and what reads it agrees', async () => {
    const pending = () => pr.pending({ issue: ISSUE, number: 801, cwd: repo, config: config(), home, head: published1, stat: true });
    const located = async () =>
      (
        await threads.collect({
          issue: ISSUE,
          pr: 801,
          home,
          threads: [{ id: 't1', path: MAIN_SPEC, line: 2, author: 'reviewer2', body: 'cover a padded theme as well', isResolved: false, conversation: [] }],
          discussion: { reviews: [], comments: [] },
        })
      ).items[0];
    assert.deepEqual((await pending()).outside, [MAIN_SPEC]);
    assert.equal((await located()).slice, null);
    const materialized = (await slice.read(ISSUE, { home })).slices[0].materialized;

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    const tip = await git(['rev-parse', BRANCH], repo);
    assert.equal(result.graph.source.ref, tip);
    assert.equal(result.graph.source.branch, BRANCH);
    const [stored] = result.graph.slices;
    assert.deepEqual(stored.files, [MAIN_SPEC, EXEC, THEME].sort());
    assert.equal(stored.pr, 801);
    assert.equal(stored.branch, BRANCH);
    assert.deepEqual(stored.materialized, materialized);
    assert.deepEqual(result.changes, [{ index: 1, branch: BRANCH, tip, gained: [MAIN_SPEC], lost: [] }]);
    assert.equal((await state.read(ISSUE, { home })).state, 'pr-open');
    assert.equal((await journal.read({ issue: ISSUE, event: 'slices-recut' }, { home })).length, 1);

    assert.deepEqual((await pending()).outside, []);
    assert.equal((await located()).slice, 1);
    assert.deepEqual(await slice.filesShipped(result.graph, stored, { repoRoot: repo, config: config(), ref: BRANCH }), stored.files);
  });

  test('the rebuild after it is a reshape where the branch stands: one commit, the same files', async () => {
    const before = await git(['rev-parse', BRANCH], repo);
    const fork = await git(['merge-base', 'main', BRANCH], repo);

    const rebuilt = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, subject: 'feat(main): exec takes a theme', force: true, home, config: config() });

    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(rebuilt.onto, fork);
    assert.equal(await git(['rev-list', '--count', `${fork}..${BRANCH}`], repo), '1');
    assert.equal(await git(['diff', before, BRANCH], repo), '');
  });

  test('through the command, a file the branch gives back leaves the slice, and the state stays', async () => {
    await git(['checkout', 'main', '--', THEME], repo);
    await commitAll(repo, 'revert(ui): the theme stays as it was');
    const tip = await git(['rev-parse', BRANCH], repo);

    const { stdout } = await promisify(execFile)(process.execPath, [BIN, 'slice', 're-cut', '--issue', String(ISSUE)], {
      cwd: repo,
      env: { ...process.env, PDKIT_HOME: home },
      encoding: 'utf8',
    });

    assert.match(stdout, new RegExp(`#1 read from ${BRANCH} at ${tip.slice(0, 12)}: -${THEME.replaceAll('/', '\\/')}`));
    assert.match(stdout, /No state moved/);
    assert.deepEqual((await slice.read(ISSUE, { home })).slices[0].files, [MAIN_SPEC, EXEC].sort());
    assert.equal((await state.read(ISSUE, { home })).state, 'pr-open');
  });

  // A branch is read as committed. A test written and not added is work the
  // round believes is on record; saying so is the difference.
  test('a change in the tree not committed is named, and left off the graph', async () => {
    await writeFiles(repo, { [UI_SPEC]: SPEC });
    try {
      const result = await recut(ISSUE);

      assert.equal(result.ok, true, JSON.stringify(result.problems));
      assert.deepEqual(result.warnings.map((warning) => warning.check), ['uncommitted']);
      assert.match(result.warnings[0].detail, new RegExp(`${BRANCH} has 1 change\\(s\\) in this tree not committed, which the re-cut does not read`));
      assert.ok(!result.graph.slices[0].files.includes(UI_SPEC));
    } finally {
      await rm(join(repo, UI_SPEC));
    }
  });

  // Cut again from the slice's own branch, the graph records that branch's
  // commit, and the rebuild moves the branch off it: on no branch, git may
  // prune it while the pull request is still open.
  test('a change set git no longer has is named by the rebuild, and the re-cut reads it again', async () => {
    const path = join('issues', String(ISSUE), 'slices.json');
    const graph = JSON.parse(await readFile(join(home, path), 'utf8'));
    await writeFiles(home, { [path]: `${JSON.stringify({ ...graph, source: { ...graph.source, ref: 'd'.repeat(40) } }, null, 2)}\n` });

    const refused = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, subject: 'feat(main): exec takes a theme', force: true, home, config: config() });

    assert.equal(refused.ok, false);
    assert.match(refused.error, new RegExp(`the change set the graph was cut from, ${'d'.repeat(12)}, is not in this repository`));
    assert.match(refused.error, new RegExp(`pdkit slice re-cut --issue ${ISSUE} --slice 1$`));

    const again = await recut(ISSUE);
    assert.equal(again.ok, true, JSON.stringify(again.problems));
    const rebuilt = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, subject: 'feat(main): exec takes a theme', force: true, home, config: config() });
    assert.equal(rebuilt.ok, true, rebuilt.error);
  });

  test('--slice and --all together are refused before anything is read', async () => {
    const refused = await promisify(execFile)(process.execPath, [BIN, 'slice', 're-cut', '--issue', String(ISSUE), '--slice', '1', '--all'], {
      cwd: repo,
      env: { ...process.env, PDKIT_HOME: home },
      encoding: 'utf8',
    }).then(
      () => null,
      (error) => error,
    );
    assert.notEqual(refused, null);
    assert.match(refused.stderr, /--slice <i> or --all, not both/);
  });
});

describe('one slice cut into commits, joined from pull requests', () => {
  const ISSUE = 4681;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-by-layer`;
  const COMMITS = [
    { subject: 'feat(main): exec takes a theme', files: [EXEC] },
    { subject: 'feat(ui): dark theme', files: [THEME] },
  ];

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-by-layer', title: 'a theme, by layer', files: [EXEC, THEME], commits: COMMITS, supersedes: [811, 812] }] });
    await published(ISSUE, [{ index: 1, pr: 813 }]);

    await writeFiles(repo, { [THEME]: DARKER, [UI_SPEC]: SPEC });
    await commitAll(repo, 'fix(ui): a darker theme, and its test');
  });

  test('keeps its commits, its pull request and the ones it replaces; a file it added joins the commit of its layer', async () => {
    const result = await recut(ISSUE, { index: 1 });

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    const [stored] = result.graph.slices;
    assert.deepEqual(stored.commits, [COMMITS[0], { subject: COMMITS[1].subject, files: [THEME, UI_SPEC].sort() }]);
    assert.equal(stored.pr, 813);
    assert.deepEqual(stored.supersedes, [811, 812]);
    assert.equal(stored.branch, BRANCH);
  });

  test('rebuilt where it stands, a commit per group again, the same files', async () => {
    const before = await git(['rev-parse', BRANCH], repo);
    const fork = await git(['merge-base', 'main', BRANCH], repo);

    const rebuilt = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, force: true, home, config: config() });

    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(await git(['log', '--reverse', '--format=%s', `${fork}..${BRANCH}`], repo), COMMITS.map((commit) => commit.subject).join('\n'));
    assert.equal(await git(['diff', before, BRANCH], repo), '');
  });

  test('a file no one commit takes by its layer is left to the person, and nothing is stored', async () => {
    await writeFiles(repo, { [E2E]: SPEC });
    await commitAll(repo, 'test: an end-to-end case');
    const before = await graphOnDisk(ISSUE);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.equal(result.problems[0].check, 'commits');
    assert.match(result.problems[0].detail, new RegExp(`${E2E.replaceAll('/', '\\/')}, which ${BRANCH} adds, is tests`));
    assert.equal(await graphOnDisk(ISSUE), before);
  });
});

describe("several slices: each branch's files laid over the working branch", () => {
  const ISSUE = 4682;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-ui-theme`;
  const DEVIATION = 'the ui half has another reviewer, and stands alone';

  before(async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 1,
      whyDeviates: DEVIATION,
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME] },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 821 },
      { index: 2, subject: 'feat(ui): dark theme', pr: 822 },
    ]);

    await git(['checkout', LOWER], repo);
    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme');
    await git(['checkout', UPPER], repo);
    await writeFiles(repo, { [THEME]: DARKER, [UI_SPEC]: SPEC });
    await commitAll(repo, 'fix(ui): a darker theme, and its test');
  });

  test('the change set is a commit on the working branch, holding each branch’s files', async () => {
    const was = await git(['rev-parse', working(ISSUE)], repo);

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    const now = await git(['rev-parse', working(ISSUE)], repo);
    assert.notEqual(now, was);
    assert.equal(await git(['rev-parse', `${now}^@`], repo), was, 'one parent: the working branch, where the branches fork from too');
    assert.equal(result.graph.source.ref, now);
    assert.equal(result.graph.source.branch, working(ISSUE));
    assert.deepEqual(await contents(EXEC, now), [FIXED.trimEnd()]);
    assert.deepEqual(await contents(THEME, now), [DARKER.trimEnd()]);
    assert.deepEqual(await contents(UI_SPEC, now), [SPEC.trimEnd()]);

    assert.deepEqual(
      result.graph.slices.map((entry) => [entry.files, entry.pr, entry.branch]),
      [
        [[EXEC], 821, LOWER],
        [[THEME, UI_SPEC].sort(), 822, UPPER],
      ],
    );
    assert.equal(result.graph.hypothesis.deviation, DEVIATION);
    assert.equal(result.source.committed, true);
    assert.equal(result.source.merged, false);
    assert.equal((await state.read(ISSUE, { home })).state, 'pr-open');
  });

  test('each rebuild after it is a reshape where its branch stands', async () => {
    for (const [index, branch, subject] of [
      [1, LOWER, 'feat(main): exec takes a theme'],
      [2, UPPER, 'feat(ui): dark theme'],
    ]) {
      const before = await git(['rev-parse', branch], repo);
      const fork = await git(['merge-base', 'main', branch], repo);

      const rebuilt = await slice.materialize({ issue: ISSUE, index, repoRoot: repo, subject, force: true, home, config: config() });

      assert.equal(rebuilt.ok, true, rebuilt.error);
      assert.equal(rebuilt.onto, fork);
      assert.equal(await git(['rev-list', '--count', `${fork}..${branch}`], repo), '1');
      assert.equal(await git(['diff', before, branch], repo), '');
    }
  });

  test('--slice reads that slice alone; the others keep what the change set holds', async () => {
    await git(['checkout', LOWER], repo);
    const lowered = '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme.trim().toLowerCase(); }\n';
    await writeFiles(repo, { [EXEC]: lowered });
    await commitAll(repo, 'fix(main): lower-case the theme');
    await git(['checkout', UPPER], repo);
    await writeFiles(repo, { [THEME]: CUT[THEME] });
    await commitAll(repo, 'fix(ui): the dark theme after all');

    const result = await recut(ISSUE, { index: 1 });

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes.map((change) => change.index), [1]);
    assert.deepEqual(await contents(EXEC, result.graph.source.ref), [lowered.trimEnd()]);
    assert.deepEqual(await contents(THEME, result.graph.source.ref), [DARKER.trimEnd()], 'read from the change set, not from its branch');
  });
});

// The working branch forks where the work began, and a slice's branch where
// it was cut, upstream commits later. A file upstream changed in between,
// beside the slice's own change, is a hunk the working branch's diff carries
// and the branch's does not: laid over the working branch alone, the change
// set would not rebuild where the branch stands.
describe('several slices on a newer base than the working branch', () => {
  const ISSUE = 4683;
  const LOWER = `DESKTOP-${ISSUE}/1-main-long`;
  const UPPER = `DESKTOP-${ISSUE}/2-ui-theme`;
  let seed;
  let upstream;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await git(['checkout', 'main'], repo);
    await writeFiles(repo, { [LONG]: lines() });
    await commitAll(repo, 'feat(main): a long file upstream');

    await approvedIssue(ISSUE, {
      hypothesis: 2,
      files: { [LONG]: lines({ 2: 'export const line2 = "two";' }), [THEME]: CUT[THEME] },
      slices: [
        { slug: 'main-long', title: 'a long file, changed', files: [LONG] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME] },
      ],
    });

    // Upstream changed the long file far from the slice's line, after the
    // working branch forked and before the slices were cut.
    await git(['checkout', 'main'], repo);
    await writeFiles(repo, { [LONG]: lines({ 19: 'export const line19 = "upstream";' }) });
    upstream = await commitAll(repo, 'refactor(main): upstream changed line 19');
    await git(['checkout', working(ISSUE)], repo);

    await published(ISSUE, [
      { index: 1, subject: 'feat(main): line two', pr: 831 },
      { index: 2, subject: 'feat(ui): dark theme', pr: 832 },
    ]);
    await git(['checkout', LOWER], repo);
    await writeFiles(repo, { [LONG]: lines({ 2: 'export const line2 = "two";', 3: 'export const line3 = "three";', 19: 'export const line19 = "upstream";' }) });
    await commitAll(repo, 'fix(main): line three too');
  });

  after(async () => {
    await git(['branch', '-f', 'main', seed], repo);
  });

  test('the commit is measured from where the branches stand, the working branch’s history kept under it', async () => {
    const was = await git(['rev-parse', working(ISSUE)], repo);
    assert.equal(await git(['merge-base', 'main', LOWER], repo), upstream);

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    const now = result.graph.source.ref;
    assert.equal(await git(['rev-parse', working(ISSUE)], repo), now);
    assert.deepEqual((await git(['rev-parse', `${now}^@`], repo)).split('\n'), [was, upstream]);
    assert.equal(await git(['merge-base', 'main', now], repo), upstream);
    assert.equal(result.source.merged, true);
    assert.deepEqual(await contents(LONG, now, LOWER), await contents(LONG, LOWER, LOWER));
  });

  test('so the rebuild applies where the branch stands, the same files', async () => {
    const before = await git(['rev-parse', LOWER], repo);

    const rebuilt = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, subject: 'feat(main): line two', force: true, home, config: config() });

    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(rebuilt.onto, upstream);
    assert.equal(await git(['diff', before, LOWER], repo), '');
  });
});

describe('refused, naming the file and why, with nothing moved', () => {
  const ISSUE = 4684;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-ui-theme`;

  before(async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME] },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 841 },
      { index: 2, subject: 'feat(ui): dark theme', pr: 842 },
    ]);
  });

  /** Everything a refusal leaves as it was. */
  const onDisk = async () => ({
    graph: await graphOnDisk(ISSUE),
    heads: await Promise.all([LOWER, UPPER, working(ISSUE)].map((branch) => git(['rev-parse', branch], repo))),
    state: (await state.read(ISSUE, { home })).state,
  });

  test('a file two branches change', async () => {
    await git(['checkout', LOWER], repo);
    await writeFiles(repo, { [THEME]: DARKER });
    await commitAll(repo, 'fix(ui): a darker theme, on the wrong branch');
    const before = await onDisk();

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['shared']);
    assert.match(result.problems[0].detail, new RegExp(`${THEME.replaceAll('/', '\\/')} is changed on ${LOWER} \\(#1\\) and on ${UPPER} \\(#2\\), whose file it is`));
    assert.deepEqual(await onDisk(), before);
  });

  test('a file that moved between slices', async () => {
    await git(['checkout', UPPER], repo);
    await git(['checkout', 'main', '--', THEME], repo);
    await writeFiles(repo, { [UI_SPEC]: SPEC });
    await commitAll(repo, 'test(ui): the theme moves to the main slice');
    const before = await onDisk();

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['moved']);
    assert.match(result.problems[0].detail, new RegExp(`${THEME.replaceAll('/', '\\/')} is #2's, and ${LOWER} \\(#1\\) changes it, while ${UPPER} no longer does`));
    assert.match(result.problems[0].detail, /\/pd:slice/);
    assert.deepEqual(await onDisk(), before);
  });

  test('the working branch checked out, which the commit would go on', async () => {
    await git(['checkout', LOWER], repo);
    await git(['reset', '--hard', '--quiet', 'HEAD~1'], repo);
    await git(['checkout', UPPER], repo);
    await git(['reset', '--hard', '--quiet', 'HEAD~1'], repo);
    await git(['checkout', working(ISSUE)], repo);
    const before = await onDisk();

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.equal(result.problems[0].check, 'working-branch');
    assert.match(result.problems[0].detail, new RegExp(`${working(ISSUE)} is checked out in `));
    assert.deepEqual(await onDisk(), before);
  });

  test('a slice asked for that has no branch, and with --all one is kept as the change set has it', async () => {
    await git(['checkout', LOWER], repo);
    await git(['branch', '-m', UPPER, `${UPPER}-aside`], repo);
    try {
      const asked = await recut(ISSUE, { index: 2 });
      assert.equal(asked.ok, false);
      assert.match(asked.problems[0].detail, new RegExp(`slice #2 has no branch ${UPPER} here`));

      const all = await recut(ISSUE);
      assert.equal(all.ok, true, JSON.stringify(all.problems));
      assert.deepEqual(all.skipped, [2]);
      assert.deepEqual(all.graph.slices[1].files, [THEME]);
    } finally {
      await git(['branch', '-m', `${UPPER}-aside`, UPPER], repo);
    }
  });
});

describe('a stacked slice whose lower branch carries the upper one’s file', () => {
  const ISSUE = 4685;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-ui-theme`;

  test('is refused, the file and both slices named', async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME], baseSlice: 1 },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 851 },
      { index: 2, subject: 'feat(ui): dark theme', pr: 852 },
    ]);
    await git(['checkout', LOWER], repo);
    await writeFiles(repo, { [THEME]: DARKER });
    await commitAll(repo, 'fix(ui): a darker theme, below');
    const before = await graphOnDisk(ISSUE);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.equal(result.problems[0].check, 'stacked');
    assert.match(result.problems[0].detail, new RegExp(`${LOWER} \\(#1\\) changes ${THEME.replaceAll('/', '\\/')}, which is #2's, stacked on it`));
    assert.match(result.problems[0].detail, new RegExp(`Move the change to ${UPPER}`));
    assert.equal(await graphOnDisk(ISSUE), before);
  });
});

// A join reads the change set, so a branch review moved has its work brought
// in first. Where the re-cut runs, the refusal names it and the join again
// (test/slice-join.test.js). In `sliced` it does not: the graph there is a
// cut waiting for its approval, and the branches were cut from the one before
// it, so a slice of the new cut can carry the name of a branch cut for other
// files. The refusal there names the files brought in by hand.
describe('a join in sliced, refused for a branch review moved', () => {
  const ISSUE = 4687;
  const UPPER = `DESKTOP-${ISSUE}/2-ui-theme`;

  test('names the files brought into the working branch by hand, and says why not the re-cut', async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME] },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 871 },
      { index: 2, subject: 'feat(ui): dark theme', pr: 872 },
    ]);
    await git(['checkout', UPPER], repo);
    await writeFiles(repo, { [THEME]: DARKER });
    await commitAll(repo, 'fix(ui): a darker theme, as the reviewer asked');
    const back = await state.transition(ISSUE, 'sliced', { home, reason: 'review asked for the two to be cut again' });
    assert.equal(back.ok, true, back.error);

    const result = await slice.joinSlices({
      issue: ISSUE,
      indexes: [1, 2],
      repoRoot: repo,
      home,
      config: config(),
      facts: await slice.facts({ issue: ISSUE, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), ref: working(ISSUE) }),
    });

    assert.equal(result.ok, false);
    const way = result.problems.filter((problem) => problem.check === 'drift').at(-1).detail;
    assert.match(way, new RegExp(`on ${working(ISSUE)}, \`git checkout ${UPPER} -- ${THEME.replaceAll('/', '\\/')}\`, and a commit`));
    assert.match(way, /pdkit slice re-cut does not run in sliced/);
    assert.doesNotMatch(way, /pdkit slice re-cut --issue/);
  });
});

// The branches are cut from the graph the person approved. Before the
// approval there is none to read, and the graph is set again by `slice set`;
// once the issue has merged, the graph is not one being shipped any more.
describe('the states a re-cut is refused in', () => {
  const ISSUE = 4686;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;

  test('sliced, before the approval, and merged: refused, the state where it was', async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 861 }]);
    await git(['checkout', BRANCH], repo);

    const back = await state.transition(ISSUE, 'sliced', { home, reason: 'the reviewer asked for one pull request per layer' });
    assert.equal(back.ok, true, back.error);
    const unapproved = await recut(ISSUE);
    assert.equal(unapproved.ok, false);
    assert.equal(unapproved.problems[0].check, 'state');
    assert.match(unapproved.problems[0].detail, /is sliced: its graph is a cut waiting for the person's approval, and the branches here were cut from the one before it/);
    assert.match(unapproved.problems[0].detail, /the graph is cut again from the slice branches in slices-approved, preflight-green, pr-open, review-in-progress/);
    assert.equal((await state.read(ISSUE, { home })).state, 'sliced');

    for (const to of ['slices-approved', 'preflight-green', 'pr-open', 'merged']) {
      if (to === 'preflight-green') await preflightGreen(ISSUE, { home });
      const moved = await state.transition(ISSUE, to, { home, approvedBy: 'the owner', reason: 'seed' });
      assert.equal(moved.ok, true, moved.error);
    }
    const shipped = await recut(ISSUE);
    assert.equal(shipped.ok, false);
    assert.match(shipped.problems[0].detail, /is merged/);
    assert.equal((await state.read(ISSUE, { home })).state, 'merged');
  });
});

// Upstream merges slices one at a time, and squash-merges them: a merged
// slice's change is upstream's, under another commit, and its branch stands
// where it was cut. Read from that branch, measured from where it forks, its
// diff no longer agreed with a base the open slices were moved onto past the
// merge, and the re-cut refused on its files. Its record is kept as it is;
// nothing is laid from its branch, and the change set is what is left to ship.
describe('after one slice of several merged', () => {
  const ISSUE = 4690;
  const MERGED = `DESKTOP-${ISSUE}/1-main-exec`;
  const OPEN = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let upstream;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await git(['checkout', 'main'], repo);
    await writeFiles(repo, { [LONG]: lines() });
    await commitAll(repo, 'feat(main): a long file upstream');

    await approvedIssue(ISSUE, {
      hypothesis: 2,
      files: { [EXEC]: CUT[EXEC], [LONG]: lines({ 2: 'export const line2 = "two";' }) },
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'main-long', title: 'line two', files: [LONG] },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 901 },
      { index: 2, subject: 'feat(main): line two', pr: 902 },
    ]);

    // Upstream: somebody else's change to the open slice's file, then #901
    // squash-merged.
    await git(['checkout', 'main'], repo);
    await writeFiles(repo, { [LONG]: lines({ 19: 'export const line19 = "upstream";' }) });
    await commitAll(repo, 'refactor(main): upstream changed line 19');
    await writeFiles(repo, { [EXEC]: CUT[EXEC] });
    upstream = await commitAll(repo, 'feat(main): exec takes a theme (#901)');
    await pr.markMerged({ issue: ISSUE, number: 901, home });

    // The open slice moved onto it, as /pd:resume moves one, then a fix.
    await git(['checkout', OPEN], repo);
    await git(['rebase', '--quiet', 'main'], repo);
    await writeFiles(repo, { [LONG]: lines({ 2: 'export const line2 = "two";', 3: 'export const line3 = "three";', 19: 'export const line19 = "upstream";' }) });
    await commitAll(repo, 'fix(main): line three too');
  });

  after(async () => {
    await git(['branch', '-f', 'main', seed], repo);
  });

  test('through the command: the merged slice kept as it is, the open one cut again where it stands', async () => {
    const kept = (await slice.read(ISSUE, { home })).slices[0];
    const was = await git(['rev-parse', working(ISSUE)], repo);

    const { stdout } = await promisify(execFile)(process.execPath, [BIN, 'slice', 're-cut', '--issue', String(ISSUE)], {
      cwd: repo,
      env: { ...process.env, PDKIT_HOME: home },
      encoding: 'utf8',
    });

    assert.match(stdout, /#1 is kept as it is: #901 merged, and its files are upstream's now/);
    const graph = await slice.read(ISSUE, { home });
    assert.deepEqual(graph.slices[0], kept, 'its record, every field of it');
    assert.deepEqual(graph.slices[1].files, [LONG]);
    assert.equal(graph.slices[1].pr, 902);
    const now = graph.source.ref;
    assert.deepEqual((await git(['rev-parse', `${now}^@`], repo)).split('\n'), [was, upstream]);
    assert.equal(await git(['diff', upstream, now, '--', EXEC], repo), '', 'the merged change is upstream’s, not the change set’s');
    assert.deepEqual(await contents(LONG, now), await contents(LONG, OPEN));
    assert.equal((await state.read(ISSUE, { home })).state, 'pr-open');
  });

  test('the open slice is rebuilt where it stands, the same files', async () => {
    const before = await git(['rev-parse', OPEN], repo);

    const rebuilt = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', force: true, home, config: config(), settled: await settledOf(ISSUE) });

    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(rebuilt.onto, upstream);
    assert.equal(await git(['diff', before, OPEN], repo), '');
  });

  test('the merged slice asked for, or rebuilt, is refused: there is nothing left to cut', async () => {
    const asked = await recut(ISSUE, { index: 1 });
    assert.equal(asked.ok, false);
    assert.match(asked.problems[0].detail, /slice #1's pull request #901 merged: its record is kept as it is/);

    const rebuilt = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, subject: 'feat(main): exec takes a theme', force: true, home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(rebuilt.ok, false);
    assert.match(rebuilt.error, /slice #1's pull request #901 merged/);
    assert.equal(await git(['rev-parse', MERGED], repo), (await slice.read(ISSUE, { home })).slices[0].materialized.commit);
  });
});

// A slice stacked on one that merged stands on the merged slice's branch until
// /pd:resume moves it onto upstream, and that branch may be gone by then. The
// re-cut measures it from where the slice below ended, or from upstream once it
// moved there, and the rebuild puts it back where it stands: on the branch
// below while it is still there, on upstream after the move — never back onto
// a merged slice it has left.
describe('a slice stacked on one that merged', () => {
  const ISSUE = 4691;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-ui-theme`;
  let seed;
  let lowerTip;
  let upstream;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME], baseSlice: 1 },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 911 },
      { index: 2, subject: 'feat(ui): dark theme', pr: 912 },
    ]);
    lowerTip = await git(['rev-parse', LOWER], repo);
    await git(['checkout', UPPER], repo);
    await writeFiles(repo, { [THEME]: DARKER });
    await commitAll(repo, 'fix(ui): a darker theme');

    await git(['checkout', 'main'], repo);
    await writeFiles(repo, { [EXEC]: CUT[EXEC] });
    upstream = await commitAll(repo, 'feat(main): exec takes a theme (#911)');
    await pr.markMerged({ issue: ISSUE, number: 911, home });
    await git(['checkout', UPPER], repo);
  });

  after(async () => {
    await git(['branch', '-f', 'main', seed], repo);
  });

  test('still on the merged slice’s branch: cut again from where that branch ends, and rebuilt on it', async () => {
    const before = await git(['rev-parse', UPPER], repo);

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.settled, [{ index: 1, pr: 911, state: 'merged', files: 'upstream' }]);
    assert.deepEqual(result.graph.slices[1].files, [THEME]);
    const rebuilt = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(ui): dark theme', force: true, home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(rebuilt.onto, lowerTip);
    assert.equal(await git(['diff', before, UPPER], repo), '');
  });

  test('moved onto upstream past it, the branch below gone: cut again and rebuilt on upstream', async () => {
    await git(['rebase', '--quiet', '--onto', 'main', lowerTip, UPPER], repo);
    await git(['branch', '-D', LOWER], repo);
    const before = await git(['rev-parse', UPPER], repo);

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.graph.slices[1].files, [THEME]);
    assert.equal(result.graph.slices[1].baseSlice, 1, 'the structure the person approved is kept');
    const rebuilt = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(ui): dark theme', force: true, home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(rebuilt.onto, upstream);
    assert.equal(await git(['merge-base', 'main', UPPER], repo), upstream);
    assert.equal(await git(['diff', before, UPPER], repo), '');
  });
});

describe('a slice whose pull request closed without merging', () => {
  const ISSUE = 4692;
  const OPEN = `DESKTOP-${ISSUE}/1-main-exec`;

  test('is kept as it is, its files abandoned and out of the change set, the open one cut again', async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME] },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 921 },
      { index: 2, subject: 'feat(ui): dark theme', pr: 922 },
    ]);
    await pr.markClosed({ issue: ISSUE, number: 922, reason: 'the maintainer took the theme another way', home });
    await git(['checkout', OPEN], repo);
    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme');
    const kept = (await slice.read(ISSUE, { home })).slices[1];

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.settled, [{ index: 2, pr: 922, state: 'closed', files: 'abandoned' }]);
    assert.deepEqual(result.graph.slices[1], kept);
    assert.deepEqual(await contents(THEME, result.graph.source.ref, 'main'), await contents(THEME, 'main', 'main'));
    assert.deepEqual(await contents(EXEC, result.graph.source.ref), [FIXED.trimEnd()]);
  });
});

// A slice with no branch, stacked on one whose pull request closed without
// merging: materialize refuses its first cut, naming a new cut (909d382). The
// re-cut's refusals that send a slice with no branch to be cut named
// `pdkit slice materialize` for it all the same. Each now asks what
// materialize asks, and names the new cut where materialize refuses.
describe('a slice not cut, stacked on one closed without merging, with no branch to read', () => {
  const ISSUE = 4707;

  before(async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME], baseSlice: 1 },
      ],
    });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 931 }]);
    await pr.markClosed({ issue: ISSUE, number: 931, reason: 'the maintainer took exec another way', home });
  });

  test('no slice has a branch to cut again from: the new cut, which materialize names, and not materialize', async () => {
    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.match(result.problems[0].detail, /^no slice has a branch here, so there is nothing to cut the graph again from; /);
    assert.match(
      result.problems[0].detail,
      new RegExp(`#2 is stacked on #1, whose pull request #931 closed without merging, and materialize does not cut it: what it carries is a new cut, /pd:slice ${ISSUE}, approved again$`),
    );
    assert.doesNotMatch(result.problems[0].detail, /pdkit slice materialize/);

    const made = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(ui): dark theme', home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(made.ok, false);
    assert.match(made.error, new RegExp(`/pd:slice ${ISSUE}, approved again$`));
  });

  test('asked for: the same', async () => {
    const result = await recut(ISSUE, { index: 2 });

    assert.equal(result.ok, false);
    assert.match(result.problems[0].detail, new RegExp(`^slice #2 has no branch DESKTOP-${ISSUE}/2-ui-theme here, so there is nothing to cut it again from; `));
    assert.match(result.problems[0].detail, new RegExp(`what it carries is a new cut, /pd:slice ${ISSUE}, approved again$`));
    assert.doesNotMatch(result.problems[0].detail, /pdkit slice materialize/);
  });
});

// The re-cut lays each branch's files over the working branch, and refuses a
// base where upstream changed, between where the working branch forks and
// where the slices' branches stand, a file it would read from the working
// branch: that of a slice whose branch it did not read. The refusal named both
// ways that slice could be read, `--all` and materialize, whatever was true of
// it. It names the one that works: materialize for a slice with no branch, and
// the new cut once the slice below it closed without merging.
describe('the base refused on a file of a slice with no branch read', () => {
  const ISSUE = 4708;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  let seed;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await git(['checkout', 'main'], repo);
    await writeFiles(repo, { [LONG]: lines(), [THEME]: lines() });
    await commitAll(repo, 'feat: two long files upstream');

    await approvedIssue(ISSUE, {
      hypothesis: 3,
      files: { [EXEC]: CUT[EXEC], [LONG]: lines({ 2: 'export const line2 = "two";' }), [THEME]: lines({ 2: 'export const line2 = "dark";' }) },
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'main-long', title: 'line two', files: [LONG], baseSlice: 1 },
        { slug: 'ui-theme', title: 'a dark theme', files: [THEME] },
      ],
    });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 941 }]);

    // Upstream changed both long files far from the slices' lines, after the
    // working branch forked; slice #3 is cut on that, and #2 not at all.
    await git(['checkout', 'main'], repo);
    await writeFiles(repo, { [LONG]: lines({ 19: 'export const line19 = "upstream";' }), [THEME]: lines({ 19: 'export const line19 = "upstream";' }) });
    await commitAll(repo, 'refactor: upstream changed line 19 of both');
    const made = await slice.materialize({ issue: ISSUE, index: 3, repoRoot: repo, subject: 'feat(ui): a dark theme', home, config: config() });
    assert.equal(made.ok, true, made.error);
    await pr.register({ issue: ISSUE, number: 943, slice: 3, branch: made.branch, base: 'main', home });
    await git(['checkout', LOWER], repo);
  });

  after(async () => {
    await git(['branch', '-f', 'main', seed], repo);
  });

  // Its branch here, and another slice asked for: --all reads it.
  test('its branch here, not asked for: --all, and not materialize', async () => {
    const upper = `DESKTOP-${ISSUE}/2-main-long`;
    await git(['branch', upper, LOWER], repo);
    try {
      const result = await recut(ISSUE, { index: 3 });

      assert.equal(result.ok, false);
      assert.equal(result.problems[0].check, 'base');
      assert.match(result.problems[0].detail, /as #2's: cut #2 again from its branch too, with --all$/);
    } finally {
      await git(['branch', '-D', upper], repo);
    }
  });

  test('stacked on a slice still open: materialize, which cuts it there, and not --all, which has no branch to read', async () => {
    const before = await untouched(ISSUE, [LOWER, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.equal(result.problems[0].check, 'base');
    assert.match(result.problems[0].detail, new RegExp(`^upstream changed ${LONG.replaceAll('/', '\\/')} between [0-9a-f]{12}, where ${working(ISSUE).replaceAll('/', '\\/')} forks, `));
    assert.match(result.problems[0].detail, new RegExp(`as #2's: materialize it first, pdkit slice materialize --issue ${ISSUE} --slice 2, and cut again$`));
    assert.doesNotMatch(result.problems[0].detail, /--all/);
    assert.deepEqual(await untouched(ISSUE, [LOWER, working(ISSUE)]), before);
  });

  test('once the slice below closed without merging: the new cut, which materialize names, and not materialize', async () => {
    await pr.markClosed({ issue: ISSUE, number: 941, reason: 'the maintainer took exec another way', home });
    const before = await untouched(ISSUE, [LOWER, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.equal(result.problems[0].check, 'base');
    assert.match(
      result.problems[0].detail,
      new RegExp(`as #2's: #2 is stacked on #1, whose pull request #941 closed without merging, and materialize does not cut it: what it carries is a new cut, /pd:slice ${ISSUE}, approved again$`),
    );
    assert.doesNotMatch(result.problems[0].detail, /materialize it first|pdkit slice materialize/);
    assert.deepEqual(await untouched(ISSUE, [LOWER, working(ISSUE)]), before);

    const made = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(made.ok, false);
    assert.match(made.error, new RegExp(`/pd:slice ${ISSUE}, approved again$`));
  });
});

// After a join or a split is approved, a slice of the new cut can stand, until
// it is cut, on a branch cut for other files: one that keeps its pull request,
// or the name a slice before it had. Read as the slice, a file the new cut
// gave it, which that branch never changed, read as given back and left the
// cut without a word; and a file the branch was cut with, which the new cut
// took out of the slice, read as one a round added and came back in.
describe('a join approved, its slice on the branch of one of its parts', () => {
  const ISSUE = 4693;
  const BRANCH = `DESKTOP-${ISSUE}/1-main-exec`;
  const OTHER = `DESKTOP-${ISSUE}/2-ui-theme`;

  before(async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME] },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 931 },
      { index: 2, subject: 'feat(ui): dark theme', pr: 932 },
    ]);

    // Joined under the first part's slug, the joined slice gets its branch.
    const joined = await slice.joinSlices({
      issue: ISSUE,
      indexes: [1, 2],
      slug: 'main-exec',
      repoRoot: repo,
      home,
      config: config(),
      facts: await slice.facts({ issue: ISSUE, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), ref: working(ISSUE) }),
    });
    assert.equal(joined.ok, true, JSON.stringify(joined.problems));
    assert.equal(joined.graph.slices[0].branch, BRANCH);
    for (const [to, extra] of [
      ['sliced', { reason: 'review asked for one pull request with a commit per layer' }],
      ['slices-approved', { approvedBy: 'the owner' }],
    ]) {
      const moved = await state.transition(ISSUE, to, { home, ...extra });
      assert.equal(moved.ok, true, moved.error);
    }
  });

  test('the re-cut refuses, naming the file that branch never changed and the way on, with nothing moved', async () => {
    const before = await untouched(ISSUE, [BRANCH, OTHER, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    const { detail } = result.problems[0];
    // The joined slice has no record, and the branch's reflog has the cut it
    // was made with: one commit, for the part it was cut for.
    assert.match(
      detail,
      new RegExp(
        `^${literal(BRANCH)} was not cut for slice #1 as the graph has it: no commit on it since it forks changes ${literal(THEME)}, ` +
          'which slice #1 holds, and its cut did not write it\\. The cut is read from its reflog',
      ),
    );
    assert.match(detail, new RegExp(`pdkit slice materialize --issue ${ISSUE} --slice 1 --force`));
    // No round on that branch gave the file back, which the person knows; the
    // way by hand is named for the one where a round did.
    assert.match(detail, new RegExp(`If a round on it gave ${literal(THEME)} back and a squash folded that away, ${literal(THEME)} leaves slice #1 by hand: `));
    assert.deepEqual(await untouched(ISSUE, [BRANCH, OTHER, working(ISSUE)]), before);
  });

  test('cut for the slice as the refusal says, the branch is read', async () => {
    const made = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, force: true, home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(made.ok, true, made.error);

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.graph.slices[0].files, [EXEC, THEME].sort());
  });
});

describe('a split approved, its slices on branches cut for other files', () => {
  const ISSUE = 4694;
  const FIRST = `DESKTOP-${ISSUE}/1-theme`;
  const SECOND = `DESKTOP-${ISSUE}/2-theme-spec`;
  const branches = () => [FIRST, SECOND, working(ISSUE)];

  before(async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      files: { ...CUT, [UI_SPEC]: SPEC },
      slices: [
        { slug: 'theme', title: 'a theme for exec', files: [EXEC, THEME] },
        { slug: 'theme-spec', title: 'the theme, tested', files: [UI_SPEC] },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat: a theme for exec', pr: 951 },
      { index: 2, subject: 'test(ui): the theme', pr: 952 },
    ]);

    // Review asked for main and ui apart, the ui half beside its test: cut
    // again, each slice keeping its pull request and its branch, and approved.
    const proposal = { ...(await slice.read(ISSUE, { home })), problems: [] };
    proposal.slices = [
      { ...proposal.slices[0], files: [EXEC] },
      { ...proposal.slices[1], files: [THEME, UI_SPEC] },
    ];
    const set = await slice.set({
      issue: ISSUE,
      config: config(),
      home,
      facts: await slice.facts({ issue: ISSUE, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), ref: working(ISSUE) }),
      proposal,
    });
    assert.equal(set.ok, true, JSON.stringify(set.problems));
    assert.deepEqual(set.graph.slices.map((entry) => [entry.branch, entry.pr]), [
      [FIRST, 951],
      [SECOND, 952],
    ]);
    for (const [to, extra] of [
      ['sliced', { reason: 'review asked for main and ui apart' }],
      ['slices-approved', { approvedBy: 'the owner' }],
    ]) {
      const moved = await state.transition(ISSUE, to, { home, ...extra });
      assert.equal(moved.ok, true, moved.error);
    }
  });

  // Read alone, nothing else claimed the file, and it left the cut.
  test('read alone, the slice given a file its branch never had is refused, not cut without it', async () => {
    const before = await untouched(ISSUE, branches());

    const result = await recut(ISSUE, { index: 2 });

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    assert.match(
      result.problems[0].detail,
      new RegExp(
        `^${literal(SECOND)} was not cut for slice #2 as the graph has it: no commit on it since it forks changes ${literal(THEME)}, ` +
          "which slice #2 holds, and its cut did not write it\\. The cut is read from the slice's record of it",
      ),
    );
    assert.match(result.problems[0].detail, new RegExp(`pdkit slice materialize --issue ${ISSUE} --slice 2 --subject "<…>" --force`));
    assert.deepEqual(await untouched(ISSUE, branches()), before);
  });

  // Read together, ownership refused it already, as a file that moved between
  // slices — a new cut, approved again — when the new cut was approved.
  test('read together, the branch cut with a file the split took from its slice is refused for what it is', async () => {
    const before = await untouched(ISSUE, branches());

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale', 'stale']);
    assert.match(result.problems[0].detail, new RegExp(`${FIRST} was not cut for slice #1 as the graph has it: it was cut with ${THEME.replaceAll('/', '\\/')}, which slice #1 no longer holds`));
    assert.deepEqual(await untouched(ISSUE, branches()), before);
  });
});

// The other direction. The person took a file out of the work, and the cut
// without it was approved; the slice's branch still changes it, as its cut
// left it. The file is in no slice now, so no slice owns it, and read from the
// branch it came back in as one a round had added.
describe('a slice cut again without a file its branch was cut with', () => {
  const ISSUE = 4695;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 961 }]);

    await git(['checkout', working(ISSUE)], repo);
    await git(['checkout', 'main', '--', THEME], repo);
    await commitAll(repo, 'revert(ui): the theme is not this issue’s');
    const proposal = { ...(await slice.read(ISSUE, { home })), problems: [] };
    proposal.slices = [{ ...proposal.slices[0], files: [EXEC] }];
    const set = await slice.set({
      issue: ISSUE,
      config: config(),
      home,
      facts: await slice.facts({ issue: ISSUE, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), ref: working(ISSUE) }),
      proposal,
    });
    assert.equal(set.ok, true, JSON.stringify(set.problems));
    for (const [to, extra] of [
      ['sliced', { reason: 'the theme is not part of this' }],
      ['slices-approved', { approvedBy: 'the owner' }],
    ]) {
      const moved = await state.transition(ISSUE, to, { home, ...extra });
      assert.equal(moved.ok, true, moved.error);
    }
    await git(['checkout', BRANCH], repo);
  });

  test('the file is not taken back in: refused, naming it, with nothing moved', async () => {
    const before = await untouched(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    assert.match(result.problems[0].detail, new RegExp(`it was cut with ${THEME.replaceAll('/', '\\/')}, which slice #1 no longer holds`));
    assert.deepEqual(await untouched(ISSUE, [BRANCH, working(ISSUE)]), before);
  });

  // A branch cut before the record has its cut read from its reflog, which
  // holds the commit the cut made.
  test('without the record of its cut, read from its reflog, the same', async () => {
    await forgetTheCut(ISSUE);
    const before = await untouched(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    assert.match(
      result.problems[0].detail,
      new RegExp(`^${literal(BRANCH)} was not cut for slice #1 as the graph has it: it was cut with ${literal(THEME)}, which slice #1 no longer holds\\. The cut is read from its reflog`),
    );
    assert.deepEqual(await untouched(ISSUE, [BRANCH, working(ISSUE)]), before);
  });

  // Without the reflog, its first commit over its base stands for the cut, as
  // a rebuild reads it, and no record is written from it. That commit can
  // hold a round an amend folded in, and it still has a file a round gave
  // back and a re-cut dropped. So the refusal names the cut by hand as well,
  // and the rebuild that records the cut after it.
  test('and without its reflog, read from its first commit, the same, the cut by hand named too', async () => {
    await forgetTheReflog(BRANCH);
    const before = await untouched(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    const { detail } = result.problems[0];
    assert.match(detail, new RegExp(`^${literal(BRANCH)} does not read as cut for slice #1 as the graph has it: it was cut with ${literal(THEME)}, which slice #1 does not hold\\.`));
    assert.match(detail, /With no record of the cut and none in its reflog, the cut is read as its first commit over its base/);
    assert.match(detail, new RegExp(`Cut the branch for the slice first — pdkit slice materialize --issue ${ISSUE} --slice 1 --subject "<…>" --force — then cut again\\.`));
    assert.match(
      detail,
      new RegExp(
        `If a round on it added ${literal(THEME)} and an amend or a squash folded it into that commit, or a round gave ${literal(THEME)} back, ` +
          `a re-cut dropped it and a later round changed it again, ${literal(THEME)} joins slice #1 by hand: ` +
          `pdkit slice show --issue ${ISSUE} --json > <cut\\.json>, ${literal(THEME)} put in the slice's files, and ` +
          `pdkit slice set --issue ${ISSUE} --from <cut\\.json> --ref ${literal(BRANCH)}\\. ` +
          'Then a rebuild records the cut, so that a file a re-cut drops no longer reads as one the cut wrote: ' +
          `${literal(`pdkit slice materialize --issue ${ISSUE} --slice 1 --subject "<…>" --force`)}$`,
      ),
    );
    assert.deepEqual(await untouched(ISSUE, [BRANCH, working(ISSUE)]), before);
  });
});

describe('a real give-back is still one', () => {
  const ISSUE = 4696;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 971 }]);
  });

  // No commit on the branch touches the file any more: the squash folded the
  // give-back away. The record of the cut says the branch had it.
  test('folded into a squash made in place, it leaves the slice', async () => {
    await git(['checkout', 'main', '--', THEME], repo);
    await commitAll(repo, 'revert(ui): keep the light theme');
    await git(['reset', '--soft', await git(['merge-base', 'main', BRANCH], repo)], repo);
    await git(['commit', '-q', '-m', 'feat(main): exec takes a theme'], repo);

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes[0].lost, [THEME]);
    assert.deepEqual(result.graph.slices[0].files, [EXEC]);
  });

  // Given back, it is no longer the cut's: a round that changes it again adds
  // it, and the re-cut takes it in, rather than reading the branch as cut for
  // another slice.
  test('changed again by a later round, it is taken back in', async () => {
    await writeFiles(repo, { [THEME]: DARKER });
    await commitAll(repo, 'feat(ui): a darker theme after all');

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes[0].gained, [THEME]);
    assert.deepEqual(result.graph.slices[0].files, [EXEC, THEME].sort());
  });

  // Taken in, the file is no cut's. Given back again, the give-back folded into
  // a squash, nothing shows the branch had it, and it reads as a branch cut
  // for other files. A rebuild for the slice would put the file back, so the
  // refusal names the way by hand beside it.
  test('taken in, given back again and folded into a squash: refused, naming the cut by hand beside the rebuild', async () => {
    await git(['checkout', 'main', '--', THEME], repo);
    await commitAll(repo, 'revert(ui): no darker theme either');
    await git(['reset', '--soft', await git(['merge-base', 'main', BRANCH], repo)], repo);
    await git(['commit', '-q', '-m', 'feat(main): exec takes a theme'], repo);
    const before = await untouched(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    const { detail } = result.problems[0];
    assert.match(
      detail,
      new RegExp(
        `^${literal(BRANCH)} was not cut for slice #1 as the graph has it: no commit on it since it forks changes ${literal(THEME)}, ` +
          "which slice #1 holds, and its cut did not write it\\. The cut is read from the slice's record of it",
      ),
    );
    assert.match(
      detail,
      new RegExp(
        `If a round on it gave ${literal(THEME)} back and a squash folded that away, ${literal(THEME)} leaves slice #1 by hand: ` +
          `pdkit slice show --issue ${ISSUE} --json > <cut\\.json>, ${literal(THEME)} taken out of the slice's files, and ` +
          `pdkit slice set --issue ${ISSUE} --from <cut\\.json> --ref ${literal(BRANCH)}$`,
      ),
    );
    assert.deepEqual(await untouched(ISSUE, [BRANCH, working(ISSUE)]), before);
  });
});

// A branch cut before materialize kept a record of the cut. Its cut was read
// from its first commit over its base, into which a squash made in place
// folds what came after: the give-back leaves no commit, and that commit no
// longer shows the cut wrote the file. Its reflog still has the cut as made.
describe('a branch cut before the record, its give-back folded into a squash made in place', () => {
  const ISSUE = 4697;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;
  let cut;

  before(async () => {
    cut = await squashedGiveBack(ISSUE, 981);
  });

  test('its reflog has the cut, which wrote the file: it leaves the slice, and the cut is recorded without it', async () => {
    const fork = await git(['merge-base', 'main', BRANCH], repo);

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes[0].lost, [THEME]);
    assert.deepEqual(result.graph.slices[0].files, [EXEC]);
    assert.deepEqual(result.recorded, [{ index: 1, commit: cut, read: 'reflog' }]);
    assert.deepEqual(result.unrecorded, []);
    assert.deepEqual(result.graph.slices[0].materialized, { commit: cut, base: fork, files: { [EXEC]: await git(['rev-parse', `${cut}:${EXEC}`], repo) } });
    assert.deepEqual((await slice.read(ISSUE, { home })).slices[0].materialized, result.graph.slices[0].materialized);
  });
});

// A fresh clone has no reflog for the branch, and git expires one. Nothing is
// left to say the branch had the file, and nothing tells a give-back from a
// branch cut for other files.
describe('a give-back folded into a squash on a branch cut before the record, its reflog gone', () => {
  const ISSUE = 4698;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;

  before(async () => {
    await squashedGiveBack(ISSUE, 982);
    await forgetTheReflog(BRANCH);
  });

  test('refused, naming the cut by hand as well as the rebuild, with nothing moved', async () => {
    const before = await untouched(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    const { detail } = result.problems[0];
    assert.match(
      detail,
      new RegExp(
        `^${literal(BRANCH)} does not read as cut for slice #1 as the graph has it: no commit on it since it forks changes ${literal(THEME)}, ` +
          'which slice #1 holds, and its cut did not write it\\. With no record of the cut and none in its reflog, the cut is read as its ' +
          'first commit over its base',
      ),
    );
    assert.match(detail, new RegExp(`pdkit slice materialize --issue ${ISSUE} --slice 1 --subject "<…>" --force`));
    assert.match(
      detail,
      new RegExp(
        `If a round on it gave ${literal(THEME)} back and a squash folded that away, ${literal(THEME)} leaves slice #1 by hand: ` +
          `pdkit slice show --issue ${ISSUE} --json > <cut\\.json>, ${literal(THEME)} taken out of the slice's files, and ` +
          `pdkit slice set --issue ${ISSUE} --from <cut\\.json> --ref ${literal(BRANCH)}$`,
      ),
    );
    assert.deepEqual(await untouched(ISSUE, [BRANCH, working(ISSUE)]), before);
  });
});

// A round gives a file back and the re-cut drops it; a later round changes it
// again. With no record to take the file out of, the cut read from the branch
// still wrote it, and the branch read as cut for another slice. The first
// re-cut records the cut it read from the reflog, without what it gave back.
describe('a branch cut before the record: a file given back, dropped, and changed again', () => {
  const ISSUE = 4699;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;
  let cut;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 991 }]);
    await forgetTheCut(ISSUE);
    cut = await git(['rev-parse', BRANCH], repo);
  });

  test('the first re-cut drops it, and records the cut from its reflog without it', async () => {
    await git(['checkout', 'main', '--', THEME], repo);
    await commitAll(repo, 'revert(ui): keep the light theme');

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes[0].lost, [THEME]);
    assert.deepEqual(result.recorded, [{ index: 1, commit: cut, read: 'reflog' }]);
    assert.deepEqual(result.unrecorded, []);
    assert.deepEqual(Object.keys(result.graph.slices[0].materialized.files), [EXEC]);
    const [entry] = await journal.read({ issue: ISSUE, event: 'slices-recut' }, { home });
    assert.match(entry.detail, new RegExp(`; #1 cut recorded from its reflog, ${cut.slice(0, 12)}`));
    assert.doesNotMatch(entry.detail, /not recorded/);
  });

  test('changed again by a later round, it is taken back in, and the record stays', async () => {
    const recorded = (await slice.read(ISSUE, { home })).slices[0].materialized;
    await writeFiles(repo, { [THEME]: DARKER });
    await commitAll(repo, 'feat(ui): a darker theme after all');

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes[0].gained, [THEME]);
    assert.deepEqual(result.graph.slices[0].files, [EXEC, THEME].sort());
    assert.deepEqual(result.recorded, []);
    assert.deepEqual(result.graph.slices[0].materialized, recorded);
  });
});

// Without the reflog, the cut is read from the branch's first commit over its
// base, and no record is written from there: an amend or a squash may have
// folded a round into that commit, and a record would make that claim
// permanent. Until the cut is recorded, the first commit still says the cut
// wrote a file the re-cut dropped, and a later round's change to it reads as
// a branch cut for other files. The re-cut says so, and names the rebuild
// that records the cut; the refusal, once a later round changed the file,
// names the way on that ends with the same rebuild.
describe('a file given back, dropped, and changed again on a branch cut before the record, its reflog gone', () => {
  const ISSUE = 4700;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;
  const REBUILD = `pdkit slice materialize --issue ${ISSUE} --slice 1 --subject "<…>" --force`;
  let cut;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 1001 }]);
    await forgetTheCut(ISSUE);
    await forgetTheReflog(BRANCH);
    cut = await git(['rev-parse', BRANCH], repo);
  });

  test('the first re-cut drops the file given back, records no cut, and says so in one line, naming the rebuild', async () => {
    await git(['checkout', 'main', '--', THEME], repo);
    await commitAll(repo, 'revert(ui): keep the light theme');

    const { stdout } = await promisify(execFile)(process.execPath, [BIN, 'slice', 're-cut', '--issue', String(ISSUE)], {
      cwd: repo,
      env: { ...process.env, PDKIT_HOME: home },
      encoding: 'utf8',
    });

    assert.match(stdout, new RegExp(`#1 read from ${literal(BRANCH)} at [0-9a-f]{12}: -${literal(THEME)}\n`));
    const said = stdout.split('\n').filter((line) => line.includes('record'));
    assert.deepEqual(said, [
      `  #1 has no record of its cut, and its reflog does not have it: the cut read from its first commit over its base, ${cut.slice(0, 12)}, ` +
        `is not recorded. ${THEME}, given back and dropped here, is refused if a later round changes it again, until a rebuild where the ` +
        `branch stands records the cut: ${REBUILD}`,
    ]);
    const stored = await slice.read(ISSUE, { home });
    assert.deepEqual(stored.slices[0].files, [EXEC]);
    assert.equal(stored.slices[0].materialized, undefined);
    const [entry] = await journal.read({ issue: ISSUE, event: 'slices-recut' }, { home });
    assert.match(entry.detail, new RegExp(`; #1 cut not in its reflog, read from its first commit over its base, ${cut.slice(0, 12)}: not recorded`));
    assert.doesNotMatch(entry.detail, /cut recorded/);
  });

  test('changed again by a later round, it is refused, naming it joined by hand and the rebuild that records the cut, with nothing moved', async () => {
    await writeFiles(repo, { [THEME]: DARKER });
    await commitAll(repo, 'feat(ui): a darker theme after all');
    const before = await untouched(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    const { detail } = result.problems[0];
    assert.match(
      detail,
      new RegExp(
        `^${literal(BRANCH)} does not read as cut for slice #1 as the graph has it: it was cut with ${literal(THEME)}, which slice #1 does not hold\\. ` +
          'With no record of the cut and none in its reflog, the cut is read as its first commit over its base',
      ),
    );
    assert.match(
      detail,
      new RegExp(
        `, or a round gave ${literal(THEME)} back, a re-cut dropped it and a later round changed it again, ${literal(THEME)} joins slice #1 by hand: ` +
          `pdkit slice show --issue ${ISSUE} --json > <cut\\.json>, ${literal(THEME)} put in the slice's files, and ` +
          `pdkit slice set --issue ${ISSUE} --from <cut\\.json> --ref ${literal(BRANCH)}\\. ` +
          `Then a rebuild records the cut, so that a file a re-cut drops no longer reads as one the cut wrote: ${literal(REBUILD)}$`,
      ),
    );
    assert.deepEqual(await untouched(ISSUE, [BRANCH, working(ISSUE)]), before);
  });

  // The way on, as the refusal names it: the file joins the slice by hand,
  // read from the branch, and the rebuild records the cut with it. The
  // rebuild alone comes too late here: the branch holds the later round's
  // change, which the change set lacks.
  test('after that way, the file is the slice’s, the cut is recorded, and the re-cut reads the branch', async () => {
    const early = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, subject: 'feat(main): exec takes a theme', force: true, home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(early.ok, false);
    assert.match(early.error, new RegExp(`^${literal(BRANCH)} holds work the change set does not`));
    assert.deepEqual(early.work.map((entry) => entry.path), [THEME]);

    const proposal = { ...(await slice.read(ISSUE, { home })), problems: [] };
    proposal.slices = [{ ...proposal.slices[0], files: [EXEC, THEME] }];
    const set = await slice.set({
      issue: ISSUE,
      config: config(),
      home,
      facts: await slice.facts({ issue: ISSUE, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), ref: BRANCH }),
      proposal,
    });
    assert.equal(set.ok, true, JSON.stringify(set.problems));
    const tip = await git(['rev-parse', BRANCH], repo);
    const rebuilt = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, subject: 'feat(main): exec takes a theme', force: true, home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(await git(['diff', tip, BRANCH], repo), '');
    assert.deepEqual(Object.keys((await slice.read(ISSUE, { home })).slices[0].materialized.files).sort(), [EXEC, THEME].sort());

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.graph.slices[0].files, [EXEC, THEME].sort());
    assert.deepEqual(result.recorded, []);
    assert.deepEqual(result.unrecorded, []);
  });
});

// The way the re-cut names when it records no cut, taken right after it: the
// rebuild records the cut without the file the re-cut dropped, and a later
// round that changes that file again adds it.
describe('a file given back and dropped on a branch cut before the record, its reflog gone, the cut recorded by the rebuild the re-cut names', () => {
  const ISSUE = 4706;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 1061 }]);
    await forgetTheCut(ISSUE);
    await forgetTheReflog(BRANCH);
    await git(['checkout', 'main', '--', THEME], repo);
    await commitAll(repo, 'revert(ui): keep the light theme');
  });

  test('the re-cut drops the file and records no cut', async () => {
    const cut = await git(['rev-parse', `${BRANCH}~1`], repo);

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes[0].lost, [THEME]);
    assert.deepEqual(result.recorded, []);
    assert.deepEqual(
      result.unrecorded.map((entry) => ({ index: entry.index, commit: entry.commit, dropped: entry.dropped })),
      [{ index: 1, commit: cut, dropped: [THEME] }],
    );
    assert.equal(result.graph.slices[0].materialized, undefined);
  });

  test('the rebuild records the cut without it, and a later round that changes it again adds it', async () => {
    const tip = await git(['rev-parse', BRANCH], repo);
    const rebuilt = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, subject: 'feat(main): exec takes a theme', force: true, home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(await git(['diff', tip, BRANCH], repo), '');
    assert.deepEqual(Object.keys((await slice.read(ISSUE, { home })).slices[0].materialized.files), [EXEC]);

    await writeFiles(repo, { [THEME]: DARKER });
    await commitAll(repo, 'feat(ui): a darker theme after all');
    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes[0].gained, [THEME]);
    assert.deepEqual(result.graph.slices[0].files, [EXEC, THEME].sort());
  });
});

// The refusals of branches cut for other files hold once a re-cut has
// recorded the cuts of branches cut before the record: the records travel
// with the slices that keep their branches, as materialize's do.
describe('a split approved after a re-cut recorded the cuts of branches cut before the record', () => {
  const ISSUE = 4701;
  const FIRST = `DESKTOP-${ISSUE}/1-theme`;
  const SECOND = `DESKTOP-${ISSUE}/2-theme-spec`;
  const branches = () => [FIRST, SECOND, working(ISSUE)];

  before(async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      files: { ...CUT, [UI_SPEC]: SPEC },
      slices: [
        { slug: 'theme', title: 'a theme for exec', files: [EXEC, THEME] },
        { slug: 'theme-spec', title: 'the theme, tested', files: [UI_SPEC] },
      ],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat: a theme for exec', pr: 1011 },
      { index: 2, subject: 'test(ui): the theme', pr: 1012 },
    ]);
    await forgetTheCut(ISSUE);

    const first = await recut(ISSUE);
    assert.equal(first.ok, true, JSON.stringify(first.problems));
    assert.deepEqual(first.recorded.map((entry) => [entry.index, entry.read]), [
      [1, 'reflog'],
      [2, 'reflog'],
    ]);
    assert.deepEqual(first.graph.slices.map((entry) => Object.keys(entry.materialized.files).sort()), [[EXEC, THEME].sort(), [UI_SPEC]]);

    const proposal = { ...(await slice.read(ISSUE, { home })), problems: [] };
    proposal.slices = [
      { ...proposal.slices[0], files: [EXEC] },
      { ...proposal.slices[1], files: [THEME, UI_SPEC] },
    ];
    const set = await slice.set({
      issue: ISSUE,
      config: config(),
      home,
      facts: await slice.facts({ issue: ISSUE, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), ref: working(ISSUE) }),
      proposal,
    });
    assert.equal(set.ok, true, JSON.stringify(set.problems));
    for (const [to, extra] of [
      ['sliced', { reason: 'review asked for main and ui apart' }],
      ['slices-approved', { approvedBy: 'the owner' }],
    ]) {
      const moved = await state.transition(ISSUE, to, { home, ...extra });
      assert.equal(moved.ok, true, moved.error);
    }
  });

  test('read together, both branches are refused for what they are, with nothing moved', async () => {
    const before = await untouched(ISSUE, branches());

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale', 'stale']);
    assert.match(result.problems[0].detail, new RegExp(`^${literal(FIRST)} was not cut for slice #1 as the graph has it: it was cut with ${literal(THEME)}, which slice #1 no longer holds`));
    assert.match(
      result.problems[1].detail,
      new RegExp(`^${literal(SECOND)} was not cut for slice #2 as the graph has it: no commit on it since it forks changes ${literal(THEME)}, which slice #2 holds`),
    );
    assert.deepEqual(await untouched(ISSUE, branches()), before);
  });

  test('read alone, the slice given the file is refused, with nothing moved', async () => {
    const before = await untouched(ISSUE, branches());

    const result = await recut(ISSUE, { index: 2 });

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    assert.deepEqual(await untouched(ISSUE, branches()), before);
  });
});

// The other way round: a round's file amended into the commit the cut made.
// Read as the branch's first commit, the cut wrote it, and the branch read as
// cut for another slice. Its reflog has the cut as it was made.
describe('a branch cut before the record, a file a round added amended into the cut’s commit', () => {
  const ISSUE = 4702;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 1021 }]);
    await forgetTheCut(ISSUE);
    await writeFiles(repo, { [UI_SPEC]: SPEC });
    await git(['add', '-A'], repo);
    await git(['commit', '-q', '--amend', '--no-edit'], repo);
  });

  test('its reflog has the cut, which did not write it: it is taken in', async () => {
    assert.equal(await git(['rev-list', '--count', `main..${BRANCH}`], repo), '1');

    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes[0].gained, [UI_SPEC]);
    assert.deepEqual(result.graph.slices[0].files, [EXEC, THEME, UI_SPEC].sort());
    assert.deepEqual(Object.keys(result.graph.slices[0].materialized.files).sort(), [EXEC, THEME].sort());
  });
});

describe('a file a round added amended into the cut’s commit on a branch cut before the record, its reflog gone', () => {
  const ISSUE = 4703;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 1031 }]);
    await forgetTheCut(ISSUE);
    await writeFiles(repo, { [UI_SPEC]: SPEC });
    await git(['add', '-A'], repo);
    await git(['commit', '-q', '--amend', '--no-edit'], repo);
    await forgetTheReflog(BRANCH);
  });

  test('its first commit stands for the cut: refused, naming the cut by hand, with nothing moved', async () => {
    const before = await untouched(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    assert.match(
      result.problems[0].detail,
      new RegExp(
        `If a round on it added ${literal(UI_SPEC)} and an amend or a squash folded it into that commit, or a round gave ${literal(UI_SPEC)} back, ` +
          `a re-cut dropped it and a later round changed it again, ${literal(UI_SPEC)} joins slice #1 by hand: `,
      ),
    );
    assert.deepEqual(await untouched(ISSUE, [BRANCH, working(ISSUE)]), before);
  });
});

// Materialize puts a branch back where it was when a rebuild stops partway.
// The commits the rebuild made before it stopped stay in the reflog, after a
// start that reads like a cut, and read as one, the branch had the file the
// first of them wrote: a branch cut for other files would give it up as a
// give-back, and its commit, keeping another file, would not stand empty.
describe('a rebuild put back partway, on a branch cut before the record for other files', () => {
  const ISSUE = 4704;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;
  const SUBJECTS = ['feat(ui): a dark theme, tested', 'feat(main): exec takes a theme'];

  before(async () => {
    await approvedIssue(ISSUE, {
      files: { [EXEC]: CUT[EXEC], [UI_SPEC]: SPEC },
      slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, UI_SPEC] }],
    });
    await published(ISSUE, [{ index: 1, subject: SUBJECTS[1], pr: 1041 }]);
    await forgetTheCut(ISSUE);

    // The theme joins the work and the slice, beside its test in a commit of
    // their own ahead of exec's: a cut set by hand, and approved.
    await git(['checkout', working(ISSUE)], repo);
    await writeFiles(repo, { [THEME]: CUT[THEME] });
    await commitAll(repo, 'feat(ui): a dark theme');
    const proposal = { ...(await slice.read(ISSUE, { home })), problems: [] };
    proposal.slices = [
      {
        ...proposal.slices[0],
        files: [EXEC, THEME, UI_SPEC],
        commits: [
          { subject: SUBJECTS[0], files: [THEME, UI_SPEC] },
          { subject: SUBJECTS[1], files: [EXEC] },
        ],
      },
    ];
    const set = await slice.set({
      issue: ISSUE,
      config: config(),
      home,
      facts: await slice.facts({ issue: ISSUE, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), ref: working(ISSUE) }),
      proposal,
    });
    assert.equal(set.ok, true, JSON.stringify(set.problems));
    for (const [to, extra] of [
      ['sliced', { reason: 'the theme belongs with exec' }],
      ['slices-approved', { approvedBy: 'the owner' }],
    ]) {
      const moved = await state.transition(ISSUE, to, { home, ...extra });
      assert.equal(moved.ok, true, moved.error);
    }

    // A commit hook refuses exec's commit: the rebuild stops after the theme's,
    // and materialize puts the branch back.
    const hooks = join(repo, '.fixture-hooks');
    await mkdir(hooks, { recursive: true });
    await writeFile(join(hooks, 'commit-msg'), `#!/bin/sh\n! grep -qF '${SUBJECTS[1]}' "$1"\n`, { mode: 0o755 });
    await git(['config', 'core.hooksPath', '.fixture-hooks'], repo);
    try {
      const made = await slice.materialize({ issue: ISSUE, index: 1, repoRoot: repo, force: true, home, config: config(), settled: await settledOf(ISSUE) });
      assert.equal(made.ok, false);
      assert.match(made.error, /is back on/);
    } finally {
      await git(['config', '--unset', 'core.hooksPath'], repo);
      await rm(hooks, { recursive: true, force: true });
    }
    const subjects = (await git(['log', '--walk-reflogs', '--format=%gs', `refs/heads/${BRANCH}`], repo)).split('\n');
    assert.deepEqual(subjects.slice(0, 2).map((subject) => subject.replace(/ [0-9a-f]{40}$/, '')), ['reset: moving to', `commit: ${SUBJECTS[0]}`]);
  });

  test('the cut it began is not read as the branch’s: refused, with nothing moved', async () => {
    const before = await untouched(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
    assert.match(
      result.problems[0].detail,
      new RegExp(`^${literal(BRANCH)} does not read as cut for slice #1 as the graph has it: no commit on it since it forks changes ${literal(THEME)}, which slice #1 holds`),
    );
    assert.deepEqual(await untouched(ISSUE, [BRANCH, working(ISSUE)]), before);
  });
});

// A fresh clone checks a slice's branch out from the ref that holds it, work
// and all: its reflog starts there, on a commit that is no base, and the first
// commit after it is a round's.
describe('a branch cut before the record, checked out from a ref that held the work', () => {
  const ISSUE = 4705;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;
  let cut;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 1051 }]);
    await forgetTheCut(ISSUE);
    cut = await git(['rev-parse', BRANCH], repo);
    await git(['checkout', working(ISSUE)], repo);
    await git(['branch', '-D', BRANCH], repo);
    await git(['checkout', '-b', BRANCH, cut], repo);

    await writeFiles(repo, { [UI_SPEC]: SPEC });
    await commitAll(repo, 'test(ui): the theme, as the reviewer asked');
  });

  // The cut is read from the branch's first commit, which is the cut here, and
  // no record is written from there; the re-cut says so.
  test('the round after the checkout is no cut: its file is taken in, and no cut is recorded from the branch', async () => {
    const result = await recut(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.deepEqual(result.changes[0].gained, [UI_SPEC]);
    assert.deepEqual(result.recorded, []);
    assert.deepEqual(
      result.unrecorded.map((entry) => ({ index: entry.index, commit: entry.commit, dropped: entry.dropped })),
      [{ index: 1, commit: cut, dropped: [] }],
    );
    assert.match(
      result.unrecorded[0].detail,
      new RegExp(
        `^#1 has no record of its cut, and its reflog does not have it: the cut read from its first commit over its base, ${cut.slice(0, 12)}, ` +
          'is not recorded\\. A file that commit wrote, given back and dropped by a re-cut, is refused if a later round changes it again, ' +
          `until a rebuild where the branch stands records the cut: ${literal(`pdkit slice materialize --issue ${ISSUE} --slice 1 --subject "<…>" --force`)}$`,
      ),
    );
    assert.equal(result.graph.slices[0].materialized, undefined);
  });
});
