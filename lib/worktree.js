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

// Git worktrees: the ones a person works in, and the one slice verification
// builds in.
//
// Separate from lib/repo.js on purpose. repo.js answers questions ABOUT the
// tree it was called in — which tree is this, what branch, what changed — and
// its callers are hooks, which must work whether or not the configuration is
// right. Creating trees is the other direction: it needs the configuration
// entirely (where they go, what to copy in, whether to install), and it writes
// to the filesystem outside the repository.
//
// Section 0 leans on worktrees for the whole parallel story: five trees share
// one $PDKIT_HOME, so state does not fork with the checkout. Until this module
// existed that was an argument rather than a fact — `worktrees.*` had been in
// the config since stage 0 with nothing reading it.

import { constants as FS } from 'node:fs';
import { access, copyFile, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { get, load } from './config.js';
import { capture } from './evidence.js';
import * as git from './git.js';
import { parseBranch } from './ids.js';
import { append as appendJournal } from './journal.js';
import { branches, currentBranch, worktreeRoot, scripts } from './repo.js';

/** How much a git call here may print, as the wrapper this replaced allowed. */
const MAX_BUFFER = 16 * 1024 * 1024;

/** Installing a workspace this size is minutes, not seconds. */
export const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Marker recording which lockfile the installed dependencies belong to.
 *
 * It lives inside node_modules deliberately. `clean -fdx` wipes everything
 * except node_modules, so a marker anywhere else in the tree would be deleted
 * while the dependencies it describes survived — and one that outlived its
 * node_modules would be worse still, claiming an install that is no longer
 * there. Keeping the two together makes the claim and the thing it claims about
 * share a fate.
 */
const INSTALL_MARKER = join('node_modules', '.pdkit-install');

/**
 * Where worktrees live, resolved against the repository.
 *
 * The default is `../pd-worktrees`, i.e. beside the fork rather than inside it.
 * Inside would put every parallel checkout into `git status` of the main tree
 * and, eventually, into a pull request.
 *
 * @param {{repoRoot: string, config?: import('./config.js').Config}} input
 * @returns {Promise<string>} absolute path
 */
export async function rootFor(input) {
  const config = input.config ?? (await load({ repoRoot: input.repoRoot }));
  const configured = String(get(config, 'worktrees.root') ?? '../pd-worktrees');
  if (isAbsolute(configured)) return configured;

  // Relative to the MAIN checkout, never to the tree the command was called
  // from. `worktrees.root: ../pd-worktrees` resolved against an issue worktree
  // — which already lives in pd-worktrees — put the verify tree in
  // pd-worktrees/pd-worktrees/, so the same logical tree had two locations
  // depending on where somebody was standing. Seen on 17221: slice verification
  // run from the issue worktree created a nested root that `worktree list` then
  // reported and `close` offered to clean up.
  return resolve(await mainWorktree(input.repoRoot), configured);
}

/**
 * The main working tree of a repository, given any of its worktrees.
 *
 * git's common directory is `<main>/.git` for the main tree and
 * `<main>/.git/worktrees/<name>` for a linked one, so the answer is the same
 * for every tree of the same repository — which is the property this needs.
 *
 * @param {string} repoRoot
 * @returns {Promise<string>}
 */
async function mainWorktree(repoRoot) {
  const common = await git.trimmedResult(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: repoRoot, maxBuffer: MAX_BUFFER });
  if (!common.ok) return repoRoot;

  const dir = common.stdout.trim();
  return dir.endsWith('/.git') ? dirname(dir) : repoRoot;
}

/**
 * Name of the tree slice verification builds in, for one issue.
 *
 * One per issue rather than one per slice or one per run: node_modules for this
 * workspace is measured in gigabytes and installing it takes minutes, so a tree
 * per slice would multiply that by the number of slices on every run. A gate
 * that is expensive to pass is a gate people route around.
 *
 * @param {number} issue
 * @returns {string}
 */
export function verifyName(issue) {
  return `verify-DESKTOP-${issue}`;
}

/**
 * Name of the tree a bug is diagnosed in, for one issue: on the base,
 * detached, and thrown away. The loop, the harness and the tagged
 * instrumentation are written there and never reach the issue's branch, which
 * is why the tree is not the issue's: `claims` never matches it, and `close
 * --finish` and `reset --worktrees` remove it with whatever it holds.
 *
 * @param {number} issue
 * @returns {string}
 */
export function reproName(issue) {
  return `repro-DESKTOP-${issue}`;
}

/**
 * Whether two paths name the same place on disk.
 *
 * Through realpath, because git reports trees with symlinks resolved and the
 * configured root usually is not: on macOS `/tmp/x` and `/private/tmp/x` are
 * one directory and two strings. Comparing the strings makes an existing
 * worktree invisible, and the next `git worktree add` fails with "already
 * exists" for a tree the code just decided was absent.
 *
 * The same mistake put a hole in the ownership hook in stage 2. It is the kind
 * that unit tests miss, because a fixture built through realpath has both sides
 * agreeing by accident.
 *
 * @param {string} left
 * @param {string} right
 * @returns {Promise<boolean>}
 */
