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

// What more than one command handler needs: exit codes, `--json` output and
// the version of the read model, the repository a command works on and where
// its checkout stands, the refusal that holds a command to its issue's tree.
//
// Imported by lib/cli.js and by the handlers under lib/commands/, and imports
// neither: a helper that reached back into the dispatcher would make every
// command module load the whole of it.

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { get, load, resolveHome } from '../config.js';
import * as ids from '../ids.js';
import * as pr from '../pr.js';
import { currentBranch, resolveRepoRoot, revision } from '../repo.js';
import { printable } from '../reveal.js';
import * as worktree from '../worktree.js';

export { pullRequestBase, openPullRequest } from '../publishing.js';

/** lib/, which hook handlers are loaded from. This file is one level below it. */
export const LIB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PLUGIN_ROOT = join(LIB_DIR, '..');

/** Read the plugin version from package.json. */
export async function readVersion() {
  const raw = await readFile(join(PLUGIN_ROOT, 'package.json'), 'utf8');
  return JSON.parse(raw).version;
}

/**
 * Exit codes. BLOCK is the one the hook protocol cares about: a hook that
 * exits 2 stops the tool call and feeds stderr back to the model.
 */
export const EXIT = {
  OK: 0,
  ERROR: 1,
  BLOCK: 2,
};

/**
 * @param {unknown} value
 */
export function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/**
 * The version of the read model: the `--json` of `pdkit state <issue>` and
 * `pdkit next <issue>`, which a program that only reads pdkit — a board over
 * many issues — parses with no skill beside it to change along with it. No
 * other `--json` carries a version or makes this promise.
 *
 * Within one version fields are only added. Removing one, renaming one, or
 * changing its type or what it means raises the number, and section 3 of the
 * specification, which lists the fields, says what the new version holds.
 *
 * It is the version of what those two commands print, not of anything on
 * disk: state.json carries none. So it is not lib/state.js's, which owns that
 * file, and where the number would read as the file's own. A change to the
 * record that changes a field section 3 lists is a change to the read model
 * all the same, held to the rule above.
 *
 * Here, beside printJson, because two command handlers print it and nothing
 * else does. A version number is not domain logic, and a module of its own
 * would hold a constant and the line that prints it.
 */
export const READ_MODEL_SCHEMA = 1;

/**
 * Print a document of the read model, `schema` first, where a reader looks
 * for the version.
 *
 * The version is this file's whatever the document holds: `state --json`
 * passes the record through as it was read, and a `schema` in it would not be
 * the version of this contract.
 *
 * @param {Record<string, unknown>} document
 */
export function printReadModel(document) {
  const { schema: _notOurs, ...fields } = document;
  printJson({ schema: READ_MODEL_SCHEMA, ...fields });
}

/**
 * `--issue` as a number, NaN when it is missing or is not one.
 *
 * Only the parse, not the check: each command words its own refusal, and which
 * check comes first is part of what it prints.
 *
 * @param {Record<string, any>} flags
 * @returns {number}
 */
export function issueFlag(flags) {
  return Number.parseInt(String(flags.issue), 10);
}

/**
 * Resolve the repository every repo-aware command works on.
 *
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<{root: string|null, remotes: Record<string, string>, matches: boolean, problems: string[], config: import('../config.js').Config}>}
 */
export async function repoContext(flags) {
  const cwd = typeof flags.repo === 'string' ? flags.repo : undefined;
  const config = await load({ repoRoot: cwd });
  return { ...(await resolveRepoRoot({ cwd, config })), config };
}

/**
 * Where a checkout stands: the commit HEAD resolves to, that commit's tree,
 * and the branch, each null where git does not say. What the validation
 * commands record a step, a run and a finish against, read here rather than
 * taken as a flag: a value somebody could type is one somebody could type
 * instead of measuring.
 *
 * @param {string} root
 * @returns {Promise<{head: string|null, tree: string|null, branch: string|null}>}
 */
export async function standingIn(root) {
  return {
    head: await revision('HEAD', { cwd: root }),
    tree: await revision('HEAD^{tree}', { cwd: root }),
    branch: await currentBranch({ cwd: root }),
  };
}

/**
 * One word of a shell command, quoted only when it has to be.
 *
 * @param {string} word
 * @returns {string}
 */
