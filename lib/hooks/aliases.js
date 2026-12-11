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

// A git alias, expanded the way git expands it. The rules judge what an alias
// runs, and this module says what that is; reading the configuration the
// alias comes from is git-config.js's, and walking a line through it is
// resolve.js's.
//
// The rules match the command as written, so an alias was a push no rule
// matched: `git -c alias.p=push p`, `git p` with the alias in a configuration
// file or in GIT_CONFIG_* on the line, and a `!` alias running `git push
// --force` in a shell all went through without a token.
//
// What git does, and this module with it:
//
//   - a builtin runs before any alias of its name is looked at, so the gate
//     reads no configuration for one (BUILTINS); a program git-<name> on the
//     exec path runs before an alias too, which this module does not ask, so
//     such a name is read as an alias it does not run — a refusal at worst;
//   - alias.<name> is matched in any case, and its last value wins;
//   - a plain alias is split with quotes and backslashes and nothing else of
//     the shell, and options in front of its subcommand are git's own: `-c`
//     among them, so `alias.p = -c remote.origin.mirror=true push` mirror-
//     pushed;
//   - a `!` alias is a shell command, run with the alias's arguments after it
//     and in its "$@", $1 and the rest.

import { leadingOptions } from './command-parse.js';

/**
 * Subcommands git runs as builtins, or as programs it ships on its exec path,
 * before it looks for an alias: an alias of one of these names never runs.
 *
 * The everyday ones and the long-standing plumbing, so the gate reads no
 * configuration for them. A name left out costs one read of the
 * configuration, nothing more; a name listed that the git a person runs does
 * not have would be an alias the gate never read. So the list holds only
 * names git has shipped for years, none it has announced it will remove, and
 * test/aliases.test.js holds each one to the git the suite runs on.
 */
export const BUILTINS = new Set([
  'add',
  'am',
  'annotate',
  'apply',
  'archive',
  'bisect',
  'blame',
  'branch',
  'bundle',
  'cat-file',
  'check-attr',
  'check-ignore',
  'check-mailmap',
  'check-ref-format',
  'checkout',
  'checkout-index',
  'cherry',
  'cherry-pick',
  'clean',
  'clone',
  'column',
  'commit',
  'commit-graph',
  'commit-tree',
  'config',
  'count-objects',
  'credential',
  'describe',
  'diff',
  'diff-files',
  'diff-index',
  'diff-tree',
  'difftool',
  'fast-export',
  'fast-import',
  'fetch',
  'fetch-pack',
  'fmt-merge-msg',
  'for-each-ref',
  'format-patch',
  'fsck',
  'gc',
  'grep',
  'hash-object',
  'help',
  'index-pack',
  'init',
  'interpret-trailers',
  'log',
  'ls-files',
  'ls-remote',
  'ls-tree',
  'mailinfo',
  'mailsplit',
  'maintenance',
  'merge',
  'merge-base',
  'merge-file',
  'merge-index',
  'merge-tree',
  'mergetool',
  'mktag',
  'mktree',
  'multi-pack-index',
  'mv',
  'name-rev',
  'notes',
  'pack-objects',
  'pack-refs',
  'patch-id',
  'prune',
  'prune-packed',
  'pull',
  'push',
  'range-diff',
  'read-tree',
  'rebase',
  'receive-pack',
  'reflog',
  'remote',
  'repack',
  'replace',
  'rerere',
  'reset',
  'restore',
  'rev-list',
  'rev-parse',
  'revert',
  'rm',
  'send-pack',
  'shortlog',
  'show',
  'show-branch',
  'show-index',
  'show-ref',
  'sparse-checkout',
  'stash',
  'status',
  'stripspace',
  'submodule',
  'switch',
  'symbolic-ref',
  'tag',
  'unpack-file',
  'unpack-objects',
  'update-index',
  'update-ref',
  'update-server-info',
  'upload-archive',
  'upload-pack',
  'var',
  'verify-commit',
  'verify-pack',
  'verify-tag',
  'version',
  'worktree',
  'write-tree',
]);

