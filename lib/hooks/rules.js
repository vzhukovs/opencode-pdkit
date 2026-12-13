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

// The deny rules of section 6, as data.
//
// Each rule states the command it recognizes, what it does, and — for the ones
// that deny — a message that tells the model what to do instead. A deny with no
// alternative just gets retried in a slightly different shape.
//
// A rule matches on three things: the program, a prefix of its arguments, and
// an optional predicate. The predicate is what keeps a rule from swallowing the
// ordinary case: `git commit` is not `git commit --no-verify`, and a rule that
// cannot tell them apart gets the whole gate switched off within a day.
//
// The commands the rules see are the ones that will run: the parser reads what
// a shell's -c string, eval or a wrapper runs, and marks the words the shell
// fills in; lib/hooks/resolve.js expands a git alias and a gh alias into what
// they run, puts the words that name a gh command first, reads the
// configuration a push is sent with, where the command runs, and reads what
// git runs from a command's options and settings — an --exec, a pager — as
// a line of its own, before any rule looks. The rules apply to an expansion
// and to what git runs as to a command written out, and read a push's
// configuration as they read its line. What the parser or resolve.js could
// not read they mark, and a rule here refuses.

import { expandPlain, shellCommand, withArguments } from './aliases.js';
import { filledIn, hasFlag, leadingOptions, parse } from './command-parse.js';
import { addedIn, canonical, commandPath, splitWords } from './gh-aliases.js';
import { apiCall } from './gh-api-args.js';
import { gitRuns, runsCommand, settingRuns } from './git-runners.js';
import { couldBe, leases, namesCommit, operands, remoteSettings } from './push-args.js';

/**
 * `gh pr <sub>` subcommands that write to a pull request. `merge`,
 * `update-branch` and `revert` write a branch, and are refused outright
 * (gh-pr-branch); everything else is a read.
 */
const GH_PR_WRITE = [
  'create',
  'edit',
  'review',
  'close',
  'reopen',
  'ready',
  'comment',
  'lock',
  'unlock',
];

/** `gh issue <sub>` subcommands that write, other than `comment`; `new` is gh's other name for `create`. */
const GH_ISSUE_WRITE = [
  'create',
  'new',
  'edit',
  'close',
  'reopen',
  'delete',
  'transfer',
  'pin',
  'unpin',
  'lock',
  'unlock',
];

/** HTTP methods that cannot change anything. */
const READ_METHODS = ['GET', 'HEAD'];

/**
 * An endpoint that is GitHub's GraphQL API: `graphql`, which gh sends as a
 * document and its variables, and the same path written otherwise — `/graphql`,
 * a whole URL — which gh sends as a REST call whose fields are the document.
 */
const GRAPHQL = /(?:^|\/)graphql\/?(?:\?|$)/;

/** A cluster of short options and nothing else: `-f`, `-fu`, `-Av`. */
const SHORT_CLUSTER = /^-[A-Za-z]+$/;

/**
 * Whether a short option is present, including inside a cluster: `-f` matches
 * both `git push -f` and `git push -fu`.
 *
 * Two exclusions, both deliberate. Long options are not clusters —
 * `--follow-tags` contains an "f" and is not `-f`. And the cluster must be
 * letters only, so an argument that merely begins with a dash — a commit
 * message like `-n days later` — is not read as a flag. Quoting is invisible
 * at this level, so the shape of the token is all there is to go on.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @param {string} letter
 * @returns {boolean}
 */
function hasShortFlag(command, letter) {
  return command.args.some((arg) => SHORT_CLUSTER.test(arg) && arg.slice(1).includes(letter));
}

/**
 * A refspec with nothing before its colon deletes the ref after it. `:` alone
 * pushes the branches both sides have, and deletes none.
 */
const DELETION = /^\+?:./;

/** The spellings of a boolean git reads as false; any other value of `mirror` mirrors, or fails. */
const FALSE = ['false', 'no', 'off', '0', ''];

/**
 * Whether a value of remote.<name>.mirror mirrors. A key with no value is
 * true to git.
 *
 * @param {string|null} value
 * @returns {boolean}
 */
const mirrors = (value) => value === null || !FALSE.includes(value.toLowerCase());

/**
 * What the configuration where a push runs sets remote.<name>.<key> to, for
 * each remote it may go to: read by lib/hooks/resolve.js, interpreted by
 * push-config.js. Empty for a command nobody read that for.
 *
 * @param {import('./resolve.js').ResolvedCommand} command
 * @param {'push'|'mirror'} key
 * @returns {Array<{remote: string, key: string, value: string|null}>}
 */
function configured(command, key) {
  return (command.push?.settings ?? []).filter((setting) => setting.key === key);
}

/**
 * The line of a refusal that names a setting read from the configuration,
 * and what to do about it. None when the line forces the push itself: the
 * reason says so, and the reader hands back what `-c` set as configuration
 * too, which no `git config --unset-all` removes.
 *
 * @param {boolean} onLine  the line itself trips the rule
 * @param {{remote: string, key: string, value: string|null}|undefined} setting
 * @param {string} effect
 * @returns {string|null}
 */
function settingLine(onLine, setting, effect) {
  if (onLine || !setting) return null;
  const key = `remote.${setting.remote}.${setting.key}`;
  return (
    `${key} is ${setting.value ?? 'set with no value, which git reads as true'} in the configuration git reads here, and ${effect}.` +
    ` The gate refuses a push to ${setting.remote} while it stands: git config --unset-all ${key} removes it — ask the person first if they set it.`
  );
}

/** A + refspec on the line, or remote.<name>.push set to one by -c, or by --config-env unread. */
const forcedOnLine = (command) =>
  operands(command).some((operand) => operand.startsWith('+')) ||
  remoteSettings(command, 'push').some((setting) => setting.fromEnvironment || Boolean(setting.value?.startsWith('+')));

/** A deletion on the line: an option, a :<branch> refspec, remote.<name>.push set to one by -c. */
const deletesOnLine = (command) =>
  command.args.some((arg) => couldBe(arg, 'delete') || couldBe(arg, 'prune')) ||
  hasShortFlag(command, 'd') ||
  operands(command).some((operand) => DELETION.test(operand)) ||
  remoteSettings(command, 'push').some((setting) => DELETION.test(setting.value ?? ''));

/**
 * What makes a push send tags, or null: `--tags`; `--follow-tags`, unless a
 * `--no-follow-tags` after it turns it off; a refspec under refs/tags/;
 * push.followTags in the configuration where the line does not say otherwise.
 * An abbreviation git could read as either is read as sending them.
 *
 * @param {import('./resolve.js').ResolvedCommand} command
 * @returns {string|null}
 */
