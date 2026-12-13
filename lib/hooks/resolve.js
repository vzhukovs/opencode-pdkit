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

// A command line read as git and gh will run it, with the configuration they
// run with: each git command's aliases expanded, each push given what its
// configuration sends it with, both read where the command runs, and each
// command git runs from the command's options and settings read as a line of
// its own; each gh command found as gh finds it, past the options in front of
// its subcommand, and its aliases expanded. The rules in rules.js then judge
// what will run, by the rules they apply to what is written, and dispatch.js
// checks a push's token against the branch it lands on.
//
// The gate matched the command as written, and an alias was a command no rule
// matched: `git -c alias.p=push p`, an alias in a configuration file or in
// GIT_CONFIG_* on the line, a `!` alias running `git push --force` in a shell;
// `gh p` with a gh alias of `pr create`, one under a group, a shell alias of
// gh. The repository's configuration could turn a plain push, answered by a
// token, into a forced or mirror one. And git runs commands of its own, which
// no rule was about: `git rebase --exec "git push --force …"`, a pager or an
// editor given with -c or in front of the command (git-runners.js).
//
// Reading costs nothing for a builtin other than push — git runs one before it
// looks for an alias — and one `git config` otherwise, shared by every command
// of the line that reads the same place the same way; a push reads where HEAD
// is as well. What git runs from the line is read from the line, at no
// process. For gh the same: nothing for a command gh ships, one `gh alias
// list` for any other, and for one a later gh added under a group, which an
// older gh runs as an alias of its name, per line. That is the bargain:
// refusing every subcommand that is not a builtin would refuse `git st` and
// `gh co`.
//
// FAILING CLOSED. Where the gate needs the configuration and cannot read it —
// git or gh cannot, the shell fills in a value in front of the command or the
// subcommand itself, the line changes directory to a place it cannot name or a
// wrapper runs the command in another one, an alias chain does not end — the
// command is marked `unread`, and rules.js refuses it: a push, a subcommand
// that could be an alias of one, a gh command that may be an alias. So is an
// extension of gh, a program the gate cannot read, and a git command given a
// setting that may name a command, whose value is out of sight. What the
// shell fills in is the parser's mark, the same everywhere. This module never
// throws; what it cannot do is a mark.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';

import { MAX_DEPTH, aliasOf, expandPlain, isBuiltin, shellCommand, withArguments } from './aliases.js';
import { environmentSettings, leadingOptions, parse } from './command-parse.js';
import { addedIn, aliasFor, canonical, commandPath, expandPlain as expandGhAlias } from './gh-aliases.js';
import { decidesConfiguration as decidesGhConfiguration, readAliases, runsWith as ghRunsWith } from './gh-config.js';
import { decidesConfiguration, readConfig, readRepository, runsWith } from './git-config.js';
import { gitRuns, pushRuns } from './git-runners.js';
import { pushFacts } from './push-config.js';

/** Programs that move the shell, so a later command runs somewhere else. */
const MOVES = ['cd', 'pushd', 'popd'];

/** How many directories a line may move through before the gate stops following. */
const MAX_DIRECTORIES = 8;

/** Where a command git runs in each submodule runs, for the line that says so. */
const SUBMODULES = 'each submodule';

/**
 * One command git runs that a command went through: what gave it, the line
 * it is, and how git runs it.
 *
 * @typedef {{runner: string, value: string, how: string}} Ran
 */

/**
 * A command as resolve() returns it: as parsed, and with what was read for it.
 * `hooksPath` is core.hooksPath as the line sets it for the command.
 *
 * @typedef {import('./command-parse.js').ParsedCommand & {
 *   via?: Array<import('./aliases.js').Via | Ran>,
 *   push?: import('./push-config.js').PushFacts,
 *   hooksPath?: string,
 *   unread?: string,
 * }} ResolvedCommand
 */

