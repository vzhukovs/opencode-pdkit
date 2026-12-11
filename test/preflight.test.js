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

// Tests for lib/preflight — the runner, script scoping, and the checks that
// run commands.
//
// The property that matters most is that preflight cannot be green by
// accident. A check that could not run, a script that no longer exists, a test
// command that was killed — each of those has a way of looking like a pass, and
// each is asserted here to look like what it is instead.
//
// Commands run against a fixture repository with npm scripts that echo and
// exit, so the checks are exercised for real rather than mocked.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed } from './helpers/audit-review.js';
import { cleanup, commitAll, git as gitIn, initRepo, packageMap, seedWorkspace, writeFiles, writeTask } from './helpers/repo-fixture.js';
import { emits, exits } from './helpers/commands.js';
import { validationFinished } from './helpers/validation-record.js';
import { capture } from '../lib/evidence.js';
import * as ids from '../lib/ids.js';
import * as validation from '../lib/validation.js';
import { BODY_DEPENDENT, BODY_NOT_DRAFTED, CHECK_IDS, format, loadChecks, prepare, run, skipForBody, waitingForBody } from '../lib/preflight/index.js';
import { nextContext } from '../lib/next-context.js';
import * as pr from '../lib/pr.js';
import * as preflightRecord from '../lib/preflight/record.js';
import * as slice from '../lib/slice.js';
import * as state from '../lib/state.js';
import { staleCopyright } from '../lib/preflight/checks/maintainer-rules.js';
import { candidatesFor, covers, offDisk, runScript, scopedScripts, typecheckScripts, unrunnable } from '../lib/preflight/scope.js';
import { buildPackageMap } from '../lib/repo.js';

const execFileAsync = promisify(execFile);

let repo;
let home;

const SCRIPTS = {
  'lint:check': emits('linted\n'),
  'test:main': emits('main tests ok\n'),
  'test:unit': emits('all unit tests ok\n'),
  'test:renderer': exits(1, { err: 'renderer failed\n' }),
  typecheck: emits('typechecked\n'),
};

before(async () => {
  repo = await mkdtemp(join(tmpdir(), 'pdkit-preflight-repo-'));
  home = await mkdtemp(join(tmpdir(), 'pdkit-preflight-home-'));

  const git = (args) => execFileAsync('git', args, { cwd: repo, encoding: 'utf8' });

  await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'root', scripts: SCRIPTS }, null, 2));
  await writeFile(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  await writeFile(join(repo, '.pdkit.yaml'), 'repo:\n  package_manager: npm\n');

  for (const [dir, name] of [
    ['packages/main', '@podman-desktop/main'],
    ['packages/renderer', 'renderer'],
  ]) {
    await mkdir(join(repo, dir, 'src'), { recursive: true });
    await writeFile(join(repo, dir, 'package.json'), JSON.stringify({ name }));
  }

  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'user.name', 'Test']);
  await writeFile(join(repo, 'packages/main/src/base.ts'), 'export const base = 1;\n');
  await git(['add', '-A']);
  await git(['commit', '-q', '-m', 'chore: base']);

  await git(['checkout', '-q', '-b', 'DESKTOP-5001/work']);
  await writeFile(join(repo, 'packages/main/src/added.ts'), 'export const added = 1;\n');
  await git(['add', '-A']);
  await git(['commit', '-q', '-m', 'feat(main): add\n\nSigned-off-by: Test <test@example.com>']);

  await buildPackageMap(repo, {
    home,
    config: { slicing: { layer_order: ['main', 'renderer'] } },
  });
});

after(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

/** @returns {Promise<import('../lib/preflight/index.js').PreflightContext>} */
const context = (overrides = {}) => prepare({ issue: 5001, repoRoot: repo, home, ...overrides });

describe('the runner', () => {
  test('loads a module for every declared check', async () => {
    const checks = await loadChecks();

    assert.equal(checks.length, CHECK_IDS.length);
    assert.deepEqual(checks.map((check) => check.id), CHECK_IDS);
    for (const check of checks) assert.equal(typeof check.run, 'function', `${check.id} has no run()`);
  });

  // A file under checks/ that CHECK_IDS does not name is a check that never
  // runs, and nothing else would say so.
  test('CHECK_IDS names every file under checks/, and only those', async () => {
    const files = (await readdir(new URL('../lib/preflight/checks/', import.meta.url))).filter((name) => name.endsWith('.js'));

    assert.deepEqual(files.map((name) => basename(name, '.js')).sort(), [...CHECK_IDS].sort());
  });

  // BODY_DEPENDENT is a copy of what the checks say about themselves. The
  // order is the list's own and nothing reads it, so the sets are compared.
  test('BODY_DEPENDENT is exactly the checks that export needsBody', async () => {
    const checks = await loadChecks();

    assert.deepEqual(checks.filter((check) => check.needsBody).map((check) => check.id).sort(), [...BODY_DEPENDENT].sort());
    assert.equal(new Set(BODY_DEPENDENT).size, BODY_DEPENDENT.length);
    for (const check of checks) assert.equal(typeof check.needsBody, 'boolean', `${check.id}: needsBody`);
  });

  // The second pass of the /pd:pr flow needs only these four. Re-running
  // `pnpm test` on three packages to re-read a paragraph is minutes of
  // nothing.
  test('loadChecks can be narrowed, and refuses a name it does not have', async () => {
    const narrowed = await loadChecks(BODY_DEPENDENT);

    assert.deepEqual(narrowed.map((check) => check.id).sort(), [...BODY_DEPENDENT].sort());
    await assert.rejects(() => loadChecks(['nope']), /no such check: nope/);
  });

  test('every body-dependent check really does read the body', async () => {
    const prepared = await context();

    for (const id of BODY_DEPENDENT) {
      const checks = await loadChecks([id]);
      const withoutBody = (await run({ ...prepared, prBody: null }, checks)).results[0];

      // Either it has nothing to say about this diff, or it defers. What it
      // must never do is pass on a body it has not seen — and it must never
      // fail *because* the body is absent, which is what `skip` is for.
      if (withoutBody.status === 'pass') {
        assert.match(
          withoutBody.summary,
          /nothing|untouched|no requirements|no e2e test/,
          `${id} passed without a body for a reason that is not "nothing to check"`,
        );
      }
      if (withoutBody.status === 'fail') {
        assert.doesNotMatch(
          withoutBody.summary,
          /\bbody\b/i,
          `${id} failed for lack of a body rather than deferring; that is what skip is for`,
        );
      }
    }
  });

  test('prepare gathers the repository state once, for every check', async () => {
    const prepared = await context();

    assert.equal(prepared.branch, 'DESKTOP-5001/work');
    assert.equal(prepared.base, 'main');
    assert.deepEqual(prepared.changedFiles, ['packages/main/src/added.ts']);
    assert.equal(prepared.commits.length, 1);
    assert.ok('lint:check' in prepared.scripts);
    assert.equal(prepared.prBody, null);
  });

  // A report listing three problems is one round trip; three reports of one
  // problem each are three.
  test('every check runs even after one fails', async () => {
    const report = await run(await context());

    assert.equal(report.results.length, CHECK_IDS.length);
    assert.deepEqual(report.results.map((result) => result.id), CHECK_IDS);
  });

  // The failure mode this guards against: preflight going green on the
  // strength of a bug in preflight.
  test('a check that throws is a failure, not a pass', async () => {
    const throwing = (blocking) => ({
      id: blocking ? 'broken-blocking' : 'broken-advisory',
      blocking,
      run: async () => {
        throw new Error('boom');
      },
    });

    const report = await run(await context(), [throwing(true), throwing(false)]);

    assert.equal(report.results[0].status, 'fail');
    assert.match(report.results[0].summary, /the check itself failed: boom/);
    assert.equal(report.ok, false, 'a check that could not run must not leave the report green');

    // A non-blocking check that breaks is worth knowing about but does not
    // stop a push.
    assert.equal(report.results[1].status, 'warn');
  });

  test('a warning does not block, a failure does', async () => {
    const fixed = (id, status, blocking) => ({
      id,
      blocking,
      run: async () => ({ id, status, blocking, summary: id }),
    });

    assert.equal((await run(await context(), [fixed('a', 'warn', false)])).ok, true);
    assert.equal((await run(await context(), [fixed('b', 'skip', true)])).ok, true);
    assert.equal((await run(await context(), [fixed('c', 'fail', true)])).ok, false);
  });

  test('the e2e checks pass only because this diff carries no test, and say so', async () => {
    // They used to be stubs returning `skip`. Now they answer, and the answer
    // on a diff with no spec in it has to name that reason — a bare `pass` here
    // would be indistinguishable from a check that examined a test and liked it.
    const report = await run(await context());

    for (const id of ['e2e-stability', 'e2e-environment']) {
      const result = report.results.find((entry) => entry.id === id);
      assert.equal(result.status, 'pass', id);
      assert.match(result.summary, /no e2e test in this diff/, id);
    }
  });

  test('validation-evidence fails an unvalidated issue on the standard route', async () => {
    const report = await run(await context(), await loadChecks(['validation-evidence']));

    assert.equal(report.results[0].status, 'fail');
    assert.match(report.results[0].summary, /nothing was validated/);
  });

  test('validation-evidence skips the quickfix route, which does not validate at all', async () => {
    const prepared = await context();
    const report = await run({ ...prepared, route: 'quickfix' }, await loadChecks(['validation-evidence']));

    assert.equal(report.results[0].status, 'skip');
    assert.match(report.results[0].summary, /quickfix/);
  });

  test('slice-standalone skips on work that was never sliced, and says that is why', async () => {
    const report = await run(await context(), await loadChecks(['slice-standalone']));

    assert.equal(report.results[0].status, 'skip');
    assert.match(report.results[0].summary, /no slice graph/);
  });

  test('format marks a red report and counts the blocking failures', () => {
    const text = format({
      ok: false,
      results: [
        { id: 'lint', status: 'pass', blocking: true, summary: 'lint:check' },
        { id: 'tests', status: 'fail', blocking: true, summary: 'failing: test:main', remedy: 'fix them' },
      ],
    });

    assert.match(text, /preflight: RED/);
    assert.match(text, /1 blocking failure\./);
    assert.match(text, /→ fix them/);
  });

  // The first pass is where a body is written from: a check that waits for the
  // body says what it will hold the body to, and that list is what step 4 of
  // /pd:pr writes from — the lines a plan decided the body must disclose, the
  // screenshots the validation took. Printed for those, and only for those: a
  // failing check's output is a run's, and --json carries it.
  test('format lists what a check waiting for the body will hold it to, and only that', () => {
    const text = format({
      ok: true,
      results: [
        {
          id: 'ui-evidence',
          status: 'skip',
          blocking: true,
          summary: `1 component(s) changed, 1 screenshot(s) in validation — ${BODY_NOT_DRAFTED}`,
          remedy: 'show the change',
          output: 'packages/renderer/src/lib/Card.svelte\nV1 the card (R1) — /home/issues/1/validation/artefacts/V1.png',
          waitingFor: 'body',
        },
        { id: 'ci-blind-spots', status: 'skip', blocking: true, summary: BODY_NOT_DRAFTED, output: 'packaging\n  build/x\n\nbuild configuration\n  vite.config.ts', waitingFor: 'body' },
        { id: 'tests', status: 'pass', blocking: true, summary: 'test:main', output: 'the whole run, which --json has' },
      ],
    });

    assert.match(
      text,
      /^ {2}· ui-evidence {12}1 component\(s\) changed, 1 screenshot\(s\) in validation — the PR body is not drafted yet\n {6}packages\/renderer\/src\/lib\/Card\.svelte\n {6}V1 the card \(R1\) — \/home\/issues\/1\/validation\/artefacts\/V1\.png\n {6}→ show the change$/m,
    );
    assert.match(text, /^ {6}packaging\n {8}build\/x\n {6}build configuration\n {8}vite\.config\.ts$/m, 'blank lines dropped, indentation kept');
    assert.doesNotMatch(text, /the whole run/);
  });
});

describe('script scoping', () => {
  // None of these mappings is derivable, which is the whole reason candidates
  // are tried instead of a name being computed.
  test('candidates cover the shapes podman-desktop actually uses', () => {
    assert.ok(candidatesFor('test', { name: '@podman-desktop/core-api', path: 'packages/api' }).includes('test:core-api'));
    assert.ok(candidatesFor('test', { name: '@podman-desktop/ui-svelte', path: 'packages/ui' }).includes('test:ui'));
    assert.ok(candidatesFor('test', { name: 'podman', path: 'extensions/podman' }).includes('test:extensions:podman'));
  });

  test('scoping picks the script for the package the diff touches', async () => {
    const scope = await scopedScripts(await context(), { verb: 'test', fallback: ['test:unit'] });

    assert.deepEqual(scope.packages, ['@podman-desktop/main']);
    assert.deepEqual(scope.scripts, ['test:main']);
    assert.equal(scope.usedFallback, false);
  });

  // The fallback is not silent. A package that quietly stopped being covered
  // has to be visible in the report rather than absorbed by a green tick.
  test('a package with no script of its own names itself in unresolved', async () => {
    const scope = await scopedScripts(await context(), { verb: 'typecheck', fallback: ['typecheck'] });

    assert.deepEqual(scope.unresolved, ['@podman-desktop/main']);
    assert.equal(scope.usedFallback, true);
    assert.deepEqual(scope.scripts, ['typecheck']);
  });

  // Seen on a live run: a preload-only slice ran typecheck:preload in slice
  // verify and in preflight, passed both, and broke the renderer's typecheck on
  // upstream CI. A type error lands in the consumer of a change, so the whole
  // typecheck is the default even where the package has a script of its own.
  test('typecheck is the whole repository, even when the package has its own script', async () => {
    const prepared = await context();
    const scope = await typecheckScripts({ ...prepared, scripts: { ...prepared.scripts, 'typecheck:main': 'x', typecheck: 'y' } });

    assert.deepEqual(scope.scripts, ['typecheck']);
    assert.equal(scope.whole, true);
    assert.deepEqual(scope.packages, ['@podman-desktop/main']);
  });

  test('typecheck_scope: packages brings the per-package scripts back', async () => {
    const prepared = await context();
    const scope = await typecheckScripts({
      ...prepared,
      scripts: { ...prepared.scripts, 'typecheck:main': 'x', typecheck: 'y' },
      config: { ...prepared.config, preflight: { ...prepared.config.preflight, typecheck_scope: 'packages' } },
    });

    assert.deepEqual(scope.scripts, ['typecheck:main']);
    assert.equal(scope.whole, false);
  });

  test('a repository with no whole typecheck falls back to the scoped answer, and says so', async () => {
    const prepared = await context();
    const { typecheck: _whole, ...rest } = prepared.scripts;
    const scope = await typecheckScripts({ ...prepared, scripts: { ...rest, 'typecheck:main': 'x' } });

    assert.deepEqual(scope.scripts, ['typecheck:main']);
    assert.equal(scope.whole, false);
  });

  test('the typecheck check says when it was narrower than the repository', async () => {
    const prepared = await context();
    const checks = await loadChecks(['typecheck']);
    const narrowed = await run(
      { ...prepared, config: { ...prepared.config, preflight: { ...prepared.config.preflight, typecheck_scope: 'packages' } } },
      checks,
    );
    const whole = await run(prepared, checks);

    assert.match(whole.results[0].summary, /whole repository/);
    assert.doesNotMatch(narrowed.results[0].summary, /whole repository/);
  });

  test('runScript uses the configured package manager', async () => {
    assert.equal(runScript(await context(), 'test:main'), 'npm run test:main');
  });
});

describe('the checks that run commands', () => {
  test('tests: a passing script passes, and the output is attached', async () => {
    const report = await run(await context());
    const result = report.results.find((entry) => entry.id === 'tests');

    assert.equal(result.status, 'pass');
    assert.match(result.output, /main tests ok/);
  });

  test('lint: resolves lint:check rather than lint', async () => {
    const report = await run(await context());
    const result = report.results.find((entry) => entry.id === 'lint');

    assert.equal(result.status, 'pass');
    assert.equal(result.summary, 'lint:check');
  });

  // What a failing gate has to look like: red, named, and carrying the output
  // that says why.
  test('a failing script fails the report and blocks it', async () => {
    const prepared = await context();
    const report = await run({
      ...prepared,
      changedFiles: ['packages/renderer/src/x.ts'],
      changed: [{ status: 'M', path: 'packages/renderer/src/x.ts' }],
    });
    const result = report.results.find((entry) => entry.id === 'tests');

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /test:renderer/);
    assert.match(result.output, /renderer failed/);
    assert.equal(report.ok, false);
  });

  // Seen on a live run: a node upgrade left the package manager off PATH, and
  // three checks said "failing" with the remedy for broken tests.
  test('a package manager that is not on PATH is the environment, not the code', async () => {
    const prepared = await context();
    const manager = 'pdkit-no-such-manager';
    const report = await run({ ...prepared, config: { ...prepared.config, repo: { ...prepared.config?.repo, package_manager: manager } } });

    for (const id of ['tests', 'lint', 'typecheck']) {
      const result = report.results.find((entry) => entry.id === id);
      assert.equal(result.status, 'fail', `${id}: nothing was measured, so it cannot pass`);
      assert.match(result.summary, new RegExp(`could not run: ${manager} is not on PATH — the environment, not the code`), id);
      assert.doesNotMatch(result.remedy ?? '', /fix the tests/, id);
    }
    assert.equal(report.ok, false);
  });

  test('unrunnable: only a command-not-found exit counts, and it names what was missing', () => {
    const context = { config: {} };
    const at = (exitCode, stderr) => ({ exitCode, stderr, stdout: '' });

    assert.equal(unrunnable(at(1, 'sh: pnpm: command not found'), context), null, 'exit 1 is a script that ran and failed');
    assert.equal(unrunnable(at(127, 'sh: pnpm: command not found'), context), 'pnpm is not on PATH');
    assert.equal(unrunnable(at(127, 'sh: 1: vitest: not found'), context), '`vitest` is not on PATH (exit 127)');
    assert.equal(unrunnable(at(127, ''), context), 'a command it calls is not on PATH (exit 127)');
    // cmd.exe exits 1 for a command it cannot find; the sentence is the signal.
    const windows = "'pnpm' is not recognized as an internal or external command,\r\noperable program or batch file.";
    assert.equal(unrunnable(at(1, windows), context), 'pnpm is not on PATH');
    assert.equal(unrunnable(at(1, "'vitest' is not recognized as an internal or external command,"), context), '`vitest` is not on PATH (exit 1)');
  });

  test('schemas: skipped when the diff cannot have changed them', async () => {
    const report = await run(await context());
    const result = report.results.find((entry) => entry.id === 'schemas');

    assert.equal(result.status, 'skip');
  });

  // Seen on a live run: "8 checks read the pull request body and had none, so
  // they judged nothing yet" above five of those eight printing a verdict.
  test('only the checks that skipped for want of the body are counted as waiting for it', async () => {
    const report = await run({ ...(await context()), prBody: null });
    const waiting = waitingForBody(report.results);

    for (const id of waiting) assert.ok(BODY_DEPENDENT.includes(id), id);
    for (const result of report.results.filter((entry) => BODY_DEPENDENT.includes(entry.id))) {
      assert.equal(waiting.includes(result.id), result.waitingFor === 'body', `${result.id}: ${result.summary}`);
      assert.equal(result.waitingFor === 'body', result.summary.endsWith(BODY_NOT_DRAFTED), `${result.id}: ${result.summary}`);
    }
    assert.ok(waiting.includes('pr-body-template'), 'the template check always needs the body');
    assert.ok(waiting.length < BODY_DEPENDENT.length, 'on this diff some body-dependent checks answer from the diff alone');
  });

  // The marker is what counts, not the words: a summary reworded tomorrow must
  // not drop a check out of the count, and the phrase alone must not add one.
  test('waitingForBody reads the marker, not the summary', () => {
    const marked = skipForBody({ id: 'extension-api', blocking: true, lead: 'the public API is touched; ', remedy: 'draft it' });
    assert.equal(marked.summary, 'the public API is touched; the PR body is not drafted yet');
    assert.deepEqual(Object.keys(marked), ['id', 'status', 'blocking', 'summary', 'remedy', 'waitingFor']);

    const results = [
      marked,
      { id: 'pr-body-template', status: 'skip', blocking: true, summary: 'reworded, no body yet', waitingFor: 'body' },
      { id: 'pr-body-size', status: 'skip', blocking: false, summary: BODY_NOT_DRAFTED },
      { id: 'steps-to-check', status: 'pass', blocking: true, summary: 'fine', waitingFor: 'body' },
      { id: 'working-tree', status: 'skip', blocking: true, summary: 'n/a', waitingFor: 'body' },
    ];

    assert.deepEqual(waitingForBody(results), ['extension-api', 'pr-body-template']);
  });

  test('a missing script is a skip that says so, never a silent pass', async () => {
    const prepared = await context();
    const report = await run({ ...prepared, scripts: {} });

    for (const id of ['tests', 'lint', 'typecheck', 'schemas']) {
      const result = report.results.find((entry) => entry.id === id);
      assert.equal(result.status, 'skip', `${id} should skip when no script exists`);
      assert.match(result.summary, /no .* script|neither/);
    }
  });
});