function sendsTags(command) {
  const tags = command.args.find((arg) => couldBe(arg, 'tags'));
  if (tags) return tags;
  const follow = command.args.filter((arg) => arg === '--no-follow-tags' || couldBe(arg, 'follow-tags')).at(-1);
  if (follow !== undefined && follow !== '--no-follow-tags') return follow;
  const tag = operands(command)
    .slice(1)
    .find((spec) => /(?:^|:)refs\/tags\//.test(spec.replace(/^\+/, '')));
  if (tag) return tag;
  return follow === undefined && command.push?.followTags ? 'push.followTags' : null;
}

/** --mirror on the line, or remote.<name>.mirror set by -c, or by --config-env unread. */
const mirroredOnLine = (command) =>
  command.args.some((arg) => couldBe(arg, 'mirror')) || remoteSettings(command, 'mirror').some((setting) => mirrors(setting.value));

/**
 * Whether a `!` alias the command came from reads its arguments itself, where
 * which of them each command in it receives is the shell's to say.
 *
 * @param {import('./resolve.js').ResolvedCommand} command
 * @returns {boolean}
 */
const readsArguments = (command) => (command.via ?? []).some((step) => step.readsArguments);

/**
 * The command git runs that a command came from, the innermost — an --exec of
 * a rebase, a pager, an editor (git-runners.js) — or null for one the line
 * runs itself.
 *
 * @param {import('./resolve.js').ResolvedCommand} command
 * @returns {import('./resolve.js').Ran|null}
 */
const ranBy = (command) => /** @type {any} */ ([...(command.via ?? [])].reverse().find((step) => 'runner' in step) ?? null);

/**
 * core.hooksPath as the line sets it for a git command: as resolve.js read
 * it, with what the line sets for the commands after it, or from the command
 * alone. Null when the line does not set it.
 *
 * @param {import('./resolve.js').ResolvedCommand} command
 * @returns {string|null}
 */
const hooksPathOf = (command) => command.hooksPath ?? gitRuns(command).hooksPath;

/**
 * Whether the shell fills in a word of the command's options or arguments when
 * it runs, or a program in front of it — xargs — adds arguments of its own.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {boolean}
 */
const fillsSome = (command) => {
  const { words, by } = filledIn(command);
  return words.length > 0 || by !== null;
};

/**
 * The line under a refusal that names what is filled in.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {string|null}
 */
function filledLine(command) {
  const { words, by } = filledIn(command);
  const said = [];
  if (words.length > 0) said.push(`the shell fills in ${words.join(', ')} when the command runs`);
  if (by) said.push(`${by} adds arguments of its own when it runs the command`);
  return said.length > 0 ? said.join('; ') : null;
}

/** git config options that read, remove or rename rather than set. */
const CONFIG_READS = [
  'get',
  'get-all',
  'get-regexp',
  'get-urlmatch',
  'get-color',
  'get-colorbool',
  'list',
  'unset',
  'unset-all',
  'remove-section',
  'rename-section',
  'edit',
];

/** The same, as the subcommands of the syntax git config has had since 2.46. */
const CONFIG_READ_SUBCOMMANDS = ['get', 'list', 'unset', 'remove-section', 'rename-section', 'edit'];

/** The settings `git config` may not write as a value that turns a later command into another. */
const GUARDED_KEY = /^(?:alias\.(.+)|remote\..+\.(push|mirror))$/i;

/**
 * Settings `git config` may not write whatever their value: the directory of
 * hooks git runs, which is the repository's — Husky's — and a file of
 * settings to include, which the gate reads neither when it is written nor,
 * for a builtin, when a command runs.
 */
const UNJUDGED_KEY = /^(?:core\.hookspath|include\.path|includeif\..+\.path)$/i;

/**
 * Whether a key is one `git config` may not write as just any value: what a
 * value out of sight is read as.
 *
 * @param {string} key
 * @returns {boolean}
 */
const guardedKey = (key) => GUARDED_KEY.test(key) || UNJUDGED_KEY.test(key) || runsCommand(key);

/** How deep a command git would run is read inside another, for a setting written. */
const MAX_GUARDED_DEPTH = 8;

/**
 * Whether a command is one a rule refuses or holds to a token, or runs one:
 * a command git runs from its options and settings is read as well, as
 * resolve.js reads it when the command runs.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @param {number} depth
 * @returns {boolean}
 */
function commandGuarded(command, depth) {
  if (RULES.some((rule) => matchesRule(rule, command))) return true;
  if (command.program !== 'git') return false;
  const { runs, unread } = gitRuns(command);
  if (unread !== null || (runs.length > 0 && depth >= MAX_GUARDED_DEPTH)) return true;
  return runs.some((run) => lineGuarded(run.text, run.taint, depth + 1));
}

/**
 * Whether a command line runs a command a rule refuses or holds to a token.
 *
 * @param {string} text
 * @param {boolean} taint  the shell filled in some of it
 * @param {number} depth
 * @returns {boolean}
 */
function lineGuarded(text, taint, depth) {
  return parse(text, 0, { taint }).some((command) => commandGuarded(command, depth));
}

/**
 * Whether an alias would run a command a rule refuses or holds to a token:
 * read as git runs it, a plain alias as the git command it stands for, a `!`
 * alias as its shell command, and what git runs from either.
 *
 * @param {string} name
 * @param {string} value
 * @returns {boolean}
 */
function runsGuarded(name, value) {
  if (value.startsWith('!')) return lineGuarded(shellCommand(value.slice(1), []).text, false, 0);
  const expanded = expandPlain({ program: 'git', args: [name], raw: value, wrappers: [], globals: [], assignments: [] }, name, value);
  return expanded !== null && commandGuarded(expanded, 0);
}

/**
 * Whether setting `key` to `value` would turn a later command into one the
 * gate refuses or holds to a token: an alias that runs one, a command git
 * runs — a pager, an editor, a credential helper — that is one, a forced or
 * deleting remote.<name>.push, remote.<name>.mirror set true; or would hand
 * what later commands run to what the gate cannot read: core.hooksPath, an
 * include.
 *
 * @param {string} key
 * @param {string} value
 * @returns {boolean}
 */
function guardedSetting(key, value) {
  if (UNJUDGED_KEY.test(key)) return true;
  const runs = settingRuns(key, value);
  if (runs !== null && lineGuarded(runs.text, false, 0)) return true;
  const match = GUARDED_KEY.exec(key);
  if (!match) return false;
  if (match[1] !== undefined) return runsGuarded(match[1], value);
  return match[2].toLowerCase() === 'push' ? value.startsWith('+') || DELETION.test(value) : mirrors(value);
}

/**
 * Whether writing `key` as `value` may be a guarded setting, when the shell
 * fills in either: a key out of sight may be any key, and a value out of sight
 * any value of a guarded one.
 *
 * @param {string} key
 * @param {boolean} keyFilled
 * @param {string} value
 * @param {boolean} valueFilled
 * @returns {boolean}
 */
const guardedFilled = (key, keyFilled, value, valueFilled) => keyFilled || (valueFilled && guardedKey(key)) || guardedSetting(key, value);

/**
 * The setting a `git config` command writes that would turn a later command
 * into one the gate refuses or holds to a token, or null.
 *
 * Every operand that is such a key is read with the operand after it as its
 * value, whatever options stand between: reading git config's options would
 * take a table of them, and reading too many keys can only cost a refusal.
 * It is read with the word right after it as well, which may be a value that
 * begins with a dash: an alias's own leading options, `-c
 * remote.origin.mirror=true push`, were dropped as git config's, and the
 * alias written unread. A key or a value the shell fills in is out of sight,
 * and read as the worst it could be.
 *
 * @param {import('./command-parse.js').ParsedCommand} command  `git config …`
 * @returns {{key: string, value: string}|null}
 */
function guardedWrite(command) {
  const words = command.args.slice(1);
  if (words.some((word) => word === '-l' || word === '-e' || CONFIG_READS.some((mode) => couldBe(word, mode)))) return null;

  const all = words.map((word, index) => ({ word, filled: Boolean(command.filled?.args?.[index + 1]) }));
  const named = all.filter(({ word }) => !word.startsWith('-'));
  if (CONFIG_READ_SUBCOMMANDS.includes(named[0]?.word)) return null;

  const pairs = [
    ...named.slice(0, -1).map((key, index) => [key, named[index + 1]]),
    ...all.slice(0, -1).flatMap((key, index) => (!key.word.startsWith('-') && all[index + 1].word.startsWith('-') ? [[key, all[index + 1]]] : [])),
  ];
  for (const [key, value] of pairs) {
    if (guardedFilled(key.word, key.filled, value.word, value.filled)) return { key: key.word, value: value.word };
  }
  return null;
}

/**
 * The setting `git clone` writes into the repository it makes — what `-c` and
 * `--config` give it, `<key>=<value>` — that would turn a later command into
 * one the gate refuses or holds to a token, or null.
 *
 * @param {import('./command-parse.js').ParsedCommand} command  `git clone …`
 * @returns {{key: string, value: string}|null}
 */
function guardedClone(command) {
  const words = command.args.slice(1);
  const filled = (index) => Boolean(command.filled?.args?.[index + 1]);
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    let setting = null;
    let out = false;
    if (word === '-c' || (couldBe(word, 'config') && !word.includes('='))) {
      setting = words[index + 1] ?? null;
      out = filled(index + 1);
    } else if (couldBe(word, 'config')) {
      setting = word.slice(word.indexOf('=') + 1);
      out = filled(index);
    } else if (/^-c./.test(word)) {
      setting = word.slice(2);
      out = filled(index);
    }
    if (!setting) continue;
    // Which half the shell fills in the word does not say: both are read as
    // out of sight.
    const at = setting.indexOf('=');
    const key = at > 0 ? setting.slice(0, at) : setting;
    if ((out && (at <= 0 || guardedKey(key) || /[$`]/.test(key))) || (at > 0 && guardedSetting(key, setting.slice(at + 1)))) {
      return { key, value: at > 0 ? setting.slice(at + 1) : '' };
    }
  }
  return null;
}

/**
 * Whether a gh alias would run a command a rule refuses or holds to a token,
 * read as gh runs it: a shell alias as the line `sh -c` runs, a plain one as
 * the gh command it stands for, the words that name it first. A first word
 * gh does not ship stands for an alias or an extension, which the gate reads
 * when the alias runs and not when it is written: read as one that may.
 *
 * @param {string} expansion
 * @param {boolean} shell
 * @returns {boolean}
 */
function ghAliasRunsGuarded(expansion, shell) {
  if (shell) return lineGuarded(withArguments(expansion.replace(/^!/, ''), []).text, false, 0);

  // What gh cannot split it refuses to set.
  const words = splitWords(expansion)?.map((word) => word.text);
  if (!words || words.length === 0) return false;
  const found = commandPath(words);
  const named = found.path.map((index) => words[index]);
  if (found.stop === 'unknown' || canonical(named)?.join(' ') === 'extension exec') return true;
  const { globals, args } = leadingOptions('gh', [...named, ...words.filter((_, index) => !found.path.includes(index))]);
  const command = { program: 'gh', args, globals, raw: expansion, wrappers: [], assignments: [] };
  return RULES.some((rule) => matchesRule(rule, command));
}

/**
 * The alias `gh alias set` writes that would run a command the gate refuses
 * or holds to a token, or null: its name and its expansion, the first two
 * words that are no option. A shell alias is one set with --shell or -s, or
 * whose expansion begins with `!`. An expansion read from standard input,
 * `-`, or one the shell fills in is out of sight, and read as the worst it
 * could be.
 *
 * @param {import('./command-parse.js').ParsedCommand} command  `gh alias set …`
 * @returns {{name: string, expansion: string}|null}
 */
function ghAliasWrite(command) {
  const words = command.args.slice(2);
  /** @type {number[]} */
  const named = [];
  let shell = false;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word === '--') {
      named.push(...words.slice(index + 1).map((_, at) => index + 1 + at));
      break;
    }
    if (word === '--shell' || /^-[A-Za-z]*s[A-Za-z]*$/.test(word)) shell = true;
    else if (word === '-' || !word.startsWith('-')) named.push(index);
  }
  if (named.length < 2) return null;
  const [name, expansion] = [words[named[0]], words[named[1]]];
  const out = expansion === '-' || Boolean(command.filled?.args?.[named[1] + 2]);
  return out || ghAliasRunsGuarded(expansion, shell || expansion.startsWith('!')) ? { name, expansion } : null;
}

/**
 * The one forced push the gate lets through, as each refusal of another
 * shows it. `pdkit publish --pr` pushes it itself, leased on the head it
 * measured, after refusing a push that would drop a commit somebody else
 * pushed; a push typed by hand names the commit the same way, and the
 * measuring is the person's.
 */
const LEASED =
  ' For an open pull request, pdkit publish --pr measures what the push would drop, and leases it on the head it measured.' +
  ' By hand, name the commit you replace: git push --force-with-lease=refs/heads/<branch>:<commit> <remote> <branch>,' +
  ' <commit> the whole id of the head you looked at.';

/**
 * One forbidden or gated shape, matched against a parsed command.
 *
 * `program` plus `argPrefix` rather than a pattern over the raw string, because
 * the raw string is what `sudo`, a subshell and a substitution all disguise —
 * the parser resolves those first and rules see what will actually run.
 *
 * `action` is the whole distinction: `deny` is never allowed by anything, and
 * `gate` is allowed by a valid consent token and nothing else. `when` narrows a
 * rule to a flag, which is how `--force` is refused while a lease that names
 * its commit goes to the gate. `reason` is shown to the model, so it names the
 * way forward; `detail`, when it says something, is the line under it that
 * names what this command tripped — a setting read from the configuration,
 * what could not be read.
 *
 * @typedef {object} Rule
 * @property {string} id
 * @property {string} program         `*` for any program
 * @property {string[]} argPrefix
 * @property {'deny'|'gate'} action    deny: always. gate: allow only with a valid token
 * @property {'push'|'reply'} [gate]   which kind of token; push when unstated
 * @property {(cmd: import('./resolve.js').ResolvedCommand) => boolean} [when]
 * @property {string} reason
 * @property {(cmd: import('./resolve.js').ResolvedCommand) => string|null} [detail]
 */

/** @type {Rule[]} */
export const RULES = [
  // A push that may drop or delete what the remote holds, then one the gate
  // could not read whole. Each is narrower than the gate rule below and
  // therefore listed before it: refused even when a valid token exists, which
  // is what a token used to answer for all of them. Only a lease that names
  // its commit goes on to the gate.
  {
    id: 'force-push-without-lease',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // There is no "and not --force-with-lease" clause here, and that is not an
    // omission. couldBe never reads --force-with-lease as --force: its name
    // is no prefix of `force`. What the missing clause buys is the case where
    // both are written: in git --force overrides a lease, before or after
    // it, so a line carrying both is a real force push and is refused.
    //
    // A prefix git could read as --force — `--forc`, `--fo` — is held to it.
    // Today's git calls each of them ambiguous and pushes nothing; refused
    // here, the rule does not lean on that.
    when: (command) => command.args.some((arg) => couldBe(arg, 'force')) || hasShortFlag(command, 'f'),
    reason: `git push --force is never allowed: it replaces the branch whatever it holds, somebody else's commits included.${LEASED}`,
  },
  {
    id: 'lease-without-commit',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // The bare lease, and a ref with no commit after it, take what the remote
    // must hold from the remote-tracking ref, and any fetch moves that ref
    // onto whatever the remote holds — `pdkit pr diff` fetches the branch when
    // it lacks the head. The lease then holds, and the push drops what
    // somebody else pushed without a word: what `pdkit publish --pr` did
    // before it named the head it measured. A ref name or a short id after the
    // colon is read through a ref as well. One such lease anywhere refuses the
    // push, even beside one that names its commit: a bare lease covers every
    // ref the other leaves out.
    //
    // Which commit is named the gate does not ask. After somebody else's
    // commits are brought in, the right one is their head, which no record
    // holds until a refresh reads it; asked against the record, the gate would
    // refuse the push that keeps their work.
    when: (command) => leases(command).some((lease) => !namesCommit(lease)),
    reason:
      'git push --force-with-lease must name the commit it replaces. Bare, or with a ref and no commit, it leases on the remote-tracking ref:' +
      " once a fetch has moved that ref onto somebody else's commits, the lease holds and the push drops them without a word." +
      ` A ref or a short id after the colon is read the same way.${LEASED}`,
  },
  {
    id: 'forced-refspec',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // A + forces its ref as --force does, and git lets it override any lease:
    // `--force-with-lease=<ref>:<stale commit> origin +<branch>` replaced the
    // branch. So a + has no leased form to let through. The token is checked
    // on the branch a refspec lands on, so `+HEAD:<branch>` answered to the
    // token of the branch it replaces. Every operand is read, the remote
    // among them: no remote's name begins with +.
    //
    // remote.<name>.push is the refspec a push that names none uses; set with
    // -c it forces as one in the arguments does, and set with --config-env its
    // value is out of the gate's sight, so it is refused unread. Set in the
    // configuration where the push runs, earlier and by anyone, it forces a
    // push to that remote the same way. Read for every remote the push may go
    // to, whether or not the line names a refspec: the line cannot always say
    // which word is the remote.
    when: (command) => forcedOnLine(command) || configured(command, 'push').some((setting) => Boolean(setting.value?.startsWith('+'))),
    reason:
      'A + refspec forces the push as --force does, and git lets it override any lease, so it has no leased form.' +
      ' remote.<name>.push set to one by -c or in the configuration forces the same, and one set by --config-env is refused unread: the gate cannot see its value.' +
      ` Drop the +.${LEASED}`,
    detail: (command) =>
      settingLine(
        forcedOnLine(command),
        configured(command, 'push').find((setting) => setting.value?.startsWith('+')),
        'a push to that remote that names no refspec of its own is forced with it',
      ),
  },
  {
    id: 'push-deletes',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // Deleting the branch of an open pull request closes it, and drops every
    // commit on it, somebody else's included. No step of any phase deletes a
    // branch on the remote, and a push token — issued in preflight-green —
    // is consent to publish one: it answered for `git push origin :<branch>`
    // as for a push. After a merge, when cleaning up would make sense, no
    // push token can be issued at all, so nothing that worked is lost.
    when: (command) => deletesOnLine(command) || configured(command, 'push').some((setting) => DELETION.test(setting.value ?? '')),
    reason:
      'A push that deletes a branch on the remote — --delete, -d, --prune, a :<branch> refspec — is never allowed: deleting the branch of an open' +
      ' pull request closes it, and a push token is consent to publish a branch, not to remove one. Delete a branch on GitHub, where the pull' +
      ' request it carries is shown beside it.',
    detail: (command) =>
      settingLine(
        deletesOnLine(command),
        configured(command, 'push').find((setting) => DELETION.test(setting.value ?? '')),
        'a push to that remote that names no refspec of its own deletes with it',
      ),
  },
  {
    id: 'mirror-push',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // --mirror force-updates every ref the remote holds and deletes the ones
    // this clone lacks; remote.<name>.mirror set with -c does the same to a
    // push that names nothing, and with --config-env its value is unread. Set
    // in the configuration where the push runs, it does the same: git refuses
    // a mirror remote's push that names a refspec, and mirrors one that names
    // none.
    when: (command) => mirroredOnLine(command) || configured(command, 'mirror').some((setting) => mirrors(setting.value)),
    reason:
      'git push --mirror is never allowed, nor remote.<name>.mirror set for a push: it force-updates every ref on the remote and deletes the' +
      ' ones this clone does not have. Push the one branch, by name: git push <remote> <branch>.',
    detail: (command) =>
      settingLine(
        mirroredOnLine(command),
        configured(command, 'mirror').find((setting) => mirrors(setting.value)),
        'a push to that remote that names no refspec mirrors every ref',
      ),
  },
  // A push token is consent to publish one branch, and pdkit never pushes a
  // tag: `git push --tags origin <b>` sent every tag on the token for <b>, and
  // --follow-tags, or push.followTags set in the configuration, sends the
  // annotated tags the branch's commits reach — upstream's releases among
  // them, to a fork that lacks them. No phase needs a tag pushed, so there is
  // no tag a token could be issued for.
  {
    id: 'push-tags',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    when: (command) => sendsTags(command) !== null,
    reason:
      'A push that sends tags — --tags, --follow-tags, a refspec under refs/tags/, or push.followTags set in the configuration — is never' +
      ' allowed: a push token is consent to publish one branch, and pdkit never pushes a tag. Push the branch alone: git push <remote> <branch>,' +
      ' with --no-follow-tags when the configuration follows tags.',
    detail: (command) =>
      sendsTags(command) === 'push.followTags'
        ? 'push.followTags is true in the configuration git reads here, and sends the annotated tags the branch’s commits reach with it: push' +
          ' with --no-follow-tags, or git config --unset push.followTags — ask the person first if they set it.'
        : null,
  },
  // A word the shell fills in when the push runs — a variable, a
  // substitution, a pattern — or arguments xargs adds: which branch it sends,
  // and how, is not on the line. `echo main | xargs git push origin` went to
  // main on the token of the branch HEAD is on, and so did `f origin main`
  // for a function that pushes "$@". No token answers for it. After the
  // refusals above, so a forced push is refused as one.
  {
    id: 'push-filled',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    when: fillsSome,
    reason:
      'This push has a word the shell fills in when it runs — a variable, a substitution, a pattern — or arguments a program in front of it adds,' +
      ' so the gate cannot tell which branch it sends or how, and no token answers for it. Write it out, with the branch spelled as it is:' +
      ' git push -u origin "$(git branch --show-current)" is git push -u origin DESKTOP-<n>/<slug>, the name git branch --show-current prints.',
    detail: filledLine,
  },
  // What lib/hooks/resolve.js could not read: the configuration a push is
  // sent with, or whether a subcommand is an alias of one — git could not
  // read the configuration, the shell fills in what decides it, the line
  // changes directory to a place the gate cannot name or a wrapper runs the
  // command in another, an alias chain does not end — and a setting the line
  // gives any git command that may name a command git runs, out of sight. A
  // handler that cannot decide denies; a builtin other than push never needs
  // the read of the configuration. After the refusals above, so a forced push
  // is refused as one.
  {
    id: 'config-unread',
    program: 'git',
    argPrefix: [],
    action: 'deny',
    when: (command) => Boolean(command.unread),
    reason:
      'The gate could not read what decides this git command — whether its subcommand is an alias of a push, the configuration a push is' +
      ' sent with, or a command git runs from a setting — and refuses what it cannot read. Write out the command git would run, with nothing' +
      ' the shell fills in, from the directory it runs in; a push as git push <remote> <branch>.',
    detail: (command) => command.unread ?? null,
  },
  // What lib/hooks/resolve.js could not read of a gh command: a name gh does
  // not ship and no alias defines, which gh runs as an extension — a program
  // the gate cannot read — or not at all; `gh extension exec`; an alias it
  // could not read, or one past the bound; a subcommand the shell fills in;
  // a command a later gh added under a group, where an alias of its name
  // stands, which an older gh runs instead. Any of them could be a write. A
  // command every gh from 2.83 on ships is never marked.
  {
    id: 'gh-unread',
    program: 'gh',
    argPrefix: [],
    action: 'deny',
    when: (command) => Boolean(command.unread),
    reason:
      'The gate could not read what this gh command runs — an extension, which is a program of its own; an alias it could not read; a command' +
      ' the shell fills in — and refuses what it cannot read. Write out the gh command gh ships that does what you mean; an extension is the' +
      ' person’s to run.',
    detail: (command) => command.unread ?? null,
  },
  // gh 2.86 ships `gh copilot`, which starts the GitHub Copilot CLI, and
  // downloads it first where it is missing: an agent that runs commands of
  // its own and writes to GitHub with the person's gh credentials. The gate
  // sees the line that starts it, and nothing it does. On such a gh an alias
  // named copilot is not what runs; on an older one, an extension or that
  // alias is. Refused by name either way.
  {
    id: 'gh-copilot',
    program: 'gh',
    argPrefix: ['copilot'],
    action: 'deny',
    reason:
      'gh copilot starts the GitHub Copilot CLI, an agent that runs commands of its own and writes to GitHub with the person’s gh credentials:' +
      ' the gate sees the line that starts it, and nothing the agent does. Do the work in this session, where the gate reads every command;' +
      ' running Copilot CLI is the person’s, outside it.',
  },
  // The other commands gh added at the top after 2.83, the gh the table of
  // what it ships was read from (gh-aliases.js). Each is listed, so an alias
  // of its name is not taken for what runs, and refused, as each was as an
  // extension before it was listed: the gate has not been taught what any of
  // them reads or writes, and on an older gh the name runs an extension or an
  // alias. A command a later gh added under a group is judged by the rules as
  // written, as such a word was before (resolve.js reads an alias of its
  // name).
  {
    id: 'gh-newer-command',
    program: 'gh',
    argPrefix: [],
    action: 'deny',
    when: (command) => command.args.length > 0 && addedIn([command.args[0]]) !== null,
    reason:
      'This gh command is one gh added after the commands the gate knows, and the gate has not been taught what it reads or writes; on an' +
      ' older gh its name runs an extension or an alias instead. The gate refuses what it cannot judge. Do what you mean with a gh command' +
      ' it knows — gh api for a read — or leave this one to the person.',
    detail: (command) => `gh ${command.args[0]} is a command gh ${addedIn([command.args[0]])} added`,
  },
  // What the parser could not read: a program the shell fills in, a shell
  // reading its commands from a pipe or a file the shell makes, one whose
  // syntax it does not read, lines nested past its depth. Any of them could
  // be a gated write.
  {
    id: 'command-unread',
    program: '*',
    argPrefix: [],
    action: 'deny',
    when: (command) => Boolean(command.unread),
    reason:
      'The gate could not read what this command runs — a program the shell fills in, commands a shell reads from a pipe, a shell whose syntax' +
      ' it does not read — and refuses what it cannot read. Write the command out: the program by its name, its arguments after it.',
    detail: (command) => command.unread ?? null,
  },
  // core.hooksPath set on the line: git runs the hooks of that directory in
  // place of the repository's — Husky's commit-msg and pre-commit, which add
  // Signed-off-by and check the message — or, pointed at a directory with
  // none, no hooks at all, as --no-verify does; and the gate cannot read the
  // programs it would run instead. Any subcommand: most of them run a hook.
  // In a configuration file it is the repository's own — Husky sets it — and
  // is let be. Ahead of the gates, so no token answers for it.
  {
    id: 'hooks-path',
    program: 'git',
    argPrefix: [],
    action: 'deny',
    when: (command) => hooksPathOf(command) !== null,
    reason:
      'core.hooksPath set on the line runs the hooks of that directory in place of the repository’s: Husky’s, which add Signed-off-by and' +
      ' check the commit message, are skipped as --no-verify skips them, and what runs instead are programs the gate cannot read. Run the' +
      ' command with the repository’s hooks, without core.hooksPath.',
    detail: (command) => `it sets core.hooksPath to ${hooksPathOf(command)}`,
  },
  // A `!` alias of git, or a shell alias of gh, whose body reads its
  // arguments — "$@", $1 — hands each command in it the arguments the shell
  // decides. resolve.js puts every argument at every reference, wide enough
  // to refuse what any of them would make the command, and too wide to say
  // which branch the push lands on: no token answers for it.
  {
    id: 'shell-alias-push',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    when: readsArguments,
    reason:
      'This push runs inside a ! alias of git, or a shell alias of gh, that hands it its arguments through the shell, so the gate cannot tell' +
      ' which branch it lands on, and no token answers for it. Write the push out: git push <remote> <branch>.',
  },
  // A push git runs: an --exec of a rebase, a step of a bisect, a
  // submodule's foreach, a pager, an editor, an ssh command, a credential
  // helper (git-runners.js). git runs it once for each commit, file or
  // submodule, with words of its own after it, with HEAD detached, or only
  // when its output goes to a terminal — never once, where the gate can say
  // so. A token covers one push of its branch, so none answers for it. What
  // pushes in such a place is a mistake or worse; a push has a line of its
  // own. After the refusals above, so a forced push is refused as one.
  {
    id: 'git-runs-push',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    when: (command) => ranBy(command) !== null,
    reason:
      'This push runs inside a command git runs — an --exec of a rebase, a step of a bisect, a submodule’s foreach, a pager, an editor, an' +
      ' ssh command, a helper — which git runs once for each commit, file or submodule, with words of its own after it, or only when its' +
      ' output goes to a terminal, so the gate cannot tell what it sends or how often, and no token answers for it. Push on a line of its' +
      ' own: git push <remote> <branch>.',
    detail: (command) => ranBy(command)?.how ?? null,
  },
  // git updates a remote's refs by other ways than git push, each a push no
  // rule about one matched: send-pack takes refspecs, --force, --all and
  // --mirror as push does; http-push pushes over WebDAV; subtree push runs a
  // push of its own. No phase uses them, and the token is held to git push.
  {
    id: 'push-plumbing',
    program: 'git',
    argPrefix: [],
    action: 'deny',
    when: (command) => ['send-pack', 'http-push'].includes(command.args[0]) || (command.args[0] === 'subtree' && command.args.slice(1).includes('push')),
    reason:
      'git send-pack, git http-push and git subtree push update the refs of a remote without git push, past every rule a push is held to, and no' +
      ' phase uses them. Push with git push <remote> <branch>, through the /pd:pr flow.',
  },
  {
    id: 'push',
    program: 'git',
    argPrefix: ['push'],
    action: 'gate',
    reason:
      'No consent token for this branch. Run the /pd:pr flow: it shows the PR body and the exact commands, then issues a token valid for one branch and ten minutes.',
  },
  // The same for gh: inside a ! alias of git, or a shell alias of gh, that
  // reads its arguments, which pull request or branch a write lands on is
  // the shell's to say. Ahead of the gh gates, so no token answers for it
  // first.
  {
    id: 'shell-alias-gh-write',
    program: 'gh',
    argPrefix: [],
    action: 'deny',
    when: (command) =>
      readsArguments(command) && RULES.some((rule) => rule.program === 'gh' && rule.action === 'gate' && matchesRule(rule, command)),
    reason:
      'This gh write runs inside a ! alias of git, or a shell alias of gh, that hands it its arguments through the shell, so the gate cannot' +
      ' tell which pull request or branch it writes to, and no token answers for it. Write the command out.',
  },
  // The same inside a command git runs, which git runs once for each commit,
  // file or submodule, or not at all. Ahead of the gh gates, so no token
  // answers for it first.
  {
    id: 'git-runs-gh-write',
    program: 'gh',
    argPrefix: [],
    action: 'deny',
    when: (command) => ranBy(command) !== null && RULES.some((rule) => rule.program === 'gh' && rule.action === 'gate' && matchesRule(rule, command)),
    reason:
      'This gh write runs inside a command git runs — an --exec of a rebase, a step of a bisect, a submodule’s foreach, a pager, an editor, a' +
      ' helper — which git runs once for each commit, file or submodule, or only when its output goes to a terminal, so no token answers for' +
      ' it. Write it on a line of its own.',
    detail: (command) => ranBy(command)?.how ?? null,
  },
  // The same for a word the shell fills in, or arguments xargs adds: which
  // pull request or branch, and what is written there. Ahead of the gh
  // gates, so no token answers for it first.
  {
    id: 'gh-write-filled',
    program: 'gh',
    argPrefix: [],
    action: 'deny',
    when: (command) => fillsSome(command) && RULES.some((rule) => rule.program === 'gh' && rule.action === 'gate' && matchesRule(rule, command)),
    reason:
      'This gh write has a word the shell fills in when it runs, or arguments a program in front of it adds, so the gate cannot tell which pull' +
      ' request or branch it writes to, or what, and no token answers for it. Write it out: the number and the branch as they are, a body from' +
      ' a file with --body-file <file>.',
    detail: filledLine,
  },
  // gh writes a branch through the API, with no push the gate would see, and
  // the reply token for a pull request answered for a merge into upstream's
  // base branch. A push token is consent to publish a branch by pushing it;
  // none of these is that, and no phase does any of them.
  {
    id: 'gh-repo-sync',
    program: 'gh',
    argPrefix: ['repo', 'sync'],
    action: 'deny',
    // With no destination, --source or --force, it fast-forwards a branch of
    // the local clone from the repository it was cloned from: nothing is
    // written to GitHub, and nothing can be dropped. -R or GH_REPO, which
    // name a repository on GitHub, are read as a destination.
    when: (command) => {
      if (hasFlag(command, '--force')) return true;
      if ((command.globals ?? []).length > 0 || command.assignments.some((assignment) => assignment.startsWith('GH_REPO='))) return true;
      const words = command.args.slice(2);
      for (let index = 0; index < words.length; index += 1) {
        const word = words[index];
        if (word === '-b' || word === '--branch') index += 1;
        else if (word === '-s' || word === '--source' || word.startsWith('--source=') || /^-s./.test(word)) return true;
        else if (!word.startsWith('-')) return true;
      }
      return false;
    },
    reason:
      'gh repo sync --force resets a branch to its source whatever it holds, and with a repository named, or --source, it writes a branch on' +
      ' GitHub — the fork’s, or upstream’s for whoever may — which no token answers for. A bare gh repo sync, which fast-forwards the local' +
      ' clone, runs; to bring upstream into a branch, rebase it locally and push it through pdkit publish --pr.',
  },
  {
    id: 'gh-pr-branch',
    program: 'gh',
    argPrefix: ['pr'],
    action: 'deny',
    when: (command) =>
      ['merge', 'update-branch', 'revert'].includes(command.args[1]) ||
      (command.args[1] === 'close' && (hasFlag(command, '--delete-branch') || hasShortFlag(command, 'd'))),
    reason:
      'gh pr merge, update-branch and revert write a branch on GitHub — the base a pull request merges into, its own branch rebased or merged,' +
      ' a revert’s — and gh pr close --delete-branch deletes one: no phase does any of them, and no token answers for them. Merging is the' +
      ' maintainers’; to bring the base into a branch, rebase it locally and push through pdkit publish --pr; close without deleting.',
  },
  {
    id: 'gh-repo-delete',
    program: 'gh',
    argPrefix: ['repo', 'delete'],
    action: 'deny',
    reason: 'gh repo delete deletes a repository, every branch and every pull request’s head with it. Delete it on GitHub, if it is yours to delete.',
  },
  // A release creates, moves or deletes a tag, and pdkit pushes no tag.
  {
    id: 'gh-release-write',
    program: 'gh',
    argPrefix: ['release'],
    action: 'deny',
    when: (command) => ['create', 'new', 'edit', 'delete'].includes(command.args[1]),
    reason:
      'gh release create, edit and delete create, move or delete a tag on GitHub: pdkit pushes no tag, and no phase makes a release. Leave' +
      ' releases to the maintainers.',
  },
  {
    id: 'gh-pr-create',
    program: 'gh',
    argPrefix: ['pr'],
    action: 'gate',
    gate: 'push',
    // `new` is gh's other name for it.
    when: (command) => command.args[1] === 'create' || command.args[1] === 'new',
    reason: 'Opening a pull request requires a consent token for the head branch.',
  },
  {
    id: 'gh-pr-write',
    program: 'gh',
    argPrefix: ['pr'],
    action: 'gate',
    // Everything except `create` writes to a pull request that already exists,
    // and belongs to no branch: consent to push code is not consent to speak
    // in a review. Before the token had a kind, the push token for the branch
    // you happened to be standing on authorized all of these.
    gate: 'reply',
    when: (command) => GH_PR_WRITE.includes(command.args[1]) && command.args[1] !== 'create',
    reason: 'Writing to an open pull request requires a consent token for that pull request.',
  },
  {
    id: 'gh-issue-comment',
    program: 'gh',
    argPrefix: ['issue', 'comment'],
    action: 'deny',
    // Denied rather than gated, and this is the workflow being honest about
    // itself: no state in section 1 authorizes writing to the tracker, and the
    // one route that produces issue text — `invalid` on triage — says the
    // human publishes it. A gate that can never open is worse than a refusal
    // that says what to do instead.
    reason:
      'Commenting on an upstream issue is a human action. Draft the comment, show it, and let a human post it.',
  },
  {
    id: 'gh-issue-write',
    program: 'gh',
    argPrefix: ['issue'],
    action: 'deny',
    // `develop` makes a branch on GitHub linked to the issue; `--list` reads.
    when: (command) =>
      GH_ISSUE_WRITE.includes(command.args[1]) || (command.args[1] === 'develop' && !hasFlag(command, '--list') && !hasShortFlag(command, 'l')),
    reason:
      'Creating or changing an upstream issue is a write to someone else’s tracker. Draft it, show it, and let a human publish.',
  },
  {
    id: 'gh-api-write',
    program: 'gh',
    argPrefix: ['api'],
    action: 'gate',
    // A GraphQL mutation on a review thread is the shape `pdkit pr reply`
    // sends. Written by hand it carries no pull request number anywhere in the
    // command, so the gate cannot tell which pull request it would speak on —
    // see dispatch.js, where that becomes a refusal with a remedy.
    gate: 'reply',
    // Three shapes of write, and one read that looks exactly like a write.
    // `gh api graphql` is always an HTTP POST, but GraphQL says what it is in
    // the document: reading review threads is a query, resolving one is a
    // mutation. Gating every graphql call would gate the read paths that
    // /pd:pr-sync is built on.
    //
    // The options are read as gh reads them (gh-api-args.js): `-iX DELETE`,
    // and `-X GET -X DELETE`, delete.
    when: (command) => {
      const call = apiCall(command);
      if (call.method !== null && !READ_METHODS.includes(call.method.toUpperCase())) return true;

      // A document the shell fills in, or one read from a file, may be a
      // mutation: read as one, whatever the method says.
      if (GRAPHQL.test(call.endpoint ?? '')) {
        return command.args.some((arg) => /\bmutation\b/.test(arg)) || call.input !== null || call.fields.some((field) => /=@/.test(field)) || fillsSome(command);
      }

      // With a read method named, gh sends the fields as the query string, and
      // `gh api -X GET -f q=… search/issues` searches; with none, a field or a
      // body makes the call a POST.
      return call.method === null && (call.fields.length > 0 || call.input !== null);
    },
    reason: 'gh api with a mutating method requires a consent token.',
  },
  {
    id: 'add-all',
    program: 'git',
    argPrefix: ['add'],
    action: 'deny',
    when: (command) =>
      command.args.some((arg) => arg === '-A' || arg === '--all' || arg === '.' || arg === ':/') ||
      hasShortFlag(command, 'A'),
    reason:
      'git add -A and git add . stage whatever happens to be in the tree. List the paths explicitly.',
  },
  {
    id: 'interactive-rebase',
    program: 'git',
    argPrefix: ['rebase'],
    action: 'deny',
    when: (command) =>
      hasFlag(command, '--interactive') || hasShortFlag(command, 'i'),
    reason:
      'git rebase -i does not survive the Husky commit-msg hook: it appends Signed-off-by and then rejects the duplicate. Squash with git reset --soft <base> && git commit.',
  },
  {
    id: 'no-verify',
    program: 'git',
    argPrefix: ['commit'],
    action: 'deny',
    // -n is the short form of --no-verify for commit. For push it means
    // --dry-run instead, which is why this rule is scoped to commit.
    when: (command) => hasFlag(command, '--no-verify') || hasShortFlag(command, 'n'),
    reason:
      '--no-verify skips the hooks that add Signed-off-by and check the commit message. Fix the commit instead.',
  },
  // The gate reads an alias and a push's configuration when the command
  // runs, wherever they were written; that holds the commands a session
  // runs. The setting outlives the session: the person's own `git p` or
  // `git push`, in a terminal where no gate stands, would run as it says. So
  // writing one that turns a later command into one a rule refuses or holds
  // to a token is refused here: an alias that runs such a command, a forced
  // or deleting remote.<name>.push, remote.<name>.mirror set true. So is a
  // command git runs from a setting — a pager, an editor, a helper — that is
  // one, which a builtin runs with no configuration read; and core.hooksPath
  // and an include, whose programs and settings the gate cannot judge when
  // they are written.
  {
    id: 'config-write',
    program: 'git',
    argPrefix: ['config'],
    action: 'deny',
    when: (command) => guardedWrite(command) !== null,
    reason:
      'git config may not set an alias that runs a command the gate refuses or holds to a token, nor a command git runs — a pager, an' +
      ' editor, an ssh command, a helper — that is one, a forced or deleting remote.<name>.push, remote.<name>.mirror, core.hooksPath or' +
      ' an include: the setting outlives the session, and a command run where no gate stands, or one the gate reads no configuration for,' +
      ' would run as it says. Run the command itself, and leave such a setting to the person.',
    detail: (command) => {
      const write = guardedWrite(command);
      return write ? `it would set ${write.key} to ${write.value}` : null;
    },
  },
  // The same settings, written into the configuration of the repository a
  // clone makes: git clone -c, --config.
  {
    id: 'clone-config-write',
    program: 'git',
    argPrefix: ['clone'],
    action: 'deny',
    when: (command) => guardedClone(command) !== null,
    reason:
      'git clone -c and --config may not set an alias that runs a command the gate refuses or holds to a token, nor a command git runs that' +
      ' is one, a forced or deleting remote.<name>.push, remote.<name>.mirror, core.hooksPath or an include in the repository it makes: the' +
      ' clone runs it at once, the setting stays there, and a command from a terminal where no gate stands would run as it says. Clone' +
      ' without it.',
    detail: (command) => {
      const write = guardedClone(command);
      return write ? `it would set ${write.key} to ${write.value}` : null;
    },
  },
  {
    id: 'remote-add-mirror',
    program: 'git',
    argPrefix: ['remote', 'add'],
    action: 'deny',
    // --mirror and --mirror=push set remote.<name>.mirror; --mirror=fetch
    // sets a fetch refspec and leaves a push alone.
    when: (command) => command.args.some((arg) => couldBe(arg, 'mirror') && !/=fetch$/i.test(arg)),
    reason:
      'git remote add --mirror sets remote.<name>.mirror, which makes a push to that remote that names no refspec a mirror push: it' +
      ' force-updates every ref on the remote and deletes the rest. Add the remote without --mirror.',
  },
  // The same for gh: the gate reads a gh alias when it runs, and the alias
  // outlives the session, where the person's own `gh land 12` would merge
  // with no gate standing. An everyday alias, `gh alias set pv 'pr view'`, is
  // written as before.
  {
    id: 'gh-alias-write',
    program: 'gh',
    argPrefix: ['alias', 'set'],
    action: 'deny',
    when: (command) => ghAliasWrite(command) !== null,
    reason:
      'gh alias set may not write an alias that runs a command the gate refuses or holds to a token, or one it cannot read — from standard' +
      ' input, filled in by the shell, or starting with an alias or an extension: the gate reads the alias when it runs, but it outlives the' +
      ' session, and the person’s own gh, where no gate stands, would run it as it says. Run the command itself, and leave such an alias to' +
      ' the person.',
    detail: (command) => {
      const write = ghAliasWrite(command);
      return write ? `it would set gh ${write.name} to ${write.expansion}` : null;
    },
  },
  // gh alias import sets every alias of a file, or of standard input, which
  // the gate does not read.
  {
    id: 'gh-alias-import',
    program: 'gh',
    argPrefix: ['alias', 'import'],
    action: 'deny',
    reason:
      'gh alias import sets the aliases of a file or of standard input, which the gate does not read, and an alias outlives the session. Set' +
      ' each with gh alias set, which the gate reads.',
  },
];

/**
 * Whether one parsed command matches one rule. A rule whose program is `*`
 * stands for any: what it refuses is not a program's.
 *
 * @param {Rule} rule
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {boolean}
 */
export function matchesRule(rule, command) {
  if (rule.program !== '*' && command.program !== rule.program) return false;
  if (!rule.argPrefix.every((value, index) => command.args[index] === value)) return false;
  return rule.when ? rule.when(command) : true;
}

/**
 * Every rule the commands trip: for each, the first rule it matches, in the
 * order they would run.
 *
 * Rules are examined in the order they are declared — so a --force push is
 * caught by the unconditional refusal before it reaches the gate, which is
 * what the ordering in RULES is for.
 *
 * Rule evaluation lives here rather than in dispatch.js so it can be tested
 * without a gate, a state directory, or a hook payload. What dispatch adds is
 * the consent token, not the decision about which rule applies. The commands
 * are what lib/hooks/resolve.js read: what will run, aliases expanded and a
 * push's configuration attached.
 *
 * @param {import('./resolve.js').ResolvedCommand[]} commands
 * @returns {Array<{rule: Rule, command: import('./resolve.js').ResolvedCommand}>}
 */
export function judge(commands) {
  const hits = [];
  for (const command of commands) {
    const rule = RULES.find((candidate) => matchesRule(candidate, command));
    if (rule) hits.push({ rule, command });
  }
  return hits;
}

/**
 * Every rule any command in the line trips, read as written: no alias
 * expanded, no configuration read. The gate itself judges what resolve.js
 * read (dispatch.js); this is the rules alone.
 *
 * `select` stops at the first hit, and that was enough while the first hit was
 * the whole answer. It is not once a gated hit can be allowed: in
 * `git push && gh issue comment 1 -b x` the push is found first, and a valid
 * token — or a push outside podman-desktop — let the comment run with it,
 * though the comment is denied in podman-desktop.
 *
 * @param {string} commandLine
 * @returns {Array<{rule: Rule, command: import('./command-parse.js').ParsedCommand}>}
 */
export function selectAll(commandLine) {
  return judge(parse(commandLine));
}

/**
 * First rule that any command in the line trips, read as written.
 *
 * @param {string} commandLine
 * @returns {{rule: Rule, command: import('./command-parse.js').ParsedCommand}|null}
 */
export function select(commandLine) {
  return selectAll(commandLine)[0] ?? null;
}