async function samePath(left, right) {
  return (await real(left)) === (await real(right));
}

/**
 * A path as the filesystem resolves it.
 *
 * @param {string} path
 * @returns {Promise<string>}
 */
async function real(path) {
  try {
    return await realpath(path);
  } catch {
    // Not there yet: nothing to resolve, and resolve() is the honest answer.
    return resolve(path);
  }
}

/**
 * The name a path has in the worktrees root, or null when it stands outside
 * it. Through realpath, for the reason `samePath` gives: git reports trees with
 * symlinks resolved, and the configured root usually is not.
 *
 * @param {string} root
 * @param {string} path
 * @returns {Promise<string|null>}
 */
async function nameIn(root, path) {
  const base = await real(root);
  const target = await real(path);
  return target.startsWith(`${base}${sep}`) ? relative(base, target) : null;
}

/**
 * Whether a path stands in the worktrees root: where `create` puts every
 * tree, and the one place `remove` reaches.
 *
 * @param {{repoRoot: string, path: string, config?: import('./config.js').Config}} input
 * @returns {Promise<boolean>}
 */
export async function inRoot(input) {
  return (await nameIn(await rootFor({ repoRoot: input.repoRoot, config: input.config }), input.path)) !== null;
}

/**
 * One checkout git knows about, as `worktree list --porcelain` reports it.
 *
 * `branch` is null when detached, and that is a state worth distinguishing
 * rather than papering over: a detached tree cannot be pushed, so the commands
 * that need a branch say so instead of failing later. `main` marks the primary
 * checkout, which is the one `worktrees.root` is resolved against.
 *
 * @typedef {object} Worktree
 * @property {string} path        absolute
 * @property {string|null} branch null when detached
 * @property {string|null} head   commit sha
 * @property {boolean} main       the primary working tree
 */

/**
 * An issue's tree that is not on its open pull request's branch.
 *
 * @typedef {object} Stale
 * @property {string} path                               the tree
 * @property {string|null} branch                        what it is on, null when detached
 * @property {string} wanted                             the open pull request's branch
 * @property {{path: string, main: boolean}|null} heldBy where `wanted` is checked out, null for nowhere
 */

/**
 * Every worktree of a repository, the main one first.
 *
 * @param {string} repoRoot
 * @returns {Promise<Worktree[]>}
 */
export async function list(repoRoot) {
  const result = await git.trimmedResult(['worktree', 'list', '--porcelain'], { cwd: repoRoot, maxBuffer: MAX_BUFFER });
  if (!result.ok) return [];

  /** @type {Worktree[]} */
  const trees = [];
  /** @type {Partial<Worktree>|null} */
  let current = null;

  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (current) trees.push(finishTree(current, trees.length === 0));
      current = { path: resolve(line.slice('worktree '.length)), branch: null, head: null };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('HEAD ')) current.head = line.slice('HEAD '.length).trim();
    // `branch refs/heads/x`; a detached worktree says `detached` instead, and
    // leaving branch null is what the removal check keys on.
    if (line.startsWith('branch ')) current.branch = line.slice('branch refs/heads/'.length).trim();
  }
  if (current) trees.push(finishTree(current, trees.length === 0));

  return trees;
}

/**
 * @param {Partial<Worktree>} tree
 * @param {boolean} main
 * @returns {Worktree}
 */
function finishTree(tree, main) {
  return { path: tree.path ?? '', branch: tree.branch ?? null, head: tree.head ?? null, main };
}

/**
 * The worktree at a path, if git knows about one.
 *
 * @param {string} repoRoot
 * @param {string} path
 * @returns {Promise<Worktree|undefined>}
 */
async function find(repoRoot, path) {
  for (const tree of await list(repoRoot)) {
    if (await samePath(tree.path, path)) return tree;
  }
  return undefined;
}

/**
 * Every tree git has registered at a path, compared by real path.
 *
 * All of them, where `find` takes the first: git does not register two trees
 * at one directory, but a gitdir file edited by hand, or a symlink moved under
 * a registered path, leaves two entries that resolve to it — and a removal
 * that took the first would be a guess at which one was meant.
 *
 * @param {string} repoRoot
 * @param {string} path
 * @returns {Promise<Worktree[]>}
 */
export async function registeredAt(repoRoot, path) {
  const found = [];
  for (const tree of await list(repoRoot)) {
    if (await samePath(tree.path, path)) found.push(tree);
  }
  return found;
}

/**
 * The tree registered under a name in the worktrees root, or null when git has
 * none there.
 *
 * @param {{repoRoot: string, name: string, config?: import('./config.js').Config}} input
 * @returns {Promise<Worktree|null>}
 */
export async function byName(input) {
  const config = input.config ?? (await load({ repoRoot: input.repoRoot }));
  return (await find(input.repoRoot, join(await rootFor({ repoRoot: input.repoRoot, config }), input.name))) ?? null;
}

/**
 * Which issue a branch name belongs to, or null when it is not one of ours.
 *
 * @param {string|null} branch
 * @returns {number|null}
 */
function issueOfBranch(branch) {
  return branch ? (parseBranch(branch)?.issue ?? null) : null;
}

