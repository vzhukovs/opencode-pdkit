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
// graph model: everything about a slice graph that neither reads nor writes
// the file it is stored in. Topology (merge order, chains, dependents), the
// diff a slice is and its digest, and where a slice stands: the ref it is
// built on and measured against (standingOf), which every consumer asks.
//
// Storing the graph stays with lib/slice.js, its one writer. This file is a
// leaf of the package: every module under lib/slice/ may import it directly.

import { digest } from '../evidence.js';
import * as git from '../git.js';
import { changedPaths, reflog, resolveBase } from '../repo.js';

/** @typedef {import('../slice.js').Graph} Graph */
/** @typedef {import('../slice.js').Slice} Slice */

/**
 * A slice whose pull request merged or closed, as lib/pr.js reads prs.json
 * (settledSlices) and a command or a module outside lib/slice/ hands it over:
 * lib/pr.js reads the graph, so lib/slice/ cannot read prs.json back. `head`
 * is the commit its branch was last pushed or read at.
 *
 * @typedef {{index: number, pr: number, state: 'merged'|'closed', head?: string|null}} Settled
 */

/**
 * Where a slice stands, and what it is measured against: one answer.
 *
 * `base` is both: the ref or commit a slice is built on and its diff is
 * measured from. `kind` says which it is: the base branch, resolved; the
 * branch below, for a slice stacked on one whose pull request is open; or,
 * stacked on one that merged or closed, the commit the slice stands on, with
 * `below`, the slice below and what became of it, and `onBase`, whether that
 * commit is on the base branch — so that a pull request against the base
 * branch carries the slice's own commits alone.
 *
 * Refused (`ok: false`) only where a slice stacked on a settled one cannot be
 * told apart from the slice below it: `error` says what is missing and how to
 * supply it.
 *
 * `baseBranch` is the base branch `onBase` was measured against, resolved.
 * `cut` is whether the slice's branch is here: false for one not cut, whose
 * `base` is where a first cut would stand (uncutAboveClosed says where there
 * is none).
 *
 * @typedef {{ok: true, base: string, kind: 'base'|'stacked'} |
 *   {ok: true, base: string, kind: 'settled', below: Settled, onBase: boolean, baseBranch: string, cut: boolean} |
 *   {ok: false, kind: 'settled', below: Settled, error: string}} Standing
 */

/**
 * How much a git call here that reads output may print. A diff is not a status
 * line: the cap has to hold a real change set, binary hunks included.
 */
const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * The diff a slice is, in the one form everything uses.
 *
 * Every flag here is load-bearing:
 *
 *   --binary        an icon or a snapshot in the slice must survive `git apply`
 *   --no-renames    a rename names two paths; keeping one would carry the new
 *                   file and leave the old one behind (see repo.changedPaths)
 *   base...ref      what the branch added, not what the base gained meanwhile
 *
 * They are here rather than at each call site because the digest of this output
 * is what preflight compares against — two callers with different flags would
 * produce a mismatch that reads as a stale verification.
 *
 * @param {{repoRoot: string, base: string, ref?: string, files: string[], git?: (args: string[], cwd: string) => Promise<string>}} input
 * @returns {Promise<string>}
 */
export async function sliceDiff(input) {
  if (input.files.length === 0) return '';

  const run = input.git ?? ((args, cwd) => git.text(args, { cwd, maxBuffer: MAX_BUFFER }));
  return run(
    ['diff', '--binary', '--no-renames', `${input.base}...${input.ref ?? 'HEAD'}`, '--', ...input.files],
    input.repoRoot,
  );
}

/**
 * Digest of a slice diff, in the form receipts already use.
 *
 * @param {string} diff
 * @returns {string}
 */
export function digestOf(diff) {
  return digest(diff);
}

/**
 * Merge order: every slice after the one it is based on, ties by index.
 *
 * @param {Array<{index: number, baseSlice: number|null}>} slices
 * @returns {{order: number[], cycle: number[]}} cycle is empty when the graph is a forest
 */
