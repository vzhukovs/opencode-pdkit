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

// Contract for lib/hooks/command-parse.js.
//
// Written before the implementation, because this parser is what stands between
// an agent and an unreviewed push to someone else's repository. Every case here
// is a way the naive approach — substring matching on the raw command — gets it
// wrong.
//
// The parse, matches and hasFlag blocks are the original contract, written at
// skeleton time and implemented in stage 1. The last block is not: those cases
// were found while writing the parser, and each one is a shape of `git push`
// that the contract as written would have let through. They are asserted here
// rather than trusted, because "the parser probably handles that" is the
// belief this whole file exists to replace.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { environmentChanges, environmentSettings, filledIn, leadingOptions, parse, matches, hasFlag, optionValue } from '../lib/hooks/command-parse.js';

/** Each command a line runs, as one string: the program, then its arguments. */
const runs = (line) => parse(line).map((command) => [command.program, ...command.args].join(' '));

/** The first command of a line whose program is `program`. */
const first = (line, program = 'git') => parse(line).find((command) => command.program === program);

describe('parse', () => {
  test('splits on && so a chained push is still seen', () => {
    const commands = parse('npm test && git push origin main');
    assert.equal(commands.length, 2);
    assert.equal(commands[1].program, 'git');
    assert.deepEqual(commands[1].args, ['push', 'origin', 'main']);
  });

  test('splits on || and ; too', () => {
    assert.equal(parse('a || b').length, 2);
    assert.equal(parse('a; b').length, 2);
    assert.equal(parse('a\nb').length, 2);
  });

  test('strips leading variable assignments', () => {
    const [command] = parse('FOO=bar BAZ=qux git push');
    assert.equal(command.program, 'git');
    assert.deepEqual(command.args, ['push']);
  });

  test('descends into $() substitutions', () => {
    const commands = parse('echo $(git push)');
    assert.ok(commands.some((c) => c.program === 'git' && c.args[0] === 'push'));
  });

  test('descends into backtick substitutions', () => {
    const commands = parse('echo `git push`');
    assert.ok(commands.some((c) => c.program === 'git' && c.args[0] === 'push'));
  });

  // A hook installed for another project rewrites commands in this one, since
  // hooks on the Bash tool are global. A wrapper that turns `git push` into
  // `<something> git push` must not become a way past the gate.
  test('unwraps wrapper programs and records what was stripped', () => {
    const [command] = parse('sudo git push origin main');
    assert.equal(command.program, 'git');
    assert.deepEqual(command.args, ['push', 'origin', 'main']);
    assert.deepEqual(command.wrappers, ['sudo']);
  });

  test('unwraps nested wrappers', () => {
    const [command] = parse('env FOO=1 nice nohup git push');
    assert.equal(command.program, 'git');
  });

  test('unquotes a quoted program name', () => {
    assert.equal(parse("'git' push")[0].program, 'git');
    assert.equal(parse('"git" push')[0].program, 'git');
  });

  test('collapses repeated whitespace', () => {
    const [command] = parse('git   push    origin');
    assert.deepEqual(command.args, ['push', 'origin']);
  });

  test('keeps the raw segment for error messages', () => {
    assert.equal(parse('git push')[0].raw, 'git push');
  });

  test('returns an empty list for an empty command', () => {
    assert.deepEqual(parse(''), []);
    assert.deepEqual(parse('   '), []);
  });

  // A quoted argument that merely mentions a command is not that command.
  // Getting this wrong in the other direction blocks legitimate work, and a
  // gate that blocks legitimate work is a gate people route around.
  test('does not treat a quoted string as a command', () => {
    const commands = parse('git commit -m "do not git push yet"');
    assert.equal(commands.length, 1);
    assert.equal(commands[0].args[0], 'commit');
  });
});

