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

// The commands git runs that a line gives it, and how git runs each.
//
// git runs commands of its own: an option of a subcommand names one — `git
// rebase --exec`, `git submodule foreach`, `git bisect run` — and so does a
// setting, given with -c or in a variable in front of the command:
// `core.pager`, `core.editor`, `core.sshCommand`, a credential helper,
// GIT_PAGER, GIT_EDITOR. Each was a push no rule matched: `git rebase --exec
// "git push --force origin main" main`, `git -c core.pager='git push --force
// origin main' log`. This module says which words of a git command are such
// a command, and how git runs it — once, or once per commit, file or
// submodule, with words of its own after it — one row each. resolve.js reads
// each through the same parser and rules as a shell's -c string, and the
// rules refuse a write a token would answer inside one: no token covers a
// push git runs as often as it has commits.
//
// Each row was checked against git 2.54, by running a marker command through
// it in a repository of its own; test/git-runners.test.js holds the main ones
// to the git the suite runs on. Read through a shell are the options, every
// setting below and the variables; `git bisect run` and an ext:: remote run
// their words as a command, each word as written. A value git would run
// otherwise — a path it runs as a program, `difftool --dir-diff`'s — is read
// as a command line all the same: wider than git, a refusal at worst.
//
// Not read here, because git runs a program and not a command line: GIT_SSH,
// GIT_ASKPASS and core.askPass, gpg.program, core.gitProxy, a program on the
// exec path, and the hooks under core.hooksPath — a directory of programs,
// which set on the line takes the repository's hooks, Husky's, out of the
// way, and is marked for the rules to refuse. A setting in a configuration
// file is not on the line: a push reads the ones it runs (pushRuns) from the
// configuration it reads anyway, and rules.js refuses `git config` writing
// one whose command it refuses (section 6, "The commands git runs").

import { shellCommand } from './aliases.js';
import { couldBe } from './push-args.js';

/** How git runs each command it is given: the line under a refusal. */
const HOW = {
  rebase: 'git rebase runs it once for each commit it replays, with HEAD detached',
  difftool: 'git difftool runs it once for each file it compares, with the two versions after it',
  grep: 'git grep runs it with the files it found after it',
  filterBranch: 'git filter-branch runs it once for each commit it rewrites',
  foreach: 'git submodule foreach runs it in each submodule, a repository of its own',
  bisect: 'git bisect runs it once for each commit it tests, with HEAD detached',
  local: 'git runs it for a remote on this machine, with the path of the remote after it',
  pager: 'git runs it as its pager when its output goes to a terminal, and git grep -O with the files it found after it',
  editor: 'git runs it as its editor, with the file to edit after it',
  ssh: 'git runs it for each connection over ssh, with the host and the command it sends there after it',
  diff: 'git runs it once for each file it compares, with seven words of its own after it',
  textconv: 'git runs it for each file whose attributes name its driver, with the file after it',
  filter: 'git runs it for each file whose attributes name its filter, as the file is checked in or out',
  merge: 'git runs it for each file whose attributes name its driver, when a merge reaches the file',
  credential: 'git runs it whenever it needs a credential, with the operation after it',
  fsmonitor: 'git runs it whenever it refreshes the index, with two words of its own after it',
  difftoolCmd: 'git difftool runs it once for each file it compares',
  mergetool: 'git mergetool runs it once for each file in conflict',
  update: 'git submodule update runs it in each submodule it updates, with the commit after it',
  ext: 'git runs it as the remote, through its ext:: helper, where protocol.ext.allow lets it',
};

/**
 * A subcommand's options whose value is a command git runs.
 *
 * `long` are matched by any prefix git takes for them, as push-args.js reads
 * a push's, unless `exact`. `short` is a letter, alone or at the end of a
 * cluster of flags, its value the rest of the cluster or the next word.
 * `joined`: the value is only ever joined to the option — grep's pager is
 * optional, and the word after a bare -O is the pattern.
 *
 * @typedef {object} OptionRow
 * @property {string[]} long
 * @property {string} [short]
 * @property {boolean} [exact]
 * @property {boolean} [joined]
 * @property {string} how
 */

