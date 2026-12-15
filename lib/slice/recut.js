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

// Slicing one change set into N atomic pull requests (spec section 4) — the
// part that cuts the graph on record again from the slice branches.
//
// After the cut the branch is the slice. A round of review commits its fixes
// there, and the working branch the slices were cut from stays at the cut,
// with the commit the graph records. What reads the graph goes on reading the
// cut until it is set again from where the fixes are: `pr threads` and
// `pr diff` by the slice's files, a rebuild by the commit. By hand that was
// the stored graph written to a file, its files edited, and set again with
// the slice's branch as the source — with several slices, every changed file
// brought into the working branch first. Here it is one command, and it keeps
// what the person approved: the slices, their order and bases, the pull
// request each carries, the deviation from the plan, a joined slice's
// commits. What changes is where the content comes from, and a slice's files
// where its branch added one or gave one back, which the round that did it
// decided with the person. A cut that would change more is a new cut,
// /pd:slice's, approved again: refused here, naming the file.
//
// Reading and writing the graph arrive as parameters (Graphs below): they
// live in lib/slice.js, which re-exports this file, and importing them back
// would be a cycle. The graph model comes from ./graph.js, and facts() and
// build() from ./draft.js, directly.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { load, resolveHome } from '../config.js';
import * as git from '../git.js';
import { append as appendJournal } from '../journal.js';
import { changedPaths, currentBranch, differingPaths, entriesAt, reflog } from '../repo.js';
import { ABOVE_SETTLED, MATERIALIZE_ELIGIBLE, read as readState } from '../state.js';
import { list as worktrees } from '../worktree.js';
import { build, facts } from './draft.js';
import { baseRefOf, chainTo, newestFirst, sourceBaseOf, standingOf, uncutAboveClosed } from './graph.js';

/** @typedef {import('../slice.js').Graph} Graph */
/** @typedef {import('../slice.js').Slice} Slice */
/** @typedef {import('../slice.js').Problem} Problem */
/** @typedef {import('./graph.js').Settled} Settled */

/**
 * What a re-cut needs from lib/slice.js, handed over by its facade. `save` is
 * among them on purpose: the graph keeps one writer.
 *
 * @typedef {object} Graphs
 * @property {(issue: number, options?: {home?: string}) => Promise<Graph|null>} read
 * @property {(graph: Graph, options: {home?: string}) => Promise<Graph>} save
 */

/**
 * One slice as its branch holds it.
 *
 * @typedef {object} Branch
 * @property {Slice} slice
 * @property {string} tip     the commit the branch is on
 * @property {string} from    the commit its diff starts from: where it forks from its base, or from the branch below
 * @property {string} root    where it forks from the base branch, through the branches below it
 * @property {string[]} own   the paths it changes over `from`
 */

/**
 * What a branch's cut wrote, and where that was read (readCut).
 *
 * @typedef {object} Cut
 * @property {'record'|'reflog'|'branch'} read  the slice's record of the cut; the branch's reflog; its first commits over its base
 * @property {Set<string>} files  the paths the cut changed
 * @property {string|null} commit the commit the cut ended on
 * @property {string|null} base   the commit it was made on
 * @property {number} [commits]   read from the reflog or the branch: how many commits it was
 */

/**
 * A record of the cut a re-cut writes for a slice that had none: only from
 * the branch's reflog (cutRecords).
 *
 * @typedef {object} Recorded
 * @property {'reflog'} read
 * @property {{commit: string, base: string, files: Record<string, string|null>}} materialized
 */

/**
 * A slice whose cut the re-cut read from the branch's first commits, having
 * neither a record nor a reflog that has it, and recorded none (unrecordedCuts).
 *
 * @typedef {object} Unrecorded
 * @property {number} index
 * @property {string} commit     where the cut was read as ending
 * @property {number} commits    how many commits over its base were read as the cut
 * @property {string[]} dropped  files this re-cut gave back that those commits wrote: refused if a later round changes one again
 * @property {string} detail     what that means, and the rebuild that records the cut
 */

/**
 * What a re-cut changed in one slice.
 *
 * @typedef {object} Change
 * @property {number} index
 * @property {string} branch
 * @property {string} tip       the commit its files were read from
 * @property {string[]} gained  files its branch added, the slice's now
 * @property {string[]} lost    files its branch gave back to the base, no longer the slice's
 */

/** A commit, short enough to read and long enough to look up. */
const shortSha = (sha) => String(sha ?? '').slice(0, 12);

/**
 * Whether a slice is published as several commits, one per group.
 *
 * @param {Slice} slice
 */
const grouped = (slice) => Array.isArray(slice.commits) && slice.commits.length > 0;

/**
 * The rebuild of a slice's branch where it stands, which cuts it for the
 * slice and records the cut: the one command the refusals and the notice of
 * an unrecorded cut name.
 *
 * @param {Slice} slice
 * @param {number} issue
 */
const rebuildCommand = (slice, issue) => `pdkit slice materialize --issue ${issue} --slice ${slice.index}${grouped(slice) ? '' : ' --subject "<…>"'} --force`;

/** @param {number} [count]  commits read as the cut */
const firstCommits = (count = 1) => `its first ${count === 1 ? 'commit' : `${count} commits`}`;

/**
 * Whether materialize refuses the first cut of a slice with no branch here,
 * and the slice below that makes it refuse: one stacked on a slice whose pull
 * request closed without merging, where the cut approved stands it on work
 * that will not land (graph.js, uncutAboveClosed). The refusals below that
 * send a slice with no branch to be cut ask it, of the answer materialize
 * asks and with the settled slices the command hands both, so none of them
 * names a cut that materialize refuses.
 *
 * @param {Graph} graph
 * @param {Slice} slice  with no branch here
 * @param {{repoRoot: string, sourceBase: string, settled: Map<number, Settled>}} where
 * @returns {Promise<Settled|null>}  the slice below, closed without merging; null where materialize cuts it
 */
async function closedBelow(graph, slice, where) {
  const standing = await standingOf(graph, slice, { repoRoot: where.repoRoot, sourceBase: where.sourceBase, settled: [...where.settled.values()] });
  return uncutAboveClosed(standing) ? /** @type {Extract<import('./graph.js').Standing, {kind: 'settled', ok: true}>} */ (standing).below : null;
}

/**
 * What a slice materialize does not cut carries, in a refusal's words: a new
 * cut, the step ABOVE_SETTLED names, which materialize's own refusal and
 * `pdkit next` name too.
 *
 * @param {Slice} slice
 * @param {Settled} below  the slice below it, closed without merging
 * @param {number} issue
 * @returns {string}
 */
const newCut = (slice, below, issue) =>
  `#${slice.index} is stacked on #${below.index}, whose pull request #${below.pr} closed without merging, and materialize does not cut it: ` +
  `what it carries is a new cut, /pd:${ABOVE_SETTLED.closed} ${issue}, approved again`;

