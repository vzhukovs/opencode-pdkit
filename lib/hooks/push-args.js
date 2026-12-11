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

// A `git push`'s arguments, read the way git reads them: the long option an
// abbreviation names, the leases the push takes, its remote and refspecs, and
// what `-c` sets for a remote. The deny rules in rules.js stand on these
// readings; deciding is theirs.
//
// Each reading here is one git makes and the text alone does not show, and
// each let a push that replaces the branch through the gate as an ordinary
// one, answered by a token:
//
//   - git takes any unambiguous prefix of a long option for the option:
//     `--force-w` is `--force-with-lease`, `--m` is `--mirror`, `--de` is
//     `--delete`.
//   - the commit a lease expects goes through git's revision parser. A ref
//     name there reads the remote-tracking ref the bare form reads, and a short
//     id is looked up as a ref first, so a tag named like it stands in for it.
//     Only a whole object id is read as the commit itself.
//   - a `+` on a refspec forces that ref as --force does, and git lets it
//     override a lease, explicit or not. So does a `+` in `remote.<name>.push`,
//     the refspec a push that names none uses, which `-c` sets on the command
//     line.
//
// Against a bare repository holding a commit somebody else pushed, with the
// tracking ref fetched onto it, each of these dropped it: `--force-w`; a ref,
// and a short id a tag of the same name shadowed, after the colon; a + beside
// an explicit lease that was stale; and a + set by -c.
//
// It also reads which branches the refspecs send, each of which a token has to
// cover: `git push origin <b> main` sent main on the token for <b>.
//
// This module reads the arguments as written: what a substitution, a variable
// or xargs supplies when the command runs is not here — the parser marks it,
// and rules.js refuses a push with it — and neither is what an alias or the
// repository's own configuration adds.

/** A whole object id: 40 hex digits, or 64 in a repository that uses SHA-256. */
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * Long options of git push whose whole name begins another's. git reads a
 * whole name as the option it names, never as an abbreviation of a longer
 * one: `--force` is --force, not the `--force-with-lease` its letters begin.
 * No other option of git push has a name that begins one the rules read.
 */
const WHOLE = ['force'];

/**
 * Whether git could read an argument as the long option `--<name>`: the
 * whole name, or a prefix of it, with or without `=<value>`.
 *
 * A prefix git finds in more than one option it calls ambiguous and pushes
 * nothing. Read here as every option it begins, such an argument is held to
 * the strictest of them: today's git refuses it anyway, and a git whose
 * options differ cannot make it the one the rules let through.
 *
 * @param {string} arg
 * @param {string} name  the option's whole name, without the dashes
 * @returns {boolean}
 */
export function couldBe(arg, name) {
  if (!arg.startsWith('--')) return false;
  const written = arg.slice(2).split('=')[0];
  if (written === '' || !name.startsWith(written)) return false;
  return written === name || !WHOLE.includes(written);
}

/**
 * Each lease the push takes, as written after `=`; null for the bare form.
 *
 * A value written apart is no lease's: git gives --force-with-lease its value
 * only after `=`, and reads the next word as an operand.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {Array<string|null>}
 */
export function leases(command) {
  return command.args
    .filter((arg) => couldBe(arg, 'force-with-lease'))
    .map((arg) => {
      const at = arg.indexOf('=');
      return at === -1 ? null : arg.slice(at + 1);
    });
}

/**
 * Whether a lease names the commit it expects the ref to hold:
 * `<ref>:<whole object id>`, the one form git-push(1) gives whose expectation
 * is not read from the remote-tracking ref.
 *
 * git splits the value at its first colon; a ref's name cannot hold one.
 *
 * @param {string|null} lease
 * @returns {boolean}
 */
export function namesCommit(lease) {
  if (lease === null) return false;
  const colon = lease.indexOf(':');
  return colon > 0 && OBJECT_ID.test(lease.slice(colon + 1));
}

/**
 * The long options of git push that take their value as the next word when it
 * is written apart. Every ref a push sends is checked against a token, so the
 * value of one, read as a refspec, would be a ref no token covers:
 * `git push -o ci.skip origin <b>` refused for `ci.skip`. An option a later
 * git adds is read as a flag, and its value as a refspec — a refusal at
 * worst.
 */
