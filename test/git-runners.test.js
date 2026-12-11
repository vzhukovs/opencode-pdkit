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

// Tests for lib/hooks/git-runners.js: the commands git runs that a line gives
// it — an option of a subcommand, a setting, a variable in front — and how
// git runs each.
//
// Each form was a push no rule matched: `git rebase --exec "git push --force
// origin main" main`, `git -c core.pager='git push --force …' log`. The last
// block holds the readings to the git the suite runs on: git runs a marker
// command from each form, and the gate has to read the text git ran.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parse } from '../lib/hooks/command-parse.js';
import { gitRuns, parameters, settingRuns } from '../lib/hooks/git-runners.js';

/** The commands git runs from the first git command of a line, as texts. */
const texts = (line, exported) => gitRuns(parse(line).find((command) => command.program === 'git'), exported).runs.map((run) => run.text);
const read = (line, exported) => gitRuns(parse(line).find((command) => command.program === 'git'), exported);

describe('an option of a subcommand', () => {
  test('git rebase --exec, in every spelling git takes', () => {
    for (const line of [
      'git rebase --exec "npm test" main',
      'git rebase --exec="npm test" main',
      'git rebase -x "npm test" main',
      "git rebase '-xnpm test' main",
      'git rebase -qx "npm test" main',
      'git rebase --ex "npm test" main',
      'git rebase main --exec "npm test"',
    ]) {
      assert.deepEqual(texts(line), ['npm test'], line);
    }
    assert.deepEqual(texts('git rebase --exec "npm test" --exec "npm run lint" main'), ['npm test', 'npm run lint']);
    assert.match(read('git rebase -x "npm test" main').runs[0].how, /once for each commit it replays, with HEAD detached/);
  });

  // -x is rebase's and difftool's; cherry-pick's -x appends a line, and log's
  // -O names an order file.
  test('a letter means a command only for the subcommand whose it is', () => {
    assert.deepEqual(texts('git cherry-pick -x main'), []);
    assert.deepEqual(texts('git log -Oorder.txt'), []);
    assert.deepEqual(texts('git rebase main'), []);
    assert.deepEqual(texts('git rebase -- --exec'), []);
  });

  test('git difftool --extcmd, and the files git puts after it', () => {
    for (const line of ['git difftool --extcmd "meld" -y', 'git difftool -x meld -y', 'git difftool --extcmd=meld', "git difftool -y '-xmeld'"]) {
      assert.deepEqual(texts(line), ['meld'], line);
    }
    assert.match(read('git difftool -x meld').runs[0].how, /once for each file it compares, with the two versions after it/);
  });

  // grep's pager is an optional value, joined to the option or nothing: the
  // word after a bare -O is the pattern.
  test('git grep -O, only joined to its value', () => {
    assert.deepEqual(texts("git grep '-Ovim' needle"), ['vim']);
    assert.deepEqual(texts('git grep --open-files-in-pager=vim needle'), ['vim']);
    assert.deepEqual(texts('git grep --open=vim needle'), ['vim']);
    assert.deepEqual(texts('git grep -O needle'), []);
    assert.deepEqual(texts('git grep --open-files-in-pager needle'), []);
  });

  test('git filter-branch, each filter and its setup', () => {
    assert.deepEqual(
      texts("git filter-branch --env-filter 'a' --tree-filter=b --index-filter c --parent-filter d --msg-filter e --commit-filter f --tag-name-filter g --setup h -- --all"),
      ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
    );
  });

  // One word is a shell command line; several are a command whose first word
  // the shell reads, the rest its arguments, as git runs a ! alias. It runs
  // in each submodule, a repository of its own.
  test('git submodule foreach, as one line or as words, in each submodule', () => {
    assert.deepEqual(texts('git submodule foreach "git pull --ff-only"'), ['git pull --ff-only']);
    assert.deepEqual(texts('git submodule --quiet foreach --recursive -q "git status"'), ['git status']);
    assert.deepEqual(texts("git submodule foreach 'git log -1' --oneline"), ["git log -1 '--oneline'"]);
    const [run] = read('git submodule foreach "git status"').runs;
    assert.equal(run.elsewhere, true);
    assert.match(run.how, /in each submodule/);
    assert.deepEqual(texts('git submodule update --init'), []);
  });

  // bisect run quotes each word: one word with a ; in it is one program name.
  test('git bisect run, its words a command as written', () => {
    assert.deepEqual(texts('git bisect run npm test'), ["'npm' 'test'"]);
    assert.deepEqual(texts('git bisect run "npm test; true"'), ["'npm test; true'"]);
    assert.deepEqual(parse(texts('git bisect run git push --force origin main')[0]).map((command) => [command.program, ...command.args].join(' ')), [
      'git push --force origin main',
    ]);
  });

  test('the program a remote on this machine is reached with', () => {
    for (const [line, text] of [
      ['git push --receive-pack=rp /srv/r main', 'rp'],
      ['git push --exec rp /srv/r main', 'rp'],
      ['git fetch --upload-pack up /srv/r', 'up'],
      ['git pull --upload-pack=up /srv/r main', 'up'],
      ['git ls-remote --exec=up /srv/r', 'up'],
      ['git clone -u up /srv/r x', 'up'],
      ['git clone --upload-pack=up /srv/r x', 'up'],
      ['git fetch-pack --upload-pack=up /srv/r', 'up'],
      ['git archive --remote /srv/r --exec up HEAD', 'up'],
    ]) {
      assert.deepEqual(texts(line), [text], line);
    }
  });

  test('a word the shell fills in taints what git runs', () => {
    const [run] = read('git rebase --exec "$CMD" main').runs;
    assert.equal(run.text, '$CMD');
    assert.equal(run.taint, true);
    assert.equal(read('git rebase --exec "npm test" main').runs[0].taint, false);
  });
});

