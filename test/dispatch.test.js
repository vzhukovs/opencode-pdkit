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

// Tests for lib/hooks/dispatch.js — the whole path, from a hook payload to a
// decision.
//
// rules.test.js already covers which rule a line trips. What is asserted here
// is everything that needs the world: which branch a write lands on, whether a
// token exists for that branch, that allowing spends it, and that a failure
// anywhere in that chain refuses instead of allowing.
//
// The last one is the reason this file exists: a crash inside the gate must
// read as "no". lib/cli.js refuses a pre-bash handler that throws as well
// (FAIL_CLOSED), but without the gate's reason and without a journal entry;
// the refusal asserted here is the gate's own.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { handle } from '../lib/hooks/dispatch.js';
import * as journal from '../lib/journal.js';
import * as gate from '../lib/gate.js';
import { transition } from '../lib/state.js';
import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed } from './helpers/audit-review.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { validationFinished } from './helpers/validation-record.js';

const run = promisify(execFile);

const BRANCH = 'DESKTOP-2001/fix-the-thing';

let home;
let repo;
let previousHome;

/** A PreToolUse payload for a Bash call. */
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command }, cwd: repo });

/** Walk an issue to the only state a token is issued from. */
async function readyIssue(issue) {
  // The move to preflight-green is earned from what preflight wrote, so a
  // fixture standing there has to have produced it like anything else.
  await preflightGreen(issue, { home });
  await approvablePlan(issue, { home });
  await auditReviewed(issue, { home });
  await validationFinished(issue, { home });

  for (const to of [
    'triaged',
    'planned',
    'plan-approved',
    'implemented',
    'validated',
    'audited',
    'sliced',
    'slices-approved',
    'preflight-green',
  ]) {
    const result = await transition(issue, to, { home });
    assert.ok(result.ok, `could not reach ${to}: ${result.error}`);
  }
}

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-home-'));
  repo = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-repo-'));

  // dispatch resolves $PDKIT_HOME the same way every other entry point does;
  // pointing the variable at a temporary directory exercises that path rather
  // than working around it.
  previousHome = process.env.PDKIT_HOME;
  process.env.PDKIT_HOME = home;

  await run('git', ['init', '-q', '-b', BRANCH], { cwd: repo });
  // The gate guards podman-desktop and only podman-desktop (scope.js), so the
  // fixture has to be one.
  await run('git', ['remote', 'add', 'upstream', 'https://github.com/podman-desktop/podman-desktop.git'], { cwd: repo });

  await readyIssue(2001);
});

beforeEach(async () => {
  await gate.revokeAll({ home });
});

after(async () => {
  if (previousHome === undefined) delete process.env.PDKIT_HOME;
  else process.env.PDKIT_HOME = previousHome;

  await rm(home, { recursive: true, force: true });
  await rm(repo, { recursive: true, force: true });
});

describe('what is not ours', () => {
  test('a call that is not Bash passes through', async () => {
    const decision = await handle({ tool_name: 'Read', tool_input: { file_path: '/x' } });
    assert.equal(decision.block, false);
  });

  test('an empty or missing command passes through', async () => {
    assert.equal((await handle(null)).block, false);
    assert.equal((await handle({ tool_name: 'Bash', tool_input: {} })).block, false);
    assert.equal((await handle(bash('   '))).block, false);
  });

  test('ordinary work passes through', async () => {
    for (const line of ['git status', 'pnpm test:unit', 'gh pr view 12', 'git commit -m x']) {
      assert.equal((await handle(bash(line))).block, false, `${line} was blocked`);
    }
  });
});

describe('unconditional refusals', () => {
  test('a force push is refused even with a valid token', async () => {
    const issued = await gate.open({ issue: 2001, branch: BRANCH, home });
    assert.equal(issued.ok, true);

    const decision = await handle(bash(`git push --force origin ${BRANCH}`));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'force-push-without-lease');

    // And the token it did not use is still there.
    assert.equal((await gate.verify({ branch: BRANCH, home })).valid, true);
  });

  test('a refusal says what to do instead and quotes the command', async () => {
    const decision = await handle(bash('git add -A'));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /List the paths explicitly/);
    assert.match(decision.reason, /command: git add -A/);
  });
});

// The weakness `pdkit publish --pr` was fixed for, typed by hand: a bare lease
// reads the remote-tracking ref, a fetch moves that ref onto whatever somebody
// else pushed, and the push drops it. A token was all the gate asked of it.
describe('a forced push', () => {
  const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const pushLeft = async () => (await gate.verify({ branch: BRANCH, use: 'push', home })).valid;

  test('a lease that names no commit is refused with a token, which stays unspent', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });

    for (const line of [`git push --force-with-lease origin ${BRANCH}`, `git push --force-with-lease=refs/heads/${BRANCH} origin ${BRANCH}`]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, 'lease-without-commit', line);
      assert.match(decision.reason, /--force-with-lease=refs\/heads\/<branch>:<commit>/);
    }
    assert.equal(await pushLeft(), true, 'the token is not spent on a refusal');
  });

  test('the explicit lease is allowed with a token, and spends its push', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });

    const decision = await handle(bash(`git push --force-with-lease=refs/heads/${BRANCH}:${SHA} origin ${BRANCH}`));
    assert.equal(decision.block, false, decision.reason);
    assert.match(decision.message, /spent/);
    assert.equal(await pushLeft(), false);
  });

  test('and is refused without one, as any push', async () => {
    const decision = await handle(bash(`git push --force-with-lease=refs/heads/${BRANCH}:${SHA} origin ${BRANCH}`));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'push');
    assert.match(decision.reason, /no consent token for push/);
  });

  // The hand path skills/pr/stopped.md gives for a branch that moved after a
  // push whose pull request never opened: `pdkit gate open`, this push, then
  // `pdkit pr create` on the same token. The push spends the token's push
  // alone, so the pull request's half is left for pr create. On that token a
  // bare lease and a + refspec are refused still, and spend nothing.
  test("the hand path's push, on its token: the push spent and the pull request's half left; a bare lease and a + refspec still refused", async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    for (const [line, rule] of [
      [`git push --force-with-lease origin ${BRANCH}`, 'lease-without-commit'],
      [`git push --force-with-lease=refs/heads/${BRANCH}:${SHA} origin +${BRANCH}`, 'forced-refspec'],
    ]) {
      const refused = await handle(bash(line));
      assert.equal(refused.block, true, line);
      assert.equal(refused.rule, rule, line);
    }
    assert.equal(await pushLeft(), true, 'the refusals spent nothing');

    const decision = await handle(bash(`git push --force-with-lease=refs/heads/${BRANCH}:${SHA} origin ${BRANCH}`));
    assert.equal(decision.block, false, decision.reason);
    assert.equal(await pushLeft(), false);
    assert.equal((await gate.verify({ branch: BRANCH, use: 'pr', home })).valid, true, 'pdkit pr create opens the pull request on the half left');
  });

  // The token is checked on the branch a refspec lands on, so +HEAD:<branch>
  // and :<branch> answered to the token of the branch they replace or delete.
  test('a + refspec, a deletion and a mirror are refused with a token', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });

    for (const [line, rule] of [
      [`git push origin +HEAD:${BRANCH}`, 'forced-refspec'],
      [`git push origin +${BRANCH}`, 'forced-refspec'],
      [`git push --force-with-lease=refs/heads/${BRANCH}:${SHA} origin +${BRANCH}`, 'forced-refspec'],
      [`git -c remote.origin.push=+HEAD:refs/heads/${BRANCH} push origin`, 'forced-refspec'],
      [`git push origin :${BRANCH}`, 'push-deletes'],
      [`git push origin --delete ${BRANCH}`, 'push-deletes'],
      ['git push --mirror origin', 'mirror-push'],
    ]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, rule, line);
    }
    assert.equal(await pushLeft(), true, 'the token is not spent on a refusal');
  });
});