/**
 * Cut the graph on record again from the slice branches.
 *
 * One slice: its branch holds the whole change set, and the graph is read
 * from it, as `slice set --ref <branch>` reads it. Several: each slice owns
 * its files, and a commit on the working branch lays each branch's version of
 * its own files over it (layOver); the graph is read from that commit. With
 * `index`, that slice alone is read from its branch, and the rest keep what
 * the working branch holds.
 *
 * Moves no state. The approval was of the slices, their order and what each
 * pull request is, and the re-cut keeps all of it; a file a round added or
 * gave back was decided with the person in that round, as a re-cut by hand
 * took it. Refused where the branches are not cut from an approved graph, and
 * where reading them would change the cut (ownership).
 *
 * A slice whose pull request merged or closed (`settled`, from prs.json
 * through lib/pr.js) is kept as it is and read from no branch. Upstream
 * squash-merges, so a merged slice's branch stands where it was cut, and read
 * from there its diff fought the base the open slices were moved onto past
 * the merge. Its files are upstream's now, or abandoned with a pull request
 * closed unmerged; either way they are no longer the change set's to ship, so
 * the commit the graph is read from has them as its base does, and an open
 * branch may change one.
 *
 * A slice read from a branch cut before materialize kept a record of the cut
 * gets one when the branch's reflog has the cut (cutRecords), so the next
 * re-cut and the next rebuild read it as a branch cut after the record was
 * kept. Read from the branch's first commits instead, it gets none, and the
 * re-cut says what follows and names the rebuild that records the cut
 * (unrecordedCuts).
 *
 * @param {{issue: number, repoRoot: string, index?: number, packageMap?: object, home?: string, config?: object,
 *   settled?: Array<{index: number, pr: number, state: 'merged'|'closed', head?: string|null}>}} input
 * @param {Graphs} deps
 * @returns {Promise<{ok: boolean, graph: Graph|null, problems: Problem[], warnings: Problem[], changes: Change[], skipped: number[],
 *   settled?: Array<{index: number, pr: number, state: string, files: 'upstream'|'abandoned'}>,
 *   recorded?: Array<{index: number, commit: string, read: 'reflog'}>, unrecorded?: Unrecorded[],
 *   source?: {from: string, to: string, branch: string|null, committed: boolean, merged: boolean}}>}
 *   skipped: slices with no branch, kept as the change set has them; settled: slices kept as they are, and what became of
 *   their files; recorded: slices whose cut is recorded now, from the reflog; unrecorded: slices whose cut was read from
 *   their first commits and is not recorded; source.committed: a commit was put on the working branch
 */
