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

// Contract for rebuilding a slice's branch: `pdkit slice materialize --force`.
//
// After the cut the branch is the slice. A review fix lands on it, and the
// working branch the slice was cut from stays where the cut left it; the
// commit the graph records, `source.ref`, moves only when the graph is cut
// again. `--force` rebuilds the branch from that commit, so on a branch with a
// fix after the cut it discarded the fix, and the next push took it off the
// pull request. Issues with pull requests open had such fixes on their slice
// branches, and two skills sent sessions to `--force` with nothing to stop it.
//
// What is defended here: a rebuild that would drop work is refused before
// anything moves, and says how to keep the work — the graph cut again from
// where the work is; the two cases where a rebuild drops nothing still go
// through; and the re-cut it names keeps the fix.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed } from './helpers/audit-review.js';
import { cleanup, commitAll, git, initRepo, packageMap, seedWorkspace, writeFiles, writeTask } from './helpers/repo-fixture.js';
import { validationFinished } from './helpers/validation-record.js';
import { issueDir } from '../lib/config.js';
import * as slice from '../lib/slice.js';
import * as state from '../lib/state.js';

const EXEC = 'packages/main/src/exec.ts';
const THEME = 'packages/ui/src/theme.ts';
const SPEC = 'packages/main/src/exec.spec.ts';

const CUT = {
  [EXEC]: '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme; }\n',
  [THEME]: '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "dark";\n',
};
const FIXED = '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme.trim(); }\n';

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
  repo = await initRepo('pdkit-rebuild-');
  home = await initRepo('pdkit-rebuild-home-');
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
 * @param {{slices: Array<object>, hypothesis?: number, whyDeviates?: string}} cut
 */
async function approvedIssue(issue, cut) {
  await git(['checkout', '-B', working(issue), 'main'], repo);
  await writeFiles(repo, CUT);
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
    facts: await factsOf(issue, working(issue)),
    proposal: { strategy: 'prefer-independent', whyDeviates: cut.whyDeviates, slices: cut.slices },
  });
  assert.equal(set.ok, true, JSON.stringify(set.problems));

  await state.transition(issue, 'sliced', { home });
  const approved = await state.transition(issue, 'slices-approved', { home, approvedBy: 'the owner' });
  assert.equal(approved.ok, true, approved.error);
}

/**
 * The facts a `slice set --ref <ref>` reads.
 *
 * @param {number} issue
 * @param {string} ref
 */
function factsOf(issue, ref) {
  return slice.facts({ issue, repoRoot: repo, home, config: config(), packageMap: packageMap(repo), ref });
}

/**
 * @param {number} issue
 * @param {object} [extra]
 */
function materialize(issue, extra = {}) {
  return slice.materialize({ issue, index: 1, repoRoot: repo, subject: 'feat(main): exec takes a theme', home, config: config(), ...extra });
}

/**
 * Everything a refusal must leave as it was: where each branch points, what
 * the tree has checked out and holds, and the graph on disk.
 *
 * @param {number} issue
 * @param {string[]} branches
 */
async function onDisk(issue, branches) {
  return {
    heads: await Promise.all(branches.map((branch) => git(['rev-parse', `refs/heads/${branch}`], repo))),
    checkedOut: await git(['rev-parse', '--abbrev-ref', 'HEAD'], repo),
    status: await git(['status', '--porcelain'], repo),
    exec: await readFile(join(repo, EXEC), 'utf8'),
    graph: await readFile(join(issueDir(home, issue), 'slices.json'), 'utf8'),
  };
}

/**
 * The stored cut, given back to `slice set` — what `pdkit slice show --json`
 * prints, which is what a re-cut from another branch sets again.
 *
 * @param {number} issue
 */
async function storedCut(issue) {
  return { ...(await slice.read(issue, { home })), problems: [] };
}