/**
 * What a line's commands share while they are read.
 *
 * `dirs` are where its commands may run: where it starts, and each directory
 * it moves to. `lost` says why a command after a move runs where the gate
 * cannot name. `changed` are variables the line sets for the commands after
 * it, and `settings` the same with the values the line writes. `outer` is
 * what the commands of a `!` alias, or of a line git runs, take from the git
 * that runs them.
 *
 * @typedef {object} Context
 * @property {string[]} dirs
 * @property {string|null} lost
 * @property {string[]} changed
 * @property {Array<{name: string, value: string|null, filled: boolean}>} settings
 * @property {{raw: string, wrappers: string[], assignments: string[], filledAssignments: boolean[], supplied: string|null, globals: string[], filledGlobals?: boolean[], via: Array<import('./aliases.js').Via | Ran>, chdir?: string|null}|null} outer
 */

/**
 * @typedef {object} Options
 * @property {string} cwd                                 where the line runs
 * @property {Record<string, string|undefined>} [env]     the environment reads start from; this process's when not given
 * @property {Function} [exec]                            lib/git.js's runner seam
 * @property {Function} [ghExec]                          lib/gh.js's runner seam
 */

/**
 * The commands a line runs, with their aliases expanded, their pushes read,
 * and the commands git runs from them. Never rejects.
 *
 * @param {string} commandLine
 * @param {Options} options
 * @returns {Promise<ResolvedCommand[]>}
 */
export async function resolve(commandLine, options) {
  /** @type {Map<string, Promise<any>>} */
  const reads = new Map();
  const context = { dirs: [options.cwd], lost: null, changed: [], settings: [], outer: null };
  try {
    return await resolveLine(commandLine, context, 0, { ...options, reads, ran: new Set() });
  } catch (error) {
    return parse(commandLine).map((command) =>
      needsConfiguration(command) || ghNeedsReading(command) || gitRuns(command).runs.length > 0
        ? { ...command, unread: `the gate could not read what this command runs with (${error.message})` }
        : command,
    );
  }
}

/**
 * The words after `gh`, as gh reads them, options in front first, and which
 * of them the shell fills in.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {{words: string[], filled: boolean[]}}
 */
function ghWords(command) {
  const globals = command.globals ?? [];
  return {
    words: [...globals, ...command.args],
    filled: [...(command.filled?.globals ?? globals.map(() => false)), ...(command.filled?.args ?? command.args.map(() => false))],
  };
}

/**
 * Whether the gate reads gh's configuration, or refuses unread, to know what a
 * gh command runs: one gh does not ship, one whose name the shell fills in,
 * and one a later gh added under a group.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {boolean}
 */
function ghNeedsReading(command) {
  if (command.program !== 'gh') return false;
  const { words, filled } = ghWords(command);
  const { path, stop } = commandPath(words, filled);
  return stop === 'unknown' || stop === 'filled' || laterUnderGroup(path.map((index) => words[index])) !== -1;
}

/**
 * Where, among the words that name a command gh ships, the first one a later
 * gh added stands when it stands under a group: an older gh runs an alias of
 * that name there, where one is set. -1 for none, and for one at the top,
 * which rules.js refuses whatever runs for it.
 *
 * @param {string[]} named
 * @returns {number}
 */
function laterUnderGroup(named) {
  const at = named.findIndex((_, index) => addedIn(named.slice(0, index + 1)) !== null);
  return at > 0 ? at : -1;
}

/**
 * The text each alias of the line expanded to, and each command git runs from
 * it, as a command line: what the line runs that is not written in it, for
 * scope.js to read with the line — an alias that pushes to podman-desktop, or
 * an --exec that moves there first, names it here. A `!` alias is its shell
 * command; a plain one runs git.
 *
 * @param {ResolvedCommand[]} commands
 * @returns {string[]}
 */
export function expansions(commands) {
  const text = (step) => ('runner' in step ? step.value : step.shell ? step.value.slice(1) : `${step.program ?? 'git'} ${step.value}`);
  return [...new Set(commands.flatMap((command) => (command.via ?? []).map(text)))];
}

/**
 * The URLs the line's pushes may be sent to, each with the setting that sends
 * it there: for scope.js, which a fetch URL elsewhere does not tell where a
 * push goes — remote.<r>.pushurl, url.<base>.pushInsteadOf and insteadOf
 * decide it (push-config.js).
 *
 * @param {ResolvedCommand[]} commands
 * @returns {Array<{url: string, from: string}>}
 */