/** @type {Record<string, OptionRow>} */
export const OPTIONS = {
  rebase: { long: ['exec'], short: 'x', how: HOW.rebase },
  difftool: { long: ['extcmd'], short: 'x', how: HOW.difftool },
  grep: { long: ['open-files-in-pager'], short: 'O', joined: true, how: HOW.grep },
  // A shell script's own loop: whole names, with = or apart.
  'filter-branch': {
    long: ['setup', 'env-filter', 'tree-filter', 'index-filter', 'parent-filter', 'msg-filter', 'commit-filter', 'tag-name-filter'],
    exact: true,
    how: HOW.filterBranch,
  },
  // For a remote that is a path or a file:// URL, git starts the program at
  // the other end itself, through a shell; over ssh it sends it to the host.
  push: { long: ['receive-pack', 'exec'], how: HOW.local },
  'send-pack': { long: ['receive-pack', 'exec'], how: HOW.local },
  fetch: { long: ['upload-pack'], how: HOW.local },
  pull: { long: ['upload-pack'], how: HOW.local },
  'ls-remote': { long: ['upload-pack', 'exec'], how: HOW.local },
  'fetch-pack': { long: ['upload-pack', 'exec'], how: HOW.local },
  clone: { long: ['upload-pack'], short: 'u', how: HOW.local },
  archive: { long: ['exec'], how: HOW.local },
};

/**
 * A setting whose value git runs as a command.
 *
 * `key` is matched against the key in lower case: git matches the section and
 * the variable in any case. `form` says which values are a command:
 * `boolean`, any but a boolean, which turns the feature on or off; `bang`,
 * only one starting with `!`; `credential`, as git runs a helper — the line
 * after `!`, an absolute path and its words, or `git credential-<name>`.
 *
 * @typedef {object} SettingRow
 * @property {RegExp} key
 * @property {string} how
 * @property {'boolean'|'bang'|'credential'} [form]
 * @property {boolean} [elsewhere]  it runs in a submodule, a repository of its own
 */

/** @type {SettingRow[]} */
export const SETTINGS = [
  { key: /^core\.pager$/, how: HOW.pager },
  { key: /^pager\.[^.]+$/, form: 'boolean', how: HOW.pager },
  { key: /^(?:core|sequence)\.editor$/, how: HOW.editor },
  { key: /^core\.sshcommand$/, how: HOW.ssh },
  { key: /^diff\.external$/, how: HOW.diff },
  { key: /^diff\..+\.command$/, how: HOW.diff },
  { key: /^diff\..+\.textconv$/, how: HOW.textconv },
  { key: /^filter\..+\.(?:clean|smudge|process)$/, how: HOW.filter },
  { key: /^merge\..+\.driver$/, how: HOW.merge },
  { key: /^credential\.(?:.+\.)?helper$/, form: 'credential', how: HOW.credential },
  { key: /^core\.fsmonitor$/, form: 'boolean', how: HOW.fsmonitor },
  { key: /^difftool\..+\.cmd$/, how: HOW.difftoolCmd },
  { key: /^mergetool\..+\.cmd$/, how: HOW.mergetool },
  // git refuses the ! form in .gitmodules, and runs it from -c or .git/config.
  { key: /^submodule\..+\.update$/, form: 'bang', elsewhere: true, how: HOW.update },
  { key: /^remote\..+\.(?:receivepack|uploadpack)$/, how: HOW.local },
];

/** The hooks git runs: a directory of programs, not a command line. */
const HOOKS = 'core.hookspath';

/**
 * Variables in front of a command whose value git runs as a command line.
 * GIT_PAGER and GIT_EDITOR before the setting, PAGER, VISUAL and EDITOR after
 * it; git runs them all through a shell. A program git runs by its path —
 * GIT_SSH, GIT_ASKPASS — is not one.
 *
 * @type {Record<string, string>}
 */
export const VARIABLES = {
  GIT_PAGER: HOW.pager,
  PAGER: HOW.pager,
  GIT_EDITOR: HOW.editor,
  VISUAL: HOW.editor,
  EDITOR: HOW.editor,
  GIT_SEQUENCE_EDITOR: HOW.editor,
  GIT_SSH_COMMAND: HOW.ssh,
  GIT_EXTERNAL_DIFF: HOW.diff,
};