export function mergeOrder(slices) {
  const remaining = new Map(slices.map((slice) => [slice.index, slice]));
  const order = [];

  let progressed = true;
  while (remaining.size > 0 && progressed) {
    progressed = false;
    for (const [index, slice] of [...remaining].sort((left, right) => left[0] - right[0])) {
      if (slice.baseSlice !== null && remaining.has(slice.baseSlice)) continue;
      order.push(index);
      remaining.delete(index);
      progressed = true;
    }
  }

  return { order, cycle: [...remaining.keys()].sort((left, right) => left - right) };
}

/**
 * The base ref a slice branches from, as the graph declares it: its structure.
 * Where the slice stands, and what it is measured against, is standingOf's —
 * once the slice below merged or closed the two differ.
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {string} baseBranch
 * @returns {string}
 */
export function baseRefOf(graph, slice, baseBranch) {
  if (slice.baseSlice === null) return baseBranch;

  const parent = graph.slices.find((entry) => entry.index === slice.baseSlice);
  if (!parent) throw new Error(`slice ${slice.index} is based on #${slice.baseSlice}, which is not in the graph`);
  return parent.branch;
}

/**
 * The ref a slice is diffed against and built on, when nothing below it has
 * merged or closed: `baseRefOf`, resolved. The rest of the answer is
 * standingOf's, which every consumer asks; this is its first half.
 *
 * A stacked slice bases on a local branch, and that is correct — it is ours
 * and exists nowhere else. The base branch is the other case, and here the
 * local copy is the wrong ref, for the reason repo.resolveBase gives. Until
 * this went through the same resolver as preflight, verify took its digest
 * against a local `main` 43 commits behind while preflight took its own
 * against `upstream/main`, so a branch rebased onto upstream read as a stale
 * verification that re-verifying could never refresh. Found on a live run.
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {{repoRoot: string, config?: object}} options
 * @returns {Promise<string>}
 */
async function resolvedBaseOf(graph, slice, options) {
  if (slice.baseSlice !== null) return baseRefOf(graph, slice, graph.source.base);
  return sourceBaseOf(graph, options);
}

/**
 * Where a slice stands, and what it is measured against — the one answer
 * verify, preflight and its e2e-stability, drift, the files a stack ships,
 * the cascade, the base a pull request opens against, the re-cut, the
 * rebuild and a join all take, so that no two of them can disagree.
 *
 * On the base branch, or stacked on a slice whose pull request is open, it is
 * resolvedBaseOf, as before. Stacked on one that merged or closed (`settled`,
 * which lib/pr.js reads from prs.json and the caller hands over), the branch
 * below is no longer the stack's, and may be gone: a merged slice's work is
 * upstream's, under another commit when it was squashed, and a closed one's
 * will not land. Taken as the base, it had verify refuse a slice /pd:resume
 * had moved onto upstream past the merge, preflight and drift read upstream's
 * commits as the slice's own, and `pr create` refuse it with the advice to
 * merge the slice below first. So the slice stands where its branch does
 * (standsOnSettled), and `onBase` says whether that commit is on the base
 * branch, which is where a pull request against the base branch carries the
 * slice's own commits alone: moved there past the merge, or merged with a
 * commit that keeps the slice below's own. Measured, not assumed: either merge
 * method reads true. With no branch yet (`cut` false), the slice is cut on the
 * base branch, which holds a merged slice's work, and stands there — unless
 * the slice below closed without merging, where the base branch does not hold
 * the work the cut approved stands it on, and nothing is cut
 * (uncutAboveClosed).
 *
 * Refused where nothing says where the slice below ended — its branch gone,
 * no head on record that this branch holds, no commit this one was recorded
 * as built on, and no reflog that sets it on the slice below — while this
 * branch, measured from where it forks from the base branch, changes the
 * slice below's files. There it may still stand on the slice below, whose work
 * would read as its own: a re-cut took it in without a word.
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {{repoRoot: string, config?: object, settled?: Settled[], sourceBase?: string, ref?: string}} options
 *   ref: where the slice's branch is, when not its name in the graph — the branch its pull request is on, a commit
 * @returns {Promise<Standing>}
 */