// A check that only ever passes is indistinguishable from a check that does
// nothing, so each of these is driven to fail as well.
describe('the upstream rule checks', () => {
  /** Run one check against a context with the given overrides. */
  async function only(id, overrides) {
    const checks = (await loadChecks()).filter((check) => check.id === id);
    const report = await run({ ...(await context()), ...overrides }, checks);
    return report.results[0];
  }

  const sha = 'abcdef1234567890';
  const signed = { 'Signed-off-by': ['Test <test@example.com>'] };

  test('spdx: an added source file without the header fails', async () => {
    await writeFile(join(repo, 'packages/main/src/naked.ts'), 'export const naked = 1;\n');

    const result = await only('spdx', {
      changed: [{ status: 'A', path: 'packages/main/src/naked.ts' }],
    });

    assert.equal(result.status, 'fail');
    assert.match(result.output, /naked\.ts/);
  });

  // Only added files. A modified file that never had a header is somebody
  // else's omission, and adopting it grows the diff for no reason.
  test('spdx: a modified file without the header is not this branch problem', async () => {
    const result = await only('spdx', {
      changed: [{ status: 'M', path: 'packages/main/src/naked.ts' }],
    });

    assert.equal(result.status, 'pass');
  });

  test('spdx: an added svelte file needs no header', async () => {
    await writeFile(join(repo, 'packages/renderer/src/X.svelte'), '<div/>\n');

    const result = await only('spdx', {
      changed: [{ status: 'A', path: 'packages/renderer/src/X.svelte' }],
    });

    assert.equal(result.status, 'pass');
    assert.match(result.summary, /no added files need a header/);
  });

  test('conventional-commits: an unknown type fails, and the remedy is not rebase -i', async () => {
    const result = await only('conventional-commits', {
      commits: [{ sha, subject: 'improve(main): things', body: '', trailers: signed }],
    });

    assert.equal(result.status, 'fail');
    assert.match(result.output, /not one of the accepted types/);
    assert.match(result.remedy, /reset --soft/);
    assert.doesNotMatch(result.remedy, /rebase -i(?! *,? *which)/);
  });

  // The design's correction against podman-desktop's own commitlint
  // (2026-07-30, in the Claude Code version), at the point where it would
  // otherwise reject valid work every week.
  test('conventional-commits: a missing scope passes with a note', async () => {
    const result = await only('conventional-commits', {
      commits: [{ sha, subject: 'fix: guard the empty case', body: '', trailers: signed }],
    });

    assert.equal(result.status, 'pass');
    assert.match(result.output, /scope/);
  });

  test('signed-off-by: none fails', async () => {
    const result = await only('signed-off-by', {
      commits: [{ sha, subject: 'fix(main): x', body: '', trailers: {} }],
    });

    assert.equal(result.status, 'fail');
    assert.match(result.remedy, /commit with -s/);
  });

  test('signed-off-by: two fails, and the remedy names what produced them', async () => {
    const result = await only('signed-off-by', {
      commits: [{ sha, subject: 'fix(main): x', body: '', trailers: { 'Signed-off-by': ['A <a@b>', 'A <a@b>'] } }],
    });

    assert.equal(result.status, 'fail');
    assert.match(result.remedy, /rebase -i/);
    assert.match(result.remedy, /reset --soft/);
  });

  test('extension-api: touching the declaration without a drafted body defers rather than passes', async () => {
    const result = await only('extension-api', {
      changedFiles: ['packages/extension-api/src/extension-api.d.ts'],
      prBody: null,
    });

    assert.equal(result.status, 'skip');
    assert.match(result.summary, /not drafted yet/);
  });

  test('extension-api: a body that skips disposal fails', async () => {
    const result = await only('extension-api', {
      changedFiles: ['packages/extension-api/src/extension-api.d.ts'],
      prBody: 'This is backward compatible with existing extensions.',
    });

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /disposal/);
  });

  test('extension-api: a body covering both passes', async () => {
    const result = await only('extension-api', {
      changedFiles: ['packages/extension-api/src/extension-api.d.ts'],
      prBody: 'Backward compatible: the field is optional. The listener is disposed with the extension.',
    });

    assert.equal(result.status, 'pass');
  });

  test('extension-api: an untouched declaration is skipped', async () => {
    const result = await only('extension-api', { changedFiles: ['packages/main/src/x.ts'] });
    assert.equal(result.status, 'skip');
  });
});

// Without this one every other result is ambiguous: the file checks read the
// committed diff and the command checks run the working tree.
describe('working-tree', () => {
  async function check() {
    const checks = await loadChecks(['working-tree']);
    return (await run(await context(), checks)).results[0];
  }

  // Earlier blocks leave files behind on purpose — the spdx cases need a file
  // on disk to read. This check is the one that notices, so it starts from a
  // clean fixture rather than from whatever ran before it.
  before(async () => {
    await execFileAsync('git', ['add', '-A'], { cwd: repo });
    await execFileAsync('git', ['commit', '-q', '-m', 'chore: fixture leftovers\n\nSigned-off-by: Test <test@example.com>'], { cwd: repo });
  });

  test('a clean tree passes', async () => {
    assert.equal((await check()).status, 'pass');
  });

  test('an uncommitted change blocks, and the remedy says why it matters', async () => {
    await writeFile(join(repo, 'packages/main/src/base.ts'), 'export const base = 2;\n');

    const result = await check();
    assert.equal(result.status, 'fail');
    assert.match(result.summary, /uncommitted/);
    assert.match(result.remedy, /base\.\.\.HEAD.*working tree/s);

    await execFileAsync('git', ['checkout', '--', 'packages/main/src/base.ts'], { cwd: repo });
  });

  // An untracked scratch file changes nothing about what is pushed — unless
  // it is a spec file, in which case the test run covers code no reviewer
  // will ever see.
  test('an untracked file warns without blocking', async () => {
    await writeFile(join(repo, 'scratch.md'), 'notes\n');

    const result = await check();
    assert.equal(result.status, 'warn');
    assert.match(result.output, /scratch\.md/);

    await rm(join(repo, 'scratch.md'));
  });
});