/**
 * Whether a tree is where an issue's work is checked out.
 *
 * The branch decides when it names an issue at all. The directory name counts
 * only when the branch says nothing — a tree `worktree create --issue` made
 * detached, or on a branch preflight's branch-name check will reject — because
 * a tree named after one issue and standing on another's branch holds the
 * other's work, whatever it is called. `verify-DESKTOP-<n>` is never a match:
 * it is slice verification's scratch tree, and nothing is authored in it. Nor
 * is `repro-DESKTOP-<n>`, where a bug is diagnosed and nothing is kept.
 *
 * @param {Worktree} tree
 * @param {number} issue
 * @returns {boolean}
 */
export function claims(tree, issue) {
  const named = issueOfBranch(tree.branch);
  if (named !== null) return named === issue;
  return basename(tree.path) === `DESKTOP-${issue}`;
}

/**
 * Whether a tree is one of an issue's trees, any of them: where its work is
 * checked out, its verify tree, its repro tree. Wider than `claims`, which
 * asks where the work is: this asks what goes when the issue does, and
 * `close --finish` and `reset --worktrees` remove what it answers yes to.
 *
 * Exact rather than a substring test, and the difference is the whole promise
 * of both commands: `path.includes('DESKTOP-123')` is true of
 * `.../DESKTOP-1234`, `.../verify-DESKTOP-1234` and `.../repro-DESKTOP-1234`,
 * and `close` matched that way, so finishing one issue removed the trees of
 * another that nobody named.
 *
 * Two ways to belong, because a tree can be on the issue's branch under any
 * name, and the verify tree and the repro tree are detached and have no
 * branch at all — which is exactly why they are named after the issue.
 *
 * @param {Worktree} tree
 * @param {number} issue
 * @returns {boolean}
 */
export function belongsTo(tree, issue) {
  if (issueOfBranch(tree.branch) === issue) return true;

  const base = basename(tree.path);
  return base === `DESKTOP-${issue}` || base === verifyName(issue) || base === reproName(issue);
}

/**
 * The local branches named for an issue, the work branch before slice
 * branches.
 *
 * The one place that answers "is there a DESKTOP-<n>/… branch here": `drift`
 * reads it for an issue without a graph, and `forIssue` for an issue whose
 * branch is checked out nowhere.
 *
 * @param {number} issue
 * @param {{cwd: string}} options
 * @returns {Promise<string[]>}
 */
export async function issueBranches(issue, options) {
  const named = (await branches({ cwd: options.cwd })).filter((name) => issueOfBranch(name) === issue);
  // `DESKTOP-<n>/<slug>` first, then `DESKTOP-<n>/<i>-<slug>`: the unsliced
  // branch is where the work was done, and a slice branch is a part of it.
  // True until the slices are under review; from then on the pull request
  // record says where the work is, and `forIssue` asks it first.
  return named.sort((left, right) => Number(parseBranch(left)?.index !== null) - Number(parseBranch(right)?.index !== null));
}

/**
 * Where an issue's work is, judged against the tree a command was called in.
 *
 * Three verdicts, and only one of them lets a command go on quietly:
 *
 *   `ours`       the tree belongs to the issue
 *   `foreign`    it does not, and `home` says where the issue's work is when
 *                anything says — or is null when the tree is on another issue's
 *                branch and nothing names this one at all
 *   `unclaimed`  nothing names the issue anywhere and the tree names no issue
 *                either: the start of the work, `main`, a detached HEAD. Not
 *                evidence of a mix-up, and refusing it would refuse every flow
 *                that legitimately starts before a branch exists
 *
 * Sources in decreasing order of trust: a registered worktree (git's own list,
 * the one `pdkit worktree list` prints), then a local branch that is checked
 * out nowhere — an open pull request's before any other DESKTOP-<n>/… one —
 * then the tree the command was called in. A worktree outranks a branch
 * because it is a branch somebody chose to work in; a branch outranks the cwd
 * because the cwd is wherever the shell happened to be.
 *
 * `recorded` is the caller's reading of prs.json (`pr.openBranches`): the
 * branches the issue's open pull requests are on. A tree on one of them is the
 * issue's whatever the branch is called, and among branches checked out
 * nowhere they come first. Without them the pre-slicing branch, still lying
 * beside the slice branches it was cut into, ranks first by its name alone.
 *
 * They also say when the issue's tree is on the wrong branch. A tree made
 * before the pull request existed — detached, or on the branch the slices
 * were cut from — is still the issue's tree, and everything done in it misses
 * the pull request. `stale` reports that tree, the branch it is on, the open
 * pull request's branch, and where that branch is checked out (`heldBy`, null
 * for nowhere). It is a fact for the hooks to word; nothing here refuses on it.
 *
 * Found on a live run: an issue's whole cycle ran from the main checkout,
 * which stood on another issue's branch while the issue's own worktree sat
 * registered beside it. `slice suggest` handed the slicer the other issue's
 * diff as this one's, and `preflight` ran tests, lint and typecheck on the
 * other issue's tree before branch-name noticed.
 *
 * The main checkout is never an issue's tree, whatever branch it stands on. It
 * is the template worktrees are made from: it stays on the base branch, and an
 * issue branch found there is a branch to move out, reported as `checkout`.
 * Found on the same run, from the other side: `slice materialize` ran
 * from the main checkout and left the pull request's branch there, the branch
 * name made the checkout `ours`, and the next session's `pr-sync` committed the
 * review fixes in it — beside the issue's worktree, which nothing then pointed
 * at.
 *
 * @param {{issue: number, cwd: string, recorded?: string[]}} input
 * @returns {Promise<{
 *   issue: number,
 *   verdict: 'ours'|'foreign'|'unclaimed',
 *   here: {path: string, branch: string|null, issue: number|null, main?: boolean},
 *   home: {source: 'worktree'|'checkout'|'branch', path: string|null, branch: string|null}|null,
 *   stale: Stale|null,
 *   trees: Worktree[],
 *   reason: string,
 * }>}
 */