export function pushedTo(commands) {
  return commands.flatMap((command) => (command.push?.urls ?? []).map(({ url, from }) => ({ url, from })));
}

/**
 * Whether git reads its configuration to know what this command runs: a push,
 * and a subcommand that is not a builtin, which may be an alias.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {boolean}
 */
function needsConfiguration(command) {
  if (command.program !== 'git') return false;
  const subcommand = command.args[0];
  return subcommand !== undefined && (subcommand === 'push' || !isBuiltin(subcommand));
}

/**
 * @typedef {Options & {reads: Map<string, Promise<any>>, ran: Set<string>}} Reading
 */

/**
 * @param {string} line
 * @param {Context} context
 * @param {number} depth
 * @param {Reading} options
 * @param {boolean} [taint]  the line is the text of a word the shell filled in
 * @returns {Promise<ResolvedCommand[]>}
 */
async function resolveLine(line, context, depth, options, taint = false) {
  const commands = parse(line, 0, { taint });
  const moved = directories(commands, context.dirs, options.env ?? process.env);
  const settings = environmentSettings(line, 0, taint);
  const here = {
    ...context,
    dirs: moved.dirs,
    lost: context.lost ?? moved.lost,
    changed: [...new Set([...context.changed, ...settings.map((setting) => setting.name)])],
    settings: [...context.settings, ...settings],
  };

  /** @type {ResolvedCommand[]} */
  const resolved = [];
  for (const command of commands) {
    resolved.push(...(await resolveCommand(inherit(command, context.outer), here, depth, options)));
  }
  return resolved;
}

/**
 * A command of a `!` alias, or of a line git runs, as the shell git starts
 * runs it: in the environment of the git that ran it, which carries that
 * git's `-c` and where it runs — in a submodule, elsewhere — and on its
 * behalf, as typed. What the shell fills in stays marked.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @param {Context['outer']} outer
 * @returns {ResolvedCommand}
 */
function inherit(command, outer) {
  if (!outer) return command;
  const git = command.program === 'git';
  const filled = command.filled ?? { program: false, globals: command.globals.map(() => false), args: command.args.map(() => false), assignments: [], supplied: null };
  return {
    ...command,
    raw: outer.raw,
    wrappers: [...outer.wrappers, ...command.wrappers],
    assignments: [...outer.assignments, ...command.assignments],
    globals: git ? [...outer.globals, ...command.globals] : command.globals,
    filled: {
      ...filled,
      globals: git ? [...(outer.filledGlobals ?? outer.globals.map(() => false)), ...filled.globals] : filled.globals,
      assignments: [...outer.filledAssignments, ...filled.assignments],
      supplied: filled.supplied ?? outer.supplied,
    },
    via: [...outer.via],
    ...(outer.chdir !== undefined && command.chdir === undefined ? { chdir: outer.chdir } : {}),
  };
}

/**
 * A command as git and gh run it, and after it what git runs from its
 * options, the settings the line gives it and the variables in front of it
 * (git-runners.js), each read as a line of its own — once a line: a command
 * git runs is handed the `-c` that gave it, and a pager that is git would
 * read itself again.
 *
 * @param {ResolvedCommand} command
 * @param {Context} context
 * @param {number} depth
 * @param {Reading} options
 * @returns {Promise<ResolvedCommand[]>}
 */
async function resolveCommand(command, context, depth, options) {
  if (command.program === 'gh') return resolveGh(command, context, depth, options);
  if (command.program !== 'git') return [command];

  const { runs, unread, hooksPath } = gitRuns(command, context.settings);
  if (unread) return [{ ...command, unread }];
  const marked = hooksPath === null ? command : { ...command, hooksPath };
  const fresh = unreadRuns(runs, options);
  if (fresh.length > 0 && depth >= MAX_DEPTH) return [{ ...marked, unread: tooDeep }];

  const resolved = await resolveGit(marked, context, depth, options);
  for (const run of fresh) resolved.push(...(await resolveRun(marked, run, context, depth, options)));
  return resolved;
}

/** Why a command whose commands git runs are nested past the bound is unread. */
const tooDeep = `git runs commands from this one nested more than ${MAX_DEPTH} deep, and the gate stops reading there`;

