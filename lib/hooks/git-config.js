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

// The configuration a git command runs with, read by git itself, where the
// command runs, with what the command gives it: its own `-c`, `--config-env`,
// `-C`, `--git-dir` and `--work-tree`, and the variables in front of it that
// decide which files git reads — GIT_CONFIG_COUNT and its keys,
// GIT_CONFIG_PARAMETERS, GIT_CONFIG_GLOBAL, HOME and the rest.
//
// git reads them rather than this module, so includes, conditional includes
// and the quoting of GIT_CONFIG_PARAMETERS are read as git reads them, and a
// configuration git cannot read is one the gate cannot either: a failure, for
// the rules to refuse on. Only what decides the configuration goes into the
// read: an option that does anything else, and every other variable of the
// line, stays out of the gate's own process.
//
// One read covers everything the gate asks of the configuration — aliases,
// where a push goes and what it sends, the URL it is sent to, and what it
// runs on the way — and resolve.js reads it once per place and per command
// shape.

import { readdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

import * as git from '../git.js';

/**
 * The sections the gate reads: aliases, and what decides a push — where it
 * goes among them: the URLs of a remote, and url.<base>.insteadOf and
 * pushInsteadOf, which rewrite them — and what a push runs: the ssh command,
 * the credential helpers, a remote's receive-pack (git-runners.js).
 */
export const PATTERN = '^((alias|branch|push|remote|url|credential)\\.|core\\.sshcommand$)';

/**
 * How long one read may take. The hook has ten seconds for its whole answer
 * (lib/hooks/runner.js), and a read takes a few milliseconds; one that hangs
 * — a configuration read from a pipe, a filesystem that does not answer — is
 * a read that failed.
 */
const READ_TIMEOUT_MS = 3_000;

/** Room for a clone with thousands of branches, two or three keys each. */
const MAX_BUFFER = 16 * 1024 * 1024;

/** git's options in front of the subcommand that decide which configuration it reads. */
const LOCATION_OPTIONS = ['-c', '--config-env', '-C', '--git-dir', '--work-tree', '--bare'];

/** Those of them that take their value as the next word when written without `=`. */
const VALUED = ['-c', '--config-env', '-C', '--git-dir', '--work-tree'];

/** Variables that decide which configuration git reads, or add to it. */
const CONFIG_ENVIRONMENT = /^(GIT_CONFIG\w*|GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_CEILING_DIRECTORIES|GIT_DISCOVERY_ACROSS_FILESYSTEM|HOME|XDG_CONFIG_HOME)$/;

/**
 * Whether a variable decides which configuration git reads.
 *
 * @param {string} name
 * @returns {boolean}
 */
export function decidesConfiguration(name) {
  return CONFIG_ENVIRONMENT.test(name);
}

/**
 * What of a command decides the configuration it reads.
 *
 * `fromEnvironment` are the variables its `--config-env` reads a value from,
 * which decide its configuration as much as those decidesConfiguration names.
 * `unseen` says why a value that decides it is not the one git will get — the
 * shell fills it in — when one is not. Which words the shell fills in is the
 * parser's mark (command-parse.js), the one every rule reads: a `$` in single
 * quotes is a character of the path, and a substitution is kept in the word
 * it fills.
 *
 * `filledGlobals` says, for each of `globals`, whether the shell fills it in:
 * what git hands a command it runs — a `!` alias, an --exec — is the same
 * words, filled in the same way.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {{globals: string[], filledGlobals: boolean[], env: Record<string, string>, fromEnvironment: Set<string>, unseen: string|null}}
 */
export function runsWith(command) {
  /** @type {string[]} */
  const globals = [];
  /** @type {boolean[]} */
  const filledGlobals = [];
  /** @type {Set<string>} */
  const fromEnvironment = new Set();
  const written = command.globals ?? [];
  const filledGlobal = command.filled?.globals ?? [];
  /** @type {string|null} */
  let unseen = null;
  const fills = (name) => `${name} is given a value the shell fills in when the command runs, so the gate cannot read the configuration git will read`;

  for (let index = 0; index < written.length; index += 1) {
    const option = written[index];
    const name = option.split('=')[0];
    if (!LOCATION_OPTIONS.includes(name)) continue;

    globals.push(option);
    filledGlobals.push(Boolean(filledGlobal[index]));
    let filled = Boolean(filledGlobal[index]);
    let value = option.includes('=') ? option.slice(option.indexOf('=') + 1) : null;
    if (value === null && VALUED.includes(option) && index + 1 < written.length) {
      value = written[index + 1];
      filled = Boolean(filledGlobal[index + 1]);
      globals.push(value);
      filledGlobals.push(filled);
      index += 1;
    }
    if (filled) unseen ??= fills(name);
    if (name === '--config-env' && value?.includes('=')) fromEnvironment.add(value.slice(value.indexOf('=') + 1));
  }

  /** @type {Record<string, string>} */
  const env = {};
  const assignments = command.assignments ?? [];

  for (const [index, assignment] of assignments.entries()) {
    const at = assignment.indexOf('=');
    const name = assignment.slice(0, at);
    const value = assignment.slice(at + 1);
    if (!decidesConfiguration(name) && !fromEnvironment.has(name)) continue;

    // A leading ~ is the shell's to expand as well.
    if (command.filled?.assignments?.[index] || value.startsWith('~')) {
      unseen ??= fills(name);
      continue;
    }
    env[name] = value;
  }

  return { globals, filledGlobals, env, fromEnvironment, unseen };
}

/**
 * @typedef {object} Place
 * @property {string} cwd                    where the command starts
 * @property {string[]} globals              runsWith's
 * @property {Record<string, string>} env    runsWith's, over `base`
 */

/**
 * @typedef {object} ReadOptions
 * @property {Record<string, string|undefined>} [base]  the environment the read starts from; this process's when not given
 * @property {Function} [exec]                          lib/git.js's runner seam
 */

/**
 * The first line git wrote about a failure, or what went wrong running it.
 *
 * @param {any} error
 * @returns {string}
 */
function failure(error) {
  if (error?.killed) return `git did not answer within ${READ_TIMEOUT_MS / 1000}s`;
  const said = String(error?.stderr ?? '').trim().split('\n')[0];
  return said || String(error?.message ?? error).split('\n')[0];
}

/**
 * `git config -z` output as entries: `key\nvalue\0`, or `key\0` for a key
 * set with no value, which git reads as true.
 *
 * @param {string} stdout
 * @returns {Array<{key: string, value: string|null}>}
 */
function entriesOf(stdout) {
  return stdout
    .split('\0')
    .filter((chunk) => chunk !== '')
    .map((chunk) => {
      const at = chunk.indexOf('\n');
      return at === -1 ? { key: chunk, value: null } : { key: chunk.slice(0, at), value: chunk.slice(at + 1) };
    });
}

/**
 * The configuration of PATTERN's sections, as git reads it at a place.
 *
 * @param {Place} place
 * @param {ReadOptions} [options]
 * @returns {Promise<{ok: true, entries: Array<{key: string, value: string|null}>} | {ok: false, error: string}>}
 */
export async function readConfig(place, options = {}) {
  try {
    const stdout = await git.text([...place.globals, 'config', '-z', '--get-regexp', PATTERN], {
      cwd: place.cwd,
      env: { ...(options.base ?? process.env), ...place.env },
      timeout: READ_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
      exec: options.exec,
    });
    return { ok: true, entries: entriesOf(stdout) };
  } catch (error) {
    // Exit 1 with nothing said is git's answer for a pattern nothing matched.
    if (error?.code === 1 && String(error.stdout ?? '') === '' && String(error.stderr ?? '').trim() === '') return { ok: true, entries: [] };
    return { ok: false, error: `the git configuration could not be read: ${failure(error)}` };
  }
}

/**
 * The branch HEAD is on at a place, and the remotes git would read from a
 * file there: the names under .git/remotes and .git/branches of the
 * repository's common directory. Outside a repository, or on no branch, the
 * branch is null.
 *
 * `git branch --show-current`, as lib/repo.js reads the branch: it answers in
 * a repository with no commit yet, and says nothing on a detached HEAD.
 *
 * @param {Place} place
 * @param {ReadOptions} [options]
 * @returns {Promise<{branch: string|null, files: string[]}>}
 */
export async function readRepository(place, options = {}) {
  const how = { cwd: place.cwd, env: { ...(options.base ?? process.env), ...place.env }, timeout: READ_TIMEOUT_MS, exec: options.exec };
  const [current, common] = await Promise.all([
    git.trimmedOrNull([...place.globals, 'branch', '--show-current'], how),
    git.trimmedOrNull([...place.globals, 'rev-parse', '--git-common-dir'], how),
  ]);
  const branch = current || null;
  if (!common) return { branch, files: [] };

  // rev-parse names the directory relative to where it ran: after -C, there.
  const ran = [];
  for (let index = 0; index < place.globals.length; index += 1) {
    if (place.globals[index] === '-C' && index + 1 < place.globals.length) ran.push(place.globals[index + 1]);
  }
  const directory = isAbsolute(common) ? common : resolve(place.cwd, ...ran, common);

  /** @type {string[]} */
  const files = [];
  for (const kind of ['remotes', 'branches']) {
    try {
      files.push(...(await readdir(join(directory, kind))));
    } catch {
      // No such directory: no remote of this kind. Nearly every repository.
    }
  }
  return { branch, files };
}