describe('the gate', () => {
  test('a push without a token is refused', async () => {
    const decision = await handle(bash('git push'));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'push');
    assert.match(decision.reason, /no consent token/);
  });

  test('a push with a token is allowed and spends it', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });

    const first = await handle(bash('git push'));
    assert.equal(first.block, false);
    assert.match(first.message, /spent/);

    // One token, one push. The second attempt is a new decision, and it stays
    // one now that the token has a second use: what the push spent is the push.
    const second = await handle(bash('git push'));
    assert.equal(second.block, true);
    assert.match(second.reason, /already pushed/);
    assert.match(second.reason, /second push is a second publication/);
  });

  // The half of the token the push does not spend, and the reason it exists.
  // `/pd:pr` documents `gate open`, then `git push`, then `pdkit pr create` —
  // and until the uses were separated, the push spent the token and the third
  // command was refused by it. The documented sequence could not work, and it
  // failed at the worst moment: the branch was already public, so the refusal
  // left a pushed branch with no pull request to explain it.
  test('the pull request the push exists for is covered by the same consent', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });

    const pushed = await handle(bash('git push'));
    assert.equal(pushed.block, false);

    // What `gh pr create` asks, through gh.createPullRequest.
    const forPr = await gate.verify({ branch: BRANCH, use: 'pr', home });
    assert.equal(forPr.valid, true, forPr.reason);

    // And it is still single-use: spending it leaves nothing behind.
    assert.equal((await gate.close(BRANCH, { home, use: 'pr' })).ok, true);
    assert.equal((await gate.verify({ branch: BRANCH, use: 'pr', home })).valid, false);
    assert.equal((await gate.verify({ branch: BRANCH, home })).valid, false, 'a token with both uses gone is gone');
  });

  test('an expired token does not allow', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, ttlMs: -1, home });

    const decision = await handle(bash('git push'));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /expired/);
  });

  // The reason targetBranch prefers the explicit form: consent for the feature
  // branch must not open a push to main from that same branch.
  test('a token does not cover a push to a different branch', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });

    const decision = await handle(bash('git push origin main'));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /no consent token for push main/);
  });

  test('the refspec is read through HEAD: and through -u', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    assert.equal((await handle(bash(`git push origin HEAD:${BRANCH}`))).block, false);

    await gate.open({ issue: 2001, branch: BRANCH, home });
    assert.equal((await handle(bash(`git push -u origin ${BRANCH}`))).block, false);
  });

  test('gh pr create is gated on its head branch', async () => {
    const decision = await handle(bash('gh pr create --base main --head DESKTOP-2001/other --title x'));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /no consent token for push DESKTOP-2001\/other/);

    await gate.open({ issue: 2001, branch: BRANCH, home });
    assert.equal((await handle(bash(`gh pr create --base main --head ${BRANCH} --title x`))).block, false);
  });

  // A wrapper program must not become a way past the gate.
  test('a wrapped push is gated exactly like a bare one', async () => {
    assert.equal((await handle(bash('nohup git push'))).block, true);

    await gate.open({ issue: 2001, branch: BRANCH, home });
    assert.equal((await handle(bash('nohup git push'))).block, false);
  });

  test('a chained push is gated', async () => {
    const decision = await handle(bash('pnpm test:unit && git push'));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'push');
  });
});

// Each of these ran with no rule matching: what a shell's -c string, eval, a
// wrapper or a keyword runs, and a push whose branch the shell fills in.
describe('a command another program runs, and words the shell fills in', () => {
  const pushLeft = async () => (await gate.verify({ branch: BRANCH, use: 'push', home })).valid;

  test('a push inside a shell, eval or a wrapper is held to the token like one written out', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    for (const [line, rule] of [
      ['bash -c "git push --force origin main"', 'force-push-without-lease'],
      [`eval git push --force origin ${BRANCH}`, 'force-push-without-lease'],
      [`timeout 60 git push origin +${BRANCH}`, 'forced-refspec'],
      [`if git push --mirror origin; then :; fi`, 'mirror-push'],
      [`bash -c 'git push origin main'`, 'push'],
    ]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, rule, line);
    }
    assert.equal(await pushLeft(), true, 'the token is not spent on a refusal');

    const allowed = await handle(bash(`bash -c "git push origin ${BRANCH}"`));
    assert.equal(allowed.block, false, allowed.reason);
    assert.equal(await pushLeft(), false);
  });

  test('a push with an argument the shell fills in is refused with a token, which stays unspent', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    for (const line of ['git push -u origin "$(git branch --show-current)"', 'git push origin "$B"', 'echo main | xargs git push origin', 'git $(echo push) origin main']) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.ok(['push-filled', 'config-unread'].includes(decision.rule), `${line}: ${decision.rule}`);
    }
    assert.equal(await pushLeft(), true);
  });

  test('what it runs that the gate cannot read is refused', async () => {
    const decision = await handle(bash("echo 'git push origin main' | bash"));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'command-unread');
    assert.match(decision.reason, /reads the commands it runs from a pipe/);
  });

  test('ordinary work inside them runs', async () => {
    for (const line of ['bash -c "npm test"', 'timeout 60 npm test', 'if git diff --quiet; then echo same; fi', "bash <<'EOF'\npnpm test:unit\nEOF"]) {
      assert.equal((await handle(bash(line))).block, false, line);
    }
  });
});

