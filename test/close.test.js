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
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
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
  // the trees, or --part archives the part's record: said after the facts, as
  // one line more, and not once either is asked for.
  test('names /pd:retro before --finish or --part, and not on the way to either', async () => {
    assert.match(
      await pdkit('close', String(ISSUE)),
      /^ {2}before --finish or --part: \/pd:retro 4650 looks back over this record while it is whole\n$/m,
    );
    assert.doesNotMatch((await refused('close', String(ISSUE), '--finish')).stdout, /\/pd:retro/);
    assert.doesNotMatch((await refused('close', String(ISSUE), '--part')).stdout, /\/pd:retro/);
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

  /**
   * --finish for issue 123, and the two halves of what it did: what it said
   * of each tree, and which trees git still has. Side by side, so a line that
   * names one tree while another went shows as both.
   *
   * @param {...string} extra
   * @returns {Promise<{out: string, said: string[], left: string[]}>}
   */
  async function finish(...extra) {
    const out = await pdkit('close', '123', '--finish', '--repo', repo, ...extra);
    return {
      out,
      said: out.split('\n').filter((line) => /^ {2}(removed|not removed|kept|unregistered)\b/.test(line)).sort(),
      left: (await list(repo)).filter((tree) => !tree.main).map((tree) => tree.path).sort(),
    };
  }

  /** What --finish says of a tree of the issue that stands outside the worktrees root. */
  const OUTSIDE = (path) => `  kept ${path} — ${basename(path)} stands outside the worktrees root, ${trees}, the only place a removal reaches`;

  // Removal reaches the worktrees root and nothing outside it. A tree of the
  // issue standing elsewhere — put there by hand, or under an earlier
  // `worktrees.root` — is left as it was, as it always has been, and the line
  // says why. --finish once printed `removed` for it while it stayed on disk,
  // then `not removed` with the path a removal by its name looked at.
  test('--finish leaves a tree outside the worktrees root as it was, and says why', async () => {
    const elsewhere = join(dirname(repo), `${basename(repo)}-elsewhere`);
    const byHand = join(elsewhere, 'DESKTOP-123-by-hand');
    await git(['worktree', 'add', '-q', '-b', 'DESKTOP-123/by-hand', byHand, 'main'], repo);

    try {
      const { out, said, left } = await finish();

      assert.deepEqual(said, [OUTSIDE(byHand), ...NAMES(123).map((name) => `  removed ${join(trees, name)}`)].sort());
      assert.match(out, /^DESKTOP-123 is merged$/m);

      await access(byHand);
      assert.deepEqual(left, [byHand, ...NAMES(1234).map((name) => join(trees, name))].sort(), 'git still has it registered');
    } finally {
      await cleanup(elsewhere);
    }
  });

  // Each tree was removed by its folder name in the worktrees root, whichever
  // tree of the issue had been listed. A tree outside the root that shared its
  // name with one inside had the inside one removed under its own line, and
  // stayed; the inside one was then said not to be there. A tree is the path
  // git has it registered at now, and its line names it.
  test('--finish takes each tree by its path: one outside the root that shares its folder name with one inside reaches nothing of it', async () => {
    const elsewhere = join(dirname(repo), `${basename(repo)}-elsewhere`);
    const outside = join(elsewhere, 'DESKTOP-123');
    await git(['worktree', 'add', '-q', '-b', 'DESKTOP-123/by-hand', outside, 'main'], repo);

    try {
      const { said, left } = await finish();

      assert.deepEqual(
        { said, left },
        {
          said: [OUTSIDE(outside), ...NAMES(123).map((name) => `  removed ${join(trees, name)}`)].sort(),
          left: [outside, ...NAMES(1234).map((name) => join(trees, name))].sort(),
        },
      );
    } finally {
      await cleanup(elsewhere);
    }
  });

  // The worse half of the same slip: the tree a folder name led to need not
  // be the issue's at all. Here it is issue 1234's, on its own branch, which
  // is an ancestor of the base — all `close 123` needed to remove it, under
  // the line of 123's tree.
  test('--finish never reaches another issue\'s tree through a folder name the two share', async () => {
    const elsewhere = join(dirname(repo), `${basename(repo)}-elsewhere`);
    const ours = join(elsewhere, 'scratch');
    const theirs = join(trees, 'scratch');
    await git(['worktree', 'add', '-q', '-b', 'DESKTOP-123/scratch', ours, 'main'], repo);
    await git(['worktree', 'add', '-q', '-b', 'DESKTOP-1234/scratch', theirs, 'main'], repo);

    try {
      const { said, left } = await finish();

      assert.deepEqual(
        { said, left },
        {
          said: [OUTSIDE(ours), ...NAMES(123).map((name) => `  removed ${join(trees, name)}`)].sort(),
          left: [ours, theirs, ...NAMES(1234).map((name) => join(trees, name))].sort(),
        },
      );
    } finally {
      await cleanup(elsewhere);
    }
  });

  // What --finish does with uncommitted work, held as it was before removal
  // went by path: git refuses a tree with changes in it, so the tree is kept
  // with git's reason, unless --force; the repro tree goes whatever it holds,
  // since nothing in it was ever going to be kept.
  test('--finish keeps a tree with uncommitted work, and takes the repro tree whatever it holds', async () => {
    await writeFile(join(trees, 'DESKTOP-123', 'notes.md'), 'not committed\n');
    await writeFile(join(trees, 'repro-DESKTOP-123', 'harness.sh'), 'not committed either\n');

    const { said, left } = await finish();

    assert.equal(said.length, 3, said.join('\n'));
    assert.match(said.find((line) => line.startsWith(`  kept ${join(trees, 'DESKTOP-123')} — `)) ?? said.join('\n'), /contains modified or untracked files/);
    assert.ok(said.includes(`  removed ${join(trees, 'repro-DESKTOP-123')}`), said.join('\n'));
    assert.ok(said.includes(`  removed ${join(trees, 'verify-DESKTOP-123')}`), said.join('\n'));
    assert.deepEqual(left, [join(trees, 'DESKTOP-123'), ...NAMES(1234).map((name) => join(trees, name))].sort());
    assert.equal(await readFile(join(trees, 'DESKTOP-123', 'notes.md'), 'utf8'), 'not committed\n');
  });

  // A worktrees root reached through a symlink: git lists each tree at its real
  // path, and the configured root spells it another way. Whether a branch
  // landed was read for the tree at the root's spelling of its name, by string,
  // and found no tree — so a squash-merged branch, with commits main never
  // gets, was kept. The bound removal stays within is read by real path too.
  test('--finish through a symlinked worktrees root reads a squash-merged branch as landed, and removes its tree', async () => {
    const alias = `${trees}-alias`;
    await symlink(trees, alias, 'junction');
    await writeFile(join(repo, '.pdkit.yaml'), `worktrees:\n  root: ${alias}\n`);
    await writeFiles(join(trees, 'DESKTOP-123'), { 'fix.md': 'the fix\n' });
    await commitAll(join(trees, 'DESKTOP-123'), 'fix: the fix');

    try {
      const { said, left } = await finish();

      assert.deepEqual(said, NAMES(123).map((name) => `  removed ${join(trees, name)}`).sort());
      assert.deepEqual(left, NAMES(1234).map((name) => join(trees, name)).sort());
    } finally {
      await rm(alias, { force: true });
    }
  });

  // --force is the word for abandoning it, and the tree goes.
  test('--finish --force takes a tree with uncommitted work', async () => {
    await writeFile(join(trees, 'DESKTOP-123', 'notes.md'), 'not committed\n');

    const { said, left } = await finish('--force');

    assert.deepEqual(said, NAMES(123).map((name) => `  removed ${join(trees, name)}`).sort());
    assert.deepEqual(left, NAMES(1234).map((name) => join(trees, name)).sort());
  });
});

