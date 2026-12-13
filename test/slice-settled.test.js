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

// Contract for a slice stacked on one whose pull request merged or closed:
// one answer, `standingOf` in lib/slice/graph.js through the facade, to where
// it stands and what it is measured against, asked by every consumer — slice
// verify, preflight and its e2e-stability, drift, the files a stack ships, the
// cascade, the base a pull request opens against, the re-cut and the rebuild —
// so that no two of them can disagree.
//
// Upstream merges slices one at a time. Merged, a slice's change is upstream's,
// under another commit when it was squashed, and its branch stands where it was
// cut, or is gone. Closed unmerged, its work will not land. Either way the
// branch below is no longer the stack's. The re-cut and the rebuild knew; every
// other consumer still took that branch as the stacked slice's base: verify
// built the merged slice and refused a slice /pd:resume had moved onto upstream
// past the merge, preflight and the files a stack ships read upstream's commits
// as the slice's own, drift reported as drift what the branch already held, the
// cascade put the slice back on the merged one, and `pr create` refused a slice
// whose slice below had merged with the sentence that said to merge it first.
//
// Each describe is one way a stack stands once the slice below settled: on the
// merged slice's end; moved onto upstream past the merge; merged with a merge
// commit, which keeps the slice below's commits; on a closed slice; with the
// branch below deleted; with nothing to say where the slice below ended,
// refused rather than guessed, and with the branch's reflog to say it. A stack
// whose slice below is open is the last, and nothing in it changed.
//
// And what `pdkit next` names from `pr-open` for each of them — beside the
// next slice of a graph none of whose slices settled — held to what `pr
// create` answers: the step its refusal names, or /pd:pr where it would open.

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed } from './helpers/audit-review.js';
import { emits } from './helpers/commands.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { cleanup, commitAll, git, initRepo, packageMap, seedWorkspace, writeFiles, writeTask } from './helpers/repo-fixture.js';
import { validationFinished } from './helpers/validation-record.js';
import * as drift from '../lib/drift.js';
import * as gate from '../lib/gate.js';
import { nextContext } from '../lib/next-context.js';
import * as pr from '../lib/pr.js';
import { loadChecks, prepare, run } from '../lib/preflight/index.js';
import { pullRequestBase } from '../lib/publishing.js';
import * as slice from '../lib/slice.js';
import * as state from '../lib/state.js';
import * as validation from '../lib/validation.js';

const POSIX = { skip: process.platform === 'win32' ? 'the gh stub is a shell script' : false };
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');

const EXEC = 'packages/main/src/exec.ts';
const LONG = 'packages/main/src/long.ts';
const SPEC = 'tests/playwright/src/specs/long.spec.ts';
const THEME = 'packages/ui/src/theme.ts';

/**
 * A file long enough that upstream can change one line of it and a slice
 * another, each applying over the other.
 *
 * @param {Record<number, string>} [changes]  line number → its text
 */
const lines = (changes = {}) =>
  `${['// SPDX-License-Identifier: Apache-2.0', ...Array.from({ length: 20 }, (_, i) => changes[i + 1] ?? `export const line${i + 1} = ${i + 1};`)].join('\n')}\n`;

const EXEC_CUT = '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme; }\n';
const EXEC_FIX = '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme.trim(); }\n';
const LONG_CUT = lines({ 2: 'export const line2 = "two";' });
const SPEC_CUT = '// SPDX-License-Identifier: Apache-2.0\ntest("line two", async () => {});\n';
const THEME_CUT = '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "dark";\n';
const UPSTREAM_19 = { 19: 'export const line19 = "upstream";' };

const CUT = { [EXEC]: EXEC_CUT, [LONG]: LONG_CUT };
const STACK = [
  { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
  { slug: 'main-long', title: 'line two', files: [LONG], baseSlice: 1 },
];

const CONFIG = {
  repo: { base_branch: 'main', package_manager: 'npm' },
  branches: { single: 'DESKTOP-{issue}/{slug}', sliced: 'DESKTOP-{issue}/{index}-{slug}' },
  slicing: { strategy: 'prefer-independent', max_files_per_slice: 12, layer_order: ['main', 'ui', 'tests'], verify: { worktree: 'reuse', install: 'never' } },
  worktrees: { root: null, copy_files: [] },
};

/** What `pr create` and `publish` read: the pull request opens upstream, from a fork. */
const GH_CONFIG = { repo: { upstream: 'podman-desktop/podman-desktop', fork: 'contributor1/podman-desktop', base_branch: 'main' } };

let repo;
let home;
let trees;
let stubs;
let log;
let savedPath;
const config = () => ({ ...CONFIG, worktrees: { ...CONFIG.worktrees, root: trees } });

before(async () => {
  repo = await initRepo('pdkit-settled-');
  home = await initRepo('pdkit-settled-home-');
  trees = join(repo, '..', `${basename(repo)}-trees`);
  // What a command loads: the same settings, so nothing it builds lands
  // outside the fixture.
  await writeFile(
    join(home, 'config.yaml'),
    [
      'repo:',
      '  base_branch: main',
      '  package_manager: npm',
      // Where `pdkit next` reads whether upstream has a slice's branch: in
      // the fork, as GH_CONFIG says.
      '  upstream: podman-desktop/podman-desktop',
      '  fork: contributor1/podman-desktop',
      'branches:',
      "  sliced: 'DESKTOP-{issue}/{index}-{slug}'",
      'slicing:',
      '  verify:',
      '    worktree: reuse',
      '    install: never',
      'worktrees:',
      `  root: '${trees}'`,
      '  copy_files: []',
      '',
    ].join('\n'),
  );

  await writeFile(join(home, 'package-map.json'), JSON.stringify(packageMap(repo), null, 2));

  await seedWorkspace(repo);
  await writeFiles(repo, { [LONG]: lines() });
  await commitAll(repo, 'chore: seed');

  stubs = await mkdtemp(join(tmpdir(), 'pdkit-settled-bin-'));
  log = join(stubs, 'calls.log');
  savedPath = process.env.PATH;
  process.env.PATH = `${stubs}:${savedPath}`;
});

after(async () => {
  process.env.PATH = savedPath;
  await cleanup(repo, home, trees, stubs);
});

beforeEach(async () => {
  await rm(log, { force: true });
});

/**
 * Put a `gh` on PATH that appends its argv to `log` and answers as told, as
 * test/publishing.test.js does.
 *
 * @param {{stdout?: string, stderr?: string, code?: number}} answer
 */
async function stubGh(answer) {
  const script =
    '#!/bin/sh\n' +
    `printf '%s\\n' "$*" >> '${log}'\n` +
    'if [ "$1" = pr ]; then cat > /dev/null; fi\n' +
    (answer.stdout ? `printf '%s\\n' '${answer.stdout}'\n` : '') +
    (answer.stderr ? `printf '%s\\n' '${answer.stderr}' >&2\n` : '') +
    `exit ${answer.code ?? 0}\n`;
  await writeFile(join(stubs, 'gh'), script);
  await chmod(join(stubs, 'gh'), 0o755);
}

/** Every argv the stub received, one string per call. */
async function calls() {
  try {
    return (await readFile(log, 'utf8')).split('\n').filter(Boolean);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/** @param {number} issue */
const working = (issue) => `DESKTOP-${issue}/work`;

/**
 * An issue whose change set is on its working branch, cut as `slices` and
 * approved, with the tree on the working branch.
 *
 * @param {number} issue
 * @param {{slices?: Array<object>, files?: Record<string, string>, hypothesis?: number}} [cut]  hypothesis: the slices the plan expects, two unless told
 */
async function approvedIssue(issue, cut = {}) {
  await git(['checkout', '-q', '-B', working(issue), 'main'], repo);
  await writeFiles(repo, cut.files ?? CUT);
  await commitAll(repo, 'feat: the whole change set');

  await approvablePlan(issue, { home, slices: cut.hypothesis ?? 2 });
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
    proposal: { strategy: 'prefer-independent', whyDeviates: undefined, slices: cut.slices ?? STACK },
  });
  assert.equal(set.ok, true, JSON.stringify(set.problems));

  await state.transition(issue, 'sliced', { home });
  const approved = await state.transition(issue, 'slices-approved', { home, approvedBy: 'the owner' });
  assert.equal(approved.ok, true, approved.error);
}

/**
 * Pull requests registered, the issue moved to `pr-open`.
 *
 * @param {number} issue
 * @param {Array<{index: number, branch: string, pr: number}>} entries
 */
async function opened(issue, entries) {
  for (const entry of entries) await pr.register({ issue, number: entry.pr, slice: entry.index, branch: entry.branch, base: 'main', home });
  await preflightGreen(issue, { home });
  for (const to of ['preflight-green', 'pr-open']) {
    const moved = await state.transition(issue, to, { home });
    assert.equal(moved.ok, true, moved.error);
  }
}

/**
 * Each slice cut into its branch by materialize, its pull request open.
 *
 * @param {number} issue
 * @param {Array<{index: number, subject: string, pr: number}>} slices
 */
async function published(issue, slices) {
  const entries = [];
  for (const entry of slices) {
    const made = await slice.materialize({ issue, index: entry.index, repoRoot: repo, subject: entry.subject, home, config: config() });
    assert.equal(made.ok, true, made.error);
    entries.push({ index: entry.index, branch: /** @type {string} */ (made.branch), pr: entry.pr });
  }
  await opened(issue, entries);
}

/**
 * Upstream squash-merges slice #1: its change is main's, under a commit of its
 * own, and the record says so.
 *
 * @param {number} issue
 * @param {number} number
 * @returns {Promise<string>} the commit upstream made
 */
async function squashMerged(issue, number) {
  await git(['checkout', '-q', 'main'], repo);
  await writeFiles(repo, { [EXEC]: EXEC_CUT });
  const made = await commitAll(repo, `feat(main): exec takes a theme (#${number})`);
  await pr.markMerged({ issue, number, home });
  return made;
}

/**
 * The slices whose pull requests merged or closed, as a command reads them
 * from prs.json and hands them over.
 *
 * @param {number} issue
 */
async function settledOf(issue) {
  return pr.settledSlices(await pr.read(issue, { home }), await slice.read(issue, { home }));
}

/**
 * The answer every consumer takes, asked directly.
 *
 * @param {number} issue
 * @param {number} index
 */
async function standing(issue, index) {
  const graph = await slice.read(issue, { home });
  const target = graph.slices.find((entry) => entry.index === index);
  return slice.standingOf(graph, target, { repoRoot: repo, config: config(), settled: await settledOf(issue) });
}

/**
 * The files a slice ships, as preflight's `e2e-stability` and `pdkit next`
 * read them.
 *
 * @param {number} issue
 * @param {number} index
 * @param {string} ref
 */
async function shipped(issue, index, ref) {
  const graph = await slice.read(issue, { home });
  const target = graph.slices.find((entry) => entry.index === index);
  return slice.filesShipped(graph, target, { repoRoot: repo, config: config(), ref, settled: await settledOf(issue) });
}

/** @param {number} issue */
function cascade(issue) {
  return settledOf(issue).then((settled) => slice.cascade({ issue, from: 1, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), settled }));
}