/**
 * The runs not yet read on this line, each marked as read.
 *
 * @param {import('./git-runners.js').Run[]} runs
 * @param {Reading} options
 * @returns {import('./git-runners.js').Run[]}
 */
function unreadRuns(runs, options) {
  return runs.filter((run) => {
    const key = JSON.stringify([run.label, run.text, Boolean(run.elsewhere)]);
    if (options.ran.has(key)) return false;
    options.ran.add(key);
    return true;
  });
}

/**
 * The commands of a line git runs, read as the shell git starts runs them:
 * with what they take from the git that runs them (inherit), its -c and
 * where it runs among them, in each submodule for one git runs there.
 *
 * @param {ResolvedCommand} command
 * @param {import('./git-runners.js').Run} run
 * @param {Context} context
 * @param {number} depth
 * @param {Reading} options
 * @returns {Promise<ResolvedCommand[]>}
 */
function resolveRun(command, run, context, depth, options) {
  const runs = runsWith(command);
  /** @type {Context['outer']} */
  const outer = {
    raw: command.raw,
    wrappers: [...(command.wrappers ?? []), run.label],
    assignments: command.assignments ?? [],
    filledAssignments: command.filled?.assignments ?? [],
    supplied: null,
    globals: runs.globals,
    filledGlobals: runs.filledGlobals,
    via: [...(command.via ?? []), { runner: run.label, value: run.text, how: run.how }],
    ...(run.elsewhere ? { chdir: SUBMODULES } : command.chdir !== undefined ? { chdir: command.chdir } : {}),
  };
  return resolveLine(run.text, { ...context, outer }, depth + 1, options, run.taint);
}

/**
 * A git command as git runs it: an alias expanded, a push read with the
 * configuration it is sent with.
 *
 * @param {ResolvedCommand} command
 * @param {Context} context
 * @param {number} depth
 * @param {Reading} options
 * @returns {Promise<ResolvedCommand[]>}
 */
