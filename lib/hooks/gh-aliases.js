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

// A gh command read as gh dispatches it: the commands gh ships, which run
// before any alias, the place an alias may stand, and what a plain alias
// expands to. Reading the aliases is gh-config.js's, through lib/gh.js, and
// walking a line through them resolve.js's.
//
// The rules matched gh's words as written, and gh does not run a command as
// written. `gh alias set p 'pr create …'` made `gh p` a pull request no rule
// matched, and an alias may stand under a command as well as at the top:
// `gh alias set 'pr m' 'pr merge'` made `gh pr m 1` a merge. A flag in front
// of a subcommand hid it: `gh pr -R o/r merge 1` merges, and the rule looked
// for `merge` where `-R` stood. What gh does, and this module with it:
//
//   - gh finds a command as cobra does: a word at a time through the commands
//     it ships, each option in front of a subcommand skipped with the word
//     after it, but --help, and --version at the top (commandPath);
//   - a command gh ships runs before any alias of its name, and an alias may
//     stand only under a command that runs nothing of its own — a group, such
//     as `pr` — or at the top (SHIPPED); on a gh older than the one that
//     added the command, the alias runs (addedIn);
//   - an extension, a program gh runs for `gh <name>`, runs before an alias of
//     its name, and gh installs none of an alias's name;
//   - a plain alias puts each argument into its placeholder, $1 and the rest,
//     as text, appends the arguments when no `$` is left, and splits the
//     whole with quotes and backslashes, a `#` beginning a comment (expandPlain);
//   - a shell alias, `!` or --shell, runs `sh -c <body> -- <arguments>`: its
//     arguments are its positional parameters and nowhere else.

/**
 * The commands gh ships, as gh 2.83 has them, and those gh added up to 2.107:
 * a line a command, its other names after `|`; after `:`, the commands under
 * one that runs nothing of its own, where an alias may stand as well; a line
 * `<group> <name>:` for one under another. A command with no `:` runs
 * something itself — `api`, `agent-task`, `codespace ports`, `copilot` — and
 * gh finds whatever follows it in its own table, so nothing under it is
 * listed. The help topics, `version` and `credits` are hidden and ship all the
 * same.
 *
 * A name gh added after 2.83 carries the version that added it, `@2.94.0`,
 * which holds for every name under it that carries no later one:
 * `skill@2.90.0` and its `list@2.94.0`; `remove|uninstall@2.94.0` is another
 * name gh gave a command 2.83 had. The gate does not ask gh its version, so it
 * reads such a name as a gh that has it runs it, before any alias of its
 * name; on an older gh the alias runs, which addedIn lets resolve.js and
 * rules.js answer for.
 *
 * Until a command a later gh adds is listed here, it is refused as an
 * extension at the top, and judged by the rules as written under a group. A
 * name listed with no version that an older gh lacks is an alias of that name
 * the gate does not read on that gh. test/gh-aliases.test.js holds the table
 * to the gh the suite runs on, both ways, a name a later gh added only from
 * that gh on.
 */
const SHIPPED = `
agent-task|agent-tasks|agent|agents
alias: delete import list|ls set
api
attestation|at: download trusted-root verify
auth: login logout refresh setup-git status switch token
browse
cache: delete list|ls
codespace|cs: code cp create delete edit jupyter list|ls logs ports rebuild ssh stop view
completion
config: clear-cache get list|ls set
copilot@2.86.0
discussion@2.94.0: comment create edit list|ls view
event@2.105.0: listen subscription
event subscription: create delete list|ls view
extension|extensions|ext: browse create exec install list|ls remove|uninstall@2.94.0 search upgrade
gist: clone create|new delete edit list|ls rename view
gpg-key: add delete list|ls
issue: artifact@2.103.0 close comment create|new delete develop edit list|ls lock pin reopen status transfer unlock unpin view
issue artifact: create|new delete download edit list|ls view
label: clone create delete edit list|ls
licenses@2.87.0
org: list|ls
pr: checkout|co checks close comment create|new diff edit list|ls lock merge ready reopen revert review status unlock update-branch view
preview: prompter
project: close copy create delete edit field-create field-delete field-list item-add item-archive item-create item-delete item-edit item-list link list|ls mark-template unlink view
release: create|new delete delete-asset download edit list|ls upload verify verify-asset view
repo: archive autolink clone create|new delete deploy-key edit fork gitignore license list|ls read-dir@2.95.0 read-file@2.95.0 rename set-default sync unarchive view
repo autolink: create|new delete list|ls view
repo deploy-key: add delete list|ls
repo gitignore: list|ls view
repo license: list|ls view
ruleset|rs: check list|ls view
run: cancel delete download list|ls rerun view watch
search: code commits issues prs repos
secret: delete|remove list|ls set
skill@2.90.0|skills@2.90.0: install|add list@2.94.0|ls@2.94.0 preview|show publish search update
ssh-key: add delete list|ls
status
variable: delete|remove get list|ls set
workflow: disable enable list|ls run view
version
credits
help
accessibility
actions
environment
exit-codes
formatting
mintty
reference
`;

