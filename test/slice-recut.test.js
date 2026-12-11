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
import { readFile, rm } from 'node:fs/promises';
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
    assert.match(detail, new RegExp(`${BRANCH} was not cut for slice #1 as the graph has it: it never changed ${THEME.replaceAll('/', '\\/')}`));
    assert.match(detail, new RegExp(`pdkit slice materialize --issue ${ISSUE} --slice 1 --force`));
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
    assert.match(result.problems[0].detail, new RegExp(`${SECOND} was not cut for slice #2 as the graph has it: it never changed ${THEME.replaceAll('/', '\\/')}`));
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

  // A branch cut before the record has its cut read from its first commit over
  // its base, as a rebuild reads it.
  test('without the record of its cut, read from its first commit, the same', async () => {
    const path = join('issues', String(ISSUE), 'slices.json');
    const graph = JSON.parse(await readFile(join(home, path), 'utf8'));
    for (const entry of graph.slices) delete entry.materialized;
    await writeFiles(home, { [path]: `${JSON.stringify(graph, null, 2)}\n` });
    const before = await untouched(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await recut(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(result.problems.map((problem) => problem.check), ['stale']);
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
});
