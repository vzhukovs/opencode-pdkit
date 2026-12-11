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

// Tests for lib/hooks/aliases.js: a git alias expanded as git expands it.
// resolve.test.js reads the aliases from a real configuration; this holds
// the expansion itself, each reading one git makes and a gate that matched
// the command as written did not, so `git -c alias.p=push p` pushed with no
// rule matching it.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { BUILTINS, aliasOf, expandPlain, isBuiltin, shellCommand, splitCommandLine } from '../lib/hooks/aliases.js';
import { parse } from '../lib/hooks/command-parse.js';

const one = (line) => parse(line)[0];

describe('which subcommands git never takes for an alias', () => {
  // git runs a builtin before it looks for an alias of the same name, so an
  // everyday command costs the gate no read of the configuration. A name in
  // the list that is no command of this git would be one whose alias went
  // unread: each is held to the git the suite runs on.
  test('every name the gate skips is a command of the git on this machine', async () => {
    const { stdout } = await promisify(execFile)('git', ['--list-cmds=builtins,main'], { encoding: 'utf8' });
    const commands = new Set(stdout.split('\n').map((line) => line.trim()).filter(Boolean));
    assert.deepEqual([...BUILTINS].filter((name) => !commands.has(name)), []);
  });

  test('the everyday ones are in it, in the case git compares them in', () => {
    for (const name of ['status', 'diff', 'log', 'add', 'commit', 'push', 'fetch', 'rebase', 'show', 'rev-parse', 'config', 'worktree']) {
      assert.equal(isBuiltin(name), true, name);
    }
    // git compares a builtin's name as written, and looks the alias up in
    // any case: `git Push` is no builtin, and an alias named push answers it.
    for (const name of ['st', 'co', 'lg', 'Push', 'PUSH', '']) assert.equal(isBuiltin(name), false, name);
  });
});

describe('aliasOf', () => {
  const entries = [
    { key: 'alias.st', value: 'status' },
    { key: 'alias.p', value: 'push' },
    { key: 'remote.origin.url', value: 'x' },
    { key: 'alias.p', value: 'push --force' },
    { key: 'alias.empty', value: null },
  ];

  test('the last value wins, as in git, and the name is matched in any case', () => {
    assert.equal(aliasOf(entries, 'p'), 'push --force');
    assert.equal(aliasOf(entries, 'P'), 'push --force');
    assert.equal(aliasOf(entries, 'st'), 'status');
  });

  test('no alias, and a key with no value, which git refuses to run', () => {
    assert.equal(aliasOf(entries, 'co'), null);
    assert.equal(aliasOf(entries, 'empty'), null);
    assert.equal(aliasOf(entries, 'url'), null);
  });
});

// git splits a plain alias itself, with quotes and backslashes and nothing
// else of the shell: `&&` there is an argument, not an operator.
describe('splitCommandLine, as git splits a plain alias', () => {
  test('words, quotes and backslashes', () => {
    assert.deepEqual(splitCommandLine('push --force'), ['push', '--force']);
    assert.deepEqual(splitCommandLine('-c "core.x=a b" log'), ['-c', 'core.x=a b', 'log']);
    assert.deepEqual(splitCommandLine('log "--format=%s x"'), ['log', '--format=%s x']);
    assert.deepEqual(splitCommandLine('a\\ b'), ['a b']);
    assert.deepEqual(splitCommandLine("'a\\ b'"), ['a\\ b']);
    assert.deepEqual(splitCommandLine('"a\\"b"'), ['a"b']);
    assert.deepEqual(splitCommandLine('push && echo'), ['push', '&&', 'echo']);
  });

  // ' push ' is three words to git, the first empty: `'' is not a git command`.
  test('a space at either end makes an empty word', () => {
    assert.deepEqual(splitCommandLine(' push '), ['', 'push', '']);
  });

  test('what git refuses to split', () => {
    assert.equal(splitCommandLine('"unclosed'), null);
    assert.equal(splitCommandLine('trailing\\'), null);
  });
});