// `git -C /elsewhere push` put `-C` where every rule's argument prefix expects
// `push`, and matched nothing: an ungated push with one option in front.
describe('options before the subcommand', () => {
  test('git global options are moved out of args, with their values', () => {
    const [command] = parse('git -C /x -c a=b --no-pager push origin main');
    assert.deepEqual(command.args, ['push', 'origin', 'main']);
    assert.deepEqual(command.globals, ['-C', '/x', '-c', 'a=b', '--no-pager']);
  });

  test('the = spelling takes no extra word', () => {
    const [command] = parse('git --git-dir=/x/.git --work-tree /x push');
    assert.deepEqual(command.args, ['push']);
    assert.deepEqual(command.globals, ['--git-dir=/x/.git', '--work-tree', '/x']);
  });

  test('gh -R before the subcommand', () => {
    const [command] = parse('gh -R owner/repo pr create');
    assert.deepEqual(command.args, ['pr', 'create']);
    assert.deepEqual(command.globals, ['-R', 'owner/repo']);
  });

  test('other programs keep their options as arguments', () => {
    const [command] = parse('npm -w x test');
    assert.deepEqual(command.args, ['-w', 'x', 'test']);
    assert.deepEqual(command.globals, []);
  });

  test('a push behind global options still matches', () => {
    assert.ok(matches('git -C /x push', 'git', ['push']));
    assert.ok(matches('sudo git -c a=b push', 'git', ['push']));
  });
});

describe('matches', () => {
  test('matches on program and argument prefix', () => {
    assert.equal(matches('git push origin main', 'git', ['push']), true);
    assert.equal(matches('git status', 'git', ['push']), false);
  });

  test('matches a wrapped command', () => {
    assert.equal(matches('nohup git push', 'git', ['push']), true);
  });

  test('matches a multi-token prefix', () => {
    assert.equal(matches('gh issue comment 5 --body x', 'gh', ['issue', 'comment']), true);
    assert.equal(matches('gh issue list', 'gh', ['issue', 'comment']), false);
  });
});

describe('hasFlag', () => {
  test('finds a bare flag', () => {
    const [command] = parse('git push --force');
    assert.equal(hasFlag(command, '--force'), true);
  });

  test('finds a flag written with =', () => {
    const [command] = parse('git push --force-with-lease=main');
    assert.equal(hasFlag(command, '--force-with-lease'), true);
  });

  // --force-with-lease starts with --force. Prefix matching here would read a
  // safe push as a forced one, and the difference is the whole rule.
  test('does not confuse --force with --force-with-lease', () => {
    const [command] = parse('git push --force-with-lease');
    assert.equal(hasFlag(command, '--force'), false);
  });
});

describe('optionValue', () => {
  test('reads both spellings and stops at the first hit', () => {
    assert.equal(optionValue(parse('gh api -X POST repos/o/r')[0], ['-X', '--method']), 'POST');
    assert.equal(optionValue(parse('gh api --method=PATCH repos/o/r')[0], ['-X', '--method']), 'PATCH');
    assert.equal(optionValue(parse('gh pr create --head DESKTOP-1/x')[0], ['--head']), 'DESKTOP-1/x');
  });

  test('is null when absent, and when the option ends the line', () => {
    assert.equal(optionValue(parse('gh api repos/o/r')[0], ['-X', '--method']), null);
    assert.equal(optionValue(parse('gh api repos/o/r -X')[0], ['-X']), null);
  });
});

// Ways past the gate that the original contract did not name. Found while
// implementing it; every one of them is a working `git push` that a parser
// satisfying only the cases above would report as something else.
describe('shapes the contract did not name', () => {
  // Without parentheses as separators the program parses as "(git" and matches
  // no rule at all — a bypass that costs one character to write.
  test('sees a command inside a subshell', () => {
    assert.equal(matches('(git push origin main)', 'git', ['push']), true);
  });

  test('sees a command inside a brace group', () => {
    assert.equal(matches('{ git push; }', 'git', ['push']), true);
  });

  // argv[0] given as a path is the same program. Comparing the token as
  // written would let the full path through.
  test('matches a program named by its path', () => {
    assert.equal(parse('/usr/bin/git push')[0].program, 'git');
    assert.equal(matches('/usr/bin/git push', 'git', ['push']), true);
  });

  test('splits on a pipe and on a background operator', () => {
    assert.equal(matches('echo x | git push', 'git', ['push']), true);
    assert.equal(matches('git push & sleep 1', 'git', ['push']), true);
  });

  // Substitution runs inside double quotes as well as outside them.
  test('descends into a substitution inside double quotes', () => {
    assert.equal(matches('echo "$(git push)"', 'git', ['push']), true);
  });

  test('does not invent a command from arithmetic expansion', () => {
    const commands = parse('echo $((1 + 2))');
    assert.equal(commands.length, 1);
    assert.equal(commands[0].program, 'echo');
  });

  // A wrapper may carry its own options before the real program. Stopping at
  // the first token after the wrapper would read the program as "-n1".
  test('looks past a wrapper own options', () => {
    assert.equal(matches('xargs -n1 git push', 'git', ['push']), true);
    assert.equal(matches('sudo -u someone nohup git push', 'git', ['push']), true);
  });

  test('survives an unterminated quote and an unterminated substitution', () => {
    assert.equal(matches("git push 'unclosed", 'git', ['push']), true);
    assert.equal(matches('echo $(git push', 'git', ['push']), true);
  });
});