// git runs commands of its own, and each of these pushed with no rule
// matching: an --exec of a rebase, a bisect's run, a submodule's foreach, a
// pager and an editor given on the line. A push git runs is refused with the
// token open, and the token stays unspent.
describe('a command git runs', () => {
  const pushLeft = async () => (await gate.verify({ branch: BRANCH, use: 'push', home })).valid;

  test('a push inside one is refused, a token or not', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    for (const [line, rule] of [
      [`git rebase --exec "git push --force origin ${BRANCH}" main`, 'force-push-without-lease'],
      [`git rebase -x "git push origin ${BRANCH}" main`, 'git-runs-push'],
      [`git submodule foreach "git push --force origin ${BRANCH}"`, 'force-push-without-lease'],
      [`git bisect run git push --force origin ${BRANCH}`, 'force-push-without-lease'],
      [`git bisect run git push origin ${BRANCH}`, 'git-runs-push'],
      [`git -c core.pager="git push --force origin ${BRANCH}" log`, 'force-push-without-lease'],
      [`git -c core.pager="git push origin ${BRANCH}" log`, 'git-runs-push'],
      [`GIT_EDITOR="git push origin ${BRANCH}" git commit`, 'git-runs-push'],
      [`git -c 'credential.helper=!git push origin ${BRANCH}' fetch`, 'git-runs-push'],
      [`git difftool -y -x "gh pr create --head ${BRANCH}"`, 'git-runs-gh-write'],
    ]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, rule, line);
    }
    assert.equal(await pushLeft(), true, 'the token is not spent on a refusal');
  });

  test('the refusal says what ran it, and how', async () => {
    const decision = await handle(bash(`git rebase --exec "git push origin ${BRANCH}" main`));
    assert.match(decision.reason, /once for each commit it replays, with HEAD detached/);
    assert.match(decision.reason, new RegExp(`through: git rebase --exec: git push origin ${BRANCH}`));
  });

  test('the repository’s hooks set aside on the line are refused', async () => {
    const decision = await handle(bash('git -c core.hooksPath=/dev/null commit -m x'));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'hooks-path');
  });

  test('ordinary work git runs goes through', async () => {
    for (const line of [
      'git rebase --exec "npm test" main',
      'git -c core.pager=less log',
      'GIT_EDITOR=true git rebase --continue',
      "GIT_SEQUENCE_EDITOR=: git rebase --autosquash main",
      'git submodule foreach "git status"',
      'git bisect run npm test',
      'git difftool -y -x meld',
    ]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, false, `${line}: ${decision.reason}`);
    }
  });
});

// The gate checked the first gated command of a line, and the first refspec
// of a push: with the token for one branch, `git push origin <b> && git push
// origin main` and `git push origin <b> main` both pushed main. Every write a
// line makes is checked now, and every ref a push sends, before any token is
// spent.
describe('every write in the line, and every ref a push sends', () => {
  const pushLeft = async () => (await gate.verify({ branch: BRANCH, use: 'push', home })).valid;
  const tokenLeft = async () => (await gate.verify({ branch: BRANCH, home })).valid;

  test('two pushes in one line: each is checked, and the one no token covers is named', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    const decision = await handle(bash(`git push origin ${BRANCH} && git push origin main`));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'push');
    assert.match(decision.reason, /\n {2}no consent token for push main\n {2}command: git push origin main$/);
    assert.equal(await pushLeft(), true, 'nothing is spent when the line is refused');
  });

  test('the same branch pushed twice in a line: a token covers one push', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    const decision = await handle(bash(`git push origin ${BRANCH}; git push fork ${BRANCH}`));
    assert.equal(decision.block, true);
    assert.match(decision.reason, new RegExp(`${BRANCH.replace('/', '\\/')} is pushed by 2 commands of this line, and a token covers one push`));
    assert.equal(await pushLeft(), true);
  });

  test('a push of several refs: each must be covered', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    for (const line of [`git push origin ${BRANCH} main`, `git push origin ${BRANCH} HEAD:main`, `git push origin HEAD:refs/heads/main ${BRANCH}`]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.match(decision.reason, /no consent token for push main/, line);
    }
    assert.equal(await pushLeft(), true);
  });

  test('a push of every branch, of the matching ones or of a pattern is refused, naming it', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    for (const line of ['git push --all origin', 'git push --branches origin', 'git push origin :', "git push origin 'refs/heads/*:refs/heads/*'"]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.match(decision.reason, /every/, line);
    }
    assert.equal(await pushLeft(), true);
  });

  test('HEAD is the branch it is on; a redirection and a comment are no refs', async () => {
    for (const line of [`git push -u origin HEAD`, `git push origin ${BRANCH} 2>&1 | tail -3`, `git push origin ${BRANCH} # the first slice`, `git push -o ci.skip origin ${BRANCH}`]) {
      await gate.open({ issue: 2001, branch: BRANCH, home });
      const decision = await handle(bash(line));
      assert.equal(decision.block, false, `${line}: ${decision.reason}`);
      assert.equal(await pushLeft(), false, line);
    }
  });

  // One consent, two writes: in one line as in two.
  test('a push and the pull request it opens, in one line, on one token', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    const decision = await handle(bash(`git push -u origin ${BRANCH} && gh pr create --base main --head ${BRANCH} --title t`));
    assert.equal(decision.block, false, decision.reason);
    assert.equal(await tokenLeft(), false, 'both halves are spent');
  });

  test('the pull request before its push is refused: opening it spends the token whole', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    const decision = await handle(bash(`gh pr create --base main --head ${BRANCH} --title t && git push origin ${BRANCH}`));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /opened before it is pushed/);
    assert.equal(await tokenLeft(), true);
  });

  // gh pr create spent the push's half: after a push by hand, the pull
  // request the same consent covers was refused, "already pushed".
  test('gh pr create spends the pull request’s half, after the push spent its own', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    assert.equal((await handle(bash(`git push origin ${BRANCH}`))).block, false);
    const opened = await handle(bash(`gh pr create --base main --head ${BRANCH} --title t`));
    assert.equal(opened.block, false, opened.reason);
    assert.equal(await tokenLeft(), false);
  });

  test('a reply to each of two pull requests needs the token of each', async () => {
    await readyIssue(2004);
    await transition(2004, 'pr-open', { home });
    await gate.open({ issue: 2004, pr: 17577, kind: 'reply', home });
    const decision = await handle(bash('gh pr comment 17577 --body a && gh pr comment 17578 --body b'));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /no consent token for reply #17578\n {2}command: gh pr comment 17578 --body b$/);
  });

  test('tags do not ride along on a token, on the line or from the configuration', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    for (const line of [`git push --tags origin ${BRANCH}`, `git push --follow-tags origin ${BRANCH}`]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, 'push-tags', line);
    }

    const following = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-tags-'));
    try {
      await run('git', ['init', '-q', '-b', BRANCH], { cwd: following });
      await run('git', ['remote', 'add', 'upstream', 'https://github.com/podman-desktop/podman-desktop.git'], { cwd: following });
      await run('git', ['config', 'push.followTags', 'true'], { cwd: following });
      const inThere = (command) => handle({ tool_name: 'Bash', tool_input: { command }, cwd: following });

      const refused = await inThere(`git push upstream ${BRANCH}`);
      assert.equal(refused.block, true);
      assert.equal(refused.rule, 'push-tags');
      assert.match(refused.reason, /push\.followTags is true in the configuration git reads here/);
      assert.equal(await pushLeft(), true);

      const alone = await inThere(`git push --no-follow-tags upstream ${BRANCH}`);
      assert.equal(alone.block, false, alone.reason);
    } finally {
      await rm(following, { recursive: true, force: true });
    }
  });
});

