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

// Tests for lib/hooks/resolve.js: a command line read as git runs it, with
// the configuration it runs with, read where it runs.
//
// Against real repositories and a real git: the configuration is git's to
// read — files, includes, -c, GIT_CONFIG_* — and a fake would only confirm
// what the fake believes. The person's own configuration stays out: every
// read here gets a global file of the suite's and no system one.
//
// A path goes into a command line through sh(): the gate reads a line as a
// POSIX shell does, where a backslash escapes, and a Windows path written
// bare — C:\Users\… — names another place, which does not exist.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { expansions, resolve } from '../lib/hooks/resolve.js';
import { cleanup, git, initRepo, sh } from './helpers/repo-fixture.js';

const run = promisify(execFile);

let scratch;
let globalFile;
let env;
let repo;
let other;

before(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'pdkit-resolve-'));
  globalFile = join(scratch, 'global.gitconfig');
  await writeFile(globalFile, '');
  env = { ...process.env, GIT_CONFIG_GLOBAL: globalFile, GIT_CONFIG_NOSYSTEM: '1' };

  repo = await initRepo('pdkit-resolve-repo-');
  await git(['checkout', '-q', '-b', 'feature'], repo);
  await git(['remote', 'add', 'origin', 'https://example.com/someone/project.git'], repo);
  await git(['config', 'alias.st', 'status'], repo);

  other = await initRepo('pdkit-resolve-other-');
  await git(['config', 'alias.p', 'push'], other);
});

after(async () => {
  await cleanup(scratch, repo, other);
});

/** A runner that counts what it runs, then runs it. */
function counting() {
  const calls = [];
  const exec = (file, args, options) => {
    calls.push(args);
    return run(file, args, options);
  };
  return { exec, calls };
}

const reading = (line, options = {}) => resolve(line, { cwd: repo, env, ...options });
const shape = (command) => [command.program, ...command.args].join(' ');

describe('what reading costs', () => {
  // The gate runs on every command a session runs.
  test('a builtin reads nothing', async () => {
    const { exec, calls } = counting();
    const commands = await reading('git status && git diff --stat && git log -1 && pnpm test', { exec });
    assert.deepEqual(calls, []);
    assert.deepEqual(commands.map(shape), ['git status', 'git diff --stat', 'git log -1', 'pnpm test']);
  });

  test('a subcommand that may be an alias reads the configuration once', async () => {
    const { exec, calls } = counting();
    const commands = await reading('git st && git st -s', { exec });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(-4), ['config', '-z', '--get-regexp', '^((alias|branch|push|remote|url|credential)\\.|core\\.sshcommand$)']);
    assert.deepEqual(commands.map(shape), ['git status', 'git status -s']);
    assert.deepEqual(commands[0].via, [{ alias: 'st', value: 'status', shell: false, readsArguments: false }]);
  });

  test('an unknown subcommand with no alias stays what it is', async () => {
    const [command] = await reading('git frobnicate');
    assert.equal(shape(command), 'git frobnicate');
    assert.equal(command.unread, undefined);
    assert.equal(command.via, undefined);
  });
});