describe('a setting given on the line', () => {
  test('every key git runs as a command, in any case', () => {
    for (const key of [
      'core.pager',
      'Core.Pager',
      'pager.log',
      'core.editor',
      'sequence.editor',
      'core.sshCommand',
      'diff.external',
      'diff.drv.command',
      'diff.drv.textconv',
      'merge.drv.driver',
      'filter.drv.clean',
      'filter.drv.smudge',
      'filter.drv.process',
      'core.fsmonitor',
      'difftool.mine.cmd',
      'mergetool.mine.cmd',
      'remote.origin.receivepack',
      'remote.origin.uploadpack',
    ]) {
      assert.deepEqual(texts(`git -c '${key}=run it' status`), ['run it'], key);
    }
  });

  test('a boolean is no command: pager.<cmd> and core.fsmonitor', () => {
    for (const value of ['true', 'false', 'yes', 'off', '1', '0', '']) {
      assert.deepEqual(texts(`git -c pager.log=${value} log`), [], value);
      assert.deepEqual(texts(`git -c core.fsmonitor=${value} status`), [], value);
    }
    assert.deepEqual(texts('git -c pager.log log'), []);
    assert.deepEqual(texts('git -c core.pager= log'), []);
  });

  // git credential-<name> for a name, the line after ! for a shell snippet,
  // the path and its words for an absolute path; an empty one resets the list.
  test('a credential helper, as git runs it', () => {
    assert.deepEqual(texts("git -c 'credential.helper=!f() { echo x; }; f' fetch"), ['f() { echo x; }; f']);
    assert.deepEqual(texts("git -c 'credential.helper=/usr/local/bin/helper --flag' fetch"), ['/usr/local/bin/helper --flag']);
    assert.deepEqual(texts('git -c credential.helper=osxkeychain fetch'), ['git credential-osxkeychain']);
    assert.deepEqual(texts("git -c 'credential.https://example.com.helper=!h' fetch"), ['h']);
    assert.deepEqual(texts('git -c credential.helper= fetch'), []);
  });

  test('a submodule’s update command only with its !', () => {
    assert.deepEqual(texts("git -c 'submodule.mod.update=!git pull' submodule update"), ['git pull']);
    assert.deepEqual(texts('git -c submodule.mod.update=rebase submodule update'), []);
    assert.equal(read("git -c 'submodule.mod.update=!git pull' submodule update").runs[0].elsewhere, true);
  });

  test('other keys are not commands', () => {
    assert.deepEqual(texts('git -c color.ui=never -c user.name=x -c alias.st=status log'), []);
    assert.deepEqual(texts('git -c remote.origin.url=https://example.com/x.git fetch'), []);
  });

  test('--config-env, with its variable in front of the command; without, unread', () => {
    assert.deepEqual(texts('V=less git --config-env=core.pager=V log'), ['less']);
    assert.deepEqual(texts('V=less git --config-env core.pager=V log'), ['less']);
    assert.match(read('git --config-env=core.pager=V log').unread, /--config-env.*core\.pager.*V/);
    // A key that runs nothing is not the gate's to read here.
    assert.equal(read('git --config-env=user.name=V log').unread, null);
  });

  test('GIT_CONFIG_COUNT and its keys in front of the command', () => {
    assert.deepEqual(texts('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.editor GIT_CONFIG_VALUE_0=vim git commit'), ['vim']);
    assert.match(read('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="$K" GIT_CONFIG_VALUE_0=vim git commit').unread, /fills in which setting/);
  });

  test('GIT_CONFIG_PARAMETERS, in git’s quoting', () => {
    assert.deepEqual(texts(`GIT_CONFIG_PARAMETERS="'core.editor'='vim -f'" git commit`), ['vim -f']);
    assert.deepEqual(texts(`GIT_CONFIG_PARAMETERS="'core.editor=vim'" git commit`), ['vim']);
    assert.match(read(`GIT_CONFIG_PARAMETERS="'core.editor" git commit`).unread, /GIT_CONFIG_PARAMETERS/);
  });

  test('a value the shell fills in taints the command; a key it fills in is unread', () => {
    const [run] = read('git -c core.pager="$P" log').runs;
    assert.equal(run.text, '$P');
    assert.equal(run.taint, true);
    assert.match(read('git -c "$K=less" log').unread, /fills in which setting/);
  });

  // The hooks of another directory, or none: not a command line, and the
  // rules refuse it on the line.
  test('core.hooksPath set on the line', () => {
    assert.equal(read('git -c core.hooksPath=/dev/null commit -m x').hooksPath, '/dev/null');
    assert.equal(read('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hookspath GIT_CONFIG_VALUE_0=x git commit').hooksPath, 'x');
    assert.equal(read('git commit -m x').hooksPath, null);
  });

  test('an ext:: remote names a command, on the line or in a setting', () => {
    assert.deepEqual(texts("git -c protocol.ext.allow=always ls-remote 'ext::sh -c git% push% --force% origin% main'"), ["'sh' '-c' 'git push --force origin main'"]);
    assert.deepEqual(texts("git -c 'remote.x.url=ext::run% it here' fetch x"), ["'run it' 'here'"]);
  });
});