/**
 * One command git runs, as the parser reads one.
 *
 * `label` names what gave it — `git rebase --exec`, `git -c core.pager`,
 * `GIT_EDITOR` — and `how` how git runs it. `taint`: the shell filled in
 * some of it on the line, and whatever it filled in stays filled in the
 * command git runs, however quoted there.
 *
 * @typedef {object} Run
 * @property {string} label
 * @property {string} text
 * @property {boolean} taint
 * @property {string} how
 * @property {boolean} [elsewhere]
 */

/**
 * A variable the line sets, with its value when it says one.
 *
 * @typedef {{name: string, value: string|null, filled: boolean}} Variable
 */

/**
 * A boolean as git reads one: true, false, yes, no, on, off, a number, an
 * empty value, or no value at all.
 *
 * @param {string|null} value
 * @returns {boolean}
 */
const isBoolean = (value) => value === null || /^(?:true|false|yes|no|on|off|)$/i.test(value) || /^-?\d+$/.test(value);

/** A path git takes as absolute, on either kind of system. */
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

/**
 * The command line a setting's value is, as its row reads it, or null when
 * it is none.
 *
 * @param {SettingRow} row
 * @param {string|null} value
 * @returns {string|null}
 */
function commandOf(row, value) {
  if (value === null || value === '') return null;
  if (row.form === 'boolean' && isBoolean(value)) return null;
  if (row.form === 'bang') return value.startsWith('!') ? value.slice(1) : null;
  if (row.form === 'credential') {
    if (value.startsWith('!')) return value.slice(1);
    return ABSOLUTE.test(value) ? value : `git credential-${value}`;
  }
  return value;
}

/**
 * Words joined as a command line whose words are each one, as written: what
 * git runs as a command and not through a shell. A word the shell filled in
 * on the line stays filled in.
 *
 * @param {string[]} words
 * @param {boolean[]} filled
 * @returns {string}
 */
const asWords = (words, filled) => shellCommand('', words, filled).text.trimStart();

/**
 * The words of an ext:: remote's command, as its helper splits them: at each
 * space, `% ` a space and `%%` a percent sign. `%s` and the other
 * placeholders stay as written.
 *
 * @param {string} url
 * @returns {string[]}
 */
function extWords(url) {
  const words = [''];
  for (let index = 'ext::'.length; index < url.length; index += 1) {
    const c = url[index];
    if (c === '%' && (url[index + 1] === ' ' || url[index + 1] === '%')) {
      words[words.length - 1] += url[index + 1];
      index += 1;
    } else if (c === ' ') words.push('');
    else words[words.length - 1] += c;
  }
  return words.filter((word) => word !== '');
}

/**
 * The command an ext:: remote names.
 *
 * @param {string} url
 * @param {boolean} filled
 * @param {string} label
 * @returns {Run}
 */
function extRun(url, filled, label) {
  const words = extWords(url);
  return { label, text: asWords(words, words.map(() => filled)), taint: false, how: HOW.ext };
}

/**
 * The commands a subcommand's options give git.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {Run[]}
 */
function optionRuns(command) {
  const words = command.args;
  const filled = command.filled?.args ?? [];
  const [subcommand] = words;
  if (subcommand === undefined || filled[0]) return [];
  if (subcommand === 'submodule') return foreachRuns(command);
  if (subcommand === 'bisect') return bisectRuns(command);
  if (!Object.hasOwn(OPTIONS, subcommand)) return [];

  const row = OPTIONS[subcommand];
  /** @type {Run[]} */
  const runs = [];
  const take = (name, text, at) => runs.push({ label: `git ${subcommand} --${name}`, text, taint: Boolean(filled[at]), how: row.how });

  for (let index = 1; index < words.length; index += 1) {
    const word = words[index];
    if (word === '--') break;

    if (word.startsWith('--')) {
      const name = row.long.find((long) => (row.exact ? word === `--${long}` || word.startsWith(`--${long}=`) : couldBe(word, long)));
      if (name === undefined) continue;
      const eq = word.indexOf('=');
      if (eq !== -1) take(name, word.slice(eq + 1), index);
      else if (!row.joined && index + 1 < words.length) {
        take(name, words[index + 1], index + 1);
        index += 1;
      }
      continue;
    }

    // A cluster of flags, the letter in it taking the rest, or the next word.
    if (!row.short || !/^-[^-]/.test(word)) continue;
    for (let at = 1; at < word.length; at += 1) {
      if (word[at] === row.short) {
        const rest = word.slice(at + 1);
        if (rest !== '') take(row.long[0], rest, index);
        else if (!row.joined && index + 1 < words.length) {
          take(row.long[0], words[index + 1], index + 1);
          index += 1;
        }
        break;
      }
      if (!/[A-Za-z]/.test(word[at])) break;
    }
  }
  return runs;
}