export async function standingOf(graph, slice, options) {
  const below = slice.baseSlice === null ? undefined : (options.settled ?? []).find((entry) => entry.index === slice.baseSlice);
  if (!below) {
    return { ok: true, base: await resolvedBaseOf(graph, slice, options), kind: slice.baseSlice === null ? 'base' : 'stacked' };
  }

  const run = { cwd: options.repoRoot };
  const sourceBase = options.sourceBase ?? (await sourceBaseOf(graph, options));
  const tip = await git.trimmedOrNull(['rev-parse', '--verify', '--quiet', `${options.ref ?? `refs/heads/${slice.branch}`}^{commit}`], run);
  if (!tip) return { ok: true, base: sourceBase, kind: 'settled', below, onBase: true, baseBranch: sourceBase, cut: false };

  const stands = await standsOnSettled(graph, slice, { repoRoot: options.repoRoot, sourceBase, tip, head: below.head ?? null });
  if (!stands.commit) return { ok: false, kind: 'settled', below, error: `${slice.branch} shares no history with ${sourceBase}` };

  if (!stands.evidence) {
    const lower = graph.slices.find((entry) => entry.index === below.index);
    const carried = (await changedPaths(stands.commit, tip, { cwd: options.repoRoot, renames: false }))
      .map((entry) => entry.path)
      .filter((path) => lower?.files.includes(path));
    if (carried.length > 0) {
      return { ok: false, kind: 'settled', below, error: unknownBelow(graph, slice, { below, sourceBase, carried }) };
    }
  }

  return {
    ok: true,
    base: stands.commit,
    kind: 'settled',
    below,
    onBase: await git.succeeds(['merge-base', '--is-ancestor', stands.commit, sourceBase], run),
    baseBranch: sourceBase,
    cut: true,
  };
}

/**
 * Whether a slice has nowhere to be cut: stacked on one whose pull request
 * closed without merging, and not cut here, as standingOf answered.
 *
 * A first cut above a merged slice is made on the base branch, which holds
 * that slice's work. Above a closed one the base branch does not, and the cut
 * approved stands the slice on work that will not land: cut on the base
 * branch it would go without it, a cut nobody approved, and no other place
 * is the approval's either. What it carries is a new cut's to decide.
 * materialize refuses to cut it, verify to build it as stacked, preflight
 * and the re-cut's refusals name the new cut where they named materialize,
 * and lib/publishing.js refuses its pull request, which `pdkit next` names —
 * each from this one answer.
 *
 * @param {Standing} standing
 * @returns {boolean}
 */
export function uncutAboveClosed(standing) {
  return standing.ok && standing.kind === 'settled' && standing.below.state === 'closed' && !standing.cut;
}

/**
 * Where a slice stacked on one whose pull request merged or closed stands.
 *
 * The slice below is upstream's now, or abandoned, and its branch is no
 * longer what the stack stands on; it may be gone. While this branch still
 * stands on it, that is where it ended: at the branch, at the head its pull
 * request was last pushed or read at, at the commit this one was built on, or
 * where its reflog set it on the slice below (setOnBelow). Once /pd:resume
 * moved it onto the base branch past the merge, it is where it forks from
 * that. The nearest of them to the branch's tip is where it stands: a re-cut
 * measures the slice's own changes from it, and a rebuild puts the branch
 * back on it, so the two cannot disagree.
 *
 * `evidence` is false when the fork with the base branch is all there is:
 * nothing then says the slice below ended there rather than above it.
 *
 * @param {Graph} graph
 * @param {Slice} slice  stacked on the settled slice
 * @param {{repoRoot: string, sourceBase: string, tip: string, head?: string|null}} where  head: the settled slice's, from its pull request
 * @returns {Promise<{commit: string|null, evidence: boolean}>}
 */
async function standsOnSettled(graph, slice, where) {
  const options = { cwd: where.repoRoot };
  const lowerBranch = baseRefOf(graph, slice, graph.source.base);
  const below = await git.trimmedOrNull(['rev-parse', '--verify', '--quiet', `refs/heads/${lowerBranch}^{commit}`], options);
  const fork = (left) => git.trimmedOrNull(['merge-base', left, where.tip], options);

  const onBase = await fork(where.sourceBase);
  const evidence = [below ? await fork(below) : null];
  for (const commit of [where.head, slice.materialized?.base, await setOnBelow(slice, { lowerBranch, tip: where.tip, repoRoot: where.repoRoot })]) {
    if (commit && (await git.succeeds(['merge-base', '--is-ancestor', commit, where.tip], options))) evidence.push(commit);
  }
  const found = evidence.filter(Boolean);
  const [nearest] = await newestFirst([...new Set([onBase, ...found].filter(Boolean))], where.repoRoot);
  return { commit: nearest ?? null, evidence: found.length > 0 };
}