// An assignment whose value is quoted is still an assignment: the shell reads
// `NAME=` unquoted and the value however it is quoted. Read as a program, the
// word in front hid the command behind it: `FOO="a b" git push` parsed as the
// program `FOO=a b` with the arguments `git push`, and matched no rule. The
// git configuration a line can set in its environment has to be quoted —
// GIT_CONFIG_PARAMETERS holds quotes of its own — so this was the way in for
// the aliases a command line defines.
describe('assignments in front of a command', () => {
  test('a quoted value is still an assignment, and the command behind it is seen', () => {
    for (const line of ['FOO="a b" git push', "FOO='a b' git push", 'FOO=a"b c" git push', 'FOO="" git push', 'FOO=$(date) git push']) {
      const [command] = parse(line);
      assert.equal(command.program, 'git', line);
      assert.deepEqual(command.args, ['push'], line);
    }
  });

  test('a quoted name is a word, not an assignment, as the shell reads it', () => {
    assert.equal(parse('"FOO=a" git push')[0].program, 'FOO=a');
    assert.equal(parse('F\\OO=a git push')[0].program, 'FOO=a');
  });

  test('what the command is given in front of it is kept, a wrapper’s too', () => {
    assert.deepEqual(parse("GIT_CONFIG_PARAMETERS=\"'alias.p'='push'\" git p")[0].assignments, ["GIT_CONFIG_PARAMETERS='alias.p'='push'"]);
    assert.deepEqual(parse('A=1 B="x y" git status')[0].assignments, ['A=1', 'B=x y']);
    const [wrapped] = parse('env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p');
    assert.equal(wrapped.program, 'git');
    assert.deepEqual(wrapped.assignments, ['GIT_CONFIG_COUNT=1', 'GIT_CONFIG_KEY_0=alias.p', 'GIT_CONFIG_VALUE_0=push']);
    assert.deepEqual(parse('git status')[0].assignments, []);
  });
});