export async function forIssue(input) {
  const path = (await worktreeRoot(input.cwd)) ?? resolve(input.cwd);
  const branch = await currentBranch({ cwd: path });
  const here = { path, branch, issue: issueOfBranch(branch) };

  const recorded = input.recorded ?? [];
  const all = await list(path);
  const trees = all.filter((tree) => claims(tree, input.issue) || (tree.branch !== null && recorded.includes(tree.branch)));
  const linked = trees.filter((tree) => !tree.main);
  const main = all.find((tree) => tree.main) ?? null;
  const inMain = main !== null && (await samePath(main.path, path));
  here.main = inMain;

  const standing = await (async () => {
    for (const tree of linked) if (await samePath(tree.path, path)) return tree;
    return null;
  })();

  const result = (verdict, home, reason, stale = null) => ({ issue: input.issue, verdict, here, home, stale, trees, reason });

  const local = await branches({ cwd: path });
  const reviewed = recorded.find((name) => local.includes(name)) ?? null;
  /** @type {(tree: Worktree|null) => Stale|null} */
  const staleFor = (tree) => {
    if (!tree || reviewed === null || (tree.branch !== null && recorded.includes(tree.branch))) return null;
    const held = all.find((other) => other.branch === reviewed) ?? null;
    return { path: tree.path, branch: tree.branch, wanted: reviewed, heldBy: held ? { path: held.path, main: held.main } : null };
  };

  // The branch alone is enough when git could not list the trees: it is the
  // same fact `claims` would have read. Not in the main checkout, which git
  // did list, and which is nobody's tree.
  if (standing || (here.issue === input.issue && !inMain)) {
    return result('ours', null, `${path} is DESKTOP-${input.issue}'s tree`, staleFor(standing));
  }

  if (linked.length > 0) {
    // The tree on an open pull request's branch first: that is where the
    // review is. Then the tree named for the issue: the others are usually
    // slice branches checked out for a cascade, and the issue's tree is the
    // one a person means by "where the work is".
    const chosen =
      linked.find((tree) => tree.branch !== null && recorded.includes(tree.branch)) ??
      linked.find((tree) => basename(tree.path) === `DESKTOP-${input.issue}`) ??
      linked[0];
    return result(
      'foreign',
      { source: 'worktree', path: chosen.path, branch: chosen.branch },
      `DESKTOP-${input.issue} is checked out in ${chosen.path}${chosen.branch ? ` on ${chosen.branch}` : ''}`,
      staleFor(chosen),
    );
  }

  // Before the branch test: a branch held by the main checkout is checked out
  // somewhere, and "checked out nowhere" would hand back a `worktree create`
  // that git refuses with "already checked out".
  if (main && trees.includes(main)) {
    return result(
      'foreign',
      { source: 'checkout', path: main.path, branch: main.branch },
      `DESKTOP-${input.issue}'s work is on ${main.branch}, held by the main checkout ${main.path}, which is a template and not a tree to work in`,
    );
  }

  if (reviewed) {
    return result(
      'foreign',
      { source: 'branch', path: null, branch: reviewed },
      `DESKTOP-${input.issue}'s work is on ${reviewed}, the branch of its open pull request, checked out nowhere`,
    );
  }

  const [named] = await issueBranches(input.issue, { cwd: path });
  if (named) {
    return result('foreign', { source: 'branch', path: null, branch: named }, `DESKTOP-${input.issue}'s work is on ${named}, checked out nowhere`);
  }

  if (here.issue !== null) {
    return result(
      'foreign',
      null,
      `${path} is on ${branch}, which is issue ${here.issue}'s, and nothing here names ${input.issue} — no worktree, no DESKTOP-${input.issue}/… branch`,
    );
  }

  return result('unclaimed', null, `nothing names DESKTOP-${input.issue} yet, and ${path} is on ${branch ?? 'a detached HEAD'}`);
}