/**
 * Where the stacked branch's reflog set it on the slice below, when that is
 * still where it stands: the commit of its newest start, read as the re-cut
 * reads a cut there (recut.js, loggedCut).
 *
 * Materialize sets a stacked branch on the branch below by name, which git
 * logs as `branch: Created from <that branch>`, or `Reset to` it. Only a start
 * that names the slice below's branch counts: a branch a fresh clone checks
 * out from a ref that already holds the work, or one set on a commit, says
 * nothing of where the slice below ended. And only while nothing since moved
 * the branch but commits on it — of one parent each — and resets that keep the
 * start under it, as a squash in place does. A rebase, a merge, a start of any
 * other kind since, or a reset to a commit from before the start, and the
 * start is no longer where the branch stands: restacked on a newer slice
 * below, measured from the start, that slice's fixes would read as this one's.
 *
 * Null where the reflog does not have it, as in a fresh clone or once git
 * expired it.
 *
 * @param {Slice} slice
 * @param {{lowerBranch: string, tip: string, repoRoot: string}} where
 * @returns {Promise<string|null>}
 */
async function setOnBelow(slice, where) {
  const moves = await reflog(`refs/heads/${slice.branch}`, { cwd: where.repoRoot });
  const at = (moves ?? []).findIndex((move) => /^branch: (Created from|Reset to) /.test(move.subject));
  if (!moves || at === -1) return null;

  const start = moves[at];
  const named = start.subject.replace(/^branch: (Created from|Reset to) /, '').replace(/^refs\/heads\//, '');
  if (named !== where.lowerBranch) return null;

  const earlier = new Set(moves.slice(at + 1).map((move) => move.commit));
  for (const move of moves.slice(0, at)) {
    if (/^commit( \(amend\))?: /.test(move.subject) && move.parents.length === 1) continue;
    if (move.subject.startsWith('reset: moving to ') && !earlier.has(move.commit)) {
      if (await git.succeeds(['merge-base', '--is-ancestor', start.commit, move.commit], { cwd: where.repoRoot })) continue;
    }
    return null;
  }
  return start.commit;
}

/**
 * The refusal of a slice whose slice below's end nothing records: what was
 * looked for, what the branch changes, and the two ways to say where it is.
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {{below: Settled, sourceBase: string, carried: string[]}} where
 * @returns {string}
 */
function unknownBelow(graph, slice, where) {
  const { below } = where;
  const lowerBranch = baseRefOf(graph, slice, graph.source.base);
  return (
    `where slice #${below.index} ended is not known here: ${lowerBranch} is not here, or shares no history with ${slice.branch}; #${below.pr} has no head on record that ` +
    `${slice.branch} holds, and neither slice #${slice.index}'s record nor its branch's reflog says where it was set on #${below.index}. ` +
    `Measured from where ${slice.branch} forks from ${where.sourceBase}, it changes ${where.carried.join(', ')}, slice #${below.index}'s, ` +
    `so it may still stand on #${below.index}, whose work would read as #${slice.index}'s. Say where #${below.index} ended: ` +
    `pdkit pr refresh ${below.pr} records the head #${below.pr} was last at, which counts once ${slice.branch} holds it; ` +
    `or git branch ${lowerBranch} <the commit #${slice.index} stands on>`
  );
}

/**
 * Commits ordered so that one comes before every commit it descends from:
 * on one line of history, the newest first.
 *
 * @param {string[]} commits
 * @param {string} cwd
 * @returns {Promise<string[]>}
 */
export async function newestFirst(commits, cwd) {
  const sorted = [...commits];
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      if (await git.succeeds(['merge-base', '--is-ancestor', sorted[i], sorted[j]], { cwd })) [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
    }
  }
  return sorted;
}