/**
 * @param {number} issue
 * @param {number} index
 */
async function verifySlice(issue, index) {
  return slice.verifySlice({ issue, index, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), settled: await settledOf(issue) });
}

/** @param {number} issue */
async function verifyAll(issue) {
  return slice.verifyAll({ issue, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), settled: await settledOf(issue) });
}

/** @param {number} issue */
async function recut(issue) {
  return slice.recut({ issue, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), settled: await settledOf(issue) });
}

/** @param {number} issue */
function measuredDrift(issue) {
  return drift.collect({ issue, repoRoot: repo, upstream: 'main', home, config: config() });
}

/**
 * What `pdkit next` names: the facts lib/next-context.js gathers, read from
 * the fixture as a checkout of the fork, and the line the machine writes.
 *
 * @param {number} issue
 */
async function nextLine(issue) {
  const record = await state.read(issue, { home });
  return state.nextStep(/** @type {any} */ (record), await nextContext(record, { home, cwd: repo }));
}

/**
 * `pdkit <args>` from the fixture, or from `cwd`, with its exit code.
 *
 * @param {string[]} args
 * @param {string} [cwd]
 */
async function pdkit(args, cwd = repo) {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, PDKIT_HOME: home },
      encoding: 'utf8',
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

/**
 * `pdkit <args>` in a tree of the issue's own, on `branch`, as a command that
 * checks branches out is held to: the main checkout stays on the base branch.
 *
 * @param {number} issue
 * @param {string} branch
 * @param {string[]} args
 */
async function inIssueTree(issue, branch, args) {
  const tree = join(trees, `DESKTOP-${issue}`);
  await git(['checkout', '-q', '--detach'], repo);
  await git(['worktree', 'add', '-q', tree, branch], repo);
  try {
    return await pdkit(args, tree);
  } finally {
    await git(['worktree', 'remove', '--force', tree], repo);
  }
}

/** Where `main` was, and back to it, for the next issue's upstream. */
async function resetMain(seed) {
  await git(['checkout', '-q', '--detach'], repo);
  await git(['branch', '-f', 'main', seed], repo);
}

describe('a slice stacked on one that merged, still on its end', () => {
  const ISSUE = 4721;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let lowerTip;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE, {
      files: { ...CUT, [SPEC]: SPEC_CUT },
      slices: [STACK[0], { ...STACK[1], files: [LONG, SPEC] }],
    });
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 931 },
      { index: 2, subject: 'feat(main): line two', pr: 932 },
    ]);
    lowerTip = await git(['rev-parse', LOWER], repo);
    await squashMerged(ISSUE, 931);
    await git(['checkout', '-q', UPPER], repo);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('one answer: it stands where the merged slice ended, which main does not have', async () => {
    assert.deepEqual(await standing(ISSUE, 2), {
      ok: true,
      base: lowerTip,
      kind: 'settled',
      below: { index: 1, pr: 931, state: 'merged', head: null },
      onBase: false,
      baseBranch: 'main',
      cut: true,
    });
  });

  test('verify keeps the merged slice as it is and builds none of it; the one above is verified where it stands', async () => {
    const kept = (await slice.read(ISSUE, { home })).slices[0];

    const result = await verifyAll(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.results));
    assert.deepEqual(
      result.results.map((entry) => [entry.index, entry.verdict]),
      [
        [1, 'kept'],
        [2, 'green'],
      ],
    );
    assert.deepEqual(result.results[0].kept, { pr: 931, state: 'merged' });
    assert.deepEqual((await slice.read(ISSUE, { home })).slices[0], kept, 'its record, every field of it: nothing was built');
    assert.equal(result.results[1].verification.baseCommit, lowerTip);
  });

  test('verify naming the merged slice is refused through the command, building nothing', async () => {
    const kept = (await slice.read(ISSUE, { home })).slices[0];

    const { code, stderr } = await pdkit(['slice', 'verify', '--issue', String(ISSUE), '--slice', '1']);

    assert.equal(code, 1);
    assert.match(stderr, /slice #1's pull request #931 merged: its record is kept as it is, and it is not built/);
    assert.deepEqual((await slice.read(ISSUE, { home })).slices[0], kept);
  });

  test('preflight measures it from where it stands, and says what it stands on', async () => {
    const context = await prepare({ issue: ISSUE, slice: 2, repoRoot: repo, home });

    assert.equal(context.problem, null, String(context.problem));
    assert.equal(context.base, lowerTip);
    assert.deepEqual(context.changedFiles, [LONG, SPEC]);
    assert.deepEqual(context.baseInfo.stands, { slice: 1, pr: 931, state: 'merged', onBase: false });
  });

  // Why a merged slice's files no longer count among the files the stack
  // ships: they are upstream's now, and a series of the e2e is not asked to run
  // again for upstream's changes, a merged slice's included.
  test("the files it ships are its own, and e2e-stability holds the series to them, not to the merged slice's", async () => {
    assert.deepEqual(await shipped(ISSUE, 2, UPPER), [LONG, SPEC]);

    const codified = await validation.codify({ issue: ISSUE, home, repoRoot: repo, spec: SPEC });
    assert.equal(codified.ok, true, codified.error);
    const ran = await validation.stability({
      issue: ISSUE,
      home,
      repoRoot: repo,
      runs: 3,
      config: { ...config(), preflight: { scripts: { e2e_spec: `${emits('1 passed\n')} {spec}` } } },
      head: await git(['rev-parse', 'HEAD'], repo),
      tree: await git(['rev-parse', 'HEAD^{tree}'], repo),
    });
    assert.equal(ran.ok, true, ran.error);

    const context = await prepare({ issue: ISSUE, slice: 2, repoRoot: repo, home });
    const [result] = (await run(context, await loadChecks(['e2e-stability']))).results;

    assert.equal(result.status, 'pass', result.summary);
    assert.match(result.summary, new RegExp(`which has the 2 file\\(s\\) ${UPPER.replaceAll('/', '\\/')} ships as the branch has them$`));
  });

  test('drift keeps the merged slice as it is, and measures the one above from where it stands', async () => {
    const report = await measuredDrift(ISSUE);
    const [first, second] = report.units;

    assert.deepEqual(first.kept, { pr: 931, state: 'merged' });
    assert.equal(first.branchPoint, null);
    assert.deepEqual(first.commits, [], "the merge is no drift of the merged slice's");
    assert.equal(second.base, lowerTip);
    assert.equal(second.branchPoint, lowerTip);
    assert.deepEqual(second.commits, []);
    assert.match(drift.format(report), new RegExp(`slice #1 \\(${LOWER.replaceAll('/', '\\/')}\\): #931 merged — kept as it is, its files upstream's now: nothing is measured`));
    assert.match(drift.format(report), /#1 below it merged \(#931\): measured from where the branch stands, where #1 ended/);
  });

  test('the cascade restacks nothing onto the merged slice, and names /pd:resume', async () => {
    const before = await git(['rev-parse', UPPER], repo);

    const result = await cascade(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.results));
    assert.deepEqual(result.rebased, []);
    assert.deepEqual(result.kept, [1]);
    assert.deepEqual(result.held.map((entry) => entry.index), [2]);
    assert.equal(
      result.held[0].detail,
      `#2 stands on #1, whose pull request #931 merged: the cascade restacks nothing onto it; /pd:resume ${ISSUE} moves #2 onto main past the merge`,
    );
    assert.equal(await git(['rev-parse', UPPER], repo), before);

    const { code, stdout, stderr } = await inIssueTree(ISSUE, UPPER, ['slice', 'cascade', '--issue', String(ISSUE), '--from', '1']);
    assert.equal(code, 0, `${stdout}${stderr}`);
    assert.match(stdout, /#1 is kept as it is: #931 merged/);
    assert.match(stdout, /#2 stands on #1, whose pull request #931 merged: the cascade restacks nothing onto it; \/pd:resume 4721 moves #2 onto main past the merge/);
    assert.equal(await git(['rev-parse', UPPER], repo), before);
  });

  // GitHub compares a pull request with its base from where the two fork. The
  // merge was squashed, so main does not have the commits the branch stands
  // on, and the pull request would carry them as well as its own.
  test('its pull request is refused against main, naming /pd:resume, and upstream is not asked', POSIX, async () => {
    await stubGh({ stdout: LOWER });

    const result = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });

    assert.equal(result.ok, false);
    assert.match(
      result.error,
      new RegExp(
        `^${UPPER.replaceAll('/', '\\/')} stands on ${lowerTip.slice(0, 12)}, where slice #1 ended, and #931 merged: main does not have that commit, ` +
          "so a pull request against main would carry slice #1's commits as well as its own",
      ),
    );
    assert.match(result.error, /\/pd:resume 4721 moves the branch onto main past the merge, and this runs again from there/);
    assert.deepEqual(await calls(), []);

    const named = await pullRequestBase({ issue: ISSUE, branch: UPPER, base: 'main', config: GH_CONFIG, home, repoRoot: repo });
    assert.equal(named.ok, false, 'main named by hand is the same measurement');
    assert.match(named.error, /would carry slice #1's commits/);
  });
});