/**
 * How a session gets into an issue's tree from where `forIssue` found it: the
 * commands that make the tree exist, if it does not yet, and the path to move
 * the session to.
 *
 * For the hooks. A session's directory is where it was started, and every
 * subagent it launches inherits it — so a session started in the main checkout
 * commits there, whatever the commands refuse. Moving the session (harness.js
 * says with what) takes it there, and the subagents started after it (checked
 * on a linked tree outside the repository, as pd-worktrees is); a hook cannot
 * move it, only say so.
 *
 * A tree that exists but is not on the open pull request's branch is switched
 * to it first (`stale` in the answer): moving the session into it as it is
 * would carry on beside the pull request.
 *
 * Null when nothing names the issue: there is nowhere to go, and the command
 * itself says what to create.
 *
 * @param {Awaited<ReturnType<typeof forIssue>>} tree
 * @param {{config?: import('./config.js').Config}} [options]
 * @returns {Promise<{path: string, steps: string[], stale?: Stale}|null>}
 */
export async function enterDirections(tree, options = {}) {
  const home = tree.home;
  if (!home) return null;
  if (home.source === 'worktree' && home.path) {
    if (!tree.stale) return { path: home.path, steps: [] };
    const config = options.config ?? (await load({ repoRoot: tree.here.path }));
    return { path: home.path, steps: switchSteps(tree.stale, config), stale: tree.stale };
  }

  const config = options.config ?? (await load({ repoRoot: tree.here.path }));
  const path = join(await rootFor({ repoRoot: tree.here.path, config }), `DESKTOP-${tree.issue}`);
  const create = `pdkit worktree create --issue ${tree.issue} --branch ${home.branch}`;

  if (home.source === 'checkout') {
    const base = String(get(config, 'repo.base_branch') ?? 'main');
    return { path, steps: [`git -C ${home.path} switch ${base}`, create] };
  }
  return { path, steps: [create] };
}

/**
 * The commands that put a stale tree on its open pull request's branch.
 *
 * Git will not check one branch out in two trees, so a branch the main
 * checkout holds leaves it first; the main checkout goes back to the base
 * branch, where it belongs anyway. A branch another linked tree holds has no
 * commands: that tree is where the work is, and moving it is the person's.
 *
 * @param {Stale} stale
 * @param {import('./config.js').Config} config
 * @returns {string[]}
 */
export function switchSteps(stale, config) {
  const into = `git -C ${stale.path} switch ${stale.wanted}`;
  if (!stale.heldBy) return [into];
  if (!stale.heldBy.main) return [];
  return [`git -C ${stale.heldBy.path} switch ${String(get(config, 'repo.base_branch') ?? 'main')}`, into];
}

/**
 * The files config says a new tree needs, copied from the repository.
 *
 * Silently skips what is not there: `.env.local` is listed because it often
 * exists, not because it must.
 *
 * @param {{repoRoot: string, target: string, config: import('./config.js').Config}} input
 * @returns {Promise<string[]>} what was actually copied
 */
async function copyExtras(input) {
  const wanted = /** @type {string[]} */ (get(input.config, 'worktrees.copy_files') ?? []);
  const copied = [];

  for (const name of wanted) {
    const source = join(input.repoRoot, name);
    try {
      await access(source, FS.R_OK);
    } catch {
      continue;
    }
    const target = join(input.target, name);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
    copied.push(name);
  }

  return copied;
}

/**
 * Create a worktree, or adopt the one already at that path.
 *
 * Adopting rather than failing is the same call as `createBranch` in the CLI:
 * re-running a flow after fixing something is the normal case, and a command
 * that only works the first time gets worked around instead of used.
 *
 * @param {{repoRoot: string, name: string, ref?: string, branch?: string, detach?: boolean, issue?: number, config?: import('./config.js').Config, home?: string}} input
 * @returns {Promise<{ok: boolean, path?: string, created?: boolean, copied?: string[], error?: string}>}
 */
export async function create(input) {
  const config = input.config ?? (await load({ repoRoot: input.repoRoot }));
  const path = join(await rootFor({ repoRoot: input.repoRoot, config }), input.name);

  const existing = await find(input.repoRoot, path);
  if (existing) {
    return { ok: true, path, created: false, copied: [] };
  }

  const ref = input.ref ?? String(get(config, 'repo.base_branch') ?? 'main');
  const args = ['worktree', 'add'];

  // `-b` creates, and creating a branch that is already there is a fatal from
  // git and nothing from us. Asked for a branch that exists, check it out —
  // which is what somebody rebasing work that is already under review wants,
  // and once was answered with "a branch named … already exists".
  const wanted = typeof input.branch === 'string' && input.branch !== '' ? input.branch : null;
  const exists = wanted !== null && (await branches({ cwd: input.repoRoot })).includes(wanted);

  if (wanted && !exists) args.push('-b', wanted);
  else if (!wanted && input.detach !== false) args.push('--detach');
  args.push(path, exists ? wanted : ref);

  await mkdir(dirname(path), { recursive: true });
  const added = await git.trimmedResult(args, { cwd: input.repoRoot, maxBuffer: MAX_BUFFER });
  if (!added.ok) return { ok: false, error: added.stderr || added.stdout };

  const copied = await copyExtras({ repoRoot: input.repoRoot, target: path, config });

  // The branch is in the entry because "which branch did this tree start on" is
  // a question asked months later, when the tree is gone and the pull request is
  // the only thing left. `at main` alone answers where it branched from and not
  // what it branched as.
  await appendJournal(
    {
      issue: input.issue ?? null,
      event: 'worktree-create',
      detail: `${input.name} at ${exists ? wanted : ref}${wanted ? ` on ${wanted}${exists ? ' (existing)' : ''}` : ' (detached)'}`,
    },
    { home: input.home },
  );

  return { ok: true, path, created: true, copied };
}

