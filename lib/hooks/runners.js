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

// Programs that run another command, and where in their arguments it is.
//
// The parser reads the shell's grammar (command-parse.js); this module holds
// what programs do with their arguments. A line names programs that run other
// commands, and each was a push no rule matched: `bash -c "git push --force
// origin main"`, `eval git push --force …`, `timeout 60 git push --force …`,
// `exec git push …`, `if git push --force …; then …`, a shell reading a
// here-document. The rules see what such a program runs only once the parser
// has read it out.
//
// Each program is a row: how it takes the command it runs, which of its
// options take a value — so the parser knows which word is the program — and
// which option names a directory to run it in. Extend by adding a row. A row
// whose options go stale costs little: once a wrapper is in play every later
// bare word may be the program, as before this table, so a literal `git push`
// behind it is still seen; what a stale row can miss is a program word the
// shell fills in, which the parser refuses only where it knows the program
// stands.
//
// What a program not in this table runs is not read: a script file, a
// Makefile or a package.json script, code in another language (`python -c`,
// `node -e`), a command on another machine (`ssh`) or in a container.

/**
 * How a row's program runs the command it is given.
 *
 * - `keyword`: a word of the shell's grammar in front of a command; the next
 *   word is the command (`!`, `if`, `then`).
 * - `argv`: the words after its options and operands are the command
 *   (`timeout 60 git push`). With `subcommands`, only those subcommands run one
 *   (`pnpm exec git push`; `pnpm test` runs a script).
 * - `supplies`: `argv`, and it adds arguments of its own to that command when it
 *   runs (`xargs`, `parallel`).
 * - `exec`: the words after one of its `strings` options, up to `;` or `+`, are
 *   a command it adds arguments to (`find -exec`).
 * - `shell`: a shell. `posix` ones have their `-c` string read as a command
 *   line, and the commands they read from a here-document or here-string;
 *   the others' syntax is not read.
 * - `words`: its words, joined with spaces, are a command line (`eval`).
 * - `action`: its first operand is a command line, when an operand follows it
 *   (`trap 'git push' EXIT`).
 * - `source`: it runs a script file in this shell (`source`, `.`).
 *
 * @typedef {'keyword'|'argv'|'supplies'|'exec'|'shell'|'words'|'action'|'source'} Kind
 */

/**
 * @typedef {object} Row
 * @property {Kind} kind
 * @property {string[]} [values]       options that take the next word as their value, when written without `=`
 * @property {number} [operands]       operands it reads before the command (timeout's duration)
 * @property {Record<string, {values?: string[], operands?: number, strings?: string[]}>} [subcommands]  the subcommands that run a command
 * @property {string[]} [strings]      options whose value is a command line (`env -S`, `su -c`), or for `exec` the options a command follows
 * @property {string[]} [chdir]        options whose value is the directory the command runs in
 * @property {number} [chdirOperand]   the operand that is that directory (`direnv exec <dir>`)
 * @property {boolean} [posix]         a shell whose syntax the parser reads
 */

/** Value options of the package managers, in front of their subcommand. */
const NPM = ['-C', '--prefix', '-w', '--workspace', '--loglevel', '--userconfig', '--cache'];
const PNPM = ['-C', '--dir', '-F', '--filter', '--filter-prod', '-w', '--workspace-dir', '--reporter', '--loglevel', '--config'];