describe('the artefact checks', () => {
  async function only(id, overrides) {
    const checks = (await loadChecks()).filter((check) => check.id === id);
    const report = await run({ ...(await context()), ...overrides }, checks);
    return report.results[0];
  }

  /** A body with the sections these checks read. */
  const body = ({ steps = '1. Build → it builds\n2. Run → it runs\n3. Restart → still fine', notes = '- Checked on macOS.', extra = '' } = {}) =>
    `### What issues does this PR fix or reference?\n\nFixes #5001\n${extra}\n\n### How to test this PR?\n\n${steps}\n\n**Notes for reviewers**\n${notes}\n\n- [ ] Tests are covering the bug fix or the new feature\n`;

  // The threshold this measures had never been measured: it was a judgment
  // made at triage, on an estimate, before any code existed.
  describe('quickfix-size', () => {
    test('it says nothing on any other route', async () => {
      assert.equal((await only('quickfix-size', { route: 'standard' })).status, 'skip');
    });

    test('it reports the size and never blocks', async () => {
      const result = await only('quickfix-size', {
        route: 'quickfix',
        config: { quickfix: { max_changed_lines: 20, max_files: 3 } },
      });

      assert.equal(result.blocking, false);
      assert.equal(result.status, 'pass');
      assert.match(result.summary, /tests excluded/);
    });

    test('a test does not count against the fix it covers', async () => {
      // Issue #18248, live: one production line and 62 test lines. Counted
      // together that is 64 against a threshold of 20, so a blocking version
      // would have escalated a one-line fix into full planning for being
      // properly tested — which is how a route meant to keep small changes
      // small would start producing thinner tests.
      const root = await initRepo('pdkit-qfsize-');

      try {
        await writeFiles(root, { 'packages/main/src/thing.ts': 'export const a = 1;\n' });
        await commitAll(root, 'chore: base');
        await gitIn(['checkout', '-q', '-b', 'work'], root);
        await writeFiles(root, {
          'packages/main/src/thing.ts': 'export const a = 2;\n',
          'packages/main/src/thing.spec.ts': `${'// a long test\n'.repeat(60)}`,
        });
        await commitAll(root, 'fix: it');

        const check = (await loadChecks(['quickfix-size']))[0];
        const result = await check.run({
          route: 'quickfix',
          repoRoot: root,
          base: 'main',
          ref: 'work',
          config: { quickfix: { max_changed_lines: 20, max_files: 3 } },
        });

        assert.equal(result.status, 'pass', '62 test lines must not escalate a two-line fix');
        assert.match(result.summary, /2 line\(s\) in 1 file\(s\), plus 60 test line\(s\) in 1/);
      } finally {
        await cleanup(root);
      }
    });

    test('a fix that outgrew the route warns and names the way back', async () => {
      const result = await only('quickfix-size', {
        route: 'quickfix',
        config: { quickfix: { max_changed_lines: 0, max_files: 3 } },
      });

      assert.equal(result.status, 'warn');
      assert.equal(result.blocking, false, 'a warning here must not stop a push');
      assert.match(result.remedy, /pdkit issue escalate/);
      // The check runs in a review round's preflight too, where the pull
      // request is open and escalate refuses: the way back there is a rework.
      assert.match(result.remedy, /pdkit issue rework <n> --reason/);
      assert.match(result.remedy, /nothing here decides it/);
    });
  });

  test('branch-name: a branch for another issue fails', async () => {
    const result = await only('branch-name', { issue: 9999 });

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /names issue 5001.*for 9999/);
  });

  test('branch-name: a branch that is not ours fails', async () => {
    assert.equal((await only('branch-name', { branch: 'my-feature' })).status, 'fail');
    assert.equal((await only('branch-name', { branch: null })).status, 'fail');
  });

  test('branch-name: the right branch passes', async () => {
    assert.equal((await only('branch-name', {})).status, 'pass');
  });

  // The defect this check found in itself: the section ran on past its own
  // steps and counted "Notes for reviewers" and the template checkbox as
  // steps with no expected result, failing a body the plugin had produced.
  test('steps-to-check: notes and the checkbox are not steps', async () => {
    const result = await only('steps-to-check', { prBody: body() });

    assert.equal(result.status, 'pass');
    assert.equal(result.summary, '3 steps, each with an expected result');
  });

  // Six checks read the body and each reads a part of it; none asked whether
  // the body is the shape the template declares. On 18834 a body written by
  // hand rather than rendered passed all six while missing upstream's own test
  // checkbox and the attribution footer — and was published that way.
  describe('pr-body-template', () => {
    /** The template, filled in, as `pdkit render prBody` would produce it. */
    async function rendered() {
      const template = await readFile(join(process.cwd(), 'templates', 'pr-body.md'), 'utf8');
      return template.replaceAll('{{testsCovered}}', ' ').replaceAll(/\{\{\w+\}\}/g, 'text');
    }

    test('a rendered body passes', async () => {
      const result = await only('pr-body-template', { prBody: await rendered() });

      assert.equal(result.status, 'pass');
    });

    test('a body missing the attribution footer fails', async () => {
      const result = await only('pr-body-template', { prBody: (await rendered()).replace(/<sub>[\s\S]*<\/sub>/, '') });

      assert.equal(result.status, 'fail');
      assert.match(result.output, /Prepared with podman-desktop-kit/);
      assert.match(result.remedy, /pdkit render prBody/);
    });

    // Upstream's line, not ours, and the half that costs a reviewer something.
    test("a body missing upstream's test checkbox fails", async () => {
      const result = await only('pr-body-template', {
        prBody: (await rendered()).replace('- [ ] Tests are covering the bug fix or the new feature', ''),
      });

      assert.equal(result.status, 'fail');
      assert.match(result.output, /Tests are covering/);
    });

    // The box is there to be ticked; ticking it is filling the template in.
    test("a body with upstream's test checkbox ticked passes", async () => {
      for (const mark of ['x', 'X']) {
        const result = await only('pr-body-template', {
          prBody: (await rendered()).replace('- [ ] Tests are covering', `- [${mark}] Tests are covering`),
        });

        assert.equal(result.status, 'pass', `- [${mark}]`);
      }
    });

    // The box is filled from a value now, and validateSections compares only
    // the text around it: an empty value passed it as a bullet nobody can tick.
    test("a box left empty is not upstream's checkbox", async () => {
      const result = await only('pr-body-template', {
        prBody: (await rendered()).replace('- [ ] Tests are covering', '- [] Tests are covering'),
      });

      assert.equal(result.status, 'fail');
      assert.equal(result.summary, "upstream's test checkbox is not a box GitHub renders");
      assert.equal(result.output, '- [] Tests are covering the bug fix or the new feature');
      assert.match(result.remedy, /`testsCovered` is `x`/);
    });

    test('a missing section is named too', async () => {
      const result = await only('pr-body-template', { prBody: (await rendered()).replace('### How to test this PR?', '') });

      assert.equal(result.status, 'fail');
      assert.match(result.output, /How to test this PR/);
    });

    // Extra content is not a defect. Reporting it would push whoever wrote the
    // body to say less, which is the opposite of what a reviewer wants.
    test('saying more than the template asked for is fine', async () => {
      const result = await only('pr-body-template', { prBody: `${await rendered()}\n\n### Anything else\n\nA note.\n` });

      assert.equal(result.status, 'pass');
    });

    test('with no body it defers rather than failing', async () => {
      const result = await only('pr-body-template', { prBody: null });

      assert.equal(result.status, 'skip');
      assert.match(result.remedy, /has to read it/);
    });
  });

  // The other side of the bound above, and the failure it produced on the first
  // multi-slice live run: eight steps written as `**1. Set up**` were reported
  // as "0 steps, at least 3 are required" with a remedy about writing more of
  // them. The answer took reading this check's source.
  test('steps-to-check: says when a bold sub-heading cut the section short', async () => {
    const result = await only('steps-to-check', {
      prBody: body({
        steps:
          '**1. Set up**\n' +
          '1. Build the app → it starts\n' +
          '**2. Observe**\n' +
          '2. Open Settings → the panel appears\n' +
          '3. Restart the machine → the list refreshes',
      }),
    });

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /the section ends at a bold sub-heading, 3 more are below it/);
    assert.equal(result.output, '**1. Set up**', 'the line that cut it is named');
    assert.match(result.remedy, /plain numbered list/);
  });

  test('steps-to-check: fewer than three fails', async () => {
    const result = await only('steps-to-check', { prBody: body({ steps: '1. Build → it builds\n2. Run → it runs' }) });

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /at least 3/);
    assert.doesNotMatch(result.summary, /bold/, 'genuinely too few steps is not blamed on formatting');
  });

  // A step is not a line. Written out, one usually runs to three — the action,
  // the command, and what should come back — and reading only the first says
  // the step states no result while the reviewer is looking straight at one.
  // Found on a live run, where all four steps were reported as vague.
  test('steps-to-check: the result may sit on the step own continuation lines', async () => {
    const result = await only('steps-to-check', {
      prBody: body({
        steps:
          '1. Start a container with a long command:\n' +
          '   `podman run -d --name long-cmd alpine sleep 3600`\n' +
          '   Expected: the container starts.\n' +
          '2. Open the Summary tab.\n' +
          '   Expected: the command wraps inside the pane.\n' +
          '3. Look at the rest of the card.\n' +
          '   Expected: every field is still visible.',
      }),
    });

    assert.equal(result.status, 'pass', result.output);
    assert.equal(result.summary, '3 steps, each with an expected result');
  });

  // The bound on that. Continuation is indentation, because taking everything
  // up to the next number would let unindented prose further down the section
  // satisfy a step that says nothing — the exact failure this check is for.
  test('steps-to-check: unindented prose does not rescue a vague step', async () => {
    const result = await only('steps-to-check', {
      prBody: body({
        steps:
          '1. Build it\n' +
          '2. Test the dialog\n' +
          '3. Look at it\n' +
          'Afterwards the dialog shows the new label and the list displays it too.',
      }),
    });

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /3 steps do not read as actions/);
  });

  // "Test the dialog" is not a step. What a reviewer needs is what should
  // happen.
  test('steps-to-check: a step with no expected result fails', async () => {
    const result = await only('steps-to-check', {
      prBody: body({ steps: '1. Build it\n2. Test the dialog\n3. Look at it' }),
    });

    assert.equal(result.status, 'fail');
    // The message says what the check can see — a phrasing — rather than
    // claiming the step states no result. See the case below for why.
    assert.match(result.summary, /do not read as actions with a result/);
    assert.match(result.remedy, /An arrow always counts/);
  });

  // Found on the first live run, on a body written by hand: "it reads `ls -l
  // /etc`" is an expected result, and the check rejected it because `reads` was
  // not in its vocabulary. A check that matches a phrasing has to be honest
  // about matching a phrasing, and wide enough to cover how results get written.
  test('steps-to-check: a result stated without an arrow still counts', async () => {
    const result = await only('steps-to-check', {
      prBody: body({
        steps:
          '1. Open the container details page — the Command field reads `ls -l /etc`\n' +
          '2. Run `podman ps -a` — it lists `multi-arg`\n' +
          '3. Restart the app — the selection is unchanged',
      }),
    });

    assert.equal(result.status, 'pass');
  });

  test('steps-to-check: it applies on the quickfix route too', async () => {
    const result = await only('steps-to-check', {
      route: 'quickfix',
      prBody: body({ steps: '1. Build it' }),
    });

    assert.equal(result.status, 'fail');
  });

  // On podman-desktop#19317 a reviewer asked for a shorter body, its length
  // being in the way of the review. Measured across the author's upstream
  // pull requests, the hand-written ones ran 378-2551 characters and the
  // generated ones up to 14015 — and the complaint arrived on one of the
  // smaller generated ones.
  describe('pr-body-size', () => {
    /** A body of a given shape, with every section the check knows. */
    const sized = ({ what = 'It was broken. Now it is not.', notes = '- Checked on macOS.', steps = '1. Build → it builds\n2. Run → it runs\n3. Restart → still fine' } = {}) =>
      `### What does this PR do?\n\n${what}\n\n### Screenshot / video of UI\n\nn/a — no UI change.\n\n` +
      `### What issues does this PR fix or reference?\n\nFixes #5001\n\n### How to test this PR?\n\n${steps}\n\n` +
      `**Notes for reviewers**\n\n${notes}\n\n- [ ] Tests are covering the bug fix or the new feature\n` +
      `<sub>Prepared with podman-desktop-kit (OpenCode Plugin)</sub>\n`;

    test('a body within its budget passes, and never blocks either way', async () => {
      const result = await only('pr-body-size', { prBody: sized() });

      assert.equal(result.status, 'pass');
      assert.equal(result.blocking, false);
      assert.match(result.summary, /steps \d+ chars, not counted/);
    });

    test('the sections over budget are named, and only those', async () => {
      const result = await only('pr-body-size', {
        prBody: sized({ what: 'x'.repeat(2000), notes: 'y'.repeat(1000) }),
      });

      assert.equal(result.status, 'warn');
      assert.equal(result.blocking, false, 'a long paragraph must not stop a push');
      assert.match(result.output, /! what {2}2000\/900/);
      assert.match(result.output, /! notes for reviewers {2}1000\/400/);
      assert.match(result.output, /^ {2}UI evidence/m, 'a section inside its budget is listed without a mark');
      assert.match(result.remedy, /steps are not the place to save/);
    });

    // The constraint this whole change was made under: the steps are the one
    // section a reviewer executes rather than reads, so counting them would
    // push the one part worth expanding in the direction of the thing this
    // check exists to prevent.
    test('steps of any length are bounded, not counted', async () => {
      const enormous = Array.from({ length: 40 }, (_, index) => `${index + 1}. Do the thing → the thing happened, at length, with fixtures and cleanup`).join('\n');
      const result = await only('pr-body-size', { prBody: sized({ steps: enormous }) });

      assert.equal(result.status, 'pass', 'a thorough set of steps is not a verbose body');
      assert.ok(!/steps.*\/\d/.test(result.output ?? ''), 'the steps carry no budget to be measured against');
    });

    // A bold line of the author's own mid-paragraph is not a section boundary.
    // Treating it as one would stop counting half way and report the number as
    // if it had read the whole section.
    test('only the template markers bound a section', async () => {
      const result = await only('pr-body-size', {
        prBody: sized({ what: `**Two things matter.**\n\n${'x'.repeat(1200)}` }),
      });

      assert.equal(result.status, 'warn');
      assert.match(result.output, /! what {2}12\d\d\/900/, 'the text after the author bold line counts too');
    });

    // A body published before What took in `Where to look` and `Not in this
    // PR` is on GitHub as it was, and /pd:pr-sync judges it there again.
    test('the labels an older body carries are read as part of What', async () => {
      const older = sized({ what: `It was broken.\n\n**Where to look**\n\n${'x'.repeat(500)}\n\n**Not in this PR**\n\n${'y'.repeat(500)}` });
      const result = await only('pr-body-size', { prBody: older });

      assert.equal(result.status, 'warn');
      assert.match(result.output, /! what {2}10\d\d\/900/);
      assert.doesNotMatch(result.output, /where to look|not in this PR/);
    });

    test('nothing to read yet is a skip, not a pass', async () => {
      const result = await only('pr-body-size', { prBody: null });

      assert.equal(result.status, 'skip');
      assert.match(result.remedy, /has to read it/);
    });

    // A screenshot goes in as the link GitHub writes for it, and a link is
    // not something a reviewer reads: the budget is for the words around it.
    test('the markup of an image or a video is not counted, and its caption is', async () => {
      const shown = (ui) => sized().replace('n/a — no UI change.', ui);
      const images = [
        'Before, and after: the platform is chosen.',
        '![before](https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000001)',
        '<img width="1109" height="840" alt="after" src="https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000002" />',
        'https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000003',
        '<video src="https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000004"></video>',
      ].join('\n\n');

      const result = await only('pr-body-size', { prBody: shown(images) });
      assert.equal(result.status, 'pass', result.output);
      const counted = (await only('pr-body-size', { prBody: shown(images.replace('the platform is chosen.', 'x'.repeat(240))) })).output;
      assert.match(counted, /! UI evidence {2}2\d\d\/200/, 'the caption still counts');
    });
  });

  test('ci-blind-spots: an untouched blind area passes', async () => {
    const result = await only('ci-blind-spots', { changedFiles: ['packages/main/src/x.ts'] });
    assert.equal(result.status, 'pass');
  });

  // CI builds on three platforms and runs unit tests on one, and its e2e
  // failures do not block a merge. A green PR is not evidence.
  test('ci-blind-spots: packaging without Notes for reviewers fails', async () => {
    const result = await only('ci-blind-spots', {
      changedFiles: ['.electron-builder.config.cjs'],
      prBody: '### How to test this PR?\n\n1. Build → it builds\n',
    });

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /packaging/);
  });

  test('ci-blind-spots: with the notes, it passes', async () => {
    const result = await only('ci-blind-spots', {
      changedFiles: ['.electron-builder.config.cjs'],
      prBody: body({ notes: '- Packaged and launched on macOS 15; CI only builds the installer.' }),
    });

    assert.equal(result.status, 'pass');
  });

  test('ci-blind-spots: before the body exists it defers rather than passing', async () => {
    const result = await only('ci-blind-spots', { changedFiles: ['packages/main/src/win32-paths.ts'], prBody: null });

    assert.equal(result.status, 'skip');
    assert.match(result.summary, /not drafted yet/);
  });

  // Scenario 7: the diff is mechanical and the risk is one level down, in
  // transitive dependents that unit tests on one platform never load.
  test('ci-blind-spots: a moved lockfile is a blind spot', async () => {
    const result = await only('ci-blind-spots', {
      changedFiles: ['pnpm-lock.yaml', 'packages/main/package.json'],
      prBody: '### How to test this PR?\n\n1. Start it → it starts\n',
    });

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /dependency changes/);
    assert.match(result.remedy, /pnpm why/);
  });

  // A package.json edited on its own installs exactly what was installed
  // before. Asking about it would price the gate at a paragraph per renamed
  // script, and a gate that is expensive to pass is one people route around.
  test('ci-blind-spots: package.json without the lockfile is not one', async () => {
    const result = await only('ci-blind-spots', {
      changedFiles: ['packages/main/package.json'],
      prBody: '### How to test this PR?\n\n1. Start it → it starts\n',
    });

    assert.equal(result.status, 'pass');
  });

  // The remedy used to ask about the platform whatever the finding was. A
  // remedy that names the wrong thing gets answered with the wrong thing.
  test('ci-blind-spots: the remedy asks about what was actually hit', async () => {
    const result = await only('ci-blind-spots', {
      changedFiles: ['pnpm-lock.yaml'],
      prBody: '### How to test this PR?\n\n1. Start it → it starts\n',
    });

    assert.doesNotMatch(result.remedy, /name the platform you checked on/);
  });

  // A warning, because every one of these is sometimes correct. Blocking
  // would train people to route around the gate.
  test('debug-leftovers: warns without blocking', async () => {
    const git = (args) => execFileAsync('git', args, { cwd: repo, encoding: 'utf8' });
    await writeFile(join(repo, 'packages/main/src/messy.ts'), 'export const f = (x: any) => { console.log(x); };\n');
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', 'chore: messy\n\nSigned-off-by: Test <test@example.com>']);

    const checks = (await loadChecks()).filter((check) => check.id === 'debug-leftovers');
    const report = await run(await context(), checks);

    assert.equal(report.results[0].status, 'warn');
    assert.equal(report.ok, true, 'a warning must not block');
    assert.match(report.results[0].summary, /console\.log/);
    assert.match(report.results[0].summary, /any/);
  });
});