describe('a variable in front of the command', () => {
  test('the pagers, the editors, the ssh command, the external diff', () => {
    for (const name of ['GIT_PAGER', 'PAGER', 'GIT_EDITOR', 'VISUAL', 'EDITOR', 'GIT_SEQUENCE_EDITOR', 'GIT_SSH_COMMAND', 'GIT_EXTERNAL_DIFF']) {
      assert.deepEqual(texts(`${name}='run it' git status`), ['run it'], name);
    }
  });

  // GIT_SSH and the askpass programs are run by their path, with no shell:
  // a program, which the gate does not read, as it reads no script.
  test('a program run by its path is not a command line', () => {
    assert.deepEqual(texts('GIT_SSH=/usr/local/bin/my-ssh GIT_ASKPASS=/usr/local/bin/ask git fetch'), []);
  });

  test('a variable the line sets for the commands after it', () => {
    assert.deepEqual(texts('git log', [{ name: 'GIT_PAGER', value: 'less', filled: false }]), ['less']);
    assert.deepEqual(texts('git commit', [{ name: 'GIT_CONFIG_KEY_0', value: 'core.editor', filled: false }, { name: 'GIT_CONFIG_VALUE_0', value: 'vim', filled: false }]), ['vim']);
    // What is written in front of the command is what git gets.
    assert.deepEqual(texts('GIT_PAGER=cat git log', [{ name: 'GIT_PAGER', value: 'less', filled: false }]), ['cat']);
    // exported with no value: the environment's, which the line does not say
    assert.deepEqual(texts('git log', [{ name: 'GIT_PAGER', value: null, filled: false }]), []);
  });
});