/**
 * A command gh ships: its names, the first its own, and the commands under
 * it, by every name, when it is a group — one that runs nothing of its own.
 * `since` holds, for each of its names a gh after 2.83 added, that gh's
 * version.
 *
 * @typedef {{names: string[], group: boolean, children: Map<string, Command>, since: Map<string, string>}} Command
 */

/** @type {Command} */
const ROOT = { names: [], group: true, children: new Map(), since: new Map() };

/**
 * @param {Command} parent
 * @param {string} spelled  `name|other@2.94.0|…`
 * @returns {Command}
 */
function add(parent, spelled) {
  const written = spelled.split('|').map((each) => each.split('@'));
  const names = written.map(([name]) => name);
  const existing = parent.children.get(names[0]);
  if (existing) return existing;
  /** @type {Command} */
  const command = { names, group: false, children: new Map(), since: new Map() };
  for (const [name, version] of written) {
    parent.children.set(name, command);
    if (version !== undefined) command.since.set(name, version);
  }
  return command;
}

for (const line of SHIPPED.split('\n').filter((each) => each.trim() !== '')) {
  const [head, under] = line.split(':');
  const words = head.trim().split(' ');
  let parent = ROOT;
  for (const word of words.slice(0, -1)) parent = /** @type {Command} */ (parent.children.get(word));
  const command = add(parent, words.at(-1));
  if (under === undefined) continue;
  command.group = true;
  for (const child of under.trim().split(' ')) add(command, child);
}

/**
 * The command a path of words names in the table, and how far it got: the
 * commands it went through, and whether the path ended inside a command that
 * runs something itself, which takes whatever follows as its own.
 *
 * @param {string[]} path
 * @returns {{commands: Command[], whole: boolean}}
 */
function walk(path) {
  /** @type {Command[]} */
  const commands = [];
  let node = ROOT;
  for (const word of path) {
    if (!node.group) return { commands, whole: true };
    const child = node.children.get(word);
    if (!child) return { commands, whole: false };
    commands.push(child);
    node = child;
  }
  return { commands, whole: true };
}

/**
 * Whether gh ships the command a path of words names — a word inside a
 * command that runs something itself being that command's own. With no
 * path, every path the table names, each command by each of its names.
 *
 * @overload
 * @param {string[]} path
 * @returns {boolean}
 */
/**
 * @overload
 * @returns {string[][]}
 */
/**
 * @param {string[]} [path]
 * @returns {boolean|string[][]}
 */
export function shipped(path) {
  if (path !== undefined) return path.length > 0 && walk(path).whole;
  /** @type {string[][]} */
  const all = [];
  const visit = (node, prefix) => {
    for (const [name, child] of node.children) {
      all.push([...prefix, name]);
      if (child.names[0] === name) visit(child, [...prefix, name]);
    }
  };
  visit(ROOT, []);
  return all;
}

/**
 * Whether version `a`, as gh numbers its releases, comes after version `b`.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function newer(a, b) {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  for (let index = 0; index < Math.max(x.length, y.length); index += 1) {
    if ((x[index] ?? 0) !== (y[index] ?? 0)) return (x[index] ?? 0) > (y[index] ?? 0);
  }
  return false;
}

/**
 * The version of the gh that added a path of words to what gh ships: the
 * newest among the versions its names carry, a name under one a later gh
 * added taking that one's. Null for a path gh 2.83 named as it is — every
 * word of it, by the name the path uses — or one the table does not name. A
 * word inside a command that runs something itself is that command's own.
 *
 * @param {string[]} path
 * @returns {string|null}
 */