describe('maintainer-rules', () => {
  // Scope is the difference between a check that is read and one that is
  // ignored: Playwright specs keep afterEach, extensions may export functions.
  test('a pattern outside the files its rule covers is not reported', async () => {
    const git = (args) => execFileAsync('git', args, { cwd: repo, encoding: 'utf8' });
    await mkdir(join(repo, 'tests/playwright/src'), { recursive: true });
    await writeFile(join(repo, 'tests/playwright/src/flow.spec.ts'), 'afterEach(() => {});\nvi.spyOn(a, "b");\n');
    await mkdir(join(repo, 'extensions/foo/src'), { recursive: true });
    await writeFile(join(repo, 'extensions/foo/src/util.ts'), 'export function helper(): void {}\n');
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', 'chore: elsewhere\n\nSigned-off-by: Test <test@example.com>']);

    const checks = (await loadChecks()).filter((check) => check.id === 'maintainer-rules');
    const report = await run(await context(), checks);

    // The fixture repository is shared and earlier tests leave commits in it,
    // so the claim is about these labels, not about the status as a whole.
    const summary = report.results[0].summary;
    assert.doesNotMatch(summary, /afterEach/);
    assert.doesNotMatch(summary, /vi\.spyOn/);
    assert.doesNotMatch(summary, /export function/);
  });

  // A rule with no exception blocks: upstream's review skill raises every one
  // of these as an `issue:`, and a warning is what let them reach it before.
  test('fails on a rule with no exception, citing the section', async () => {
    const git = (args) => execFileAsync('git', args, { cwd: repo, encoding: 'utf8' });
    await writeFile(
      join(repo, 'packages/main/src/rules.spec.ts'),
      "import { readFile } from 'fs';\nimport x from '../other';\nvi.spyOn(x, 'f');\nafterEach(() => {});\n",
    );
    await writeFile(join(repo, 'packages/main/src/rules.ts'), '/* Copyright (C) 2022-2024 Red Hat, Inc. */\nexport function helper(): void {}\n');
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', 'chore: rules\n\nSigned-off-by: Test <test@example.com>']);

    const checks = (await loadChecks()).filter((check) => check.id === 'maintainer-rules');
    const report = await run(await context(), checks);
    const result = report.results[0];

    assert.equal(result.status, 'fail');
    assert.equal(result.blocking, true);
    assert.equal(report.ok, false, 'a strict hit must stop the push');
    assert.match(result.summary, /vi\.spyOn ×1 \(§2\)/);
    assert.match(result.summary, /afterEach\/afterAll\/beforeAll ×1/);
    assert.match(result.summary, /relative \.\.\/ import ×1 \(§5\)/);
    assert.match(result.summary, /node built-in without node: ×1/);
    assert.match(result.summary, /export function in packages\/main ×1 \(§6\)/);
    assert.match(result.summary, /copyright not \d{4} alone ×1 \(§1\)/);
  });

  // A rule that carries its own condition ("when automocking suffices") is
  // one a grep cannot settle. It warns, and the self-review rules on it.
  test('only warns on a rule whose condition a grep cannot see', async () => {
    const root = await initRepo('pdkit-maintainer-rules-');
    try {
      await writeFiles(root, { 'README.md': 'base\n' });
      await commitAll(root, 'chore: base');
      await gitIn(['checkout', '-q', '-b', 'work'], root);
      await writeFiles(root, { 'packages/main/src/a.spec.ts': "vi.mock(import('./electron.js'), () => ({ app: {} }));\n" });
      await commitAll(root, 'test(main): factory');

      const { run: check } = await import('../lib/preflight/checks/maintainer-rules.js');
      const result = await check({ base: 'main', ref: 'HEAD', repoRoot: root });

      assert.equal(result.status, 'warn');
      assert.match(result.summary, /^to judge: vi\.mock with a factory ×1 \(§2\)/);
      assert.match(result.remedy, /The review decides each hit/);
    } finally {
      await cleanup(root);
    }
  });

  test('each pattern catches its line and leaves the legitimate one alone', async () => {
    const { scan } = await import('../lib/preflight/checks/maintainer-rules.js');
    const labels = (file, line) => scan(file, [line], 2026).map((hit) => hit.label);
    const MAIN = 'packages/main/src/a.ts';
    const SPEC_FILE = 'packages/main/src/a.spec.ts';

    // Caught.
    assert.deepEqual(labels(MAIN, 'const x = foo!.bar;'), ['! non-null assertion']);
    assert.deepEqual(labels(MAIN, 'const a: any = 1;'), ['any']);
    assert.deepEqual(labels(MAIN, '} catch {}'), ['an empty catch']);
    assert.deepEqual(labels(MAIN, '  void this.start();'), ['void to discard a promise']);
    assert.deepEqual(labels(MAIN, 'export const f = async (a: string): Promise<void> => {'), ['exported arrow function in packages/main']);
    assert.deepEqual(labels(MAIN, 'function helper(): void {'), ['file-scope function in packages/main']);
    assert.deepEqual(labels(MAIN, 'const title = app.name;'), ['Electron app.name']);
    assert.deepEqual(labels(SPEC_FILE, 'await new Promise(resolve => setTimeout(resolve, 500));'), ['a real sleep in a unit spec']);
    assert.deepEqual(labels(SPEC_FILE, 'expect(handler).toBeDefined();'), ['expect(…).toBeDefined() instead of assert()']);
    assert.deepEqual(labels('packages/renderer/src/lib/A.svelte', 'let timer: NodeJS.Timeout;'), ['Node types in renderer code']);
    assert.deepEqual(labels('packages/renderer/src/lib/a.ts', 'await tick();'), ['tick() in component code']);

    // Left alone.
    assert.deepEqual(labels(MAIN, 'if (!x) return;'), []);
    assert.deepEqual(labels(MAIN, 'if (a !== b) {}'), []);
    assert.deepEqual(labels(MAIN, "const s = 'hi!';"), []);
    assert.deepEqual(labels(MAIN, 'export const LIMIT = 1;'), []);
    assert.deepEqual(labels(MAIN, 'const company = anything;'), []);
    assert.deepEqual(labels(SPEC_FILE, "vi.mock(import('./util.js'));"), []);
    assert.deepEqual(labels('extensions/foo/src/a.ts', 'export function helper(): void {}'), []);
    // The one exception section 4 names for eslint-disable.
    assert.deepEqual(labels(MAIN, '// eslint-disable-next-line @typescript-eslint/no-empty-object-type'), []);
    assert.deepEqual(labels(MAIN, '// eslint-disable-next-line @typescript-eslint/no-explicit-any'), ['eslint-disable']);
  });

  // Section 4 holds no `as X` without a runtime check, and in a unit spec the
  // check is always there to be had: assert() narrows, vi.mocked() types a
  // mock. A cast of a literal is a fixture written short, which the
  // calibration calls a test-only shortcut, a nit unless it empties the test,
  // so it is the review's call. A typed Mock always has vi.mocked() or
  // vi.fn<…>() to say the same.
  test('a cast of a value and a typed Mock break a rule in a unit spec; a cast of a literal is judged', async () => {
    const { scan } = await import('../lib/preflight/checks/maintainer-rules.js');
    const hits = (file, line) => scan(file, [line], 2026).map((hit) => `${hit.strict ? 'strict' : 'judged'} ${hit.label}`);
    const SPEC_FILE = 'packages/renderer/src/lib/image/Card.spec.ts';
    const VALUE = 'strict as <Type> on a value';
    const LITERAL = 'judged as <Type> on an object or array literal';
    const MOCK = 'strict a typed Mock';

    // A cast of a value.
    assert.deepEqual(hits(SPEC_FILE, 'const card = defaultCard as HTMLElement;'), [VALUE]);
    assert.deepEqual(hits(SPEC_FILE, "expect((input as HTMLInputElement).value).toBe('');"), [VALUE]);
    assert.deepEqual(hits(SPEC_FILE, 'vi.mocked(createFromPath).mockReturnValue(icon as never);'), [VALUE]);
    assert.deepEqual(hits(SPEC_FILE, 'const first = items[0] as ImageInfo;'), [VALUE]);
    assert.deepEqual(hits(SPEC_FILE, 'const options = registry.getOptions() as RequestInit;'), [VALUE]);
    assert.deepEqual(hits(SPEC_FILE, 'render(NavItem, { meta: options.meta as TinroRouteMeta });'), [VALUE]);
    assert.deepEqual(hits('packages/main/src/a.test.ts', 'const port = (server.address() as AddressInfo).port;'), [VALUE]);

    // A cast of a literal: a fixture.
    assert.deepEqual(hits(SPEC_FILE, '} as ImageInfoUI;'), [LITERAL]);
    assert.deepEqual(hits(SPEC_FILE, "containers.set([{ imageId: 'b' } as ContainerInfoUI]);"), [LITERAL]);
    assert.deepEqual(hits(SPEC_FILE, '] as ImageInfo[];'), [LITERAL]);
    assert.deepEqual(hits(SPEC_FILE, 'return [first, second] as Pair;'), [LITERAL]);

    // A typed Mock, reported once where it is a cast as well.
    assert.deepEqual(hits(SPEC_FILE, 'let statsMock: Mock;'), [MOCK]);
    assert.deepEqual(hits(SPEC_FILE, 'const onPull: Mock<(name: string) => void> = vi.fn();'), [MOCK]);
    assert.deepEqual(hits(SPEC_FILE, 'let warn: MockInstance<typeof console.warn>;'), [MOCK]);
    assert.deepEqual(hits(SPEC_FILE, 'function stub(): MockedFunction<typeof fetch> {'), [MOCK]);
    assert.deepEqual(hits(SPEC_FILE, 'const calls = (window.startReceiveLogs as Mock).mock.calls;'), [MOCK]);

    // Left alone: what asserts no type, what renames, words, and the casts
    // that have a pattern of their own.
    assert.deepEqual(hits(SPEC_FILE, "const STATUSES = ['started', 'stopped'] as const;"), []);
    assert.deepEqual(hits(SPEC_FILE, "import { render as renderComponent } from '@testing-library/svelte';"), []);
    assert.deepEqual(hits(SPEC_FILE, "import * as fs from 'node:fs';"), []);
    assert.deepEqual(hits(SPEC_FILE, '  render as renderComponent,'), []);
    assert.deepEqual(hits(SPEC_FILE, 'export { helper as helperForTests };'), []);
    assert.deepEqual(hits(SPEC_FILE, "test('shows the card as selected', async () => {"), []);
    // A comment casts nothing; it breaks a rule of its own.
    assert.deepEqual(hits(SPEC_FILE, '// a match on one tag keeps the others, as the raw object did'), ['strict a comment']);
    assert.deepEqual(hits(SPEC_FILE, ' * renders the list as Image rows'), []);
    assert.deepEqual(hits(SPEC_FILE, 'type Getters<T> = { [K in keyof T as Capitalize<K & string>]: () => T[K] };'), []);
    assert.deepEqual(hits(SPEC_FILE, 'const onPull = vi.fn<(name: string) => void>();'), []);
    assert.deepEqual(hits(SPEC_FILE, 'const provider: MockProvider = new MockProvider();'), []);
    assert.deepEqual(hits(SPEC_FILE, '} as unknown as ProviderInfo;'), ['strict as unknown as']);
    assert.deepEqual(hits(SPEC_FILE, 'const x = y as any;'), ['strict any']);
    // Production code may cast after a check a grep cannot see, and a
    // Playwright spec keeps conventions of its own.
    assert.deepEqual(hits('packages/main/src/config.ts', 'const config = JSON.parse(text) as Config;'), []);
    assert.deepEqual(hits('packages/renderer/src/lib/Input.svelte', 'const value = (event.target as HTMLInputElement).value;'), []);
    assert.deepEqual(hits('tests/playwright/src/flow.spec.ts', 'const card = locator as HTMLElement;'), []);
    assert.deepEqual(hits('tests/playwright/src/flow.spec.ts', 'let stats: Mock;'), []);
  });

  test('a cast of a value or a typed Mock fails the check, and a cast of a fixture only warns', async () => {
    const root = await initRepo('pdkit-maintainer-casts-');
    try {
      await writeFiles(root, { 'README.md': 'base\n' });
      await commitAll(root, 'chore: base');
      await gitIn(['checkout', '-q', '-b', 'work'], root);
      await writeFiles(root, { 'packages/renderer/src/lib/Card.spec.ts': "const images = [{ Id: '1' } as ImageInfo];\n" });
      await commitAll(root, 'test(renderer): a fixture');

      const { run: check } = await import('../lib/preflight/checks/maintainer-rules.js');
      const fixture = await check({ base: 'main', ref: 'HEAD', repoRoot: root });
      assert.equal(fixture.status, 'warn');
      assert.equal(fixture.summary, 'to judge: as <Type> on an object or array literal ×1 (§4)');
      assert.deepEqual(fixture.hits, [
        {
          label: 'as <Type> on an object or array literal',
          section: 4,
          strict: false,
          path: 'packages/renderer/src/lib/Card.spec.ts',
          line: "const images = [{ Id: '1' } as ImageInfo];",
        },
      ]);

      await writeFiles(root, {
        'packages/renderer/src/lib/Card.spec.ts': "const images = [{ Id: '1' } as ImageInfo];\nlet stats: Mock;\nconst card = found as HTMLElement;\n",
      });
      await commitAll(root, 'test(renderer): casts');
      const casts = await check({ base: 'main', ref: 'HEAD', repoRoot: root });
      assert.equal(casts.status, 'fail');
      assert.match(casts.summary, /a typed Mock ×1 \(§2\)/);
      assert.match(casts.summary, /as <Type> on a value ×1 \(§4\)/);
      assert.match(casts.summary, /; to judge: as <Type> on an object or array literal ×1 \(§4\)$/);
      assert.deepEqual(
        casts.hits.map((hit) => [hit.label, hit.strict]),
        [
          ['as <Type> on an object or array literal', false],
          ['a typed Mock', true],
          ['as <Type> on a value', true],
        ],
      );
    } finally {
      await cleanup(root);
    }
  });

  test('a copyright line is stale when it is a range or not this year', () => {
    assert.equal(staleCopyright(' * Copyright (C) 2026 Red Hat, Inc.', 2026), false);
    assert.equal(staleCopyright(' * Copyright (C) 2024 Red Hat, Inc.', 2026), true);
    assert.equal(staleCopyright(' * Copyright (C) 2022-2026 Red Hat, Inc.', 2026), true);
    assert.equal(staleCopyright('const x = 1;', 2026), false);
  });
});

describe('api-surface', () => {
  // The trap itself. A symbol that looks internal but is declared in
  // extension-api.d.ts is public API, with obligations nobody thought they
  // were taking on.
  test('an added export that appears in the public surface fails', async () => {
    const surface = join(repo, 'packages/extension-api/src');
    await mkdir(surface, { recursive: true });
    await writeFile(join(surface, 'extension-api.d.ts'), 'export interface RunOptions { env?: string }\n');

    const git = (args) => execFileAsync('git', args, { cwd: repo, encoding: 'utf8' });
    await writeFile(join(repo, 'packages/main/src/exec.ts'), 'export interface RunOptions { env?: string }\n');
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', 'feat(main): add RunOptions\n\nSigned-off-by: Test <test@example.com>']);

    const checks = (await loadChecks()).filter((check) => check.id === 'api-surface');
    const report = await run(await context(), checks);

    assert.equal(report.results[0].status, 'fail');
    assert.match(report.results[0].output, /RunOptions/);
    assert.match(report.results[0].remedy, /public API/);
  });

  test('an added export that is nowhere in the surface passes', async () => {
    const git = (args) => execFileAsync('git', args, { cwd: repo, encoding: 'utf8' });
    await writeFile(join(repo, 'packages/main/src/internal.ts'), 'export interface PurelyInternal { x: number }\n');
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', 'feat(main): add internal\n\nSigned-off-by: Test <test@example.com>']);

    const checks = (await loadChecks()).filter((check) => check.id === 'api-surface');
    const prepared = await context();
    const report = await run({ ...prepared, changedFiles: ['packages/main/src/internal.ts'] }, checks);

    assert.equal(report.results[0].status, 'pass');
  });
});

