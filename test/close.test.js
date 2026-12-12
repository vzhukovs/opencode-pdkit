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

// What `pdkit close` says happened to the plan.
//
// The facts close collects get read once, by a person, at the moment the issue
// stops existing — so a wrong one is expensive in a way a wrong intermediate
// state is not: nothing downstream ever contradicts it. The amendments line was
// wrong for as long as it existed. It was built from the journal's
// `amendment-proposed` entry and printed its detail verbatim, and that detail is
// fixed at the moment of proposal: "awaiting approval", still, three days after
// somebody approved it. On one issue the harvest reported two unapproved
// amendments, both of which had been approved.
//
// End to end through bin/pdkit, because the bug was in neither half alone:
// `amendment approve` recorded the decision correctly and `close` read a
// different record of it.

import { test, describe, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { markMerged, register } from '../lib/pr.js';
import { allocateRequirement, transition } from '../lib/state.js';
import { list } from '../lib/worktree.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { cleanup, commitAll, git, initRepo, writeFiles } from './helpers/repo-fixture.js';

const exec = promisify(execFile);

const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');

const ISSUE = 4650;

/** Everything the template needs and nothing this file is about. */
const VALUES = {
  source: 'review thread on #19001',
  trigger: 'upstream replaced the callback the plan built on',
  // No requirement rows: approval applies the table to the issue's R-IDs and to
  // plan.md, and an issue with neither would turn this file into a test of that.
  rows: [],
  slices: 'slice 2',
  rationale: 'the plan stood on a callback that no longer exists',
  approval: 'pending',
};

let home;
const homes = [];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-close-'));
  homes.push(home);
  await writeFile(join(home, 'values.json'), JSON.stringify(VALUES));
});

after(async () => {
  for (const dir of homes) await rm(dir, { recursive: true, force: true });
});

/**
 * Run the CLI the way a session does, against this test's own state directory.
 *
 * `cwd` is the state directory rather than the checkout because it is not a git
 * repository: `close` looks for worktrees of the issue, and standing it in a
 * real repository would make the result depend on whose machine is running.
 *
 * @param {...string} args
 * @returns {Promise<string>} stdout
 */
async function pdkit(...args) {
  const { stdout } = await exec(process.execPath, [BIN, ...args], {
    cwd: home,
    env: { ...process.env, PDKIT_HOME: home },
    encoding: 'utf8',
  });
  return stdout;
}

/**
 * The same, for a command expected to refuse.
 *
 * @param {...string} args
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
async function refused(...args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], {
      cwd: home,
      env: { ...process.env, PDKIT_HOME: home },
      encoding: 'utf8',
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

/** Propose one amendment and answer with its ID. */
async function propose() {
  const out = await pdkit('amendment', 'new', '--issue', String(ISSUE), '--values', join(home, 'values.json'), '--json');
  return JSON.parse(out).id;
}

/** The amendments line of the harvest. */
async function harvested() {
  return JSON.parse(await pdkit('close', String(ISSUE), '--json')).amendments;
}

describe('close --json: amendments', () => {
  test('an issue with no amendments harvests none', async () => {
    assert.deepEqual(await harvested(), []);
  });

  test('a proposed amendment says so', async () => {
    assert.equal(await propose(), 'A1');
    assert.deepEqual(await harvested(), ['A1 — proposed']);
  });

  // The bug. Both halves are asserted: that the status is right, and that the
  // sentence which was wrong is gone — a line reading "A1 — approved — awaiting
  // approval" would satisfy the first on its own.
  test('an approved amendment stops saying it is waiting', async () => {
    await propose();
    await pdkit('amendment', 'approve', 'A1', '--issue', String(ISSUE), '--by', 'contributor1');

    assert.deepEqual(await harvested(), ['A1 — approved (by contributor1)']);
    assert.doesNotMatch((await harvested()).join('\n'), /awaiting/);
  });

  // Who approved it is the one part of the decision the file does not keep, so
  // it has to come out of the journal or not at all.
  test('an approval with nobody named is still an approval', async () => {
    await propose();
    await pdkit('amendment', 'approve', 'A1', '--issue', String(ISSUE));

    assert.deepEqual(await harvested(), ['A1 — approved']);
  });

  // A rejected amendment leaves nothing behind except its reason, which is why
  // the command demands one — and why the harvest is the wrong place to drop it.
  test('the reason a plan did not move survives into the harvest', async () => {
    await propose();
    await pdkit('amendment', 'reject', 'A1', '--issue', String(ISSUE), '--reason', 'the plan already covered it');

    assert.deepEqual(await harvested(), ['A1 — rejected (the plan already covered it)']);
  });

  test('two amendments on one issue keep their own statuses', async () => {
    await propose();
    await pdkit('amendment', 'approve', 'A1', '--issue', String(ISSUE), '--by', 'a maintainer');
    assert.equal(await propose(), 'A2');

    assert.deepEqual(await harvested(), ['A1 — approved (by a maintainer)', 'A2 — proposed']);
  });

  // The property the status is read off the file for: the file is the artefact
  // a person opens and edits, and the journal has no entry for a hand-edit.
  test('a status settled by hand is read from the file', async () => {
    await propose();
    const path = join(home, 'issues', String(ISSUE), 'amendments', 'A1.md');
    await writeFile(path, (await readFile(path, 'utf8')).replace('- Status: proposed', '- Status: approved'));

    assert.deepEqual(await harvested(), ['A1 — approved']);
  });
});