// Upstream carries some issues over several pull requests that are not one
// change set: a part lands, and the issue stays open for the next. `merged`
// claimed the issue was done and took its trees; a reset forgot the part had
// landed. --part says what happened: the part's record goes to the archive,
// the state record and the trees stay, and the next part starts at triage.
describe('close --part: a part of the issue landed', () => {
  let repo;
  let trees;

  beforeEach(async () => {
    repo = await initRepo('pdkit-close-part-');
    trees = join(dirname(repo), `${basename(repo)}-trees`);
    await writeFiles(repo, { 'README.md': 'a fixture\n', '.gitignore': '.pdkit.yaml\n' });
    await commitAll(repo, 'chore: seed');
    await writeFile(join(repo, '.pdkit.yaml'), `worktrees:\n  root: ${trees}\n`);
    await writeFile(join(home, 'config.yaml'), 'repo:\n  upstream: ""\n');
    await git(['worktree', 'add', '-q', '-b', 'DESKTOP-321/part-one', join(trees, 'DESKTOP-321'), 'main'], repo);

    await transition(321, 'triaged', { home, route: 'quickfix' });
    await transition(321, 'quickfix', { home });
    await preflightGreen(321, { home });
    await transition(321, 'preflight-green', { home });
    await transition(321, 'pr-open', { home });
    await register({ issue: 321, number: 9321, branch: 'DESKTOP-321/part-one', home });
  });

  afterEach(async () => {
    await cleanup(repo, trees);
  });

  test('refused while the part has not landed, and nothing moves', async () => {
    const result = await refused('close', '321', '--part', '--repo', repo);

    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /this part of DESKTOP-321 has not landed — #9321/);
    assert.equal(JSON.parse(await pdkit('state', '321', '--json')).state, 'pr-open');
  });

  test('moves to part-merged, archives the part\'s record and keeps the trees', async () => {
    await markMerged({ issue: 321, number: 9321, home });
    await writeFile(join(home, 'issues', '321', 'plan.md'), '# the first part\n');

    const out = await pdkit('close', '321', '--part', '--repo', repo);

    assert.match(out, /^DESKTOP-321 is part-merged/m);
    assert.match(out, /next: \/pd:triage 321 for the next part/);
    const record = JSON.parse(await pdkit('state', '321', '--json'));
    assert.equal(record.state, 'part-merged');
    assert.equal(record.route, null);

    const left = (await list(repo)).filter((tree) => !tree.main).map((tree) => basename(tree.path));
    assert.deepEqual(left, ['DESKTOP-321']);

    const archives = join(home, 'archive', '321');
    const [stamp] = await readdir(archives);
    assert.equal(await readFile(join(archives, stamp, 'plan.md'), 'utf8'), '# the first part\n');
    await access(join(archives, stamp, 'prs.json'));
    await assert.rejects(access(join(home, 'issues', '321', 'plan.md')));
    await assert.rejects(access(join(home, 'issues', '321', 'prs.json')));
  });

  test('--finish after a part ends the issue with no pull request of its own on record', async () => {
    await markMerged({ issue: 321, number: 9321, home });
    await pdkit('close', '321', '--part', '--repo', repo);

    const out = await pdkit('close', '321', '--finish', '--repo', repo);

    assert.match(out, /^DESKTOP-321 is merged$/m);
  });

  test('--finish and --part together are refused', async () => {
    const result = await refused('close', '321', '--part', '--finish', '--repo', repo);

    assert.match(result.stderr, /give one/);
  });
});