const VALUED = ['repo', 'receive-pack', 'exec', 'push-option', 'recurse-submodules'];

/**
 * What the push names besides its options: the remote, then the refspecs,
 * with the value of each option that takes one left out — `-o <value>`,
 * `--repo <remote>`, by any prefix git takes for it — and everything after
 * `--` kept.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {string[]}
 */
export function operands(command) {
  const words = command.args.slice(1);
  /** @type {string[]} */
  const found = [];

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word === '--') {
      found.push(...words.slice(index + 1));
      break;
    }
    if (word.startsWith('--')) {
      if (!word.includes('=') && VALUED.some((name) => couldBe(word, name))) index += 1;
      continue;
    }
    if (word.startsWith('-') && word.length > 1) {
      // -o is the one short option that takes a value: the rest of its
      // cluster, or the next word.
      if (/^-[A-Za-z0-9]*o$/.test(word)) index += 1;
      continue;
    }
    found.push(word);
  }

  return found;
}

/**
 * A ref as the token knows a branch: refs/heads/ taken off.
 *
 * @param {string} ref
 * @returns {string}
 */
export function shortName(ref) {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}

/**
 * The branches the refspecs on the line send, each as a token names a branch;
 * none when the line names no refspec, which leaves it to the configuration
 * (push-config.js). `every` says why the push sends every branch, or every one
 * a pattern matches, which no token covers: `--all`, `--branches`, `:`, a `*`.
 *
 * A refspec's destination is after its colon, or the refspec itself; `HEAD`
 * and `@` there are the branch HEAD is on, as git pushes `git push origin
 * HEAD`, and `detached` says HEAD is on none.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @param {string|null} branch  the branch HEAD is on where the push runs
 * @returns {{refs: string[], detached?: boolean} | {every: string}}
 */
export function destinations(command, branch) {
  const every = command.args.slice(1).find((arg) => couldBe(arg, 'all') || couldBe(arg, 'branches'));
  if (every) return { every: `${every} pushes every local branch` };

  /** @type {string[]} */
  const refs = [];
  let detached = false;
  for (const spec of operands(command).slice(1)) {
    const bare = spec.replace(/^\+/, '');
    if (bare === ':') return { every: `${spec} pushes every branch both sides have` };
    if (bare.includes('*')) return { every: `${spec} pushes every branch the pattern matches` };
    const colon = bare.indexOf(':');
    const destination = colon === -1 ? bare : bare.slice(colon + 1);
    if (destination === 'HEAD' || destination === '@') {
      if (branch) refs.push(branch);
      else detached = true;
      continue;
    }
    refs.push(shortName(destination));
  }

  return detached ? { refs, detached } : { refs };
}

/**
 * What the command line sets as `remote.<any name>.<key>` for this push:
 * with `-c <key>[=<value>]`, and with `--config-env=<key>=<variable>`, whose
 * value is in the environment of the shell that runs it, where the gate cannot
 * read it.
 *
 * The section and the key are matched in any case, as git matches them. A
 * value is null when none is written, which git reads as true, and when it
 * comes from the environment.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @param {string} key  e.g. "push", "mirror"
 * @returns {Array<{value: string|null, fromEnvironment: boolean}>}
 */
export function remoteSettings(command, key) {
  const globals = command.globals ?? [];
  const pattern = new RegExp(`^remote\\..+\\.${key}$`, 'i');
  /** @type {Array<{value: string|null, fromEnvironment: boolean}>} */
  const found = [];

  for (let index = 0; index < globals.length; index += 1) {
    const option = globals[index];
    let setting = null;
    let fromEnvironment = false;

    if ((option === '-c' || option === '--config-env') && index + 1 < globals.length) {
      setting = globals[index + 1];
      fromEnvironment = option === '--config-env';
      index += 1;
    } else if (option.startsWith('--config-env=')) {
      setting = option.slice('--config-env='.length);
      fromEnvironment = true;
    }
    if (setting === null) continue;

    const at = setting.indexOf('=');
    const name = at === -1 ? setting : setting.slice(0, at);
    if (!pattern.test(name)) continue;
    found.push({ value: fromEnvironment || at === -1 ? null : setting.slice(at + 1), fromEnvironment });
  }

  return found;
}