describe('parameters, as git reads GIT_CONFIG_PARAMETERS', () => {
  test('new style, old style, a key alone, a quote inside', () => {
    assert.deepEqual(parameters("'core.editor'='vim'"), [{ key: 'core.editor', value: 'vim' }]);
    assert.deepEqual(parameters("'core.editor=vim'"), [{ key: 'core.editor', value: 'vim' }]);
    assert.deepEqual(parameters("'core.bare'"), [{ key: 'core.bare', value: null }]);
    assert.deepEqual(parameters("'core.bare'="), [{ key: 'core.bare', value: null }]);
    assert.deepEqual(parameters("'user.name'='a'\\''b' 'core.editor'='vim'"), [
      { key: 'user.name', value: "a'b" },
      { key: 'core.editor', value: 'vim' },
    ]);
  });

  test('what git calls bogus', () => {
    for (const bogus of ["'core.editor", 'core.editor=vim', "'a'='b'c", "'a'x"]) assert.equal(parameters(bogus), null, bogus);
  });
});

// For git config: what a setting would run, read as the same row reads it.
describe('settingRuns', () => {
  test('a key git runs as a command, and one it does not', () => {
    assert.equal(settingRuns('core.pager', 'less -R')?.text, 'less -R');
    assert.equal(settingRuns('credential.helper', 'store')?.text, 'git credential-store');
    assert.equal(settingRuns('pager.log', 'true'), null);
    assert.equal(settingRuns('user.name', 'x'), null);
    assert.equal(settingRuns('alias.p', 'push'), null);
  });
});