export async function recut(input, deps) {
  const home = input.home ?? resolveHome();
  const config = input.config ?? (await load({ repoRoot: input.repoRoot, home }));
  const cwd = input.repoRoot;
  const refuse = (problems, changes = []) => ({ ok: false, graph: null, problems, warnings: [], changes, skipped: [] });
  const one = (detail, check = 're-cut') => refuse([{ check, detail }]);

  const graph = await deps.read(input.issue, { home });
  if (!graph) return one(`issue ${input.issue} has no slice graph`);

  // Where the branches are cut from a graph the person approved, and the
  // issue is still shipping it. After a merge or a rework the graph is not
  // the one shipping.
  //
  // Not in `sliced`, though a join runs there. The graph is a new cut waiting
  // for its approval — a join's, a split's — and the branches here were cut
  // from the one before it. A slice of the new cut can carry the name of a
  // branch cut for other files: one that keeps its pull request, or the name
  // a slice before it had. Read from that branch, a file the new cut gave the
  // slice, which the branch never changed, reads as given back, and leaves
  // the cut before anyone has seen it. Ownership and a joined slice's commits
  // catch some of those shapes, not all of them.
  const record = await readState(input.issue, { home });
  if (!MATERIALIZE_ELIGIBLE.includes(record.state)) {
    const where = `the graph is cut again from the slice branches in ${MATERIALIZE_ELIGIBLE.join(', ')}, where they are cut from the graph the person approved`;
    return one(
      record.state === 'sliced'
        ? `issue ${input.issue} is sliced: its graph is a cut waiting for the person's approval, and the branches here were cut ` +
            'from the one before it. A slice of the new cut can carry the name of a branch cut for other files, and reading it ' +
            `would change the cut before anyone approved it. So ${where}; in sliced, a branch's work is brought into the ` +
            'working branch by hand — git checkout <branch> -- <file> on it, and a commit'
        : `issue ${input.issue} is ${record.state}; ${where}`,
      'state',
    );
  }

  const chosen = input.index === undefined ? graph.slices : graph.slices.filter((entry) => entry.index === input.index);
  if (chosen.length === 0) return one(`there is no slice #${input.index}`);

  // What became of each settled slice's files, said once here and in the
  // result: a merged one's are upstream's, a closed one's abandoned.
  const settled = new Map((input.settled ?? []).filter((entry) => graph.slices.some((slice) => slice.index === entry.index)).map((entry) => [entry.index, entry]));
  const fate = (entry) => (entry.state === 'merged' ? "upstream's now" : 'abandoned');
  const asked = input.index === undefined ? undefined : settled.get(input.index);
  if (asked) {
    return one(
      `slice #${asked.index}'s pull request #${asked.pr} ${asked.state}: its record is kept as it is, and its files are ${fate(asked)}, ` +
        'so there is nothing to cut it again from',
      'settled',
    );
  }
  const open = chosen.filter((slice) => !settled.has(slice.index));
  if (open.length === 0) return one('every slice\'s pull request has merged or closed: there is nothing left to cut again', 'settled');

  const sourceBase = await sourceBaseOf(graph, { repoRoot: cwd, config });

  /** @type {Branch[]} */
  const branches = [];
  const skipped = [];
  for (const slice of open) {
    const tip = await commitOf(`refs/heads/${slice.branch}`, cwd);
    if (!tip) {
      // Asked for, or the only slice there is: nothing to cut it again from,
      // and what cuts it first — materialize, or the new cut it refuses for.
      if (input.index !== undefined || graph.slices.length === 1) {
        const below = await closedBelow(graph, slice, { repoRoot: cwd, sourceBase, settled });
        return one(
          `slice #${slice.index} has no branch ${slice.branch} here, so there is nothing to cut it again from; ` +
            (below ? newCut(slice, below, input.issue) : 'pdkit slice materialize cuts it first'),
        );
      }
      skipped.push(slice.index);
      continue;
    }
    const from = await measuredFrom(graph, slice, { repoRoot: cwd, sourceBase, tip, settled });
    if (!from.ok) return one(from.error);
    const own = (await changedPaths(from.commit, tip, { cwd, renames: false })).map((entry) => entry.path).sort();
    if (own.length === 0) {
      return one(`${slice.branch} changes nothing over ${shortSha(from.commit)}, where it stands, so slice #${slice.index} would have no files: that is a new cut, /pd:slice's`);
    }
    const root = slice.baseSlice === null ? from.commit : await mergeBase(sourceBase, tip, cwd);
    if (!root) return one(`${slice.branch} shares no history with ${sourceBase}`);
    branches.push({ slice, tip, from: from.commit, root, own });
  }
  if (branches.length === 0) {
    // What cuts them first: materialize, but for a slice it refuses to cut.
    const ways = [];
    const cut = [];
    for (const index of skipped) {
      const slice = /** @type {Slice} */ (open.find((entry) => entry.index === index));
      const below = await closedBelow(graph, slice, { repoRoot: cwd, sourceBase, settled });
      if (below) ways.push(newCut(slice, below, input.issue));
      else cut.push(`#${slice.index}`);
    }
    if (cut.length > 0) ways.unshift(`pdkit slice materialize cuts ${ways.length === 0 ? 'them' : cut.join(', ')}`);
    return one(`no slice has a branch here, so there is nothing to cut the graph again from; ${ways.join('; ')}`);
  }

  /** @type {Map<number, Cut>} */
  const cuts = new Map();
  for (const entry of branches) cuts.set(entry.slice.index, await readCut(entry, cwd));

  // Before ownership, which would call a stale branch's file one that moved
  // between slices — a new cut, approved again — when the new cut was.
  const stale = await strays(branches, cuts, { issue: input.issue, several: graph.slices.length > 1, cwd });
  if (stale.length > 0) return refuse(stale);

  const owned = ownership(graph, branches, { issue: input.issue, settled });
  if (owned.length > 0) return refuse(owned);

  // A branch is read as committed. The tree standing on one of them with a
  // change not committed, a new test not added, has work the cut will not
  // hold, and the round that made it is the one that thinks it is on record.
  /** @type {Problem[]} */
  const unread = [];
  const here = await currentBranch({ cwd });
  if (here && branches.some((entry) => entry.slice.branch === here)) {
    const pending = ((await git.trimmedOrNull(['status', '--porcelain'], { cwd })) ?? '').split('\n').filter((line) => line.trim() !== '');
    if (pending.length > 0) {
      unread.push({
        check: 'uncommitted',
        detail: `${here} has ${pending.length} change(s) in this tree not committed, which the re-cut does not read: commit them and cut again, or they stay off the graph`,
      });
    }
  }

  /** @type {Change[]} */
  const changes = branches.map((entry) => ({
    index: entry.slice.index,
    branch: entry.slice.branch,
    tip: entry.tip,
    gained: entry.own.filter((path) => !entry.slice.files.includes(path)),
    lost: entry.slice.files.filter((path) => !entry.own.includes(path)),
  }));

  // Where the change set is read from: the branch itself, for one slice; a
  // commit laying each branch over the working branch, for several.
  let ref = branches[0].slice.branch;
  let laid = null;
  if (graph.slices.length > 1) {
    laid = await layOver(graph, branches, { repoRoot: cwd, sourceBase, issue: input.issue, settled });
    if (!laid.ok) return refuse(laid.problems, changes);
    ref = laid.commit;
  }

  const collected = await facts({ issue: input.issue, repoRoot: cwd, home, config, packageMap: input.packageMap, ref });
  // Read from the commit, and named as the branch that holds it once it is on
  // it: the graph records where the change set lives, as a cut read from the
  // branch would.
  const read = laid ? { ...collected, refName: laid.working, branch: laid.working } : collected;

  const regrouped = regroup(branches, read);
  if (regrouped.problems.length > 0) return refuse(regrouped.problems, changes);

  const proposal = {
    strategy: graph.strategy,
    repo: graph.source.repo,
    whyDeviates: graph.hypothesis?.deviation ?? undefined,
    slices: graph.slices.map((slice) => {
      const entry = branches.find((each) => each.slice.index === slice.index);
      return {
        slug: slice.slug,
        title: slice.title,
        baseSlice: slice.baseSlice,
        whySeparate: slice.whySeparate,
        selfJustifying: slice.selfJustifying,
        whyApiWithImplementation: slice.whyApiWithImplementation,
        files: entry ? entry.own : slice.files,
        commits: regrouped.commits.get(slice.index) ?? slice.commits ?? null,
        ...(Array.isArray(slice.supersedes) && slice.supersedes.length > 0 ? { supersedes: slice.supersedes } : {}),
      };
    }),
  };

  const built = build({ issue: input.issue, proposal, facts: read, config, previous: graph, settled: [...settled.keys()] });
  if (!built.ok || !built.graph) return { ...built, warnings: [...unread, ...built.warnings], changes, skipped };
  const kept = [...settled.values()].map((entry) => ({ index: entry.index, pr: entry.pr, state: entry.state, files: entry.state === 'merged' ? 'upstream' : 'abandoned' }));

  // The working branch moves only once the cut is known to stand, and only
  // from where it was read: a commit made in between is not overwritten.
  if (laid?.committed) {
    const moved = await git.attempt(['update-ref', '-m', 'pdkit slice re-cut', `refs/heads/${laid.working}`, laid.commit, laid.before], { cwd });
    if (!moved.ok) return refuse([{ check: 'working-branch', detail: `${laid.working} moved while the re-cut ran, and was left where it is: ${moved.output}` }], changes);
  }

  const records = await cutRecords(branches, cuts, cwd);
  const unrecorded = unrecordedCuts(branches, cuts, changes, { issue: input.issue });
  const saved = await deps.save(forgetGivenBack(withRecords(built.graph, records), changes), { home });
  await appendJournal(
    {
      issue: input.issue,
      event: 'slices-recut',
      detail:
        `from ${branches.map((entry) => `#${entry.slice.index} ${entry.slice.branch} ${shortSha(entry.tip)}`).join(', ')}; ` +
        `source ${shortSha(graph.source.ref)} → ${shortSha(saved.source.ref)}${laid ? ` on ${laid.working}` : ''}` +
        changes
          .filter((change) => change.gained.length + change.lost.length > 0)
          .map((change) => `; #${change.index} ${[...change.gained.map((path) => `+${path}`), ...change.lost.map((path) => `-${path}`)].join(' ')}`)
          .join('') +
        [...records].map(([index, entry]) => `; #${index} cut recorded from its reflog, ${shortSha(entry.materialized.commit)}`).join('') +
        unrecorded.map((entry) => `; #${entry.index} cut not in its reflog, read from ${readFromBranch(entry)}: not recorded`).join('') +
        kept.map((entry) => `; #${entry.index} kept as it is, #${entry.pr} ${entry.state}`).join(''),
    },
    { home },
  );

  return {
    ...built,
    graph: saved,
    warnings: [...unread, ...built.warnings],
    changes,
    skipped,
    settled: kept,
    recorded: [...records].map(([index, entry]) => ({ index, commit: entry.materialized.commit, read: entry.read })),
    unrecorded,
    source: { from: graph.source.ref, to: saved.source.ref, branch: saved.source.branch ?? null, committed: Boolean(laid?.committed), merged: Boolean(laid?.merged) },
  };
}

/**
 * The commit a slice's branch is measured from, so that what it changes over
 * it is the slice and nothing below it.
 *
 * On the base branch, where the branch forks from it. Stacked, where it forks
 * from the branch below — or, when that branch was rebuilt since this one was
 * built on it, the commit of it this one was built on, as `materialized`
 * records it: forking from the rebuilt branch further down, it would carry
 * the slice below as it was, and read as changing its files.
 *
 * Stacked on a slice that merged or closed, the branch below is no longer
 * what the stack stands on, and may be gone. While this one still stands on
 * it, its diff starts where that branch ended: at the branch, at the head
 * its pull request was last pushed or read at, at the commit this one was
 * built on, or where its reflog set it on that branch. Once /pd:resume moved
 * it onto the base branch past the merge, it starts where it forks from that.
 * Whichever is nearest its tip is where it stands (graph.js, standingOf, which
 * every consumer asks), and a rebuild puts it back on the same commit. Where
 * nothing says where the slice below ended, refused with standingOf's
 * reason: measured from the fork with the base branch, the slice below's work
 * would be read as this one's, and taken in.
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {{repoRoot: string, sourceBase: string, tip: string, settled: Map<number, {index: number, pr: number, state: 'merged'|'closed', head?: string|null}>}} where
 * @returns {Promise<{ok: true, commit: string} | {ok: false, error: string}>}
 */