export function addedIn(path) {
  const { commands } = walk(path);
  /** @type {string|null} */
  let found = null;
  commands.forEach((command, index) => {
    const version = command.since.get(path[index]);
    if (version !== undefined && (found === null || newer(version, found))) found = version;
  });
  return found;
}

/**
 * Whether a path names a command gh ships that runs nothing of its own,
 * under which an alias may stand.
 *
 * @param {string[]} path
 * @returns {boolean}
 */
export function isGroup(path) {
  const { commands, whole } = walk(path);
  return whole && commands.length === path.length && (commands.at(-1)?.group ?? false);
}

/**
 * A path in gh's own names: each word as the first name of the command it
 * names, or null when the table does not name it.
 *
 * @param {string[]} path
 * @returns {string[]|null}
 */
export function canonical(path) {
  const { commands } = walk(path);
  return commands.length === path.length ? commands.map((command) => command.names[0]) : null;
}

/**
 * Where gh finds the command of a `gh` line, as cobra finds it, among the
 * words after `gh`: the options in front of each subcommand skipped — --help,
 * and --version at the top, alone; any other with the word after it, or, when
 * that word is the last, ending the search, as cobra reads an option it does
 * not know — then a word at a time through the commands gh ships.
 *
 * `path` are the indices of the words that named commands gh ships. `stop`
 * says where it ended: `shipped`, in a command that runs something itself;
 * `group`, in one that runs nothing, with no word after it; `unknown`, at a
 * word `next` that names no command there, which may be an alias, or at the
 * top an extension; `filled`, at a word the shell fills in, which may be
 * anything.
 *
 * @param {string[]} words
 * @param {boolean[]} [filled]
 * @returns {{path: number[], next: number|null, stop: 'shipped'|'group'|'unknown'|'filled'}}
 */
export function commandPath(words, filled = []) {
  /** @type {number[]} */
  const path = [];
  let node = ROOT;
  let from = 0;

  for (;;) {
    const next = subcommandAt(words, from, node === ROOT);
    if (next === null) return { path, next: null, stop: 'group' };
    if (filled[next]) return { path, next, stop: 'filled' };
    const child = node.children.get(words[next]);
    if (!child) return { path, next, stop: 'unknown' };
    path.push(next);
    if (!child.group) return { path, next: null, stop: 'shipped' };
    node = child;
    from = next + 1;
  }
}

/**
 * The index of the next word cobra takes for a subcommand, from `from`, or
 * null when there is none: cobra's stripFlags, which reads every option of a
 * group but --help as one that takes a value, and so does gh.
 *
 * @param {string[]} words
 * @param {number} from
 * @param {boolean} top  at the top, --version takes none either
 * @returns {number|null}
 */
function subcommandAt(words, from, top) {
  for (let index = from; index < words.length; index += 1) {
    const word = words[index];
    if (word === '--') return null;
    if (word === '') continue;
    if (!word.startsWith('-')) return index;
    if (word === '--help' || (top && word === '--version') || word.includes('=')) continue;
    if (!word.startsWith('--') && word.length !== 2) continue;
    if (words.length - index - 1 <= 1) return null;
    index += 1;
  }
  return null;
}

/** What separates words when gh splits an alias. */
const SPACE = ' \t\r\n';

/**
 * Text split into words as gh splits an alias's name and expansion (Go's
 * google/shlex): on whitespace outside quotes, single and double quotes
 * grouping, a backslash taking the next character as it is outside single
 * quotes — inside double ones too, whatever it is — and a `#` at the start of
 * a word beginning a comment to the end of its line. Nothing else of the
 * shell: `&&` is a word. Each word keeps the place in the text of each of its
 * characters, so a word an argument the shell fills in made is known.
 *
 * @param {string} text
 * @returns {Array<{text: string, sources: number[]}>|null}  null for what gh cannot split: an unclosed quote, a backslash at the end
 */
