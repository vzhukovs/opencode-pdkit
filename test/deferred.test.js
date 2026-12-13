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

// Tests for lib/hooks/deferred.js, and for the gate's use of it: a command an
// automation will run later, from a hook payload to a decision.
//
// Open Code runs an automation's shell command by itself, when it falls due,
// with no tool call and so no hook (F361): the gate never sees it run. What it
// sees is the call that creates the automation, and the bridge hands the gate
// the command from there, marked as scheduled. The gate judges it as it
// judges a line, with no token counted: a token is consent to a write now,
// and nobody is there to consent when the automation runs. So what a rule
// would deny, and what it would let through only on a token, is refused
// whatever tokens are open, and every other command is let through.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as gate from '../lib/gate.js';
import { deferredReason, scheduledBy } from '../lib/hooks/deferred.js';
import { handle } from '../lib/hooks/dispatch.js';
import { RULES } from '../lib/hooks/rules.js';
import * as journal from '../lib/journal.js';
import { BRANCH, otherRepository, podmanDesktopClone, readyIssue } from './helpers/gate-fixture.js';

let home;
let repo;
let other;
let previousHome;

/** What the bridge gives pre-bash for an automation's shell action (opencode/bridge/payload.js preSchedule). */
const scheduled = (command, cwd = repo, where = "the automation's shell action") => ({
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_input: { command, scheduled: where },
  cwd,
  session_id: 'ses_deferred',
});

/** What it gives pre-bash for a command the model runs now (preBash). */
const now = (command, cwd = repo) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd, session_id: 'ses_deferred' });

/** A rule's own reason, so a rewording cannot leave these reading words that no longer come. */
const reasonOf = (id) => RULES.find((rule) => rule.id === id).reason;

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-deferred-home-'));
  previousHome = process.env.PDKIT_HOME;
  process.env.PDKIT_HOME = home;
  repo = await podmanDesktopClone('pdkit-deferred-repo-');
  other = await otherRepository('pdkit-deferred-other-');
  await readyIssue(2001, { home });
  await readyIssue(2002, { home, prOpen: true });
});

beforeEach(async () => {
  await gate.revokeAll({ home });
});

after(async () => {
  if (previousHome === undefined) delete process.env.PDKIT_HOME;
  else process.env.PDKIT_HOME = previousHome;
  for (const dir of [home, repo, other]) await rm(dir, { recursive: true, force: true });
});