// git runs each form, a marker in place of the command, and the gate has to
// read the text git ran. Against the git the suite runs on, in a repository
// of its own, with no configuration of the person's.
describe('held to git', () => {
  let scratch;
  let repo;
  let env;
  let log;

  /** Quoted for a POSIX shell, so the line the gate reads is the one git got. */
  const shq = (word) => (/^[\w./:=@%+-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

  const git = (args, options = {}) =>
    new Promise((resolve) => {
      const child = execFile('git', args, { cwd: options.cwd ?? repo, env: { ...env, ...options.env }, encoding: 'utf8', timeout: 20_000 }, (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, stdout, stderr }),
      );
      child.stdin.end(options.input ?? '');
    });

  const marked = async () => {
    const text = await readFile(log, 'utf8').catch(() => '');
    await writeFile(log, '');
    return text.split('\n').filter(Boolean);
  };

  before(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'pdkit-git-runners-'));
    log = join(scratch, 'marks');
    await writeFile(join(scratch, 'global.gitconfig'), '');
    const kept = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(GIT_|EDITOR$|VISUAL$|PAGER$)/.test(name),
      ),
    );
    env = {
      ...kept,
      HOME: scratch,
      XDG_CONFIG_HOME: join(scratch, '.config'),
      GIT_CONFIG_GLOBAL: join(scratch, 'global.gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Held',
      GIT_AUTHOR_EMAIL: 'held@example.test',
      GIT_COMMITTER_NAME: 'Held',
      GIT_COMMITTER_EMAIL: 'held@example.test',
      TERM: 'dumb',
    };
    repo = join(scratch, 'repo');
    await git(['init', '-q', '-b', 'main', repo], { cwd: scratch });
    for (const index of [1, 2, 3]) {
      await writeFile(join(repo, `f${index}.txt`), `line ${index}\n`);
      await git(['add', `f${index}.txt`]);
      await git(['commit', '-q', '-m', `c${index}`]);
    }
  });

  after(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  /**
   * Run git with `args`, a marker in place of the command, and check the
   * gate reads the marker's text as a command git runs.
   */
  const holds = async (args, marker, options = {}) => {
    const line = [...Object.entries(options.env ?? {}).map(([name, value]) => `${name}=${shq(value)}`), 'git', ...args.map(shq)].join(' ');
    const result = await git(args, options);
    const ran = await marked();
    assert.ok(ran.length > 0, `git ran nothing for ${line}: ${result.stderr}`);
    assert.ok(texts(line).includes(marker), `the gate does not read ${marker} in ${line}: ${texts(line).join(' | ')}`);
  };

  const mark = (tag) => `echo ${tag} >> '${log}'`;

  test('rebase --exec, -x', async () => {
    await holds(['rebase', '--exec', mark('exec'), 'HEAD~1'], mark('exec'));
    await holds(['rebase', '-x', mark('x'), 'HEAD~1'], mark('x'));
  });

  test('difftool --extcmd, grep -O', async () => {
    await writeFile(join(repo, 'f1.txt'), 'changed\n');
    try {
      await holds(['difftool', '-y', '--extcmd', mark('extcmd')], mark('extcmd'));
      await holds(['grep', `-O${mark('grep')}`, 'line'], mark('grep'));
    } finally {
      await git(['checkout', '--', 'f1.txt']);
    }
  });

  test('bisect run, as words', async () => {
    await git(['bisect', 'start', 'HEAD', 'HEAD~2']);
    try {
      const args = ['bisect', 'run', 'sh', '-c', mark('bisect')];
      const result = await git(args);
      assert.ok((await marked()).length > 0, result.stderr);
      const [text] = texts(['git', ...args].map(shq).join(' '));
      assert.ok(parse(text).some((command) => command.program === 'sh'), text);
    } finally {
      await git(['bisect', 'reset']);
    }
  });

  test('the editors, from a setting, a variable, and the ways a line sets configuration', async () => {
    const failing = (tag) => `${mark(tag)}; false`;
    await holds(['-c', `core.editor=${failing('editor')}`, 'commit', '--allow-empty'], failing('editor'));
    await holds(['commit', '--allow-empty'], failing('git-editor'), { env: { GIT_EDITOR: failing('git-editor') } });
    await holds(['commit', '--allow-empty'], failing('visual'), { env: { EDITOR: failing('visual') } });
    await holds(['commit', '--allow-empty'], failing('count'), { env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.editor', GIT_CONFIG_VALUE_0: failing('count') } });
    await holds(['commit', '--allow-empty'], failing('parameters'), { env: { GIT_CONFIG_PARAMETERS: `'core.editor'='${failing('parameters').replaceAll("'", "'\\''")}'` } });
    await holds(['--config-env=core.editor=V', 'commit', '--allow-empty'], failing('config-env'), { env: { V: failing('config-env') } });
  });

  test('the ssh command, the external diff, the credential helper, fsmonitor', async () => {
    await holds(['-c', `core.sshCommand=${mark('ssh')}`, 'ls-remote', 'ssh://host.invalid/x.git'], mark('ssh'));
    await writeFile(join(repo, 'f2.txt'), 'changed\n');
    try {
      await holds(['-c', `diff.external=${mark('external')}`, 'diff'], mark('external'));
      await holds(['diff'], mark('external-env'), { env: { GIT_EXTERNAL_DIFF: mark('external-env') } });
    } finally {
      await git(['checkout', '--', 'f2.txt']);
    }
    await holds(['-c', `credential.helper=!${mark('credential')}`, 'credential', 'fill'], mark('credential'), { input: 'protocol=https\nhost=example.com\n\n' });
    await holds(['-c', `core.fsmonitor=${mark('fsmonitor')}`, 'status'], mark('fsmonitor'));
  });

  test('a remote on this machine: its upload-pack and its receive-pack', async () => {
    const remote = join(scratch, 'remote');
    await git(['clone', '-q', '--bare', repo, remote], { cwd: scratch });
    await holds(['ls-remote', `--upload-pack=${mark('upload')}; git-upload-pack`, remote], `${mark('upload')}; git-upload-pack`);
    await holds(['push', `--receive-pack=${mark('receive')}; git-receive-pack`, remote, 'main:refs/heads/held'], `${mark('receive')}; git-receive-pack`);
  });

  // The helper splits at each space, `% ` standing for one: the words the
  // gate reads are the program and its arguments git starts.
  test('an ext:: remote, with the protocol let through', async () => {
    const url = `ext::sh -c ${mark('ext').replaceAll('%', '%%').replaceAll(' ', '% ')}`;
    const args = ['-c', 'protocol.ext.allow=always', 'ls-remote', url];
    await git(args);
    assert.ok((await marked()).length > 0);
    const [text] = texts(['git', ...args].map(shq).join(' '));
    const [sh] = parse(text);
    assert.deepEqual([sh.program, ...sh.args], ['sh', '-c', mark('ext')]);
  });

  test('submodule foreach, in the submodule', async () => {
    const sub = join(scratch, 'sub');
    await git(['init', '-q', '-b', 'main', sub], { cwd: scratch });
    await git(['commit', '-q', '--allow-empty', '-m', 'sub'], { cwd: sub });
    const added = await git(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'mod']);
    assert.equal(added.code, 0, added.stderr);
    await holds(['submodule', 'foreach', mark('foreach')], mark('foreach'));
  });
});