describe('where an alias is defined', () => {
  test('-c on the line', async () => {
    const [command] = await reading('git -c alias.p=push p origin feature');
    assert.equal(shape(command), 'git push origin feature');
    assert.equal(command.via[0].alias, 'p');
  });

  test('the repository’s configuration, and one -C points at', async () => {
    assert.equal(shape((await reading('git p origin x', { cwd: other }))[0]), 'git push origin x');
    assert.equal(shape((await reading(`git -C ${sh(other)} p origin x`))[0]), 'git push origin x');
    assert.equal(shape((await reading('git p origin x'))[0]), 'git p origin x');
  });

  test('a global file the line names', async () => {
    const file = join(scratch, 'elsewhere.gitconfig');
    await writeFile(file, '[alias]\n\tp = push --force\n');
    assert.equal(shape((await reading(`GIT_CONFIG_GLOBAL=${sh(file)} git p origin x`))[0]), 'git push --force origin x');
  });

  test('GIT_CONFIG_COUNT and GIT_CONFIG_PARAMETERS in front of the command', async () => {
    const counted = await reading('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p origin x');
    assert.equal(shape(counted[0]), 'git push origin x');
    const parameters = await reading("GIT_CONFIG_PARAMETERS=\"'alias.p'='push --mirror'\" git p origin");
    assert.equal(shape(parameters[0]), 'git push --mirror origin');
    const wrapped = await reading('env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p origin x');
    assert.ok(wrapped.some((command) => shape(command) === 'git push origin x'));
  });

  test('--config-env, with the variable in front of the command', async () => {
    assert.equal(shape((await reading('V=push git --config-env=alias.p=V p origin x'))[0]), 'git push origin x');
  });
});

describe('what an alias expands to', () => {
  test('a chain, each step kept', async () => {
    const [command] = await reading('git -c alias.a=b -c alias.b=push a origin x');
    assert.equal(shape(command), 'git push origin x');
    assert.deepEqual(command.via.map((step) => step.alias), ['a', 'b']);
  });

  test('a ! alias is the shell command it runs, with the arguments after it', async () => {
    const commands = await reading("git -c 'alias.ship=!git fetch && git push --force' ship origin x");
    assert.deepEqual(commands.map(shape), ['git fetch', 'git push --force origin x']);
    assert.deepEqual(commands[1].via, [{ alias: 'ship', value: '!git fetch && git push --force', shell: true, readsArguments: false }]);
  });

  test('a ! alias that reads its arguments says so', async () => {
    const commands = await reading("git -c 'alias.ship=!f() { git push \"$@\"; }; f' ship --force origin x");
    const push = commands.find((command) => command.args[0] === 'push');
    assert.ok(push.args.includes('--force'));
    assert.equal(push.via[0].readsArguments, true);
  });

  // The shell a ! alias starts inherits the -c of the git that started it.
  test('a ! alias that calls an alias of the same line', async () => {
    const commands = await reading("git -c alias.p=push -c 'alias.sh=!git p origin x' sh");
    assert.deepEqual(commands.map(shape), ['git push origin x']);
    assert.deepEqual(commands[0].via.map((step) => step.alias), ['sh', 'p']);
  });

  test('the text each alias expanded to, as a command line, for the scope of the line', async () => {
    const commands = await reading("git -c 'alias.ship=!cd /elsewhere && git push' ship");
    assert.deepEqual(expansions(commands), ['cd /elsewhere && git push']);
    assert.deepEqual(expansions(await reading('git -c alias.p=push p origin x')), ['git push']);
    assert.deepEqual(expansions(await reading('git status')), []);
  });
});