/**
 * Remove a worktree: the one git has registered at `path`, and no other.
 *
 * By its path, never by its name. `close --finish` and `reset --worktrees`
 * list an issue's trees from git, wherever they stand, and each was removed by
 * its folder name in the worktrees root: a tree outside the root that shared
 * its name with one inside had that one removed under its own line — the
 * issue's own, or another issue's, where the name was all the two had in
 * common. A caller with a name, `pdkit worktree remove`, makes it the path the
 * name has in the root.
 *
 * Only in the worktrees root, where `create` puts every tree. A tree outside
 * it — made by hand, or under an earlier `worktrees.root` — is kept with its
 * reason: no removal ever reached one, and `finishRemoval` below deletes
 * nothing outside the root either.
 *
 * Refuses while the tree holds a branch that has not landed. That is the one
 * case where removal loses work rather than tidying up, and it is not
 * detectable afterwards — `git worktree remove` takes the commits with it if
 * nothing else references the branch.
 *
 * Landed has two spellings and this module only knows one. `landed` is the
 * caller's answer from the pull request record, for the tree at this path;
 * ancestry in the base branch is the fallback for a branch no pull request
 * knows about.
 *
 * Four outcomes, because a failed removal is two different facts. Each names
 * the path it is about:
 *
 *   `{ok: true, removed: false}`  nothing is registered at `path`
 *   `{ok: true, removed: true}`   gone, and `leftover` says git needed help
 *   `{ok: false, error}`          kept, untouched, and `error` says why — never
 *                                 empty: git refused, the branch has not
 *                                 landed, the tree stands outside the root, or
 *                                 git has two trees registered at `path`
 *   `{ok: false, unregistered: true}`  git took the registration, the
 *                                 directory survived, and so did the attempt
 *                                 to delete it
 *
 * @param {{repoRoot: string, path: string, force?: boolean, landed?: boolean, issue?: number, config?: import('./config.js').Config, home?: string, exec?: Function}} input
 * @returns {Promise<{ok: boolean, path: string, removed?: boolean, leftover?: boolean, unregistered?: boolean, error?: string}>}
 */
export async function remove(input) {
  const config = input.config ?? (await load({ repoRoot: input.repoRoot }));
  const root = await rootFor({ repoRoot: input.repoRoot, config });
  const path = resolve(input.path);

  const registered = await registeredAt(input.repoRoot, path);
  // Gone since the caller listed it, or never there.
  if (registered.length === 0) return { ok: true, removed: false, path };
  if (registered.length > 1) {
    return {
      ok: false,
      path,
      error: `git has ${registered.length} trees registered at ${path} (${registered.map((tree) => tree.path).join(', ')}), and which one to remove is not a thing to guess`,
    };
  }
  const [tree] = registered;

  // The name the tree has in the root: what `create` was given, what
  // `worktree remove` is typed with, and what the journal has always said.
  const name = await nameIn(root, path);
  if (name === null) {
    return { ok: false, path, error: `${basename(path)} stands outside the worktrees root, ${root}, the only place a removal reaches` };
  }

  // `landed` comes from the caller, which has read prs.json — and it is the
  // only half of this that works upstream. podman-desktop squash-merges, so a
  // merged branch's commits are never ancestors of the base and
  // `git branch --merged` can never say yes about one. Once
  // `close --finish` printed "1 merged" and then kept both worktrees, refusing
  // on the grounds that the branch was not merged into a local `main` that was
  // also two days stale. Ancestry stays as the answer for a branch no pull
  // request knows about, which is most of them.
  if (tree.branch && !input.force && !input.landed) {
    const base = String(get(config, 'repo.base_branch') ?? 'main');
    const merged = await git.trimmedResult(['branch', '--merged', base, '--format=%(refname:short)'], { cwd: input.repoRoot, maxBuffer: MAX_BUFFER });
    const ancestor = merged.ok && merged.stdout.split('\n').map((name) => name.trim()).includes(tree.branch);

    if (!ancestor) {
      return {
        ok: false,
        path,
        error:
          `${name} holds ${tree.branch}, which is not an ancestor of ${base} and has no merged pull request recorded. ` +
          `If it did land, ${base} here may be behind — fetch, or \`pdkit pr refresh <k>\`. ` +
          'Removing it drops the commits with the tree; pass --force once you mean to abandon them',
      };
    }
  }

  // `input.exec` exists for one test: the one git failure that matters here (a
  // removal abandoned halfway) does not reproduce on demand.
  const removed = await git.trimmedResult(['worktree', 'remove', ...(input.force ? ['--force'] : []), path], { cwd: input.repoRoot, maxBuffer: MAX_BUFFER, exec: input.exec });

  if (!removed.ok) {
    // A refusal always says why: callers print the reason after a dash, and
    // git can exit non-zero having written nothing.
    const error = removed.stderr || removed.stdout || 'git worktree remove failed, and said nothing about why';

    // git deletes the administrative directory before the working tree
    // (`delete_git_dir` in builtin/worktree.c), so a failure here is one of two
    // states and they are not the same news. Still registered: git refused,
    // nothing moved, and the message is for the person to read. No longer
    // registered: git took the registration and left the files, which is the
    // state nothing else in this module can see — `list` does not report it, so
    // the next `close` does not offer it and the next `create` at that path
    // fails on a directory that belongs to nobody. Seen once on a live run:
    // 1.1 GB left behind, reported as `kept`, and invisible to everything that
    // could have cleaned it up.
    if (await find(input.repoRoot, path)) return { ok: false, path, error };

    return await finishRemoval({ ...input, name, config, path, branch: tree.branch, error });
  }

  await journalRemoval({ ...input, name, branch: tree.branch });

  return { ok: true, removed: true, path };
}