/**
 * How many aliases one command may go through before the gate stops reading
 * and refuses it. git refuses a loop of plain aliases itself; a `!` alias
 * starts a git of its own, which can loop for ever. An everyday chain is one
 * or two deep.
 */
export const MAX_DEPTH = 8;

/**
 * One alias a command went through, outermost first on the command.
 *
 * `readsArguments` is set for a `!` alias whose body reads its arguments
 * itself — "$@", $1 and the rest — where which of them each command in it
 * receives is the shell's to say.
 *
 * @typedef {object} Via
 * @property {string} alias           the name typed
 * @property {string} value           what the configuration sets it to, `!` included
 * @property {boolean} shell          a `!` alias
 * @property {boolean} readsArguments
 */

/**
 * Whether git runs `name` before it would look for an alias of it. Compared
 * as written, as git compares a builtin's name.
 *
 * @param {string} name
 * @returns {boolean}
 */
export function isBuiltin(name) {
  return BUILTINS.has(name);
}

/**
 * What alias.<name> is set to, or null.
 *
 * Matched in any case, as git matches it, and the last value wins. A key with
 * no value is null: git refuses to run that alias.
 *
 * @param {Array<{key: string, value: string|null}>} entries
 * @param {string} name
 * @returns {string|null}
 */
export function aliasOf(entries, name) {
  const key = `alias.${name}`.toLowerCase();
  let value = null;
  for (const entry of entries) {
    if (entry.key.toLowerCase() === key) value = entry.value;
  }
  return value;
}

/**
 * A plain alias split into words as git's split_cmdline splits it: on
 * whitespace outside quotes, single and double quotes grouping, a backslash
 * escaping the next character outside single quotes. Nothing else of the
 * shell: `&&` is a word. A space at either end makes an empty word, as it
 * does in git.
 *
 * @param {string} value
 * @returns {string[]|null}  null for what git refuses to split: an unclosed quote, a backslash at the end
 */
export function splitCommandLine(value) {
  const words = [''];
  /** @type {string|null} */
  let quoted = null;
  let i = 0;

  while (i < value.length) {
    const c = value[i];

    if (quoted === null && /\s/.test(c)) {
      words.push('');
      i += 1;
      while (i < value.length && /\s/.test(value[i])) i += 1;
      continue;
    }
    if (quoted === null && (c === "'" || c === '"')) {
      quoted = c;
      i += 1;
      continue;
    }
    if (c === quoted) {
      quoted = null;
      i += 1;
      continue;
    }
    if (c === '\\' && quoted !== "'") {
      if (i + 1 >= value.length) return null;
      words[words.length - 1] += value[i + 1];
      i += 2;
      continue;
    }
    words[words.length - 1] += c;
    i += 1;
  }

  return quoted === null ? words : null;
}

/**
 * A command that runs a plain alias, as git runs it: the alias's words in
 * place of its name, its leading options among the line's, the line's
 * arguments after them. Everything else of the command — what was typed, its
 * wrappers, its environment, which of its words the shell fills in — is kept;
 * the alias's own words are the configuration's, which no shell fills in.
 *
 * @param {import('./command-parse.js').ParsedCommand & {via?: Via[]}} command
 * @param {string} name   the alias, as typed
 * @param {string} value  what it is set to
 * @returns {(import('./command-parse.js').ParsedCommand & {via: Via[]})|null}  null when git cannot split it, and runs nothing
 */
export function expandPlain(command, name, value) {
  const words = splitCommandLine(value);
  if (words === null) return null;

  const { globals, args } = leadingOptions('git', words);
  const { filled } = command;
  return {
    ...command,
    globals: [...(command.globals ?? []), ...globals],
    args: [...args, ...command.args.slice(1)],
    ...(filled
      ? {
          filled: {
            ...filled,
            globals: [...filled.globals, ...globals.map(() => false)],
            args: [...args.map(() => false), ...filled.args.slice(1)],
          },
        }
      : {}),
    via: [...(command.via ?? []), { alias: name, value, shell: false, readsArguments: false }],
  };
}