describe('a review fix on the slice branch after the cut', () => {
  const ISSUE = 4660;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    const made = await materialize(ISSUE);
    assert.equal(made.ok, true, made.error);
  });

  test('the cut is on record, each file as the branch got it', async () => {
    const stored = (await slice.read(ISSUE, { home })).slices[0];

    assert.equal(stored.materialized.commit, await git(['rev-parse', `refs/heads/${BRANCH}`], repo));
    assert.deepEqual(stored.materialized.files, {
      [EXEC]: await git(['rev-parse', `${BRANCH}:${EXEC}`], repo),
      [THEME]: await git(['rev-parse', `${BRANCH}:${THEME}`], repo),
    });
  });

  test('--force is refused, and nothing on disk moves', async () => {
    // The fix lands where a round of review puts it: on the branch, which the
    // tree stands on since the cut.
    await writeFiles(repo, { [EXEC]: FIXED });
    const fix = await commitAll(repo, 'fix(main): trim the theme, as the reviewer asked');
    const before = await onDisk(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await materialize(ISSUE, { force: true });

    assert.equal(result.ok, false, 'a rebuild from the cut would drop the fix');
    assert.deepEqual(await onDisk(ISSUE, [BRANCH, working(ISSUE)]), before);
    assert.equal(await git(['show', `${BRANCH}:${EXEC}`], repo), FIXED.trimEnd());

    // What would be lost, with the commit that made it, and the way to keep it.
    assert.deepEqual(result.work.map((entry) => entry.path), [EXEC]);
    assert.equal(result.work[0].commit, fix);
    assert.match(result.error, new RegExp(`${BRANCH} holds work the change set does not`));
    assert.match(result.error, new RegExp(`${EXEC.replaceAll('/', '\\/')} — ${fix.slice(0, 12)} fix\\(main\\): trim the theme`));
    assert.match(result.error, new RegExp(`pdkit slice set --issue ${ISSUE} --from <cut\\.json> --ref ${BRANCH}`));
    assert.match(result.error, new RegExp(`pdkit slice materialize --issue ${ISSUE} --slice 1 --subject "<…>" --force`));
  });

  // Without --force the branch was refused before as well, but the refusal
  // offered --force as the way on, "which discards whatever is on it". It is
  // now the same refusal: the way on is the re-cut.
  test('without --force too, and the refusal no longer offers --force alone', async () => {
    const before = await onDisk(ISSUE, [BRANCH, working(ISSUE)]);

    const result = await materialize(ISSUE);

    assert.equal(result.ok, false);
    assert.deepEqual(await onDisk(ISSUE, [BRANCH, working(ISSUE)]), before);
    assert.match(result.error, /holds work the change set does not/);
    assert.doesNotMatch(result.error, /discards whatever is on it/);
  });

  test('a file the fix adds beside the slice is work too: the rebuild carries only the slice', async () => {
    await writeFiles(repo, { [SPEC]: '// SPDX-License-Identifier: Apache-2.0\n// the case the reviewer asked for\n' });
    const added = await commitAll(repo, 'test(main): cover a padded theme');

    const result = await materialize(ISSUE, { force: true });

    assert.equal(result.ok, false);
    assert.deepEqual(result.work.map((entry) => entry.path).sort(), [EXEC, SPEC].sort());
    assert.equal(result.work.find((entry) => entry.path === SPEC).commit, added);
    assert.match(result.error, /a file the branch added goes into the slice's files/);
  });

  test('the re-cut it names keeps the fix: the graph set again from the branch, then --force', async () => {
    const recut = await slice.set({
      issue: ISSUE,
      config: config(),
      home,
      facts: await factsOf(ISSUE, BRANCH),
      // The added file goes into the slice, as the refusal says.
      proposal: (({ slices, ...rest }) => ({ ...rest, slices: [{ ...slices[0], files: [EXEC, SPEC, THEME] }] }))(await storedCut(ISSUE)),
    });
    assert.equal(recut.ok, true, JSON.stringify(recut.problems));
    const tip = await git(['rev-parse', `refs/heads/${BRANCH}`], repo);
    assert.equal(recut.graph.source.ref, tip);
    assert.equal(recut.graph.source.branch, BRANCH);

    const rebuilt = await materialize(ISSUE, { force: true });

    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(rebuilt.created, true);
    // One commit again, the fix and the test in it: the squash a rebuild is.
    assert.equal(await git(['rev-list', '--count', `main..${BRANCH}`], repo), '1');
    assert.equal(await git(['show', `${BRANCH}:${EXEC}`], repo), FIXED.trimEnd());
    assert.match(await git(['show', `${BRANCH}:${SPEC}`], repo), /the case the reviewer asked for/);
    assert.equal(await git(['log', '-1', '--format=%s', BRANCH], repo), 'feat(main): exec takes a theme');

    const stored = (await slice.read(ISSUE, { home })).slices[0];
    assert.equal(stored.materialized.commit, await git(['rev-parse', `refs/heads/${BRANCH}`], repo));
    assert.deepEqual(Object.keys(stored.materialized.files).sort(), [EXEC, SPEC, THEME].sort());
  });

  // The rebuilt branch holds nothing the cut lacks, so a rebuild for another
  // subject — the fix /pd:pr makes to a commit message — is still one command.
  test('rebuilt from a cut that holds it, the branch rebuilds again with another subject', async () => {
    const again = await materialize(ISSUE, { force: true, subject: 'feat(main): exec takes a theme, trimmed' });

    assert.equal(again.ok, true, again.error);
    assert.equal(await git(['log', '-1', '--format=%s', BRANCH], repo), 'feat(main): exec takes a theme, trimmed');
    assert.equal(await git(['show', `${BRANCH}:${EXEC}`], repo), FIXED.trimEnd());
  });

  test('a squash of the cut and a later fix, made in place and never cut again, is refused all the same', async () => {
    await writeFiles(repo, { [THEME]: '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "dark-high-contrast";\n' });
    await commitAll(repo, 'fix(ui): a high-contrast dark theme');
    // One commit over main, as the one the cut made: only the record of what
    // the cut put there tells the two apart.
    await git(['reset', '--soft', 'main'], repo);
    await git(['commit', '-q', '-m', 'feat(main): exec takes a theme, trimmed'], repo);

    const result = await materialize(ISSUE, { force: true });

    assert.equal(result.ok, false);
    assert.deepEqual(result.work.map((entry) => entry.path), [THEME]);
  });
});

