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

// Tests for lib/publishing.js.
//
// Neither function takes an `exec`, so gh cannot be injected the way
// test/gh.test.js injects it. `gh` is a stub on PATH instead, as in
// test/publish.test.js: it records its argv to a file and answers with canned
// output. What is asserted is which base a pull request opens against, whether
// upstream was asked about it, and the three writes that follow the opening.
//
// POSIX only: the stub is a shell script.

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { issueDir } from '../lib/config.js';
import * as gate from '../lib/gate.js';
import * as pr from '../lib/pr.js';
import * as publishing from '../lib/publishing.js';
import { openPullRequest, pullRequestBase } from '../lib/publishing.js';
import { read as readState, transition } from '../lib/state.js';
import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed } from './helpers/audit-review.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { validationFinished } from './helpers/validation-record.js';

const POSIX = { skip: process.platform === 'win32' ? 'the gh stub is a shell script' : false };

const ISSUE = 6101;
const CONFIG = {
  repo: { upstream: 'podman-desktop/podman-desktop', fork: 'contributor1/podman-desktop', base_branch: 'main' },
};
const FIRST = `DESKTOP-${ISSUE}/1-api`;
const SECOND = `DESKTOP-${ISSUE}/2-plumbing`;
const CREATED = 'https://github.com/podman-desktop/podman-desktop/pull/90002';

let home;
let stubs;
let log;
let savedPath;

/**
 * Put a `gh` on PATH that appends its argv to `log` and answers as told.
 *
 * @param {{stdout?: string, stderr?: string, code?: number}} answer
 */
async function stubGh(answer) {
  const script =
    '#!/bin/sh\n' +
    `printf '%s\\n' "$*" >> '${log}'\n` +
    // Only `pr create` is given a body; gh() leaves stdin open otherwise, and a
    // stub that read it would wait forever.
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

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-publishing-'));
  stubs = await mkdtemp(join(tmpdir(), 'pdkit-publishing-bin-'));
  log = join(stubs, 'calls.log');
  savedPath = process.env.PATH;
  process.env.PATH = `${stubs}:${savedPath}`;

  // Two slices, the second stacked on the first. Written as the file slice.read
  // reads: slices.json has one writer, and no named operation records a graph
  // without the proposal machinery this suite is not about.
  await mkdir(issueDir(home, ISSUE), { recursive: true });
  await writeFile(
    join(issueDir(home, ISSUE), 'slices.json'),
    `${JSON.stringify({
      issue: ISSUE,
      updatedAt: null,
      slices: [
        { index: 1, slug: 'api', branch: FIRST, baseSlice: null, files: [] },
        { index: 2, slug: 'plumbing', branch: SECOND, baseSlice: 1, files: [] },
      ],
    })}\n`,
  );
});

after(async () => {
  process.env.PATH = savedPath;
  await rm(home, { recursive: true, force: true });
  await rm(stubs, { recursive: true, force: true });
});

beforeEach(async () => {
  await rm(log, { force: true });
});

describe('the base a pull request opens against', () => {
  test('a stacked slice opens against the branch of the slice under it, once upstream has it', POSIX, async () => {
    await stubGh({ stdout: FIRST });

    const result = await pullRequestBase({ issue: ISSUE, branch: SECOND, config: CONFIG, home });

    assert.deepEqual(result, { ok: true, base: FIRST, index: 2 });
    const [call, ...rest] = await calls();
    assert.equal(rest.length, 0);
    assert.equal(call, `api repos/podman-desktop/podman-desktop/branches/${encodeURIComponent(FIRST)} --jq .name`);
  });

  test('a stacked slice whose base upstream does not have is refused, and says why', POSIX, async () => {
    await stubGh({ stderr: 'gh: Not Found (HTTP 404)', code: 1 });

    const result = await pullRequestBase({ issue: ISSUE, branch: SECOND, config: CONFIG, home });

    assert.equal(result.ok, false);
    assert.match(result.error, new RegExp(`^${FIRST} is not a branch of podman-desktop/podman-desktop`));
    assert.match(result.error, /Slice #2 is stacked on it/);
    assert.match(result.error, /--base main/);
  });

  test('an explicit base wins over the stack, and is checked like any other', POSIX, async () => {
    await stubGh({ stdout: 'release-1.0' });

    const result = await pullRequestBase({ issue: ISSUE, branch: SECOND, base: 'release-1.0', config: CONFIG, home });

    assert.deepEqual(result, { ok: true, base: 'release-1.0', index: 2 });
    assert.equal((await calls()).length, 1);
  });

  test('an explicit base upstream does not have is refused without the stack advice', POSIX, async () => {
    await stubGh({ stderr: 'gh: Not Found (HTTP 404)', code: 1 });

    const result = await pullRequestBase({ issue: ISSUE, branch: SECOND, base: 'nope', config: CONFIG, home });

    assert.equal(result.ok, false);
    assert.match(result.error, /A base is a branch of the repository the pull request opens against/);
    assert.doesNotMatch(result.error, /stacked/);
  });

  test('a failed lookup is not read as absence', POSIX, async () => {
    await stubGh({ stderr: 'could not resolve host', code: 1 });

    const result = await pullRequestBase({ issue: ISSUE, branch: SECOND, config: CONFIG, home });

    assert.deepEqual(result, { ok: false, error: `could not check whether ${FIRST} exists in podman-desktop/podman-desktop\n` });
  });

  test('by default it is repo.base_branch, and upstream is not asked', POSIX, async () => {
    await stubGh({ stdout: 'x' });

    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: FIRST, config: CONFIG, home }), { ok: true, base: 'main', index: 1 });

    // A branch with no graph entry, and a config with another default.
    const other = { repo: { ...CONFIG.repo, base_branch: 'develop' } };
    assert.deepEqual(await pullRequestBase({ issue: ISSUE, branch: 'DESKTOP-6101/elsewhere', config: other, home }), {
      ok: true,
      base: 'develop',
      index: null,
    });

    assert.deepEqual(await calls(), []);
  });
});

