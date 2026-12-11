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

// Tests for lib/hooks/push-config.js: what a repository's configuration makes
// of a `git push` — the remote it goes to when the line names none, what each
// remote it may go to is set to push, and the branch a push that names no
// refspec sends. Each was out of the gate's sight: `remote.<r>.push` set to a
// + refspec earlier with `git config` turned a later plain push, answered by
// a token, into a forced one.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parse } from '../lib/hooks/command-parse.js';
import { defaultRemote, pushFacts } from '../lib/hooks/push-config.js';

const one = (line) => parse(line)[0];
const entries = (object) => Object.entries(object).flatMap(([key, value]) => (Array.isArray(value) ? value.map((v) => ({ key, value: v })) : [{ key, value }]));

describe('defaultRemote, as git chooses it for a push that names none', () => {
  const all = {
    'branch.feature.pushremote': 'mine',
    'remote.pushdefault': 'fork',
    'branch.feature.remote': 'origin',
    'remote.origin.url': 'a',
    'remote.fork.url': 'b',
  };

  test('the branch’s pushRemote, then remote.pushDefault, then the branch’s remote', () => {
    assert.equal(defaultRemote(entries(all), 'feature'), 'mine');
    const { 'branch.feature.pushremote': _, ...noPushRemote } = all;
    assert.equal(defaultRemote(entries(noPushRemote), 'feature'), 'fork');
    const { 'remote.pushdefault': __, ...noDefault } = noPushRemote;
    assert.equal(defaultRemote(entries(noDefault), 'feature'), 'origin');
  });

  // git 2.54 with one remote named upstream: "git push --set-upstream upstream main".
  test('then the one remote there is, then origin', () => {
    assert.equal(defaultRemote(entries({ 'remote.upstream.url': 'a', 'remote.upstream.fetch': 'x' }), 'main'), 'upstream');
    assert.equal(defaultRemote(entries({ 'remote.upstream.url': 'a', 'remote.fork.url': 'b' }), 'main'), 'origin');
    assert.equal(defaultRemote([], null), 'origin');
  });

  test('a remote whose name holds a dot is one remote', () => {
    assert.equal(defaultRemote(entries({ 'remote.my.fork.url': 'a' }), 'main'), 'my.fork');
  });
});

describe('pushFacts: the settings of every remote the push may go to', () => {
  const config = entries({
    'remote.origin.url': 'a',
    'remote.origin.push': ['+HEAD:refs/heads/x', 'refs/heads/y:refs/heads/y'],
    'remote.backup.url': 'b',
    'remote.backup.mirror': 'true',
    'remote.fork.url': 'c',
  });

  test('the remote git falls back to, when the line names none', () => {
    const facts = pushFacts(one('git push -o ci.skip'), config, { branch: 'main' });
    // `-o ci.skip` names no remote: the value is the option's; git pushes to origin.
    assert.deepEqual(
      facts.settings.filter((setting) => setting.remote === 'origin').map(({ key, value }) => [key, value]),
      [['push', '+HEAD:refs/heads/x'], ['push', 'refs/heads/y:refs/heads/y']],
    );
  });

  test('a remote the push cannot go to is not read', () => {
    const facts = pushFacts(one('git push fork main'), entries({ 'remote.fork.url': 'c', 'remote.origin.url': 'a', 'remote.backup.url': 'b', 'remote.backup.mirror': 'true', 'branch.main.remote': 'fork' }), { branch: 'main' });
    assert.deepEqual(facts.settings, []);
  });

  test('--repo names one as well, and a valueless mirror is git’s true', () => {
    const facts = pushFacts(one('git push --repo=backup'), entries({ 'remote.backup.url': 'b', 'remote.backup.mirror': null }), { branch: 'main' });
    assert.deepEqual(facts.settings, [{ remote: 'backup', key: 'mirror', value: null }]);
  });
});