describe('close: the human output', () => {
  // What happened to the plan is half of what `close` reports, and until now
  // it was reachable only through --json.
  test('says what happened to the plan', async () => {
    await propose();
    await pdkit('amendment', 'approve', 'A1', '--issue', String(ISSUE), '--by', 'a maintainer');

    assert.match(await pdkit('close', String(ISSUE)), /^ {2}amendment: A1 — approved \(by a maintainer\)$/m);
  });

  test('stays quiet about amendments an issue never had', async () => {
    assert.doesNotMatch(await pdkit('close', String(ISSUE)), /amendment/);
  });

  // The look back moved to /pd:retro, and is best taken before --finish takes
  // the trees: said after the facts, as one line more, and not once --finish
  // is asked for.
  test('names /pd:retro before --finish, and not on the way to it', async () => {
    assert.match(await pdkit('close', String(ISSUE)), /^ {2}before --finish: \/pd:retro 4650 looks back over this record while it is whole\n$/m);
    assert.doesNotMatch((await refused('close', String(ISSUE), '--finish')).stdout, /\/pd:retro/);
  });
});

// `close` re-reads the pull requests it still believes are open, because the
// merge happens in the browser and nothing local hears about it. What that read
// costs when it cannot be made is what these two are about: on a machine with
// no `gh`, no network, or no configured upstream, closing still has to report
// the facts on disk — and has to say that is what they are.
//
// Offline by construction: `repo.upstream` is emptied, so the read fails in
// lib/gh.js before a process is started. The suite does not talk to GitHub.
describe('close: pull requests it could not re-read', () => {
  beforeEach(async () => {
    await writeFile(join(home, 'config.yaml'), 'repo:\n  upstream: ""\n');
    await pdkit('pr', 'register', '18562', '--issue', String(ISSUE), '--branch', `DESKTOP-${ISSUE}/fix`);
  });

  test('the failure is a fact in the report, not a crash', async () => {
    const facts = JSON.parse(await pdkit('close', String(ISSUE), '--json'));

    assert.deepEqual(facts.refreshed, []);
    assert.equal(facts.refreshFailed.length, 1);
    assert.equal(facts.refreshFailed[0].number, 18562);
    assert.match(facts.refreshFailed[0].error, /repo\.upstream/);
    // Never read from GitHub, and the report says so rather than implying a
    // reading of age zero.
    assert.equal(facts.refreshFailed[0].read, null);
    assert.equal(facts.refreshFailed[0].age, 'never');

    // And the record it could not replace is still counted, as it stands.
    assert.deepEqual(facts.pullRequests.open, [18562]);
  });

  test('the human output says it above everything computed from the record', async () => {
    const out = await pdkit('close', String(ISSUE));

    assert.match(out, /could not re-read #18562: .*repo\.upstream/);
    assert.match(out, /counted as it stands in prs\.json, last read never/);
  });

  // The rollup is unchanged by any of this, and that is the point: a state
  // nobody could establish is not a state that closes an issue.
  test('--finish still refuses on the pull request it could not read', async () => {
    const result = await refused('close', String(ISSUE), '--finish');

    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /is not finished — #18562/);
  });
});

// An answered issue closes on the reporter's confirmation, and without one the
// refusal names the other way on: the product work the answer implied. It
// named the move to `planned`, which the machine refuses where no requirement
// is allocated; that work is triaged first.
describe('close: an answered issue nobody confirmed', () => {
  /** @param {number} issue */
  async function answered(issue) {
    await mkdir(join(home, 'issues', String(issue), 'validation'), { recursive: true });
    await writeFile(join(home, 'issues', String(issue), 'validation', 'V1.md'), '# RECEIPT V1\n');
    assert.equal((await transition(issue, 'answered', { home, reason: 'version skew' })).ok, true);
  }

  test('names /pd:triage for the product work when no requirement is allocated', async () => {
    await answered(ISSUE);

    const result = await refused('close', String(ISSUE), '--finish');
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /is answered, which means the findings are out/);
    assert.match(result.stderr, new RegExp(`If the answer implied product work instead, triage settles it first: /pd:triage ${ISSUE}\\n`));
  });

  test('and the move back to planned when the record holds the R-IDs it traces', async () => {
    await transition(ISSUE, 'triaged', { home, route: 'standard', reason: 'decided' });
    assert.equal((await allocateRequirement(ISSUE, { home })).ok, true);
    await answered(ISSUE);

    const result = await refused('close', String(ISSUE), '--finish');
    assert.match(result.stderr, new RegExp(`If the answer implied product work instead, planning starts again: /pd:plan ${ISSUE}\\n`));
  });
});

