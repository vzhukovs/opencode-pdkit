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


// `pdkit publish`: /pd:pr step 9 as one command, end to end through bin/pdkit.
//
// The real git, against a bare repository standing in for the fork, so "was it
// pushed" is answered by the remote rather than by what the command printed.
// `gh` is a stub on PATH, because opening a pull request is the one write that
// cannot be made against a local stand-in — and its failure is the case that
// matters most: a public branch with no pull request to explain it.
//
// POSIX only: the stub is a shell script.

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { COMMAND_FLAGS } from '../lib/cli.js';
import { halfSpent } from '../lib/gate.js';
import { invoke } from '../lib/hooks/runner.js';
import * as pr from '../lib/pr.js';
import { adopt, read as readState } from '../lib/state.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { cleanup, commitAll, git, initRepo, writeFiles } from './helpers/repo-fixture.js';

const exec = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BIN = join(ROOT, 'bin', 'pdkit');
const ISSUE = 4242;
const BRANCH = `DESKTOP-${ISSUE}/fix-thing`;
const POSIX = { skip: process.platform === 'win32' ? 'the gh stub is a shell script' : false };

let home;
let repo;
let remote;
let stubs;
/** Clones made to push as somebody else, removed after each test. */
let others = [];

/**
 * gh as far as these tests need it: `pr view` answers with the head the fork
 * holds for the branch, as GitHub would, and anything else opens #90001.
 *
 * @param {'ok'|'fail'} mode
 */
async function stubGh(mode) {
  const view =
    'if [ "$1" = pr ] && [ "$2" = view ]; then\n' +
    `  printf '{"headRefOid":"%s"}\\n' "$(git --git-dir='${remote}' rev-parse 'refs/heads/${BRANCH}')"\n` +
    '  exit 0\n' +
    'fi\n';
  const script =
    mode === 'ok'
      ? `#!/bin/sh\n${view}cat > /dev/null\necho https://github.com/podman-desktop/podman-desktop/pull/90001\n`
      : '#!/bin/sh\ncat > /dev/null\necho "GraphQL: something went wrong" >&2\nexit 1\n';
  await writeFile(join(stubs, 'gh'), script);
  await chmod(join(stubs, 'gh'), 0o755);
}

/**
 * Push to the pull request's branch from another clone of the fork, as a
 * maintainer with edits allowed would, or the contributor from another
 * machine.
 *
 * @param {Record<string, string>} files
 * @param {string} message
 * @returns {Promise<string>} the commit it pushed
 */
async function pushAsSomebodyElse(files, message) {
  const clone = await mkdtemp(join(tmpdir(), 'pdkit-publish-other-'));
  others.push(clone);
  await git(['clone', '-q', remote, clone], tmpdir());
  await git(['config', 'user.email', 'maintainer1@example.test'], clone);
  await git(['config', 'user.name', 'maintainer1'], clone);
  await git(['config', 'commit.gpgsign', 'false'], clone);
  await git(['switch', '-q', BRANCH], clone);
  await writeFiles(clone, files);
  const sha = await commitAll(clone, message);
  await git(['push', '-q', 'origin', BRANCH], clone);
  return sha;
}

/** Change what prs.json records for #90001, as an older version or a refresh would have left it. */
async function rewriteRecord(change) {
  const file = join(home, 'issues', String(ISSUE), 'prs.json');
  const book = JSON.parse(await readFile(file, 'utf8'));
  book.prs = book.prs.map((record) => (record.number === 90001 ? change(record) : record));
  await writeFile(file, JSON.stringify(book, null, 2));
}

/** Whether `ancestor` is in the history of what the fork holds for the branch. */
async function forkHas(ancestor) {
  try {
    await git(['merge-base', '--is-ancestor', ancestor, `refs/heads/${BRANCH}`], remote);
    return true;
  } catch {
    return false;
  }
}

