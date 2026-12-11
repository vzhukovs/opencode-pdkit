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

// Tests for lib/hooks/push-args.js: a git push's arguments, read as git reads
// them. rules.test.js holds which rule each shape trips; this holds the
// readings the rules stand on, each one a way a forced push was let through
// as an ordinary one.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parse } from '../lib/hooks/command-parse.js';
import { couldBe, leases, namesCommit, operands, remoteSettings } from '../lib/hooks/push-args.js';

/** The one command of a line. */
const one = (line) => {
  const [command] = parse(line);
  return command;
};

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

describe('couldBe: a long option, as git reads one', () => {
  // git takes an unambiguous prefix of a long option for the option, and
  // refuses an ambiguous one; read as every option it begins, an argument is
  // held to the strictest of them whichever git it meets.
  test('the whole name and every prefix of it, with or without a value', () => {
    for (const arg of ['--force-with-lease', '--force-with-lease=x', '--force-w', '--force-wi=refs/heads/x', '--force-', '--forc', '--f']) {
      assert.equal(couldBe(arg, 'force-with-lease'), true, arg);
    }
    for (const arg of ['--mirror', '--m', '--mir']) assert.equal(couldBe(arg, 'mirror'), true, arg);
    for (const arg of ['--delete', '--del', '--d']) assert.equal(couldBe(arg, 'delete'), true, arg);
  });

  // --force is a whole option, and the only one of git push whose name
  // begins another's. git reads a whole name as itself.
  test('--force is --force, not the lease its name begins', () => {
    assert.equal(couldBe('--force', 'force'), true);
    assert.equal(couldBe('--force', 'force-with-lease'), false);
    assert.equal(couldBe('--force-with-lease', 'force'), false);
  });

  test('an option that only shares letters is not it', () => {
    assert.equal(couldBe('--follow-tags', 'force'), false);
    assert.equal(couldBe('--fol', 'force'), false);
    assert.equal(couldBe('--force-if-includes', 'force-with-lease'), false);
    assert.equal(couldBe('--no-force-with-lease', 'force-with-lease'), false);
    assert.equal(couldBe('--dry-run', 'delete'), false);
    assert.equal(couldBe('--porcelain', 'prune'), false);
  });

  test('a short option, the end of options and an operand are no long option', () => {
    assert.equal(couldBe('-f', 'force'), false);
    assert.equal(couldBe('--', 'force'), false);
    assert.equal(couldBe('--=x', 'force'), false);
    assert.equal(couldBe('force', 'force'), false);
  });
});

describe('leases', () => {
  test('each lease as written after =, null for the bare form', () => {
    assert.deepEqual(leases(one('git push origin x')), []);
    assert.deepEqual(leases(one('git push --force-with-lease origin x')), [null]);
    assert.deepEqual(leases(one(`git push --force-with-lease=refs/heads/x:${SHA} --force-w origin x`)), [`refs/heads/x:${SHA}`, null]);
    // The bare form's value is never the word after it: that is an operand.
    assert.deepEqual(leases(one(`git push --force-with-lease refs/heads/x:${SHA} origin`)), [null]);
  });

  test('--force is no lease, and neither is --force-if-includes', () => {
    assert.deepEqual(leases(one('git push --force --force-if-includes origin x')), []);
  });
});

describe('namesCommit', () => {
  test('a ref and a whole object id', () => {
    assert.equal(namesCommit(`refs/heads/x:${SHA}`), true);
    assert.equal(namesCommit(`x:${SHA}`), true);
    assert.equal(namesCommit(`refs/heads/x:${SHA.toUpperCase()}`), true);
    assert.equal(namesCommit(`refs/heads/x:${'0123456789abcdef'.repeat(4)}`), true);
  });

  test('anything git would read the expectation of from a ref', () => {
    for (const lease of [null, 'refs/heads/x', 'refs/heads/x:', 'refs/heads/x:origin/x', 'refs/heads/x:HEAD', `refs/heads/x:${SHA.slice(0, 12)}`, `refs/heads/x:${SHA}0`, `:${SHA}`, `refs/heads/x:${SHA}^{commit}`]) {
      assert.equal(namesCommit(lease), false, String(lease));
    }
  });
});

describe('operands', () => {
  test('the remote and the refspecs, whatever stands between them', () => {
    assert.deepEqual(operands(one('git push -u origin +HEAD:x --force-with-lease=y :z')), ['origin', '+HEAD:x', ':z']);
    assert.deepEqual(operands(one('git push')), []);
  });
});

describe('remoteSettings', () => {
  test('what -c sets for a remote, by key, in any case', () => {
    const command = one('git -c remote.origin.push=+HEAD:refs/heads/x -c Remote.fork.Mirror -c user.name=x push');
    assert.deepEqual(remoteSettings(command, 'push'), [{ value: '+HEAD:refs/heads/x', fromEnvironment: false }]);
    assert.deepEqual(remoteSettings(command, 'mirror'), [{ value: null, fromEnvironment: false }]);
  });

  test('what --config-env sets is read from the environment, where the gate cannot see it', () => {
    assert.deepEqual(remoteSettings(one('git --config-env=remote.origin.push=SPEC push'), 'push'), [{ value: null, fromEnvironment: true }]);
    assert.deepEqual(remoteSettings(one('git --config-env remote.origin.mirror=M push'), 'mirror'), [{ value: null, fromEnvironment: true }]);
  });

  test('a remote whose name holds a dot, and nothing for another key', () => {
    assert.deepEqual(remoteSettings(one('git -c remote.my.fork.push=+x push'), 'push'), [{ value: '+x', fromEnvironment: false }]);
    assert.deepEqual(remoteSettings(one('git -c remote.origin.pushurl=x push'), 'push'), []);
  });
});