describe('a slice stacked on one that merged, moved onto upstream past the merge', () => {
  const ISSUE = 4722;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let upstream;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 933 },
      { index: 2, subject: 'feat(main): line two', pr: 934 },
    ]);
    const lowerTip = await git(['rev-parse', LOWER], repo);

    // Upstream: somebody else's change to the slice's file, then #933.
    await git(['checkout', '-q', 'main'], repo);
    await writeFiles(repo, { [LONG]: lines(UPSTREAM_19) });
    await commitAll(repo, 'refactor(main): upstream changed line 19');
    upstream = await squashMerged(ISSUE, 933);

    // As /pd:resume moves it: its own commits, onto main past the merge.
    await git(['rebase', '--quiet', '--onto', 'main', lowerTip, UPPER], repo);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('one answer: it stands where it forks from main, past the merge', async () => {
    const answer = await standing(ISSUE, 2);

    assert.equal(answer.ok, true, answer.error);
    assert.equal(answer.base, upstream);
    assert.equal(answer.onBase, true);
  });

  test('verify builds it where it stands, not refused for leaving the merged slice', async () => {
    const result = await verifySlice(ISSUE, 2);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.verification.baseCommit, upstream);
  });

  test("preflight and the files it ships are its own: none of upstream's commits", async () => {
    const context = await prepare({ issue: ISSUE, slice: 2, repoRoot: repo, home });

    assert.equal(context.problem, null, String(context.problem));
    assert.equal(context.base, upstream);
    assert.deepEqual(context.changedFiles, [LONG]);
    assert.deepEqual(context.baseInfo.stands, { slice: 1, pr: 933, state: 'merged', onBase: true });
    assert.deepEqual(await shipped(ISSUE, 2, UPPER), [LONG]);
  });

  test('drift reads nothing the branch already holds', async () => {
    const [, second] = (await measuredDrift(ISSUE)).units;

    assert.equal(second.branchPoint, upstream);
    assert.deepEqual(second.commits, []);
  });

  test('the cascade leaves it where it stands, and does not put it back on the merged slice', async () => {
    const before = await git(['rev-parse', UPPER], repo);

    const result = await cascade(ISSUE);

    assert.deepEqual(result.rebased, []);
    assert.deepEqual(result.held.map((entry) => entry.index), [2]);
    assert.equal(await git(['rev-parse', UPPER], repo), before);
  });

  test('its pull request opens against main, and upstream is not asked about the merged branch', POSIX, async () => {
    await stubGh({ stdout: LOWER });

    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo }), { ok: true, base: 'main', index: 2 });
    assert.deepEqual(await calls(), []);
  });
});

// Measured, not assumed: merged with a commit that keeps the slice below's
// own, main has where the slice above stands, and there is nothing to move.
describe('a slice stacked on one merged with a merge commit', () => {
  const ISSUE = 4723;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 935 },
      { index: 2, subject: 'feat(main): line two', pr: 936 },
    ]);
    await git(['checkout', '-q', 'main'], repo);
    await git(['merge', '--quiet', '--no-ff', '-m', 'Merge pull request #935', LOWER], repo);
    await pr.markMerged({ issue: ISSUE, number: 935, home });
  });

  after(async () => {
    await resetMain(seed);
  });

  test('it stands where the slice below ended, which main has: its pull request opens against main as it is', POSIX, async () => {
    await stubGh({ stdout: LOWER });
    const answer = await standing(ISSUE, 2);

    assert.equal(answer.base, await git(['rev-parse', LOWER], repo));
    assert.equal(answer.onBase, true);
    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo }), { ok: true, base: 'main', index: 2 });
    assert.deepEqual(await calls(), []);
  });
});

describe('a slice stacked on one whose pull request closed without merging', () => {
  const ISSUE = 4724;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let lowerTip;

  before(async () => {
    await approvedIssue(ISSUE);
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 937 },
      { index: 2, subject: 'feat(main): line two', pr: 938 },
    ]);
    lowerTip = await git(['rev-parse', LOWER], repo);
    await pr.markClosed({ issue: ISSUE, number: 937, reason: 'the maintainer took exec another way', home });
    await git(['checkout', '-q', UPPER], repo);
  });

  test('it stands on the closed slice, which main does not have', async () => {
    assert.deepEqual(await standing(ISSUE, 2), {
      ok: true,
      base: lowerTip,
      kind: 'settled',
      below: { index: 1, pr: 937, state: 'closed', head: null },
      onBase: false,
      baseBranch: 'main',
      cut: true,
    });
  });

  test('verify keeps the closed slice as it is; the one above is verified where it stands', async () => {
    const kept = (await slice.read(ISSUE, { home })).slices[0];

    const result = await verifyAll(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.results));
    assert.deepEqual(result.results[0].kept, { pr: 937, state: 'closed' });
    assert.deepEqual((await slice.read(ISSUE, { home })).slices[0], kept);
    assert.equal(result.results[1].verification.baseCommit, lowerTip);
  });

  test('the files it ships are its own: the closed slice ships nowhere', async () => {
    assert.deepEqual(await shipped(ISSUE, 2, UPPER), [LONG]);
  });

  test('the cascade holds it, and names a new cut', async () => {
    const result = await cascade(ISSUE);

    assert.deepEqual(result.rebased, []);
    assert.equal(
      result.held[0].detail,
      `#2 stands on #1, whose pull request #937 closed without merging: its work will not land, and #2 as cut stands on it — a new cut, /pd:slice ${ISSUE}, approved again`,
    );
  });

  test('drift keeps the closed slice as it is', async () => {
    const [first, second] = (await measuredDrift(ISSUE)).units;

    assert.deepEqual(first.kept, { pr: 937, state: 'closed' });
    assert.equal(second.branchPoint, lowerTip);
  });

  // Its own pull request is open, and the work it stands on will not land:
  // the way on the cascade names, and the refusal would.
  test('pdkit next names a new cut, /pd:slice', async () => {
    assert.equal(
      await nextLine(ISSUE),
      `/pd:slice ${ISSUE} — slice #1's pull request #937 closed without merging: its work will not land, and ${UPPER} stands on it: ` +
        'what slice #2 carries is a new cut, approved again',
    );
  });

  test('its pull request is refused, naming a new cut; --base main by hand is the person’s, and opens', POSIX, async () => {
    await stubGh({ stdout: LOWER });

    const result = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });

    assert.equal(result.ok, false);
    assert.match(result.error, new RegExp(`^slice #1's pull request #937 closed without merging: its work will not land, and ${UPPER.replaceAll('/', '\\/')} stands on it`));
    assert.match(result.error, /a new cut — \/pd:slice 4724, approved again —/);
    assert.match(result.error, /--base main/);
    assert.deepEqual(await calls(), []);

    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: UPPER, base: 'main', config: GH_CONFIG, home, repoRoot: repo }), { ok: true, base: 'main', index: 2 });
  });
});