/** @returns {Promise<{code: number, stdout: string, stderr: string}>} */
async function pdkit(...args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], {
      cwd: repo,
      env: { ...process.env, PDKIT_HOME: home, PATH: `${stubs}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

/** What the fork has for the branch, or null. */
async function remoteHead() {
  try {
    return (await git(['rev-parse', `refs/heads/${BRANCH}`], remote)).trim();
  } catch {
    return null;
  }
}

async function token() {
  const files = await readdir(join(home, 'gates')).catch(() => []);
  if (files.length === 0) return null;
  return JSON.parse(await readFile(join(home, 'gates', files[0]), 'utf8'));
}

async function head() {
  return (await git(['rev-parse', 'HEAD'], repo)).trim();
}

const body = () => join(home, 'body.md');

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-publish-'));
  stubs = await mkdtemp(join(tmpdir(), 'pdkit-publish-bin-'));
  remote = await mkdtemp(join(tmpdir(), 'pdkit-publish-fork-'));
  await git(['init', '--bare', '-b', 'main'], remote);

  repo = await initRepo('pdkit-publish-repo-');
  await writeFiles(repo, { 'README.md': 'x\n' });
  await commitAll(repo, 'chore: start');
  await git(['remote', 'add', 'origin', remote], repo);
  await git(['checkout', '-b', BRANCH], repo);
  await writeFiles(repo, { 'fix.ts': 'export const fixed = true;\n' });
  await commitAll(repo, 'fix(main): the thing');

  await writeFile(join(home, 'config.yaml'), 'repo:\n  fork: me/podman-desktop\n');
  await writeFile(body(), '## What does this PR do?\n\nFixes it.\n');
  await mkdir(join(home, 'issues'), { recursive: true });
  const adopted = await adopt(ISSUE, { home, state: 'quickfix', route: 'quickfix', reason: 'a fixture' });
  assert.ok(adopted.ok, adopted.error);
});

afterEach(async () => {
  await cleanup(home, stubs, remote, repo, ...others);
  others = [];
});

describe('pdkit publish', () => {
  test('without a green preflight it stops before a token exists or anything is pushed', POSIX, async () => {
    await stubGh('ok');
    const result = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body());

    assert.equal(result.code, 1);
    assert.match(result.stderr, /stopped before a token was issued or anything was pushed/);
    assert.match(result.stderr, /Run: pdkit preflight/);
    assert.match(result.stderr, /What is missing is a preflight run/);
    assert.equal(await token(), null);
    assert.equal(await remoteHead(), null);
    assert.equal((await readState(ISSUE, { home })).state, 'quickfix');
  });

  test('with one, it earns the state, pushes, opens the pull request, and spends the token whole', POSIX, async () => {
    await stubGh('ok');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });

    const result = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body());

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /quickfix -> preflight-green/);
    assert.match(result.stdout, /pull\/90001/);
    assert.equal(await remoteHead(), await head());

    const spent = await token();
    assert.ok(spent.spent.push && spent.spent.pr && spent.spentAt, 'one token, both writes, once each');
    assert.equal((await readState(ISSUE, { home })).state, 'pr-open');
    assert.equal((await pr.read(ISSUE, { home })).prs[0].number, 90001);
  });

  test('a pushed branch whose pull request failed is said plainly, with the half of the token left', POSIX, async () => {
    await stubGh('fail');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });

    const result = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 'the title', '--body', body());

    assert.equal(result.code, 1);
    assert.match(result.stderr, /IS PUSHED .* the pull request was NOT opened/);
    assert.match(result.stderr, /half spent/);
    assert.match(result.stderr, /Do not push again/);
    assert.match(result.stderr, /pdkit pr create --issue 4242 --branch DESKTOP-4242\/fix-thing --title "the title"/);
    assert.equal(await remoteHead(), await head());

    const half = await token();
    assert.ok(half.spent.push);
    assert.equal(half.spent.pr, null);
    assert.equal((await readState(ISSUE, { home })).state, 'preflight-green');

    // The bricks still work: the half that is left opens the pull request.
    await stubGh('ok');
    const finished = await pdkit('pr', 'create', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 'the title', '--body', body());
    assert.equal(finished.code, 0, finished.stderr);
    assert.equal((await readState(ISSUE, { home })).state, 'pr-open');
  });

  test('a failed push leaves preflight-green, and running it again re-reads the record rather than the state', POSIX, async () => {
    await stubGh('ok');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
    await git(['remote', 'set-url', 'origin', join(remote, 'nowhere')], repo);

    const failed = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body());
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /push is spent and the issue is still preflight-green; no pull request was opened/);
    // Not refused as not a fast-forward: the hand path for a branch that
    // moved after its push is not named, and the same publish is.
    assert.match(failed.stderr, /run this same\n {2}pdkit publish/);
    assert.doesNotMatch(failed.stderr, /force-with-lease/);
    assert.equal((await readState(ISSUE, { home })).state, 'preflight-green');

    // A commit preflight never saw: the second run must not ride the state.
    await writeFiles(repo, { 'later.ts': 'export {};\n' });
    await commitAll(repo, 'fix(main): later');
    await git(['remote', 'set-url', 'origin', remote], repo);
    const moved = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body());
    assert.equal(moved.code, 1);
    assert.match(moved.stderr, /preflight has not shown this commit ready/);
    assert.equal(await remoteHead(), null);

    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
    const again = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body());
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /preflight's record still holds/);
    assert.equal(await remoteHead(), await head());
  });

  // A branch that moved after a push whose pull request never opened: here
  // the squash /pd:pr's step 2 makes when it starts over, as it did on the
  // quickfix route while `pdkit next` named no publish under way there; past
  // a merge, the move /pd:resume makes of a slice. The fork holds the earlier
  // push, and publish pushes without a lease where it opens a pull request,
  // so git refuses the push as not a fast-forward, and so it would every time.
  // The refusal said to run the same publish again. It names the hand path
  // now — a token, a push leased on the commit that push sent, the pull
  // request — and the path it names opens the pull request, its push let
  // through by the gate the way a session's is.
  test('a branch moved since a push whose pull request never opened: the refusal names the hand path, and that path opens it', POSIX, async () => {
    // The gate guards podman-desktop alone (lib/hooks/scope.js).
    await git(['remote', 'add', 'upstream', 'https://github.com/podman-desktop/podman-desktop.git'], repo);
    await stubGh('fail');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
    const stopped = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 'the title', '--body', body());
    assert.match(stopped.stderr, /IS PUSHED .* the pull request was NOT opened/);
    const pushed = await remoteHead();

    // The squash: the same tree, another commit.
    await git(['reset', '--soft', 'main'], repo);
    await git(['commit', '-q', '-m', 'fix(main): the thing, squashed'], repo);
    const moved = await head();
    assert.notEqual(moved, pushed);
    await preflightGreen(ISSUE, { home, head: moved, branch: BRANCH });

    await stubGh('ok');
    const refused = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 'the title', '--body', body());
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /\[rejected\].*\((?:non-fast-forward|fetch first)\)/);
    assert.match(refused.stderr, /push is spent and the issue is still preflight-green; no pull request was opened/);
    assert.doesNotMatch(refused.stderr, /run this same/, 'running it again is refused the same');
    for (const line of [
      `pdkit gate open --issue ${ISSUE} --branch ${BRANCH}`,
      `git push --force-with-lease=refs/heads/${BRANCH}:<commit> origin ${BRANCH}`,
      `pdkit pr create --issue ${ISSUE} --branch ${BRANCH} --title "the title" --body ${body()}`,
      `git reflog show --format='%H %gs' refs/remotes/origin/${BRANCH}`,
      `git ls-remote origin refs/heads/${BRANCH}`,
    ]) {
      assert.ok(refused.stderr.includes(`\n    ${line}\n`), `the refusal names ${line}:\n${refused.stderr}`);
    }
    assert.equal(await remoteHead(), pushed, 'nothing replaced it');

    // The path it names. The commit that push sent, as git recorded the push
    // here, and as the fork holds it: the same one.
    const reflog = await git(['reflog', 'show', '--format=%H %gs', `refs/remotes/origin/${BRANCH}`], repo);
    const sent = reflog.split('\n').find((entry) => entry.endsWith(' update by push'))?.split(' ')[0];
    assert.equal(sent, pushed);
    assert.equal((await git(['ls-remote', 'origin', `refs/heads/${BRANCH}`], repo)).split('\t')[0], sent);
    // The token, the push the gate lets through on it, the pull request.
    const issued = await pdkit('gate', 'open', '--issue', String(ISSUE), '--branch', BRANCH);
    assert.equal(issued.code, 0, issued.stderr);
    const push = `git push --force-with-lease=refs/heads/${BRANCH}:${sent} origin ${BRANCH}`;
    const decision = await invoke('pre-bash', { tool_name: 'Bash', tool_input: { command: push }, cwd: repo }, { root: ROOT, env: { ...process.env, PDKIT_HOME: home } });
    assert.equal(decision.block, false, decision.reason);
    await git(push.split(' ').slice(1), repo);
    assert.equal(await remoteHead(), moved);
    const opened = await pdkit('pr', 'create', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 'the title', '--body', body());
    assert.equal(opened.code, 0, opened.stderr);
    assert.equal((await readState(ISSUE, { home })).state, 'pr-open');
    assert.deepEqual([...(await halfSpent(ISSUE, { home })).keys()], [], 'the token it spent is spent whole');
  });

  test('the checkout has to be the branch being published', POSIX, async () => {
    await stubGh('ok');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
    await git(['checkout', 'main'], repo);

    const result = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body());

    assert.equal(result.code, 1);
    assert.match(result.stderr, /the checkout is on main/);
    assert.equal(await token(), null);
    assert.equal(await remoteHead(), null);
  });

  test('--pr updates an open pull request: force-with-lease, and back to pr-open', POSIX, async () => {
    await stubGh('ok');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
    assert.equal((await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body())).code, 0);

    // A review round: the branch is rewritten, as a cascade or an amend would.
    await writeFiles(repo, { 'fix.ts': 'export const fixed = 2;\n' });
    await git(['add', 'fix.ts'], repo);
    await git(['commit', '--amend', '--no-edit'], repo);
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });

    const result = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--pr', '90001');

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /--force-with-lease/);
    assert.equal(await remoteHead(), await head());
    assert.equal((await readState(ISSUE, { home })).state, 'pr-open');
  });

  // A round of ours is `review-in-progress` from the decisions `pr decisions`
  // keeps to its push: publish --pr earns preflight-green from there as from
  // pr-open, and leaves the issue at pr-open, waiting on the reviewer again.
  test('--pr in a review round under way: through preflight-green, and back to pr-open', POSIX, async () => {
    await stubGh('ok');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
    assert.equal((await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body())).code, 0);

    const values = join(home, 'decisions.json');
    await writeFile(values, JSON.stringify({ decisions: ['#1 · reviewer1, fix.ts:1 → accept: a number, not a boolean · recommended'] }));
    const decided = await pdkit('pr', 'decisions', '90001', '--values', values);
    assert.equal(decided.code, 0, decided.stderr);
    assert.equal((await readState(ISSUE, { home })).state, 'review-in-progress');

    await writeFiles(repo, { 'fix.ts': 'export const fixed = 2;\n' });
    await git(['add', 'fix.ts'], repo);
    await git(['commit', '--amend', '--no-edit'], repo);
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });

    const result = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--pr', '90001');

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /issue 4242: review-in-progress -> preflight-green\n/);
    assert.match(result.stdout, /issue 4242: preflight-green -> pr-open\n/);
    assert.equal(await remoteHead(), await head());
    assert.equal((await readState(ISSUE, { home })).state, 'pr-open');
  });

  // `pdkit next` compares each open pull request's local branch with the head
  // prs.json last recorded for it, and only `pdkit pr refresh` recorded one:
  // after /pd:pr-sync's push the record still held the head the push replaced,
  // and the line named /pd:pr-sync for a branch that waited on nothing. The
  // push is a run whose answer publish has, so it keeps it.
  test('each push is kept as where the pull request stands, and pdkit next follows it', POSIX, async () => {
    await stubGh('ok');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
    assert.equal((await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body())).code, 0);

    const opened = await head();
    const record = () => pr.read(ISSUE, { home }).then((book) => book?.prs[0]);
    assert.equal((await record())?.pushed?.head, opened);
    assert.equal((await pdkit('next', String(ISSUE))).stdout, '/pd:pr-status\n');

    // A rebase, as /pd:resume leaves it: the branch waits for its push.
    await writeFiles(repo, { 'fix.ts': 'export const fixed = 2;\n' });
    await git(['add', 'fix.ts'], repo);
    await git(['commit', '--amend', '--no-edit'], repo);
    const rebased = await head();
    const waiting = await pdkit('next', String(ISSUE));
    assert.match(
      waiting.stdout,
      new RegExp(`^/pd:pr-sync 90001 — ${BRANCH} no longer stands where #90001 does: ${rebased.slice(0, 8)} here, ${opened.slice(0, 8)} on the pull request as pushed \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d\\n$`),
    );

    await preflightGreen(ISSUE, { home, head: rebased, branch: BRANCH });
    const pushed = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--pr', '90001');
    assert.equal(pushed.code, 0, pushed.stderr);
    assert.equal(pushed.stderr, '');
    assert.equal((await record())?.pushed?.head, rebased);
    assert.equal((await pdkit('next', String(ISSUE))).stdout, '/pd:pr-status\n');
  });

  /** Open #90001 from the branch as it stands, and return the commit pushed. */
  async function opened() {
    await stubGh('ok');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
    const result = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body());
    assert.equal(result.code, 0, result.stderr);
    return head();
  }

  /** A review fix committed on top of what was pushed, and preflight green on it. */
  async function roundOnTop() {
    await writeFiles(repo, { 'fix.ts': 'export const fixed = 2;\n' });
    await commitAll(repo, 'fix(main): the review fix');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
  }

  /** The same commit amended, as a round may leave it, and preflight green on it. */
  async function roundAmended(value = 2) {
    await writeFiles(repo, { 'fix.ts': `export const fixed = ${value};\n` });
    await git(['add', 'fix.ts'], repo);
    await git(['commit', '--amend', '--no-edit'], repo);
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
  }

  const publishPr = () => pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--pr', '90001');

  /**
   * Put a git on PATH that writes each command line it is given to a log, then
   * runs the real one, and return the log's path.
   *
   * @returns {Promise<string>}
   */
  async function loggingGit() {
    const log = join(stubs, 'git.log');
    const real = (await exec('sh', ['-c', 'command -v git'], { encoding: 'utf8' })).stdout.trim();
    await writeFile(join(stubs, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`);
    await chmod(join(stubs, 'git'), 0o755);
    return log;
  }

  const pushesIn = async (log) => (await readFile(log, 'utf8')).split('\n').filter((line) => line.startsWith('push'));

  /** The tags the fork holds. */
  const forkTags = async () => (await git(['for-each-ref', '--format=%(refname)', 'refs/tags'], remote)).trim();

  // The gate refuses a push that sends tags, `push.followTags` in the
  // configuration among them, and pdkit pushes outside the hook: with
  // push.followTags set where the person keeps their configuration, the
  // publish sent the annotated tags its commits reach — upstream's releases,
  // on a fork that lacks them — on a token that is consent for the branch.
  test('push.followTags in the configuration sends no tag with the branch it opens', POSIX, async () => {
    await git(['config', 'push.followTags', 'true'], repo);
    await git(['tag', '-a', 'v9.9.9', '-m', 'a release the commits reach'], repo);
    await stubGh('ok');
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });
    const log = await loggingGit();

    const result = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--title', 't', '--body', body());

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await pushesIn(log), [`push --no-follow-tags origin ${BRANCH}`]);
    assert.equal(await remoteHead(), await head());
    assert.equal(await forkTags(), '', 'no tag reached the fork');
  });

  test('push.followTags in the configuration sends no tag with the branch --pr updates', POSIX, async () => {
    const first = await opened();
    await git(['config', 'push.followTags', 'true'], repo);
    await roundAmended();
    await git(['tag', '-a', 'v9.9.9', '-m', 'a release the commits reach'], repo);
    const log = await loggingGit();

    const result = await publishPr();

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await pushesIn(log), [`push --no-follow-tags --force-with-lease=refs/heads/${BRANCH}:${first} origin ${BRANCH}`]);
    assert.equal(await remoteHead(), await head());
    assert.equal(await forkTags(), '', 'no tag reached the fork');
  });

  // The defect: the push leased on the remote-tracking ref, and `pr diff` had
  // just fetched the branch, moving that ref onto the commit somebody else
  // pushed. The lease held, the push replaced their commit, and `pr diff` had
  // called the change a rewrite.
  test('--pr: a commit somebody else pushed since is listed by pr diff, and the push is refused before any token', POSIX, async () => {
    await opened();
    const theirs = await pushAsSomebodyElse({ 'fix.spec.ts': 'test();\n' }, 'test(main): the case the reviewer asked for');
    await roundOnTop();

    const diff = await pdkit('pr', 'diff', '90001', '--stat');
    assert.equal(diff.code, 0, diff.stderr);
    assert.match(diff.stdout, /last push : [0-9a-f]{11}, by pdkit publish \d{4}-\d\d-\d\d \d\d:\d\d — somebody pushed since\n/);
    assert.match(diff.stdout, new RegExp(`\\n    ${theirs.slice(0, 11)}  test\\(main\\): the case the reviewer asked for — maintainer1\\n`));
    assert.match(diff.stdout, /pushed since, and not in the local branch — pdkit publish --pr refuses the push, which would drop it:\n/);
    assert.doesNotMatch(diff.stdout, /a rewrite/);

    const before = await token();
    const result = await publishPr();

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Nothing was pushed, no token was issued, and the issue has not moved/);
    assert.match(result.stderr, new RegExp(`\\n    ${theirs.slice(0, 11)}  test\\(main\\): the case the reviewer asked for — maintainer1\\n`));
    assert.match(result.stderr, new RegExp(`\\n    git fetch origin ${BRANCH}\\n`));
    assert.match(result.stderr, new RegExp(`\\n    git rebase ${theirs}\\n`));
    assert.match(result.stderr, new RegExp(`\\n    git merge ${theirs}\\n`));
    assert.deepEqual(await token(), before, 'no token was issued');
    assert.equal(await remoteHead(), theirs, 'nothing was pushed');
    assert.equal((await readState(ISSUE, { home })).state, 'pr-open');
  });

  test('--pr: once their commits are rebased in, the push goes through and keeps them', POSIX, async () => {
    await opened();
    const theirs = await pushAsSomebodyElse({ 'fix.spec.ts': 'test();\n' }, 'test(main): the case the reviewer asked for');
    await roundOnTop();
    assert.equal((await publishPr()).code, 1);

    await git(['fetch', '-q', 'origin', BRANCH], repo);
    await git(['rebase', '-q', theirs], repo);
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });

    const result = await publishPr();

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`leased on ${theirs.slice(0, 11)}, the head on origin: 1 commit was pushed since the last push, and the branch has it\\n`));
    assert.equal(await remoteHead(), await head());
    assert.ok(await forkHas(theirs), 'their commit is still on the pull request');
    assert.equal((await pr.read(ISSUE, { home })).prs[0].pushed?.head, await head());
    assert.equal((await readState(ISSUE, { home })).state, 'pr-open');
  });

  // Our own rebase leaves the pull request's head outside the branch's
  // history too, and replacing it is the point of the push.
  test('--pr: after our own rebase, with nobody else pushing, the push goes through', POSIX, async () => {
    const first = await opened();
    await git(['checkout', '-q', 'main'], repo);
    await writeFiles(repo, { 'upstream.ts': 'export const moved = true;\n' });
    await commitAll(repo, 'chore: upstream moved');
    await git(['checkout', '-q', BRANCH], repo);
    await git(['rebase', '-q', 'main'], repo);
    await preflightGreen(ISSUE, { home, head: await head(), branch: BRANCH });

    const result = await publishPr();

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`leased on ${first.slice(0, 11)}, the commit last pushed\\n`));
    assert.equal(await remoteHead(), await head());
  });

  // A bare --force-with-lease leases on the remote-tracking ref; the explicit
  // form leases on the commit named, whatever a fetch did to that ref.
  test('--pr: the lease git is given names the branch\'s ref and the head that was measured', POSIX, async () => {
    const first = await opened();
    await roundAmended();
    const log = await loggingGit();

    const result = await publishPr();

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await pushesIn(log), [`push --no-follow-tags --force-with-lease=refs/heads/${BRANCH}:${first} origin ${BRANCH}`]);
  });

  // A pull request opened before publish kept its pushes, or adopted: nothing
  // says which of its commits are ours. The head the last `pdkit pr refresh`
  // read stands in, and with none, a push that would drop anything waits for
  // one.
  test('--pr with no push on record and no refresh: a push that drops a commit waits for a refresh, then goes through', POSIX, async () => {
    const first = await opened();
    await rewriteRecord(({ pushed, ...record }) => record);
    await roundAmended();

    const before = await token();
    const refused = await publishPr();

    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /no push by pdkit publish and no pdkit pr refresh/);
    assert.match(refused.stderr, new RegExp(`\\n    ${first.slice(0, 11)}  fix\\(main\\): the thing — Fixture\\n`));
    assert.match(refused.stderr, /pdkit pr refresh 90001/);
    assert.deepEqual(await token(), before, 'no token was issued');
    assert.equal(await remoteHead(), first, 'nothing was pushed');

    // What `pdkit pr refresh` records: the head GitHub reports, read now.
    const at = new Date().toISOString();
    await rewriteRecord((record) => ({ ...record, refreshedAt: at, ci: { ...record.ci, head: first, checkedAt: at } }));

    // What the refresh read is taken as ours, and pr diff says so, with whose
    // each commit the push drops on that account is: nothing else tells.
    const diff = await pdkit('pr', 'diff', '90001', '--stat');
    assert.equal(diff.code, 0, diff.stderr);
    assert.match(diff.stdout, /on record : the same commit, as pdkit pr refresh read it \d{4}-\d\d-\d\d \d\d:\d\d; no push by pdkit publish is on record\n/);
    assert.match(diff.stdout, new RegExp(`taken as ours because pdkit pr refresh read it, .*:\\n    ${first.slice(0, 11)}  fix\\(main\\): the thing — Fixture\\n`));

    const result = await publishPr();

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`leased on ${first.slice(0, 11)}, the head on origin; no push by pdkit publish is on record, so it was measured from the head pdkit pr refresh read`));
    assert.equal(await remoteHead(), await head());
  });

  test('--pr with no push on record: a commit pushed after the refresh it stands on is refused all the same', POSIX, async () => {
    const first = await opened();
    const at = new Date().toISOString();
    await rewriteRecord(({ pushed, ...record }) => ({ ...record, refreshedAt: at, ci: { ...record.ci, head: first, checkedAt: at } }));
    const theirs = await pushAsSomebodyElse({ 'fix.spec.ts': 'test();\n' }, 'test(main): the case the reviewer asked for');
    await roundAmended();

    const result = await publishPr();

    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(`\\n    ${theirs.slice(0, 11)}  test\\(main\\): the case the reviewer asked for — maintainer1\\n`));
    assert.doesNotMatch(result.stderr, new RegExp(`\\n    ${first.slice(0, 11)}  `), 'what the refresh read stands in for ours');
    assert.equal(await remoteHead(), theirs);
  });

  test('--pr with nothing on record: a branch that holds the head drops nothing, and goes through', POSIX, async () => {
    const first = await opened();
    await rewriteRecord(({ pushed, ...record }) => record);
    await roundOnTop();

    const result = await publishPr();

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`leased on ${first.slice(0, 11)}, the head on origin: the branch holds it, so the push drops nothing\\n`));
    assert.equal(await remoteHead(), await head());
  });

  test('--pr refuses a pull request that is not this branch\'s', POSIX, async () => {
    const result = await pdkit('publish', '--issue', String(ISSUE), '--branch', BRANCH, '--pr', '1');
    assert.equal(result.code, 1);
    assert.match(result.stderr, /#1 is not registered under issue 4242/);
  });

  test('no flag that skips, forces or extends anything', () => {
    for (const weakening of ['yes', 'force', 'skip-preflight', 'ttl', 'no-verify', 'confirm']) {
      assert.ok(!COMMAND_FLAGS.publish.includes(weakening), weakening);
    }
  });
});