// --finish removes every tree `close` lists, so the list is all that keeps it
// to one issue. It was a substring test, and for issue 123 it listed the trees
// of 1234 as well, then removed them: the detached verify and repro trees
// outright, and the work tree once its branch was an ancestor of the base.
describe('close: the trees it takes are the issue\'s own', () => {
  let repo;
  let trees;

  /** Each issue's three trees, as the plugin names them, side by side. */
  const NAMES = (issue) => [`DESKTOP-${issue}`, `repro-DESKTOP-${issue}`, `verify-DESKTOP-${issue}`];

  beforeEach(async () => {
    repo = await initRepo('pdkit-close-repo-');
    trees = join(dirname(repo), `${basename(repo)}-trees`);
    await writeFiles(repo, { 'README.md': 'a fixture\n', '.gitignore': '.pdkit.yaml\n' });
    await commitAll(repo, 'chore: seed');
    // Read from the repository --repo names: the trees go beside the fixture.
    await writeFile(join(repo, '.pdkit.yaml'), `worktrees:\n  root: ${trees}\n`);
    // Offline: the one pull request below is merged, and nothing re-reads it.
    await writeFile(join(home, 'config.yaml'), 'repo:\n  upstream: ""\n');

    for (const issue of [123, 1234]) {
      await git(['worktree', 'add', '-q', '-b', `DESKTOP-${issue}/fix`, join(trees, `DESKTOP-${issue}`), 'main'], repo);
      await git(['worktree', 'add', '-q', '--detach', join(trees, `repro-DESKTOP-${issue}`), 'main'], repo);
      await git(['worktree', 'add', '-q', '--detach', join(trees, `verify-DESKTOP-${issue}`), 'main'], repo);
    }

    // Issue 123 landed: one pull request, merged, from its work tree's branch.
    await transition(123, 'triaged', { home, route: 'quickfix' });
    await transition(123, 'quickfix', { home });
    await preflightGreen(123, { home });
    await transition(123, 'preflight-green', { home });
    await transition(123, 'pr-open', { home });
    await register({ issue: 123, number: 9123, branch: 'DESKTOP-123/fix', home });
    await markMerged({ issue: 123, number: 9123, home });
  });

  afterEach(async () => {
    await cleanup(repo, trees);
  });

  test('lists the issue\'s trees, and none of the issue whose number begins with its own', async () => {
    const facts = JSON.parse(await pdkit('close', '123', '--json', '--repo', repo));

    assert.deepEqual([...facts.worktrees].sort(), NAMES(123).map((name) => join(trees, name)));
  });

  test('--finish removes them, and leaves the other issue\'s trees where they were', async () => {
    const out = await pdkit('close', '123', '--finish', '--repo', repo);
    assert.match(out, /^DESKTOP-123 is merged$/m);

    const left = (await list(repo)).filter((tree) => !tree.main).map((tree) => basename(tree.path));
    assert.deepEqual(left.sort(), NAMES(1234));
    for (const name of NAMES(1234)) await access(join(trees, name));
  });

  // A tree is removed by its name in the worktrees root, and where none is
  // registered there the removal answers that nothing was: the tree went
  // after `close` listed it, or it stands outside the root, put there by hand
  // or under an earlier `worktrees.root`. --finish printed `removed` for both,
  // and for the second the tree was still on disk.
  test('--finish does not say it removed a tree no removal reached, and leaves that tree as it was', async () => {
    const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const elsewhere = join(dirname(repo), `${basename(repo)}-elsewhere`);
    const byHand = join(elsewhere, 'DESKTOP-123-by-hand');
    await git(['worktree', 'add', '-q', '-b', 'DESKTOP-123/by-hand', byHand, 'main'], repo);

    try {
      const out = await pdkit('close', '123', '--finish', '--repo', repo);

      assert.doesNotMatch(out, /^ {2}removed .*DESKTOP-123-by-hand/m);
      assert.match(
        out,
        new RegExp(`^ {2}not removed: ${esc(byHand)} — no tree is registered at ${esc(join(trees, 'DESKTOP-123-by-hand'))}, where a removal by name looks$`, 'm'),
      );
      // The trees in the root go as before, and each is said to.
      for (const name of NAMES(123)) assert.match(out, new RegExp(`^ {2}removed ${esc(join(trees, name))}$`, 'm'));
      assert.match(out, /^DESKTOP-123 is merged$/m);

      await access(byHand);
      assert.ok((await list(repo)).some((tree) => basename(tree.path) === 'DESKTOP-123-by-hand'), 'git still has it registered');
    } finally {
      await cleanup(elsewhere);
    }
  });
});