describe('a branch that holds nothing the change set lacks', () => {
  const ISSUE = 4661;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    const made = await materialize(ISSUE);
    assert.equal(made.ok, true, made.error);
  });

  test('a branch nobody touched since the cut is rebuilt from a change set that moved on', async () => {
    // The fix went to the working branch, and the graph was set again from it:
    // the change set is newer than the branch, which is the rebuild's job.
    await git(['checkout', working(ISSUE)], repo);
    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme');
    const reset = await slice.set({ issue: ISSUE, config: config(), home, facts: await factsOf(ISSUE, working(ISSUE)), proposal: await storedCut(ISSUE) });
    assert.equal(reset.ok, true, JSON.stringify(reset.problems));

    // Without --force it is refused, and told that --force drops nothing.
    const asked = await materialize(ISSUE);
    assert.equal(asked.ok, false);
    assert.match(asked.error, /holds nothing the change set lacks/);
    assert.match(asked.error, /--force/);

    const rebuilt = await materialize(ISSUE, { force: true });
    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(await git(['show', `${BRANCH}:${EXEC}`], repo), FIXED.trimEnd());
  });

  test('a branch whose commits after the cut are all in the change set is rebuilt, with them', async () => {
    await writeFiles(repo, { [THEME]: '// SPDX-License-Identifier: Apache-2.0\nexport const theme = "darker";\n' });
    await commitAll(repo, 'fix(ui): a darker theme');
    // The graph read again from the branch, as an amendment's round does.
    const recut = await slice.set({ issue: ISSUE, config: config(), home, facts: await factsOf(ISSUE, BRANCH), proposal: await storedCut(ISSUE) });
    assert.equal(recut.ok, true, JSON.stringify(recut.problems));

    const rebuilt = await materialize(ISSUE, { force: true });

    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(await git(['rev-list', '--count', `main..${BRANCH}`], repo), '1');
    assert.match(await git(['show', `${BRANCH}:${THEME}`], repo), /darker/);
  });

  // A branch cut before the cut was recorded, as every branch with a pull
  // request open was when the record came in. Its own history says where the
  // cut ends, its first commit over the base, as a join reads the subject it
  // was published with.
  test('a branch cut before the record: its first commit over the base is the cut', async () => {
    await git(['checkout', BRANCH], repo);
    const path = join(issueDir(home, ISSUE), 'slices.json');
    const graph = JSON.parse(await readFile(path, 'utf8'));
    for (const entry of graph.slices) delete entry.materialized;
    await writeFiles(home, { [join('issues', String(ISSUE), 'slices.json')]: `${JSON.stringify(graph, null, 2)}\n` });

    // Untouched since: rebuilt.
    const untouched = await materialize(ISSUE, { force: true });
    assert.equal(untouched.ok, true, untouched.error);

    // A fix after it, and the record gone again: refused.
    const rewritten = JSON.parse(await readFile(path, 'utf8'));
    for (const entry of rewritten.slices) delete entry.materialized;
    await writeFiles(home, { [join('issues', String(ISSUE), 'slices.json')]: `${JSON.stringify(rewritten, null, 2)}\n` });
    await writeFiles(repo, { [EXEC]: '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme.trim() || "light"; }\n' });
    await commitAll(repo, 'fix(main): fall back to the light theme');

    const result = await materialize(ISSUE, { force: true });
    assert.equal(result.ok, false);
    assert.deepEqual(result.work.map((entry) => entry.path), [EXEC]);
  });
});