describe('a slice stacked on one that merged, its branch deleted', () => {
  const ISSUE = 4725;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let lowerTip;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 939 },
      { index: 2, subject: 'feat(main): line two', pr: 940 },
    ]);
    lowerTip = await git(['rev-parse', LOWER], repo);
    // The head #939 was pushed at, as publish keeps it.
    await pr.recordPush({ issue: ISSUE, number: 939, head: lowerTip, home });
    await squashMerged(ISSUE, 939);
    await git(['checkout', '-q', UPPER], repo);
    await git(['branch', '-D', LOWER], repo);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('it stands where the merged slice ended, by the head on record', async () => {
    const answer = await standing(ISSUE, 2);

    assert.equal(answer.ok, true, answer.error);
    assert.equal(answer.base, lowerTip);
    assert.equal(answer.onBase, false);
  });

  test('verify, preflight, drift and the files it ships measure it from there', async () => {
    const verified = await verifySlice(ISSUE, 2);
    assert.equal(verified.ok, true, verified.error);
    assert.equal(verified.verification.baseCommit, lowerTip);

    const context = await prepare({ issue: ISSUE, slice: 2, repoRoot: repo, home });
    assert.equal(context.problem, null, String(context.problem));
    assert.deepEqual(context.changedFiles, [LONG]);

    const [, second] = (await measuredDrift(ISSUE)).units;
    assert.equal(second.branchPoint, lowerTip);

    assert.deepEqual(await shipped(ISSUE, 2, UPPER), [LONG]);
  });

  test('the cascade holds it rather than rebasing onto a branch that is gone', async () => {
    const result = await cascade(ISSUE);

    assert.deepEqual(result.conflicted, []);
    assert.deepEqual(result.held.map((entry) => entry.index), [2]);
  });

  test('its pull request waits for /pd:resume, and opens against main once it moved', POSIX, async () => {
    await stubGh({ stdout: LOWER });

    const waiting = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });
    assert.equal(waiting.ok, false);
    assert.match(waiting.error, /\/pd:resume 4725 moves the branch onto main past the merge/);

    await git(['rebase', '--quiet', '--onto', 'main', lowerTip, UPPER], repo);

    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo }), { ok: true, base: 'main', index: 2 });
    assert.deepEqual(await calls(), []);
  });
});

// The branch below gone, no head on record for its pull request, the slice
// above cut before materialize kept the commit it was built on, and a reflog
// that does not say where it was set on the slice below. The answer fell back
// to where the branch forks from main, and from there the slice below's work
// read as the slice above's: a re-cut took its file in, without a word.
describe('nothing says where the slice below ended', () => {
  const ISSUE = 4726;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let lowerTip;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);

    // Cut by hand, before any record: the slice above started from a commit.
    await git(['checkout', '-q', '-b', LOWER, 'main'], repo);
    await writeFiles(repo, { [EXEC]: EXEC_CUT });
    lowerTip = await commitAll(repo, 'feat(main): exec takes a theme');
    await git(['checkout', '-q', '-b', UPPER, lowerTip], repo);
    await writeFiles(repo, { [LONG]: LONG_CUT });
    await commitAll(repo, 'feat(main): line two');
    await opened(ISSUE, [
      { index: 1, branch: LOWER, pr: 941 },
      { index: 2, branch: UPPER, pr: 942 },
    ]);

    await squashMerged(ISSUE, 941);
    await git(['checkout', '-q', UPPER], repo);
    await git(['branch', '-D', LOWER], repo);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('the answer is a refusal that names what is missing and the way on', async () => {
    const answer = await standing(ISSUE, 2);

    assert.equal(answer.ok, false);
    assert.equal(answer.kind, 'settled');
    assert.match(answer.error, /^where slice #1 ended is not known here: /);
    assert.match(answer.error, new RegExp(`it changes ${EXEC.replaceAll('/', '\\/')}, slice #1's, so it may still stand on #1`));
    assert.match(answer.error, /pdkit pr refresh 941 records the head #941 was last at/);
    assert.match(answer.error, new RegExp(`git branch ${LOWER.replaceAll('/', '\\/')} <`));
  });

  test('every consumer refuses with it: the re-cut takes nothing in, and nothing moves', async () => {
    const graph = await readFile(join(home, 'issues', String(ISSUE), 'slices.json'), 'utf8');

    const cut = await recut(ISSUE);
    assert.equal(cut.ok, false);
    assert.match(cut.problems[0].detail, /^where slice #1 ended is not known here: /);
    assert.equal(await readFile(join(home, 'issues', String(ISSUE), 'slices.json'), 'utf8'), graph);

    const verified = await verifySlice(ISSUE, 2);
    assert.equal(verified.ok, false);
    assert.match(verified.error, /^where slice #1 ended is not known here: /);

    const context = await prepare({ issue: ISSUE, slice: 2, repoRoot: repo, home });
    assert.match(String(context.problem), /^where slice #1 ended is not known here: /);

    const report = await measuredDrift(ISSUE);
    assert.equal(report.units[1].branchPoint, null);
    assert.match(report.units[1].problem, /^where slice #1 ended is not known here: /);
    assert.match(drift.format(report), /nothing was measured, so nothing below is a statement about this work/);
  });

  test('its pull request is refused with it, before upstream is asked', POSIX, async () => {
    await stubGh({ stdout: LOWER });

    const result = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });

    assert.equal(result.ok, false);
    assert.match(result.error, /^where slice #1 ended is not known here: /);
    assert.deepEqual(await calls(), []);
  });

  test('the way it names: the head of #941 on record, and the slice above stands on it again', async () => {
    await pr.recordPush({ issue: ISSUE, number: 941, head: lowerTip, home });

    const answer = await standing(ISSUE, 2);
    assert.equal(answer.ok, true, answer.error);
    assert.equal(answer.base, lowerTip);

    const cut = await recut(ISSUE);
    assert.equal(cut.ok, true, JSON.stringify(cut.problems));
    assert.deepEqual(cut.graph.slices[1].files, [LONG]);
  });
});

// The sound evidence the refusal gives way to: the branch's reflog, read the
// way the re-cut reads a cut there, has it set on the slice below by name,
// with nothing since but commits on top of it.
describe("the stacked branch's reflog says where it was set on the slice below", () => {
  const ISSUE = 4727;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let lowerTip;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await git(['checkout', '-q', '-b', LOWER, 'main'], repo);
    await writeFiles(repo, { [EXEC]: EXEC_CUT });
    lowerTip = await commitAll(repo, 'feat(main): exec takes a theme');
    await git(['checkout', '-q', '-b', UPPER, LOWER], repo);
    await writeFiles(repo, { [LONG]: LONG_CUT });
    await commitAll(repo, 'feat(main): line two');
    await opened(ISSUE, [
      { index: 1, branch: LOWER, pr: 943 },
      { index: 2, branch: UPPER, pr: 944 },
    ]);
    await squashMerged(ISSUE, 943);
    await git(['checkout', '-q', UPPER], repo);
    await git(['branch', '-D', LOWER], repo);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('it stands where the reflog set it, and the re-cut reads its own file alone', async () => {
    const answer = await standing(ISSUE, 2);
    assert.equal(answer.ok, true, answer.error);
    assert.equal(answer.base, lowerTip);

    const cut = await recut(ISSUE);
    assert.equal(cut.ok, true, JSON.stringify(cut.problems));
    assert.deepEqual(cut.graph.slices[1].files, [LONG]);
  });
});

// Restacked since on a newer slice below, the start in the reflog is no
// longer where the branch stands: measured from it, the slice below's fix
// would read as the slice above's. Refused, as with no reflog.
describe('a reflog start the branch has been moved off since', () => {
  const ISSUE = 4728;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await git(['checkout', '-q', '-b', LOWER, 'main'], repo);
    await writeFiles(repo, { [EXEC]: EXEC_CUT });
    await commitAll(repo, 'feat(main): exec takes a theme');
    await git(['checkout', '-q', '-b', UPPER, LOWER], repo);
    await writeFiles(repo, { [LONG]: LONG_CUT });
    await commitAll(repo, 'feat(main): line two');
    // A fix below, and the slice above restacked on it.
    await git(['checkout', '-q', LOWER], repo);
    await writeFiles(repo, { [EXEC]: EXEC_FIX });
    await commitAll(repo, 'fix(main): trim the theme');
    await git(['checkout', '-q', UPPER], repo);
    await git(['rebase', '--quiet', LOWER], repo);
    await opened(ISSUE, [
      { index: 1, branch: LOWER, pr: 945 },
      { index: 2, branch: UPPER, pr: 946 },
    ]);
    await squashMerged(ISSUE, 945);
    await git(['checkout', '-q', UPPER], repo);
    await git(['branch', '-D', LOWER], repo);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('is no evidence: refused, and the re-cut takes nothing in', async () => {
    const answer = await standing(ISSUE, 2);
    assert.equal(answer.ok, false);
    assert.match(answer.error, /^where slice #1 ended is not known here: /);

    const cut = await recut(ISSUE);
    assert.equal(cut.ok, false);
  });
});

describe('a slice with no branch yet, stacked on one that merged', () => {
  const ISSUE = 4731;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let upstream;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 951 }]);
    upstream = await squashMerged(ISSUE, 951);
  });

  after(async () => {
    await resetMain(seed);
  });

  // /pd:pr cuts it where standingOf says a first cut stands, and pr create
  // then opens it against main: that is the step named.
  test('pdkit next names /pd:pr for it, cut on main', async () => {
    assert.equal(
      await nextLine(ISSUE),
      `/pd:pr ${ISSUE} — slice #2 has no pull request yet, and opens against main: #1 below it merged (#951), and it is cut on main`,
    );
  });

  // Outside a checkout git answers for no branch: a slice not read is not
  // taken for one not cut, and named on that guess.
  test('outside a checkout of the fork, it is said not to be read, and not named', async () => {
    const record = await state.read(ISSUE, { home });
    assert.equal(
      state.nextStep(/** @type {any} */ (record), await nextContext(record, { home, cwd: stubs })),
      `/pd:pr-status — slice #2: DESKTOP-${ISSUE}/2-main-long was not read here`,
    );
  });

  test('is cut on main, which has the merge, and not on the merged branch', async () => {
    const made = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config(), settled: await settledOf(ISSUE) });

    assert.equal(made.ok, true, made.error);
    assert.equal(made.onto, upstream);
    assert.equal(await git(['merge-base', 'main', UPPER], repo), upstream);
    assert.deepEqual((await git(['diff', '--name-only', `main...${UPPER}`], repo)).split('\n'), [LONG]);
  });
});