async function resolveGit(command, context, depth, options) {
  if (!needsConfiguration(command)) return [command];
  const subcommand = command.args[0];
  const unread = (reason) => [{ ...command, unread: reason }];

  if (command.filled?.args?.[0]) {
    return unread(`the subcommand ${subcommand} is one the shell fills in when the command runs, so the gate cannot tell whether it is a push`);
  }
  if (depth >= MAX_DEPTH) return unread(`this command goes through more than ${MAX_DEPTH} aliases, and the gate stops reading there`);
  if (context.lost) return unread(context.lost);
  if (command.chdir !== undefined) {
    return unread(
      `${command.wrappers.join(' ')} runs it in ${command.chdir === null ? 'a directory the shell fills in' : `another directory (${command.chdir})`}, where the gate does not read the configuration git reads; run it from there, written out`,
    );
  }

  const runs = runsWith(command);
  if (runs.unseen) return unread(runs.unseen);
  const changed = context.changed.filter((name) => decidesConfiguration(name) || runs.fromEnvironment.has(name));
  if (changed.length > 0) {
    return unread(
      `the line sets ${changed.join(', ')} for the commands after it, and the gate reads a command's configuration with what is written in front of it; write it there, or run the command on its own`,
    );
  }

  // A push reads where HEAD is beside the configuration, at the same time.
  const isPush = subcommand === 'push';
  const places = [];
  for (const cwd of context.dirs) {
    const place = { cwd, globals: runs.globals, env: runs.env };
    const how = { base: options.env, exec: options.exec };
    const [config, repository] = await Promise.all([
      once(options, 'config', place, () => readConfig(place, how)),
      isPush ? once(options, 'repository', place, () => readRepository(place, how)) : null,
    ]);
    if (!config.ok) return unread(config.error);
    places.push({ cwd, entries: config.entries, repository });
  }

  if (isPush) {
    const readings = places.map((place) => pushFacts(command, place.entries, { branch: place.repository.branch, files: place.repository.files }));
    // What decides the push, read in each place the line may run it from. The
    // branch HEAD is on is not compared for itself: a worktree's differs, and
    // a push that names its branch is the same push from either.
    const decides = ({ settings, targets, every, followTags, legacy, unread: why }) => JSON.stringify({ settings, targets, every, followTags, legacy, why });
    const lands = (facts) => facts.every ?? facts.targets?.join(', ') ?? 'no branch';
    if (new Set(readings.map(decides)).size > 1) {
      return unread(
        new Set(readings.map(lands)).size > 1
          ? `the line changes directory, and a push that names no refspec lands on ${readings.map((facts, index) => `${lands(facts)} from ${places[index].cwd}`).join(' and on ')}; name the branch: git push <remote> <branch>`
          : `the line changes directory, and the configuration a push is sent with differs between ${places.map((place) => place.cwd).join(' and ')}; run it where it runs`,
      );
    }
    // Where the push is sent is not compared: it decides only whether the gate
    // stands aside (scope.js), and the URLs of every place are kept for that.
    const urls = [...new Map(readings.flatMap((reading) => reading.urls).map((destination) => [JSON.stringify(destination), destination])).values()];
    const facts = { ...readings[0], urls };
    const pushed = { ...command, push: facts, ...(facts.unread ? { unread: facts.unread } : {}) };

    // What the push runs from that configuration — the ssh command, the
    // credential helpers, a remote's receive-pack — read with it, in every
    // place, at no process more, and judged as what git runs.
    const fresh = unreadRuns(pushRuns(places.flatMap((place) => place.entries), urls), options);
    if (fresh.length > 0 && depth >= MAX_DEPTH) return [{ ...pushed, unread: tooDeep }];
    const resolved = [pushed];
    for (const run of fresh) resolved.push(...(await resolveRun(command, run, context, depth, options)));
    return resolved;
  }

  const values = [...new Set(places.map((place) => aliasOf(place.entries, subcommand)))];
  if (values.length > 1) {
    return unread(
      `the line changes directory, and git ${subcommand} is ${values.map((value) => value ?? 'no alias').join(' in one directory and ')} in another; run it where it runs`,
    );
  }
  const [value] = values;
  if (value === null) return [command];

  if (value.startsWith('!')) {
    const { text, readsArguments } = shellCommand(value.slice(1), command.args.slice(1), command.filled?.args?.slice(1));
    const step = { alias: subcommand, value, shell: true, readsArguments };
    const outer = {
      raw: command.raw,
      wrappers: command.wrappers ?? [],
      assignments: command.assignments ?? [],
      filledAssignments: command.filled?.assignments ?? [],
      supplied: command.filled?.supplied ?? null,
      globals: runs.globals,
      filledGlobals: runs.filledGlobals,
      via: [...(command.via ?? []), step],
    };
    return resolveLine(text, { ...context, outer }, depth + 1, options);
  }

  const expanded = expandPlain(command, subcommand, value);
  return expanded ? resolveCommand(expanded, context, depth + 1, options) : [command];
}

/**
 * A gh command as gh runs it (gh-aliases.js): one gh ships as written, with
 * the options in front of its subcommand read past; an alias, at the top or
 * under a group, as what it runs; at the top, a name that is neither, an
 * extension — a program the gate cannot read — or nothing gh runs. The
 * aliases are read only for a word gh does not ship, through gh itself, with
 * the variables in front of the command (gh-config.js), once per line.
 *
 * A word a later gh added under a group is read for an alias too: a gh before
 * it runs the alias, and the gate does not ask gh its version. One a later gh
 * added at the top a rule refuses (rules.js), whatever runs for it.
 *
 * @param {ResolvedCommand} command
 * @param {Context} context
 * @param {number} depth
 * @param {Reading} options
 * @returns {Promise<ResolvedCommand[]>}
 */