async function measuredFrom(graph, slice, where) {
  if (slice.baseSlice === null) {
    const fork = await mergeBase(where.sourceBase, where.tip, where.repoRoot);
    return fork ? { ok: true, commit: fork } : { ok: false, error: `${slice.branch} shares no history with ${where.sourceBase}` };
  }

  if (where.settled.has(slice.baseSlice)) {
    const standing = await standingOf(graph, slice, { repoRoot: where.repoRoot, sourceBase: where.sourceBase, settled: [...where.settled.values()], ref: where.tip });
    return standing.ok ? { ok: true, commit: standing.base } : { ok: false, error: standing.error };
  }
  const below = baseRefOf(graph, slice, graph.source.base);
  if (!(await commitOf(`refs/heads/${below}`, where.repoRoot))) {
    return { ok: false, error: `slice #${slice.index} stands on ${below}, the branch of slice #${slice.baseSlice}, which is not here` };
  }
  const fork = await mergeBase(`refs/heads/${below}`, where.tip, where.repoRoot);
  if (!fork) return { ok: false, error: `${slice.branch} shares no history with ${below}` };

  const recorded = slice.materialized?.base;
  const nearer = recorded && recorded !== fork && (await isAncestor(fork, recorded, where.repoRoot)) && (await isAncestor(recorded, where.tip, where.repoRoot));
  return { ok: true, commit: nearer ? recorded : fork };
}

/**
 * A branch read for a slice it was not cut for.
 *
 * After a join or a split is approved, a slice of the new cut can stand, until
 * it is cut, on a branch cut for other files: one that keeps its pull
 * request, or the name a slice before it had. Read as the slice, a file the
 * new cut gave it, which that branch never changed, read as given back and
 * left the cut; and a file the branch was cut with, which the new cut took
 * out of the slice, read as one a round added and came back in — in no slice
 * any more, no ownership rule saw it. Both without a word.
 *
 * So a file of the slice that the branch does not change is given back only
 * if a commit on the branch since it forked touched it, or its cut wrote it
 * (readCut): the cut survives a squash that folded the give-back away. And a
 * file the branch changes that the slice does not hold is taken in only if
 * the cut did not write it — a round added it. A re-cut takes what it gave
 * back out of the record of the cut, so a round that changes such a file
 * again adds it. With no record, the cut read from the branch's first commits
 * still has the file, and it is refused until the cut is recorded, which the
 * re-cut that dropped it said (unrecordedCuts).
 *
 * Every commit the reflog names would say more of a branch cut for other
 * files than its cut does: a rebuild put back leaves its commits there. So
 * only the commits on the branch now, and the cut.
 *
 * @param {Branch[]} branches
 * @param {Map<number, Cut>} cuts
 * @param {{issue: number, several: boolean, cwd: string}} context  several: the graph has more than one slice
 * @returns {Promise<Problem[]>}
 */
async function strays(branches, cuts, context) {
  /** @type {Problem[]} */
  const problems = [];
  for (const entry of branches) {
    const cut = /** @type {Cut} */ (cuts.get(entry.slice.index));
    const out = [];
    for (const path of entry.slice.files.filter((file) => !entry.own.includes(file))) {
      if (cut.files.has(path)) continue;
      if (await git.trimmedOrNull(['rev-list', '-1', `${entry.from}..${entry.tip}`, '--', path], { cwd: context.cwd })) continue;
      out.push(path);
    }
    const into = entry.own.filter((path) => !entry.slice.files.includes(path) && cut.files.has(path));
    if (out.length + into.length === 0) continue;
    problems.push({ check: 'stale', detail: staleDetail(entry, cut, { out, into }, context) });
  }
  return problems;
}

/**
 * The refusal of a branch read for a slice it was not cut for: what was
 * measured, where the cut was read, what reading the branch would do, and the
 * way on.
 *
 * The way on for a branch cut for other files is a rebuild for the slice. A
 * file of the slice the branch does not read as having can also be one a
 * round gave back where no commit shows it any more — a file the slice took
 * in after its cut, or any file, with the cut read from the branch — and
 * there the rebuild would put it back without a word: it reads a file at its
 * base as one nothing touched since the cut. Nothing here tells the two apart,
 * so the refusal names the cut by hand as well, for the person who knows what
 * the round did. So it does for a file the branch would take in when the cut
 * was read from its first commit: an amend folds a round's file into that
 * commit, and the commit still has a file a round gave back after a re-cut
 * dropped it, since no record is written from there to take the file out of.
 * There the rebuild alone is refused while the branch holds the later round's
 * change, which the change set lacks. Once the file is the slice's, the
 * rebuild records the cut, the same one the re-cut named when it recorded
 * none, and a file a re-cut drops leaves the record from then on.
 *
 * @param {Branch} entry
 * @param {Cut} cut
 * @param {{out: string[], into: string[]}} files  out: files of the slice it does not read as having; into: files it would take in
 * @param {{issue: number, several: boolean}} context
 * @returns {string}
 */
function staleDetail(entry, cut, files, context) {
  const { branch, index } = entry.slice;
  const { out, into } = files;
  const exact = cut.read !== 'branch';
  const it = (paths) => (paths.length === 1 ? 'it' : 'them');
  const facts = [
    ...(out.length > 0 ? [`no commit on it since it forks changes ${out.join(', ')}, which slice #${index} holds, and its cut did not write ${it(out)}`] : []),
    ...(into.length > 0 ? [`it was cut with ${into.join(', ')}, which slice #${index} ${exact ? 'no longer holds' : 'does not hold'}`] : []),
  ];
  const where = {
    record: "The cut is read from the slice's record of it",
    reflog: 'The cut is read from its reflog: the commits made on it right after it was set on its base',
    branch:
      `With no record of the cut and none in its reflog, the cut is read as ${firstCommits(cut.commits)} over its base, which an amend or a ` +
      'squash made in place folds later work into',
  }[cut.read];
  const would = [...(out.length > 0 ? [`drop ${out.join(', ')} from the cut`] : []), ...(into.length > 0 ? [`take ${into.join(', ')} back into it`] : [])];
  const rebuild = rebuildCommand(entry.slice, context.issue);

  const detail =
    `${branch} ${exact ? 'was not cut' : 'does not read as cut'} for slice #${index} as the graph has it: ${facts.join(', and ')}. ${where}. ` +
    'A join, a split or a cut set by hand can leave a slice on a branch cut for other files until the slice is cut, and read as the ' +
    `slice that branch would ${would.join(' and ')}. Cut the branch for the slice first — ${rebuild} — then cut again. If materialize finds ` +
    `work on the branch the cut does not hold, that work goes into the working branch by hand first, git checkout ${branch} -- <file> on it ` +
    'and a commit, and the cut is set again from there';
  if (out.length === 0 && exact) return detail;

  const byHand = (paths, change) =>
    `pdkit slice show --issue ${context.issue} --json > <cut.json>, ${paths.join(', ')} ${change}, and pdkit slice set --issue ${context.issue} ` +
    `--from <cut.json> --ref ${
      context.several
        ? `the working branch, once ${paths.join(', ')} ${paths.length === 1 ? 'is' : 'are'} brought into it with git checkout ${branch} -- ${paths.join(' ')} and a commit`
        : branch
    }`;
  const rounds = [
    ...(out.length > 0
      ? [
          `If a round on it gave ${out.join(', ')} back and a squash folded that away, ${out.length === 1 ? `${out[0]} leaves` : 'they leave'} ` +
            `slice #${index} by hand: ${byHand(out, `taken out of the slice's files${grouped(entry.slice) ? ' and its commits' : ''}`)}`,
        ]
      : []),
    ...(into.length > 0 && !exact
      ? [
          `If a round on it added ${into.join(', ')} and an amend or a squash folded ${it(into)} into that commit, or a round gave ` +
            `${into.join(', ')} back, a re-cut dropped ${it(into)} and a later round changed ${it(into)} again, ` +
            `${into.length === 1 ? `${into[0]} joins` : 'they join'} slice #${index} by hand: ` +
            byHand(into, `put in the slice's files${grouped(entry.slice) ? ' and in one of its commits' : ''}`),
          `Then a rebuild records the cut, so that a file a re-cut drops no longer reads as one the cut wrote: ${rebuild}`,
        ]
      : []),
  ];
  return `${detail}. ${rounds.join('. ')}`;
}

