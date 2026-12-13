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

// A command read as the pdkit it starts, if it starts one: the command and
// the action pdkit reads from its words, read by lib/argv.js — the function
// lib/cli.js dispatches on — and up to where the shell, or a program in
// front, decides a word when the command runs.
//
// pdkit is started by its name: bin/pdkit, which the plugin puts first on the
// PATH of every command a session runs, the link to it the plugin makes where
// that path cannot go on PATH, a path to either, or pdkit.cmd, its form for
// cmd.exe. In any case: a file system that ignores case, macOS's by default,
// runs it under any spelling. And as the script node runs, `node
// <path>/bin/pdkit`. What runs it, the parser (command-parse.js) has taken
// off already: env, sudo, npx, a shell's -c string, a subshell, a chain.
//
// For deferred.js, which refuses pdkit's own writes in a command an
// automation would run later. The package declares no bin, so npm and npx
// start no pdkit under the package's name. Pure: no I/O.

import { parseArgs } from '../argv.js';
import { RUNNERS } from './runners.js';

/** The names pdkit is started by, in lower case. */
export const NAMES = Object.freeze(['pdkit', 'pdkit.cmd']);

/** Node, under the name some distributions give it too. */
const NODES = ['node', 'nodejs'];

/**
 * Node's options that take the next word as their value when written without
 * `=`, as `node --help` of Node 24 lists them: the word after one is its
 * value, not the script. One a later Node adds is read as taking none, and
 * its value as the script.
 */
const NODE_VALUES = [
  '-C',
  '--conditions',
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '--input-type',
  '--env-file',
  '--env-file-if-exists',
  '--title',
  '--inspect-port',
  '--debug-port',
  '--redirect-warnings',
  '--disable-warning',
  '--diagnostic-dir',
  '--report-dir',
  '--report-directory',
  '--report-filename',
  '--report-signal',
  '--cpu-prof-dir',
  '--cpu-prof-name',
  '--cpu-prof-interval',
  '--heap-prof-dir',
  '--heap-prof-name',
  '--heap-prof-interval',
  '--heapsnapshot-near-heap-limit',
  '--heapsnapshot-signal',
  '--dns-result-order',
  '--icu-data-dir',
  '--openssl-config',
  '--secure-heap',
  '--secure-heap-min',
  '--tls-cipher-list',
  '--tls-keylog',
  '--unhandled-rejections',
  '--use-largepages',
  '--watch-path',
  '--watch-kill-signal',
  '--max-http-header-size',
  '--localstorage-file',
  '--snapshot-blob',
  '--build-snapshot-config',
  '--experimental-config-file',
  '--experimental-sea-config',
  '--allow-fs-read',
  '--allow-fs-write',
  '--disable-proto',
  '--trace-event-categories',
  '--trace-event-file-pattern',
  '--trace-require-module',
  '--v8-pool-size',
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-shard',
  '--test-concurrency',
  '--test-timeout',
];

/**
 * Node's options with which it runs no script of the line's: code written on
 * the line, a syntax check, the test runner, a package's script, the REPL.
 * What code runs is not read (specification, section 11).
 */
const NODE_NO_SCRIPT = ['-e', '--eval', '-p', '--print', '-c', '--check', '--test', '--run', '-i', '--interactive'];

/** The programs that add arguments of their own to the command they run, or put them in place of a word: xargs, parallel, find -exec. */
const SUPPLIERS = Object.keys(RUNNERS).filter((name) => ['supplies', 'exec'].includes(RUNNERS[name].kind));

/**
 * What a line has pdkit run. `name` and `action` are the command and the word
 * after it as pdkit reads them, each where it is certain; `unread` says why
 * the words from some point on are not, null when every word is as written —
 * a command or an action pdkit reads before that point is certain all the
 * same. `script` is the script node runs, when node starts pdkit.
 *
 * @typedef {object} PdkitCall
 * @property {string|undefined} name
 * @property {string|undefined} action
 * @property {string|null} unread
 * @property {string|null} script
 */

/** The last component of a path, in lower case. */
const basename = (word) => word.slice(word.lastIndexOf('/') + 1).toLowerCase();

/**
 * The pdkit a command starts, or null when it starts none.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {PdkitCall|null}
 */
export function pdkitCall(command) {
  if (command.filled?.program) return null;
  const program = String(command.program ?? '').toLowerCase();
  const node = NODES.includes(program);
  if (!node && !NAMES.includes(program)) return null;

  // Under xargs, parallel or find -exec — directly, or in a shell one of them
  // starts — a word may be one the program puts in, node's script among them.
  const supplier = command.filled?.supplied ?? (command.wrappers ?? []).map((wrapper) => wrapper.split(' ')[0]).find((name) => SUPPLIERS.includes(name)) ?? null;
  if (supplier) {
    const what = node ? 'the gate cannot tell which script node runs' : 'no word pdkit reads is certain';
    return { name: undefined, action: undefined, unread: `${supplier} adds arguments of its own when it runs the command, or puts them in place of a word, so ${what}`, script: null };
  }

  const words = (command.args ?? []).map((text, index) => ({ text, filled: Boolean(command.filled?.args?.[index]) }));
  if (!node) return { ...read(words), script: null };

  const started = scriptOf(words);
  if (started === null) return null;
  if ('unread' in started) return { name: undefined, action: undefined, unread: started.unread, script: null };
  if (!NAMES.includes(basename(started.script.text))) return null;
  return { ...read(words.slice(started.at + 1)), script: started.script.text };
}

/**
 * The script node runs: the first word past its options and their values, or
 * the word after `--`. Null when it runs none of the line's; unread when the
 * shell fills in a word before it, or it, since what such a word becomes
 * decides which word the script is.
 *
 * @param {Array<{text: string, filled: boolean}>} words  node's, after its name
 * @returns {{script: {text: string, filled: boolean}, at: number} | {unread: string} | null}
 */
function scriptOf(words) {
  const unread = (word) => ({ unread: `the shell fills in ${word.text} when the command runs, so the gate cannot tell which script node runs` });

  for (let at = 0; at < words.length; at += 1) {
    const word = words[at];
    if (word.filled) return unread(word);
    if (word.text === '--') {
      const script = words[at + 1];
      if (!script) return null;
      return script.filled ? unread(script) : { script, at: at + 1 };
    }
    if (word.text === '-' || !word.text.startsWith('-')) return { script: word, at };

    const long = word.text.startsWith('--');
    const name = long ? word.text.split('=')[0] : word.text.slice(0, 2);
    if (NODE_NO_SCRIPT.includes(name)) return null;
    // A value in the next word: a long option without `=`, a short one alone.
    if (NODE_VALUES.includes(name) && (long ? !word.text.includes('=') : word.text.length === 2)) {
      at += 1;
      if (words[at]?.filled) return unread(words[at]);
    }
  }
  return null;
}

/**
 * The command and the action pdkit reads from its words, as far as they are
 * the words written: lib/argv.js reads the words before the first the shell
 * fills in, and what it finds among them pdkit finds too, since whether a
 * word is the command or the action depends on that word and the one before
 * it alone.
 *
 * @param {Array<{text: string, filled: boolean}>} words  pdkit's, after its name or its script
 * @returns {{name: string|undefined, action: string|undefined, unread: string|null}}
 */
function read(words) {
  const at = words.findIndex((word) => word.filled);
  const { command, args } = parseArgs((at === -1 ? words : words.slice(0, at)).map((word) => word.text));
  return {
    name: command,
    action: args[0],
    unread: at === -1 ? null : `the shell fills in ${words[at].text} when the command runs, so what pdkit reads from that word on is not on the line`,
  };
}
