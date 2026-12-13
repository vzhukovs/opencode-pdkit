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

// Tests for lib/hooks/gh-aliases.js: a gh command read as gh dispatches it —
// the commands gh ships, the place an alias may stand, and what a plain alias
// expands to.
//
// The table of what gh ships is held to the gh the suite runs on: a command
// it ships that the table lacks would be refused as an extension, and a name
// the table lists that gh does not ship would be an alias the gate never
// read. A name a later gh added carries that gh's version, and is held to a
// gh at or above it: the suite runs on one gh here and on a newer one in CI,
// and the table has to hold for both.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { parse } from '../lib/hooks/command-parse.js';
import { addedIn, aliasFor, commandPath, expandPlain, isGroup, shipped, splitWords } from '../lib/hooks/gh-aliases.js';

const run = promisify(execFile);

const installed = (() => {
  try {
    execFileSync('gh', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const WITH_GH = { skip: installed ? false : 'gh is not on the PATH' };

/** A gh with a configuration and a home of the test's own, run with no token. */
async function isolatedGh() {
  const scratch = await mkdtemp(join(tmpdir(), 'pdkit-gh-tree-'));
  // The suite's environment, which a program needs on every platform, with a
  // configuration, data and home of the test's own and no token: the person's
  // aliases and extensions would take a name the test uses.
  const env = {
    ...process.env,
    HOME: scratch,
    GH_CONFIG_DIR: join(scratch, 'gh'),
    XDG_DATA_HOME: join(scratch, 'data'),
    GH_TOKEN: undefined,
    GITHUB_TOKEN: undefined,
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_PROMPT_DISABLED: '1',
    NO_COLOR: '1',
  };
  const gh = async (...args) => {
    try {
      const { stdout, stderr } = await run('gh', args, { env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      return { code: 0, out: `${stdout}${stderr}` };
    } catch (error) {
      return { code: error.code, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
    }
  };
  // `gh version 2.83.1 (2025-11-13)`: which names of the table this gh has.
  const said = await gh('--version');
  const version = /^gh version (\d+\.\d+\.\d+)/m.exec(said.out)?.[1];
  assert.ok(version, `gh --version said: ${said.out}`);
  return { gh, version, done: () => rm(scratch, { recursive: true, force: true }) };
}

/**
 * Whether version `a` comes before version `b`: `2.83.1` before `2.86.0`.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function earlier(a, b) {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  for (let index = 0; index < Math.max(x.length, y.length); index += 1) {
    if ((x[index] ?? 0) !== (y[index] ?? 0)) return (x[index] ?? 0) < (y[index] ?? 0);
  }
  return false;
}

/**
 * Every command `gh help reference` lists, each path with gh's other names
 * for its last word: what the reference says gh ships.
 *
 * @param {string} reference
 * @returns {Map<string, string[]>}  path → names
 */
function listed(reference) {
  /** @type {Map<string, string[]>} */
  const found = new Map();
  let current = null;
  const lines = reference.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const heading = /^#{2,6} gh (.+)$/.exec(lines[index]);
    if (heading) {
      const path = [];
      for (const word of heading[1].split(' ')) {
        if (!/^[a-z][a-z0-9-]*$/.test(word)) break;
        path.push(word);
      }
      current = path.join(' ');
      found.set(current, [path.at(-1)]);
    } else if (lines[index] === 'Aliases' && current) {
      for (const entry of (lines[index + 2] ?? '').split(', ')) found.get(current).push(entry.trim().split(' ').at(-1));
    }
  }
  return found;
}

describe('the commands gh ships, held to the gh the suite runs on', () => {
  // A name the table says a later gh added is one this gh may list only if
  // it is that gh or a newer one: listed by an older gh, the version is wrong.
  test('every command and other name the reference lists is in the table, no later than this gh, and each group is one gh nests an alias under', WITH_GH, async () => {
    const { gh, version, done } = await isolatedGh();
    try {
      const reference = await gh('help', 'reference');
      assert.equal(reference.code, 0, reference.out);
      const commands = listed(reference.out);
      // `co` is gh's own alias, in every configuration it starts with.
      commands.delete('co');
      const paths = [...commands.keys()];
      for (const [path, names] of commands) {
        const parent = path.split(' ').slice(0, -1);
        for (const name of names) {
          const named = [...parent, name];
          assert.ok(shipped(named), `${named.join(' ')} is not in the table`);
          const since = addedIn(named);
          assert.ok(since === null || !earlier(version, since), `${named.join(' ')}: the table says gh ${since} added it, and gh ${version} lists it`);
        }
        // gh accepts an alias under a command only where it runs nothing of
        // its own; asked of every command at the top and every one with
        // commands under it, the others being commands that run.
        const parentOfSome = parent.length === 0 || paths.some((other) => other.startsWith(`${path} `));
        if (!parentOfSome) {
          assert.equal(isGroup(path.split(' ')), false, path);
          continue;
        }
        const nests = (await gh('alias', 'set', `${path} zzq`, 'pr view')).code === 0;
        assert.equal(isGroup(path.split(' ')), nests, `${path}: the table and gh disagree on whether an alias nests under it`);
      }
    } finally {
      await done();
    }
  });

  // A name a later gh added is asked of a gh at or above that version only:
  // an older one does not have it, and is not wrong. Each name left unasked
  // is said, with the version it waits for.
  test('every name in the table is a command gh ships, hidden ones included, a name a later gh added from that gh on', WITH_GH, async (t) => {
    const { gh, version, done } = await isolatedGh();
    try {
      const reference = listed((await gh('help', 'reference')).out);
      const known = new Set([...reference].flatMap(([path, names]) => names.map((name) => [...path.split(' ').slice(0, -1), name].join(' '))));
      const unasked = [];
      for (const path of shipped()) {
        const since = addedIn(path);
        if (since !== null && earlier(version, since)) {
          unasked.push(`${path.join(' ')} (${since})`);
          continue;
        }
        if (known.has(path.join(' '))) continue;
        // Not in the reference: hidden. gh still has help for it.
        const help = await gh('help', ...path);
        assert.doesNotMatch(help.out, /Unknown help topic|unknown command/, `${path.join(' ')} is not a command of this gh`);
      }
      if (unasked.length > 0) t.diagnostic(`gh ${version} predates, and was not asked for: ${unasked.join(', ')}`);
    } finally {
      await done();
    }
  });
});

// A name a later gh added: the table carries the version that added it, and
// a name under it takes the newest version of the names above.
describe('addedIn: which gh added a name', () => {
  test('a name gh 2.83 had carries none, by any of its names', () => {
    assert.equal(addedIn(['pr', 'view']), null);
    assert.equal(addedIn(['ext', 'remove']), null);
    assert.equal(addedIn(['api']), null);
    assert.equal(addedIn([]), null);
    assert.equal(addedIn(['frobnicate']), null);
  });

  test('a command a later gh added, every name under it, and what follows a command that runs something itself', () => {
    assert.equal(addedIn(['copilot']), '2.86.0');
    assert.equal(addedIn(['copilot', '-p', 'x']), '2.86.0');
    assert.equal(addedIn(['licenses']), '2.87.0');
    assert.equal(addedIn(['skills', 'install']), '2.90.0');
    assert.equal(addedIn(['discussion', 'create']), '2.94.0');
    assert.equal(addedIn(['repo', 'read-file']), '2.95.0');
    assert.equal(addedIn(['issue', 'artifact', 'new']), '2.103.0');
    assert.equal(addedIn(['event', 'subscription', 'ls']), '2.105.0');
  });

  test('another name a later gh gave a command it had, and a name added under a later command later still', () => {
    assert.equal(addedIn(['extension', 'uninstall']), '2.94.0');
    assert.equal(addedIn(['ext', 'uninstall']), '2.94.0');
    assert.equal(addedIn(['skill', 'list']), '2.94.0');
    assert.equal(addedIn(['skill', 'ls']), '2.94.0');
  });
});

const words = (line) => {
  const [command] = parse(line);
  return { words: [...command.globals, ...command.args], filled: [...command.filled.globals, ...command.filled.args] };
};
const at = (line) => {
  const { words: list, filled } = words(line);
  const found = commandPath(list, filled);
  return { ...found, path: found.path.map((index) => list[index]), next: found.next === null ? null : list[found.next] };
};

describe('commandPath: where gh finds the command, as cobra finds it', () => {
  test('a command gh ships, to the end of the table', () => {
    assert.deepEqual(at('gh pr view 12'), { path: ['pr', 'view'], next: null, stop: 'shipped' });
    assert.deepEqual(at('gh api repos/o/r'), { path: ['api'], next: null, stop: 'shipped' });
    assert.deepEqual(at('gh pr co 12'), { path: ['pr', 'co'], next: null, stop: 'shipped' });
    assert.deepEqual(at('gh repo autolink list'), { path: ['repo', 'autolink', 'list'], next: null, stop: 'shipped' });
    // A command that runs something of its own takes whatever follows as its own.
    assert.deepEqual(at('gh codespace ports zzq'), { path: ['codespace', 'ports'], next: null, stop: 'shipped' });
    // So does one a later gh added: gh runs it before an alias of its name.
    assert.deepEqual(at("gh copilot -p 'summarize' --allow-tool 'shell(git)'"), { path: ['copilot'], next: null, stop: 'shipped' });
    assert.deepEqual(at('gh discussion create --title x'), { path: ['discussion', 'create'], next: null, stop: 'shipped' });
    assert.deepEqual(at('gh issue artifact create 12'), { path: ['issue', 'artifact', 'create'], next: null, stop: 'shipped' });
  });

  // cobra skips the options in front of a subcommand, each but --help with
  // its value: `gh pr -R o/r merge 1` merges.
  test('past the options in front of a subcommand', () => {
    assert.deepEqual(at('gh pr -R o/r merge 1').path, ['pr', 'merge']);
    assert.deepEqual(at('gh pr --repo=o/r create').path, ['pr', 'create']);
    assert.deepEqual(at('gh pr --help merge').path, ['pr', 'merge']);
    assert.deepEqual(at('gh -R o/r pr merge 1').path, ['pr', 'merge']);
  });

  test('a word that may be an alias: at the top, and under a command that runs nothing of its own', () => {
    assert.deepEqual(at('gh p --title x'), { path: [], next: 'p', stop: 'unknown' });
    assert.deepEqual(at('gh pr m 12'), { path: ['pr'], next: 'm', stop: 'unknown' });
    assert.deepEqual(at('gh repo autolink zzq'), { path: ['repo', 'autolink'], next: 'zzq', stop: 'unknown' });
  });

  test('a group with nothing after it shows its help', () => {
    assert.deepEqual(at('gh pr'), { path: ['pr'], next: null, stop: 'group' });
    assert.deepEqual(at('gh pr -R o/r'), { path: ['pr'], next: null, stop: 'group' });
    assert.deepEqual(at('gh skill'), { path: ['skill'], next: null, stop: 'group' });
  });

  test('a word the shell fills in where gh looks for the command', () => {
    assert.equal(at('gh $(echo pr) create').stop, 'filled');
    assert.equal(at('gh pr "$SUB" 12').stop, 'filled');
    // Past the command, a word the shell fills in is an argument.
    assert.equal(at('gh pr view "$N"').stop, 'shipped');
  });
});

describe('splitWords: an expansion split as gh splits it', () => {
  const split = (text) => splitWords(text)?.map((word) => word.text) ?? null;

  test('quotes, backslashes, and nothing else of the shell', () => {
    assert.deepEqual(split('pr create --title "a b" --body \'c d\''), ['pr', 'create', '--title', 'a b', '--body', 'c d']);
    assert.deepEqual(split('a\\ b "c\\d" \'e\\f\''), ['a b', 'cd', 'e\\f']);
    assert.deepEqual(split('git push && echo done'), ['git', 'push', '&&', 'echo', 'done']);
    assert.deepEqual(split("a '' b"), ['a', '', 'b']);
    assert.deepEqual(split('  a\n\tb  '), ['a', 'b']);
  });

  test('a # at the start of a word begins a comment, to the end of its line', () => {
    assert.deepEqual(split('pr view # a note\nmore'), ['pr', 'view', 'more']);
    assert.deepEqual(split('pr view a#b'), ['pr', 'view', 'a#b']);
  });

  test('what gh cannot split runs nothing', () => {
    assert.equal(split('pr view "open'), null);
    assert.equal(split("pr view 'open"), null);
    assert.equal(split('pr view \\'), null);
  });
});

describe('expandPlain: what a plain alias runs', () => {
  const expand = (value, args, filled = args.map(() => false)) => {
    const expanded = expandPlain(value, args, filled);
    return expanded && { args: expanded.args, filled: expanded.filled };
  };

  test('the arguments after the expansion, when it has no placeholder', () => {
    assert.deepEqual(expand('pr create --draft', ['--title', 'a b']), { args: ['pr', 'create', '--draft', '--title', 'a b'], filled: [false, false, false, false, false] });
  });

  // gh puts each argument in its placeholder as text, then splits the whole:
  // `gh k 'a b'` with `config get $1` gave `config get a b`.
  test('$1 and the rest put in as text, then split', () => {
    assert.deepEqual(expand('issue list --author=$1 --label=$2', ['someone', 'bug']).args, ['issue', 'list', '--author=someone', '--label=bug']);
    assert.deepEqual(expand('config get $1', ['a b']).args, ['config', 'get', 'a', 'b']);
    // Once no $ is left, the arguments after it go at the end.
    assert.deepEqual(expand('config get $1', ['git_protocol', '--host', 'x']).args, ['config', 'get', 'git_protocol', '--host', 'x']);
  });

  test('a placeholder left without its argument runs nothing', () => {
    assert.equal(expand('pr view $1', []), null);
    assert.equal(expand('pr view $2', ['a']), null);
  });

  test('a word the shell fills in on the line stays filled where it lands', () => {
    assert.deepEqual(expand('pr create --title $1', ['$T'], [true]).filled, [false, false, false, true]);
    assert.deepEqual(expand('pr create', ['--title', '$T'], [false, true]).filled, [false, false, false, true]);
  });
});

describe('aliasFor: the alias a command names', () => {
  const aliases = new Map([['p', 'pr create'], ['pr m', 'pr merge'], ['"issue"  mine', 'issue list'], ['extension z', 'pr view']]);

  test('by its words, split as gh splits the name', () => {
    assert.deepEqual(aliasFor(aliases, ['p']), ['pr create']);
    assert.deepEqual(aliasFor(aliases, ['pr', 'm']), ['pr merge']);
    assert.deepEqual(aliasFor(aliases, ['issue', 'mine']), ['issue list']);
    assert.deepEqual(aliasFor(aliases, ['q']), []);
  });

  // gh hangs the alias under the command its name finds, whatever other
  // name of it the line uses.
  test('under a command named by another of its names', () => {
    assert.deepEqual(aliasFor(aliases, ['ext', 'z']), ['pr view']);
  });
});