/**
 * The graph with each file a re-cut gave back taken out of its slice's record
 * of the cut (`materialized`): it is no longer the cut's, so a round that
 * changes it again adds it (strays), rather than reading as a branch cut for
 * another slice. A rebuild reads such a file at the commit the cut ended on
 * and where the branch forks, which still tells the cut from what came after.
 * Files the re-cut took in are not added: what a round added is no cut.
 *
 * @param {Graph} graph
 * @param {Change[]} changes
 * @returns {Graph}
 */
function forgetGivenBack(graph, changes) {
  const lost = new Map(changes.filter((change) => change.lost.length > 0).map((change) => [change.index, change.lost]));
  if (lost.size === 0) return graph;
  return {
    ...graph,
    slices: graph.slices.map((slice) => {
      const files = slice.materialized?.files;
      if (!lost.has(slice.index) || !files || typeof files !== 'object') return slice;
      const kept = Object.fromEntries(Object.entries(files).filter(([path]) => !lost.get(slice.index).includes(path)));
      return { ...slice, materialized: { ...slice.materialized, files: kept } };
    }),
  };
}

/**
 * What a branch's cut wrote, read where it is kept best.
 *
 * The slice's record of the cut (`materialized`). On a branch cut before
 * materialize kept one, the cut as the branch's reflog has it (loggedCut): the
 * commits it was made with, before a squash folded a give-back away or an
 * amend folded a round in. With neither, the branch's first commit over where
 * it forks — one per group, for a slice cut into commits — as a rebuild reads
 * it: the cut as long as nothing was folded into it. The re-cut reads it so,
 * and records none from there (cutRecords).
 *
 * @param {Branch} entry
 * @param {string} cwd
 * @returns {Promise<Cut>}
 */
async function readCut(entry, cwd) {
  const recorded = entry.slice.materialized;
  if (recorded?.files && typeof recorded.files === 'object') {
    return { read: 'record', files: new Set(Object.keys(recorded.files)), commit: recorded.commit ?? null, base: recorded.base ?? null };
  }

  const groups = Array.isArray(entry.slice.commits) && entry.slice.commits.length > 0 ? entry.slice.commits.length : 1;
  const paths = async (base, end) => new Set((await changedPaths(base, end, { cwd, renames: false })).map((item) => item.path));
  const logged = await loggedCut(entry, groups, cwd);
  if (logged) return { read: 'reflog', files: await paths(logged.base, logged.commit), ...logged };

  const commits = ((await git.trimmedOrNull(['rev-list', '--reverse', `${entry.from}..${entry.tip}`], { cwd })) ?? '').split('\n').filter(Boolean);
  if (commits.length === 0) return { read: 'branch', files: new Set(), commit: null, base: entry.from, commits: 0 };
  const count = Math.min(groups, commits.length);
  return { read: 'branch', files: await paths(entry.from, commits[count - 1]), commit: commits[count - 1], base: entry.from, commits: count };
}

/**
 * The cut as the branch's reflog has it: the commits made on the branch right
 * after it was set on its base, each on the one before, up to one per group.
 *
 * Materialize cuts a branch by setting it on its base — git logs `branch:
 * Created from …`, or `branch: Reset to …` for a rebuild — and committing each
 * group onto it. Git keeps those commits and their entries until it expires
 * them, whatever a squash or an amend did to the branch since. Read from the
 * newest such start on the base: a branch created from a ref that already
 * held the work, as a fresh clone checks one out, was not cut there. A reset
 * is no start, even onto a newer base, as a branch rebuilt by hand is moved:
 * what is committed after it folds in the rounds before it, and the record
 * written from it would claim them as the cut's. The cut read is then the
 * branch's first, which can name files the branch has since given up.
 *
 * Null where the reflog does not have the cut: none in a fresh clone, or
 * expired; no commit on the start; a cut undone since, the branch reset to a
 * commit it had before the start — as materialize puts a branch back when a
 * rebuild stops partway, its first commits already made, which would read as
 * a cut that never stood. A reset to the start itself is a squash made in
 * place, and undoes nothing.
 *
 * @param {Branch} entry
 * @param {number} groups
 * @param {string} cwd
 * @returns {Promise<{commit: string, base: string, commits: number}|null>}
 */
async function loggedCut(entry, groups, cwd) {
  const moves = await reflog(`refs/heads/${entry.slice.branch}`, { cwd });
  if (!moves) return null;

  for (const [at, start] of moves.entries()) {
    if (!/^branch: (Created from|Reset to) /.test(start.subject)) continue;
    if (!(await isAncestor(start.commit, entry.from, cwd))) continue;

    // Newest first: what came before the start, and after it in order.
    const before = new Set(moves.slice(at + 1).map((move) => move.commit));
    const after = moves.slice(0, at).reverse();
    if (after.some((move) => move.subject.startsWith('reset: moving to ') && move.commit !== start.commit && before.has(move.commit))) return null;

    let commit = start.commit;
    let made = 0;
    for (const move of after.slice(0, groups)) {
      if (move.parents.length !== 1 || move.parents[0] !== commit) break;
      commit = move.commit;
      made += 1;
    }
    return made > 0 ? { commit, base: start.commit, commits: made } : null;
  }
  return null;
}

/**
 * A record of the cut (`materialized`) for each slice on a branch cut before
 * materialize kept one, whose cut the re-cut read from the branch's reflog:
 * the cut as it was made. The slice's own files only, as materialize records
 * them, each with its blob where the cut ended: a file the cut has outside
 * the slice is no cut of the slice's. Written with the graph, once, so the
 * next re-cut and the next rebuild read the branch as one cut after the
 * record was kept: a file given back leaves the record (forgetGivenBack), and
 * a squash or an amend made later moves nothing they read as the cut.
 *
 * None from the branch's first commits, the reading without the reflog. An
 * amend or a squash may have folded a round into them, and a record would
 * make that claim permanent, where the reading stays one: a rebuild, which
 * cuts the branch again, records the cut as it makes it. The re-cut says so
 * instead, and names that rebuild (unrecordedCuts).
 *
 * @param {Branch[]} branches
 * @param {Map<number, Cut>} cuts
 * @param {string} cwd
 * @returns {Promise<Map<number, Recorded>>}
 */