/**
 * Record that a worktree stopped being registered.
 *
 * Written whenever that has happened, including when the directory outlived it:
 * the decision to remove was taken and carried out, and a journal that only
 * records the tidy half of it is a record of what was intended.
 *
 * @param {{name: string, branch?: string|null, issue?: number, home?: string}} input
 * @param {string} [note] what is true beyond the removal itself
 * @returns {Promise<void>}
 */
async function journalRemoval(input, note) {
  await appendJournal(
    {
      issue: input.issue ?? null,
      event: 'worktree-remove',
      detail: `${input.name}${input.branch ? ` (${input.branch})` : ''}${note ? ` — ${note}` : ''}`,
    },
    { home: input.home },
  );
}

/**
 * Finish a removal git began and abandoned.
 *
 * Same two lines `discard()` has always run for the ephemeral verify tree, for
 * the same reason: git will not remove a tree it has lost track of, the
 * directory is still ours, and leaving it breaks the next `worktree add` at
 * that path. What is different here is that it is reached only after the
 * `landed`/`--force` check above has already said this tree may go — deleting
 * files is not a thing to do on the way to finding that out.
 *
 * @param {{repoRoot: string, name: string, path: string, branch?: string|null, error: string, issue?: number, config?: import('./config.js').Config, home?: string}} input
 * @returns {Promise<{ok: boolean, removed?: boolean, leftover?: boolean, unregistered?: boolean, path: string, error?: string}>}
 */
async function finishRemoval(input) {
  const root = await rootFor({ repoRoot: input.repoRoot, config: input.config });

  // The bound on what may be deleted, stated where the deletion happens.
  // `remove` reaches only trees in the root, so a path outside it does not
  // arrive here — but this is the only place in the plugin that removes a
  // directory git is no longer tracking, and it does not rest on its caller.
  // By real path, as `remove` measured it: git reports the tree with symlinks
  // resolved, and the configured root may not be.
  if ((await nameIn(root, input.path)) === null) {
    return {
      ok: false,
      unregistered: true,
      path: input.path,
      error: `${input.error} — git unregistered it, and ${input.path} is outside ${root}, so nothing was deleted`,
    };
  }

  try {
    await rm(input.path, { recursive: true, force: true });
  } catch (error) {
    await journalRemoval(input, `git left the directory behind and it could not be deleted: ${input.path}`);
    return { ok: false, unregistered: true, path: input.path, error: `${input.error} — ${error.message}` };
  }

  await git.trimmedResult(['worktree', 'prune'], { cwd: input.repoRoot, maxBuffer: MAX_BUFFER });
  await journalRemoval(input, `git left the directory behind; deleted ${input.path}`);

  return { ok: true, removed: true, leftover: true, path: input.path };
}

/**
 * Digest of the lockfile a tree would install from.
 *
 * @param {string} repoRoot
 * @returns {Promise<string|null>}
 */
async function lockfileStamp(repoRoot) {
  for (const name of ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']) {
    try {
      const content = await readFile(join(repoRoot, name), 'utf8');
      // Length plus name is enough to notice a lockfile change and costs no
      // hashing of a megabyte file on every verify. A collision here means one
      // extra install, not a wrong result.
      return `${name}:${content.length}:${content.slice(-256)}`;
    } catch {
      // Try the next.
    }
  }
  return null;
}

/**
 * Bring the verification tree to a known state at `base`.
 *
 * Order matters and each step is load-bearing:
 *
 *   reset --hard      the tree carries whatever the last slice applied
 *   clean -fdx        including files no commit contains — a green standalone
 *                     built on a leftover file is exactly the failure the
 *                     working-tree check exists for (section 7)
 *   except node_modules   the one exception, and the reason this tree is
 *                     reused rather than recreated
 *   copy extras       clean took .env with it
 *   install           only when the lockfile moved
 *
 * @param {{repoRoot: string, name: string, base: string, issue?: number, config?: import('./config.js').Config, home?: string}} input
 * @returns {Promise<{ok: boolean, path?: string, installed?: boolean, error?: string, output?: string}>}
 */