async function resolveGh(command, context, depth, options) {
  const unread = (reason) => [{ ...command, unread: reason }];
  const { words, filled } = ghWords(command);
  const found = commandPath(words, filled);
  const named = found.path.map((index) => words[index]);

  if (found.stop === 'filled') {
    return unread(`the shell fills in which gh command runs (${words[/** @type {number} */ (found.next)]}) when the command runs, so the gate cannot tell what it does`);
  }
  if (found.stop !== 'unknown') {
    if (canonical(named)?.join(' ') === 'extension exec') return unread(`gh ${named.join(' ')} runs an extension, a program the gate cannot read`);
    const later = laterUnderGroup(named);
    if (later !== -1) {
      const name = named.slice(0, later + 1);
      const read = await aliasesOf(command, name, context, options);
      if ('unread' in read) return unread(read.unread);
      if (read.values.length > 0) {
        return unread(
          `gh ${name.join(' ')} is a command gh ships from ${addedIn(name)} on, and gh's configuration sets an alias of that name (${read.values.join(', ')}), which a gh before it runs instead: the gate cannot tell which of the two this gh runs`,
        );
      }
    }
    return [ghInOrder(command, found.path)];
  }
  if (depth >= MAX_DEPTH) return unread(`this command goes through more than ${MAX_DEPTH} aliases, and the gate stops reading there`);

  const name = [...named, words[/** @type {number} */ (found.next)]];
  const read = await aliasesOf(command, name, context, options);
  if ('unread' in read) return unread(read.unread);
  const { values } = read;
  if (values.length > 1) return unread(`gh's configuration sets gh ${name.join(' ')} twice, to ${values.join(' and to ')}, and the gate cannot tell which gh runs`);
  if (values.length === 0) {
    // Under a group gh runs no extension: it says it knows no such command,
    // or a later gh runs one of its own.
    if (named.length > 0) return [command];
    return unread(
      `gh ${name[0]} is not a command gh ships, nor an alias in gh's configuration: gh runs the extension gh-${name[0]} for it, a program the gate cannot read, or nothing`,
    );
  }

  const [value] = values;
  const taken = new Set([...found.path, found.next]);
  const args = words.filter((_, index) => !taken.has(index));
  const argsFilled = filled.filter((_, index) => !taken.has(index));
  const step = { alias: name.join(' '), value, shell: false, readsArguments: false, program: 'gh' };

  if (value.startsWith('!')) {
    // gh runs `sh -c <body> -- <arguments>`, in its own environment.
    const { text, readsArguments } = withArguments(value.slice(1), args, argsFilled);
    const outer = {
      raw: command.raw,
      wrappers: command.wrappers ?? [],
      assignments: command.assignments ?? [],
      filledAssignments: command.filled?.assignments ?? [],
      supplied: command.filled?.supplied ?? null,
      globals: context.outer?.globals ?? [],
      via: [...(command.via ?? []), { ...step, shell: true, readsArguments }],
    };
    return resolveLine(text, { ...context, outer }, depth + 1, options);
  }

  const expanded = expandGhAlias(value, args, argsFilled);
  // An alias gh cannot expand runs nothing.
  if (expanded === null) return [command];
  const { globals, args: rest } = leadingOptions('gh', expanded.args);
  return resolveGh(
    {
      ...command,
      globals,
      args: rest,
      filled: {
        program: false,
        assignments: command.filled?.assignments ?? [],
        supplied: command.filled?.supplied ?? null,
        globals: expanded.filled.slice(0, globals.length),
        args: expanded.filled.slice(globals.length),
      },
      via: [...(command.via ?? []), step],
    },
    context,
    depth + 1,
    options,
  );
}

/**
 * Every value gh's configuration sets for an alias of `name`, read by gh with
 * the configuration the command runs with, once per line — or why the gate
 * cannot read them: the shell fills in what decides that configuration, or
 * the line sets it for the commands after it, or gh could not read it.
 *
 * @param {ResolvedCommand} command
 * @param {string[]} name
 * @param {Context} context
 * @param {Reading} options
 * @returns {Promise<{values: string[]}|{unread: string}>}
 */
async function aliasesOf(command, name, context, options) {
  const runs = ghRunsWith(command);
  if (runs.unseen) return { unread: runs.unseen };
  const changed = context.changed.filter(decidesGhConfiguration);
  if (changed.length > 0) {
    return {
      unread: `the line sets ${changed.join(', ')} for the commands after it, and the gate reads gh's aliases with what is written in front of a command; write it there, or run the command on its own`,
    };
  }
  const read = await once(options, 'gh-aliases', { cwd: '', globals: [], env: runs.env }, () => readAliases(runs.env, { base: options.env, exec: options.ghExec }));
  if (!read.ok) return { unread: read.error };
  return { values: [...new Set(aliasFor(read.aliases, name))] };
}