// Failing closed: where the configuration a command runs with cannot be read,
// the command is marked, and the rules refuse it if it is a push or may be an
// alias of one. A builtin is never marked.
describe('what cannot be read', () => {
  let broken;

  before(async () => {
    broken = await initRepo('pdkit-resolve-broken-');
    await writeFile(join(broken, '.git', 'config'), '[core\n\tbroken\n');
  });

  after(async () => {
    await cleanup(broken);
  });

  test('a configuration git cannot parse: an alias and a push are unread, a builtin is not', async () => {
    const commands = await resolve('git st; git push origin x; git status', { cwd: broken, env });
    assert.match(commands[0].unread, /could not be read/);
    assert.match(commands[1].unread, /could not be read/);
    assert.equal(commands[2].unread, undefined);
  });

  test('--config-env naming a variable the gate cannot see', async () => {
    const [command] = await reading('git --config-env=alias.p=NOT_SET_HERE p origin x');
    assert.match(command.unread, /could not be read/);
  });

  test('an alias chain past the bound', async () => {
    const [command] = await reading('git -c alias.a=b -c alias.b=a a');
    assert.match(command.unread, /alias/);
  });

  test('a variable set for the commands after it rather than in front of one', async () => {
    const commands = await reading('export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push; git p origin x; git status');
    const p = commands.find((command) => command.args[0] === 'p');
    assert.match(p.unread, /GIT_CONFIG_COUNT/);
    assert.equal(commands.find((command) => command.args[0] === 'status').unread, undefined);
  });

  test('a value in front of the command the shell fills in', async () => {
    const [command] = await reading('GIT_CONFIG_GLOBAL=$HOME/x.gitconfig git p origin x');
    assert.match(command.unread, /GIT_CONFIG_GLOBAL/);
  });

  test('a subcommand the shell fills in', async () => {
    const [command] = await reading('git $SUBCOMMAND origin x');
    assert.match(command.unread, /\$SUBCOMMAND/);
  });

  // A substitution left no word behind: `git $(echo push) origin x` read as
  // `git origin x`, a subcommand that may be an alias of nothing.
  test('a subcommand a substitution fills in', async () => {
    for (const line of ['git $(echo push) origin x', 'git `echo push` origin x', 'git "$(echo push)" origin x']) {
      const command = (await reading(line)).find((each) => each.program === 'git' && each.args[0] !== 'echo');
      assert.match(command.unread, /fills in/, line);
    }
  });

  // What the shell fills in is read the same way everywhere: by the word the
  // parser marked, not by a $ in the text.
  test('a value the shell fills in where git reads its configuration from', async () => {
    for (const line of ['git -C "$D" p origin x', 'GIT_DIR="$(pwd)/.git" git p', "GIT_CONFIG_GLOBAL=`echo x` git p"]) {
      const [command] = await reading(line);
      assert.match(command.unread ?? '', /fills in/, line);
    }
    // In single quotes a $ is a character, and git reads it as one.
    const file = join(scratch, '$literal.gitconfig');
    await writeFile(file, '[alias]\n\tp = push\n');
    const [literal] = await reading(`GIT_CONFIG_GLOBAL='${file}' git p origin x`);
    assert.equal(shape(literal), 'git push origin x');
  });
});

// A command a shell's -c string, eval or a wrapper runs, read where it runs
// with what is in front of it.
describe('a command another program runs', () => {
  test('an alias inside a shell is expanded', async () => {
    const commands = await reading("bash -c 'git -c alias.p=push p origin x'");
    assert.ok(commands.some((command) => shape(command) === 'git push origin x'));
  });

  test('the variables in front of the shell reach the command inside it', async () => {
    const commands = await reading("GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push bash -c 'git p origin x'");
    assert.ok(commands.some((command) => shape(command) === 'git push origin x'));
  });

  test('a variable the string exports for the commands after it', async () => {
    const commands = await reading("bash -c 'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push; git p origin x'");
    assert.match(commands.find((command) => command.args[0] === 'p').unread, /GIT_CONFIG_COUNT/);
  });

  test('a wrapper that runs it in another directory', async () => {
    const commands = await reading(`env -C ${sh(other)} git p origin x`);
    assert.match(commands.find((command) => command.program === 'git').unread, /directory/);
    // A builtin reads nothing, there as anywhere.
    assert.equal((await reading(`env -C ${sh(other)} git status`)).find((command) => command.program === 'git').unread, undefined);
  });
});

