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

// What a repository's configuration makes of a `git push`: the remote it goes
// to when the line names none, what each remote it may go to is set to push,
// and the branch a push that names no refspec sends. The rules in rules.js
// refuse on the settings as they refuse on the line, and dispatch.js checks
// the token against the branch. The entries come from git-config.js, read
// where the push runs; this module reads nothing itself.
//
// Each of these decided a push the gate judged by its line alone:
//
//   - remote.<r>.push, the refspec a push to <r> that names none uses: set
//     to a + refspec earlier with `git config`, it turned a plain push,
//     answered by a token, into a forced one;
//   - remote.<r>.mirror: a push to <r> that names no refspec force-updates
//     every ref on the remote and deletes the rest;
//   - branch.<b>.pushRemote, remote.pushDefault, branch.<b>.remote, and with
//     one remote that one, choose <r> when the line names none;
//   - push.default and remote.<r>.push choose the branch a plain push lands
//     on: under push.default=upstream a branch tracking main pushed to main,
//     on the token for the branch HEAD is on;
//   - a remote git still reads from a file under .git/remotes or .git/branches
//     when the configuration gives it no URL, and `git config` does not show.
//
// Which word of the line names the remote the line alone cannot always say:
// the value of an option written apart, `-o ci.skip`, reads as one. So the
// settings of every remote the push may go to are read — each word the line
// names and the one git falls back to — which can only cost a refusal.

import { couldBe, operands } from './push-args.js';

/** @typedef {{key: string, value: string|null}} Entry */

/**
 * What a push is sent with, read from the configuration where it runs.
 *
 * `settings` are remote.<r>.push and remote.<r>.mirror for every remote the
 * push may go to; a mirror with no value is git's true. `target` is the
 * branch a push that names no refspec lands on, null when the line names one
 * — the line says where — or HEAD is on no branch. `legacy` are the remotes
 * the push may go to that git would read from a file. `unread` says what
 * could not be told, when something could not.
 *
 * @typedef {object} PushFacts
 * @property {string|null} branch
 * @property {Array<{remote: string, key: 'push'|'mirror', value: string|null}>} settings
 * @property {string|null} target
 * @property {string[]} legacy
 * @property {string|null} unread
 */

/**
 * Every entry for a key, in the order git reads them. Keys come from git as
 * it writes them: section and variable lower case, the subsection as set.
 *
 * @param {Entry[]} entries
 * @param {string} key
 * @returns {Entry[]}
 */
function each(entries, key) {
  return entries.filter((entry) => entry.key === key);
}

/**
 * The last value set for a key — git's for a single-valued one — or
 * undefined when none is set.
 *
 * @param {Entry[]} entries
 * @param {string} key
 * @returns {string|null|undefined}
 */
function last(entries, key) {
  return each(entries, key).at(-1)?.value;
}

/**
 * Every remote the configuration defines: a key `remote.<name>.<variable>`
 * names one, a name with dots in it included.
 *
 * @param {Entry[]} entries
 * @returns {string[]}
 */
function remotes(entries) {
  /** @type {Set<string>} */
  const names = new Set();
  for (const { key } of entries) {
    if (!key.startsWith('remote.')) continue;
    const dot = key.lastIndexOf('.');
    if (dot > 'remote.'.length) names.add(key.slice('remote.'.length, dot));
  }
  return [...names];
}

/**
 * The remote git pushes to when the line names none, as it chooses one: the
 * branch's pushRemote, remote.pushDefault, the branch's remote, the one remote
 * when there is only one, origin.
 *
 * @param {Entry[]} entries
 * @param {string|null} branch
 * @returns {string}
 */
export function defaultRemote(entries, branch) {
  const chosen =
    (branch ? last(entries, `branch.${branch}.pushremote`) : null) ||
    last(entries, 'remote.pushdefault') ||
    (branch ? last(entries, `branch.${branch}.remote`) : null);
  if (chosen) return chosen;

  const defined = remotes(entries);
  return defined.length === 1 ? defined[0] : 'origin';
}