export function splitWords(text) {
  /** @type {Array<{text: string, sources: number[]}>} */
  const found = [];
  /** @type {{text: string, sources: number[]}|null} */
  let word = null;
  /** @type {'start'|'word'|'escape'|'double'|'double-escape'|'single'|'comment'} */
  let state = 'start';
  const begin = () => {
    word ??= { text: '', sources: [] };
    return word;
  };
  const put = (c, at) => {
    const current = begin();
    current.text += c;
    current.sources.push(at);
  };

  for (let at = 0; at < text.length; at += 1) {
    const c = text[at];
    if (state === 'start') {
      if (SPACE.includes(c)) continue;
      if (c === '#') {
        state = 'comment';
        continue;
      }
      begin();
      if (c === '"') state = 'double';
      else if (c === "'") state = 'single';
      else if (c === '\\') state = 'escape';
      else {
        put(c, at);
        state = 'word';
      }
    } else if (state === 'word') {
      if (SPACE.includes(c)) {
        found.push(begin());
        word = null;
        state = 'start';
      } else if (c === '"') state = 'double';
      else if (c === "'") state = 'single';
      else if (c === '\\') state = 'escape';
      else put(c, at);
    } else if (state === 'escape') {
      put(c, at);
      state = 'word';
    } else if (state === 'double') {
      if (c === '"') state = 'word';
      else if (c === '\\') state = 'double-escape';
      else put(c, at);
    } else if (state === 'double-escape') {
      put(c, at);
      state = 'double';
    } else if (state === 'single') {
      if (c === "'") state = 'word';
      else put(c, at);
    } else if (c === '\n') {
      state = 'start';
    }
  }

  if (state !== 'start' && state !== 'word' && state !== 'comment') return null;
  if (word !== null) found.push(word);
  return found;
}

/**
 * What a plain alias runs, as gh expands it: each argument, in turn, put as
 * text wherever its placeholder stands — `$1` for the first, which `$10`
 * begins as well — while any `$` is left in the expansion, and appended after
 * it once none is; a placeholder left over runs nothing; the whole split as
 * gh splits it, the appended arguments as they were.
 *
 * A word any of whose characters came from an argument the shell fills in
 * when the line runs is one the shell fills in.
 *
 * @param {string} value  the alias's expansion
 * @param {string[]} args  the words after its name, options among them
 * @param {boolean[]} [filled]
 * @returns {{args: string[], filled: boolean[]}|null}  null for an alias that runs nothing
 */
export function expandPlain(value, args, filled = []) {
  /** @type {Array<{c: string, filled: boolean}>} */
  let chars = [...value].map((c) => ({ c, filled: false }));
  /** @type {Array<{text: string, filled: boolean}>} */
  const after = [];

  args.forEach((arg, index) => {
    if (!chars.some((each) => each.c === '$')) {
      after.push({ text: arg, filled: Boolean(filled[index]) });
      return;
    }
    const placeholder = `$${index + 1}`;
    const text = chars.map((each) => each.c).join('');
    /** @type {Array<{c: string, filled: boolean}>} */
    const replaced = [];
    let from = 0;
    for (let at = text.indexOf(placeholder); at !== -1; at = text.indexOf(placeholder, at + placeholder.length)) {
      replaced.push(...chars.slice(from, at), ...[...arg].map((c) => ({ c, filled: Boolean(filled[index]) })));
      from = at + placeholder.length;
    }
    chars = [...replaced, ...chars.slice(from)];
  });

  const text = chars.map((each) => each.c).join('');
  if (/\$\d/.test(text)) return null;
  const split = splitWords(text);
  if (split === null) return null;

  return {
    args: [...split.map((word) => word.text), ...after.map((word) => word.text)],
    filled: [...split.map((word) => word.sources.some((at) => chars[at].filled)), ...after.map((word) => word.filled)],
  };
}

/**
 * What the aliases set for a command whose name is `words`: the path of
 * commands it stands under, and its own word. gh splits an alias's name as
 * it splits its expansion, and hangs it under the command those words find,
 * by whatever name the line uses for it.
 *
 * Every value set for that name, in the order gh lists them: one, as a rule;
 * none; or, in a configuration written by hand, two names gh reads as one.
 *
 * @param {Map<string, string>} aliases
 * @param {string[]} words
 * @returns {string[]}
 */
export function aliasFor(aliases, words) {
  const under = canonical(words.slice(0, -1));
  if (under === null) return [];
  /** @type {string[]} */
  const found = [];
  for (const [name, value] of aliases) {
    const split = splitWords(name)?.map((word) => word.text);
    if (!split || split.length === 0 || split.at(-1) !== words.at(-1)) continue;
    const parent = canonical(split.slice(0, -1));
    if (parent !== null && parent.join(' ') === under.join(' ')) found.push(value);
  }
  return found;
}