// What `pdkit next` names for such a stack, and that the step it names runs:
// before the move /pd:resume, which moves the branch past the merge — named
// the dashboard, which moves nothing, it left the pull request carrying the
// merged slice's commits; after it, the push /pd:pr-sync makes, whose
// preflight measures the branch from where it stands.
describe('pdkit next for a stack whose slice below merged', () => {
  const ISSUE = 4730;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let upstream;
  let lowerTip;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 947 },
      { index: 2, subject: 'feat(main): line two', pr: 948 },
    ]);
    lowerTip = await git(['rev-parse', LOWER], repo);
    await pr.recordPush({ issue: ISSUE, number: 947, head: lowerTip, home });
    await pr.recordPush({ issue: ISSUE, number: 948, head: await git(['rev-parse', UPPER], repo), home });
    upstream = await squashMerged(ISSUE, 947);
    await git(['checkout', '-q', UPPER], repo);
  });

  after(async () => {
    await resetMain(seed);
  });

  const next = () => nextLine(ISSUE);

  test('before the move: /pd:resume, which moves it past the merge', async () => {
    assert.equal(
      await next(),
      `/pd:resume ${ISSUE} — ${UPPER} stands on ${lowerTip.slice(0, 8)}, where slice #1 ended, and #947 merged: ` +
        'main does not have that commit, and the branch moves onto it past the merge',
    );
  });

  test('after /pd:resume moved it: /pd:pr-sync for its pull request, whose preflight measures it from where it stands', async () => {
    await git(['rebase', '--quiet', '--onto', 'main', LOWER, UPPER], repo);

    assert.match(await next(), new RegExp(`^/pd:pr-sync 948 — ${UPPER.replaceAll('/', '\\/')} no longer stands where #948 does`));

    const context = await prepare({ issue: ISSUE, slice: 2, repoRoot: repo, home });
    assert.equal(context.problem, null, String(context.problem));
    assert.equal(context.base, upstream);
    assert.deepEqual(context.changedFiles, [LONG]);
  });
});

// /pd:pr publishes a slice at a time, a session each, and the slice above can
// be cut — its branch on the slice below — and not opened yet when the slice
// below merges. `pdkit next` named the dashboard on both sides of the move,
// while `pr create` refused it on the end of the merged slice naming
// /pd:resume, and opened it once it stood past the merge.
describe('pdkit next for a slice with no pull request, stacked on one that merged', () => {
  const ISSUE = 4732;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let lowerTip;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 961 }]);
    const cut = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config() });
    assert.equal(cut.ok, true, cut.error);
    lowerTip = await git(['rev-parse', LOWER], repo);
    await squashMerged(ISSUE, 961);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('on its end: /pd:resume, the step the refusal to open it names', POSIX, async () => {
    assert.equal(
      await nextLine(ISSUE),
      `/pd:resume ${ISSUE} — ${UPPER} stands on ${lowerTip.slice(0, 8)}, where slice #1 ended, and #961 merged: ` +
        'main does not have that commit, and the branch moves onto it past the merge',
    );

    await stubGh({ stdout: LOWER });
    const refused = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });
    assert.equal(refused.ok, false);
    assert.match(refused.error, new RegExp(`\\n {2}/pd:resume ${ISSUE} moves the branch onto main past the merge`));
  });

  test('moved past the merge: /pd:pr, and its pull request opens against main', POSIX, async () => {
    await git(['rebase', '--quiet', '--onto', 'main', lowerTip, UPPER], repo);

    assert.equal(
      await nextLine(ISSUE),
      `/pd:pr ${ISSUE} — slice #2 has no pull request yet, and opens against main: #1 below it merged (#961), and ${UPPER} stands on a commit main has`,
    );

    await stubGh({ stdout: LOWER });
    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo }), { ok: true, base: 'main', index: 2 });
    assert.deepEqual(await calls(), []);
  });
});

// The same, below it closed without merging: what `pr create` refuses naming
// a new cut, `pdkit next` names.
describe('pdkit next for a slice with no pull request, stacked on one closed without merging', () => {
  const ISSUE = 4733;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;

  before(async () => {
    await approvedIssue(ISSUE);
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 963 }]);
    const cut = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config() });
    assert.equal(cut.ok, true, cut.error);
    await pr.markClosed({ issue: ISSUE, number: 963, reason: 'the maintainer took exec another way', home });
  });

  test('/pd:slice, the step the refusal to open it names', POSIX, async () => {
    assert.equal(
      await nextLine(ISSUE),
      `/pd:slice ${ISSUE} — slice #1's pull request #963 closed without merging: its work will not land, and ${UPPER} stands on it: ` +
        'what slice #2 carries is a new cut, approved again',
    );

    await stubGh({ stdout: UPPER });
    const refused = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });
    assert.equal(refused.ok, false);
    assert.match(refused.error, new RegExp(`a new cut — /pd:slice ${ISSUE}, approved again —`));
  });
});