export async function prepare(input) {
  const config = input.config ?? (await load({ repoRoot: input.repoRoot }));

  const created = await create({ ...input, config, ref: input.base, detach: true });
  if (!created.ok) return { ok: false, error: created.error };
  const path = /** @type {string} */ (created.path);

  // `--force`: the debris the reset below exists for is also what a plain
  // checkout refuses to overwrite, so without it the reset is never reached.
  const checkout = await git.trimmedResult(['checkout', '--force', '--detach', input.base], { cwd: path, maxBuffer: MAX_BUFFER });
  if (!checkout.ok) return { ok: false, error: `cannot check out ${input.base} in ${path}: ${checkout.stderr}` };

  const reset = await git.trimmedResult(['reset', '--hard', input.base], { cwd: path, maxBuffer: MAX_BUFFER });
  if (!reset.ok) return { ok: false, error: `cannot reset ${path} to ${input.base}: ${reset.stderr}` };

  const clean = await git.trimmedResult(['clean', '-fdx', '-e', 'node_modules'], { cwd: path, maxBuffer: MAX_BUFFER });
  if (!clean.ok) return { ok: false, error: `cannot clean ${path}: ${clean.stderr}` };

  await copyExtras({ repoRoot: input.repoRoot, target: path, config });

  const policy = String(get(config, 'slicing.verify.install') ?? 'on-lockfile-change');
  const stamp = await lockfileStamp(path);
  const markerPath = join(path, INSTALL_MARKER);

  let previous = null;
  try {
    previous = await readFile(markerPath, 'utf8');
  } catch {
    // Never installed here, or node_modules was removed and took the marker.
  }

  const manager = String(get(config, 'repo.package_manager') ?? 'pnpm');
  const needed = policy === 'always' || (policy !== 'never' && stamp !== null && previous !== stamp);

  if (needed) {
    const command = manager === 'pnpm' ? 'pnpm install --frozen-lockfile --prefer-offline' : `${manager} install`;

    const run = await capture({ command, cwd: path, timeoutMs: INSTALL_TIMEOUT_MS });
    if (run.exitCode !== 0) {
      return {
        ok: false,
        error: `${command} failed in ${path} (exit ${run.exitCode ?? 'killed'})`,
        output: `${run.stdout}${run.stderr}`,
      };
    }

    await mkdir(dirname(markerPath), { recursive: true });
    await writeFile(markerPath, stamp ?? '');
  }

  const prepared = await runPrepareScripts({ path, config, manager });
  if (!prepared.ok) return prepared;

  return { ok: true, path, installed: needed, prepared: prepared.ran };
}

/**
 * Build steps a tree needs before anything can be checked in it.
 *
 * Found by running the real thing. In podman-desktop, `@podman-desktop/core-api`
 * resolves through `packages/api/dist`, which exists only after
 * `pnpm build:core-api` — and until it does, `typecheck:main` cannot find the
 * module and eslint's type-aware rules see `any` where a type should be, which
 * turned 110 warnings into 18 errors in files no slice had touched. Every slice
 * came back red for a reason that had nothing to do with slicing.
 *
 * It runs after every clean rather than only after an install: the build output
 * is untracked, so `clean -fdx` takes it each time.
 *
 * Script names are resolved from the repository and skipped when absent, the
 * same rule preflight follows — a name baked in here would become a step that
 * silently stops running.
 *
 * @param {{path: string, config: import('./config.js').Config, manager: string}} input
 * @returns {Promise<{ok: boolean, ran?: string[], error?: string, output?: string}>}
 */
async function runPrepareScripts(input) {
  const wanted = /** @type {string[]} */ (get(input.config, 'slicing.verify.prepare') ?? []);
  if (wanted.length === 0) return { ok: true, ran: [] };

  const available = await scripts(input.path);
  const ran = [];

  for (const name of wanted) {
    if (!(name in available)) continue;

    const command = `${input.manager} run ${name}`;
    const run = await capture({ command, cwd: input.path, timeoutMs: INSTALL_TIMEOUT_MS });

    if (run.exitCode !== 0) {
      return {
        ok: false,
        error: `${command} failed in ${input.path} (exit ${run.exitCode ?? 'killed'}); the tree cannot verify anything in this state`,
        output: `${run.stdout}${run.stderr}`,
      };
    }
    ran.push(name);
  }

  return { ok: true, ran };
}

/**
 * Drop a tree from disk without consulting branches. For the ephemeral
 * verification mode, where the tree is detached and holds nothing.
 *
 * @param {{repoRoot: string, path: string}} input
 * @returns {Promise<void>}
 */
export async function discard(input) {
  await git.trimmedResult(['worktree', 'remove', '--force', input.path], { cwd: input.repoRoot, maxBuffer: MAX_BUFFER });
  // git refuses to remove a tree it has lost track of; the directory is still
  // ours to delete, and leaving it behind would break the next `worktree add`
  // at the same path.
  await rm(input.path, { recursive: true, force: true });
  await git.trimmedResult(['worktree', 'prune'], { cwd: input.repoRoot, maxBuffer: MAX_BUFFER });
}