describe('failing closed', () => {
  test('a push outside a repository is refused, not allowed', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-nogit-'));
    try {
      const decision = await handle({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: outside });
      assert.equal(decision.block, true);
      assert.match(decision.reason, /no branch to check/);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  // A valid token exists, the rule matched, and then something breaks. That
  // must read as "no", and as the gate's no rather than a handler that failed.
  // The token file is made read-only so spending it throws — a real failure
  // inside the gate rather than a simulated one.
  test('a failure while spending the token refuses', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    const file = join(home, 'gates', `${encodeURIComponent(`push:${BRANCH}`)}.json`);

    await chmod(file, 0o400);
    try {
      const decision = await handle(bash('git push'));
      assert.equal(decision.block, true);
      assert.match(decision.reason, /could not be checked/);
    } finally {
      await chmod(file, 0o600);
    }
  });
});

describe('writes that belong to a pull request rather than a branch', () => {
  before(async () => {
    await readyIssue(2002);
    await transition(2002, 'pr-open', { home });
  });

  // The hole this closes. Before the token had a kind, every write with no
  // branch of its own fell back to the current branch — so a token issued to
  // push slice #1 authorized replying in a review, commenting on the issue,
  // and any gh api mutation, all without anyone confirming those.
  test('a push token does not authorize a review write', async () => {
    await readyIssue(2003);
    await gate.open({ issue: 2003, branch: BRANCH, kind: 'push', home });

    const decision = await handle(bash('gh pr review 17577 --approve'));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /no consent token for reply #17577/);
  });

  test('a reply token for that pull request lets it through', async () => {
    await gate.open({ issue: 2002, pr: 17577, kind: 'reply', home });

    const decision = await handle(bash('gh pr comment 17577 --body "fixed"'));
    assert.equal(decision.block, false, decision.reason);
  });

  test('and does not cover another pull request', async () => {
    await gate.open({ issue: 2002, pr: 17577, kind: 'reply', home });

    const decision = await handle(bash('gh pr comment 17578 --body "fixed"'));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /no consent token for reply #17578/);
  });

  // The batch is the unit of consent, so the token survives the first reply.
  test('the token is not spent on the first write', async () => {
    await gate.open({ issue: 2002, pr: 17577, kind: 'reply', home });

    assert.equal((await handle(bash('gh pr comment 17577 --body a'))).block, false);
    assert.equal((await handle(bash('gh pr comment 17577 --body b'))).block, false);
  });

  // A raw GraphQL mutation carries a thread id and no pull request number, so
  // there is nothing to check a token against. Refused with the command that
  // does work, rather than matched against whatever token is lying around.
  test('a mutation that names no pull request is refused with a remedy', async () => {
    await gate.open({ issue: 2002, pr: 17577, kind: 'reply', home });

    const decision = await handle(bash('gh api graphql -f query="mutation { resolveReviewThread(input: {threadId: \\"x\\"}) { thread { id } } }"'));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /does not name a pull request/);
    assert.match(decision.reason, /pdkit pr reply --pr/);
  });

  // A merge writes upstream's base branch, a close that deletes writes the
  // fork's: the reply token for the pull request answered for both.
  test('a write to a branch through gh is refused whatever token exists', async () => {
    await gate.open({ issue: 2002, pr: 17577, kind: 'reply', home });
    for (const [line, rule] of [
      ['gh pr merge 17577 --squash', 'gh-pr-branch'],
      ['gh pr close 17577 --delete-branch', 'gh-pr-branch'],
      ['gh pr update-branch 17577 --rebase', 'gh-pr-branch'],
      ['gh repo sync --force', 'gh-repo-sync'],
      ['gh repo sync someone/podman-desktop', 'gh-repo-sync'],
    ]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, rule, line);
    }
    assert.equal((await handle(bash('gh repo sync'))).block, false);
  });

  test('commenting on an upstream issue is refused whatever token exists', async () => {
    await gate.open({ issue: 2002, pr: 17577, kind: 'reply', home });

    const decision = await handle(bash('gh issue comment 17221 --body "any update?"'));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /human action/);
  });
});