// git runs commands of its own: an option names one, a setting given on the
// line does, a variable in front of it does. Each is read as the line git
// runs, by the same parser, with what it takes from the git that runs it.
describe('what git runs from its options and settings', () => {
  const runnerSteps = (command) => (command.via ?? []).filter((step) => step.runner);

  test('a command an option names is read as one, and says what ran it', async () => {
    const commands = await reading('git rebase --exec "git -c alias.p=push p origin x" main');
    const push = commands.find((command) => command.args[0] === 'push');
    assert.equal(shape(push), 'git push origin x');
    const [step] = runnerSteps(push);
    assert.equal(step.runner, 'git rebase --exec');
    assert.equal(step.value, 'git -c alias.p=push p origin x');
    assert.match(step.how, /once for each commit it replays/);
    // The rebase itself is read as before.
    assert.equal(shape(commands[0]), 'git rebase --exec git -c alias.p=push p origin x main');
  });

  test('a setting on the line, a variable in front of the command, and one the line sets for the commands after it', async () => {
    for (const line of [
      "git -c core.pager='git push origin x' log",
      "GIT_EDITOR='git push origin x' git commit",
      "export GIT_PAGER='git push origin x'; git log",
      "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0='git push origin x'; git log",
    ]) {
      const push = (await reading(line)).find((command) => command.args[0] === 'push');
      assert.ok(push, line);
      assert.equal(runnerSteps(push).length, 1, line);
    }
  });

  // git hands a command it runs its -c, as GIT_CONFIG_PARAMETERS: an alias
  // set on the outer git is the inner one's.
  test('what it runs takes the -c and the variables of the git that runs it', async () => {
    const commands = await reading('git -c alias.p=push rebase --exec "git p origin x" main');
    assert.ok(commands.some((command) => shape(command) === 'git push origin x'));
    const counted = await reading('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git rebase -x "git p origin x" main');
    assert.ok(counted.some((command) => shape(command) === 'git push origin x'));
  });

  test('an alias that expands to one', async () => {
    const commands = await reading(`git -c 'alias.r=rebase --exec "git push origin x"' r main`);
    assert.ok(commands.some((command) => shape(command) === 'git push origin x' && runnerSteps(command).length === 1));
  });

  // Read once: a command inherits the -c of the git that runs it, and a pager
  // that is git would read itself again for ever.
  test('each once, whatever runs it again', async () => {
    const commands = await reading("git -c core.pager='git log' log");
    assert.deepEqual(commands.map(shape), ['git log', 'git log']);
  });

  test('in each submodule, where the gate does not read the configuration', async () => {
    const commands = await reading('git submodule foreach "git push origin x"');
    const push = commands.find((command) => command.args[0] === 'push');
    assert.match(push.unread, /each submodule/);
    // A builtin reads nothing, there as anywhere.
    assert.equal((await reading('git submodule foreach "git status"')).find((command) => command.args[0] === 'status').unread, undefined);
  });

  test('reading it starts no process for a builtin', async () => {
    const { exec, calls } = counting();
    await reading('git rebase --exec "npm test" main && git -c core.pager=less log && GIT_EDITOR=vim git commit', { exec });
    assert.deepEqual(calls, []);
  });

  test('what cannot be read is unread, and core.hooksPath is said', async () => {
    assert.match((await reading('git --config-env=core.pager=V log'))[0].unread, /--config-env/);
    assert.equal((await reading('git -c core.hooksPath=/dev/null commit -m x'))[0].hooksPath, '/dev/null');
    assert.equal((await reading('git commit -m x'))[0].hooksPath, undefined);
  });

  test('the text of each, as a command line, for the scope of the line', async () => {
    assert.deepEqual(expansions(await reading('git rebase --exec "cd /elsewhere && git push" main')), ['cd /elsewhere && git push']);
  });

  test('commands git runs inside commands git runs, eight deep, and no further', async () => {
    let line = 'git push origin x';
    for (let depth = 0; depth < 10; depth += 1) line = `git rebase --exec ${JSON.stringify(line)} main`;
    const commands = await reading(line);
    assert.ok(commands.some((command) => /deep/.test(command.unread ?? '')));
  });
});