// A slice not cut yet when the slice below it closed without merging. The cut
// approved stacks it on work that will not land, and cut on main, as a first
// cut above a merged slice is, it goes without that work: `pdkit next` named
// /pd:pr for it, materialize cut it on main, and `pr create` opened it there.
// Each now names a new cut, as for a branch on the closed slice's end; verify
// does not build it as stacked, and preflight names the new cut where it
// named materialize.
describe('a slice with no branch yet, stacked on one closed without merging', () => {
  const ISSUE = 4736;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;

  before(async () => {
    await approvedIssue(ISSUE);
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 971 }]);
    await pr.markClosed({ issue: ISSUE, number: 971, reason: 'the maintainer took exec another way', home });
    await writeFile(join(home, 'body-4736.md'), 'A body.\n');
  });

  test('one answer: not cut here, stacked on the closed slice', async () => {
    const answer = await standing(ISSUE, 2);

    assert.equal(answer.ok, true, answer.error);
    assert.equal(answer.kind, 'settled');
    assert.equal(answer.cut, false);
    assert.deepEqual(answer.below, { index: 1, pr: 971, state: 'closed', head: null });
  });

  test('materialize refuses to cut it, naming a new cut, and cuts nothing', async () => {
    const made = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config(), settled: await settledOf(ISSUE) });

    assert.equal(made.ok, false);
    assert.match(made.error, /^slice #2 is stacked on #1, whose pull request #971 closed without merging: its work will not land/);
    assert.match(made.error, new RegExp(`What slice #2 carries is a new cut: /pd:slice ${ISSUE}, approved again$`));
    assert.equal(await git(['branch', '--list', UPPER], repo), '');
  });

  test('pr create refuses it, naming a new cut, --base main by hand or not, before upstream is asked', POSIX, async () => {
    await stubGh({ stdout: UPPER });

    for (const base of [undefined, 'main']) {
      const refused = await pullRequestBase({ issue: ISSUE, branch: UPPER, base, config: GH_CONFIG, home, repoRoot: repo });
      assert.equal(refused.ok, false, `--base ${base}`);
      assert.match(refused.error, /^slice #1's pull request #971 closed without merging: its work will not land, and slice #2 is stacked on it, with no branch here/);
      assert.match(refused.error, new RegExp(`What slice #2 carries is then a new cut — /pd:slice ${ISSUE}, approved again\\.\\n$`));
    }
    assert.deepEqual(await calls(), []);
  });

  // Before it reads where the checkout stands: no checkout can stand on a
  // branch that is not cut, and the refusal that names the way on is the one
  // that holds wherever it runs from.
  test('publish refuses it the same way, before a token or a push', POSIX, async () => {
    await stubGh({ stdout: UPPER });

    const { code, stderr } = await pdkit(['publish', '--issue', String(ISSUE), '--branch', UPPER, '--title', 'feat(main): line two', '--body', join(home, 'body-4736.md')]);

    assert.equal(code, 1);
    assert.match(stderr, /^pdkit publish: slice #1's pull request #971 closed without merging: its work will not land, and slice #2 is stacked on it, with no branch here/);
    assert.match(stderr, new RegExp(`/pd:slice ${ISSUE}, approved again`));
    assert.equal((await state.read(ISSUE, { home })).state, 'pr-open');
    assert.deepEqual(await calls(), []);
  });

  test('pdkit next names /pd:slice, the step the refusals name', async () => {
    assert.equal(
      await nextLine(ISSUE),
      `/pd:slice ${ISSUE} — slice #1's pull request #971 closed without merging: its work will not land, and slice #2 is stacked on it, with no branch here: ` +
        'what slice #2 carries is a new cut, approved again',
    );
  });

  test('preflight names the new cut, not materialize', async () => {
    const context = await prepare({ issue: ISSUE, slice: 2, repoRoot: repo, home });

    assert.match(String(context.problem), new RegExp(`^slice #2 has no branch ${UPPER.replaceAll('/', '\\/')} yet, and #1 below it closed without merging \\(#971\\)`));
    assert.match(String(context.problem), new RegExp(`a new cut, /pd:slice ${ISSUE}, approved again, comes first$`));
    assert.doesNotMatch(String(context.problem), /materialize/);
  });

  // As stacked, from the change set, it was built on main without the work it
  // was cut to stand on: a green for the cut materialize refuses, or a red
  // that accuses the slice of the closed one's absence.
  test('verify does not build it as stacked, and says why, building nothing', async () => {
    const before = (await slice.read(ISSUE, { home })).slices[1];

    const result = await verifySlice(ISSUE, 2);
    assert.equal(result.ok, false);
    assert.match(result.error, /^slice #2 is stacked on #1, whose pull request #971 closed without merging: its work will not land/);
    assert.match(result.error, new RegExp(`a new cut, /pd:slice ${ISSUE}, approved again`));
    assert.equal(result.verification, undefined);

    const all = await verifyAll(ISSUE);
    assert.equal(all.ok, false);
    assert.deepEqual(all.results[0].kept, { pr: 971, state: 'closed' });
    assert.equal(all.results[1].verdict, 'unverified');
    assert.match(all.results[1].error, new RegExp(`/pd:slice ${ISSUE}`));

    const { code, stdout, stderr } = await pdkit(['slice', 'verify', '--issue', String(ISSUE), '--slice', '2']);
    assert.equal(code, 1);
    assert.match(stderr, /^pdkit slice verify: slice #2 is stacked on #1, whose pull request #971 closed without merging/);
    assert.doesNotMatch(stdout, /RED|green/, 'nothing was built, and no verdict word says a run happened');

    assert.deepEqual((await slice.read(ISSUE, { home })).slices[1], before);
  });

  // Alone on main is the question a new cut asks of it, and the record says
  // it is that build.
  test('verify --standalone builds it alone on main', async () => {
    const result = await slice.verifySlice({
      issue: ISSUE,
      index: 2,
      repoRoot: repo,
      home,
      config: config(),
      packageMap: packageMap(repo),
      settled: await settledOf(ISSUE),
      standalone: true,
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.verification.standalone, true);
  });
});

// A branch cut on main above a slice closed without merging — as materialize
// cut it before it refused to, or by hand — carries the slice's own commits
// and none of the work it was cut to stand on. `pr create` opened it against
// main as it stood, and `pdkit next` named /pd:pr for it. It needs a new cut
// all the same; `--base main` by hand is the person's choice to open it
// without that work.
describe('a slice cut on main above one closed without merging', () => {
  const ISSUE = 4737;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;

  before(async () => {
    await approvedIssue(ISSUE);
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 973 }]);
    await pr.markClosed({ issue: ISSUE, number: 973, reason: 'the maintainer took exec another way', home });
    await git(['checkout', '-q', '-b', UPPER, 'main'], repo);
    await writeFiles(repo, { [LONG]: LONG_CUT });
    await commitAll(repo, 'feat(main): line two');
  });

  test('its pull request is refused, naming a new cut; --base main by hand opens it', POSIX, async () => {
    await stubGh({ stdout: UPPER });

    const refused = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });

    assert.equal(refused.ok, false);
    assert.match(
      refused.error,
      new RegExp(
        `^slice #1's pull request #973 closed without merging: its work will not land, and slice #2 is stacked on it, though ${UPPER.replaceAll('/', '\\/')} ` +
          'stands on a commit main has, without that work',
      ),
    );
    assert.match(refused.error, new RegExp(`a new cut — /pd:slice ${ISSUE}, approved again —`));
    assert.match(refused.error, /--base main/);
    assert.deepEqual(await calls(), []);

    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: UPPER, base: 'main', config: GH_CONFIG, home, repoRoot: repo }), { ok: true, base: 'main', index: 2 });
  });

  test('pdkit next names /pd:slice, saying where it stands', async () => {
    assert.equal(
      await nextLine(ISSUE),
      `/pd:slice ${ISSUE} — slice #1's pull request #973 closed without merging: its work will not land, and slice #2 is stacked on it, ` +
        `though ${UPPER} stands on a commit main has, without that work: what slice #2 carries is a new cut, approved again`,
    );
  });

  // What it refuses is a first cut: a branch already there is the slice's,
  // and the person's to open by hand.
  test('materialize takes the branch as it is cut', async () => {
    const made = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config(), settled: await settledOf(ISSUE) });

    assert.equal(made.ok, true, made.error);
    assert.equal(made.adopted, true);
  });
});

/**
 * A re-cut from `pr-open`: back to `sliced`, and the graph approved again as
 * it stands, its pull requests kept — the structure a new cut kept.
 *
 * @param {number} issue
 */