/**
 * `git submodule foreach`: one word is a shell command line; several are a
 * command whose first word the shell reads and the rest are its arguments,
 * as git runs a ! alias. It runs in each submodule.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {Run[]}
 */
function foreachRuns(command) {
  const words = command.args;
  const filled = command.filled?.args ?? [];
  let at = 1;
  while (at < words.length && words[at].startsWith('-')) at += 1;
  if (words[at] !== 'foreach') return [];
  at += 1;
  while (at < words.length && ['--recursive', '-q', '--quiet', '--'].includes(words[at])) at += 1;
  if (at >= words.length) return [];

  const [body, ...rest] = words.slice(at);
  const text = rest.length > 0 ? shellCommand(body, rest, filled.slice(at + 1)).text : body;
  return [{ label: 'git submodule foreach', text, taint: Boolean(filled[at]), how: HOW.foreach, elsewhere: true }];
}

/**
 * `git bisect run`: its words are a command, each word as written — git
 * quotes them for the shell it starts.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {Run[]}
 */
function bisectRuns(command) {
  const words = command.args;
  if (words[1] !== 'run' || words.length < 3) return [];
  return [{ label: 'git bisect run', text: asWords(words.slice(2), (command.filled?.args ?? []).slice(2)), taint: false, how: HOW.bisect }];
}

/**
 * The variables a command runs with that the line says: those it sets for
 * the commands after it, then those in front of the command, which git gets
 * over them.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @param {Variable[]} exported
 * @returns {Map<string, {value: string|null, filled: boolean}>}
 */
function environment(command, exported) {
  const env = new Map();
  for (const { name, value, filled } of exported) env.set(name, { value, filled });
  (command.assignments ?? []).forEach((assignment, index) => {
    const at = assignment.indexOf('=');
    env.set(assignment.slice(0, at), { value: assignment.slice(at + 1), filled: Boolean(command.filled?.assignments?.[index]) });
  });
  return env;
}