// A sliced issue is where preflight stops being a single question. Which slice
// this run is about decides what it is a diff FROM, which requirements it is
// expected to cover, and whether a stored verification still applies — and
// getting any of the three wrong produces a report that is confident about the
// wrong change.
describe('a sliced issue', () => {
  const ISSUE = 7301;
  const API = 'packages/extension-api/src/api.ts';
  const EXEC = 'packages/main/src/exec.ts';

  let sliced;
  let slicedHome;
  let slicedTrees;
  let graph;

  const config = () => ({
    repo: { base_branch: 'main', package_manager: 'npm' },
    branches: { sliced: 'DESKTOP-{issue}/{index}-{slug}' },
    slicing: { layer_order: ['extension-api', 'main', 'ui', 'tests'], verify: { install: 'never' } },
    worktrees: { root: slicedTrees, copy_files: [] },
  });

  before(async () => {
    sliced = await initRepo('pdkit-preflight-sliced-');
    slicedHome = await initRepo('pdkit-preflight-sliced-home-');
    slicedTrees = join(sliced, '..', `${basename(sliced)}-trees`);

    await seedWorkspace(sliced);
    await commitAll(sliced, 'chore: seed');

    await gitIn(['checkout', '-b', `DESKTOP-${ISSUE}/work`], sliced);
    await writeFiles(sliced, {
      [API]: '// SPDX-License-Identifier: Apache-2.0\nexport interface RunOptions { env?: string }\n',
      [EXEC]: '// SPDX-License-Identifier: Apache-2.0\nimport type { RunOptions } from "@fixture/api";\nexport function exec(_o: RunOptions) {}\n',
    });
    await commitAll(sliced, 'feat: change set');

    await state.transition(ISSUE, 'triaged', { home: slicedHome });
    // The R-IDs before the move, as triage's record step allocates them: the
    // move to `planned` waits for one.
    for (let i = 0; i < 2; i += 1) await ids.allocateRequirement(ISSUE, { home: slicedHome });
    await state.transition(ISSUE, 'planned', { home: slicedHome });
    await ids.freezeRequirements(ISSUE, { home: slicedHome });
    await writeTask({ home: slicedHome, issue: ISSUE, id: 'T1', satisfies: ['R1'], owns: [API] });
    await writeTask({ home: slicedHome, issue: ISSUE, id: 'T2', satisfies: ['R2'], owns: [EXEC] });

    const facts = await slice.facts({ issue: ISSUE, repoRoot: sliced, home: slicedHome, config: config(), packageMap: packageMap(sliced) });
    const stored = await slice.set({
      issue: ISSUE,
      proposal: {
        slices: [
          { slug: 'api', title: 'add RunOptions', files: [API], baseSlice: null },
          { slug: 'main-exec', title: 'thread it through', files: [EXEC], baseSlice: 1 },
        ],
      },
      facts,
      config: config(),
      home: slicedHome,
    });
    assert.equal(stored.ok, true, JSON.stringify(stored.problems));

    await slice.verifyAll({ issue: ISSUE, repoRoot: sliced, home: slicedHome, config: config(), packageMap: packageMap(sliced) });
    // The approval reads a plan; written once the graph is set, which this
    // suite cuts from the diff rather than from a plan.
    await approvablePlan(ISSUE, { home: slicedHome, slices: 2 });
    await auditReviewed(ISSUE, { home: slicedHome });
    await validationFinished(ISSUE, { home: slicedHome });

    for (const [index, subject] of [[1, 'feat(extension-api): add RunOptions'], [2, 'feat(main): thread RunOptions']]) {
      for (const to of ['plan-approved', 'implemented', 'validated', 'audited', 'sliced', 'slices-approved']) {
        await state.transition(ISSUE, to, { home: slicedHome, approvedBy: 'test' });
      }
      const made = await slice.materialize({ issue: ISSUE, index, repoRoot: sliced, subject, home: slicedHome, config: config() });
      assert.equal(made.ok, true, made.error);
    }

    graph = await slice.read(ISSUE, { home: slicedHome });
  });

  after(async () => {
    await cleanup(sliced, slicedHome, slicedTrees);
  });

  const on = (overrides = {}) => prepare({ issue: ISSUE, repoRoot: sliced, home: slicedHome, ...overrides });

  test('the base of a stacked slice is its parent branch, not main', async () => {
    // Standing on slice #2's branch, which is where /pd:pr runs preflight.
    await gitIn(['checkout', `DESKTOP-${ISSUE}/2-main-exec`], sliced);
    const prepared = await on();

    assert.equal(prepared.slice, 2, 'the slice is inferred from the branch');
    assert.equal(prepared.base, `DESKTOP-${ISSUE}/1-api`);
    // The whole point: from main this list would also contain slice #1's file.
    assert.deepEqual(prepared.changedFiles, [EXEC]);
  });

  test('and an independent slice still reads against main', async () => {
    await gitIn(['checkout', `DESKTOP-${ISSUE}/1-api`], sliced);
    const prepared = await on();

    assert.equal(prepared.slice, 1);
    assert.equal(prepared.base, 'main');
    assert.deepEqual(prepared.changedFiles, [API]);
  });

  // The base came from the graph and the ref was whatever happened to be
  // checked out, which is right only because the flow runs preflight from the
  // slice's own worktree. Found by dry-running scenario 13: a graph cut from a
  // published pull request, `--slice 1`, and a green report about a diff the
  // slice had nothing to do with.
  test('the ref is the slice branch, not whatever is checked out', async () => {
    const was = await gitIn(['branch', '--show-current'], sliced);
    await gitIn(['checkout', 'main'], sliced);

    try {
      const prepared = await on({ slice: 2 });

      assert.equal(prepared.ref, `DESKTOP-${ISSUE}/2-main-exec`);
      assert.deepEqual(prepared.changedFiles, [EXEC], 'standing on main must not empty the diff');
      assert.equal(prepared.problem, null);
    } finally {
      await gitIn(['checkout', was], sliced);
    }
  });

  // The flow materializes before it runs preflight, so no branch means the run
  // is out of order. Reporting on HEAD instead answers a question nobody asked.
  test('a slice with no branch yet is refused rather than measured', async () => {
    const branch = `DESKTOP-${ISSUE}/2-main-exec`;
    const was = await gitIn(['branch', '--show-current'], sliced);
    const sha = await gitIn(['rev-parse', branch], sliced);
    await gitIn(['checkout', 'main'], sliced);
    await gitIn(['branch', '-D', branch], sliced);

    try {
      const missing = await on({ slice: 2 });

      assert.match(missing.problem ?? '', /has no branch/);
      assert.match(missing.problem ?? '', /materialize/);
      assert.deepEqual(missing.changedFiles, [], 'nothing is measured once the run is refused');
    } finally {
      await gitIn(['branch', branch, sha], sliced);
      await gitIn(['checkout', was], sliced);
    }
  });

  // Work reaches a pull request without ever being materialized when the branch
  // was cut before the graph existed. The graph then names a branch nobody has,
  // and once standing on the only branch the issue had matched no slice at
  // all: `slice-standalone` skipped, advising "run preflight while standing on
  // the slice branch", which is where the session already was.
  describe('a slice published from a branch the graph did not name', () => {
    const PUBLISHED = `DESKTOP-${ISSUE}/store-api`;

    let was;

    before(async () => {
      was = await gitIn(['branch', '--show-current'], sliced);
      await gitIn(['branch', PUBLISHED, `DESKTOP-${ISSUE}/1-api`], sliced);
      // Off it first: the branch is what this worktree has checked out.
      await gitIn(['checkout', 'main'], sliced);
      await gitIn(['branch', '-D', `DESKTOP-${ISSUE}/1-api`], sliced);
      await pr.register({ issue: ISSUE, number: 4300, slice: 1, branch: PUBLISHED, base: 'main', home: slicedHome });
    });

    after(async () => {
      await gitIn(['checkout', 'main'], sliced);
      await gitIn(['branch', `DESKTOP-${ISSUE}/1-api`, PUBLISHED], sliced);
      await gitIn(['branch', '-D', PUBLISHED], sliced);
      await gitIn(['checkout', was], sliced);
      await rm(join(slicedHome, 'issues', String(ISSUE), 'prs.json'), { force: true });
    });

    test('standing on it is recognized as standing on the slice', async () => {
      await gitIn(['checkout', PUBLISHED], sliced);
      const prepared = await on();

      assert.equal(prepared.slice, 1, 'the branch under review is the slice');
      assert.deepEqual(prepared.changedFiles, [API]);
      assert.equal(prepared.problem, null);
    });

    // Telling its author to materialize it would make a second name for one
    // commit, which is what the live run did by hand.
    test('--slice reads it instead of asking for a materialize', async () => {
      await gitIn(['checkout', 'main'], sliced);
      const prepared = await on({ slice: 1 });

      assert.equal(prepared.ref, PUBLISHED);
      assert.deepEqual(prepared.changedFiles, [API]);
      assert.equal(prepared.problem, null);
    });
  });

  // An empty diff passes every file check trivially, so the report comes out
  // green and the gate opens on a branch with nothing on it. Reached in
  // practice by a materialize whose commit the repository's pre-commit hook
  // refused: the branch was created, and empty.
  test('a slice branch with nothing on it is refused, not called green', async () => {
    const branch = `DESKTOP-${ISSUE}/2-main-exec`;
    const was = await gitIn(['branch', '--show-current'], sliced);
    const sha = await gitIn(['rev-parse', branch], sliced);
    await gitIn(['checkout', 'main'], sliced);
    await gitIn(['branch', '-f', branch, `DESKTOP-${ISSUE}/1-api`], sliced);

    try {
      const empty = await on({ slice: 2 });

      assert.match(empty.problem ?? '', /nothing lies between/);
      assert.deepEqual(empty.changedFiles, []);
    } finally {
      await gitIn(['branch', '-f', branch, sha], sliced);
      await gitIn(['checkout', was], sliced);
    }
  });

  // Under a graph nothing is published except a slice, so a run about none of
  // them answers about whatever is checked out. Once, after a join, that was a
  // replaced pull request's branch, reported green.
  test('a branch that is none of the slices is refused rather than measured', async () => {
    const was = await gitIn(['branch', '--show-current'], sliced);
    await gitIn(['checkout', `DESKTOP-${ISSUE}/work`], sliced);

    try {
      const stray = await on();

      assert.match(stray.problem ?? '', /DESKTOP-7301\/work is none of the graph's 2 slices; pass --slice/);
      assert.deepEqual(stray.changedFiles, []);
      assert.match((await on({ slice: 9 })).problem ?? '', /the graph has no slice #9; it has #1, #2/);
    } finally {
      await gitIn(['checkout', was], sliced);
    }
  });

  describe('a slice that replaces published pull requests', () => {
    const OLD = `DESKTOP-${ISSUE}/old-api`;
    const path = () => join(slicedHome, 'issues', String(ISSUE), 'slices.json');

    let was;
    let original;

    before(async () => {
      was = await gitIn(['branch', '--show-current'], sliced);
      await gitIn(['branch', OLD, 'main'], sliced);
      // The replaced pull request carried the index the joined slice now has.
      await pr.register({ issue: ISSUE, number: 4301, slice: 1, branch: OLD, base: 'main', home: slicedHome });
      original = await readFile(path(), 'utf8');
      const joined = JSON.parse(original);
      joined.slices[0].supersedes = [4301];
      await writeFile(path(), JSON.stringify(joined, null, 2));
    });

    after(async () => {
      await writeFile(path(), original);
      await gitIn(['checkout', was], sliced);
      await gitIn(['branch', '-D', OLD], sliced);
      await rm(join(slicedHome, 'issues', String(ISSUE), 'prs.json'), { force: true });
    });

    test('--slice reads the slice branch, not the replaced pull request', async () => {
      const prepared = await on({ slice: 1 });

      assert.equal(prepared.ref, `DESKTOP-${ISSUE}/1-api`);
      assert.deepEqual(prepared.changedFiles, [API]);
      assert.equal(prepared.problem, null);
    });

    test('standing on the replaced branch says whose it is', async () => {
      await gitIn(['checkout', OLD], sliced);
      const prepared = await on();

      assert.equal(prepared.slice, undefined);
      assert.match(prepared.problem ?? '', /it is the branch of #4301, which a joined slice replaces/);
    });
  });

  test('a one-slice graph is about that slice wherever preflight stands', async () => {
    const path = join(slicedHome, 'issues', String(ISSUE), 'slices.json');
    const original = await readFile(path, 'utf8');
    const one = JSON.parse(original);
    one.slices = one.slices.slice(0, 1);
    await writeFile(path, JSON.stringify(one, null, 2));
    const was = await gitIn(['branch', '--show-current'], sliced);
    await gitIn(['checkout', `DESKTOP-${ISSUE}/work`], sliced);

    try {
      const prepared = await on();

      assert.equal(prepared.slice, 1);
      assert.equal(prepared.ref, `DESKTOP-${ISSUE}/1-api`);
      assert.deepEqual(prepared.changedFiles, [API]);
    } finally {
      await writeFile(path, original);
      await gitIn(['checkout', was], sliced);
    }
  });

  test('slice-standalone passes on a fresh green verification', async () => {
    const report = await run(await on(), await loadChecks(['slice-standalone']));

    assert.equal(report.results[0].status, 'pass', report.results[0].summary);
    assert.match(report.results[0].summary, /slice #1 standalone on main/);
  });

  // "Verified" must not decay into "was verified once", and on a materialized
  // branch a mismatch also means the branch is not what was verified.
  test('slice-standalone fails once the branch moves away from what was verified', async () => {
    await writeFiles(sliced, { [API]: '// SPDX-License-Identifier: Apache-2.0\nexport interface RunOptions { env?: string; cwd?: string }\n' });
    await commitAll(sliced, 'fix(extension-api): add cwd');

    const report = await run(await on(), await loadChecks(['slice-standalone']));

    assert.equal(report.results[0].status, 'fail');
    assert.match(report.results[0].summary, /stale/);
    assert.match(report.results[0].remedy, /slice verify/);

    await gitIn(['reset', '--hard', 'HEAD~1'], sliced);
  });

  // Seen on a live run: `slice verify` and the preflight after it ran the
  // same typecheck, lint and tests on the same commit, and together outlived a
  // 600-second tool timeout.
  test('scripts the verification already ran on this very commit are not run again', async () => {
    await gitIn(['checkout', `DESKTOP-${ISSUE}/1-api`], sliced);
    // As recorded before trees were kept, so the branch is built rather than
    // taken from the change set's run, and its receipt names this commit.
    const graphPath = join(slicedHome, 'issues', String(ISSUE), 'slices.json');
    const recorded = JSON.parse(await readFile(graphPath, 'utf8'));
    for (const entry of recorded.slices) if (entry.verification) delete entry.verification.tree;
    await writeFile(graphPath, JSON.stringify(recorded, null, 2));
    await slice.verifyAll({ issue: ISSUE, repoRoot: sliced, home: slicedHome, config: config(), packageMap: packageMap(sliced) });
    const receipt = await readFile(join(slicedHome, 'issues', String(ISSUE), 'verify', 'S1.md'), 'utf8');
    const head = (await gitIn(['rev-parse', 'HEAD'], sliced)).trim();
    assert.ok(receipt.includes(`- Commit: ${head}`), 'the fixture has to verify the branch commit itself');

    const report = await run(await on(), await loadChecks(['tests', 'lint', 'typecheck']));
    for (const result of report.results) {
      assert.equal(result.status, 'pass', `${result.id}: ${result.summary}`);
      assert.match(result.summary, new RegExp(`passed in slice verify on ${head.slice(0, 11)}`), result.id);
    }

    // A tracked change is code that commit does not hold: run them.
    const path = join(sliced, API);
    const original = await readFile(path, 'utf8');
    await writeFile(path, `${original}// edited\n`);
    try {
      const dirty = await run(await on(), await loadChecks(['lint']));
      assert.doesNotMatch(dirty.results[0].summary, /passed in slice verify/);
    } finally {
      await writeFile(path, original);
    }
  });

  // A reworded message or a squash makes a new commit of the same tree, and a
  // branch materialized from the verified change set is that build's tree to
  // the byte. The receipt of either names another commit: the old one, or the
  // base the change set was built on. Matched by commit only, a slice's first
  // preflight ran again what its verification had just run.
  test('a green verification of this very tree counts too, and says it was the tree', async () => {
    await gitIn(['checkout', `DESKTOP-${ISSUE}/1-api`], sliced);
    const was = (await gitIn(['rev-parse', 'HEAD'], sliced)).trim();
    const graphPath = join(slicedHome, 'issues', String(ISSUE), 'slices.json');
    const original = await readFile(graphPath, 'utf8');
    await gitIn(['commit', '--amend', '-q', '-m', 'feat(extension-api): add RunOptions, reworded'], sliced);

    try {
      const head = (await gitIn(['rev-parse', 'HEAD'], sliced)).trim();
      const tree = (await gitIn(['rev-parse', 'HEAD^{tree}'], sliced)).trim();
      assert.notEqual(head, was);
      assert.equal(JSON.parse(original).slices[0].verification.tree, tree, 'the fixture has to hold a verification of this tree');

      const report = await run(await on(), await loadChecks(['tests', 'lint', 'typecheck']));
      for (const result of report.results) {
        assert.equal(result.status, 'pass', `${result.id}: ${result.summary}`);
        assert.match(result.summary, new RegExp(`passed in slice verify on the same tree \\(${tree.slice(0, 11)}\\)`), result.id);
        assert.equal(result.measured.head, null, `${result.id}: the receipt's commit is not this tree's`);
      }

      // Green is the condition: a record of this tree that is not green answers nothing.
      const red = JSON.parse(original);
      red.slices[0].verification.ok = false;
      await writeFile(graphPath, JSON.stringify(red, null, 2));
      const again = await run(await on(), await loadChecks(['lint']));
      assert.doesNotMatch(again.results[0].summary, /passed in slice verify/);
    } finally {
      await writeFile(graphPath, original);
      await gitIn(['reset', '-q', '--hard', was], sliced);
    }
  });

  test('a part set beside another is a step, as a chained one is', () => {
    const run_ = { command: 'npm run typecheck && npm run test:unit & npm run lint:check' };

    assert.equal(covers(run_, ['typecheck']), true);
    assert.equal(covers(run_, ['test:unit']), true);
    assert.equal(covers(run_, ['lint:check']), true);
    assert.equal(covers(run_, ['test:unit', 'lint:check']), true);
    assert.equal(covers(run_, ['test:main']), false);
    assert.equal(covers({ command: 'npm run typecheck && npm run lint:check && npm run test:unit' }, ['lint:check']), true);
  });

  // The file checks follow the slice's branch wherever the tree stands; the
  // scripts run what is on disk. In the issue's tree on the branch its slices
  // were cut from, a green from tests, lint and typecheck would be about that
  // branch and reported as the slice's.
  describe('a tree standing on another commit than the slice', () => {
    const SCRIPTED = ['tests', 'lint', 'typecheck'];
    let was;

    before(async () => {
      was = await gitIn(['branch', '--show-current'], sliced);
      await gitIn(['checkout', `DESKTOP-${ISSUE}/work`], sliced);
    });

    after(async () => {
      await gitIn(['checkout', was], sliced);
    });

    test('the scripts are not run, and the report says where to run them', async () => {
      const path = join(slicedHome, 'issues', String(ISSUE), 'slices.json');
      const original = await readFile(path, 'utf8');
      const unverified = JSON.parse(original);
      delete unverified.slices[0].verification.evidence;
      await writeFile(path, JSON.stringify(unverified, null, 2));

      try {
        const prepared = await on({ slice: 1 });
        assert.equal(prepared.ref, `DESKTOP-${ISSUE}/1-api`);
        assert.notEqual(prepared.diskSha, prepared.headSha);

        const report = await run(prepared, await loadChecks(SCRIPTED));
        assert.equal(report.ok, false);
        for (const result of report.results) {
          assert.equal(result.status, 'fail', result.id);
          assert.equal(result.blocking, true, result.id);
          assert.match(result.summary, new RegExp(`^not run: this tree has DESKTOP-${ISSUE}/work at [0-9a-f]{11} checked out`), result.id);
          assert.ok(result.remedy.includes(`git switch DESKTOP-${ISSUE}/1-api`), result.id);
          assert.equal(result.output, undefined, `${result.id} ran something`);
        }
        // The file checks still read the slice's own diff.
        assert.deepEqual(prepared.changedFiles, [API]);
      } finally {
        await writeFile(path, original);
      }
    });

    test('a verification that ran them on the slice\'s commit still counts', async () => {
      const report = await run(await on({ slice: 1 }), await loadChecks(SCRIPTED));
      for (const result of report.results) {
        assert.equal(result.status, 'pass', `${result.id}: ${result.summary}`);
        assert.match(result.summary, /passed in slice verify/, result.id);
      }
    });
  });

  test('on the slice\'s own branch nothing is refused', async () => {
    const was = await gitIn(['branch', '--show-current'], sliced);
    await gitIn(['checkout', `DESKTOP-${ISSUE}/1-api`], sliced);
    try {
      const prepared = await on({ slice: 1 });
      assert.equal(prepared.diskSha, prepared.headSha);
      assert.equal(offDisk('tests', true, prepared), null);
    } finally {
      await gitIn(['checkout', was], sliced);
    }
  });

  test('and fails when the attached run has been edited', async () => {
    const path = join(slicedHome, 'issues', String(ISSUE), 'verify', 'S1.md');
    const original = await readFile(path, 'utf8');
    await writeFile(path, original.replace(/typecheck ok/, 'everything is fine, trust me'));

    const report = await run(await on(), await loadChecks(['slice-standalone']));

    assert.equal(report.results[0].status, 'fail');
    assert.match(report.results[0].summary, /not a valid capture/);

    await writeFile(path, original);
  });

  test('a slice that never passed cannot be pushed on the strength of the graph', async () => {
    const path = join(slicedHome, 'issues', String(ISSUE), 'slices.json');
    const original = await readFile(path, 'utf8');
    const broken = JSON.parse(original);
    broken.slices[0].verification.ok = false;
    broken.slices[0].verification.exitCode = 1;
    await writeFile(path, JSON.stringify(broken, null, 2));

    const report = await run(await on(), await loadChecks(['slice-standalone']));

    assert.equal(report.results[0].status, 'fail');
    assert.match(report.results[0].summary, /did not pass its standalone build/);

    await writeFile(path, original);
  });
});

// Three bodies of one issue each said "merge #19829 → #19830 → #19831",
// and the graph called the first two independent. The order was real; the
// dependency behind it was a runtime contract nothing had verified.
describe('merge-order', () => {
  const graph = {
    issue: 9100,
    source: { base: 'main' },
    slices: [
      { index: 1, baseSlice: null, pr: 19829, files: [] },
      { index: 2, baseSlice: null, pr: 19830, files: [] },
      { index: 3, baseSlice: 2, pr: 19831, files: [] },
    ],
  };
  const check = async (prBody, sliceRecord = graph.slices[0]) => {
    const prepared = await context();
    return (await run({ ...prepared, sliceGraph: graph, sliceRecord, prBody }, await loadChecks(['merge-order']))).results[0];
  };

  test('the 19818 body is refused: it orders two slices the graph calls independent', async () => {
    const body =
      'merge https://github.com/example/repo/pull/19829 → ' +
      'https://github.com/example/repo/pull/19830 → https://github.com/example/repo/pull/19831.';
    const result = await check(body);

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /#19829 \(slice #1\) before #19830 \(slice #2\)/);
    // #19830 → #19831 is a stack, and is not what is wrong.
    assert.doesNotMatch(result.summary, /before #19831/);
  });

  test('an order that is a stack in the graph passes', async () => {
    assert.equal((await check('Stacked: #19830 -> #19831', graph.slices[2])).status, 'pass');
    assert.equal((await check('Depends on #19830, which merges first.', graph.slices[2])).status, 'pass');
  });

  test('prose that puts an independent slice first is the same claim', async () => {
    const result = await check('This only works after #19829 merges.', graph.slices[1]);
    assert.equal(result.status, 'fail');
    assert.match(result.summary, /before this one/);
  });

  test('pull requests that are not slices of this issue are not its business', async () => {
    assert.equal((await check('Follow-up to #17000 → #19375.')).status, 'pass');
  });

  test('a body with no order passes, and one pull request has nothing to order', async () => {
    assert.equal((await check('Part of #19818')).status, 'pass');

    const prepared = await context();
    const single = { ...graph, slices: [graph.slices[0]] };
    const result = (await run({ ...prepared, sliceGraph: single, prBody: '#1 → #2' }, await loadChecks(['merge-order']))).results[0];
    assert.equal(result.status, 'skip');
  });
});

// The three checks that read validation.json. Between them they carry the one
// decision of stage 5 that is not about code: `unverified` does not stop the
// pipeline, so the only thing keeping an undemonstrated step from disappearing
// is that a pull request body which does not mention it will not pass here.
describe('the validation checks', () => {
  const ISSUE = 5001;
  const SPEC = 'tests/playwright/src/specs/dialog.spec.ts';

  let vHome;

  const body = (notes) =>
    `### How to test this PR?\n\n1. Build → it builds\n\n**Notes for reviewers**\n${notes}\n\n- [ ] Tests\n`;

  /**
   * @param {string} id
   * @param {object} overrides
   */
  async function only(id, overrides = {}) {
    const checks = (await loadChecks()).filter((check) => check.id === id);
    const prepared = await prepare({ issue: ISSUE, repoRoot: repo, home: vHome });
    const report = await run({ ...prepared, ...overrides }, checks);
    return report.results[0];
  }

  before(async () => {
    vHome = await mkdtemp(join(tmpdir(), 'pdkit-preflight-validation-'));
  });

  // Each test starts from an issue that has validated nothing. Sharing a record
  // would mean a failed step recorded in one test decided the outcome of the
  // next, and the check reads the worst step by design.
  beforeEach(async () => {
    await rm(join(vHome, 'issues'), { recursive: true, force: true });
  });

  after(async () => {
    await rm(vHome, { recursive: true, force: true });
    await rm(join(repo, 'tests'), { recursive: true, force: true });
  });

  test('a step with an artefact passes without needing anything in the body', async () => {
    await validation.attach({ issue: ISSUE, home: vHome, title: 'the spec passes', run: await capture({ command: emits('ok\n') }) });

    const result = await only('validation-evidence');

    assert.equal(result.status, 'pass');
    assert.match(result.summary, /every one with an artefact/);
  });

  test('a step with no artefact defers while there is no body, and fails once there is one without notes', async () => {
    await validation.attach({ issue: ISSUE, home: vHome, title: 'needs a real container engine' });

    const deferred = await only('validation-evidence');
    assert.equal(deferred.status, 'skip', 'no body yet is not a verdict');

    const failed = await only('validation-evidence', { prBody: '### How to test this PR?\n\n1. Build → it builds\n' });
    assert.equal(failed.status, 'fail');
    assert.match(failed.summary, /could not be demonstrated/);

    const named = await only('validation-evidence', {
      prBody: body('The container-engine scenario was not exercised: no engine on this machine.'),
    });
    assert.equal(named.status, 'pass');
    assert.match(named.summary, /named in Notes for reviewers/);
  });

  test('a failed step fails the check, and the remedy points at the change rather than the record', async () => {
    await validation.attach({ issue: ISSUE, home: vHome, title: 'the spec passes', run: await capture({ command: exits(4) }) });

    const result = await only('validation-evidence', { prBody: body('everything checked') });

    assert.equal(result.status, 'fail');
    assert.match(result.remedy, /fix the change, not the record/);
  });

  test('an artefact edited after it was attached stops counting as evidence', async () => {
    const shot = join(repo, 'evidence.png');
    await writeFile(shot, 'first');
    await validation.attach({
      issue: ISSUE,
      home: vHome,
      repoRoot: repo,
      title: 'contrast',
      evidence: shot,
      observed: '4.6:1',
    });

    assert.equal((await only('validation-evidence')).status, 'pass');

    // The kept copy under the issue, not the source: that copy is what an
    // auditor opens, and editing the original proves nothing about it.
    await writeFile(join(vHome, 'issues', String(ISSUE), 'validation', 'artefacts', 'V1.png'), 'second');
    const result = await only('validation-evidence');

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /no longer match what was attached/);

    await rm(shot);
  });

  test('e2e-stability: a spec in the diff with no series recorded fails', async () => {
    await writeFiles(repo, { [SPEC]: 'test("dialog", async () => {});\n' });

    const result = await only('e2e-stability', { changed: [{ status: 'A', path: SPEC }], changedFiles: [SPEC] });

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /no series was recorded/);
  });

  test('e2e-stability: fewer runs than required fails, and three in a row passes', async () => {
    await writeFiles(repo, { [SPEC]: 'test("dialog", async () => {});\n' });
    await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'root', scripts: { ...SCRIPTS, 'test:e2e:run': 'true' } }, null, 2));

    await validation.codify({ issue: ISSUE, home: vHome, repoRoot: repo, spec: SPEC });
    await validation.stability({ issue: ISSUE, home: vHome, repoRoot: repo, runs: 2, config: { repo: { package_manager: 'npm' } } });

    const short = await only('e2e-stability', { changed: [{ status: 'A', path: SPEC }], changedFiles: [SPEC] });
    assert.equal(short.status, 'fail');
    assert.match(short.summary, /2 of 3 consecutive/);

    await validation.stability({ issue: ISSUE, home: vHome, repoRoot: repo, runs: 3, config: { repo: { package_manager: 'npm' } } });

    const full = await only('e2e-stability', { changed: [{ status: 'A', path: SPEC }], changedFiles: [SPEC] });
    assert.equal(full.status, 'pass');
    assert.match(full.summary, /passed \d+ times in a row/);

    await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'root', scripts: SCRIPTS }, null, 2));
  });

  test('e2e-stability: a spec edited after the series fails rather than passing on a stale run', async () => {
    await writeFiles(repo, { [SPEC]: 'test("dialog", async () => {});\n' });
    await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'root', scripts: { ...SCRIPTS, 'test:e2e:run': 'true' } }, null, 2));

    await validation.codify({ issue: ISSUE, home: vHome, repoRoot: repo, spec: SPEC });
    await validation.stability({ issue: ISSUE, home: vHome, repoRoot: repo, runs: 3, config: { repo: { package_manager: 'npm' } } });
    assert.equal((await only('e2e-stability', { changed: [{ status: 'A', path: SPEC }], changedFiles: [SPEC] })).status, 'pass');

    await writeFiles(repo, { [SPEC]: 'test("dialog", async () => { /* edited */ });\n' });
    const result = await only('e2e-stability', { changed: [{ status: 'A', path: SPEC }], changedFiles: [SPEC] });

    assert.equal(result.status, 'fail');
    assert.match(result.summary, /changed after the runs were recorded/);

    await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'root', scripts: SCRIPTS }, null, 2));
  });

  test('e2e-environment: a test that needs a container engine must say so in the body', async () => {
    await writeFiles(repo, {
      [SPEC]: 'test.skip(process.env.TEST_PODMAN_MACHINE !== "true", "needs a machine");\n',
    });

    const deferred = await only('e2e-environment', { changed: [{ status: 'A', path: SPEC }], changedFiles: [SPEC] });
    assert.equal(deferred.status, 'skip');

    const failed = await only('e2e-environment', {
      changed: [{ status: 'A', path: SPEC }],
      changedFiles: [SPEC],
      prBody: '### How to test this PR?\n\n1. Build → it builds\n',
    });
    assert.equal(failed.status, 'fail');
    assert.match(failed.summary, /container engine/);

    const named = await only('e2e-environment', {
      changed: [{ status: 'A', path: SPEC }],
      changedFiles: [SPEC],
      prBody: body('This spec skips without TEST_PODMAN_MACHINE, so CI will not exercise it.'),
    });
    assert.equal(named.status, 'pass');
  });

  test('e2e-environment: a test that needs nothing special passes', async () => {
    await writeFiles(repo, { [SPEC]: 'test("dialog", async () => { await page.click("#ok"); });\n' });

    const result = await only('e2e-environment', { changed: [{ status: 'A', path: SPEC }], changedFiles: [SPEC] });

    assert.equal(result.status, 'pass');
    assert.match(result.summary, /none needing anything special/);
  });
});