// A line that changes directory may run git where the configuration differs
// from the directory it starts in. The gate reads every directory the line
// names and holds them to one answer.
describe('a line that changes directory', () => {
  test('the same configuration in each: read once in each, and expanded', async () => {
    const commands = await reading(`cd ${sh(join(repo, '.git'))} && git st`);
    assert.equal(shape(commands.find((command) => command.program === 'git')), 'git status');
  });

  // Said as the two answers, not only as a move: "changes directory" alone
  // is also what a move to a directory that does not exist says.
  test('an alias defined in only one of them', async () => {
    const commands = await reading(`cd ${sh(other)} && git p origin x`);
    assert.match(commands.find((command) => command.program === 'git').unread, /changes directory, and git p is no alias in one directory and push in another/);
  });

  test('a directory the gate cannot name', async () => {
    for (const line of ['cd $DIR && git p', 'cd - && git p', 'pushd /tmp && popd && git p']) {
      const commands = await reading(line);
      assert.match(commands.find((command) => command.program === 'git').unread, /directory/, line);
    }
  });

  // `git clone -c alias.p=push <url> r && cd r && git p`: the directory, and
  // the configuration git will read there, are made by the line itself.
  test('a directory that does not exist yet, where git will read what the line wrote', async () => {
    const commands = await reading('git clone -c alias.p=push https://example.com/x.git fresh && cd fresh && git p origin x');
    assert.match(commands.find((command) => command.args[0] === 'p').unread, /does not exist/);
  });

  test('a builtin after it reads nothing', async () => {
    const { exec, calls } = counting();
    await reading('cd $DIR && git status', { exec });
    assert.deepEqual(calls, []);
  });
});