async function recutApproved(issue) {
  const back = await state.transition(issue, 'sliced', { home, reason: 'a slice below settled' });
  assert.equal(back.ok, true, back.error);
  const approved = await state.transition(issue, 'slices-approved', { home, approvedBy: 'the owner' });
  assert.equal(approved.ok, true, approved.error);
}

// A re-cut brings an issue from `pr-open` back through `sliced` to
// `slices-approved`, and keeps its pull requests. After a slice merged, one
// stacked on it can still stand on its end there: `publish` refused it naming
// /pd:resume while `pdkit next` named /pd:pr, from the state alone.
describe('slices-approved after a re-cut, the slice below merged', () => {
  const ISSUE = 4738;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let lowerTip;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 975 }]);
    const cut = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config() });
    assert.equal(cut.ok, true, cut.error);
    lowerTip = await git(['rev-parse', LOWER], repo);
    await squashMerged(ISSUE, 975);
    await recutApproved(ISSUE);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('on its end: /pd:resume, the step the refusal to open it names', POSIX, async () => {
    assert.equal((await state.read(ISSUE, { home })).state, 'slices-approved');
    assert.equal(
      await nextLine(ISSUE),
      `/pd:resume ${ISSUE} — ${UPPER} stands on ${lowerTip.slice(0, 8)}, where slice #1 ended, and #975 merged: ` +
        'main does not have that commit, and the branch moves onto it past the merge',
    );

    await stubGh({ stdout: LOWER });
    const refused = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });
    assert.equal(refused.ok, false);
    assert.match(refused.error, new RegExp(`\\n {2}/pd:resume ${ISSUE} moves the branch onto main past the merge`));
  });

  test('moved past the merge: /pd:pr, the state\'s own line, and its pull request opens against main', POSIX, async () => {
    await git(['rebase', '--quiet', '--onto', 'main', lowerTip, UPPER], repo);

    assert.equal(await nextLine(ISSUE), `/pd:pr ${ISSUE}`);

    await stubGh({ stdout: LOWER });
    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo }), { ok: true, base: 'main', index: 2 });
    assert.deepEqual(await calls(), []);
  });
});

describe('slices-approved after a re-cut, the slice below closed without merging', () => {
  const ISSUE = 4739;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;

  before(async () => {
    await approvedIssue(ISSUE);
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 977 }]);
    await pr.markClosed({ issue: ISSUE, number: 977, reason: 'the maintainer took exec another way', home });
    await recutApproved(ISSUE);
  });

  test('not cut: /pd:slice, as materialize names it', async () => {
    assert.equal(
      await nextLine(ISSUE),
      `/pd:slice ${ISSUE} — slice #1's pull request #977 closed without merging: its work will not land, and slice #2 is stacked on it, with no branch here: ` +
        'what slice #2 carries is a new cut, approved again',
    );

    const made = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config(), settled: await settledOf(ISSUE) });
    assert.equal(made.ok, false);
    assert.match(made.error, new RegExp(`/pd:slice ${ISSUE}, approved again$`));
  });

  test('cut on its end: /pd:slice, as from pr-open', async () => {
    // As materialize cut it while #1 was open: on #1's branch.
    await git(['checkout', '-q', '-b', UPPER, LOWER], repo);
    await writeFiles(repo, { [LONG]: LONG_CUT });
    await commitAll(repo, 'feat(main): line two');

    assert.equal(
      await nextLine(ISSUE),
      `/pd:slice ${ISSUE} — slice #1's pull request #977 closed without merging: its work will not land, and ${UPPER} stands on it: ` +
        'what slice #2 carries is a new cut, approved again',
    );
  });
});

// `preflight-green` is a publish that stopped partway, and publish publishes
// from it whichever branch is checked out, asking pullRequestBase first: a
// slice on a settled slice's end is refused there as anywhere, and `pdkit
// next` names what the refusal names.
describe('preflight-green, a slice still on the end of one that merged', () => {
  const ISSUE = 4740;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let seed;
  let lowerTip;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE);
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 979 }]);
    const cut = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config() });
    assert.equal(cut.ok, true, cut.error);
    lowerTip = await git(['rev-parse', LOWER], repo);
    await squashMerged(ISSUE, 979);
    await preflightGreen(ISSUE, { home });
    const moved = await state.transition(ISSUE, 'preflight-green', { home });
    assert.equal(moved.ok, true, moved.error);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('/pd:resume, the step the refusal to open it names', async () => {
    assert.equal(
      await nextLine(ISSUE),
      `/pd:resume ${ISSUE} — ${UPPER} stands on ${lowerTip.slice(0, 8)}, where slice #1 ended, and #979 merged: ` +
        'main does not have that commit, and the branch moves onto it past the merge',
    );
  });

  test('moved past the merge: /pd:pr, as before', async () => {
    await git(['rebase', '--quiet', '--onto', 'main', lowerTip, UPPER], repo);

    assert.equal(await nextLine(ISSUE), `/pd:pr ${ISSUE}`);
  });
});

/**
 * A publish of `branch` stopped after its push, as `pdkit publish` leaves one
 * whose pull request did not open: preflight-green earned, the token issued,
 * its push used and its pull request not. The issue is left preflight-green.
 *
 * @param {number} issue
 * @param {string} branch
 */
async function pushedNotOpened(issue, branch) {
  await preflightGreen(issue, { home });
  const green = await state.transition(issue, 'preflight-green', { home });
  assert.equal(green.ok, true, green.error);
  const issued = await gate.open({ issue, branch, home });
  assert.equal(issued.ok, true, issued.error);
  const spent = await gate.close({ branch, kind: 'push' }, { home, use: 'push' });
  assert.equal(spent.ok, true, spent.error);
}

/** The line for a publish under way, its time as the journal has it. */
const underWay = (issue, index, branch) =>
  new RegExp(
    `^/pd:pr ${issue} — slice #${index}'s publish is under way: the gate let a push of ${branch.replaceAll('/', '\\/')} through ` +
      '\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}, and no pull request on record opens from it; it opens against main$',
  );

// /pd:pr's publish for slice #3 pushed, then stopped before its pull request
// opened, and the issue is preflight-green; slice #2 stands on the end of #1,
// which merged. 32add84 had `pdkit next` name /pd:resume first, whose rebase
// moves every slice's branch — #3's too, on the fork as pushed, where
// `publish`, which pushes without a lease, can no longer reach it. Before it,
// the line was /pd:pr, which finishes the publish. The token is gone with the
// session that issued it; the journal keeps the push it let through.
describe('a publish under way in preflight-green, another slice on a merged slice\'s end', () => {
  const ISSUE = 4741;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  const PUSHED = `DESKTOP-${ISSUE}/3-ui-theme`;
  let seed;
  let lowerTip;

  before(async () => {
    seed = await git(['rev-parse', 'main'], repo);
    await approvedIssue(ISSUE, {
      hypothesis: 3,
      files: { ...CUT, [THEME]: THEME_CUT },
      slices: [...STACK, { slug: 'ui-theme', title: 'a dark theme', files: [THEME] }],
    });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 981 }]);
    for (const [index, subject] of [[2, 'feat(main): line two'], [3, 'feat(ui): a dark theme']]) {
      const cut = await slice.materialize({ issue: ISSUE, index, repoRoot: repo, subject, home, config: config() });
      assert.equal(cut.ok, true, cut.error);
    }
    lowerTip = await git(['rev-parse', LOWER], repo);
    await pushedNotOpened(ISSUE, PUSHED);
    await gate.revokeAll({ home });
    await squashMerged(ISSUE, 981);
  });

  after(async () => {
    await resetMain(seed);
  });

  test('/pd:pr for slice #3, before /pd:resume for slice #2', async () => {
    assert.equal((await state.read(ISSUE, { home })).state, 'preflight-green');
    assert.match(await nextLine(ISSUE), underWay(ISSUE, 3, PUSHED));
  });

  test('once its pull request is open, /pd:resume for slice #2, as before', async () => {
    await pr.register({ issue: ISSUE, number: 982, slice: 3, branch: PUSHED, base: 'main', home });
    await pr.recordPush({ issue: ISSUE, number: 982, head: await git(['rev-parse', PUSHED], repo), home });
    const moved = await state.transition(ISSUE, 'pr-open', { home, reason: '#982 opened' });
    assert.equal(moved.ok, true, moved.error);

    assert.equal(
      await nextLine(ISSUE),
      `/pd:resume ${ISSUE} — ${UPPER} stands on ${lowerTip.slice(0, 8)}, where slice #1 ended, and #981 merged: ` +
        'main does not have that commit, and the branch moves onto it past the merge',
    );
  });
});