// The other way --force lost a branch: `checkout -B` moved it to the base
// before the slice was applied, so a slice that no longer applied there, or a
// commit the repository's hook refused, left the branch on its base, with its
// commits in the reflog alone and the next push emptying the pull request.
describe('a rebuild that stops partway', () => {
  const ISSUE = 4663;
  const BRANCH = `DESKTOP-${ISSUE}/1-theme-everywhere`;
  let main;

  before(async () => {
    await approvedIssue(ISSUE, { slices: [{ slug: 'theme-everywhere', title: 'a theme for exec', files: [EXEC, THEME] }] });
    const made = await materialize(ISSUE);
    assert.equal(made.ok, true, made.error);
    main = await git(['rev-parse', 'main'], repo);
  });

  after(async () => {
    await git(['branch', '-f', 'main', main], repo);
  });

  test('puts the branch back where it was', async () => {
    // The change set moved on, so the branch holds nothing it lacks; and the
    // base moved under the line the slice changes, so the slice cannot apply.
    await git(['checkout', working(ISSUE)], repo);
    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme');
    const reset = await slice.set({ issue: ISSUE, config: config(), home, facts: await factsOf(ISSUE, working(ISSUE)), proposal: await storedCut(ISSUE) });
    assert.equal(reset.ok, true, JSON.stringify(reset.problems));

    await git(['checkout', 'main'], repo);
    await writeFiles(repo, { [EXEC]: '// SPDX-License-Identifier: Apache-2.0\nexport function exec(_theme: unknown) { return null; }\n' });
    await commitAll(repo, 'refactor(main): somebody else changed exec upstream');
    await git(['checkout', BRANCH], repo);
    const before = await git(['rev-parse', `refs/heads/${BRANCH}`], repo);

    const result = await materialize(ISSUE, { force: true });

    assert.equal(result.ok, false);
    assert.match(result.error, /does not apply to main/);
    assert.match(result.error, new RegExp(`${BRANCH} is back on ${before.slice(0, 12)}, as it was`));
    assert.equal(await git(['rev-parse', `refs/heads/${BRANCH}`], repo), before);
    assert.equal(await git(['status', '--porcelain'], repo), '');
    assert.equal(await git(['show', `${BRANCH}:${EXEC}`], repo), CUT[EXEC].trimEnd());
  });
});