/**
 * A reference to the shell's positional parameters: $@, $*, $1 to $9, and the
 * braced forms with any operator after them — ${@}, ${10}, ${1:-main}. $0 is
 * the command's name, and $# a count; neither is an argument.
 */
const POSITIONAL = /^\$(?:([@*1-9])|\{([@*]|[0-9]+)[^}]*\})/;

/**
 * A word quoted for the shell, whatever it holds. One the shell filled in on
 * the line is written as it was, in double quotes, so it stays filled in where
 * the alias's shell reads it: in single quotes, `$B` would read as the
 * branch's name.
 *
 * @param {string} word
 * @param {boolean} [filled]
 * @returns {string}
 */
function quote(word, filled = false) {
  if (filled) return `"${word.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * The shell command a `!` alias runs, as text for the parser.
 *
 * git runs the body with the alias's arguments after it, and as the shell's
 * positional parameters, which the body may read anywhere — in a function's
 * "$@", in $1 (withArguments).
 *
 * @param {string} body  the alias's value without its `!`
 * @param {string[]} args
 * @param {boolean[]} [filled]  which of them the shell filled in on the line
 * @returns {{text: string, readsArguments: boolean}}
 */
export function shellCommand(body, args, filled = []) {
  const { text, readsArguments } = withArguments(body, args, filled);
  return { text: args.length > 0 ? `${text} ${args.map((arg, index) => quote(arg, filled[index])).join(' ')}` : text, readsArguments };
}

/**
 * A shell command handed arguments as its positional parameters, as text for
 * the parser, and whether it reads them: what a `!` alias of git runs, and
 * what `sh -c` runs for a shell alias of gh, which gets them there and
 * nowhere else.
 *
 * Which argument reaches which command there is the shell's to say, so every
 * argument is put at every reference: a reading at least as wide as the
 * shell's, in which a flag passed to the alias is seen by every command that
 * may receive it. A reference inside double quotes closes them around the
 * arguments, so each is a word of its own; in single quotes, or escaped, it is
 * text, as it is to the shell.
 *
 * @param {string} body
 * @param {string[]} args
 * @param {boolean[]} [filled]  which of them the shell filled in on the line
 * @returns {{text: string, readsArguments: boolean}}
 */
export function withArguments(body, args, filled = []) {
  const words = args.map((arg, index) => quote(arg, filled[index])).join(' ');
  let text = '';
  /** @type {string|null} */
  let quoted = null;
  let openedAt = -1;
  let readsArguments = false;
  let i = 0;

  while (i < body.length) {
    const c = body[i];

    if (c === '\\' && quoted !== "'" && i + 1 < body.length) {
      text += body.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (quoted === null && (c === "'" || c === '"')) {
      quoted = c;
      openedAt = i;
      text += c;
      i += 1;
      continue;
    }
    if (c === quoted) {
      quoted = null;
      text += c;
      i += 1;
      continue;
    }

    const reference = c === '$' && quoted !== "'" ? POSITIONAL.exec(body.slice(i)) : null;
    if (reference && (reference[1] ?? reference[2]) !== '0') {
      readsArguments = true;
      const end = i + reference[0].length;
      if (quoted === '"' && openedAt === i - 1 && body[end] === '"') {
        // "$@" and the like, whole: the words stand in for the quotes too.
        text = `${text.slice(0, -1)} ${words} `;
        quoted = null;
        i = end + 1;
      } else {
        text += quoted === '"' ? `" ${words} "` : ` ${words} `;
        i = end;
      }
      continue;
    }

    text += c;
    i += 1;
  }

  return { text, readsArguments };
}