/**
 * A gh command gh ships with the words that name it first, and the options
 * that stood between them after: gh takes an option anywhere past the
 * command, and every rule reads the command from the first words.
 *
 * @param {ResolvedCommand} command
 * @param {number[]} path  indices of those words among the globals and the arguments
 * @returns {ResolvedCommand}
 */
function ghInOrder(command, path) {
  const before = (command.globals ?? []).length;
  const named = path.map((index) => index - before);
  if (named.some((index) => index < 0) || named.every((index, at) => index === at)) return command;
  const order = [...named, ...command.args.map((_, index) => index).filter((index) => !named.includes(index))];
  return {
    ...command,
    args: order.map((index) => command.args[index]),
    ...(command.filled ? { filled: { ...command.filled, args: order.map((index) => Boolean(command.filled?.args?.[index])) } } : {}),
  };
}

/**
 * A read, once per line for each place and kind: every command of the line
 * that reads the same place the same way shares it.
 *
 * @template T
 * @param {{reads: Map<string, Promise<any>>}} options
 * @param {string} kind
 * @param {{cwd: string, globals: string[], env: Record<string, string>}} place
 * @param {() => Promise<T>} read
 * @returns {Promise<T>}
 */
function once(options, kind, place, read) {
  const key = JSON.stringify([kind, place.cwd, place.globals, place.env]);
  if (!options.reads.has(key)) options.reads.set(key, read());
  return options.reads.get(key);
}

/**
 * Where the commands of a line may run: where it starts, and each directory a
 * `cd` or `pushd` of it names, resolved from each of those — the gate does not
 * follow the order the shell runs them in, so a command is read in all of
 * them. A move to a place the gate cannot name — a variable, a substitution,
 * `-`, `~user`, `popd`, a stack position — loses the commands after it.
 *
 * So does a move to a directory that does not exist from any of them: the
 * line makes it, and what git reads there is what the line wrote —
 * `git clone -c alias.p=push <url> r && cd r && git p`. One that exists from
 * some of them is where the shell went; the others are left out.
 *
 * @param {import('./command-parse.js').ParsedCommand[]} commands
 * @param {string[]} dirs
 * @param {Record<string, string|undefined>} env
 * @returns {{dirs: string[], lost: string|null}}
 */
function directories(commands, dirs, env) {
  let candidates = [...dirs];
  for (const move of commands.filter((command) => MOVES.includes(command.program))) {
    const target = destination(move, env);
    if (target === null) {
      return {
        dirs: candidates,
        lost: `the line changes directory (${move.raw}) to a place the gate cannot name, so it cannot read the configuration git reads there`,
      };
    }
    const reached = candidates.map((dir) => resolvePath(dir, target)).filter((dir) => existsSync(dir));
    if (reached.length === 0) {
      return {
        dirs: candidates,
        lost: `the line changes directory (${move.raw}) to a directory that does not exist yet, so the gate cannot read the configuration git will read there`,
      };
    }
    candidates = [...new Set([...candidates, ...reached])];
    if (candidates.length > MAX_DIRECTORIES) {
      return { dirs: candidates, lost: `the line changes directory more often than the gate follows (${MAX_DIRECTORIES} places)` };
    }
  }
  return { dirs: candidates, lost: null };
}

/**
 * The directory a `cd` or `pushd` names, or null when it names none the gate
 * can read: the shell fills it in, it is a place on the directory stack, or
 * another user's home.
 *
 * @param {import('./command-parse.js').ParsedCommand} move
 * @param {Record<string, string|undefined>} env
 * @returns {string|null}
 */
function destination(move, env) {
  if (move.program === 'popd' || move.filled?.args?.some(Boolean)) return null;
  const home = env.HOME ?? homedir();
  const [word] = move.args.filter((arg) => arg === '-' || !arg.startsWith('-'));

  if (word === undefined || word === '~') return home;
  if (word === '-' || /^[+-]\d+$/.test(word)) return null;
  if (word.startsWith('~/')) return join(home, word.slice(2));
  if (word.startsWith('~')) return null;
  return word;
}