describe('pushFacts: the branches a push that names no refspec sends', () => {
  test('the current branch, under the default push.default', () => {
    assert.deepEqual(pushFacts(one('git push'), entries({ 'remote.origin.url': 'a' }), { branch: 'feature' }).targets, ['feature']);
    assert.deepEqual(pushFacts(one('git push origin'), entries({ 'remote.origin.url': 'a' }), { branch: 'feature' }).targets, ['feature']);
  });

  // Run against a clone on `feature` tracking origin/main: push.default=upstream
  // sent refs/heads/feature to refs/heads/main.
  test('its upstream’s branch under push.default=upstream', () => {
    const config = entries({ 'remote.origin.url': 'a', 'push.default': 'upstream', 'branch.feature.remote': 'origin', 'branch.feature.merge': 'refs/heads/main' });
    assert.deepEqual(pushFacts(one('git push'), config, { branch: 'feature' }).targets, ['main']);
  });

  test('each destination remote.<r>.push names, HEAD read as the branch', () => {
    const targets = (spec) => pushFacts(one('git push'), entries({ 'remote.origin.url': 'a', 'remote.origin.push': spec }), { branch: 'feature' }).targets;
    assert.deepEqual(targets('HEAD:refs/heads/elsewhere'), ['elsewhere']);
    assert.deepEqual(targets('refs/heads/main'), ['main']);
    assert.deepEqual(targets('HEAD'), ['feature']);
    // Several are several pushes, each a branch a token has to cover.
    assert.deepEqual(targets(['HEAD:refs/heads/a', 'refs/heads/b:refs/heads/b']), ['a', 'b']);
  });

  // A token covers a branch; these send whatever branches there are.
  test('every branch: a pattern in remote.<r>.push, push.default=matching', () => {
    const every = (config) => pushFacts(one('git push'), entries({ 'remote.origin.url': 'a', ...config }), { branch: 'feature' }).every;
    assert.match(every({ 'remote.origin.push': 'refs/heads/*:refs/heads/*' }), /remote\.origin\.push is refs\/heads\/\*:refs\/heads\/\*/);
    assert.match(every({ 'remote.origin.push': ':' }), /every/);
    assert.match(every({ 'push.default': 'matching' }), /push\.default is matching/);
    assert.equal(every({}), null);
  });

  test('none when the line names a refspec: the line says where', () => {
    assert.equal(pushFacts(one('git push origin main'), entries({ 'remote.origin.url': 'a', 'push.default': 'upstream' }), { branch: 'feature' }).targets, null);
  });

  test('none when HEAD is on no branch', () => {
    assert.equal(pushFacts(one('git push'), [], { branch: null }).targets, null);
  });
});

// push.followTags sends the annotated tags the pushed commits reach, beside
// the branch, with no word on the line.
describe('pushFacts: whether the configuration sends tags with the push', () => {
  test('push.followTags, read as git reads a boolean', () => {
    const follows = (value) => pushFacts(one('git push origin x'), entries(value === undefined ? {} : { 'push.followtags': value }), { branch: 'x' }).followTags;
    for (const value of ['true', 'yes', 'on', '1', null]) assert.equal(follows(value), true, String(value));
    for (const value of ['false', 'no', 'off', '0', '', undefined]) assert.equal(follows(value), false, String(value));
  });
});

// git still reads a remote from a file under .git/remotes or .git/branches
// when the configuration has no URL for it — with a Push: line that forces,
// in git 2.54 — and `git config` does not show it.
describe('pushFacts: a remote defined by a file the gate does not read', () => {
  test('a remote the push may go to that has a file and no URL in the configuration', () => {
    const facts = pushFacts(one('git push legacy'), [], { branch: 'main', files: ['legacy', 'other'] });
    assert.deepEqual(facts.legacy, ['legacy']);
  });

  test('a configured URL wins over the file, as in git', () => {
    assert.deepEqual(pushFacts(one('git push legacy'), entries({ 'remote.legacy.url': 'a' }), { branch: 'main', files: ['legacy'] }).legacy, []);
  });
});