/** @type {Record<string, Row>} */
export const RUNNERS = {
  // The shell's own words in front of a command.
  '!': { kind: 'keyword' },
  if: { kind: 'keyword' },
  then: { kind: 'keyword' },
  else: { kind: 'keyword' },
  elif: { kind: 'keyword' },
  while: { kind: 'keyword' },
  until: { kind: 'keyword' },
  do: { kind: 'keyword' },
  // `function f { git push; }`: the name, then the body.
  function: { kind: 'argv', operands: 1 },
  coproc: { kind: 'argv' },
  time: { kind: 'argv' },
  exec: { kind: 'argv', values: ['-a'] },
  builtin: { kind: 'argv' },
  command: { kind: 'argv' },
  eval: { kind: 'words' },
  trap: { kind: 'action' },
  source: { kind: 'source' },
  '.': { kind: 'source' },

  // Programs that run their arguments as a command.
  env: {
    kind: 'argv',
    values: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-P', '-a', '--argv0', '--default-signal', '--ignore-signal', '--block-signal'],
    strings: ['-S', '--split-string'],
    chdir: ['-C', '--chdir'],
  },
  nohup: { kind: 'argv' },
  nice: { kind: 'argv', values: ['-n', '--adjustment'] },
  sudo: {
    kind: 'argv',
    values: ['-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '--close-from', '-D', '--chdir', '-r', '--role', '-t', '--type', '-T', '--command-timeout', '-U', '--other-user', '-R', '--chroot'],
    chdir: ['-D', '--chdir'],
  },
  doas: { kind: 'argv', values: ['-u', '-C'] },
  pkexec: { kind: 'argv', values: ['--user'] },
  su: { kind: 'argv', values: ['-c', '--command', '-s', '--shell', '-g', '--group', '-G', '--supp-group', '-w', '--whitelist-environment'], strings: ['-c', '--command'] },
  runuser: { kind: 'argv', values: ['-c', '--command', '-s', '--shell', '-g', '--group', '-G', '--supp-group', '-u', '--user', '-w', '--whitelist-environment'], strings: ['-c', '--command'] },
  timeout: { kind: 'argv', values: ['-s', '--signal', '-k', '--kill-after'], operands: 1 },
  gtimeout: { kind: 'argv', values: ['-s', '--signal', '-k', '--kill-after'], operands: 1 },
  stdbuf: { kind: 'argv', values: ['-i', '--input', '-o', '--output', '-e', '--error'] },
  gstdbuf: { kind: 'argv', values: ['-i', '--input', '-o', '--output', '-e', '--error'] },
  setsid: { kind: 'argv' },
  ionice: { kind: 'argv', values: ['-c', '--class', '-n', '--classdata', '-p', '--pid', '-P', '--pgid', '-u', '--uid'] },
  chrt: { kind: 'argv', values: ['-T', '--sched-runtime', '-P', '--sched-period', '-D', '--sched-deadline'], operands: 1 },
  taskset: { kind: 'argv', operands: 1 },
  numactl: { kind: 'argv', values: ['-i', '--interleave', '-N', '--cpunodebind', '-C', '--physcpubind', '-m', '--membind', '-p', '--preferred'] },
  caffeinate: { kind: 'argv', values: ['-t', '-w'] },
  arch: { kind: 'argv', values: ['-d', '-e'] },
  'sandbox-exec': { kind: 'argv', values: ['-f', '-n', '-p', '-D'] },
  flock: { kind: 'argv', values: ['-w', '--wait', '--timeout', '-E', '--conflict-exit-code', '-c', '--command'], operands: 1, strings: ['-c', '--command'] },
  script: { kind: 'argv', values: ['-c', '--command', '-F', '-t', '-T', '--log-timing', '-I', '--log-in', '-O', '--log-out', '-B', '--log-io', '-E', '--echo'], operands: 1, strings: ['-c', '--command'] },
  unbuffer: { kind: 'argv' },
  'xvfb-run': { kind: 'argv', values: ['-n', '--server-num', '-s', '--server-args', '-f', '--auth-file', '-e', '--error-file', '-p', '--xauth-protocol', '-w', '--wait'] },
  'systemd-run': { kind: 'argv', values: ['-p', '--property', '-u', '--unit', '-E', '--setenv', '-M', '--machine', '--description', '--slice', '--uid', '--gid', '--nice', '--working-directory'], chdir: ['--working-directory'] },
  'dbus-run-session': { kind: 'argv', values: ['--config-file', '--dbus-daemon'] },
  'ssh-agent': { kind: 'argv', values: ['-a', '-E', '-P', '-t'] },
  strace: { kind: 'argv', values: ['-o', '-e', '-p', '-s', '-u', '-E', '-a', '-b', '-I', '-P', '-X', '-O', '-S'] },
  ltrace: { kind: 'argv', values: ['-o', '-e', '-p', '-s', '-u', '-a', '-n', '-l', '-x'] },
  valgrind: { kind: 'argv' },
  fakeroot: { kind: 'argv', values: ['-l', '--lib', '--faked', '-s', '-i'] },
  firejail: { kind: 'argv' },
  unshare: { kind: 'argv', values: ['-S', '--setuid', '-G', '--setgid', '-R', '--root', '-w', '--wd'], chdir: ['-w', '--wd'] },
  nsenter: { kind: 'argv', values: ['-t', '--target', '-S', '--setuid', '-G', '--setgid', '-r', '--root', '-w', '--wd'], chdir: ['-w', '--wd'] },
  chroot: { kind: 'argv', values: ['--userspec', '--groups'], operands: 1 },
  torsocks: { kind: 'argv' },
  proxychains: { kind: 'argv', values: ['-f'] },
  proxychains4: { kind: 'argv', values: ['-f'] },
  busybox: { kind: 'argv' },

  // Runners that add arguments of their own.
  xargs: {
    kind: 'supplies',
    values: ['-I', '-L', '-n', '-P', '-s', '-E', '-d', '-a', '--arg-file', '--delimiter', '--eof', '--replace', '--max-lines', '--max-args', '--max-procs', '--max-chars', '--process-slot-var'],
  },
  parallel: { kind: 'supplies', values: ['-j', '--jobs', '-S', '--sshlogin', '--joblog', '--results', '--tmpdir', '-I', '--colsep', '-d', '--delimiter', '-a', '--arg-file'] },
  find: { kind: 'exec', strings: ['-exec', '-execdir', '-ok', '-okdir'] },

  // Package and environment managers whose subcommand runs a command.
  npx: { kind: 'argv', values: ['-p', '--package', '-c', '--call', '-w', '--workspace'], strings: ['-c', '--call'] },
  pnpx: { kind: 'argv', values: ['-p', '--package'] },
  bunx: { kind: 'argv', values: ['-p', '--package'] },
  uvx: { kind: 'argv', values: ['--from', '--with', '-p', '--python'] },
  npm: { kind: 'argv', values: NPM, chdir: ['-C', '--prefix'], subcommands: { exec: { values: ['-p', '--package', '-c', '--call', '-w', '--workspace'], strings: ['-c', '--call'] }, x: { values: ['-p', '--package', '-c', '--call'], strings: ['-c', '--call'] } } },
  pnpm: { kind: 'argv', values: PNPM, chdir: ['-C', '--dir'], subcommands: { exec: { values: PNPM }, dlx: { values: ['--package'] } } },
  yarn: { kind: 'argv', values: ['--cwd'], chdir: ['--cwd'], subcommands: { exec: {}, dlx: { values: ['-p', '--package'] } } },
  bun: { kind: 'argv', values: ['--cwd', '-c', '--config'], chdir: ['--cwd'], subcommands: { x: {}, exec: {} } },
  uv: { kind: 'argv', values: ['--directory', '--project', '--config-file', '--cache-dir'], chdir: ['--directory', '--project'], subcommands: { run: { values: ['--with', '--python', '-p', '--package', '--env-file', '--group', '--extra'] } } },
  poetry: { kind: 'argv', values: ['-C', '--directory', '-P', '--project'], chdir: ['-C', '--directory', '-P', '--project'], subcommands: { run: {} } },
  pipenv: { kind: 'argv', subcommands: { run: {} } },
  conda: { kind: 'argv', subcommands: { run: { values: ['-n', '--name', '-p', '--prefix', '--cwd'] } } },
  bundle: { kind: 'argv', subcommands: { exec: {} } },
  mise: { kind: 'argv', values: ['-C', '--cd', '-E', '--env'], chdir: ['-C', '--cd'], subcommands: { exec: { values: ['-C', '--cd', '-j', '--jobs'] }, x: { values: ['-C', '--cd', '-j', '--jobs'] } } },
  asdf: { kind: 'argv', subcommands: { exec: {} } },
  direnv: { kind: 'argv', subcommands: { exec: { operands: 1 } }, chdirOperand: 0 },
  'nix-shell': { kind: 'argv', values: ['--run', '--command', '-p', '--packages', '-A', '--attr', '-I', '--arg', '--argstr'], strings: ['--run', '--command'] },
  op: { kind: 'argv', subcommands: { run: { values: ['--env-file', '--account'] } } },
  doppler: { kind: 'argv', subcommands: { run: { values: ['-p', '--project', '-c', '--config', '--command'], strings: ['--command'] } } },
  'aws-vault': { kind: 'argv', subcommands: { exec: { operands: 1, values: ['-d', '--duration', '-t', '--mfa-token', '-r', '--region'] } } },
  dotenv: { kind: 'argv', values: ['-e', '-v', '-p', '-c'] },
  'env-cmd': { kind: 'argv', values: ['-f', '--file', '-e', '--environments', '-r', '--rc-file'] },
  'cross-env': { kind: 'argv' },
  'cross-env-shell': { kind: 'argv' },
  watch: { kind: 'words', values: ['-n', '--interval', '-d', '-q', '--equexit'] },

  // Shells. A POSIX shell's -c string is read as a command line; the others'
  // syntax differs where it matters — fish's `(…)` is a substitution, a
  // backtick is PowerShell's escape — and what they run is not read.
  sh: { kind: 'shell', posix: true },
  bash: { kind: 'shell', posix: true },
  rbash: { kind: 'shell', posix: true },
  zsh: { kind: 'shell', posix: true },
  dash: { kind: 'shell', posix: true },
  ash: { kind: 'shell', posix: true },
  ksh: { kind: 'shell', posix: true },
  ksh93: { kind: 'shell', posix: true },
  mksh: { kind: 'shell', posix: true },
  pdksh: { kind: 'shell', posix: true },
  yash: { kind: 'shell', posix: true },
  posh: { kind: 'shell', posix: true },
  fish: { kind: 'shell' },
  csh: { kind: 'shell' },
  tcsh: { kind: 'shell' },
  pwsh: { kind: 'shell' },
  powershell: { kind: 'shell' },
  cmd: { kind: 'shell' },
  nu: { kind: 'shell' },
  xonsh: { kind: 'shell' },
  elvish: { kind: 'shell' },
};

/** The program words a shell variable names as a POSIX shell: `$SHELL -c '…'`. */
const SHELL_VARIABLES = ['$SHELL', '${SHELL}'];

/**
 * The row for a program word, or null. A word the shell fills in names no
 * program, except `$SHELL`, read as a POSIX shell.
 *
 * @param {string} name  the program's basename
 * @param {boolean} filled
 * @returns {Row|null}
 */
export function runnerOf(name, filled) {
  if (filled) return SHELL_VARIABLES.includes(name) ? RUNNERS.sh : null;
  return Object.hasOwn(RUNNERS, name) ? RUNNERS[name] : null;
}

/** The programs that run the words after their options as a command, as a list. */
export const WRAPPERS = Object.keys(RUNNERS).filter((name) => ['argv', 'supplies'].includes(RUNNERS[name].kind));

/**
 * A word of a command, as the parser hands it over.
 *
 * @typedef {object} Word
 * @property {string} text
 * @property {boolean} quoted
 * @property {boolean} filled
 */

/**
 * Where a program's options end, GNU style: a cluster of short options, a long
 * option with its value after `=` or in the next word, `--` ending them. A
 * short option that takes a value takes the rest of its cluster, or the next
 * word.
 *
 * @param {Word[]} words
 * @param {number} from     the first word after the program
 * @param {string[]} values options that take a value
 * @returns {{at: number, seen: Array<{name: string, value: Word|null, at: number}>}}  `at`: the first word that is not an option
 */
export function options(words, from, values = []) {
  /** @type {Array<{name: string, value: Word|null, at: number}>} */
  const seen = [];
  let at = from;

  while (at < words.length) {
    const { text } = words[at];
    if (text === '--') return { at: at + 1, seen };
    if (!text.startsWith('-') || text === '-') break;

    if (text.startsWith('--')) {
      const eq = text.indexOf('=');
      const name = eq === -1 ? text : text.slice(0, eq);
      if (eq !== -1) {
        seen.push({ name, value: { ...words[at], text: text.slice(eq + 1) }, at });
        at += 1;
      } else if (values.includes(name)) {
        seen.push({ name, value: words[at + 1] ?? null, at: at + 1 });
        at += 2;
      } else {
        seen.push({ name, value: null, at });
        at += 1;
      }
      continue;
    }

    // A cluster: each letter an option, the first that takes a value taking
    // the rest of the cluster, or the next word.
    let taken = false;
    for (let index = 1; index < text.length; index += 1) {
      const name = `-${text[index]}`;
      if (!values.includes(name)) {
        seen.push({ name, value: null, at });
        continue;
      }
      const rest = text.slice(index + 1);
      if (rest !== '') seen.push({ name, value: { ...words[at], text: rest }, at });
      else {
        seen.push({ name, value: words[at + 1] ?? null, at: at + 1 });
        taken = true;
      }
      break;
    }
    at += taken ? 2 : 1;
  }

  return { at, seen };
}

/**
 * What a POSIX or other shell is asked to run, read from its options: a `-c`
 * string, its standard input, or a script file.
 *
 * bash, zsh and the rest take `-c` anywhere among their options, and the
 * string is the first word after them; `-o` and `-O` take an option's name;
 * `-s` reads standard input whatever follows.
 *
 * @param {Word[]} words  the shell's words, its name first
 * @returns {{command: number|null, stdin: boolean, script: number|null}}  indexes into words
 */
export function shellRuns(words) {
  let at = 1;
  let commandOption = false;
  let stdin = false;

  while (at < words.length) {
    const { text } = words[at];
    if (text === '--' || text === '-') {
      at += 1;
      break;
    }
    if (text.startsWith('--')) {
      at += ['--rcfile', '--init-file', '--emulate'].includes(text) ? 2 : 1;
      continue;
    }
    if (!/^[-+][A-Za-z]+$/.test(text)) break;
    const letters = text.slice(1);
    if (text.startsWith('-') && letters.includes('c')) commandOption = true;
    if (text.startsWith('-') && letters.includes('s')) stdin = true;
    // -o and -O take the option's name as the next word, one per letter.
    at += 1 + [...letters].filter((letter) => letter === 'o' || letter === 'O').length;
  }

  if (commandOption) return { command: at < words.length ? at : null, stdin: false, script: null };
  if (stdin || at >= words.length) return { command: null, stdin: true, script: null };
  return { command: null, stdin: false, script: at };
}