// A stacked branch carries the slice below it as it was when it was cut. Once
// that slice is rebuilt, the old version on the branch above is not that
// branch's work, and a rebuild puts it on the slice below as it is now — what
// the cascade cannot do here, since a rebase replays the old cut onto the new
// one and conflicts. A fix made on the branch above to a file of the slice
// below is still work, and kept.
describe('a stacked slice over one rebuilt since', () => {
  const ISSUE = 4664;
  const LOWER = `DESKTOP-${ISSUE}/1-main-exec`;
  const UPPER = `DESKTOP-${ISSUE}/2-ui-theme`;

  before(async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 2,
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME], baseSlice: 1 },
      ],
    });
    for (const [index, subject] of [
      [1, 'feat(main): exec takes a theme'],
      [2, 'feat(ui): dark theme'],
    ]) {
      const made = await materialize(ISSUE, { index, subject });
      assert.equal(made.ok, true, made.error);
    }

    // The slice below rebuilt from a change set that moved on.
    await git(['checkout', working(ISSUE)], repo);
    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme');
    const reset = await slice.set({ issue: ISSUE, config: config(), home, facts: await factsOf(ISSUE, working(ISSUE)), proposal: await storedCut(ISSUE) });
    assert.equal(reset.ok, true, JSON.stringify(reset.problems));
    const rebuilt = await materialize(ISSUE, { force: true });
    assert.equal(rebuilt.ok, true, rebuilt.error);
  });

  test('a fix on the branch above to a file of the slice below is refused', async () => {
    await git(['checkout', UPPER], repo);
    await writeFiles(repo, { [EXEC]: '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme.toLowerCase(); }\n' });
    const misplaced = await commitAll(repo, 'fix(main): lower-case the theme');

    const refused = await materialize(ISSUE, { index: 2, subject: 'feat(ui): dark theme', force: true });

    assert.equal(refused.ok, false);
    assert.deepEqual(refused.work.map((entry) => [entry.path, entry.commit]), [[EXEC, misplaced]]);
    assert.match(refused.error, new RegExp(`on ${working(ISSUE)}, \`git checkout ${UPPER} -- ${EXEC.replaceAll('/', '\\/')}\``));
    await git(['reset', '--hard', '--quiet', 'HEAD~1'], repo);
  });

  test('without it, the branch is rebuilt on the slice below as that is now', async () => {
    const again = await materialize(ISSUE, { index: 2, subject: 'feat(ui): dark theme', force: true });

    assert.equal(again.ok, true, again.error);
    assert.equal(await git(['merge-base', LOWER, UPPER], repo), await git(['rev-parse', LOWER], repo));
    assert.equal(await git(['show', `${UPPER}:${EXEC}`], repo), FIXED.trimEnd());
    assert.deepEqual((await git(['diff', '--name-only', `${LOWER}...${UPPER}`], repo)).split('\n'), [THEME]);
  });
});

describe('several slices: the work goes back into the change set first', () => {
  const ISSUE = 4662;
  const BRANCH = `DESKTOP-${ISSUE}/1-main-exec`;

  before(async () => {
    await approvedIssue(ISSUE, {
      hypothesis: 1,
      whyDeviates: 'the ui half has another reviewer, and stands alone',
      slices: [
        { slug: 'main-exec', title: 'exec takes a theme', files: [EXEC] },
        { slug: 'ui-theme', title: 'dark theme', files: [THEME] },
      ],
    });
    const made = await materialize(ISSUE);
    assert.equal(made.ok, true, made.error);
    await writeFiles(repo, { [EXEC]: FIXED });
    await commitAll(repo, 'fix(main): trim the theme, as the reviewer asked');
  });

  // The branch holds one slice of two, so a graph read from it would lack the
  // other: the fix goes into the branch the change set is read from.
  test('the refusal names the working branch, not a re-cut from the slice branch', async () => {
    const result = await materialize(ISSUE, { force: true });

    assert.equal(result.ok, false);
    assert.match(result.error, new RegExp(`on ${working(ISSUE)}, \`git checkout ${BRANCH} -- ${EXEC.replaceAll('/', '\\/')}\``));
    assert.match(result.error, new RegExp(`pdkit slice set --issue ${ISSUE} --from <cut\\.json> --ref ${working(ISSUE)}`));
    assert.doesNotMatch(result.error, new RegExp(`--ref ${BRANCH}`));
  });

  test('followed, it keeps the fix; the stored cut keeps the deviation the person approved', async () => {
    await git(['checkout', working(ISSUE)], repo);
    await git(['checkout', BRANCH, '--', EXEC], repo);
    await commitAll(repo, 'fix(main): trim the theme, as the reviewer asked');

    // No whyDeviates in a graph: it keeps the reason under `hypothesis`, and a
    // cut given back as it stands is held to the plan again without it.
    const recut = await slice.set({ issue: ISSUE, config: config(), home, facts: await factsOf(ISSUE, working(ISSUE)), proposal: await storedCut(ISSUE) });
    assert.equal(recut.ok, true, JSON.stringify(recut.problems));
    assert.equal(recut.graph.hypothesis.deviation, 'the ui half has another reviewer, and stands alone');

    const rebuilt = await materialize(ISSUE, { force: true });
    assert.equal(rebuilt.ok, true, rebuilt.error);
    assert.equal(await git(['show', `${BRANCH}:${EXEC}`], repo), FIXED.trimEnd());
  });
});