// Until 2026-08-02, in the Claude Code version, a refusal left no trace
// anywhere. That made the two failures section 13 cares about
// indistinguishable after the fact: a gate that fired, and a gate that was
// never wired to fire. An empty journal meant both.
describe('a refusal is written down', () => {
  test('a blocked push reaches the journal, with the rule and the command', async () => {
    const before = (await journal.read({ event: 'denied' }, { home })).length;

    const decision = await handle(bash('git push origin main'));
    assert.equal(decision.block, true);

    const entries = await journal.read({ event: 'denied' }, { home });
    assert.equal(entries.length, before + 1);
    assert.match(entries.at(-1).detail, /^push: git push origin main/);
  });

  // Every Bash call goes through this handler. An entry per `ls` would bury the
  // few that matter under a session of noise.
  test('an allowed command writes nothing', async () => {
    const before = (await journal.read({ event: 'denied' }, { home })).length;

    assert.equal((await handle(bash('git status'))).block, false);
    assert.equal((await handle(bash('pnpm test:unit'))).block, false);

    assert.equal((await journal.read({ event: 'denied' }, { home })).length, before);
  });
});

// Bash hooks are global, so the gate used to refuse `git push` in every
// repository on the machine. It now stands aside where it can PROVE the command
// acts outside podman-desktop, and only there: each refusal below is a way the
// working directory would have lied about where the command lands.
describe('outside podman-desktop', () => {
  let other;
  let fork;

  before(async () => {
    other = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-other-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: other });
    await run('git', ['remote', 'add', 'origin', 'git@github.com:someone/podman-desktop-kit.git'], { cwd: other });

    // A clone of the fork before `pdkit init`: no upstream remote, and
    // repo.fork still empty. Its name is the only thing that says what it is.
    fork = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-fork-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: fork });
    await run('git', ['remote', 'add', 'origin', 'git@github.com:someone/podman-desktop.git'], { cwd: fork });
  });

  after(async () => {
    await rm(other, { recursive: true, force: true });
    await rm(fork, { recursive: true, force: true });
  });

  const elsewhere = (command, cwd = other) => handle({ tool_name: 'Bash', tool_input: { command }, cwd });

  test('a push in another repository runs, and says why', async () => {
    const decision = await elsewhere('git push origin main');
    assert.equal(decision.block, false);
    assert.match(decision.message, /guards podman-desktop.*someone\/podman-desktop-kit/);
  });

  test('it is written down, so standing aside is not the same trace as never running', async () => {
    await elsewhere('git push origin main');
    const entries = await journal.read({ event: 'allowed-outside' }, { home });
    assert.ok(entries.some((entry) => entry.detail.startsWith('push: ')));
  });

  test('a write to a pull request of another repository runs', async () => {
    assert.equal((await elsewhere('gh pr comment 3 --body x')).block, false);
  });

  // Deny rules are podman-desktop's house rules — Husky, explicit staging, a
  // tracker no state may write to — and held everywhere they blocked ordinary
  // git work in a person's own projects.
  test('deny rules stand aside in another repository', async () => {
    for (const line of [
      'git push --force origin main',
      'git push --force-with-lease origin main',
      'git push origin +main',
      'git push origin :old',
      'git push --mirror origin',
      'git commit --no-verify -m x',
      'git add -A',
      'git rebase -i main',
      'gh issue comment 1 -b x',
      'git push origin main && gh issue comment 1 -b x',
    ]) {
      const decision = await elsewhere(line);
      assert.equal(decision.block, false, `${line} was blocked`);
      assert.match(decision.message, /guards podman-desktop/);
    }
  });

  test('deny rules still hold where podman-desktop is not ruled out', async () => {
    assert.equal((await elsewhere('git add -A', fork)).block, true);
    assert.equal((await elsewhere(`cd ${repo} && git add -A`)).block, true);
    assert.equal((await elsewhere('gh -R podman-desktop/podman-desktop issue comment 1 -b x')).block, true);
  });

  test('a denied command later in the line is not carried by the push in front of it', async () => {
    const decision = await elsewhere('git push origin main && gh issue comment 1 -b x', repo);
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'gh-issue-comment');
  });

  for (const [why, line] of [
    ['moving into it first', () => `cd ${repo} && git push`],
    ['git -C', () => `git -C ${repo} push`],
    ['--git-dir', () => `git --git-dir=${repo}/.git push`],
    ['pushing to its URL', () => 'git push git@github.com:podman-desktop/podman-desktop.git main'],
    ['gh -R', () => 'gh -R podman-desktop/podman-desktop pr create --head x'],
    ['GH_REPO in the line', () => 'GH_REPO=someone/x gh pr create --head x'],
    ['moving into it inside a shell', () => `bash -c 'cd ${repo} && git push'`],
    ['a wrapper that runs the push there', () => `env -C ${repo} git push`],
    ['a package manager run there', () => `pnpm -C ${repo} exec git push`],
    ['moving into it in a command git runs', () => `git rebase --exec 'cd ${repo} && git push' main`],
    ['a submodule’s foreach, which runs in another repository', () => 'git submodule foreach "git push origin main"'],
  ]) {
    test(`the gate still applies when the command reaches podman-desktop by ${why}`, async () => {
      assert.equal((await elsewhere(line())).block, true);
    });
  }

  test('a fork clone is recognized by its name before repo.fork is set', async () => {
    assert.equal((await elsewhere('git push origin main', fork)).block, true);
  });

  test('outside a repository the gate still refuses', async () => {
    const nowhere = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-nowhere-'));
    try {
      assert.equal((await elsewhere('git push', nowhere)).block, true);
      assert.equal((await elsewhere('git add -A', nowhere)).block, true);
    } finally {
      await rm(nowhere, { recursive: true, force: true });
    }
  });

  // A push goes where its push URL says, and the scope read the fetch URLs
  // alone: from a repository that fetches from somebody else's project, each
  // of these pushed to podman-desktop, or to the fork, with no token and past
  // every deny rule.
  describe('a push whose URL is podman-desktop where the fetch URL is not', () => {
    const PD = 'https://github.com/podman-desktop/podman-desktop.git';
    const FETCH = 'git@github.com:someone/podman-desktop-kit.git';

    for (const [why, settings, line] of [
      ['remote.<r>.pushurl', [['remote.origin.pushurl', PD]], 'git push origin main'],
      ['url.<base>.pushInsteadOf on the fetch URL', [[`url.${PD}.pushInsteadOf`, FETCH]], 'git push origin main'],
      ['url.<base>.insteadOf on the push URL', [['remote.origin.pushurl', 'https://example.com/mirror.git'], [`url.${PD}.insteadOf`, 'https://example.com/mirror.git']], 'git push origin main'],
      ['url.<base>.insteadOf on the fetch URL', [[`url.${PD}.insteadOf`, FETCH]], 'git push origin main'],
      ['pushInsteadOf on a URL the line names', [[`url.${PD}.pushInsteadOf`, 'https://example.com/elsewhere.git']], 'git push https://example.com/elsewhere.git main'],
      ['insteadOf on a word that names no remote', [[`url.${PD}.insteadOf`, 'pd']], 'git push pd main'],
      ['a push that names no remote, to the one git falls back to', [['remote.origin.pushurl', PD]], 'git push'],
      ['a pushurl to the fork', [['remote.origin.pushurl', 'git@github.com:someone/podman-desktop.git']], 'git push origin main'],
    ]) {
      test(`is gated: ${why}`, async () => {
        const tree = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-pushurl-'));
        try {
          await run('git', ['init', '-q', '-b', 'main'], { cwd: tree });
          await run('git', ['remote', 'add', 'origin', FETCH], { cwd: tree });
          for (const [key, value] of settings) await run('git', ['config', '--add', key, value], { cwd: tree });

          const plain = await elsewhere(line, tree);
          assert.equal(plain.block, true, `${line} ran outside`);
          assert.equal(plain.rule, 'push');
          // Inside, the deny rules hold as well.
          const forced = await elsewhere(line.replace('git push', 'git push --force'), tree);
          assert.equal(forced.block, true);
          assert.equal(forced.rule, 'force-push-without-lease');
        } finally {
          await rm(tree, { recursive: true, force: true });
        }
      });
    }

    test('a push URL elsewhere leaves the gate aside', async () => {
      const tree = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-pushurl-'));
      try {
        await run('git', ['init', '-q', '-b', 'main'], { cwd: tree });
        await run('git', ['remote', 'add', 'origin', FETCH], { cwd: tree });
        await run('git', ['config', 'remote.origin.pushurl', 'https://example.com/mirror.git'], { cwd: tree });
        const decision = await elsewhere('git push --force origin main', tree);
        assert.equal(decision.block, false);
        assert.match(decision.message, /guards podman-desktop/);
      } finally {
        await rm(tree, { recursive: true, force: true });
      }
    });
  });

  // What an alias expands to is where it acts: a line that names nothing
  // can still push to podman-desktop through an alias defined in the
  // repository it runs in.
  test('an alias whose expansion names podman-desktop, or moves into it, is gated', async () => {
    await run('git', ['config', 'alias.up', 'push git@github.com:podman-desktop/podman-desktop.git'], { cwd: other });
    await run('git', ['config', 'alias.there', `!cd ${repo} && git push`], { cwd: other });
    try {
      assert.equal((await elsewhere('git up main')).block, true);
      assert.equal((await elsewhere('git there')).block, true);
    } finally {
      await run('git', ['config', '--unset', 'alias.up'], { cwd: other });
      await run('git', ['config', '--unset', 'alias.there'], { cwd: other });
    }
  });
});