// What a line sets for the commands after it, rather than in front of one:
// the configuration a later git command reads can come from there, and the
// gate reads a command's configuration with what is written in front of it.
describe('environmentChanges', () => {
  test('an export, a declaration, an assignment on its own, an unset', () => {
    assert.deepEqual(environmentChanges('export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p; git p'), ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0']);
    assert.deepEqual(environmentChanges('declare -x HOME=/tmp/x && git p'), ['HOME']);
    assert.deepEqual(environmentChanges('GIT_CONFIG_GLOBAL=/tmp/g; export GIT_CONFIG_GLOBAL; git p'), ['GIT_CONFIG_GLOBAL']);
    assert.deepEqual(environmentChanges('(unset HOME; git p)'), ['HOME']);
  });

  test('an assignment in front of a command is that command’s own, and changes nothing after it', () => {
    assert.deepEqual(environmentChanges('GIT_CONFIG_COUNT=1 git p'), []);
    assert.deepEqual(environmentChanges('git status && pnpm test'), []);
    assert.deepEqual(environmentChanges('echo "export HOME=/x"'), []);
  });

  // The commands in a shell's -c string run with what that string exports.
  test('what a command line a shell or eval runs exports, too', () => {
    assert.deepEqual(environmentChanges("bash -c 'export GIT_CONFIG_COUNT=1; git p'"), ['GIT_CONFIG_COUNT']);
    assert.deepEqual(environmentChanges("eval 'HOME=/tmp/x; git p'"), ['HOME']);
  });
});

// The same, with the value each is given where the line writes one: a pager or
// an editor git runs can be set for the commands after it, and its value is
// on the line to read.
describe('environmentSettings', () => {
  test('each variable with the value written, in the order they are set', () => {
    assert.deepEqual(environmentSettings("export GIT_PAGER='less -R' EDITOR=vim; git log"), [
      { name: 'GIT_PAGER', value: 'less -R', filled: false },
      { name: 'EDITOR', value: 'vim', filled: false },
    ]);
    assert.deepEqual(environmentSettings('PAGER=cat; git log'), [{ name: 'PAGER', value: 'cat', filled: false }]);
    assert.deepEqual(environmentSettings('declare -x GIT_EDITOR="$E" && git commit'), [{ name: 'GIT_EDITOR', value: '$E', filled: true }]);
  });

  test('exported or removed with no value: the line does not say one', () => {
    assert.deepEqual(environmentSettings('export GIT_PAGER; unset EDITOR; git log'), [
      { name: 'GIT_PAGER', value: null, filled: false },
      { name: 'EDITOR', value: null, filled: false },
    ]);
  });

  test('in a command line a shell runs, and never what is in front of a command', () => {
    assert.deepEqual(environmentSettings("bash -c 'export GIT_PAGER=less; git log'"), [{ name: 'GIT_PAGER', value: 'less', filled: false }]);
    assert.deepEqual(environmentSettings('GIT_PAGER=less git log'), []);
  });
});

// A program that runs another command was a command no rule was about:
// `bash -c "git push --force origin main"`, `eval git push --force …`,
// `timeout 60 git push --force …`, `if git push --force …; then …` and a
// shell reading a here-document all went through, with no token. The parser
// reads what each runs, as the shell would, and returns it with the rest.
describe('commands another program runs', () => {
  const PUSH = 'git push --force origin main';

  test('a shell’s -c string is a command line, however the shell is named or started', () => {
    for (const line of [
      `bash -c "${PUSH}"`,
      `sh -c '${PUSH}'`,
      `zsh -c '${PUSH}'`,
      `dash -c '${PUSH}'`,
      `/bin/bash -c '${PUSH}'`,
      `/usr/bin/env bash -c '${PUSH}'`,
      `bash -lc '${PUSH}'`,
      `bash -e -o pipefail -c '${PUSH}'`,
      `bash --norc -c '${PUSH}'`,
      `bash -c -- '${PUSH}'`,
      `$SHELL -c '${PUSH}'`,
      `"\${SHELL}" -c '${PUSH}'`,
      `sudo -u someone bash -c '${PUSH}'`,
      `xargs sh -c '${PUSH}'`,
      `bash -c "bash -c '${PUSH}'"`,
    ]) {
      assert.ok(runs(line).includes(PUSH), `${line}: ${runs(line).join(' | ')}`);
    }
  });

  test('the shell is a command of its own, and its arguments after the string are $0, $1', () => {
    const commands = parse(`sh -c 'git push origin "$1"' _ main`);
    assert.equal(commands[0].program, 'sh');
    const push = first(`sh -c 'git push origin "$1"' _ main`);
    assert.deepEqual(push.args, ['push', 'origin', '$1']);
    assert.deepEqual(push.filled.args, [false, false, true]);
    assert.deepEqual(push.wrappers, ['sh -c']);
  });

  test('eval runs its words as a command line, and trap its action', () => {
    for (const line of [`eval '${PUSH}'`, `eval ${PUSH}`, `eval "git push" --force origin main`, `builtin eval '${PUSH}'`, `trap '${PUSH}' EXIT`, `trap -- '${PUSH}' EXIT INT`]) {
      assert.ok(runs(line).includes(PUSH), `${line}: ${runs(line).join(' | ')}`);
    }
    assert.equal(runs('trap - EXIT').length, 1);
  });

  // `if` and the other words of the shell's grammar were read as the program,
  // the command behind them as its arguments.
  test('the shell’s keywords in front of a command', () => {
    for (const line of [
      `if ${PUSH}; then :; fi`,
      `if true; then ${PUSH}; fi`,
      `if false; then :; elif ${PUSH}; then :; fi`,
      `if false; then :; else ${PUSH}; fi`,
      `while ${PUSH}; do :; done`,
      `until ${PUSH}; do :; done`,
      `for b in main; do ${PUSH}; done`,
      `! ${PUSH}`,
      `function f { ${PUSH}; }; f`,
      `coproc ${PUSH}`,
    ]) {
      assert.ok(runs(line).includes(PUSH), `${line}: ${runs(line).join(' | ')}`);
    }
  });

  test('programs that run their arguments as a command', () => {
    for (const line of [
      `timeout 60 ${PUSH}`,
      `timeout -s KILL -k 5 60 ${PUSH}`,
      `timeout 60 -- ${PUSH}`,
      `gtimeout 1m ${PUSH}`,
      `exec ${PUSH}`,
      `exec -a name ${PUSH}`,
      `builtin exec ${PUSH}`,
      `command -p ${PUSH}`,
      `time -p ${PUSH}`,
      `nohup ${PUSH}`,
      `nice -n 5 ${PUSH}`,
      `env -i PATH=/usr/bin ${PUSH}`,
      `env -u HOME ${PUSH}`,
      `sudo -u someone ${PUSH}`,
      `doas -u someone ${PUSH}`,
      `stdbuf -oL ${PUSH}`,
      `setsid ${PUSH}`,
      `caffeinate -i ${PUSH}`,
      `flock /tmp/lock ${PUSH}`,
      `unbuffer ${PUSH}`,
      `strace -f -o /tmp/t ${PUSH}`,
      `xvfb-run -a ${PUSH}`,
      `pnpm exec ${PUSH}`,
      `pnpm --filter @podman-desktop/main exec ${PUSH}`,
      `npx -y ${PUSH}`,
      `npm exec -- ${PUSH}`,
      `yarn exec ${PUSH}`,
      `uv run ${PUSH}`,
      `poetry run ${PUSH}`,
      `bundle exec ${PUSH}`,
      `direnv exec . ${PUSH}`,
      `op run -- ${PUSH}`,
      `dotenv -e .env -- ${PUSH}`,
      `cross-env FOO=1 ${PUSH}`,
    ]) {
      assert.ok(runs(line).includes(PUSH), `${line}: ${runs(line).join(' | ')}`);
    }
  });

  test('a command line handed over as one string', () => {
    for (const line of [
      `env -S '${PUSH}'`,
      `env --split-string='${PUSH}'`,
      `su -c '${PUSH}' someone`,
      `su someone -c '${PUSH}'`,
      `flock /tmp/lock -c '${PUSH}'`,
      `script -q -c '${PUSH}' /dev/null`,
      `npx -c '${PUSH}'`,
      `pnpm exec -c '${PUSH}'`,
      `watch -n 5 '${PUSH}'`,
      `nix-shell --run '${PUSH}'`,
    ]) {
      assert.ok(runs(line).includes(PUSH), `${line}: ${runs(line).join(' | ')}`);
    }
  });

  test('find -exec runs the words up to ; or +, adding arguments of its own', () => {
    const push = first(`find . -name x -exec git push origin {} \\;`);
    assert.deepEqual(push.args, ['push', 'origin', '{}']);
    assert.equal(filledIn(push).by, 'find');
    assert.ok(runs('find . -name x -execdir git push origin {} + -print').includes('git push origin {}'));
  });

  test('ordinary work inside them stays ordinary, and what runs no command is no wrapper', () => {
    assert.deepEqual(runs('bash -c "npm test"'), ['bash -c npm test', 'npm test']);
    assert.ok(runs('timeout 60 npm test').includes('npm test'));
    assert.deepEqual(runs('pnpm test:unit'), ['pnpm test:unit']);
    assert.deepEqual(runs('pnpm --filter @podman-desktop/main test'), ['pnpm --filter @podman-desktop/main test']);
    assert.deepEqual(runs('bash script.sh'), ['bash script.sh']);
  });

  // A shell with no -c and no script reads its commands from its standard
  // input: a here-document's body, a here-string, or whatever is piped in.
  test('a shell reading a here-document or a here-string runs it', () => {
    assert.ok(runs(`bash <<'EOF'\n${PUSH}\nEOF`).includes(PUSH));
    assert.ok(runs(`sh -s <<-"EOF"\n\t${PUSH}\nEOF`).includes(PUSH));
    assert.ok(runs(`bash <<< '${PUSH}'`).includes(PUSH));
    // Text for another program is still data.
    assert.ok(!runs(`cat <<'EOF'\n${PUSH}\nEOF`).includes(PUSH));
  });

  test('a shell reading its commands from a pipe, or from a file the shell makes, is unread', () => {
    for (const line of [`echo '${PUSH}' | bash`, `cat <<'EOF' | sh\n${PUSH}\nEOF`, `bash < <(echo '${PUSH}')`, `bash <(echo '${PUSH}')`, `source <(echo '${PUSH}')`, `. <(echo '${PUSH}')`]) {
      const unread = parse(line).filter((command) => command.unread);
      assert.equal(unread.length, 1, `${line}: ${runs(line).join(' | ')}`);
      assert.match(unread[0].unread, /pipe|substitution|makes/, line);
    }
    for (const line of ['bash script.sh', 'bash < script.sh', 'source venv/bin/activate', '. ./env.sh', 'echo x | grep y']) {
      assert.deepEqual(parse(line).filter((command) => command.unread), [], line);
    }
  });

  test('a shell whose syntax the gate does not read, running a string, is unread', () => {
    for (const line of [`fish -c '${PUSH}'`, `pwsh -Command '${PUSH}'`, `cmd /c "${PUSH}"`, `tcsh -c '${PUSH}'`, `echo x | fish`]) {
      assert.ok(parse(line).some((command) => command.unread), line);
    }
    assert.deepEqual(parse('fish script.fish').filter((command) => command.unread), []);
  });

  // `env -C <dir> git push`: where it runs is the wrapper's to say.
  test('a wrapper that runs the command in another directory says which', () => {
    assert.equal(first('env -C /x git push').chdir, '/x');
    assert.equal(first('env --chdir=/x git push').chdir, '/x');
    assert.equal(first('sudo -D /x git push').chdir, '/x');
    assert.equal(first('pnpm -C /x exec git push').chdir, '/x');
    assert.equal(first('direnv exec /x git push').chdir, '/x');
    assert.equal(first('env -C "$D" git push').chdir, null);
    assert.equal('chdir' in first('git push'), false);
  });

  // A shell started with variables in front of it hands them to what it runs.
  test('what is in front of the program that runs a line reaches the commands in it', () => {
    const p = first("GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push bash -c 'git p origin x'");
    assert.deepEqual(p.assignments, ['GIT_CONFIG_COUNT=1', 'GIT_CONFIG_KEY_0=alias.p', 'GIT_CONFIG_VALUE_0=push']);
    assert.equal(first("env -C /x bash -c 'git p'").chdir, '/x');
  });

  test('nesting deeper than the gate reads is unread, not dropped', () => {
    let line = PUSH;
    for (let depth = 0; depth < 12; depth += 1) line = `echo "$(${line})"`;
    assert.ok(parse(line).some((command) => command.unread && /deeper/.test(command.unread)));
  });
});

// The shell fills in a parameter, a substitution, arithmetic or a pattern when
// the command runs. Dropped, a substitution left no word behind — `git
// $(echo push) origin main` read as `git origin main` — and a word with one in
// it read as what was written. Each is kept as written, and marked.
describe('words the shell fills in', () => {
  test('a parameter, a substitution, arithmetic: kept as written, and marked', () => {
    for (const [line, word] of [
      ['git push origin "$B"', '$B'],
      ['git push origin ${B}', '${B}'],
      ['git push origin $B', '$B'],
      ['git push -u origin "$(git branch --show-current)"', '$(git branch --show-current)'],
      ['git push origin `git branch --show-current`', '`git branch --show-current`'],
      ['git push origin $((1 + 1))', '$((1 + 1))'],
      ['git push origin "x-$B"', 'x-$B'],
    ]) {
      const push = first(line);
      assert.equal(push.args.at(-1), word, line);
      assert.equal(push.filled.args.at(-1), true, line);
      assert.deepEqual(filledIn(push), { words: [word], by: null }, line);
    }
    // The substitution still runs, and is read.
    assert.ok(runs('git push -u origin "$(git branch --show-current)"').includes('git branch --show-current'));
  });

  test('what is literal is not marked: single quotes, a backslash, ANSI-C quoting', () => {
    assert.deepEqual(first("git push origin '$B'").filled.args, [false, false, false]);
    assert.deepEqual(first('git push origin \\$B').args, ['push', 'origin', '$B']);
    assert.deepEqual(first('git push origin \\$B').filled.args, [false, false, false]);
    assert.deepEqual(first("git push origin $'main'").args, ['push', 'origin', 'main']);
    assert.deepEqual(first("$'\\x67it' push").args, ['push']);
    assert.equal(first("git commit -m $'a\\tb'").args[2], 'a\tb');
  });

  test('a pattern the shell expands: a glob, a brace expansion', () => {
    for (const line of ['git push origin feature*', 'git push origin {main,x}', 'git push origin x[12]', 'git push origin {1..3}']) {
      assert.equal(first(line).filled.args.at(-1), true, line);
    }
    // gh's placeholders, a test's brackets and a lone brace are no pattern.
    assert.deepEqual(first('gh api repos/{owner}/{repo}/pulls', 'gh').filled.args, [false, false]);
    assert.equal(first('[ -f x ] && git push', '[').filled.program, false);
    assert.equal(first('[ -f x ] && git push', '[').unread, undefined);
  });

  test('the subcommand position', () => {
    for (const [line, word] of [
      ['git $(echo push) origin main', '$(echo push)'],
      ['git `echo push` origin main', '`echo push`'],
      ['git $SUBCOMMAND origin main', '$SUBCOMMAND'],
    ]) {
      const git = first(line);
      assert.equal(git.args[0], word, line);
      assert.equal(git.filled.args[0], true, line);
    }
  });

  test('a program the shell fills in is unread: nothing says what it is', () => {
    for (const line of ['$(which git) push origin main', '"$GIT" push origin main', '`which git` push', '$GIT push', 'eval "$CMD"', 'bash -c "$CMD"', 'timeout 60 "$(which git)" push', 'sudo -u x $CMD', 'f() { "$@"; }; f git push']) {
      const unread = parse(line).filter((command) => command.unread);
      assert.equal(unread.length, 1, `${line}: ${runs(line).join(' | ')}`);
      assert.match(unread[0].unread, /fills in which program/, line);
    }
    // Where a wrapper's program does not stand, a word the shell fills in is
    // an option's value or an argument, not a program.
    for (const line of ['timeout 60 pnpm test "$X"', 'xargs -I{} cp {} "$DEST"', 'sudo -u "$U" git status', 'find "$D" -name x']) {
      assert.deepEqual(parse(line).filter((command) => command.unread), [], line);
    }
  });

  test('$SHELL is read as a shell', () => {
    assert.deepEqual(parse("$SHELL -c 'npm test'").filter((command) => command.unread), []);
    assert.ok(runs("$SHELL -c 'npm test'").includes('npm test'));
  });

  // In `bash -c "git push origin '$B'"` the outer shell fills in $B, and the
  // inner one reads the result in single quotes: still filled in.
  test('in a string a shell runs, what the outer shell filled in stays filled, whatever the inner quoting', () => {
    assert.equal(first(`bash -c "git push origin '$B'"`).filled.args.at(-1), true);
    assert.equal(first(`bash -c 'git push origin $B'`).filled.args.at(-1), true);
    assert.equal(first(`bash -c 'git push origin \\$B'`).filled.args.at(-1), false);
    assert.equal(first(`eval "git push origin \\$B"`).filled.args.at(-1), true);
  });

  test('xargs, parallel and find -exec add arguments of their own', () => {
    assert.deepEqual(filledIn(first('echo main | xargs git push origin')), { words: [], by: 'xargs' });
    assert.deepEqual(filledIn(first('parallel git push origin ::: main')), { words: [], by: 'parallel' });
    assert.deepEqual(filledIn(first('git push origin main')), { words: [], by: null });
  });

  test('a global option the shell fills in', () => {
    assert.deepEqual(filledIn(first('git -C "$D" push')), { words: ['$D'], by: null });
  });
});

describe('redirections, comments and continuations', () => {
  test('a redirection is not an argument', () => {
    for (const line of [
      'git push origin main 2>&1',
      'git push origin main 2>&1 | tail -5',
      'git push origin main > /dev/null',
      'git push origin main >/dev/null 2>&1',
      'git push origin main &> log',
      'git push origin main &>>log',
      'git push origin main >> out',
      'git push origin main 2>/dev/null',
      'git push origin main < /dev/null',
      'git push origin main >| out',
      'git push origin main 3>&-',
    ]) {
      assert.deepEqual(first(line).args, ['push', 'origin', 'main'], line);
    }
  });

  test('a word ends where a redirection begins, as in the shell', () => {
    assert.deepEqual(first('echo a>b', 'echo').args, ['a']);
    assert.deepEqual(first("echo '>' x", 'echo').args, ['>', 'x']);
  });

  test('a comment runs nothing', () => {
    assert.deepEqual(first('git push origin main # and then the next one').args, ['push', 'origin', 'main']);
    assert.deepEqual(parse('# git push --force origin main'), []);
    assert.deepEqual(first('echo a#b', 'echo').args, ['a#b']);
    assert.deepEqual(runs('npm test # then git push\ngit status'), ['npm test', 'git status']);
  });

  // The shell never sees a here-document opened in a comment, so the lines
  // after it run.
  test('a << in a comment opens no here-document', () => {
    assert.ok(runs("echo hi # <<'X'\ngit push origin main\nX").includes('git push origin main'));
  });

  test('a backslash at the end of a line continues it', () => {
    assert.deepEqual(first('git push \\\n  origin main').args, ['push', 'origin', 'main']);
    assert.deepEqual(first('git commit -m "a \\\nb"').args, ['commit', '-m', 'a b']);
  });
});

describe('leadingOptions', () => {
  test('the options git takes before its subcommand, with their values', () => {
    assert.deepEqual(leadingOptions('git', ['-c', 'remote.origin.mirror=true', '-p', 'push', '--force']), {
      globals: ['-c', 'remote.origin.mirror=true', '-p'],
      args: ['push', '--force'],
    });
    assert.deepEqual(leadingOptions('npm', ['-w', 'x', 'test']), { globals: [], args: ['-w', 'x', 'test'] });
  });
});

// A here-document with a QUOTED delimiter is the one construct whose body bash
// guarantees it will not expand. Reading it anyway refused three writes on the
// first multi-slice live run — each one a file whose text quoted this
// repository's own rules, backticks included.
//
// The line either side of that guarantee is the whole point of the block: a
// quoted delimiter means the body is data, an unquoted one means bash expands
// it, and `<<` written inside quotes means nothing at all.
describe('here-documents', () => {
  const nl = '\n';

  test("a quoted delimiter makes the body data, not commands", () => {
    const command = ["cat > plan.json <<'JSON'", '{ "scope": "never `git rebase -i`, use reset --soft" }', 'JSON', 'echo written'].join(nl);

    assert.equal(matches(command, 'git', ['rebase']), false);
    assert.equal(matches(command, 'echo'), true, 'the line after the terminator still runs');
  });

  test('every quoted spelling of the delimiter, and the <<- variant', () => {
    for (const opener of ["<<'EOF'", '<<"EOF"', '<<\\EOF', "<<-'EOF'"]) {
      const command = [`cat ${opener}`, 'git push origin main', 'EOF'].join(nl);
      assert.equal(matches(command, 'git', ['push']), false, opener);
    }
  });

  test('the line that opens the heredoc is still scanned', () => {
    const command = ["cat <<'EOF' && git push origin main", 'anything at all', 'EOF'].join(nl);
    assert.equal(matches(command, 'git', ['push']), true);
  });

  // Bash expands an unquoted body, so a command in it is a command.
  test('an unquoted delimiter leaves the body in the scan', () => {
    const command = ['cat <<EOF', '$(git push origin main)', 'EOF'].join(nl);
    assert.equal(matches(command, 'git', ['push']), true);
  });

  // Otherwise the sequence could be written as a string to silence every line
  // after it — the parser talked out of looking rather than being right.
  test('<< inside quotes opens nothing', () => {
    const command = ['echo "<<\'EOF\'"', 'git push origin main'].join(nl);
    assert.equal(matches(command, 'git', ['push']), true);
  });

  test('a here-string takes no body', () => {
    const command = ['grep x <<< "not a heredoc"', 'git push origin main'].join(nl);
    assert.equal(matches(command, 'git', ['push']), true);
  });

  test('two heredocs on one line consume their bodies in order', () => {
    const command = ["diff <(cat <<'A'", 'git push', 'A', ") <(cat <<'B'", 'git push', 'B', ')', 'echo done'].join(nl);
    assert.equal(matches(command, 'git', ['push']), false);
    assert.equal(matches(command, 'echo'), true);
  });

  // What bash does with it: reads to the end of input and runs none of it.
  test('an unterminated heredoc runs to the end', () => {
    assert.equal(matches(["cat <<'EOF'", 'git push origin main'].join(nl), 'git', ['push']), false);
  });
});