/**
 * A name git would look for under .git/remotes and .git/branches: not empty,
 * not `.` or `..`, no path separator.
 *
 * @param {string} name
 * @returns {boolean}
 */
function nickname(name) {
  return name !== '' && name !== '.' && name !== '..' && !/[/\\]/.test(name);
}

/**
 * A ref as the token knows a branch: refs/heads/ taken off.
 *
 * @param {string} ref
 * @returns {string}
 */
function shortName(ref) {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}

/**
 * The branch a push to `remote` that names no refspec lands on.
 *
 * One refspec in remote.<r>.push is its destination, HEAD read as the branch.
 * Several, or a pattern, push several refs, and the branch stands for them as
 * it does for `--all`. Without one, push.default decides: upstream sends the
 * branch to the one it tracks; the others send it under its own name, or
 * refuse.
 *
 * @param {Entry[]} entries
 * @param {string} remote
 * @param {string} branch
 * @returns {string}
 */
function landsOn(entries, remote, branch) {
  const specs = each(entries, `remote.${remote}.push`).map((entry) => entry.value ?? '');
  if (specs.length === 1 && !specs[0].includes('*')) {
    const spec = specs[0].replace(/^\+/, '');
    const colon = spec.indexOf(':');
    const destination = colon === -1 ? spec : spec.slice(colon + 1);
    return destination === 'HEAD' || destination === '' ? branch : shortName(destination);
  }
  if (specs.length > 0) return branch;

  const mode = String(last(entries, 'push.default') ?? 'simple').toLowerCase();
  const merge = last(entries, `branch.${branch}.merge`);
  return (mode === 'upstream' || mode === 'tracking') && merge ? shortName(merge) : branch;
}

/**
 * What the configuration makes of a push.
 *
 * @param {import('./command-parse.js').ParsedCommand} command  a `git push`
 * @param {Entry[]} entries  the configuration where it runs
 * @param {{branch: string|null, files?: string[]}} where  the branch HEAD is on there, and the names under .git/remotes and .git/branches
 * @returns {PushFacts}
 */
export function pushFacts(command, entries, where) {
  const { branch } = where;
  const named = operands(command);
  const repo = command.args
    .filter((arg) => couldBe(arg, 'repo') && arg.includes('='))
    .map((arg) => arg.slice(arg.indexOf('=') + 1));
  const fallback = defaultRemote(entries, branch);
  const candidates = [...new Set([...named, ...repo, fallback])];

  /** @type {PushFacts['settings']} */
  const settings = [];
  for (const remote of candidates) {
    for (const entry of each(entries, `remote.${remote}.push`)) settings.push({ remote, key: 'push', value: entry.value });
    const mirror = each(entries, `remote.${remote}.mirror`).at(-1);
    if (mirror) settings.push({ remote, key: 'mirror', value: mirror.value });
  }

  const legacy = candidates.filter(
    (remote) => nickname(remote) && (where.files ?? []).includes(remote) && last(entries, `remote.${remote}.url`) === undefined,
  );

  let target = null;
  /** @type {string|null} */
  let unread = null;
  if (named.length < 2 && branch) {
    // The one word may name the remote, or be an option's value with the
    // remote left to the default; where the two would land differently, the
    // line could be read either way.
    const remotesMeant = [...new Set([named[0] ?? repo[0] ?? fallback, ...(named.length === 1 ? [fallback] : [])])];
    const landings = [...new Set(remotesMeant.map((remote) => landsOn(entries, remote, branch)))];
    if (landings.length === 1) target = landings[0];
    else
      unread = `the configuration sends this push to ${landings.join(' or ')}, depending on which word of the line names the remote; name the remote and the branch: git push <remote> <branch>`;
  }

  if (legacy.length > 0) {
    unread = `${legacy.join(', ')} ${legacy.length === 1 ? 'is a remote' : 'are remotes'} git reads from a file under .git/remotes or .git/branches, which the gate does not read; move it into the configuration first: git remote rename ${legacy[0]} ${legacy[0]}`;
  }

  return { branch, settings, target, legacy, unread };
}