// A squash, or a reworded message, makes a new commit and keeps the tree, and
// the scripts measure the tree. On the quickfix route the same tree went
// through the whole of preflight three times: at the end of /pd:quickfix, in
// /pd:preflight, and in /pd:pr after its squash. A pass is taken from an
// earlier run on the same tree, naming the run that measured it; a failure
// never is.
describe('a tree preflight has already tested', () => {
  const ISSUE = 5401;
  const SCRIPTED = ['tests', 'lint', 'typecheck', 'schemas'];
  let root;
  let treeHome;
  let bin;

  /** The scripts that ran, in order, as the counter wrote them down. */
  const ran = async () => (await readFile(join(bin, 'runs.txt'), 'utf8').catch(() => '')).split('\n').filter(Boolean);

  /** One pass the way `pdkit preflight` makes it: run the checks, then record the run. */
  async function pass(only = ['working-tree', ...SCRIPTED]) {
    const context = await prepare({ issue: ISSUE, repoRoot: root, home: treeHome });
    const report = await run(context, await loadChecks(only));
    await preflightRecord.write({ issue: ISSUE, report, context, bodyDependent: BODY_DEPENDENT, home: treeHome });
    return { context, result: (id) => report.results.find((result) => result.id === id) };
  }

  /** A new commit holding the same tree: what a squash or a reworded message leaves. */
  const reword = (message) => gitIn(['commit', '--amend', '-q', '-m', message], root);

  /** A change to the code: the next tree. */
  async function change(n) {
    await writeFiles(root, { 'packages/main/src/added.ts': `export const added = ${n};\n` });
    await commitAll(root, `feat(main): add, take ${n}`);
  }

  /** Rewrite the record as an earlier version, or another scope, would have left it. */
  async function rewriteRecord(edit) {
    const file = join(treeHome, 'issues', String(ISSUE), 'preflight.json');
    const record = JSON.parse(await readFile(file, 'utf8'));
    edit(record);
    await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
  }

  before(async () => {
    root = await initRepo('pdkit-preflight-tree-');
    treeHome = await mkdtemp(join(tmpdir(), 'pdkit-preflight-tree-home-'));
    bin = await mkdtemp(join(tmpdir(), 'pdkit-preflight-tree-bin-'));
    // Each script writes its name down, and fails while a file named after it
    // stands beside the counter.
    await writeFile(
      join(bin, 'count.mjs'),
      [
        "import { appendFileSync, existsSync } from 'node:fs';",
        'const name = process.argv[2];',
        "appendFileSync(new URL('./runs.txt', import.meta.url), `${name}\\n`);",
        "if (existsSync(new URL(`./fail-${name.replaceAll(':', '-')}`, import.meta.url))) process.exit(1);",
        '',
      ].join('\n'),
    );
    const script = (name) => `node "${join(bin, 'count.mjs')}" ${name}`;
    await writeFiles(root, {
      'package.json': JSON.stringify(
        {
          name: 'root',
          scripts: {
            'lint:check': script('lint:check'),
            'test:unit': script('test:unit'),
            typecheck: script('typecheck'),
            'generate:schemas': script('generate:schemas'),
          },
        },
        null,
        2,
      ),
      '.pdkit.yaml': 'repo:\n  package_manager: npm\n',
      'packages/main/src/base.ts': 'export const base = 1;\n',
    });
    await commitAll(root, 'chore: base');
    await gitIn(['checkout', '-q', '-b', `DESKTOP-${ISSUE}/work`], root);
    await change(1);
  });

  after(async () => {
    await cleanup(root, treeHome, bin);
  });

  test('a new commit on the same tree is not tested again, and the report names the run that tested it', async () => {
    const first = await pass();
    for (const id of SCRIPTED) assert.equal(first.result(id).status, 'pass', `${id}: ${first.result(id).summary}`);
    const measured = await ran();
    assert.deepEqual(measured.toSorted(), ['generate:schemas', 'lint:check', 'test:unit', 'typecheck']);

    await reword('feat(main): add, reworded');
    const second = await pass();
    assert.notEqual(second.context.headSha, first.context.headSha);
    assert.equal(second.context.tree, first.context.tree);
    for (const id of SCRIPTED) {
      assert.equal(second.result(id).status, 'pass', id);
      assert.match(second.result(id).summary, new RegExp(`passed on ${first.context.headSha.slice(0, 11)} at \\S+, the same tree, not run again$`), id);
    }
    assert.deepEqual(await ran(), measured, 'no script ran a second time');

    // Taken twice over, it still names the run that measured it.
    await reword('feat(main): add, reworded again');
    const third = await pass(['working-tree', 'tests']);
    assert.match(third.result('tests').summary, new RegExp(`^test:unit — passed on ${first.context.headSha.slice(0, 11)} at `));
    assert.deepEqual(await ran(), measured);

    const { runs } = await preflightRecord.read(ISSUE, { home: treeHome });
    assert.equal(runs[0].tree, first.context.tree);
    assert.deepEqual(runs[0].results.find((result) => result.id === 'tests').scripts, ['test:unit']);
    assert.deepEqual(runs[0].results.find((result) => result.id === 'lint').scripts, ['lint:check']);
    assert.deepEqual(runs.at(-1).results.find((result) => result.id === 'tests').scripts, ['test:unit']);
  });

  test('a failure is never taken, and a change to the code is tested again', async () => {
    const before = (await ran()).length;
    await change(2);
    await writeFile(join(bin, 'fail-test-unit'), '');
    let red;
    try {
      red = await pass();
    } finally {
      await rm(join(bin, 'fail-test-unit'));
    }
    assert.equal(red.result('tests').status, 'fail');
    assert.equal((await ran()).length, before + 4, 'a new tree runs every script');

    await reword('feat(main): add, take 2, reworded');
    const again = await pass(['working-tree', 'tests', 'lint']);
    assert.equal(again.result('tests').status, 'pass');
    assert.doesNotMatch(again.result('tests').summary, /not run again/);
    assert.match(again.result('lint').summary, /the same tree, not run again$/, 'lint passed on this tree in the red run');
    assert.deepEqual((await ran()).slice(before + 4), ['test:unit']);
  });

  test('a run with something uncommitted is not taken, nor a pass while something is', async () => {
    await change(3);
    const path = join(root, 'packages/main/src/base.ts');
    await writeFile(path, 'export const base = 2;\n');
    let dirty;
    try {
      dirty = await pass(['working-tree', 'tests']);
    } finally {
      await gitIn(['checkout', '--', 'packages/main/src/base.ts'], root);
    }
    assert.equal(dirty.result('working-tree').status, 'fail');
    assert.equal(dirty.result('tests').status, 'pass');

    const before = (await ran()).length;
    const clean = await pass(['working-tree', 'tests']);
    assert.doesNotMatch(clean.result('tests').summary, /not run again/, 'what the dirty run measured was not this tree');
    assert.equal((await ran()).length, before + 1);

    await writeFile(path, 'export const base = 3;\n');
    try {
      const now = await pass(['working-tree', 'tests']);
      assert.doesNotMatch(now.result('tests').summary, /not run again/, 'the scripts would run what no commit holds');
      assert.equal((await ran()).length, before + 2);
    } finally {
      await gitIn(['checkout', '--', 'packages/main/src/base.ts'], root);
    }
  });

  test('a run recorded before trees were is not taken', async () => {
    await change(4);
    await pass(['working-tree', 'tests']);
    await rewriteRecord((record) => {
      for (const entry of record.runs) {
        delete entry.tree;
        for (const result of entry.results) delete result.scripts;
      }
    });

    const before = (await ran()).length;
    await reword('feat(main): add, take 4, reworded');
    const again = await pass(['working-tree', 'tests']);
    assert.equal(again.result('tests').status, 'pass');
    assert.doesNotMatch(again.result('tests').summary, /not run again/);
    assert.equal((await ran()).length, before + 1);
  });

  test('a pass of other scripts than this run needs is not taken', async () => {
    await change(5);
    await pass(['working-tree', 'tests']);
    await rewriteRecord((record) => {
      record.runs.at(-1).results.find((result) => result.id === 'tests').scripts = ['test:main'];
    });

    const before = (await ran()).length;
    await reword('feat(main): add, take 5, reworded');
    const again = await pass(['working-tree', 'tests']);
    assert.doesNotMatch(again.result('tests').summary, /not run again/);
    assert.equal((await ran()).length, before + 1);
  });

  test('a later red result stands against an earlier pass, even from a run that did not say the tree was clean', async () => {
    await change(6);
    await pass(['working-tree', 'tests']);
    await rewriteRecord((record) => {
      const later = structuredClone(record.runs.at(-1));
      later.at = new Date().toISOString();
      later.results = later.results.filter((result) => result.id !== 'working-tree');
      const tests = later.results.find((result) => result.id === 'tests');
      tests.status = 'fail';
      delete tests.scripts;
      record.runs.push(later);
    });

    const before = (await ran()).length;
    await reword('feat(main): add, take 6, reworded');
    const again = await pass(['working-tree', 'tests']);
    assert.doesNotMatch(again.result('tests').summary, /not run again/);
    assert.equal((await ran()).length, before + 1);
  });
});