describe('which payload is a command an automation will run later', () => {
  test('one the bridge marked, with where it found the command', () => {
    assert.equal(scheduledBy(scheduled('npm test')), "the automation's shell action");
    assert.equal(scheduledBy(scheduled('npm test', repo, "the schedule's `until` check")), "the schedule's `until` check");
  });

  test('not a command the model runs now, nor anything else', () => {
    for (const payload of [now('npm test'), null, {}, { tool_input: null }, { tool_input: { command: 'x', scheduled: '' } }, { tool_input: { command: 'x', scheduled: true } }]) {
      assert.equal(scheduledBy(payload), null, JSON.stringify(payload));
    }
  });

  test('the reason says where, why a later run needs refusing, the rule, and what to do instead', () => {
    const reason = deferredReason("the automation's shell action", reasonOf('gh-issue-comment'));
    assert.match(reason, /^the automation's shell action would run this later, with nobody there to consent to it/);
    assert.match(reason, /a deferred write needs consent at the time it happens/);
    assert.ok(reason.includes(`\n  ${reasonOf('gh-issue-comment')}\n`), reason);
    assert.match(reason, /\n {2}instead: /);
  });
});

describe('what an automation would run later', () => {
  test('a command no rule matches is let through, with nothing said', async () => {
    for (const command of ['npm test', 'git status', 'printf done > nightly.txt', 'pnpm test:unit && git fetch upstream', 'gh pr view 12']) {
      const decision = await handle(scheduled(command));
      assert.equal(decision.block, false, `${command} was refused: ${decision.reason}`);
      assert.equal(decision.message, undefined, command);
    }
  });

  // The refusal is for the model: why a later run makes it worse, the rule's
  // own words for what the command is, and what to do instead.
  test('what the gate denies is refused, saying why and what to do instead', async () => {
    const decision = await handle(scheduled('gh issue comment 17221 --body x'));

    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'scheduled: gh-issue-comment');
    assert.match(decision.reason, /^pdkit: the automation's shell action would run this later, with nobody there to consent to it/);
    assert.match(decision.reason, /a deferred write needs consent at the time it happens/);
    assert.ok(decision.reason.includes(`\n  ${reasonOf('gh-issue-comment')}`), decision.reason);
    assert.match(decision.reason, /\n {2}instead: /);
    assert.match(decision.reason, /\n {2}command: gh issue comment 17221 --body x$/);
  });

  test('a line is refused for any command in it', async () => {
    const decision = await handle(scheduled('npm test && gh issue comment 1 --body done'));
    assert.equal(decision.block, true);
    assert.ok(decision.reason.includes(reasonOf('gh-issue-comment')), decision.reason);
  });

  // The whole of the rule, against the gate it borrows its reading from: with
  // the token open, the gate lets the same push through now and spends it.
  test('what the gate lets through only on a token is refused with the token open, and the token is left as it was', async () => {
    assert.equal((await gate.open({ issue: 2001, branch: BRANCH, home })).ok, true);
    assert.equal((await gate.open({ issue: 2002, pr: 17577, kind: 'reply', home })).ok, true);

    for (const [command, rule] of [
      [`git push origin ${BRANCH}`, 'push'],
      [`gh pr create --head ${BRANCH} --title t --body b`, 'gh-pr-create'],
      ['gh pr comment 17577 --body x', 'gh-pr-write'],
    ]) {
      const decision = await handle(scheduled(command));
      assert.equal(decision.block, true, `${command} was let through`);
      assert.ok(decision.reason.includes(reasonOf(rule)), `${command}: ${decision.reason}`);
    }
    assert.equal((await gate.verify({ branch: BRANCH, use: 'push', home })).valid, true, 'the push token was spent');
    assert.equal((await gate.verify({ branch: BRANCH, use: 'pr', home })).valid, true, 'the pull request half was spent');
    assert.equal((await gate.verify({ pr: 17577, kind: 'reply', home })).valid, true, 'the reply token was spent');

    const pushed = await handle(now(`git push origin ${BRANCH}`));
    assert.equal(pushed.block, false, 'the same push, run now, is the token’s');
  });

  test('an alias is judged by what it runs', async () => {
    const decision = await handle(scheduled(`git -c alias.up=push up origin ${BRANCH}`));
    assert.equal(decision.block, true);
    assert.match(decision.reason, /\n {2}through: git up = push\n/);
  });

  // The gate stands aside outside podman-desktop, where proven, for a command
  // run now and for one run later alike.
  test('outside podman-desktop it is let through, saying why', async () => {
    const decision = await handle(scheduled('git push origin main', other));

    assert.equal(decision.block, false);
    assert.match(decision.message, /^pdkit: the gate guards podman-desktop, and this is not it — /);
  });

  test('a refusal is written to the journal as denied, under scheduled and the rule the command tripped', async () => {
    const before = (await journal.read({ event: 'denied' }, { home })).length;

    await handle(scheduled('gh issue comment 17221 --body x'));

    const entries = await journal.read({ event: 'denied' }, { home });
    assert.equal(entries.length, before + 1);
    assert.equal(entries.at(-1).detail, 'scheduled: gh-issue-comment: gh issue comment 17221 --body x');
  });

  test('where the command was found is named', async () => {
    const decision = await handle(scheduled('gh issue comment 1 --body x', repo, "the schedule's `until` check"));
    assert.match(decision.reason, /^pdkit: the schedule's `until` check would run this later/);
  });
});
