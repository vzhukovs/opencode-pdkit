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

// A publish that stopped after its push, walked end to end on a scratch
// repository: the push, the stop before the pull request, and then each step
// `pdkit next` names, run one after another as the skill it names runs it,
// until the pull request is open. No step may refuse what `pdkit next` named,
// and none is named twice.
//
// The real git, against a bare repository standing in for the fork, so what
// was pushed is answered by the fork; `pdkit` through bin/pdkit; `gh` a stub
// on PATH, since a pull request cannot be opened against a local stand-in.
// What a phase runs that this is not about — preflight's two passes,
// upstream's review — stands as the record it writes.
//
// The walks: a graph of one slice, and the quickfix route with no graph. No
// publish under way was read for either, and the next /pd:pr started over,
// its squash moving the branch the fork holds as pushed.
//
// POSIX only: the stub is a shell script.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed } from './helpers/audit-review.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { cleanup, commitAll, git, initRepo, packageMap, seedWorkspace, writeFiles, writeTask } from './helpers/repo-fixture.js';
import { validationFinished } from './helpers/validation-record.js';
import * as gate from '../lib/gate.js';
import * as slice from '../lib/slice.js';
import * as state from '../lib/state.js';

const exec = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BIN = join(ROOT, 'bin', 'pdkit');
const POSIX = { skip: process.platform === 'win32' ? 'the gh stub is a shell script' : false };

const EXEC = 'packages/main/src/exec.ts';
const LONG = 'packages/main/src/long.ts';
const EXEC_CUT = '// SPDX-License-Identifier: Apache-2.0\nexport function exec(theme: string) { return theme; }\n';
const LONG_CUT = '// SPDX-License-Identifier: Apache-2.0\nexport const line2 = "two";\n';

/**
 * A scratch world: a clone of the fork with podman-desktop as its upstream,
 * the bare repository it pushes to as `origin`, a $PDKIT_HOME and a gh stub.
 * `cwd` is where the issue's commands run: the main checkout until the issue
 * has a tree of its own, which a slice's commands are held to.
 *
 * @typedef {{repo: string, fork: string, home: string, stubs: string, trees: string, cwd: string}} World
 */

/**
 * @param {string} prefix
 * @param {string[]} repoLines  what config.yaml says under `repo:`
 * @returns {Promise<World>}
 */