async function cutRecords(branches, cuts, cwd) {
  /** @type {Map<number, Recorded>} */
  const records = new Map();
  for (const entry of branches) {
    const cut = cuts.get(entry.slice.index);
    if (!cut || cut.read !== 'reflog' || !cut.commit || !cut.base) continue;
    const files = entry.slice.files.filter((path) => cut.files.has(path));
    if (files.length === 0) continue;
    const found = await entriesAt(cut.commit, files, { cwd });
    if (found === null) continue;
    records.set(entry.slice.index, {
      read: 'reflog',
      materialized: { commit: cut.commit, base: cut.base, files: Object.fromEntries(files.map((path) => [path, found.get(path)?.blob ?? null])) },
    });
  }
  return records;
}

/**
 * Each slice whose cut the re-cut read from the branch's first commits,
 * neither a record nor the reflog having it, and recorded none (cutRecords):
 * a line saying so, what follows, and the way that records the cut.
 *
 * Those commits still say the cut wrote a file a round gave back and a re-cut
 * dropped, with no record to take it out of (forgetGivenBack). Once a later
 * round changes it again, the branch reads as cut for other files, and the
 * re-cut is refused (strays) until the cut is recorded. A rebuild where the
 * branch stands records it, as materialize records every cut it makes, and
 * right after the re-cut the change set holds what the branch does. Once a
 * later round changed the file the rebuild is refused for that change, and
 * the re-cut's refusal names the file taken in by hand before the same
 * rebuild (staleDetail).
 *
 * Named: the files this re-cut dropped that those commits wrote. Any other it
 * dropped, a commit on the branch touched; changed again, it reads as a
 * round's addition, and is taken in.
 *
 * @param {Branch[]} branches
 * @param {Map<number, Cut>} cuts
 * @param {Change[]} changes
 * @param {{issue: number}} context
 * @returns {Unrecorded[]}
 */
function unrecordedCuts(branches, cuts, changes, context) {
  /** @type {Unrecorded[]} */
  const unrecorded = [];
  for (const entry of branches) {
    const cut = cuts.get(entry.slice.index);
    if (!cut || cut.read !== 'branch' || !cut.commit) continue;
    const read = { commit: cut.commit, commits: cut.commits ?? 1 };
    const lost = changes.find((change) => change.index === entry.slice.index)?.lost ?? [];
    const dropped = lost.filter((path) => cut.files.has(path));
    const follows =
      dropped.length > 0
        ? `${dropped.join(', ')}, given back and dropped here, ${dropped.length === 1 ? 'is' : 'are'} refused if a later round changes ` +
          `${dropped.length === 1 ? 'it' : 'them'} again`
        : `A file ${read.commits === 1 ? 'that commit' : 'those commits'} wrote, given back and dropped by a re-cut, is refused if a later ` +
          'round changes it again';
    unrecorded.push({
      index: entry.slice.index,
      ...read,
      dropped,
      detail:
        `#${entry.slice.index} has no record of its cut, and its reflog does not have it: the cut read from ${readFromBranch(read)}, is not ` +
        `recorded. ${follows}, until a rebuild where the branch stands records the cut: ${rebuildCommand(entry.slice, context.issue)}`,
    });
  }
  return unrecorded;
}

/**
 * The commits a cut read from the branch was, as the notice and the journal
 * name them.
 *
 * @param {{commit: string, commits: number}} cut
 * @returns {string}
 */
function readFromBranch(cut) {
  return `${firstCommits(cut.commits)} over its base, ${cut.commits === 1 ? '' : 'ending on '}${shortSha(cut.commit)}`;
}

/**
 * The graph with each record cutRecords made on the slice it is for, where the
 * slice has none.
 *
 * @param {Graph} graph
 * @param {Map<number, Recorded>} records
 * @returns {Graph}
 */
function withRecords(graph, records) {
  if (records.size === 0) return graph;
  return {
    ...graph,
    slices: graph.slices.map((slice) => {
      const made = records.get(slice.index);
      return made && !slice.materialized ? { ...slice, materialized: made.materialized } : slice;
    }),
  };
}

/**
 * What reading each branch for its own files would get wrong: a file one
 * branch changes that the graph gives another slice. Each slice's files come
 * from its own branch, so the change on the other one would leave the change
 * set without a word, and a file that moved between slices is a new cut. One
 * problem per file and branch, naming both and why.
 *
 * A file no slice has is taken by the one branch that changes it — a test a
 * reviewer asked for, say. Changed on two branches, it is refused as well.
 * So is a file of a slice whose pull request merged or closed: it is
 * upstream's now, or abandoned, and an open slice may change it again.
 *
 * @param {Graph} graph
 * @param {Branch[]} branches
 * @param {{issue: number, settled: Map<number, unknown>}} context
 * @returns {Problem[]}
 */
function ownership(graph, branches, context) {
  const { issue } = context;
  /** @type {Problem[]} */
  const problems = [];
  const ownerOf = new Map(graph.slices.filter((slice) => !context.settled.has(slice.index)).flatMap((slice) => slice.files.map((file) => [file, slice])));
  const branchOf = new Map(branches.map((entry) => [entry.slice.index, entry]));
  const below = (lower, upper) => lower.index !== upper.index && chainTo(graph, upper.index).some((entry) => entry.index === lower.index);

  /** @type {Map<string, Branch>} */
  const taken = new Map();
  for (const entry of branches) {
    const here = `${entry.slice.branch} (#${entry.slice.index})`;
    for (const path of entry.own) {
      const owner = ownerOf.get(path) ?? null;
      if (owner === null) {
        const first = taken.get(path);
        if (first) {
          problems.push({
            check: 'shared',
            detail: `${path}, in no slice, is changed on ${first.slice.branch} (#${first.slice.index}) and on ${here}: one slice takes a file, so keep it on one branch, and cut again`,
          });
        } else {
          taken.set(path, entry);
        }
        continue;
      }
      if (owner.index === entry.slice.index) continue;

      if (below(entry.slice, owner)) {
        problems.push({
          check: 'stacked',
          detail:
            `${here} changes ${path}, which is #${owner.index}'s, stacked on it: the pull request below would carry a change of the ` +
            `one above. Move the change to ${owner.branch}, and cut again`,
        });
      } else if (below(owner, entry.slice)) {
        problems.push({
          check: 'stacked',
          detail:
            `${here} changes ${path}, which is #${owner.index}'s, below it: it stands on an earlier ${owner.branch}, rebuilt since, ` +
            `or holds a fix of the slice below. Restack it — pdkit slice cascade --issue ${issue} --from ${owner.index} — or move the ` +
            `fix to ${owner.branch}, and cut again`,
        });
      } else if (branchOf.get(owner.index)?.own.includes(path)) {
        problems.push({
          check: 'shared',
          detail:
            `${path} is changed on ${here} and on ${owner.branch} (#${owner.index}), whose file it is: each slice's files come from ` +
            `its own branch, so the change on ${entry.slice.branch} would be dropped. Keep the change on one branch, and cut again`,
        });
      } else {
        problems.push({
          check: 'moved',
          detail:
            `${path} is #${owner.index}'s, and ${here} changes it${branchOf.has(owner.index) ? `, while ${owner.branch} no longer does` : ''}: ` +
            'a file that moved between slices is a new cut — /pd:slice, approved again',
        });
      }
    }
  }
  return problems;
}