/** Characters with which the shell fills in a word. */
const FILLS = /[$`*?[]/;

/**
 * A setting as -c gives it: `<key>=<value>`, or a key alone, which git reads
 * as true. Which half the shell fills in the word does not say; a key with
 * the shell's characters in it is out of sight.
 *
 * @param {string} word
 * @param {boolean} filled
 * @returns {{key: string, keyFilled: boolean, value: string|null, filled: boolean}}
 */
function written(word, filled) {
  const at = word.indexOf('=');
  const key = at === -1 ? word : word.slice(0, at);
  const keyFilled = filled && FILLS.test(key);
  return { key, keyFilled, value: at === -1 ? null : word.slice(at + 1), filled: filled && !keyFilled };
}

/**
 * The settings a line gives a git command, each with how: -c,
 * --config-env with the variable it names, GIT_CONFIG_PARAMETERS, and
 * GIT_CONFIG_KEY_<n> with its GIT_CONFIG_VALUE_<n> — read wider than git,
 * which reads only the first GIT_CONFIG_COUNT of them.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @param {Map<string, {value: string|null, filled: boolean}>} env
 * @returns {Array<{label: string, key: string, keyFilled?: boolean, value: string|null, filled: boolean, unread?: string}>}
 */
function lineSettings(command, env) {
  const settings = [];
  const globals = command.globals ?? [];
  const filled = command.filled?.globals ?? [];

  for (let index = 0; index < globals.length; index += 1) {
    const option = globals[index];
    if (option === '-c' && index + 1 < globals.length) {
      const setting = written(globals[index + 1], Boolean(filled[index + 1]));
      settings.push({ ...setting, label: `git -c ${setting.key}` });
      index += 1;
      continue;
    }
    if (option !== '--config-env' && !option.startsWith('--config-env=')) continue;
    const apart = option === '--config-env';
    const spec = apart ? (globals[index + 1] ?? '') : option.slice('--config-env='.length);
    const specFilled = Boolean(filled[apart ? index + 1 : index]);
    if (apart) index += 1;
    const at = spec.lastIndexOf('=');
    const key = at === -1 ? spec : spec.slice(0, at);
    const variable = at === -1 ? '' : spec.slice(at + 1);
    const from = env.get(variable);
    settings.push({
      label: `git --config-env ${key}`,
      key,
      keyFilled: specFilled && FILLS.test(key),
      value: from?.value ?? null,
      filled: from?.filled ?? false,
      ...(from?.value == null ? { unread: `--config-env takes ${key} from ${variable || 'a variable it does not name'}, which the line does not set` } : {}),
    });
  }

  const params = env.get('GIT_CONFIG_PARAMETERS');
  if (params?.value != null) {
    const read = params.filled ? null : parameters(params.value);
    if (read === null) {
      settings.push({
        label: 'GIT_CONFIG_PARAMETERS',
        key: '',
        keyFilled: params.filled,
        value: null,
        filled: false,
        ...(params.filled ? {} : { unread: 'GIT_CONFIG_PARAMETERS is in a form git does not read' }),
      });
    } else {
      for (const { key, value } of read) settings.push({ label: `GIT_CONFIG_PARAMETERS ${key}`, key, value, filled: false });
    }
  }

  for (const [name, entry] of env) {
    const match = /^GIT_CONFIG_KEY_(\d+)$/.exec(name);
    if (!match || entry.value === null) continue;
    const value = env.get(`GIT_CONFIG_VALUE_${match[1]}`);
    settings.push({ label: `${name}=${entry.value}`, key: entry.value, keyFilled: entry.filled, value: value?.value ?? null, filled: value?.filled ?? false });
  }

  return settings;
}

/**
 * What git runs from a git command's options, the settings the line gives
 * it, and the variables in front of it — `exported` being those the line sets
 * for the commands after it, which may reach this one.
 *
 * `unread` says why a setting that may name a command is out of sight: the
 * shell fills in its key, --config-env names a variable the line does not
 * set, GIT_CONFIG_PARAMETERS is not in git's form. `hooksPath` is
 * core.hooksPath as the line sets it, null when it does not.
 *
 * @param {import('./command-parse.js').ParsedCommand|null|undefined} command
 * @param {Variable[]} [exported]
 * @returns {{runs: Run[], unread: string|null, hooksPath: string|null}}
 */
export function gitRuns(command, exported = []) {
  /** @type {Run[]} */
  const runs = [];
  /** @type {string|null} */
  let unread = null;
  /** @type {string|null} */
  let hooksPath = null;
  if (command?.program !== 'git') return { runs, unread, hooksPath };

  const env = environment(command, exported);
  runs.push(...optionRuns(command));

  for (const setting of lineSettings(command, env)) {
    if (setting.keyFilled) {
      unread ??= `the shell fills in which setting ${setting.label} gives git, and it may be one whose value git runs as a command`;
      continue;
    }
    const key = setting.key.toLowerCase();
    if (key === HOOKS) {
      hooksPath ??= setting.unread ? 'a value the line does not say' : (setting.value ?? '');
      continue;
    }
    if (setting.unread && (key === '' || SETTINGS.some((row) => row.key.test(key)))) {
      unread ??= `${setting.unread}, so the gate cannot read the command git runs from it`;
      continue;
    }
    if (typeof setting.value === 'string' && setting.value.startsWith('ext::')) runs.push(extRun(setting.value, setting.filled, setting.label));
    const row = SETTINGS.find((each) => each.key.test(key));
    const text = row ? commandOf(row, setting.value) : null;
    if (row && text !== null) runs.push({ label: setting.label, text, taint: setting.filled, how: row.how, ...(row.elsewhere ? { elsewhere: true } : {}) });
  }

  for (const [name, entry] of env) {
    if (!Object.hasOwn(VARIABLES, name) || entry.value === null || entry.value === '') continue;
    runs.push({ label: name, text: entry.value, taint: entry.filled, how: VARIABLES[name] });
  }

  command.args.forEach((word, index) => {
    if (word.startsWith('ext::')) runs.push(extRun(word, Boolean(command.filled?.args?.[index]), 'ext::'));
  });

  return { runs, unread, hooksPath };
}

/** The settings a push runs, of those resolve.js reads with it: the ssh command, the credential helpers, a remote's receive-pack. */
const PUSH_RUNS = /^(?:core\.sshcommand|credential\.(?:.+\.)?helper|remote\..+\.receivepack)$/;

/**
 * What a push runs from the configuration it is sent with, read from the
 * entries resolve.js reads for the push anyway (git-config.js), at no process
 * more: the ssh command it connects with, the credential helpers git asks, a
 * remote's receive-pack, and an ext:: URL it may be sent to. The settings of
 * every remote, and every helper: wider than git, a refusal at worst.
 *
 * @param {Array<{key: string, value: string|null}>} entries
 * @param {Array<{url: string}>} urls  where the push may be sent (push-config.js)
 * @returns {Run[]}
 */
export function pushRuns(entries, urls) {
  /** @type {Run[]} */
  const runs = [];
  for (const { key, value } of entries) {
    if (!PUSH_RUNS.test(key.toLowerCase())) continue;
    const run = settingRuns(key, value);
    if (run) runs.push({ label: key, text: run.text, taint: false, how: run.how });
  }
  for (const { url } of urls) if (url.startsWith('ext::')) runs.push(extRun(url, false, url));
  return runs;
}

/**
 * Whether git runs a key's value as a command.
 *
 * @param {string} key
 * @returns {boolean}
 */
export function runsCommand(key) {
  return SETTINGS.some((row) => row.key.test(key.toLowerCase()));
}

/**
 * What writing `key` as `value` would have git run, read as the same row
 * reads it: for `git config`, which may not write a setting whose command the
 * gate refuses. Null when it runs nothing.
 *
 * @param {string} key
 * @param {string|null} value
 * @returns {{text: string, how: string, elsewhere?: boolean}|null}
 */
export function settingRuns(key, value) {
  if (typeof value === 'string' && value.startsWith('ext::')) {
    const { text, how } = extRun(value, false, key);
    return { text, how };
  }
  const row = SETTINGS.find((each) => each.key.test(key.toLowerCase()));
  const text = row ? commandOf(row, value) : null;
  return row && text !== null ? { text, how: row.how, ...(row.elsewhere ? { elsewhere: true } : {}) } : null;
}

/**
 * The settings GIT_CONFIG_PARAMETERS holds, read as git reads them: words in
 * single quotes, separated by spaces, each `'<key>=<value>'` or
 * `'<key>'='<value>'`, a quote inside written `'\''`; a key alone, or with
 * `=` and nothing after it, is true. Null for what git calls bogus.
 *
 * @param {string} text
 * @returns {Array<{key: string, value: string|null}>|null}
 */
export function parameters(text) {
  /** @type {Array<{key: string, value: string|null}>} */
  const settings = [];
  let at = 0;
  const space = () => at >= text.length || /\s/.test(text[at]);

  // git's sq_dequote_step: a quoted word, and \' or \! between two of them.
  const quoted = () => {
    if (text[at] !== "'") return null;
    let out = '';
    at += 1;
    for (;;) {
      if (at >= text.length) return null;
      if (text[at] !== "'") {
        out += text[at];
        at += 1;
        continue;
      }
      at += 1;
      if (text[at] === '\\' && (text[at + 1] === "'" || text[at + 1] === '!') && text[at + 2] === "'") {
        out += text[at + 1];
        at += 3;
        continue;
      }
      return out;
    }
  };

  while (at < text.length) {
    if (/\s/.test(text[at])) {
      at += 1;
      continue;
    }
    const first = quoted();
    if (first === null) return null;
    if (space()) {
      const eq = first.indexOf('=');
      settings.push(eq === -1 ? { key: first, value: null } : { key: first.slice(0, eq), value: first.slice(eq + 1) });
      continue;
    }
    if (text[at] !== '=') return null;
    at += 1;
    if (space()) {
      settings.push({ key: first, value: null });
      continue;
    }
    const value = quoted();
    if (value === null || !space()) return null;
    settings.push({ key: first, value });
  }
  return settings;
}