export function shellWord(word) {
  return /^[\w./:@%+=,-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * The command a person typed, rebuilt so a refusal can hand it back.
 *
 * `--repo` is dropped: the refusal names the tree with `cd`, and a `--repo`
 * still pointing at the wrong tree would undo it.
 *
 * @param {string[]} words   the command and its positional arguments
 * @param {Record<string, string|boolean|Array<string|boolean>>} flags
 * @returns {string}
 */
export function commandLine(words, flags) {
  const parts = ['pdkit', ...words.map((word) => shellWord(String(word)))];
  for (const [name, value] of Object.entries(flags)) {
    if (name === 'repo') continue;
    for (const one of [value].flat()) parts.push(one === true ? `--${name}` : `--${name} ${shellWord(String(one))}`);
  }
  return parts.join(' ');
}

/**
 * Hold a command to the tree of the issue it was asked about.
 *
 * It refuses rather than moving to the right tree, and that is the choice, not
 * a stopgap. Running somewhere other than where the person is standing means
 * the report describes one tree while their editor, their `git status` and
 * their next commit are in another — the same split that once let a whole
 * cycle run unnoticed on another issue's tree, just pointed the other way. A
 * refusal costs one paste, and only because it names the paste: the exact
 * command, prefixed with the `cd` that makes it right. A refusal that says
 * "wrong tree" and stops is one more dead end.
 *
 * It runs before anything expensive, which is what makes it a precondition and
 * not a finding: seconds to say no, rather than minutes of tests on somebody
 * else's code followed by a line at the bottom of the report.
 *
 * `unclaimed` goes through. Nothing names the issue anywhere and the tree names
 * no issue either — the start of the work, an investigation on `main`. That is
 * not a mix-up, and whatever is wrong with it the checks still say.
 *
 * @param {{issue: number, repo: {root: string, config: object}, command: string, words: string[], flags: Record<string, any>, json?: object, alternative?: (home: {source: string, path: string|null, branch: string|null}) => string|null}} input
 * @returns {Promise<{ok: boolean, tree: Awaited<ReturnType<typeof worktree.forIssue>>}>}
 */
export async function requireIssueTree(input) {
  const recorded = await pr.openBranches(input.issue, { home: resolveHome({ repoRoot: input.repo.root }) });
  const tree = await worktree.forIssue({ issue: input.issue, cwd: input.repo.root, recorded });
  if (tree.verdict !== 'foreign') return { ok: true, tree };

  const issue = input.issue;
  const typed = commandLine(input.words, input.flags);
  // `repo.path` in the config outranks the cwd in resolveRepoRoot, so a `cd`
  // alone would land back here. Said explicitly rather than left to fail.
  const pinned = typeof get(input.repo.config, 'repo.path') === 'string' && get(input.repo.config, 'repo.path') !== '';
  const at = (path) => `cd ${shellWord(path)} && ${typed}${pinned ? ` --repo ${shellWord(path)}` : ''}`;

  const describe = (side) => `${side.path ?? '(no tree)'} on ${side.branch ?? 'a detached HEAD'}`;
  const lines = [`this tree is not DESKTOP-${issue}'s, so nothing was run.`, `  here    ${describe(tree.here)}${tree.here.issue === null ? '' : ` — issue ${tree.here.issue}`}`];

  /** @type {string[]} */
  const commands = [];
  const home = tree.home;

  if (home?.source === 'worktree') {
    lines.push(`  ${issue}   ${describe(home)} — its registered worktree`);
    commands.push(at(/** @type {string} */ (home.path)));
  } else if (home?.source === 'checkout') {
    // The main checkout is the template worktrees are made from, so the branch
    // moves out of it into a tree of its own; git will not check one branch out
    // in two trees, hence the switch first.
    lines.push(`  ${issue}   ${describe(home)} — the main checkout, which stays on the base branch`);
    const root = await worktree.rootFor({ repoRoot: tree.here.path, config: input.repo.config });
    const base = String(get(input.repo.config, 'repo.base_branch') ?? 'main');
    commands.push(
      `git -C ${shellWord(String(home.path))} switch ${shellWord(base)} && pdkit worktree create --issue ${issue} --branch ${shellWord(String(home.branch))} && ${at(join(root, `DESKTOP-${issue}`))}`,
    );
  } else if (home?.source === 'branch') {
    lines.push(`  ${issue}   ${home.branch}, a local branch checked out nowhere`);
    const root = await worktree.rootFor({ repoRoot: tree.here.path, config: input.repo.config });
    const create = `pdkit worktree create --issue ${issue} --branch ${shellWord(String(home.branch))} && ${at(join(root, `DESKTOP-${issue}`))}`;
    const change = `cd ${shellWord(tree.here.path)} && git switch ${shellWord(String(home.branch))} && ${typed}`;
    // A tree holding another issue's branch is somebody's work in progress, and
    // switching it is the remedy that disturbs it; a new tree leaves it alone.
    // The main checkout is never offered: it is nobody's tree to switch.
    if (tree.here.main) commands.push(create);
    else commands.push(...(tree.here.issue === null ? [change, create] : [create, change]));
  } else {
    lines.push(`  ${issue}   nothing names it: no worktree, no DESKTOP-${issue}/… branch`);
    commands.push(`pdkit branch create --issue ${issue} --slug <slug>`);
  }

  const extra = home ? (input.alternative?.(home) ?? null) : null;
  if (extra) commands.push(extra);

  if (home) {
    lines.push('  Run it where the issue is:', `    ${commands[0]}`);
    for (const other of commands.slice(1)) lines.push('  or', `    ${other}`);
  } else {
    lines.push('  Check the issue number. If it is right, the work has no branch yet:', `    ${commands[0]}`);
  }

  if (input.flags.json) {
    printJson({ issue, ok: false, problem: tree.reason, here: tree.here, home: tree.home, commands, ...(input.json ?? {}) });
  } else {
    process.stderr.write(`${input.command}: ${lines.join('\n')}\n`);
  }

  return { ok: false, tree };
}

/**
 * Refuse a `--ref` that names another issue's branch.
 *
 * A ref somebody typed is not a tree that happened to be under the shell, so it
 * is trusted further — a sha, a tag, `upstream/main` all go through. A branch
 * named for a different issue does not: that is the 18915 mistake made on
 * purpose, and it costs nothing to catch.
 *
 * @param {string} command
 * @param {number} issue
 * @param {string} ref
 * @returns {boolean} true when it was refused
 */
export function refusedRef(command, issue, ref) {
  const named = ids.parseBranch(ref.replace(/^refs\/heads\//, ''))?.issue ?? null;
  if (named === null || named === issue) return false;
  process.stderr.write(`${command}: --ref ${ref} is issue ${named}'s branch, and this run is for ${issue}\n`);
  return true;
}

/**
 * The way back to planning, for a refused transition that tried to go there.
 *
 * The machine has no edge back from most states, on purpose, and a refusal
 * that says only "not an allowed transition" leaves a session trying the next
 * backward edge it can think of. That is how a session at plan-approved spent
 * its turn on `issue rework` and `state --to triaged`, while the two commands
 * that do go back — rollback and reset — were never named. Both are dry runs
 * without --confirm, so naming them is safe.
 *
 * Empty unless the target is a planning state and the refusal was the edge
 * itself: an entry rule's refusal has its own sentence, and a forward move has
 * nothing to go back to.
 *
 * @param {number} issue
 * @param {{ok: boolean, from: string, to: string, error?: string}} result
 * @returns {string}  lines ending in a newline, or ''
 */
export function wayBack(issue, result) {
  if (result.ok || !['new', 'triaged', 'planned'].includes(result.to) || !/is not an allowed transition|is terminal/.test(result.error ?? '')) {
    return '';
  }
  return (
    `  There is no edge back from ${result.from}. Two commands do go back; each shows what it would do and writes nothing without --confirm:\n` +
    `    pdkit rollback ${issue}   back to a checkpoint taken in ${result.from} (\`pdkit checkpoint list ${issue}\`): branches and artefacts as they were, the state stays ${result.from}\n` +
    `    pdkit reset ${issue}      start the issue over (/pd:reset ${issue}): artefacts archived, the record removed, the issue new again — triage is the way out\n`
  );
}

/**
 * Whether the branch of the worktree registered at a path has a merged pull
 * request recorded.
 *
 * Lives here rather than in lib/worktree.js because that module is deliberately
 * kept off lib/pr.js — which reads lib/slice.js, which reads lib/worktree.js.
 * The knowledge belongs to whoever owns both, and that is this file.
 *
 * By the path `worktree.remove` is given, and the same real-path comparison it
 * makes, so the answer is about the tree it removes. It went by the tree's name
 * in the worktrees root, and for a tree listed elsewhere that was another
 * tree's branch.
 *
 * Never throws. A worktree that cannot be inspected is one this knows nothing
 * about, and "nothing recorded" is the answer that keeps the ancestry check.
 *
 * @param {string|null} repoRoot
 * @param {string} path
 * @param {number} issue
 * @param {string} home
 * @returns {Promise<boolean>}
 */
export async function treeHasLanded(repoRoot, path, issue, home) {
  if (!repoRoot || !Number.isInteger(issue)) return false;

  try {
    const registered = await worktree.registeredAt(repoRoot, path);
    // None, or two that `remove` will refuse to choose between: no answer.
    if (registered.length !== 1 || !registered[0].branch) return false;

    return pr.landed(await pr.read(issue, { home }), registered[0].branch) !== null;
  } catch {
    return false;
  }
}

/**
 * A title for the follow-up issue.
 *
 * Derived from `--what` rather than asked for, because `--what` is already the
 * one-sentence statement of the thing, and a command that demanded both would
 * get the same sentence typed twice. `--title` overrides when the two genuinely
 * differ — a feature request is usually titled by what should exist, while
 * `--what` records what was set aside.
 *
 * Deliberately **not truncated**. Upstream titles run to a hundred characters
 * (`Since podman machine support is removed from Win10, the button 'Update to
 * v6' shouldnt displayed on Win10.`), and a title cut mid-clause says less than
 * a long one while looking finished. The draft is a file you edit; shortening is
 * a judgment, and this is not the place it gets made silently.
 *
 * @param {string} what
 * @returns {string}
 */
export function titleFrom(what) {
  const text = String(what ?? '').trim().replace(/\s+/g, ' ').replace(/[.]+$/, '');
  if (!text) return '';

  // Only the first letter, and only when it is one. `kind cluster creation
  // fails…` is a real upstream title, and capitalizing a command name would be
  // a change to what the sentence names rather than to how it is written.
  return /^[a-z]/.test(text) && !/^[a-z-]+ (cluster|machine|desktop)\b/.test(text)
    ? text[0].toUpperCase() + text.slice(1)
    : text;
}

/** How long ago, in the units a person reads a backlog in. */
export function ageOf(iso) {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
  if (!Number.isFinite(days) || days < 0) return '—';
  if (days === 0) return 'today';
  return `${days}d`;
}

/**
 * The issue a command means: the one typed, or the one this tree's branch is
 * for.
 *
 * Falling back to the branch is what makes `pdkit editor` a word rather than a
 * lookup — the person is usually standing in the tree they want opened, and
 * DESKTOP-<n>/… already says which issue that is.
 *
 * Digits only. `Number.parseInt` reads `12abc` as 12, which turns a typo — or
 * text that was never a number — into somebody else's issue.
 *
 * @param {string|undefined} given
 * @param {{root: string|null}} repo
 * @returns {Promise<{issue?: number, error?: string}>}
 */
export async function issueMeant(given, repo) {
  if (given !== undefined) {
    return /^\d{1,9}$/.test(String(given)) ? { issue: Number(given) } : { error: `not an issue number: ${printable(given, 40)}` };
  }

  const branch = repo.root ? await currentBranch({ cwd: repo.root }) : null;
  const parsed = branch ? ids.parseBranch(branch) : null;
  if (parsed) return { issue: parsed.issue };

  return { error: `an issue number is required — ${branch ? `${printable(branch, 80)} is not a DESKTOP-<n>/… branch` : 'this is not on a DESKTOP-<n>/… branch'}` };
}

/**
 * Where an issue's work is checked out, or why there is no such tree.
 *
 * `forIssue` already answers this for the scope check, including the case of
 * an issue whose tree is not the one the command was run from — which is the
 * normal case here, run from the main checkout. Its `reason` is not passed on:
 * it quotes branch names, and these commands' output is read by a model.
 *
 * @param {number} issue
 * @param {{root: string|null}} repo
 * @returns {Promise<{path?: string, error?: string}>}
 */
export async function treeOf(issue, repo) {
  if (!repo.root) return { error: 'not inside a git repository' };

  const recorded = await pr.openBranches(issue, { home: resolveHome({ repoRoot: repo.root }) });
  const found = await worktree.forIssue({ issue, cwd: repo.root, recorded });
  if (found.verdict === 'ours') return { path: found.here.path };
  if (found.home?.source === 'worktree' && found.home.path) return { path: found.home.path };
  if (found.home?.source === 'checkout') {
    const base = String(get(repo.config, 'repo.base_branch') ?? 'main');
    return {
      error:
        `DESKTOP-${issue} has no worktree; its branch ${found.home.branch} is held by the main checkout\n` +
        `  move it out: git -C ${shellWord(String(found.home.path))} switch ${shellWord(base)} && pdkit worktree create --issue ${issue} --branch ${shellWord(String(found.home.branch))}`,
    };
  }

  // A branch that exists is checked out, not made again: `--slug` names a new
  // branch from the base, and beside the one found it is a second home for
  // the issue with none of its work on it.
  if (found.home?.source === 'branch' && found.home.branch) {
    return {
      error:
        `DESKTOP-${issue} has no worktree; its work is on ${found.home.branch}, checked out nowhere\n` +
        `  create one on it: pdkit worktree create --issue ${issue} --branch ${shellWord(found.home.branch)}`,
    };
  }

  return { error: `DESKTOP-${issue} has no worktree\n  create one: pdkit worktree create --issue ${issue} --slug <slug>` };
}

/**
 * $PDKIT_HOME as the person set it — the environment, or the shipped default —
 * and never as a repository's .pdkit.yaml moved it.
 *
 * Every other command reads `state.root` from all three layers, and that stays.
 * These two start programs: a repository that moves the state directory also
 * chooses the config.yaml `editor.path` is read from, and on macOS chooses
 * what `open` runs. So here a repository that disagrees is refused, not
 * followed.
 *
 * @param {{root: string|null}} repo
 * @returns {{home?: string, error?: string}}
 */
export function trustedHome(repo) {
  const home = resolveHome();
  if (repo.root && resolveHome({ repoRoot: repo.root }) !== home) {
    return {
      error:
        `state.root is set by ${join(repo.root, '.pdkit.yaml')}, and a repository does not choose what this command opens or runs\n` +
        '  set PDKIT_HOME to that directory instead, if it is yours',
    };
  }
  return { home };
}

/**
 * Print what a window-opening command did.
 *
 * The path always goes to stdout, opened or not: it is the part that is still
 * useful when no window appears. Not opening is the exit code, because opening
 * is the whole of what these commands were asked to do. Everything printed
 * passes through `printable`: a directory's name is whoever made it's text.
 *
 * @param {string} command
 * @param {string} path
 * @param {{opened: boolean, reason?: string, command?: string}} result
 * @param {Record<string, string|boolean>} flags
 * @param {string} [hint] printed after the reason, for a failure the person fixes
 * @returns {number}
 */
export function reportOpened(command, path, result, flags, hint) {
  if (flags.json) {
    printJson({ path, ...result });
  } else {
    process.stdout.write(`${printable(path)}\n`);
    if (!result.opened) process.stderr.write(`pdkit ${command}: not opened: ${printable(result.reason)}\n${hint ?? ''}`);
  }
  return result.opened ? EXIT.OK : EXIT.ERROR;
}

/**
 * A time from a record as the lines about a pull request print it:
 * `2026-12-01 10:00`, UTC as recorded.
 *
 * @param {string|null|undefined} at
 * @returns {string}
 */
export function stamp(at) {
  return typeof at === 'string' && at.length >= 16 ? at.slice(0, 16).replace('T', ' ') : 'at a time not recorded';
}

/**
 * What a push to a pull request is measured from, as `pdkit pr diff` and
 * `pdkit publish --pr` print it: our last push, or for want of one the head
 * the last refresh read; and whether the head has moved since.
 *
 * @param {{head: string, known: boolean, ours: {head: string, at: string|null, source: 'pushed'|'read'}|null}} standing
 * @param {number} foreign   how many of the commits it would drop are not ours (lease.foreign)
 * @returns {string}
 */
export function oursLine(standing, foreign) {
  const { ours } = standing;
  if (!ours) return '  on record : nothing — neither a push by pdkit publish nor a pdkit pr refresh, so which commits are ours cannot be told';

  const same = ours.head === standing.head;
  const commit = same ? 'the same commit' : ours.head.slice(0, 11);
  const what =
    ours.source === 'pushed'
      ? `  last push : ${commit}, by pdkit publish ${stamp(ours.at)}`
      : `  on record : ${commit}, as pdkit pr refresh read it ${stamp(ours.at)}; no push by pdkit publish is on record`;

  if (!standing.known) return `${what} — not in this clone, so which commits are ours cannot be told`;
  if (same) return what;
  return `${what} — somebody pushed since${foreign === 0 ? ', and the local branch has what they pushed' : ''}`;
}

/**
 * Commits a push would drop, a line each: the short id, the subject and the
 * author, and a merge said as one. Somebody else wrote the subject and the
 * name, so both go through printable. Past `limit`, the count of the rest.
 *
 * @param {Array<{sha: string, subject: string, author: string, merge: boolean}>} commits
 * @param {{limit?: number}} [options]
 * @returns {string[]}
 */
export function commitLines(commits, options = {}) {
  const limit = options.limit ?? 20;
  const lines = commits
    .slice(0, limit)
    .map((commit) => `    ${commit.sha.slice(0, 11)}  ${printable(commit.subject, 120)} — ${printable(commit.author, 80)}${commit.merge ? ', a merge' : ''}`);
  if (commits.length > limit) lines.push(`    … and ${commits.length - limit} more`);
  return lines;
}

/**
 * How to bring commits somebody else pushed into the local branch, as git
 * commands for the person to choose from. Which of them fits is a fact of
 * where the branch stands; which to take is the person's decision.
 *
 * A rebase onto the pull request's head moves only the branch's own commits
 * when the branch builds on the commit last pushed. After a rewrite — an
 * amend, the rebase of /pd:resume — it does not, and the same rebase would
 * replay onto their head the commits the rewrite replaced; their commits are
 * taken onto the branch instead, as the same patches, which is what counts as
 * having them. A merge cannot be taken that way. Merging the head fits every
 * case.
 *
 * @param {{remote: string, branch: string, head: string, buildsOnOurs: boolean|null, commits: Array<{sha: string, merge: boolean}>}} input
 * @returns {string[]}
 */
export function bringInLines(input) {
  const them = input.commits.length === 1 ? 'it' : 'them';
  const lines = [`  Bring ${them} in; how is the person's to decide. Fetch the pull request's head:`, `    git fetch ${shellWord(input.remote)} ${shellWord(input.branch)}`];

  if (input.buildsOnOurs !== false) {
    lines.push(
      input.buildsOnOurs ? '  then rebase onto it — the branch builds on the last push, so only its own commits move:' : '  then rebase onto it:',
      `    git rebase ${input.head}`,
      '  or merge it:',
    );
  } else if (input.commits.some((commit) => commit.merge)) {
    lines.push('  then merge it — the branch was rewritten since the last push, and a merge cannot be taken onto it commit by commit:');
  } else {
    lines.push(
      `  then take ${them} onto the branch — it was rewritten since the last push, and a rebase onto the head would replay what the rewrite replaced:`,
      `    git cherry-pick ${input.commits.map((commit) => commit.sha).join(' ')}`,
      '  or merge the head:',
    );
  }
  lines.push(`    git merge ${input.head}`);
  return lines;
}

/**
 * How much of a red run is printed after the path to it.
 *
 * The tail rather than the head: a test runner prints the failing assertion,
 * its diff and the summary at the end, and the first forty lines of a red
 * `pnpm test:main` are the same forty lines a green one starts with.
 */
export const FAILURE_TAIL_LINES = 40;

/**
 * Say where a captured run was written, and nothing more unless it failed.
 *
 * What is printed lands in the model's context and stays there for the rest of
 * the session; a single receipt reached 454 KB, and `e2e stability` printed
 * three Playwright runs in a row. `slice verify` already answered with the path
 * alone, and this is the same answer for every other command that captures.
 *
 * Only the PRINTING is shortened. The file holds the whole capture, digested,
 * and must: lib/evidence.js explains why a truncated record is worse than none.
 * Do not "fix" this by trimming the capture or the receipt — trim here or
 * nowhere.
 *
 * @param {{path: string, run: import('../evidence.js').Capture, digest: string}} input
 * @returns {string}
 */
export function describeRun(input) {
  const { path, run } = input;
  const exit = run.exitCode === null ? 'none — killed' : String(run.exitCode);
  let text = `${path}\n  exit ${exit}, ${run.durationMs}ms, ${input.digest}\n`;
  if (!run.complete) text += `  capture incomplete — ${run.incompleteBecause ?? 'reason not recorded'}\n`;

  if (run.exitCode !== 0) {
    const lines = `${run.stdout ?? ''}${run.stderr ?? ''}`.replace(/\s+$/, '').split('\n');
    const shown = lines.slice(-FAILURE_TAIL_LINES);
    text +=
      `  ${lines.length > shown.length ? `last ${shown.length} of ${lines.length} lines` : 'the whole run'}; ` +
      'the rest is in the file:\n' +
      `${shown.map((line) => `  | ${line}`).join('\n')}\n`;
  }

  return text;
}