/**
 * The commits of each slice published as several, with its files as its
 * branch has them now: a file given back leaves its group, and a file added
 * joins the one group of its layer, as a commit per layer is what such a
 * slice is. A group left with nothing, and an added file no one group's layer
 * takes, are the person's to place, through the cut by hand.
 *
 * @param {Branch[]} branches
 * @param {{files: Array<{path: string, layer: string}>}} collected
 * @returns {{commits: Map<number, Array<{subject: string, files: string[]}>>, problems: Problem[]}}
 */
function regroup(branches, collected) {
  const layerOf = new Map(collected.files.map((file) => [file.path, file.layer]));
  const commits = new Map();
  /** @type {Problem[]} */
  const problems = [];
  const byHand = 'pdkit slice show --json into a file, its commits edited, and pdkit slice set --from it with --ref the branch';

  for (const entry of branches) {
    const groups = entry.slice.commits;
    if (!Array.isArray(groups) || groups.length === 0) continue;

    const regrouped = groups.map((group) => ({ subject: group.subject, files: group.files.filter((path) => entry.own.includes(path)) }));
    for (const [position, group] of regrouped.entries()) {
      if (group.files.length === 0) {
        problems.push({
          check: 'commits',
          detail: `${entry.slice.branch} gives back every file of commit ${position + 1} of slice #${entry.slice.index} ("${group.subject}"): a commit with nothing in it is a cut to make by hand — ${byHand}`,
        });
      }
    }

    for (const path of entry.own.filter((file) => !groups.some((group) => group.files.includes(file)))) {
      const layer = layerOf.get(path) ?? 'other';
      const fits = regrouped.filter((group) => group.files.some((file) => (layerOf.get(file) ?? 'other') === layer));
      if (fits.length === 1) {
        fits[0].files.push(path);
        fits[0].files.sort();
      } else {
        problems.push({
          check: 'commits',
          detail:
            `${path}, which ${entry.slice.branch} adds, is ${layer}, and ${fits.length === 0 ? 'no' : fits.length} commit${fits.length === 1 ? '' : 's'} ` +
            `of slice #${entry.slice.index} ${fits.length === 0 ? 'is' : 'are'} of that layer: which one takes it is yours to say — ${byHand}`,
        });
      }
    }
    commits.set(entry.slice.index, regrouped);
  }
  return { commits, problems };
}

/**
 * The commit a graph of several slices is read from: the working branch, with
 * each branch's version of its slice's files laid over it.
 *
 * The working branch is where the change set lives, and where the files of a
 * slice with no branch yet still are. The commit goes on it, so the change set
 * the graph records stays a commit a branch holds. A file the working branch
 * changed since the cut, that a slice's branch holds otherwise, is two
 * branches changing one file, and refused.
 *
 * Its base is chosen so that each slice's diff from the change set is its
 * branch's own diff, which is what lets a rebuild apply where the branch
 * stands. The working branch forks where the work began, a slice's branch
 * where it was materialized or moved since, often far apart. Where upstream
 * changed none of the files laid between the two, the commit sits on the
 * working branch alone. Otherwise it is a merge: the working branch, and the
 * commit the slices' branches fork from, whose tree it starts from with the
 * working branch's own changes kept, so the change set is measured from where
 * the branches stand. Branches on bases upstream changed a laid file between
 * are refused: one change set has one base, and moving a branch onto another
 * is /pd:resume's.
 *
 * A settled slice's files, those no open branch changes, are as that base has
 * them: upstream's merge of it, where the branches were moved past it, or the
 * file before the slice, which is no longer the change set's to ship. They
 * hold no base to anything, so nothing is refused for them.
 *
 * @param {Graph} graph
 * @param {Branch[]} branches
 * @param {{repoRoot: string, sourceBase: string, issue: number, settled: Map<number, Settled>}} where
 * @returns {Promise<{ok: true, commit: string, working: string, before: string, committed: boolean, merged: boolean} | {ok: false, problems: Problem[]}>}
 */