/**
 * The graph's base branch, resolved the way preflight resolves it.
 *
 * @param {Graph} graph
 * @param {{repoRoot: string, config?: object}} options
 * @returns {Promise<string>}
 */
export async function sourceBaseOf(graph, options) {
  return (await resolveBase({ cwd: options.repoRoot, base: graph.source.base, config: options.config })).ref;
}

/**
 * Slices that have to be applied before this one, base first.
 *
 * @param {Graph} graph
 * @param {number} index
 * @returns {Slice[]}
 */
export function chainTo(graph, index) {
  const byIndex = new Map(graph.slices.map((slice) => [slice.index, slice]));
  const chain = [];

  let current = byIndex.get(index);
  const seen = new Set();
  while (current) {
    if (seen.has(current.index)) throw new Error(`slice ${index} sits in a cycle`);
    seen.add(current.index);
    chain.unshift(current);
    current = current.baseSlice === null ? undefined : byIndex.get(current.baseSlice);
  }

  return chain;
}

/**
 * The files a slice ships, by path: those the graph gives it and every slice
 * it stands on — a stacked branch carries them, and what runs on it drives
 * them — and, once its branch is cut, every other path that branch changes
 * over where it stands (standingOf): a file a round of review added without
 * the graph being cut again ships all the same. Before the cut, `ref` is
 * null, and the slice will be cut with the files the graph gives it.
 *
 * Not a slice whose pull request merged or closed (`settled`), nor any below
 * it. A merged slice's files are upstream's now, and a series of the e2e is
 * not asked to run again for upstream's changes, a merged slice's among them;
 * a closed one's are abandoned, and no pull request of the stack ships them.
 * Neither is the change set's to ship any more, as the re-cut reads them.
 * Where the slice stands cannot be told (standingOf refused), its changes are
 * read from where its branch forks from the base branch, the wider reading:
 * a series asked to hold one file too many is a run made again, and one file
 * too few a series standing for code it never drove.
 *
 * What a series of the codified e2e has to have run on, as the branch holds
 * them, for preflight's `e2e-stability` and `pdkit next` alike: one answer for
 * both, so the step named and the check refused cannot disagree.
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {{repoRoot: string, config?: object, ref?: string|null, settled?: Settled[]}} options  `ref`: the slice's branch
 * @returns {Promise<string[]>}
 */
export async function filesShipped(graph, slice, options) {
  const settled = new Set((options.settled ?? []).map((entry) => entry.index));
  const shipping = [];
  for (const entry of chainTo(graph, slice.index).reverse()) {
    if (settled.has(entry.index)) break;
    shipping.push(entry);
  }
  const declared = shipping.flatMap((entry) => entry.files);

  let changed = [];
  if (options.ref) {
    const standing = await standingOf(graph, slice, { ...options, ref: options.ref });
    const from = standing.ok ? standing.base : await sourceBaseOf(graph, options);
    changed = (await changedPaths(from, options.ref, { cwd: options.repoRoot, renames: false })).map((entry) => entry.path);
  }
  return [...new Set([...declared, ...changed])].sort();
}

/**
 * Slices stacked on a slice, directly or through others.
 *
 * @param {Graph} graph
 * @param {number} index
 * @returns {number[]}
 */
export function dependentsOf(graph, index) {
  const found = new Set();

  let grew = true;
  while (grew) {
    grew = false;
    for (const slice of graph.slices) {
      if (slice.baseSlice === null || found.has(slice.index)) continue;
      if (slice.baseSlice === index || found.has(slice.baseSlice)) {
        found.add(slice.index);
        grew = true;
      }
    }
  }

  return [...found].sort((left, right) => left - right);
}

/**
 * The slice, if its branch has been cut — the thing that decides whether a
 * verification should read the branch or the change set.
 *
 * @param {Graph} graph
 * @param {number} index
 * @param {string} repoRoot
 * @returns {Promise<Slice|null>} null when the slice has no branch yet
 */
export async function branchOf(graph, index, repoRoot) {
  const target = graph.slices.find((entry) => entry.index === index);
  if (!target?.branch) return null;

  const exists = await git.succeeds(['rev-parse', '--verify', '--quiet', `refs/heads/${target.branch}`], { cwd: repoRoot });
  return exists ? target : null;
}