// pullRequestBase short of git and of upstream: `pdkit next` asks it too, with
// the standing it measured, so the step it names and the refusal cannot
// disagree. What it leaves to upstream — a base that is not the base branch —
// `pdkit next` reads from the record instead, and asks the network nothing.
describe('the base, short of upstream, which pdkit next reads too', () => {
  const GRAPH = {
    issue: ISSUE,
    source: { base: 'main' },
    slices: [
      { index: 1, slug: 'api', branch: FIRST, baseSlice: null, files: [] },
      { index: 2, slug: 'plumbing', branch: SECOND, baseSlice: 1, files: [] },
    ],
  };
  const [first, second] = GRAPH.slices;
  const MERGED = { index: 1, pr: 6201, state: 'merged', head: null };
  const CLOSED = { ...MERGED, state: 'closed' };
  const END = 'e'.repeat(40);
  /** What standingOf answers above slice #1, settled as `below`: cut here unless told. */
  const settledAt = (below, onBase, cut = true) => ({ ok: true, base: END, kind: 'settled', below, onBase, baseBranch: 'upstream/main', cut });
  const plan = (entry, over = {}) => publishing.plannedBase({ issue: ISSUE, branch: entry.branch, graph: GRAPH, entry, standing: null, named: null, defaultBase: 'main', ...over });
  const upstreamOnRecord = (input) => publishing.upstreamOnRecord(input);

  test('the base branch for a slice on it, and nothing left to ask', () => {
    assert.deepEqual(plan(first), { ok: true, base: 'main', index: 1 });
  });

  test('a stacked slice, or a base named by hand, is left to upstream: ok is null', () => {
    assert.deepEqual(plan(second), { ok: null, base: FIRST, index: 2, stackedOn: FIRST, lower: first });
    assert.deepEqual(plan(second, { named: 'release-1.0' }), { ok: null, base: 'release-1.0', index: 2, stackedOn: FIRST, lower: first });
  });

  test('above a merged slice, from where it stands: the base branch once it stands there, or a first cut is made there', () => {
    assert.deepEqual(plan(second, { standing: settledAt(MERGED, true) }), { ok: true, base: 'main', index: 2 });
    assert.deepEqual(plan(second, { standing: settledAt(MERGED, true, false) }), { ok: true, base: 'main', index: 2 });
  });

  // The cut approved stacks it on work that will not land. On the base
  // branch it goes without that work, and not cut it would be cut there: a
  // new cut either way. A branch cut here opens with the base branch named by
  // hand, the person's choice; one not cut here has nothing to open.
  test('above a closed slice, refused wherever it stands, naming /pd:slice; --base main by hand opens a branch cut here', () => {
    const onBase = plan(second, { standing: settledAt(CLOSED, true) });
    assert.equal(onBase.ok, false);
    assert.deepEqual(onBase.below, CLOSED);
    assert.match(
      onBase.error,
      new RegExp(`^slice #1's pull request #6201 closed without merging: its work will not land, and slice #2 is stacked on it, though ${SECOND} stands on a commit upstream/main has, without that work`),
    );
    assert.match(onBase.error, /a new cut — \/pd:slice 6101, approved again —/);
    assert.deepEqual(plan(second, { standing: settledAt(CLOSED, true), named: 'main' }), { ok: true, base: 'main', index: 2 });

    for (const named of [null, 'main']) {
      const uncut = plan(second, { standing: settledAt(CLOSED, true, false), named });
      assert.equal(uncut.ok, false, `--base ${named}`);
      assert.deepEqual(uncut.below, CLOSED);
      assert.match(uncut.error, /^slice #1's pull request #6201 closed without merging: its work will not land, and slice #2 is stacked on it, with no branch here/);
      assert.match(uncut.error, /What slice #2 carries is then a new cut — \/pd:slice 6101, approved again\.\n$/);
    }
  });

  test('on a merged slice\'s end, refused naming /pd:resume; on a closed one\'s, naming /pd:slice — and `below` says which', () => {
    const merged = plan(second, { standing: settledAt(MERGED, false) });
    assert.equal(merged.ok, false);
    assert.deepEqual(merged.below, MERGED);
    assert.match(merged.error, new RegExp(`^${SECOND} stands on eeeeeeeeeeee, where slice #1 ended, and #6201 merged: upstream/main does not have that commit`));
    assert.match(merged.error, /\/pd:resume 6101 moves the branch onto main past the merge/);

    const closed = plan(second, { standing: settledAt(CLOSED, false) });
    assert.equal(closed.ok, false);
    assert.equal(closed.below?.state, 'closed');
    assert.match(closed.error, /a new cut — \/pd:slice 6101, approved again —/);

    assert.deepEqual(plan(second, { standing: settledAt(CLOSED, false), named: 'main' }), { ok: true, base: 'main', index: 2 }, '--base main by hand is the person\'s');
  });

  test('where it stands is not known: refused with standingOf\'s reason, and no `below`', () => {
    const refused = plan(second, { standing: { ok: false, kind: 'settled', below: MERGED, error: 'where slice #1 ended is not known here: nothing records it' } });
    assert.deepEqual(refused, { ok: false, error: 'where slice #1 ended is not known here: nothing records it\n' });
  });

  // Every pull request opens from the fork, and publish pushes there: a branch
  // of the fork is upstream's only when the fork is upstream itself.
  test('whether upstream has a branch, as the record says', () => {
    const fork = { repo: { upstream: 'podman-desktop/podman-desktop', fork: 'contributor1/podman-desktop' } };
    const same = { repo: { upstream: 'podman-desktop/podman-desktop', fork: 'Podman-Desktop/podman-desktop' } };
    const unset = { repo: { upstream: 'podman-desktop/podman-desktop', fork: '' } };
    const book = (state) => ({ issue: ISSUE, updatedAt: null, prs: [{ number: 6201, slice: 1, branch: FIRST, state }] });

    assert.equal(upstreamOnRecord({ config: fork, branch: FIRST, book: book('open') }), false, 'from a fork: the branch is the fork\'s');
    assert.equal(upstreamOnRecord({ config: same, branch: FIRST, book: book('open') }), true, 'the fork is upstream, and the pull request on it is open');
    assert.equal(upstreamOnRecord({ config: same, branch: FIRST, book: book('merged') }), false);
    assert.equal(upstreamOnRecord({ config: same, branch: FIRST, book: null }), false, 'nothing pushed it there');
    assert.equal(upstreamOnRecord({ config: unset, branch: FIRST, book: book('open') }), null, 'where branches are pushed is not on record');
  });
});

describe('opening a pull request', () => {
  test('it opens through the gate, registers the record, and moves the issue to pr-open', POSIX, async () => {
    await preflightGreen(ISSUE, { home });
    await approvablePlan(ISSUE, { home });
    await auditReviewed(ISSUE, { home });
    await validationFinished(ISSUE, { home });
    for (const to of ['triaged', 'planned', 'plan-approved', 'implemented', 'validated', 'audited', 'sliced', 'slices-approved', 'preflight-green']) {
      const moved = await transition(ISSUE, to, { home });
      assert.ok(moved.ok, moved.error);
    }
    await gate.open({ issue: ISSUE, branch: FIRST, home });
    await stubGh({ stdout: CREATED });

    const { result, unrecorded } = await openPullRequest({
      issue: ISSUE,
      branch: FIRST,
      base: 'main',
      index: 1,
      title: 'feat(api): the api',
      body: 'b\n',
      config: CONFIG,
      home,
    });

    assert.deepEqual(result, { number: 90002, url: CREATED, base: 'main' });
    assert.equal(unrecorded, null);

    const [call] = await calls();
    assert.match(call, /^pr create --repo podman-desktop\/podman-desktop --base main --head contributor1:DESKTOP-6101\/1-api /);

    const record = (await pr.read(ISSUE, { home })).prs.find((entry) => entry.number === 90002);
    assert.equal(record.slice, 1);
    assert.equal(record.branch, FIRST);
    assert.equal(record.base, 'main');
    assert.equal(record.url, CREATED);

    assert.equal((await readState(ISSUE, { home })).state, 'pr-open');

    // The token's pr half is spent: one consent, one pull request.
    assert.equal((await gate.verify({ branch: FIRST, use: 'pr', home })).valid, false);
  });
});