async function world(prefix, repoLines) {
  const repo = await initRepo(`${prefix}repo-`);
  const fork = await realpath(await mkdtemp(join(tmpdir(), `${prefix}fork-`)));
  const home = await realpath(await mkdtemp(join(tmpdir(), `${prefix}home-`)));
  const stubs = await realpath(await mkdtemp(join(tmpdir(), `${prefix}bin-`)));
  const trees = join(repo, '..', `${basename(repo)}-trees`);
  await git(['init', '-q', '--bare', '-b', 'main'], fork);
  await git(['remote', 'add', 'upstream', 'https://github.com/podman-desktop/podman-desktop.git'], repo);
  await git(['remote', 'add', 'origin', fork], repo);
  await writeFile(
    join(home, 'config.yaml'),
    [
      'repo:',
      ...repoLines.map((line) => `  ${line}`),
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
  await writeFile(join(home, 'body.md'), '## What does this PR do?\n\nA fixture.\n');

  // gh as far as a publish needs it: `pr create` opens the pull request
  // numbered in `number`, or is refused while `refuse` is there; `api` says
  // upstream has the branch it is asked about.
  await writeFile(
    join(stubs, 'gh'),
    '#!/bin/sh\n' +
      `printf '%s\\n' "$*" >> '${join(stubs, 'calls.log')}'\n` +
      'if [ "$1" = pr ] && [ "$2" = create ]; then\n' +
      '  cat > /dev/null\n' +
      `  if [ -f '${join(stubs, 'refuse')}' ]; then echo 'GraphQL: something went wrong' >&2; exit 1; fi\n` +
      `  echo "https://github.com/podman-desktop/podman-desktop/pull/$(cat '${join(stubs, 'number')}')"\n` +
      '  exit 0\n' +
      'fi\n' +
      'if [ "$1" = api ]; then echo exists; exit 0; fi\n' +
      'echo "gh stub: nothing answers $*" >&2\n' +
      'exit 1\n',
  );
  await chmod(join(stubs, 'gh'), 0o755);
  return { repo, fork, home, stubs, trees, cwd: repo };
}

/** What GitHub does with the next `gh pr create`: refuses it, or opens #number. */
async function nextPullRequest(w, answer) {
  if (answer === 'refuse') await writeFile(join(w.stubs, 'refuse'), '');
  else {
    await rm(join(w.stubs, 'refuse'), { force: true });
    await writeFile(join(w.stubs, 'number'), String(answer));
  }
}

/** `pdkit <args>` where the issue's commands run, with the world's home and the stub first on PATH. */
async function pdkit(w, args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], {
      cwd: w.cwd,
      env: { ...process.env, PDKIT_HOME: w.home, PATH: `${w.stubs}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

/** A pdkit command a step runs, which must not refuse. */
async function ran(w, args) {
  const result = await pdkit(w, args);
  assert.equal(result.code, 0, `pdkit ${args.join(' ')} refused:\n${result.stderr}`);
  return result.stdout;
}

/** The line `pdkit next` prints: the step it names. */
const next = async (w, issue) => (await ran(w, ['next', String(issue)])).trim();

/** The skill a line names. */
const skillOf = (line) => line.split(' ')[0];

/** What the fork holds for a branch, or null. */
async function forkHead(w, branch) {
  try {
    return await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], w.fork);
  } catch {
    return null;
  }
}

/** The line for a publish under way, its time as the journal has it. */
const underWay = (issue, whose, branch, base) =>
  new RegExp(
    `^/pd:pr ${issue} — ${whose} publish is under way: the gate let a push of ${branch.replaceAll('/', '\\/')} through ` +
      `\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}, and no pull request on record opens from it; it opens against ${base.replaceAll('/', '\\/')}$`,
  );

/**
 * An issue whose change set is on its working branch, cut as `slices` and
 * approved, and the issue's own tree on the working branch, where its
 * commands run from here on: the main checkout stays on the base branch.
 *
 * @param {World} w
 * @param {number} issue
 * @param {Array<object>} slices
 */
async function approved(w, issue, slices) {
  const config = { repo: { base_branch: 'main', package_manager: 'npm' }, branches: { sliced: 'DESKTOP-{issue}/{index}-{slug}' }, worktrees: { root: w.trees, copy_files: [] }, slicing: { strategy: 'prefer-independent', max_files_per_slice: 12, layer_order: ['main', 'ui', 'tests'], verify: { worktree: 'reuse', install: 'never' } } };
  const working = `DESKTOP-${issue}/work`;
  await git(['checkout', '-q', '-B', working, 'main'], w.repo);
  await writeFiles(w.repo, { [EXEC]: EXEC_CUT, [LONG]: LONG_CUT });
  await commitAll(w.repo, 'feat: the whole change set');

  await approvablePlan(issue, { home: w.home, slices: slices.length });
  await writeTask({ home: w.home, issue, id: 'T1', satisfies: ['R1'], owns: [] });
  await auditReviewed(issue, { home: w.home });
  await validationFinished(issue, { home: w.home });
  for (const to of ['triaged', 'planned', 'plan-approved', 'implemented', 'validated', 'audited']) {
    const moved = await state.transition(issue, to, { home: w.home });
    assert.equal(moved.ok, true, moved.error);
  }
  const set = await slice.set({
    issue,
    config,
    home: w.home,
    facts: await slice.facts({ issue, repoRoot: w.repo, home: w.home, config, packageMap: packageMap(w.repo), ref: working }),
    proposal: { strategy: 'prefer-independent', whyDeviates: undefined, slices },
  });
  assert.equal(set.ok, true, JSON.stringify(set.problems));
  assert.equal((await state.transition(issue, 'sliced', { home: w.home })).ok, true);
  const approval = await state.transition(issue, 'slices-approved', { home: w.home, approvedBy: 'the owner' });
  assert.equal(approval.ok, true, approval.error);

  await git(['checkout', '-q', 'main'], w.repo);
  const made = await ran(w, ['worktree', 'create', '--issue', String(issue), '--branch', working]);
  w.cwd = made.split('\n')[0].trim();
}

/**
 * /pd:pr for slice `index` as far as its publish: the branch cut, the record
 * preflight's two passes write for its commit, then `pdkit publish`.
 *
 * @returns {Promise<{branch: string, head: string, published: {code: number, stdout: string, stderr: string}}>}
 */
async function publishSlice(w, issue, index, subject) {
  const cut = await ran(w, ['slice', 'materialize', '--issue', String(issue), '--slice', String(index), '--subject', subject]);
  const branch = /** @type {string} */ ((await slice.read(issue, { home: w.home })).slices.find((entry) => entry.index === index)?.branch);
  assert.match(cut, new RegExp(branch.replaceAll('/', '\\/')));
  const head = await git(['rev-parse', 'HEAD'], w.cwd);
  await preflightGreen(issue, { home: w.home, head, branch, slice: index });
  const published = await pdkit(w, ['publish', '--issue', String(issue), '--branch', branch, '--title', subject, '--body', join(w.home, 'body.md'), '--slice', String(index)]);
  return { branch, head, published };
}

describe('a graph of one slice, its publish stopped after its push', () => {
  const ISSUE = 4752;
  const TITLE = 'feat(main): exec takes a theme, line two';
  /** @type {World} */
  let w;
  let branch;
  let pushed;

  before(async () => {
    w = await world('pdkit-stopped-one-', ['base_branch: main', 'package_manager: npm', 'upstream: podman-desktop/podman-desktop', 'fork: contributor1/podman-desktop']);
    await seedWorkspace(w.repo);
    await commitAll(w.repo, 'chore: seed');
    await approved(w, ISSUE, [{ slug: 'main-exec', title: 'exec and line two', files: [EXEC, LONG] }]);

    await nextPullRequest(w, 'refuse');
    const stopped = await publishSlice(w, ISSUE, 1, TITLE);
    assert.equal(stopped.published.code, 1);
    assert.match(stopped.published.stderr, /IS PUSHED .* the pull request was NOT opened/);
    branch = stopped.branch;
    pushed = stopped.head;
    await gate.revokeAll({ home: w.home });
  });

  after(async () => {
    await cleanup(w.repo, w.fork, w.home, w.stubs, w.trees);
  });

  test('/pd:pr for slice #1, then the same publish, and the pull request opens', POSIX, async () => {
    const named = [];
    let line = await next(w, ISSUE);
    named.push(line);
    assert.match(line, underWay(ISSUE, 'slice #1\'s', branch, 'main'));

    // stopped.md: nothing moves the branch — materialize without --force
    // takes it as it is cut — and the fork has the commit it stands on.
    await ran(w, ['slice', 'materialize', '--issue', String(ISSUE), '--slice', '1', '--subject', TITLE]);
    assert.equal(await git(['rev-parse', branch], w.repo), pushed);
    assert.equal(await forkHead(w, branch), pushed);
    // The record holds for that commit; the person's yes again; the same
    // publish, whose push is the same commit.
    await nextPullRequest(w, 991);
    const finished = await ran(w, ['publish', '--issue', String(ISSUE), '--branch', branch, '--title', TITLE, '--body', join(w.home, 'body.md'), '--slice', '1']);
    assert.match(finished, /preflight's record still holds/);
    assert.match(finished, /pull\/991/);

    line = await next(w, ISSUE);
    named.push(line);
    assert.equal(line, '/pd:pr-status');
    assert.deepEqual(named.map(skillOf), ['/pd:pr', '/pd:pr-status'], named.join('\n'));
  });
});

describe('the quickfix route, its publish stopped after its push', () => {
  const ISSUE = 4753;
  const BRANCH = `DESKTOP-${ISSUE}/fix-thing`;
  const TITLE = 'fix(main): the thing';
  /** @type {World} */
  let w;
  let pushed;

  before(async () => {
    w = await world('pdkit-stopped-quickfix-', ['upstream: podman-desktop/podman-desktop', 'fork: contributor1/podman-desktop']);
    await writeFiles(w.repo, { 'README.md': 'x\n' });
    await commitAll(w.repo, 'chore: start');
    await git(['checkout', '-q', '-b', BRANCH], w.repo);
    await writeFiles(w.repo, { 'fix.ts': 'export const fixed = true;\n' });
    pushed = await commitAll(w.repo, TITLE);
    const adopted = await state.adopt(ISSUE, { home: w.home, state: 'quickfix', route: 'quickfix', reason: 'a fixture' });
    assert.equal(adopted.ok, true, adopted.error);

    // `publish` earns preflight-green before its token: a stop after the
    // push leaves the issue there, on this route as on any.
    await preflightGreen(ISSUE, { home: w.home, head: pushed, branch: BRANCH });
    await nextPullRequest(w, 'refuse');
    const stopped = await pdkit(w, ['publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', TITLE, '--body', join(w.home, 'body.md')]);
    assert.equal(stopped.code, 1);
    assert.match(stopped.stderr, /IS PUSHED .* the pull request was NOT opened/);
    assert.equal((await state.read(ISSUE, { home: w.home })).state, 'preflight-green');
    await gate.revokeAll({ home: w.home });
  });

  after(async () => {
    await cleanup(w.repo, w.fork, w.home, w.stubs, w.trees);
  });

  test('/pd:pr for the issue\'s own publish, then the same publish, and the pull request opens', POSIX, async () => {
    const named = [];
    let line = await next(w, ISSUE);
    named.push(line);
    assert.match(line, underWay(ISSUE, 'its', BRANCH, 'main'));

    // stopped.md: step 1 checks the branch out and does not squash it.
    await ran(w, ['branch', 'create', '--issue', String(ISSUE), '--slug', 'fix-thing']);
    assert.equal(await git(['rev-parse', 'HEAD'], w.repo), pushed);
    assert.equal(await forkHead(w, BRANCH), pushed);
    await nextPullRequest(w, 992);
    const finished = await ran(w, ['publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', TITLE, '--body', join(w.home, 'body.md')]);
    assert.match(finished, /preflight's record still holds/);
    assert.match(finished, /pull\/992/);

    line = await next(w, ISSUE);
    named.push(line);
    assert.equal(line, '/pd:pr-status');
    assert.deepEqual(named.map(skillOf), ['/pd:pr', '/pd:pr-status'], named.join('\n'));
  });
});