// What the plan decided a body has to say, and what a pull request changed on
// screen: the two checks that hold a body to them. The first pass lists what
// the body is to carry — the plan's lines for this pull request, the
// components it changes and the screenshots the validation took — and the
// second holds the body to it, as far as a grep can see. Whether the notes say
// each line is the self-review's to judge: the plan and the body say the same
// thing in different words.
describe('body-must-disclose and ui-evidence', () => {
  const ISSUE = 5001;
  const COMPONENT = 'packages/renderer/src/lib/image/PullImage.svelte';
  const LINES = [
    '- S1: the pull spec stops asserting a platform it never chose',
    '- S2: a default pull now sends linux/<desktop arch> instead of leaving the platform to the engine',
  ];

  let dHome;

  /**
   * @param {string} id
   * @param {object} overrides
   */
  async function only(id, overrides = {}) {
    const checks = await loadChecks([id]);
    const prepared = await prepare({ issue: ISSUE, repoRoot: repo, home: dHome });
    return (await run({ ...prepared, route: 'standard', ...overrides }, checks)).results[0];
  }

  /** A body with the two sections these checks read. */
  const body = ({ ui = 'n/a — no UI change.', notes = '' } = {}) =>
    `### What does this PR do?\n\nIt chooses the platform.\n\n### Screenshot / video of UI\n\n${ui}\n\n` +
    `### What issues does this PR fix or reference?\n\nCloses #5001\n\n### How to test this PR?\n\n1. Pull an image → it pulls\n\n` +
    `**Notes for reviewers**\n${notes}\n\n- [ ] Tests are covering the bug fix or the new feature\n\n` +
    '<sub>Prepared with podman-desktop-kit (OpenCode Plugin)</sub>\n';

  /** The plan, with these lines under Body must disclose; `predates` renames the four answer sections. */
  async function writePlan(lines, { predates = false } = {}) {
    const path = await approvablePlan(ISSUE, { home: dHome, slices: 2 });
    let text = (await readFile(path, 'utf8')).replace(/(^## Body must disclose\n<!--[\s\S]*?-->\n)none$/m, `$1${lines.join('\n') || 'none'}`);
    if (predates) text = text.replace(/^## (Reuse|Modes|Gates|Body must disclose)[ \t]*$/gm, '## Earlier $1');
    await writeFile(path, text);
  }

  before(async () => {
    dHome = await mkdtemp(join(tmpdir(), 'pdkit-preflight-disclose-'));
  });

  beforeEach(async () => {
    await rm(join(dHome, 'issues'), { recursive: true, force: true });
  });

  after(async () => {
    await rm(dHome, { recursive: true, force: true });
  });

  describe('body-must-disclose', () => {
    test('skips the quickfix route, an issue with no plan, and a plan written before the section', async () => {
      assert.match((await only('body-must-disclose', { route: 'quickfix' })).summary, /^the quickfix route has no plan$/);
      assert.match((await only('body-must-disclose')).summary, /^no plan\.md: nothing the plan decided for the body$/);

      await writePlan(LINES, { predates: true });
      const old = await only('body-must-disclose', { slice: 2, prBody: body() });
      assert.equal(old.status, 'skip');
      assert.equal(old.summary, 'the plan predates ## Body must disclose');
    });

    test('passes without the body when the plan names nothing for this pull request', async () => {
      await writePlan([LINES[0]]);
      const result = await only('body-must-disclose', { slice: 2, prBody: null });

      assert.equal(result.status, 'pass');
      assert.equal(result.summary, 'the plan names nothing for this pull request to disclose; 1 line(s) name other slices');
    });

    test('lists, before the body, each line this pull request has to say', async () => {
      await writePlan(LINES);
      const result = await only('body-must-disclose', { slice: 2, prBody: null });

      assert.equal(result.status, 'skip');
      assert.equal(result.waitingFor, 'body');
      assert.equal(result.summary, `1 line(s) of the plan's Body must disclose name this pull request — ${BODY_NOT_DRAFTED}`);
      assert.equal(result.output, '- S2: a default pull now sends linux/<desktop arch> instead of leaving the platform to the engine');
      assert.match(result.remedy, /^say each in Notes for reviewers, in a sentence of the reviewer's words, then run preflight again$/);
    });

    test('fails a body whose Notes for reviewers is empty or n/a, and passes one that says something', async () => {
      await writePlan(LINES);

      const empty = await only('body-must-disclose', { slice: 2, prBody: body() });
      assert.equal(empty.status, 'fail');
      assert.equal(empty.blocking, true);
      assert.equal(empty.summary, 'the plan asks this body to disclose 1 thing(s), and Notes for reviewers is empty');
      assert.match(empty.remedy, /what changes without being asked for, what is duplicated on purpose, what the person decided/);

      const na = await only('body-must-disclose', { slice: 2, prBody: body({ notes: 'n/a — nothing CI cannot judge.' }) });
      assert.equal(na.status, 'fail');
      assert.equal(na.summary, 'the plan asks this body to disclose 1 thing(s), and Notes for reviewers says n/a');

      const said = await only('body-must-disclose', { slice: 2, prBody: body({ notes: 'A default pull now sends the platform of this machine, on purpose.' }) });
      assert.equal(said.status, 'pass');
      assert.equal(said.summary, "1 line(s) of the plan's Body must disclose; Notes for reviewers is written — whether it says each is the self-review's to judge");
    });

    test('a single pull request owes every line', async () => {
      await writePlan(LINES);
      const result = await only('body-must-disclose', { slice: undefined, prBody: null });
      assert.match(result.summary, /^2 line\(s\) of the plan's Body must disclose name this pull request/);
    });
  });

  describe('ui-evidence', () => {
    /** A validation with a screenshot of V1 and a captured run of V2. */
    async function validated() {
      const shot = join(dHome, 'platform.png');
      await writeFile(shot, 'png bytes');
      await validation.attach({ issue: ISSUE, home: dHome, title: 'Host default and single platform selection', requirements: ['R1', 'R3'], evidence: shot, observed: 'arm64 is checked' });
      await validation.attach({ issue: ISSUE, home: dHome, title: 'the spec passes', run: await capture({ command: emits('ok\n') }) });
    }

    test('nothing to show when no component changed, body or not', async () => {
      const result = await only('ui-evidence', { changedFiles: ['packages/main/src/x.ts'], prBody: null });
      assert.equal(result.status, 'pass');
      assert.equal(result.summary, 'nothing to show: no component changed');
    });

    test('lists, before the body, the components and the screenshots the validation took', async () => {
      await validated();
      const result = await only('ui-evidence', { changedFiles: [COMPONENT, 'packages/renderer/src/lib/image/PullImage.spec.ts'], prBody: null });

      assert.equal(result.status, 'skip');
      assert.equal(result.waitingFor, 'body');
      assert.equal(result.summary, `1 component(s) changed, 1 screenshot(s) in validation — ${BODY_NOT_DRAFTED}`);
      assert.equal(
        result.output,
        [COMPONENT, `V1 Host default and single platform selection (R1, R3) — ${join(dHome, 'issues', String(ISSUE), 'validation', 'artefacts', 'V1.png')}`].join('\n'),
      );
      assert.match(result.remedy, /drags each screenshot into a comment box on GitHub/);

      const quick = await only('ui-evidence', { route: 'quickfix', changedFiles: [COMPONENT], prBody: null });
      assert.equal(quick.summary, `1 component(s) changed — ${BODY_NOT_DRAFTED}`, 'the quickfix route validates nothing');
    });

    // The validation takes the after; a reporter's screenshot of the problem is
    // the before, and a link GitHub already serves.
    test('lists, after the validation\'s, the images the issue and its comments carry', async () => {
      await validated();
      const BEFORE = '![the dialog behind the window](https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000010)';
      const COMMENTED = '<img width="600" alt="on Windows" src="https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000011" />';
      const result = await only('ui-evidence', {
        changedFiles: [COMPONENT],
        prBody: null,
        readIssue: async () => ({
          body: `It opens behind.\n\n${BEFORE}\n`,
          comments: [
            { author: { login: 'contributor3' }, createdAt: '2026-11-02T10:00:00Z', body: `Same here:\n${COMMENTED}` },
            { author: { login: 'maintainer1' }, body: 'No image in this one.' },
          ],
        }),
      });

      assert.equal(result.summary, `1 component(s) changed, 1 screenshot(s) in validation, 2 image(s) on the issue — ${BODY_NOT_DRAFTED}`);
      assert.deepEqual(result.output.split('\n').slice(2), [`issue body — ${BEFORE}`, `comment by contributor3 on 2026-11-02 — ${COMMENTED}`]);
      assert.match(result.remedy, /are the before where they show the same screen/);
    });

    test('an issue that cannot be read is said, not taken for one with no images', async () => {
      const result = await only('ui-evidence', {
        changedFiles: [COMPONENT],
        prBody: null,
        readIssue: async () => {
          throw new Error('gh: could not resolve host\nmore detail');
        },
      });

      assert.equal(result.summary, `1 component(s) changed — ${BODY_NOT_DRAFTED}`);
      assert.equal(result.output, `${COMPONENT}\nthe issue's own images could not be read: gh: could not resolve host`);
    });

    // Network, and only where it is the answer: not without a changed
    // component, and not on a second pass, which judges the body as written.
    test('the issue is not read when no component changed, or once the body is drafted', async () => {
      let reads = 0;
      const readIssue = async () => {
        reads += 1;
        return { body: '', comments: [] };
      };
      await only('ui-evidence', { changedFiles: ['packages/main/src/x.ts'], prBody: null, readIssue });
      await only('ui-evidence', { changedFiles: [COMPONENT], prBody: body({ ui: 'n/a, nothing visible.' }), readIssue });

      assert.equal(reads, 0);
    });

    test('prepare hands the reader over, and has none when given none', async () => {
      const readIssue = async () => ({});
      assert.equal((await prepare({ issue: ISSUE, repoRoot: repo, home: dHome, readIssue })).readIssue, readIssue);
      assert.equal((await prepare({ issue: ISSUE, repoRoot: repo, home: dHome })).readIssue, null);
    });

    test('passes a body that shows an image or a video, and fails one that promises it for later', async () => {
      const shown = await only('ui-evidence', {
        changedFiles: [COMPONENT],
        prBody: body({ ui: 'After: arm64 checked by default.\n\n![after](https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000002)' }),
      });
      assert.equal(shown.status, 'pass');
      assert.equal(shown.summary, '1 component(s) changed; Screenshot / video of UI shows 1 image(s) or video(s)');

      const later = await only('ui-evidence', { changedFiles: [COMPONENT], prBody: body({ ui: 'Images are in the description.' }) });
      assert.equal(later.status, 'fail');
      assert.equal(later.summary, '1 component(s) changed, and Screenshot / video of UI shows nothing and says no n/a');
      assert.match(later.remedy, /a screenshot promised for later is one the reviewer does not have/);
    });

    test('fails a placeholder left in the body, even beside an image', async () => {
      const result = await only('ui-evidence', {
        changedFiles: [COMPONENT],
        prBody: body({ ui: '![before](https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000005)\n**[SCREENSHOT V3 — the default: replace this line by dragging in V3.png]**' }),
      });
      assert.equal(result.status, 'fail');
      assert.equal(result.summary, 'a screenshot placeholder is left in Screenshot / video of UI, and would be published as written');
    });

    test('warns on n/a when a component changed: whether nothing visible did is the review\'s', async () => {
      const result = await only('ui-evidence', { changedFiles: [COMPONENT], prBody: body({ ui: 'n/a, no visible change: only the call underneath moved.' }) });
      assert.equal(result.status, 'warn');
      assert.equal(result.summary, '1 component(s) changed, and Screenshot / video of UI says n/a — the self-review judges whether nothing visible changed');
    });
  });
});

// The tag /pd:diagnose puts on its instrumentation, in the repro tree that is
// thrown away. In a branch it is never correct, so it blocks, where
// debug-leftovers only lists what is sometimes correct.
describe('debug-tags', () => {
  let tagged;

  before(async () => {
    tagged = await initRepo('pdkit-preflight-tags-');
    await writeFiles(tagged, { 'packages/main/src/status.ts': "export const before = 1; // [DEBUG-0b1d] the base's own\n" });
    await commitAll(tagged, 'chore: base');
    await gitIn(['checkout', '-q', '-b', 'DESKTOP-5002/fix'], tagged);
  });

  after(async () => {
    await cleanup(tagged);
  });

  const check = async (base = 'main') => (await loadChecks(['debug-tags']))[0].run(/** @type {any} */ ({ base, ref: 'HEAD', repoRoot: tagged }));

  test('blocks on a tag in an added line, and names the file and the line', async () => {
    await writeFiles(tagged, {
      'packages/main/src/status.ts':
        "export const before = 1; // [DEBUG-0b1d] the base's own\nconsole.warn('[DEBUG-a4f2] status before resume', status);\nexport const after = 2;\n",
    });
    await commitAll(tagged, 'fix(main): the status after resume');

    const result = await check();
    assert.equal(result.status, 'fail');
    assert.equal(result.blocking, true);
    assert.match(result.summary, /^1 added line carries a \[DEBUG-xxxx\] tag/);
    assert.equal(result.output, "packages/main/src/status.ts: console.warn('[DEBUG-a4f2] status before resume', status);");
    assert.match(result.remedy ?? '', /git grep -n/);
  });

  test("passes a diff with none, the base's own tag not counted", async () => {
    await writeFiles(tagged, { 'packages/main/src/status.ts': "export const before = 1; // [DEBUG-0b1d] the base's own\nexport const after = 2;\n" });
    await commitAll(tagged, 'fix(main): without the instrumentation');

    const result = await check();
    assert.equal(result.status, 'pass');
    assert.equal(result.summary, 'no [DEBUG-xxxx] tag in the added lines');
  });

  // A skip is never a pass: an unreadable diff is a branch nobody searched.
  test('a diff that cannot be read is a skip that says so', async () => {
    const result = await check('no-such-base');
    assert.equal(result.status, 'skip');
    assert.match(result.summary, /the diff could not be read .* so the added lines were not searched/);
  });
});

// What `pdkit next` reads of preflight on the quickfix route. /pd:preflight
// moves no state, so an issue that has been through it and one that has not
// are both `quickfix`, and `pdkit next` named /pd:preflight after a green run
// as before one. The run on record tells them apart: a run of every check —
// /pd:quickfix's `--only maintainer-rules` and /pd:pr's `--body-only` are not
// /pd:preflight — whose latest decides, a red one too; and where its branch
// stands now, since a round of fixes after it leaves a green about code the
// branch no longer holds.
describe('the run pdkit next reads on the quickfix route', () => {
  const ISSUE = 5501;
  const BRANCH = `DESKTOP-${ISSUE}/fix-label`;
  const record = { issue: ISSUE, state: 'quickfix', route: 'quickfix' };
  let root;
  let nextHome;
  let outside;

  /** One check's result, as the runner reports it. */
  const result = (id, status = 'pass', blocking = true) => ({ id, status, blocking, summary: `${id}: ${status}` });

  /** A first pass: every check run, those that read the body skipping without one. */
  const full = (over = {}) => CHECK_IDS.map((id) => over[id] ?? result(id, BODY_DEPENDENT.includes(id) ? 'skip' : 'pass'));

  /** A run recorded as `pdkit preflight` records it, on what the fixture has checked out. */
  async function recorded(results, prBody = null) {
    return preflightRecord.write({
      issue: ISSUE,
      report: { ok: !results.some((entry) => entry.blocking && entry.status === 'fail'), results },
      context: {
        branch: await gitIn(['branch', '--show-current'], root),
        slice: null,
        headSha: await gitIn(['rev-parse', 'HEAD'], root),
        tree: await gitIn(['rev-parse', 'HEAD^{tree}'], root),
        baseInfo: { ref: 'main', sha: null },
        prBody,
      },
      bodyDependent: BODY_DEPENDENT,
      home: nextHome,
    });
  }

  const latest = () => preflightRecord.latestFull(ISSUE, { home: nextHome, checks: CHECK_IDS });

  /** What `pdkit next` gathers and prints, run from `cwd`. */
  async function next(cwd = root) {
    const context = await nextContext(record, { home: nextHome, cwd });
    return { context, line: state.nextStep(/** @type {any} */ (record), context) };
  }

  before(async () => {
    root = await initRepo('pdkit-preflight-next-');
    nextHome = await mkdtemp(join(tmpdir(), 'pdkit-preflight-next-home-'));
    outside = await mkdtemp(join(tmpdir(), 'pdkit-preflight-next-outside-'));
    await writeFiles(root, { 'packages/main/src/label.ts': "export const label = 'a';\n" });
    await commitAll(root, 'chore: base');
    await gitIn(['checkout', '-q', '-b', BRANCH], root);
    await writeFiles(root, { 'packages/main/src/label.ts': "export const label = 'b';\n" });
    await commitAll(root, 'fix(main): the label');
  });

  after(async () => {
    await cleanup(root, nextHome, outside);
  });

  test('a run of some checks is not /pd:preflight: --only and --body-only leave the issue there', async () => {
    assert.equal(await latest(), null);
    await recorded([result('maintainer-rules')]);
    await recorded(BODY_DEPENDENT.map((id) => result(id)), 'a body');

    assert.equal(await latest(), null);
    const { context, line } = await next();
    assert.equal(context.preflight, null);
    assert.equal(line, `/pd:preflight ${ISSUE}`);
  });

  test('a full run that found nothing that blocks sends it to /pd:pr, naming the commit it ran on', async () => {
    // A warning and a failure of a check that does not block are not what
    // blocks; the skips of the checks that read the body are not passes, and
    // the line claims none.
    const run = await recorded(
      full({ 'working-tree': result('working-tree', 'warn'), 'debug-leftovers': result('debug-leftovers', 'fail', false) }),
    );
    // A body /pd:pr has not finished is /pd:pr's to fix, and says nothing of the full run.
    await recorded(BODY_DEPENDENT.map((id) => result(id, id === 'steps-to-check' ? 'fail' : 'pass')), 'a body');

    assert.deepEqual(await latest(), { at: run.at, head: run.head, tree: run.tree, branch: BRANCH, failed: [] });
    const { context, line } = await next();
    assert.deepEqual(context.preflight, { head: run.head, branch: BRANCH, at: run.at, failed: [], tip: run.head, moved: false });
    assert.equal(line, `/pd:pr ${ISSUE} — a full preflight run found nothing that blocks on ${run.head.slice(0, 8)}, where ${BRANCH} stands`);
  });

  // /pd:pr squashes before its own preflight: a new commit on the tree the run
  // measured, whose tests, lint, typecheck and schemas it takes rather than
  // runs again ('a tree preflight has already tested', above).
  test('a new commit on the same tree still goes to /pd:pr, and the line names both commits', async () => {
    const { head } = /** @type {NonNullable<Awaited<ReturnType<typeof latest>>>} */ (await latest());
    await gitIn(['commit', '--amend', '-q', '-m', 'fix(main): the label, squashed'], root);
    const tip = await gitIn(['rev-parse', 'HEAD'], root);
    assert.notEqual(tip, head);

    const { context, line } = await next();
    assert.equal(context.preflight?.tip, tip);
    assert.equal(context.preflight?.moved, false);
    assert.equal(line, `/pd:pr ${ISSUE} — a full preflight run found nothing that blocks on ${String(head).slice(0, 8)}, and ${BRANCH} stands on the same tree at ${tip.slice(0, 8)}`);
  });

  test('outside a checkout of the fork the branch is not read, and the line says so', async () => {
    const { head } = /** @type {NonNullable<Awaited<ReturnType<typeof latest>>>} */ (await latest());
    const { context, line } = await next(outside);
    assert.equal(context.preflight?.tip, null);
    assert.equal(context.preflight?.moved, false);
    assert.equal(line, `/pd:pr ${ISSUE} — a full preflight run found nothing that blocks on ${String(head).slice(0, 8)}; where ${BRANCH} stands now was not read here`);
  });

  // A round of fixes in /pd:quickfix after the run, the way a finding of
  // /pd:pr's review sends it there.
  test('a change to the code since the run sends it back to /pd:preflight', async () => {
    const { head } = /** @type {NonNullable<Awaited<ReturnType<typeof latest>>>} */ (await latest());
    await writeFiles(root, { 'packages/main/src/label.ts': "export const label = 'c';\n" });
    const tip = await commitAll(root, 'fix(main): the label, as the review asked');

    const { context, line } = await next();
    assert.equal(context.preflight?.moved, true);
    assert.equal(line, `/pd:preflight ${ISSUE} — ${BRANCH} has moved to ${tip.slice(0, 8)} since the full run on ${String(head).slice(0, 8)}`);
  });

  test('the latest full run decides, a red one included, and the line names what blocked', async () => {
    const red = await recorded(
      full({ tests: result('tests', 'fail'), lint: result('lint', 'fail'), 'quickfix-size': result('quickfix-size', 'fail', false) }),
    );
    assert.deepEqual((await latest())?.failed, ['tests', 'lint']);
    assert.equal((await next()).line, `/pd:preflight ${ISSUE} — the latest full run, on ${String(red.head).slice(0, 8)}, failed tests, lint`);

    const green = await recorded(full());
    assert.equal((await next()).line, `/pd:pr ${ISSUE} — a full preflight run found nothing that blocks on ${String(green.head).slice(0, 8)}, where ${BRANCH} stands`);
  });

  // Recorded before a check was added, a run did not run it, and /pd:pr's would.
  test('a run that lacks a check preflight has now is not a full run', async () => {
    const before = await latest();
    await recorded(CHECK_IDS.slice(1).map((id) => result(id, 'fail')));
    assert.deepEqual(await latest(), before);
  });

  test('no other state reads it', async () => {
    for (const other of ['triaged', 'validated', 'slices-approved', 'preflight-green']) {
      const context = await nextContext({ ...record, state: other }, { home: nextHome, cwd: root });
      assert.ok(!Object.hasOwn(context, 'preflight'), other);
    }
  });
});