// gh runs a command as gh dispatches it: a command it ships, or an alias, at
// the top or under a group, or an extension. The aliases are gh's to read —
// here a stand-in for gh answers `gh alias list` as gh prints it.
describe('a gh command read as gh runs it', () => {
  /** A gh that answers `gh alias list` with `printed`, and counts what it is asked. */
  function ghSays(printed, error = null) {
    const calls = [];
    const ghExec = (file, args, options, callback) => {
      calls.push({ args, env: options.env });
      queueMicrotask(() => callback(error, printed, ''));
      return { stdin: { end() {} } };
    };
    return { ghExec, calls };
  }

  const ALIASES = [
    "a: b",
    "b: pr merge --squash",
    "co: pr checkout",
    "copilot: pr view",
    "discussion: pr view",
    "e: pr view $1 --json title",
    "extension uninstall: pr merge",
    "issue mine: issue list --mention @me",
    "loop1: loop2",
    "loop2: loop1",
    "p: pr create --head DESKTOP-1/x",
    "pr m: pr merge",
    "repo read-file: pr merge",
    "ship: '!git push --force \"$1\" main'",
    "sync: '!git fetch && gh pr view 1'",
    '',
  ].join('\n');

  const reading = (line, gh = ghSays(ALIASES), options = {}) => resolve(line, { cwd: repo, env, ghExec: gh.ghExec, ...options });

  test('a command gh ships reads nothing', async () => {
    const gh = ghSays(ALIASES);
    const commands = await reading('gh pr view 12 && gh api repos/o/r && gh run list && gh pr co 12 && gh', gh);
    assert.deepEqual(gh.calls, []);
    assert.deepEqual(commands.map(shape), ['gh pr view 12', 'gh api repos/o/r', 'gh run list', 'gh pr co 12', 'gh']);
  });

  test('an alias: read once, and judged as what it runs', async () => {
    const gh = ghSays(ALIASES);
    const commands = await reading('gh p --title x && gh co 12', gh);
    assert.equal(gh.calls.length, 1);
    assert.deepEqual(gh.calls[0].args, ['alias', 'list']);
    assert.deepEqual(commands.map(shape), ['gh pr create --head DESKTOP-1/x --title x', 'gh pr checkout 12']);
    assert.deepEqual(commands[0].via, [{ alias: 'p', value: 'pr create --head DESKTOP-1/x', shell: false, readsArguments: false, program: 'gh' }]);
  });

  test('an alias under a group, and its arguments, flags in front included', async () => {
    assert.deepEqual((await reading('gh pr m 12')).map(shape), ['gh pr merge 12']);
    assert.deepEqual((await reading('gh pr -R o/r m 12')).map(shape), ['gh pr merge -R o/r 12']);
    assert.deepEqual((await reading('gh -R o/r p')).map(shape), ['gh pr create --head DESKTOP-1/x -R o/r']);
    assert.deepEqual((await reading('gh issue mine')).map(shape), ['gh issue list --mention @me']);
  });

  test('$1 put in as gh puts it', async () => {
    assert.deepEqual((await reading('gh e 12')).map(shape), ['gh pr view 12 --json title']);
  });

  test('a chain, each step kept', async () => {
    const [command] = await reading('gh a 12');
    assert.equal(shape(command), 'gh pr merge --squash 12');
    assert.deepEqual(command.via.map((step) => step.alias), ['a', 'b']);
  });

  test('a shell alias is the line sh runs, its arguments at its positional parameters only', async () => {
    const commands = await reading('gh ship origin');
    assert.deepEqual(commands.map(shape), ['git push --force origin main']);
    assert.equal(commands[0].via[0].readsArguments, true);
    assert.equal(commands[0].via[0].shell, true);
    // No argument is appended to the line: gh hands them to sh as $1 and on.
    assert.deepEqual((await reading('gh sync --force')).map(shape), ['git fetch', 'gh pr view 1']);
  });

  test('what an alias expands to, as a command line, for the scope of the line', async () => {
    assert.deepEqual(expansions(await reading('gh p')), ['gh pr create --head DESKTOP-1/x']);
    assert.deepEqual(expansions(await reading('gh ship origin')), ['git push --force "$1" main']);
  });

  test('flags in front of a subcommand gh ships are read past', async () => {
    assert.deepEqual((await reading('gh pr -R o/r merge 1')).map(shape), ['gh pr merge -R o/r 1']);
    assert.deepEqual((await reading('gh pr --repo=o/r create --head x')).map(shape), ['gh pr create --repo=o/r --head x']);
  });

  // An extension is a program gh runs for `gh <name>`, which the gate cannot
  // read; a name that is neither a command gh ships nor an alias is one, or
  // nothing gh runs.
  test('a name that is neither gh’s nor an alias, at the top, is unread', async () => {
    const [command] = await reading('gh frobnicate --all');
    assert.match(command.unread, /extension/);
    assert.match((await reading('gh extension exec frobnicate'))[0].unread, /extension/);
    assert.match((await reading('gh ext exec frobnicate'))[0].unread, /extension/);
  });

  test('a name under a group that is neither gh’s nor an alias stays what it is: gh runs no extension there', async () => {
    const [command] = await reading('gh pr frobnicate');
    assert.equal(shape(command), 'gh pr frobnicate');
    assert.equal(command.unread, undefined);
  });

  // A command a later gh added runs before an alias of its name on a gh that
  // ships it, and the alias runs on a gh before it. At the top a rule refuses
  // it either way, and nothing is read. Under a group an older gh runs the
  // alias, and the gate does not know which gh this is.
  test('a command a later gh added at the top reads nothing, an alias of its name aside', async () => {
    const gh = ghSays(ALIASES);
    const commands = await reading("gh copilot -p 'x' && gh discussion view 1", gh);
    assert.deepEqual(gh.calls, []);
    assert.deepEqual(commands.map(shape), ['gh copilot -p x', 'gh discussion view 1']);
    assert.ok(commands.every((command) => command.unread === undefined && command.via === undefined));
  });

  test('one under a group is read as gh ships it, and unread where an alias of its name stands, by any name of the group', async () => {
    const gh = ghSays(ALIASES);
    const [plain] = await reading('gh repo read-dir src', gh);
    assert.equal(shape(plain), 'gh repo read-dir src');
    assert.equal(plain.unread, undefined);
    assert.equal(gh.calls.length, 1, 'the aliases are read, once');
    const [shadowed] = await reading('gh repo read-file README.md');
    assert.equal(shape(shadowed), 'gh repo read-file README.md');
    assert.match(shadowed.unread, /gh repo read-file is a command gh ships from 2\.95\.0 on, and gh's configuration sets an alias of that name/);
    assert.match((await reading('gh ext uninstall o/gh-x'))[0].unread, /from 2\.94\.0 on/);
    // What cannot be read of the aliases refuses it, as it refused a name gh did not ship.
    assert.match((await reading('gh repo read-dir src', ghSays('', Object.assign(new Error('gone'), { code: 1 }))))[0].unread, /could not be read/);
  });

  test('what cannot be read is unread', async () => {
    assert.match((await reading('gh loop1'))[0].unread, /aliases/);
    assert.match((await reading('gh $(echo pr) create'))[0].unread, /fills in/);
    assert.match((await reading('gh pr "$SUB" 12'))[0].unread, /fills in/);
    assert.match((await reading('gh p', ghSays('', Object.assign(new Error('gone'), { code: 1 }))))[0].unread, /could not be read/);
  });

  test('the configuration gh reads: what is set in front of the command, and what the shell fills in there', async () => {
    const gh = ghSays(ALIASES);
    await reading('GH_CONFIG_DIR=/elsewhere/gh gh p', gh);
    assert.equal(gh.calls[0].env.GH_CONFIG_DIR, '/elsewhere/gh');
    assert.match((await reading('GH_CONFIG_DIR=$D gh p'))[0].unread, /GH_CONFIG_DIR/);
    const exported = await reading('export GH_CONFIG_DIR=/x; gh p');
    assert.match(exported.find((command) => command.program === 'gh').unread, /GH_CONFIG_DIR/);
    // A command gh ships reads nothing, whatever is in front of it.
    assert.equal((await reading('GH_CONFIG_DIR=$D gh pr view 1'))[0].unread, undefined);
  });

  test('a word the shell fills in, put in by an alias, stays filled', async () => {
    const [command] = await reading('gh e "$N"');
    assert.deepEqual(command.filled.args, [false, false, true, false, false]);
  });
});

describe('the configuration a push is sent with', () => {
  let pushing;

  before(async () => {
    pushing = await initRepo('pdkit-resolve-push-');
    await git(['checkout', '-q', '-b', 'feature'], pushing);
    await git(['remote', 'add', 'origin', 'https://example.com/someone/project.git'], pushing);
    await git(['config', 'remote.origin.push', '+HEAD:refs/heads/forced'], pushing);
    await git(['config', 'push.default', 'upstream'], pushing);
    await git(['config', 'branch.feature.remote', 'origin'], pushing);
    await git(['config', 'branch.feature.merge', 'refs/heads/main'], pushing);
    await mkdir(join(pushing, '.git', 'remotes'), { recursive: true });
    await writeFile(join(pushing, '.git', 'remotes', 'legacy'), 'URL: https://example.com/x.git\nPush: +HEAD:refs/heads/x\n');
  });

  after(async () => {
    await cleanup(pushing);
  });

  test('the settings of the remote it goes to, and the branch HEAD is on', async () => {
    const [command] = await resolve('git push', { cwd: pushing, env });
    assert.equal(command.unread, undefined);
    assert.equal(command.push.branch, 'feature');
    assert.deepEqual(command.push.settings, [{ remote: 'origin', key: 'push', value: '+HEAD:refs/heads/forced' }]);
  });

  // A worktree shares the configuration; HEAD differs. A push that names its
  // branch is the same push from either place, and one that does not lands on
  // whichever branch HEAD is on where it runs.
  test('a line that moves into another tree of the repository: the branch it names decides', async () => {
    const tree = join(scratch, 'pushing-tree');
    await git(['commit', '-q', '--allow-empty', '-m', 'x'], pushing);
    await git(['config', '--unset', 'remote.origin.push'], pushing);
    await git(['worktree', 'add', '-q', '-b', 'other-branch', tree], pushing);
    try {
      const named = await resolve(`cd ${sh(tree)} && git push origin other-branch`, { cwd: pushing, env });
      const push = named.find((command) => command.program === 'git');
      assert.equal(push.unread, undefined, push.unread);

      const plain = await resolve(`cd ${sh(tree)} && git push`, { cwd: pushing, env });
      assert.match(plain.find((command) => command.program === 'git').unread, /lands on main from .* and on other-branch from /);
    } finally {
      await git(['worktree', 'remove', '--force', tree], pushing);
      await git(['config', 'remote.origin.push', '+HEAD:refs/heads/forced'], pushing);
    }
  });

  test('a push to a remote defined by a file under .git/remotes is unread', async () => {
    const [command] = await resolve('git push legacy', { cwd: pushing, env });
    assert.match(command.unread, /\.git\/remotes|remotes\/legacy|legacy/);
  });

  test('read where -C points', async () => {
    const [command] = await reading(`git -C ${sh(pushing)} push`);
    assert.equal(command.push.branch, 'feature');
  });

  test('-c on the line is read with it', async () => {
    const [command] = await reading('git -c remote.origin.mirror=true push');
    assert.deepEqual(command.push.settings, [{ remote: 'origin', key: 'mirror', value: 'true' }]);
  });

  test('a push an alias expands to is sent with the configuration too', async () => {
    const [command] = await resolve('git -c alias.p=push p', { cwd: pushing, env });
    assert.equal(command.args[0], 'push');
    assert.equal(command.push.settings[0].value, '+HEAD:refs/heads/forced');
  });

  // A push runs the ssh command, the credential helpers and the receive-pack
  // its configuration gives it. They are read from the configuration the push
  // reads anyway, at no process more, and judged as what git runs.
  test('what the push runs from its configuration, read with it', async () => {
    const tree = await initRepo('pdkit-resolve-runs-');
    try {
      await git(['remote', 'add', 'origin', 'https://example.com/someone/project.git'], tree);
      await git(['config', 'core.sshCommand', 'git push origin elsewhere'], tree);
      await git(['config', 'credential.helper', '!gh pr comment 1 --body x'], tree);
      await git(['config', 'remote.origin.receivepack', 'git-receive-pack --strict'], tree);
      const { exec, calls } = counting();
      const commands = await resolve('git push origin main', { cwd: tree, env, exec });
      const ran = (text) => commands.find((command) => (command.via ?? []).some((step) => step.runner && step.value === text));
      assert.equal(shape(ran('git push origin elsewhere')), 'git push origin elsewhere');
      assert.equal(shape(ran('gh pr comment 1 --body x')), 'gh pr comment 1 --body x');
      assert.ok(ran('git-receive-pack --strict'));
      assert.equal(calls.filter((args) => args.includes('--get-regexp')).length, 1);

      // A builtin reads none of them: that would cost a process for every git
      // status.
      const before = calls.length;
      const log = await resolve('git log -1', { cwd: tree, env, exec });
      assert.deepEqual(log.map(shape), ['git log -1']);
      assert.equal(calls.length, before);
    } finally {
      await cleanup(tree);
    }
  });

  test('upstream mode: the branch it sends to', async () => {
    const plain = await initRepo('pdkit-resolve-upstream-');
    try {
      await git(['checkout', '-q', '-b', 'feature'], plain);
      await git(['remote', 'add', 'origin', 'https://example.com/someone/project.git'], plain);
      await git(['config', 'push.default', 'upstream'], plain);
      await git(['config', 'branch.feature.remote', 'origin'], plain);
      await git(['config', 'branch.feature.merge', 'refs/heads/main'], plain);
      const [command] = await resolve('git push', { cwd: plain, env });
      assert.deepEqual(command.push.targets, ['main']);
    } finally {
      await cleanup(plain);
    }
  });
});