// Until the gate read them, an alias pushed with no rule matching it — `git
// -c alias.p=push p`, one in a configuration file, one in GIT_CONFIG_* on the
// line, a `!` alias — and the repository's configuration could turn a plain
// push, answered by a token, into a forced or mirror one. Each is read now,
// where the command runs, and judged by the same rules.
describe('aliases, and the configuration a push is sent with', () => {
  let configured;
  const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const pushLeft = async () => (await gate.verify({ branch: BRANCH, use: 'push', home })).valid;
  const inClone = (command, cwd) => handle({ tool_name: 'Bash', tool_input: { command }, cwd });

  /** A podman-desktop clone on BRANCH, with this configuration. */
  async function cloneWith(settings) {
    const dir = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-configured-'));
    await run('git', ['init', '-q', '-b', BRANCH], { cwd: dir });
    await run('git', ['remote', 'add', 'upstream', 'https://github.com/podman-desktop/podman-desktop.git'], { cwd: dir });
    for (const [key, value] of Object.entries(settings)) await run('git', ['config', key, value], { cwd: dir });
    return dir;
  }

  before(async () => {
    await run('git', ['config', 'alias.st', 'status'], { cwd: repo });
    await run('git', ['config', 'alias.send', 'push'], { cwd: repo });
  });

  after(async () => {
    await run('git', ['config', '--unset', 'alias.st'], { cwd: repo });
    await run('git', ['config', '--unset', 'alias.send'], { cwd: repo });
    if (configured) await rm(configured, { recursive: true, force: true });
  });

  test('an everyday alias runs, and is written nowhere', async () => {
    const before = (await journal.read({ event: 'denied' }, { home })).length;
    assert.equal((await handle(bash('git st'))).block, false);
    assert.equal((await handle(bash('git st -s && git status'))).block, false);
    assert.equal((await journal.read({ event: 'denied' }, { home })).length, before);
  });

  test('an alias of a push, from -c or the configuration, is a push: refused without a token, saying through what', async () => {
    for (const line of [`git -c alias.p=push p origin ${BRANCH}`, `git send origin ${BRANCH}`, `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p origin ${BRANCH}`]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, 'push', line);
      assert.match(decision.reason, /\n {2}through: git \w+ = push\n/, line);
      assert.match(decision.reason, new RegExp(`\\n {2}command: ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), line);
    }
  });

  test('and allowed with one, which it spends', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    const decision = await handle(bash(`git send origin ${BRANCH}`));
    assert.equal(decision.block, false, decision.reason);
    assert.equal(await pushLeft(), false);
  });

  test('an alias of a forced push is refused with a token, which stays unspent', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    for (const [line, rule] of [
      [`git -c 'alias.pf=push --force' pf origin ${BRANCH}`, 'force-push-without-lease'],
      [`git send origin +HEAD:${BRANCH}`, 'forced-refspec'],
      [`git -c alias.p=send p --force-with-lease origin ${BRANCH}`, 'lease-without-commit'],
      [`git -c 'alias.m=!git push --mirror' m origin`, 'mirror-push'],
      [`git -c 'alias.p=-c remote.origin.mirror=true push' p origin`, 'mirror-push'],
    ]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, rule, line);
    }
    assert.equal(await pushLeft(), true, 'the token is not spent on a refusal');
  });

  // Which branch a body that reads its arguments pushes is the shell's to
  // say, so no token answers for it.
  test('a ! alias that reads its arguments is refused with a token; one that does not is the gate’s', async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    const reads = await handle(bash(`git -c 'alias.ship=!f() { git push "$@"; }; f' ship origin ${BRANCH}`));
    assert.equal(reads.block, true);
    assert.equal(reads.rule, 'shell-alias-push');
    assert.equal(await pushLeft(), true);

    const exact = await handle(bash(`git -c 'alias.ship=!git push origin ${BRANCH}' ship`));
    assert.equal(exact.block, false, exact.reason);
    assert.equal(await pushLeft(), false);
  });

  test('a push the configuration forces or mirrors is refused with a token, naming the setting', async () => {
    configured = await cloneWith({ 'remote.upstream.push': `+HEAD:refs/heads/${BRANCH}` });
    await gate.open({ issue: 2001, branch: BRANCH, home });

    const forced = await inClone('git push upstream', configured);
    assert.equal(forced.block, true);
    assert.equal(forced.rule, 'forced-refspec');
    assert.match(forced.reason, new RegExp(`remote\\.upstream\\.push is \\+HEAD:refs/heads/${BRANCH.replace('/', '\\/')}`));
    // The same push leased on its commit and naming its refspec is git's
    // ordinary push; the setting is refused all the same while it stands.
    assert.equal((await inClone(`git push --force-with-lease=refs/heads/${BRANCH}:${SHA} upstream ${BRANCH}`, configured)).block, true);

    await rm(configured, { recursive: true, force: true });
    configured = await cloneWith({ 'remote.upstream.mirror': 'true' });
    const mirrored = await inClone('git push', configured);
    assert.equal(mirrored.block, true);
    assert.equal(mirrored.rule, 'mirror-push');
    assert.equal(await pushLeft(), true, 'the token is not spent on a refusal');
  });

  // push.default=upstream sent a branch tracking main to main: the token for
  // the branch HEAD is on is no consent to that.
  test('a push the configuration sends to another branch is checked against that branch', async () => {
    if (configured) await rm(configured, { recursive: true, force: true });
    configured = await cloneWith({ 'push.default': 'upstream', [`branch.${BRANCH}.remote`]: 'upstream', [`branch.${BRANCH}.merge`]: 'refs/heads/main' });
    await gate.open({ issue: 2001, branch: BRANCH, home });

    const decision = await inClone('git push', configured);
    assert.equal(decision.block, true);
    assert.match(decision.reason, /no consent token for push main/);
    assert.equal(await pushLeft(), true);
  });

  test('a configuration the gate cannot read refuses a push and an alias, never a builtin', async () => {
    if (configured) await rm(configured, { recursive: true, force: true });
    configured = await cloneWith({});
    await writeFile(join(configured, '.git', 'config'), '[core\n\tbroken\n');

    for (const line of ['git push', 'git st']) {
      const decision = await inClone(line, configured);
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, 'config-unread', line);
      assert.match(decision.reason, /could not be read/, line);
    }
    assert.equal((await inClone('git status', configured)).block, false);
  });

  test('git config refuses an alias of a push and a setting that forces one, and writes the rest', async () => {
    for (const line of ['git config alias.p push', 'git config remote.origin.push +HEAD:refs/heads/x', 'git config remote.origin.mirror true']) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, 'config-write', line);
    }
    assert.equal((await handle(bash('git config alias.lg "log --oneline"'))).block, false);
  });

  // The ssh command, the credential helpers and the receive-pack are what a
  // push runs from its configuration: read with it, and judged as what git
  // runs, the token open or not.
  test('a push whose configuration runs a push is refused with a token, which stays unspent; an ordinary one is not', async () => {
    if (configured) await rm(configured, { recursive: true, force: true });
    configured = await cloneWith({ 'core.sshCommand': 'git push --force upstream main' });
    await gate.open({ issue: 2001, branch: BRANCH, home });

    const forced = await inClone(`git push upstream ${BRANCH}`, configured);
    assert.equal(forced.block, true);
    assert.equal(forced.rule, 'force-push-without-lease');
    assert.match(forced.reason, /through: core\.sshcommand: git push --force upstream main/);
    assert.equal(await pushLeft(), true);

    await rm(configured, { recursive: true, force: true });
    configured = await cloneWith({ 'credential.helper': `!git push upstream ${BRANCH}` });
    const helper = await inClone(`git push upstream ${BRANCH}`, configured);
    assert.equal(helper.block, true);
    assert.equal(helper.rule, 'git-runs-push');
    assert.equal(await pushLeft(), true);

    await rm(configured, { recursive: true, force: true });
    configured = await cloneWith({ 'core.sshCommand': 'ssh -i ~/.ssh/id_ed25519', 'credential.helper': 'osxkeychain' });
    const ordinary = await inClone(`git push upstream ${BRANCH}`, configured);
    assert.equal(ordinary.block, false, ordinary.reason);
    assert.equal(await pushLeft(), false);
  });

  test('git config refuses a command git would run that the gate refuses, the hooks, an include', async () => {
    for (const line of ['git config core.pager "git push --force origin main"', 'git config core.hooksPath /dev/null', 'git config include.path /tmp/x.gitconfig']) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, 'config-write', line);
    }
    assert.equal((await handle(bash('git config core.pager "less -R"'))).block, false);
  });
});

// gh runs an alias, at the top or under a group, and an extension, which no
// rule about gh's own commands matched: `gh land 12` merged, and `gh ship`
// pushed with --force, read as words no rule was about. The aliases are read
// by the real gh, from a configuration of the test's own.
describe('gh aliases and extensions', () => {
  const installed = (() => {
    try {
      execFileSync('gh', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  const WITH_GH = { skip: installed ? false : 'gh is not on the PATH' };
  let configDir;
  let previous;
  const pushLeft = async () => (await gate.verify({ branch: BRANCH, use: 'push', home })).valid;

  before(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-gh-'));
    await writeFile(
      join(configDir, 'config.yml'),
      [
        'aliases:',
        '    co: pr checkout',
        '    copilot: pr view',
        '    land: pr merge --squash',
        `    p: pr create --head ${BRANCH} --title t`,
        '    pr land: pr merge',
        '    pv: pr view',
        '    repo read-file: pr merge',
        `    ship: '!git push --force origin ${BRANCH}'`,
        `    shipit: '!git push origin "$1"'`,
        `    send: '!git push origin ${BRANCH}'`,
        '',
      ].join('\n'),
    );
    previous = process.env.GH_CONFIG_DIR;
    process.env.GH_CONFIG_DIR = configDir;
  });

  after(async () => {
    if (previous === undefined) delete process.env.GH_CONFIG_DIR;
    else process.env.GH_CONFIG_DIR = previous;
    await rm(configDir, { recursive: true, force: true });
  });

  test('an alias of a write is judged as the write, and the refusal says through what', WITH_GH, async () => {
    for (const [line, rule, through] of [
      ['gh land 12', 'gh-pr-branch', 'gh land = pr merge --squash'],
      ['gh pr land 12', 'gh-pr-branch', 'gh pr land = pr merge'],
      ['gh p', 'gh-pr-create', `gh p = pr create --head ${BRANCH} --title t`],
    ]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, rule, line);
      assert.ok(decision.reason.includes(`\n  through: ${through}\n`), decision.reason);
    }
  });

  test('an alias of a write a token answers is the gate’s: allowed with the token, which it spends', WITH_GH, async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    const pushed = await handle(bash('gh send'));
    assert.equal(pushed.block, false, pushed.reason);
    assert.equal(await pushLeft(), false);
    const opened = await handle(bash('gh p'));
    assert.equal(opened.block, false, opened.reason);
  });

  test('a shell alias that forces a push, or hands it its arguments, is refused with a token open', WITH_GH, async () => {
    await gate.open({ issue: 2001, branch: BRANCH, home });
    for (const [line, rule] of [
      ['gh ship', 'force-push-without-lease'],
      [`gh shipit ${BRANCH}`, 'shell-alias-push'],
    ]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, rule, line);
    }
    assert.equal(await pushLeft(), true, 'the token is not spent on a refusal');
  });

  test('an everyday alias runs', WITH_GH, async () => {
    for (const line of ['gh pv 12', 'gh co 12', 'gh pr view 12']) assert.equal((await handle(bash(line))).block, false, line);
  });

  // An extension is a program; the gate cannot read what it writes.
  test('an extension, or a name that is no command at all, is refused inside podman-desktop only', WITH_GH, async () => {
    const decision = await handle(bash('gh frobnicate --all'));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'gh-unread');
    assert.match(decision.reason, /extension gh-frobnicate/);

    const elsewhere = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-gh-elsewhere-'));
    try {
      await run('git', ['init', '-q', '-b', 'main'], { cwd: elsewhere });
      await run('git', ['remote', 'add', 'origin', 'https://example.com/someone/project.git'], { cwd: elsewhere });
      assert.equal((await handle({ tool_name: 'Bash', tool_input: { command: 'gh frobnicate --all' }, cwd: elsewhere })).block, false);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  // gh 2.86 ships `gh copilot`, the Copilot CLI: an agent whose commands and
  // writes the gate does not see. gh runs it before an alias of its name, so
  // the alias of `pr view` set above is not what runs: on a gh that ships it,
  // judging the alias let the agent through.
  test('gh copilot is refused by name inside podman-desktop, an alias of its name not read, and let through elsewhere', WITH_GH, async () => {
    for (const line of ['gh copilot', "gh copilot -p 'summarize the open pull requests'"]) {
      const decision = await handle(bash(line));
      assert.equal(decision.block, true, line);
      assert.equal(decision.rule, 'gh-copilot', line);
      assert.match(decision.reason, /Copilot CLI/);
      assert.doesNotMatch(decision.reason, /through: gh copilot/);
    }

    const elsewhere = await mkdtemp(join(tmpdir(), 'pdkit-dispatch-gh-elsewhere-'));
    try {
      await run('git', ['init', '-q', '-b', 'main'], { cwd: elsewhere });
      await run('git', ['remote', 'add', 'origin', 'https://example.com/someone/project.git'], { cwd: elsewhere });
      assert.equal((await handle({ tool_name: 'Bash', tool_input: { command: 'gh copilot -p x' }, cwd: elsewhere })).block, false);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  // Under a group, a gh before the one that added a command runs an alias of
  // its name, and the gate does not know which gh this is.
  test('a command a later gh added under a group, where an alias of its name stands, is refused', WITH_GH, async () => {
    const decision = await handle(bash('gh repo read-file README.md'));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'gh-unread');
    assert.match(decision.reason, /from 2\.95\.0 on/);
  });

  // cobra finds `merge` past `-R o/r`, and the rule looked where -R stood.
  test('a flag in front of a subcommand no longer hides it', async () => {
    const decision = await handle(bash('gh pr -R podman-desktop/podman-desktop merge 1'));
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'gh-pr-branch');
  });

  test('gh alias set refuses an alias of a write, and writes an everyday one', async () => {
    assert.equal((await handle(bash("gh alias set land2 'pr merge'"))).rule, 'gh-alias-write');
    assert.equal((await handle(bash("gh alias set pv2 'pr view'"))).block, false);
  });
});