// The same from `pr-open`: slice #2's publish stopped after its push, and a
// push to slice #1's open pull request brought the issue back to `pr-open`,
// as `publish --pr` does. Slice #2 was named only as the next slice to open,
// and after a round on #1 — whose cascade restacks a slice stacked on it, a
// branch on the fork as pushed among them. Finishing the publish comes first.
// The push to #1's pull request is not one: it has its pull request.
describe('a publish under way in pr-open, the first slice\'s pull request open', () => {
  const ISSUE = 4742;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let lowerTip;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [STACK[0], { slug: 'main-long', title: 'line two', files: [LONG] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 983 }]);
    lowerTip = await git(['rev-parse', LOWER], repo);
    await pr.recordPush({ issue: ISSUE, number: 983, head: lowerTip, home });
    const cut = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config() });
    assert.equal(cut.ok, true, cut.error);
    await pushedNotOpened(ISSUE, UPPER);
    // `publish --pr 983`: the push to #983, and back to pr-open.
    assert.equal((await gate.open({ issue: ISSUE, branch: LOWER, home })).ok, true);
    assert.equal((await gate.close({ branch: LOWER, kind: 'push' }, { home, use: 'push' })).ok, true);
    const back = await state.transition(ISSUE, 'pr-open', { home, reason: `#983 updated from ${lowerTip.slice(0, 9)}` });
    assert.equal(back.ok, true, back.error);
    await gate.revokeAll({ home });
  });

  test('/pd:pr for slice #2, which the line named only as the next slice to open', async () => {
    assert.match(await nextLine(ISSUE), underWay(ISSUE, 2, UPPER));
  });

  test('before a round on #983, whose branch no longer stands where its pull request does', async () => {
    await git(['checkout', '-q', LOWER], repo);
    await writeFiles(repo, { [EXEC]: EXEC_FIX });
    await commitAll(repo, 'fix(main): trim the theme');
    try {
      assert.match(await nextLine(ISSUE), underWay(ISSUE, 2, UPPER));
    } finally {
      await git(['reset', '-q', '--hard', lowerTip], repo);
    }
  });

  test('once its pull request is open: the dashboard, as before', async () => {
    await pr.register({ issue: ISSUE, number: 984, slice: 2, branch: UPPER, base: 'main', home });
    await pr.recordPush({ issue: ISSUE, number: 984, head: await git(['rev-parse', UPPER], repo), home });
    assert.equal(await nextLine(ISSUE), '/pd:pr-status');
  });
});

// From a fork a stack is not expressible: the slice below's branch is the
// fork's, and upstream refuses a base it does not have. `pdkit next` reads
// that from the record — repo.fork is not upstream — and asks nothing of the
// network: the slice is not named, and the reviewer of the slice below is
// waited on, as before.
describe('pdkit next for a slice with no pull request, stacked from a fork on one still open', () => {
  const ISSUE = 4734;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;

  before(async () => {
    await approvedIssue(ISSUE);
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 965 }]);
    await pr.recordPush({ issue: ISSUE, number: 965, head: await git(['rev-parse', LOWER], repo), home });
  });

  test('not named, cut or not: the dashboard, as before, and the refusal agrees', POSIX, async () => {
    await stubGh({ stdout: 'unused' });
    assert.equal(await nextLine(ISSUE), '/pd:pr-status');

    const cut = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config() });
    assert.equal(cut.ok, true, cut.error);
    assert.equal(await nextLine(ISSUE), '/pd:pr-status');
    assert.deepEqual(await calls(), [], 'pdkit next asked upstream nothing');

    await stubGh({ stderr: 'gh: Not Found (HTTP 404)', code: 1 });
    const refused = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /Slice #2 is stacked on it/);
  });
});

// The general case: /pd:pr runs from `pr-open` for the next slice, and
// `pdkit next` never named it there.
describe('pdkit next for two independent slices, the first one open', () => {
  const ISSUE = 4735;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;
  let lowerTip;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [STACK[0], { slug: 'main-long', title: 'line two', files: [LONG] }] });
    await published(ISSUE, [{ index: 1, subject: 'feat(main): exec takes a theme', pr: 967 }]);
    lowerTip = await git(['rev-parse', LOWER], repo);
    await pr.recordPush({ issue: ISSUE, number: 967, head: lowerTip, home });
  });

  // The cut is made here on every platform: the tests after this one read
  // slice #2's branch.
  test('/pd:pr for the second, cut or not', async () => {
    const line = `/pd:pr ${ISSUE} — slice #2 has no pull request yet, and opens against main`;
    assert.equal(await nextLine(ISSUE), line);

    const cut = await slice.materialize({ issue: ISSUE, index: 2, repoRoot: repo, subject: 'feat(main): line two', home, config: config() });
    assert.equal(cut.ok, true, cut.error);
    assert.equal(await nextLine(ISSUE), line);
  });

  test('its pull request opens against main, and upstream is asked nothing', POSIX, async () => {
    await stubGh({ stdout: 'unused' });
    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo }), { ok: true, base: 'main', index: 2 });
    assert.deepEqual(await calls(), []);
  });

  // A push waiting on the open one is a round already: it comes first.
  test('a branch that no longer stands where its pull request does comes before it', async () => {
    await git(['checkout', '-q', LOWER], repo);
    await writeFiles(repo, { [EXEC]: EXEC_FIX });
    await commitAll(repo, 'fix(main): trim the theme');
    try {
      assert.match(await nextLine(ISSUE), new RegExp(`^/pd:pr-sync 967 — ${LOWER.replaceAll('/', '\\/')} no longer stands where #967 does`));
    } finally {
      await git(['reset', '-q', '--hard', lowerTip], repo);
    }
    assert.equal(await nextLine(ISSUE), `/pd:pr ${ISSUE} — slice #2 has no pull request yet, and opens against main`);
  });

  test('once it is open too, the dashboard', async () => {
    await pr.register({ issue: ISSUE, number: 968, slice: 2, branch: UPPER, base: 'main', home });
    await pr.recordPush({ issue: ISSUE, number: 968, head: await git(['rev-parse', UPPER], repo), home });
    assert.equal(await nextLine(ISSUE), '/pd:pr-status');
  });
});

// Nothing changes for a stack whose slice below is still open.
describe('a slice stacked on one still open', () => {
  const ISSUE = 4729;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-main-long`;

  before(async () => {
    await approvedIssue(ISSUE);
    await published(ISSUE, [
      { index: 1, subject: 'feat(main): exec takes a theme', pr: 949 },
      { index: 2, subject: 'feat(main): line two', pr: 950 },
    ]);
    await git(['checkout', '-q', UPPER], repo);
  });

  test('stands on the branch below, and every consumer reads it as before', POSIX, async () => {
    assert.deepEqual(await standing(ISSUE, 2), { ok: true, base: LOWER, kind: 'stacked' });
    assert.deepEqual(await shipped(ISSUE, 2, UPPER), [EXEC, LONG]);

    const context = await prepare({ issue: ISSUE, slice: 2, repoRoot: repo, home });
    assert.equal(context.base, LOWER);
    assert.equal(context.baseInfo.kind, 'local');
    assert.equal(context.baseInfo.stands, undefined);

    assert.equal((await measuredDrift(ISSUE)).units[1].base, LOWER);

    await stubGh({ stdout: LOWER });
    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo }), { ok: true, base: LOWER, index: 2 });
  });

  test('a fix below is cascaded up as before', async () => {
    await git(['checkout', '-q', LOWER], repo);
    await writeFiles(repo, { [EXEC]: EXEC_FIX });
    await commitAll(repo, 'fix(main): trim the theme');

    const result = await cascade(ISSUE);

    assert.equal(result.ok, true, JSON.stringify(result.results));
    assert.deepEqual(result.rebased, [2]);
    assert.deepEqual(result.kept, []);
    assert.deepEqual(result.held, []);
    assert.equal(await git(['merge-base', LOWER, UPPER], repo), await git(['rev-parse', LOWER], repo));
  });

  test('the refusal from a fork says what makes "merge that slice first" true', POSIX, async () => {
    await stubGh({ stderr: 'gh: Not Found (HTTP 404)', code: 1 });

    const result = await pullRequestBase({ issue: ISSUE, branch: UPPER, config: GH_CONFIG, home, repoRoot: repo });

    assert.equal(result.ok, false);
    assert.match(result.error, /Slice #2 is stacked on it/);
    assert.match(result.error, /merge that slice first: once #949 is read merged — pdkit pr refresh 949 —/);
    assert.match(result.error, /\/pd:resume moves it/);
    assert.match(result.error, /--base main/);
  });
});