describe('expandPlain', () => {
  // git reads options in front of the alias's subcommand as its own: an alias
  // may carry `-c`, and `alias.p = -c remote.origin.mirror=true push` mirror-
  // pushed. They join the options written on the line.
  test('the alias words in place of its name, its options among the line’s', () => {
    const expanded = expandPlain(one('git -c a=b p origin x'), 'p', '-c remote.origin.mirror=true push --force');
    assert.equal(expanded.program, 'git');
    assert.deepEqual(expanded.globals, ['-c', 'a=b', '-c', 'remote.origin.mirror=true']);
    assert.deepEqual(expanded.args, ['push', '--force', 'origin', 'x']);
    assert.equal(expanded.raw, 'git -c a=b p origin x');
    assert.deepEqual(expanded.via, [{ alias: 'p', value: '-c remote.origin.mirror=true push --force', shell: false, readsArguments: false }]);
  });

  test('a chain keeps every step, the outermost first', () => {
    const first = expandPlain(one('git a origin'), 'a', 'b');
    const second = expandPlain(first, 'b', 'push');
    assert.deepEqual(second.args, ['push', 'origin']);
    assert.deepEqual(second.via.map((step) => step.alias), ['a', 'b']);
  });

  test('an alias git cannot split expands to nothing', () => {
    assert.equal(expandPlain(one('git p'), 'p', 'push "x'), null);
  });
});

// A `!` alias is a shell command git runs with the alias's arguments after
// it, and in "$@", $1 and the rest. The gate reads it as the shell would run
// it, the arguments put wherever the body reads them.
describe('shellCommand', () => {
  const commandsOf = (body, args) => parse(shellCommand(body, args).text).map((c) => [c.program, ...c.args]);

  test('the arguments follow the body, quoted as the shell received them', () => {
    const { text, readsArguments } = shellCommand('git push --force', ['origin', "it's mine"]);
    assert.equal(readsArguments, false);
    assert.deepEqual(parse(text).map((c) => [c.program, ...c.args]), [['git', 'push', '--force', 'origin', "it's mine"]]);
  });

  test('they reach the last command of the body, as git appends them', () => {
    assert.deepEqual(commandsOf('git fetch; git push', ['--force', 'origin']), [
      ['git', 'fetch'],
      ['git', 'push', '--force', 'origin'],
    ]);
  });

  // In a function, "$@" holds the function's arguments; which of the alias's
  // arguments those are is the shell's to say. Every one of them stands at
  // every reference, so a flag passed to the alias is seen by every command
  // that may receive it.
  test('a body that reads its arguments has every one at every reference', () => {
    const inFunction = shellCommand('f() { git push "$@"; }; f', ['--force', 'origin']);
    assert.equal(inFunction.readsArguments, true);
    assert.ok(parse(inFunction.text).some((c) => c.program === 'git' && c.args.join(' ') === 'push --force origin'));

    assert.ok(commandsOf('git "$@"', ['push', '--mirror']).some((c) => c.join(' ') === 'git push --mirror push --mirror'));
    for (const reference of ['$1', '${2}', '$*', '"$*"', '${@}', '${1:-main}']) {
      const { text, readsArguments } = shellCommand(`git push origin ${reference}`, ['x', '--force']);
      assert.equal(readsArguments, true, reference);
      assert.ok(parse(text)[0].args.includes('--force'), `${reference}: ${text}`);
    }
  });

  test('inside double quotes the arguments become words of their own', () => {
    const [command] = parse(shellCommand('git push "origin $1"', ['--force']).text);
    assert.ok(command.args.includes('--force'), command.args.join(' '));
  });

  test('$0, $#, an escaped $ and one in single quotes read no argument', () => {
    for (const body of ["echo '$1'", 'echo \\$1', 'echo $0', 'echo $#', 'echo $HOME']) {
      assert.equal(shellCommand(body, ['--force']).readsArguments, false, body);
    }
  });
});