async function layOver(graph, branches, where) {
  const cwd = where.repoRoot;
  const fail = (check, detail) => ({ ok: false, problems: [{ check, detail }] });

  const named = graph.source.branch ?? (graph.source.refName && graph.source.refName !== 'HEAD' ? graph.source.refName.replace(/^refs\/heads\//, '') : null);
  const working = named && (await commitOf(`refs/heads/${named}`, cwd)) ? named : null;
  if (!working) {
    return fail(
      'working-branch',
      `the graph was cut from ${shortSha(graph.source.ref)}, on no branch here, and with several slices the branches' files are laid over ` +
        `the branch the change set was read from. Put a branch on it and set the graph from that branch once: pdkit slice show --json into a ` +
        `file, then pdkit slice set --issue ${where.issue} --from it --ref <the branch>`,
    );
  }
  if (graph.slices.some((slice) => slice.branch === working)) {
    return fail('working-branch', `the change set was read from ${working}, the branch of one slice of ${graph.slices.length}: set the graph from the working branch first`);
  }
  const holder = (await worktrees(cwd)).find((tree) => tree.branch === working);
  if (holder) {
    return fail('working-branch', `${working} is checked out in ${holder.path}, and the re-cut puts a commit on it: check out a slice's branch there, and cut again`);
  }

  const before = /** @type {string} */ (await commitOf(`refs/heads/${working}`, cwd));
  const workFork = await mergeBase(where.sourceBase, before, cwd);
  if (!workFork) return fail('working-branch', `${working} shares no history with ${where.sourceBase}`);

  // Each path a branch lays, from that branch: what it changes, and the files
  // of its slice it gave back, which go back to the base with it.
  /** @type {Map<string, Branch>} */
  const layer = new Map();
  for (const entry of branches) for (const path of new Set([...entry.own, ...entry.slice.files])) layer.set(path, entry);
  const pathsOf = (entry) => [...layer].filter(([, owner]) => owner === entry).map(([path]) => path);
  const settledPaths = [...new Set(graph.slices.filter((slice) => where.settled.has(slice.index)).flatMap((slice) => slice.files))].filter((path) => !layer.has(path));
  const kept = (await changedPaths(workFork, before, { cwd, renames: false }))
    .map((entry) => entry.path)
    .filter((path) => !layer.has(path) && !settledPaths.includes(path));

  for (const entry of branches) {
    const since = await differingPaths(graph.source.ref, before, pathsOf(entry), { cwd });
    if (!since || since.length === 0) continue;
    const apart = await differingPaths(before, entry.tip, since, { cwd });
    if (apart && apart.length > 0) {
      return fail(
        'shared',
        `${apart.join(', ')} changed on ${working} since the cut, and ${entry.slice.branch} holds ${apart.length === 1 ? 'it' : 'them'} otherwise: ` +
          `the change set and the branch both moved. Keep one — ${entry.slice.branch}'s brought into ${working}, or ${working}'s onto ` +
          `${entry.slice.branch} — and cut again`,
      );
    }
  }

  // The base the change set is measured from: where the working branch forks,
  // when it agrees with every branch on the files laid; else where the
  // branches fork, newest first, when it agrees with them and with the
  // working branch on what is kept from it.
  const forks = [...new Set(branches.map((entry) => entry.root))].filter((fork) => fork !== workFork);
  const later = [];
  for (const fork of forks) if (await isAncestor(workFork, fork, cwd)) later.push(fork);
  const candidates = [workFork, ...(await newestFirst(later, cwd))];

  let base = null;
  let disagreement = null;
  for (const candidate of candidates) {
    disagreement = await disagreeing(candidate, { branches, pathsOf, kept, workFork, cwd });
    if (!disagreement) {
      base = candidate;
      break;
    }
  }
  if (!base) {
    const { candidate, path, entry } = /** @type {{candidate: string, path: string, entry: Branch|null}} */ (disagreement);
    const owner = graph.slices.find((slice) => slice.files.includes(path));
    const unread = !entry && owner && branches.every((each) => each.slice.index !== owner.index) && owner.branch ? owner : null;
    return fail(
      'base',
      entry
        ? `upstream changed ${path} between ${shortSha(candidate)} and ${shortSha(entry.from)}, where ${entry.slice.branch} stands: the ` +
            `branches stand on bases that file changed between, and one change set has one base. Bring them onto one — /pd:resume's ` +
            'job — and cut again'
        : `upstream changed ${path} between ${shortSha(workFork)}, where ${working} forks, and ${shortSha(candidate)}, where the ` +
            `slices' branches stand, and the re-cut reads it from ${working}${owner ? `, as #${owner.index}'s` : ''}: ` +
            (unread
              ? await readingOf(graph, unread, where)
              : `bring ${working} onto ${shortSha(candidate)} first, git merge ${shortSha(candidate)} on it, and cut again`),
    );
  }

  // The tree: the working branch's, or the base's with what the working branch
  // keeps carried onto it, and each branch's files over it.
  const start = base === workFork ? before : base;
  /** @type {Map<string, {mode: string, blob: string}>} */
  const entries = new Map();
  const removed = [];
  const take = async (rev, paths) => {
    const found = (await entriesAt(rev, paths, { cwd })) ?? new Map();
    for (const path of paths) {
      const entry = found.get(path);
      if (entry) entries.set(path, entry);
      else removed.push(path);
    }
  };
  if (base !== workFork) await take(before, kept);
  for (const entry of branches) await take(entry.tip, pathsOf(entry));
  await take(base, settledPaths);

  const tree = await writeTree(start, entries, removed, cwd);
  if (base === workFork && tree === (await git.trimmedOrNull(['rev-parse', `${before}^{tree}`], { cwd }))) {
    return { ok: true, commit: before, working, before, committed: false, merged: false };
  }

  const parents = base === workFork ? [before] : [before, base];
  const message = [
    'chore: the change set as the slice branches hold it',
    '',
    `Each slice's files, laid over ${working} by pdkit slice re-cut from:`,
    ...branches.map((entry) => `  #${entry.slice.index} ${entry.slice.branch} ${shortSha(entry.tip)}`),
    ...(parents.length > 1 ? ['', `Measured from ${shortSha(base)}, where the branches stand, with ${working}'s own changes kept.`] : []),
    ...(settledPaths.length > 0
      ? ['', `The files of ${graph.slices.filter((slice) => where.settled.has(slice.index)).map((slice) => `#${slice.index}`).join(', ')}, whose pull requests merged or closed, as the base has them.`]
      : []),
  ].join('\n');
  const made = await git.result(['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message], { cwd });
  if (!made.ok) return fail('working-branch', `the commit on ${working} could not be made: ${made.stderr.trim()}`);

  return { ok: true, commit: made.stdout.trim(), working, before, committed: true, merged: parents.length > 1 };
}

/**
 * How the re-cut comes to read a slice whose branch it did not, in the
 * refusal of a base one of that slice's files decides — the one way that
 * works, as measured, where the refusal named two whatever was true of the
 * slice. Its branch here, not asked for: `--all` reads it. No branch here:
 * cut first, which `--all` cannot do — by materialize, or, where materialize
 * refuses the first cut, by the new cut its refusal names (closedBelow).
 *
 * @param {Graph} graph
 * @param {Slice} slice  one whose branch the re-cut did not read
 * @param {{repoRoot: string, sourceBase: string, issue: number, settled: Map<number, Settled>}} where
 * @returns {Promise<string>}
 */
async function readingOf(graph, slice, where) {
  if (await commitOf(`refs/heads/${slice.branch}`, where.repoRoot)) return `cut #${slice.index} again from its branch too, with --all`;
  const below = await closedBelow(graph, slice, where);
  return below ? newCut(slice, below, where.issue) : `materialize it first, pdkit slice materialize --issue ${where.issue} --slice ${slice.index}, and cut again`;
}

/**
 * The first file laid or kept that a candidate base holds otherwise than the
 * commit it is measured from — where a slice's branch starts, or, for what is
 * kept from the working branch, where that forks. Null when it agrees on all.
 *
 * @param {string} candidate
 * @param {{branches: Branch[], pathsOf: (entry: Branch) => string[], kept: string[], workFork: string, cwd: string}} where
 * @returns {Promise<{candidate: string, path: string, entry: Branch|null}|null>}
 */
async function disagreeing(candidate, where) {
  for (const entry of where.branches) {
    const apart = await differingPaths(candidate, entry.from, where.pathsOf(entry), { cwd: where.cwd });
    if (apart === null || apart.length > 0) return { candidate, path: apart?.[0] ?? where.pathsOf(entry)[0], entry };
  }
  if (candidate === where.workFork) return null;
  const apart = await differingPaths(candidate, where.workFork, where.kept, { cwd: where.cwd });
  return apart === null || apart.length > 0 ? { candidate, path: apart?.[0] ?? where.kept[0], entry: null } : null;
}

/**
 * A tree: `start`'s, with each entry put in and each removed path taken out,
 * written through an index of its own so neither the checkout nor its index
 * is touched.
 *
 * @param {string} start
 * @param {Map<string, {mode: string, blob: string}>} entries
 * @param {string[]} removed
 * @param {string} cwd
 * @returns {Promise<string>}
 */
async function writeTree(start, entries, removed, cwd) {
  const directory = await mkdtemp(join(tmpdir(), 'pdkit-recut-'));
  const options = { cwd, env: { ...process.env, GIT_INDEX_FILE: join(directory, 'index') } };
  try {
    await git.text(['read-tree', start], options);
    const added = [...entries].flatMap(([path, entry]) => ['--cacheinfo', `${entry.mode},${entry.blob},${path}`]);
    if (added.length > 0) await git.text(['update-index', '--add', ...added], options);
    if (removed.length > 0) await git.text(['update-index', '--force-remove', '--', ...removed], options);
    return (await git.text(['write-tree'], options)).trim();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * @param {string} ref
 * @param {string} cwd
 * @returns {Promise<string|null>}
 */
async function commitOf(ref, cwd) {
  const sha = await git.trimmedOrNull(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd });
  return sha === null || sha === '' ? null : sha;
}

/**
 * @param {string} left
 * @param {string} right
 * @param {string} cwd
 * @returns {Promise<string|null>}
 */
async function mergeBase(left, right, cwd) {
  const sha = await git.trimmedOrNull(['merge-base', left, right], { cwd });
  return sha === null || sha === '' ? null : sha;
}

/**
 * @param {string} ancestor
 * @param {string} descendant
 * @param {string} cwd
 * @returns {Promise<boolean>}
 */
function isAncestor(ancestor, descendant, cwd) {
  return git.succeeds(['merge-base', '--is-ancestor', ancestor, descendant], { cwd });
}
