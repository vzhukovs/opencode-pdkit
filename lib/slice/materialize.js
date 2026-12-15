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
// part that turns the cut into branches: materializing a slice, rebuilding
// what is stacked on it, and joining slices back together.
//
// A slice is a BASE PLUS A SET OF FILES, not a set of commits. Verification is
// step one of the /pd:pr flow — before branches exist, before the squash — so
// the commits of a slice are not available to apply. The diff restricted to its
// files is, and it is also what materializing the slice applies back, and what
// `--from-pr` will substitute for a published diff.
//
// Reading and writing the graph, and verifyBranch(), which does both, arrive
// as parameters (Graphs below): they live in lib/slice.js, which re-exports
// this file, and importing them back would be a cycle. The graph model comes
// from ./graph.js and build() from ./draft.js, directly.

import { load, resolveHome } from '../config.js';
import * as git from '../git.js';
import { append as appendJournal } from '../journal.js';
import { slugify } from '../ids.js';
import { changedPaths, entriesAt } from '../repo.js';
import { ABOVE_SETTLED, JOIN_ELIGIBLE, MATERIALIZE_ELIGIBLE, read as readState } from '../state.js';
import { validateCommit } from '../upstream.js';
import { build } from './draft.js';
import { dependentsOf, digestOf, mergeOrder, sliceDiff, sourceBaseOf, standingOf, uncutAboveClosed } from './graph.js';
import { apply } from './verify.js';

/** @typedef {import('../slice.js').Graph} Graph */
/** @typedef {import('../slice.js').Slice} Slice */
/** @typedef {import('../slice.js').Problem} Problem */
/** @typedef {import('../slice.js').Facts} Facts */
/** @typedef {import('./graph.js').Settled} Settled */
/** @typedef {import('./graph.js').Standing} Standing */

/**
 * What materializing and joining need from lib/slice.js, handed over by its
 * facade.
 *
 * `save` is among them on purpose: the graph keeps one writer, and a join
 * stores its result through it rather than through a second one.
 *
 * @typedef {object} Graphs
 * @property {(issue: number, options?: {home?: string}) => Promise<Graph|null>} read
 * @property {(graph: Graph, options: {home?: string}) => Promise<Graph>} save
 * @property {(input: object) => Promise<{ok: boolean, graph?: Graph, error?: string}>} verifyBranch
 */

/**
 * How much a git call here that reads output may print. A diff is not a status
 * line: the cap has to hold a real change set, binary hunks included.
 */
const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Merge slices into one, published as one commit per slice it was made from.
 *
 * The way back from a cut that should not have been made, once it is out.
 * One issue opened three pull requests that only worked together, and the
 * reviewer asked for one pull request with three commits. Re-cutting with
 * `slice set` would lose which pull requests the new one replaces, and the
 * numbers of the slices that move.
 *
 * What it refuses is drift. A slice branch that review has moved away from the
 * change set holds work the graph does not, and joining from the change set
 * would drop it without a word. Each joined slice's files are compared, blob by
 * blob, between its branch and the source, and any difference is named.
 *
 * Every rule `slice set` holds is held here, because the result goes through
 * build(): the joined slice is a proposal like any other.
 *
 * What a joined slice's branch changes is read from where it stands
 * (graph.js, standingOf), with `settled` as the command read it from
 * prs.json: above a slice whose pull request merged or closed, the branch
 * below may be gone, and the commits over it are no longer this slice's.
 *
 * @param {{issue: number, indexes: number[], repoRoot: string, facts: Facts, slug?: string, title?: string, config?: object, home?: string,
 *   settled?: Settled[]}} input
 * @param {Graphs} deps
 * @returns {Promise<{ok: boolean, graph: Graph|null, problems: Problem[], warnings: Problem[]}>}
 */
export async function joinSlices(input, deps) {
  const { read, save } = deps;
  const home = input.home ?? resolveHome();
  const config = input.config ?? (await load({ repoRoot: input.repoRoot, home }));
  const refuse = (detail, check = 'join') => ({ ok: false, graph: null, problems: [{ check, detail }], warnings: [] });

  const graph = await read(input.issue, { home });
  if (!graph) return refuse(`issue ${input.issue} has no slice graph`);

  const record = await readState(input.issue, { home });
  if (!JOIN_ELIGIBLE.includes(record.state)) {
    return refuse(`issue ${input.issue} is ${record.state}; slices are joined from ${JOIN_ELIGIBLE.join(', ')}`);
  }

  const wanted = [...new Set(input.indexes)];
  if (wanted.length < 2) return refuse('joining takes two slices or more');
  const unknown = wanted.filter((index) => !graph.slices.some((slice) => slice.index === index));
  if (unknown.length > 0) return refuse(`there is no slice ${unknown.map((index) => `#${index}`).join(', ')}`);

  const { order } = mergeOrder(graph.slices);
  const joined = order.filter((index) => wanted.includes(index)).map((index) => graph.slices.find((slice) => slice.index === index));

  // Where the joined slice stands: on whatever the first of them stood on,
  // and nothing else outside the set.
  const outside = [...new Set(joined.map((slice) => slice.baseSlice).filter((base) => base !== null && !wanted.includes(base)))];
  if (outside.length > 1) {
    return refuse(`slices ${wanted.map((index) => `#${index}`).join(', ')} stand on different slices (${outside.map((index) => `#${index}`).join(', ')}); join those too, or join fewer`);
  }

  /** @type {Problem[]} */
  const drift = [];
  const commits = [];
  /** @type {Array<{branch: string, files: string[]}>} */
  const moved = [];
  for (const entry of joined) {
    const found = await subjectsOf(graph, entry, { repoRoot: input.repoRoot, config, ref: input.facts.ref, settled: input.settled });
    drift.push(...found.problems);
    commits.push(...found.commits);
    if (found.moved.length > 0) moved.push({ branch: entry.branch, files: found.moved });
  }
  if (moved.length > 0) drift.push(await bringIn(graph, moved, { ...input, state: record.state }));
  if (drift.length > 0) return { ok: false, graph: null, problems: drift, warnings: [] };

  const first = Math.min(...wanted);
  const renumber = new Map();
  let next = 1;
  for (const slice of graph.slices) {
    if (wanted.includes(slice.index)) {
      if (slice.index === first) renumber.set(slice.index, next++);
    } else {
      renumber.set(slice.index, next++);
    }
  }
  for (const index of wanted) renumber.set(index, renumber.get(first));

  const workingSlug = String(input.facts.branch ?? '').split('/').pop() ?? '';
  const slug = slugify(input.slug ?? (workingSlug || joined.map((slice) => slice.slug).join('-')));
  const supersedes = joined.map((slice) => slice.pr).filter((number) => Number.isInteger(number));

  const slices = [];
  for (const slice of graph.slices) {
    if (wanted.includes(slice.index) && slice.index !== first) continue;

    if (slice.index === first) {
      slices.push({
        slug,
        title: String(input.title ?? joined.map((entry) => entry.title).filter(Boolean).join('; ')),
        files: joined.flatMap((entry) => entry.files),
        baseSlice: outside.length === 1 ? renumber.get(outside[0]) : null,
        whySeparate: `joined from ${joined.map((entry) => `#${entry.index}`).join(', ')}: one change across layers, which no part of stands alone`,
        selfJustifying: 'yes — every layer of the change, one commit each',
        whyApiWithImplementation: joined.map((entry) => entry.whyApiWithImplementation).find(Boolean),
        commits,
        ...(supersedes.length > 0 ? { supersedes } : {}),
      });
      continue;
    }

    slices.push({
      slug: slice.slug,
      title: slice.title,
      files: slice.files,
      baseSlice: slice.baseSlice === null ? null : renumber.get(slice.baseSlice),
      whySeparate: slice.whySeparate,
      selfJustifying: slice.selfJustifying,
      whyApiWithImplementation: slice.whyApiWithImplementation,
      commits: slice.commits ?? null,
    });
  }

  const built = build({
    issue: input.issue,
    facts: input.facts,
    config,
    previous: graph,
    proposal: { strategy: graph.strategy, repo: graph.source.repo, whyDeviates: graph.hypothesis?.deviation ?? undefined, slices },
  });
  if (!built.ok || !built.graph) return built;

  const saved = await save(built.graph, { home });
  await appendJournal(
    {
      issue: input.issue,
      event: 'slices-joined',
      detail:
        `${joined.map((entry) => `#${entry.index}`).join(' + ')} → #${renumber.get(first)} ${saved.slices.find((entry) => entry.index === renumber.get(first))?.branch ?? ''}` +
        `${supersedes.length > 0 ? `, replacing ${supersedes.map((number) => `#${number}`).join(', ')}` : ''}`,
    },
    { home },
  );

  return { ...built, graph: saved };
}

/**
 * The commits one slice brings into a join, and whether its branch drifted.
 *
 * A slice with commits brings them. One without brings a single commit, under
 * the subject its branch was published with — the oldest commit the branch has
 * over its base, since review fixes come after it. A slice that was never
 * materialized has no subject to bring, and says so.
 *
 * Drift is named file by file, with what the join would do to it; how to
 * bring the work into the change set is said once for the join (bringIn).
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {{repoRoot: string, config: object, ref: string, settled?: Settled[]}} where
 * @returns {Promise<{commits: Array<{subject: string, files: string[]}>, problems: Problem[], moved: string[]}>}
 *   moved: the files the branch holds otherwise than the change set, its own and those in no slice
 */
async function subjectsOf(graph, slice, where) {
  const exists = slice.branch && (await git.succeeds(['rev-parse', '--verify', '--quiet', `refs/heads/${slice.branch}`], { cwd: where.repoRoot }));

  if (!exists) {
    if (slice.commits?.length) return { commits: slice.commits, problems: [], moved: [] };
    return {
      commits: [],
      problems: [
        {
          check: 'join',
          detail: `slice #${slice.index} has no branch to take its commit subject from; join it with slice set and a "commits" proposal instead`,
        },
      ],
      moved: [],
    };
  }

  /** @type {Problem[]} */
  const problems = [];
  const moved = [];
  const blob = async (rev, file) => (await git.text(['rev-parse', '--verify', '--quiet', `${rev}:${file}`], { cwd: where.repoRoot, maxBuffer: MAX_BUFFER }).catch(() => '')).trim();

  for (const file of slice.files) {
    if ((await blob(slice.branch, file)) !== (await blob(where.ref, file))) {
      moved.push(file);
      problems.push({
        check: 'drift',
        detail: `${file} on ${slice.branch} is not what the change set has: review moved the branch, and joining from the change set would drop that`,
      });
    }
  }

  // `where.ref` is the change set's; the slice's branch is its own name here.
  const standing = await standingOf(graph, slice, { repoRoot: where.repoRoot, config: where.config, settled: where.settled });
  if (!standing.ok) return { commits: [], problems: [...problems, { check: 'join', detail: standing.error }], moved };
  const base = standing.base;
  const outside = (await changedPaths(base, slice.branch, { cwd: where.repoRoot, renames: false }))
    .map((entry) => entry.path)
    .filter((file) => !slice.files.includes(file));
  if (outside.length > 0) {
    moved.push(...outside);
    problems.push({ check: 'drift', detail: `${slice.branch} changes ${outside.join(', ')}, which is in no slice, and the join would leave it out` });
  }

  if (slice.commits?.length) return { commits: slice.commits, problems, moved };

  const subjects = (await git.text(['log', '--reverse', '--format=%s', `${base}..${slice.branch}`], { cwd: where.repoRoot, maxBuffer: MAX_BUFFER })).split('\n').filter(Boolean);
  if (subjects.length === 0) {
    problems.push({ check: 'join', detail: `${slice.branch} has no commits over ${base}` });
    return { commits: [], problems, moved };
  }

  return { commits: [{ subject: subjects[0], files: slice.files }], problems, moved };
}

/**
 * How a join refused for drift gets the work into the change set it reads,
 * said once for every branch that drifted.
 *
 * `slice re-cut --all` lays each slice's files from its branch over the
 * working branch, and takes a file a branch added into its slice; the join
 * then reads the working branch again. It runs where the branches stand cut
 * from the graph the person approved. In `sliced`, where a join can also run,
 * the graph is a new cut waiting for its approval, and the re-cut does not
 * run there (lib/slice/recut.js says why): the files are brought in by hand,
 * one `git checkout` per branch, and a file in no slice is placed by the cut.
 * With no working branch here the re-cut has nothing to lay over either.
 *
 * @param {Graph} graph
 * @param {Array<{branch: string, files: string[]}>} moved
 * @param {{issue: number, indexes: number[], repoRoot: string, slug?: string, title?: string, state: string}} context
 * @returns {Promise<Problem>}
 */
async function bringIn(graph, moved, context) {
  const named = graph.source.branch ?? (graph.source.refName && graph.source.refName !== 'HEAD' ? graph.source.refName.replace(/^refs\/heads\//, '') : null);
  const working = named && (await git.succeeds(['rev-parse', '--verify', '--quiet', `refs/heads/${named}`], { cwd: context.repoRoot })) ? named : null;
  const again =
    `pdkit slice join --issue ${context.issue} --slices ${context.indexes.join(',')}${working ? ` --ref ${working}` : ''}` +
    `${context.slug !== undefined || context.title !== undefined ? ', with the same --slug and --title' : ''}`;

  if (working && MATERIALIZE_ELIGIBLE.includes(context.state)) {
    return {
      check: 'drift',
      detail:
        `bring each branch's work into the change set, then join again: pdkit slice re-cut --issue ${context.issue} --all lays each ` +
        `slice's files from its branch over ${working}, and takes a file a branch added into its slice; then ${again}`,
    };
  }

  return {
    check: 'drift',
    detail:
      'bring each branch\'s work into the change set by hand, then join again: ' +
      `${moved.map((entry) => `on ${working ?? 'the working branch'}, \`git checkout ${entry.branch} -- ${entry.files.join(' ')}\``).join('; ')}, and a commit; ` +
      `then ${again}. A file in no slice goes into one by the cut, pdkit slice set` +
      (context.state === 'sliced' ? '. pdkit slice re-cut does not run in sliced, where the graph waits for its approval' : ''),
  };
}

/**
 * Build a branch for a slice: base, apply, one commit — or one per group when
 * the slice has `commits`, in their order, each with its own subject.
 *
 * The working branch is left alone. Materializing is additive — if the graph
 * turns out to be wrong, there is nothing to undo except deleting branches, and
 * the change set it was cut from is still exactly where it was.
 *
 * Refuses before the human has approved the graph, by the same argument that
 * makes gate.open consult the state machine rather than its caller: a rule
 * enforced by whoever remembers to check it is not a rule.
 *
 * An existing branch is taken as it is when it matches the slice, and rebuilt
 * with `force` — unless it holds work the change set does not (see unkept),
 * which no flag rebuilds over: the refusal names the cut again from where the
 * work is, after which the rebuild keeps it. A rebuild that stops partway puts
 * the branch back where it was. What the cut put on the branch, and the commit
 * it was built on, are recorded on the slice (`materialized`), for the next
 * rebuild to tell the cut from what came after.
 *
 * A first cut is built on the base as it is now. A rebuild is built where the
 * branch already stands (standingBase), so it reshapes the branch and moves it
 * nowhere: built on the base as it is today, it rebased the branch as well, and
 * on every issue with a pull request open that no longer applied. Moving a
 * slice onto a newer upstream is /pd:resume's, slice by slice, on purpose.
 *
 * `settled` names the slices whose pull requests merged or closed, as lib/pr.js
 * reads them: one of them has nothing to cut, and one stacked on them stands
 * where it stands now, not on a branch below that is no longer the stack's —
 * and, cut for the first time, is cut on the base branch, which holds a
 * merged slice's work. Above a slice closed without merging it is not cut at
 * all: the base branch does not hold the work the cut approved stands it on,
 * and the refusal names a new cut, as `pr create` and `pdkit next` do. A
 * branch already cut there is taken or rebuilt where it stands. graph.js's
 * standingOf answers all of it, as it answers every other consumer.
 *
 * @param {{issue: number, index: number, repoRoot: string, subject?: string, force?: boolean, graph?: Graph, home?: string, config?: object,
 *   settled?: Settled[]}} input
 * @param {Graphs} deps
 * @returns {Promise<{ok: boolean, branch?: string, base?: string, onto?: string, created?: boolean, rebuilt?: boolean, adopted?: boolean, commits?: number, error?: string, work?: Work[]}>}
 *   base: what the slice stands on — the ref it declares, or above a settled slice where it stands; onto: the commit the branch was built on
 */
export async function materialize(input, deps) {
  const { read, save } = deps;
  const home = input.home ?? resolveHome();
  const config = input.config ?? (await load({ repoRoot: input.repoRoot, home }));

  const graph = input.graph ?? (await read(input.issue, { home }));
  if (!graph) return { ok: false, error: `issue ${input.issue} has no slice graph` };

  const target = graph.slices.find((entry) => entry.index === input.index);
  if (!target) return { ok: false, error: `there is no slice #${input.index}` };

  const record = await readState(input.issue, { home });
  if (!MATERIALIZE_ELIGIBLE.includes(record.state)) {
    return {
      ok: false,
      error:
        `issue ${input.issue} is ${record.state}; branches are cut from ${MATERIALIZE_ELIGIBLE.join(', ')}. ` +
        'The graph goes to a human before it goes to branches',
    };
  }

  // A slice whose pull request merged or closed has nothing to cut: its work
  // is upstream's now, or abandoned, and its record is kept as it is.
  const done = (input.settled ?? []).find((entry) => entry.index === target.index);
  if (done) {
    return { ok: false, error: `slice #${target.index}'s pull request #${done.pr} ${done.state}: its record is kept as it is, and there is no branch to cut for it` };
  }

  // A slice with commits carries its own subjects; one without takes the one
  // it is given. Either way every subject is checked before anything moves.
  const groups =
    Array.isArray(target.commits) && target.commits.length > 0
      ? target.commits
      : [{ subject: String(input.subject ?? ''), files: target.files }];

  for (const group of groups) {
    const validated = validateCommit({ subject: group.subject, trailers: { 'Signed-off-by': ['pending'] } });
    if (validated.problems.length > 0) {
      return { ok: false, error: `commit subject${groups.length > 1 ? ` "${group.subject}"` : ''}: ${validated.problems.join('; ')}` };
    }
  }

  // Tracked changes only, on the same reasoning as the working-tree preflight
  // check: an untracked scratch file is not going to be committed here — the
  // commit takes the index, and the index is what `git apply` staged — while a
  // modified tracked file could be carried in or make the patch conflict.
  const dirty = (await git.text(['status', '--porcelain'], { cwd: input.repoRoot, maxBuffer: MAX_BUFFER }))
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('??'));

  if (dirty.length > 0) {
    return {
      ok: false,
      error:
        `the working tree has ${dirty.length} uncommitted change(s); materializing would carry them into the slice branch:\n` +
        dirty.map((line) => `  ${line}`).join('\n'),
    };
  }

  // A graph cut again from a slice's own branch records that branch's commit,
  // and a rebuild then moves the branch off it: the commit stays on no branch,
  // and git may prune it weeks later, while the pull request is still open.
  // Read from the branch again, the graph has a change set git holds.
  if (!(await git.succeeds(['cat-file', '-e', `${graph.source.ref}^{commit}`], { cwd: input.repoRoot }))) {
    return {
      ok: false,
      error:
        `the change set the graph was cut from, ${shortSha(graph.source.ref)}, is not in this repository. Cut the graph again ` +
        `from the slice branches, which hold the work: pdkit slice re-cut --issue ${input.issue} --slice ${target.index}`,
    };
  }

  const sourceBase = await sourceBaseOf(graph, { repoRoot: input.repoRoot, config });
  const standing = await standingOf(graph, target, { repoRoot: input.repoRoot, config, settled: input.settled, sourceBase });
  if (!standing.ok) return { ok: false, error: standing.error };
  // Cut on the base branch as a first cut above a merged slice is, it went
  // without the work the cut approved stands it on, and `pr create` opened it
  // there: a cut nobody approved.
  if (uncutAboveClosed(standing)) {
    const { below, baseBranch } = /** @type {Extract<Standing, {kind: 'settled', ok: true}>} */ (standing);
    return {
      ok: false,
      error:
        `slice #${target.index} is stacked on #${below.index}, whose pull request #${below.pr} closed without merging: its work will not land, ` +
        `and cut on ${baseBranch}, ${target.branch} would go without the work it was cut to stand on, so it is not cut. ` +
        `What slice #${target.index} carries is a new cut: /pd:${ABOVE_SETTLED.closed} ${input.issue}, approved again`,
    };
  }
  const settledBelow = standing.kind === 'settled' ? standing.below : undefined;
  const baseRef = standing.base;
  const diff = await sliceDiff({ repoRoot: input.repoRoot, base: sourceBase, ref: graph.source.ref, files: target.files });

  const already = await git.succeeds(['rev-parse', '--verify', '--quiet', `refs/heads/${target.branch}`], { cwd: input.repoRoot });

  // Where the branch is built: where it stands, for a rebuild; the base as it
  // is now, for a first cut.
  const onto = already
    ? await standingBase(target, standing, { repoRoot: input.repoRoot })
    : await git.trimmedOrNull(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`], { cwd: input.repoRoot });
  if (!onto) {
    return {
      ok: false,
      error: !already
        ? `cannot start ${target.branch} from ${baseRef}`
        : target.baseSlice !== null
          ? `${target.branch} stands on ${baseRef}, the branch of slice #${target.baseSlice}, which does not resolve here: materialize #${target.baseSlice} first`
          : `${target.branch} shares no history with ${baseRef}, and the slice records no base it was built on, so there is nowhere to rebuild it without moving it`,
    };
  }
  const where = already
    ? `${shortSha(onto)}, where ${target.branch} stands${settledBelow ? `, #${target.baseSlice} below it ${settledBelow.state}` : ` on ${baseRef}`}`
    : baseRef;
  // What the branch is compared with: the ref it declares, or, above a slice
  // that merged or closed, where it stands — the branch below may be gone.
  const against = settledBelow ? onto : baseRef;

  if (already) {
    if (!input.force) {
      const current = await sliceDiff({ repoRoot: input.repoRoot, base: against, ref: target.branch, files: target.files });
      if (digestOf(current) === digestOf(diff)) {
        await git.text(['checkout', target.branch], { cwd: input.repoRoot, maxBuffer: MAX_BUFFER });
        return { ok: true, branch: target.branch, base: baseRef, created: false, adopted: true };
      }
    }

    // Asked before anything moves, with or without --force. Without it the
    // branch was refused here before as well, and the refusal offered --force
    // as the way on, "which discards whatever is on it": it was the way review
    // fixes left their pull requests.
    const work = await unkept(graph, target, { repoRoot: input.repoRoot, baseRef: against });
    if (work.length > 0) return { ok: false, error: keepTheWork(graph, target, work, { issue: input.issue }), work };
    if (!input.force) {
      return {
        ok: false,
        error:
          `${target.branch} exists and does not match the slice any more. It holds nothing the change set lacks, ` +
          `so --force rebuilds it with what ${shortSha(graph.source.ref)} holds, on ${where}`,
      };
    }
  }

  // Where the branch was, to put it back if the rebuild stops partway: once
  // `checkout -B` has moved it to the base, a slice that no longer applies
  // there, or a commit the repository's hook refuses, would leave the branch
  // at its base and its commits in the reflog alone.
  const previous = already ? await git.trimmedOrNull(['rev-parse', `refs/heads/${target.branch}`], { cwd: input.repoRoot }) : null;
  const putBack = async (error) => {
    if (previous) await git.succeeds(['reset', '--hard', '--quiet', previous], { cwd: input.repoRoot });
    return { ok: false, error: previous ? `${error}\n  ${target.branch} is back on ${shortSha(previous)}, as it was` : error };
  };

  // --no-track: started from a remote-tracking ref, git would otherwise make
  // upstream/main the branch's upstream, and a bare `git push` would aim there.
  // Started from the commit rather than the ref, for a rebuild: the ref may
  // have moved on, and the branch has not.
  const checkout = await git.succeeds(['checkout', '--no-track', '-B', target.branch, already ? onto : baseRef], { cwd: input.repoRoot });
  if (!checkout) return { ok: false, error: `cannot start ${target.branch} from ${where}` };

  // One group at a time, each its own diff and its own commit. The groups
  // partition the slice's files, so their diffs add up to the slice's diff
  // exactly, and the adoption check above still compares the whole.
  for (const [position, group] of groups.entries()) {
    const own = groups.length === 1 ? diff : await sliceDiff({ repoRoot: input.repoRoot, base: sourceBase, ref: graph.source.ref, files: group.files });
    const committed = await commitGroup({ diff: own, subject: group.subject, repoRoot: input.repoRoot, branch: target.branch, baseRef: where });
    if (!committed.ok) {
      const stopped = groups.length === 1 ? committed.error : `commit ${position + 1} of ${groups.length} ("${group.subject}"): ${committed.error}`;
      return putBack(
        already && committed.applied === false
          ? `${stopped}\n  ${await elsewhere(graph, target, { repoRoot: input.repoRoot, sourceBase, baseRef: settledBelow ? sourceBase : baseRef, onto, issue: input.issue })}`
          : stopped,
      );
    }
  }

  // What the cut put on the branch, file by file, and the commit it was built
  // on, for the next rebuild to tell the cut from what lands there after.
  // Through the facade's save, its one writer.
  const commit = await git.trimmedOrNull(['rev-parse', 'HEAD'], { cwd: input.repoRoot });
  const blobs = commit === null ? null : await blobsAt(commit, target.files, input.repoRoot);
  if (commit !== null && blobs !== null) {
    const materialized = { commit, base: onto, files: Object.fromEntries(target.files.map((path) => [path, blobs.get(path) ?? null])) };
    await save({ ...graph, slices: graph.slices.map((slice) => (slice.index === target.index ? { ...slice, materialized } : slice)) }, { home });
  }

  await appendJournal(
    {
      issue: input.issue,
      slice: target.index,
      event: 'slice-materialized',
      detail: `${target.branch} ${already ? 'rebuilt on' : 'from'} ${where}${groups.length > 1 ? `, ${groups.length} commits` : ''}`,
    },
    { home },
  );

  return { ok: true, branch: target.branch, base: baseRef, onto, created: true, rebuilt: Boolean(already), adopted: false, commits: groups.length };
}

/**
 * The commit a slice's existing branch is built on: where it stands now.
 *
 * Stacked, the branch below as it is now — which restacks the branch on a
 * slice rebuilt since, as `cascade` does, and moves neither onto upstream.
 * Otherwise where the branch forks from its base: a branch /pd:resume rebased
 * stands on the newer commit, one nobody rebased where it was cut. The base
 * recorded when it was built answers only where git finds no fork at all.
 *
 * Stacked on a slice whose pull request merged or closed, the branch below is
 * no longer what it stands on, and restacking on it would put back a merged
 * slice the branch may have left: it stands where graph.js's standingOf
 * says, the commit a re-cut measured it from.
 *
 * @param {Slice} slice
 * @param {Standing & {ok: true}} standing  standingOf's answer for the slice
 * @param {{repoRoot: string}} where
 * @returns {Promise<string|null>}
 */
async function standingBase(slice, standing, where) {
  const options = { cwd: where.repoRoot };
  if (standing.kind === 'settled') return standing.base;
  if (slice.baseSlice !== null) return git.trimmedOrNull(['rev-parse', '--verify', '--quiet', `${standing.base}^{commit}`], options);

  const fork = await git.trimmedOrNull(['merge-base', standing.base, `refs/heads/${slice.branch}`], options);
  if (fork) return fork;
  const recorded = slice.materialized?.base;
  return recorded ? git.trimmedOrNull(['rev-parse', '--verify', '--quiet', `${recorded}^{commit}`], options) : null;
}

/**
 * Why a rebuild does not apply where its branch stands, and the way on.
 *
 * The change set was cut on another base than the branch stands on: the
 * working branch forks where it forked when the work began, and the slice's
 * branch where it was materialized or /pd:resume rebased it, often hundreds
 * of upstream commits apart, and a file upstream changed between the two is
 * a hunk that applies on one and not the other. A rebuild moves the branch
 * nowhere, so the change set has to be cut where the branch stands; moving
 * the branch is a rebase, which is /pd:resume's.
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {{repoRoot: string, sourceBase: string, baseRef: string, onto: string, issue: number}} where
 * @returns {Promise<string>}
 */
async function elsewhere(graph, slice, where) {
  const moving = `moving the branch onto a newer ${where.baseRef} is /pd:resume's job, done on purpose, and not the rebuild's`;
  const fork = slice.baseSlice === null ? await git.trimmedOrNull(['merge-base', where.sourceBase, graph.source.ref], { cwd: where.repoRoot }) : null;
  if (!fork || fork === where.onto) return `A rebuild reshapes the branch where it stands: ${moving}`;

  return (
    `The change set ${shortSha(graph.source.ref)} forks from ${where.baseRef} at ${shortSha(fork)}, and ${slice.branch} stands on ` +
    `${shortSha(where.onto)}: a diff cut on one does not apply on the other. A rebuild reshapes the branch where it stands, so cut ` +
    `the graph again from the branch, which puts the change set there — pdkit slice re-cut --issue ${where.issue} --slice ${slice.index} — ` +
    `and rebuild; ${moving}`
  );
}

/**
 * Apply one diff to the checked-out branch and commit it.
 *
 * @param {{diff: string, subject: string, repoRoot: string, branch: string, baseRef: string}} input  baseRef: where the branch was started, as a refusal names it
 * @returns {Promise<{ok: boolean, error?: string, applied?: boolean}>}  applied: false when the diff did not apply
 */
async function commitGroup(input) {
  const applied = await apply(input.diff, input.repoRoot);
  if (!applied.ok) {
    return { ok: false, applied: false, error: `the slice does not apply to ${input.baseRef}: ${applied.error}` };
  }

  // Always -s, and the reason is a defect this produced twice over.
  //
  // Leaving the sign-off to the husky hook looks equivalent and is not. The hook
  // appends with `echo "$SOB" >>"$1"`, and a message written by `-m <subject>`
  // is a single line with no blank one after it — so the trailer lands in the
  // same paragraph, and git takes the whole paragraph as the subject. The slice
  // branch came out with a 130-character subject ending in
  // `Signed-off-by: …`, which upstream's commitlint rejects on length and the
  // preflight sign-off check rejects outright: a branch this very command had
  // just made could not be pushed.
  //
  // `-s` puts the trailer where trailers go, and the hook's own
  // `grep -qs "^$SOB" || echo …` then finds it and adds nothing. Exactly one
  // sign-off, in the right place, whether or not the hook is installed — which
  // also covers the worktree where `pnpm install` has not run and nothing would
  // have signed at all.
  // Two different failures used to arrive as one sentence. `git commit` returns
  // non-zero when nothing is staged AND when the repository's own pre-commit
  // hook refuses, and reporting both as "nothing to commit" asserts a cause
  // that was never measured — the defect closed in `steps-to-check` and in the
  // config arrays message (2026-08-01 and 2026-08-02, in the Claude Code
  // version), here again.
  //
  // Found dry-running scenario 13 on #18434: the patch applied and staged
  // cleanly, and husky's pre-commit ran `pnpm install`, which aborted on a
  // checkout whose lockfile did not match `node_modules`. "Nothing to commit"
  // sent the reader looking at the diff, which was fine.
  // `git diff --cached --quiet` exits zero when there is nothing staged, so a
  // true here is the empty case.
  const nothingStaged = await git.succeeds(['diff', '--cached', '--quiet'], { cwd: input.repoRoot });
  const committed = await git.attempt(['commit', '-s', '-m', input.subject], { cwd: input.repoRoot });
  if (!committed.ok) {
    return {
      ok: false,
      error: nothingStaged
        ? `nothing to commit on ${input.branch}: the slice diff applied to nothing`
        : `${input.branch} has the slice staged, and the commit was refused:\n${committed.output.split('\n').map((line) => `  ${line}`).join('\n')}`,
    };
  }

  return { ok: true };
}

/**
 * A file a rebuild would take off a slice's branch, and the last commit there
 * that changed it.
 *
 * @typedef {object} Work
 * @property {string} path
 * @property {string|null} commit    null when no commit on the branch names it
 * @property {string} subject
 * @property {boolean} inSlice       false for a file the branch changes outside the slice's files
 * @property {boolean} toBase        the branch has the file as its base does: a fix gave it back
 */

/**
 * What rebuilding a slice's branch from the change set would take off it.
 *
 * `--force` rebuilds a branch from `source.ref`, the commit the graph was cut
 * from. After the cut the branch is the slice — a review fix lands there, and
 * the working branch it was cut from stays where the cut left it — while
 * `source.ref` moves only when the graph is set again. A rebuild from a cut
 * nobody set again took the fixes off the branch, and the next push took them
 * off the pull request: issues with pull requests open had fixes on their
 * slice branches that their change sets did not hold, and two skills sent
 * sessions to `--force`.
 *
 * Content decides, not commits. A file the branch has as the cut left it is
 * one nothing touched since, and whatever the change set now has for it is the
 * newer version — rebuilding to it is what --force is for. A file the branch
 * has as the change set has it is carried either way. Only a third version is
 * work the rebuild would drop. Commits cannot tell these apart: a squash folds
 * a fix into what looks like the commit of the cut, a rebase gives that commit
 * another id, and a fix made on both branches is a commit the change set lacks
 * with the content it has.
 *
 * What the cut put there is the record materialize keeps (cutOf reads it). A
 * branch cut before the record has its own history read instead: the cut ends
 * at its first commit over the base — the last of its groups, for a slice with
 * `commits` — since review fixes come after it, as a join reads the subject
 * the branch was published with. That reading cannot see a fix squashed into
 * the cut's commit; the record can.
 *
 * Every file of the slice is read, and every file the branch changes besides:
 * a fix that gives a file of the slice back to the base is work as much as a
 * test it adds beside them, and the rebuild carries neither. A branch with no
 * commit over its base has nothing a rebuild could take.
 *
 * Measured from where the branch forks from its base, which is where the
 * rebuild starts, so a file upstream changed on a branch rebased since the
 * cut reads as the branch's own when the change set does not have it either:
 * refused, and a cut set again from the branch takes it in. A refusal too many
 * is a command; a rebuild too many is a fix gone from a pull request.
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {{repoRoot: string, baseRef: string}} where
 * @returns {Promise<Work[]>}
 */
async function unkept(graph, slice, where) {
  const tip = `refs/heads/${slice.branch}`;
  const options = { cwd: where.repoRoot, maxBuffer: MAX_BUFFER };

  const own = ((await git.trimmedOrNull(['rev-list', '--reverse', `${where.baseRef}..${tip}`], options)) ?? '').split('\n').filter(Boolean);
  if (own.length === 0) return [];

  const changed = (await changedPaths(where.baseRef, tip, { cwd: where.repoRoot, renames: false })).map((entry) => entry.path);
  const paths = [...new Set([...slice.files, ...changed])].sort();

  const fork = await git.trimmedOrNull(['merge-base', where.baseRef, tip], { cwd: where.repoRoot });
  const atFork = (fork ? await blobsAt(fork, paths, where.repoRoot) : null) ?? new Map();
  const atTip = (await blobsAt(tip, paths, where.repoRoot)) ?? new Map();
  // A change set git cannot read holds nothing that could be kept: its commit
  // is gone with the branch that had it, and the rebuild would fail as well.
  const atSource = await blobsAt(graph.source.ref, paths, where.repoRoot);
  const cut = await cutOf(slice, { own, paths, atFork, repoRoot: where.repoRoot });

  /** @type {Work[]} */
  const work = [];
  for (const path of paths) {
    const here = atTip.get(path) ?? null;
    if (cut(path).includes(here)) continue;
    if (atSource !== null && here === (atSource.get(path) ?? null)) continue;

    const last = await git.trimmedOrNull(['log', '-1', '--format=%H%x1f%s', tip, '--', path], options);
    const [commit, subject] = last ? last.split('\x1f') : [];
    work.push({
      path,
      commit: commit || null,
      subject: subject ?? '',
      inSlice: slice.files.includes(path),
      toBase: here === (atFork.get(path) ?? null),
    });
  }
  return work;
}

/**
 * What the cut left on a branch, path by path: each version of the path that
 * means nothing touched it since. Null stands for a path the cut left absent.
 *
 * A path the cut wrote has the one blob recorded. One it did not write stood
 * as the base had it: at the commit the cut ended on, which on a stack is the
 * slice below as it was then — rebuilt since, it reads as nothing the branch
 * above did — and where the branch forks from its base now, for a slice
 * whose base moved on. A branch cut before the record has the blob at the end
 * of its cut in its own history, and that alone: a file of the slice the base
 * has again is a fix that gave it back.
 *
 * @param {Slice} slice
 * @param {{own: string[], paths: string[], atFork: Map<string, string>, repoRoot: string}} where
 * @returns {Promise<(path: string) => Array<string|null>>}
 */
async function cutOf(slice, where) {
  const recorded = slice.materialized?.files;
  if (recorded && typeof recorded === 'object') {
    const unwritten = where.paths.filter((path) => !Object.hasOwn(recorded, path));
    // Unreadable once nothing holds the commit any more; the fork still says.
    const atEnd = slice.materialized.commit && unwritten.length > 0 ? await blobsAt(slice.materialized.commit, unwritten, where.repoRoot) : null;
    return (path) =>
      Object.hasOwn(recorded, path) ? [recorded[path]] : [...(atEnd ? [atEnd.get(path) ?? null] : []), where.atFork.get(path) ?? null];
  }

  const groups = Array.isArray(slice.commits) && slice.commits.length > 0 ? slice.commits.length : 1;
  const end = where.own[Math.min(groups, where.own.length) - 1];
  const atEnd = (await blobsAt(end, where.paths, where.repoRoot)) ?? new Map();
  return (path) => [atEnd.get(path) ?? null];
}

/**
 * The blob each path has at a commit; a path it lacks is not in the map. Null
 * when git cannot read the commit at all.
 *
 * @param {string} rev
 * @param {string[]} paths
 * @param {string} repoRoot
 * @returns {Promise<Map<string, string>|null>}
 */
async function blobsAt(rev, paths, repoRoot) {
  const entries = await entriesAt(rev, paths, { cwd: repoRoot });
  return entries === null ? null : new Map([...entries].map(([path, entry]) => [path, entry.blob]));
}

/**
 * The refusal of a rebuild that would drop work: what, and how to keep it.
 *
 * Keeping it means the change set holds it, since that is what a rebuild is
 * made from: the graph cut again from the slice branches, `pdkit slice
 * re-cut`. It reads a graph of one slice from the slice's branch, which holds
 * all of it; with several, it lays the branch's files over the working
 * branch, since one slice's branch cannot be read as the whole change set.
 *
 * @param {Graph} graph
 * @param {Slice} slice
 * @param {Work[]} work
 * @param {{issue: number}} context
 * @returns {string}
 */
function keepTheWork(graph, slice, work, context) {
  const subject = Array.isArray(slice.commits) && slice.commits.length > 0 ? '' : ' --subject "<…>"';

  const lines = [
    `${slice.branch} holds work the change set does not, and a rebuild from ${shortSha(graph.source.ref)} would drop it:`,
    ...work.map((entry) => `  ${entry.path} — ${entry.commit ? `${shortSha(entry.commit)} ${entry.subject}` : 'no commit on the branch names it'}`),
    'Keep it by cutting the graph again from the slice branches, so the change set holds it, then rebuild:',
    `  pdkit slice re-cut --issue ${context.issue} --slice ${slice.index}`,
    `  pdkit slice materialize --issue ${context.issue} --slice ${slice.index}${subject} --force`,
  ];

  if (graph.slices.length > 1) {
    const named = graph.source.branch ?? (graph.source.refName && graph.source.refName !== 'HEAD' ? graph.source.refName : null);
    lines.push(`The branch holds one slice of ${graph.slices.length}: the re-cut lays its files over ${named ?? 'the working branch'}, with a commit there.`);
  }
  // A change to another slice's file is in the wrong pull request, and the
  // re-cut refuses it: each slice's files come from its own branch.
  for (const entry of work.filter((each) => !each.inSlice)) {
    const owner = graph.slices.find((other) => other.index !== slice.index && other.files.includes(entry.path));
    if (owner) lines.push(`${entry.path} is slice #${owner.index}'s: that change belongs on ${owner.branch}, and the re-cut refuses it here.`);
  }
  if (work.some((entry) => (!entry.inSlice && !graph.slices.some((other) => other.files.includes(entry.path))) || entry.toBase)) {
    lines.push('The re-cut takes a file the branch added into the slice, and drops one it gave back to the base.');
  }
  return lines.join('\n');
}

/**
 * A commit, short enough to read and long enough to look up.
 *
 * @param {string|null|undefined} sha
 * @returns {string}
 */
function shortSha(sha) {
  return String(sha ?? '').slice(0, 12);
}

/**
 * Rebuild everything downstream of a slice that changed, and re-verify it.
 *
 * A fix that lands in a stacked slice moves the ground under the ones on top of
 * it. Rebasing them is mechanical; the part that matters is what happens after,
 * which is that each one is verified again and any that stopped being green is
 * REPORTED rather than quietly rebased into a lie.
 *
 * It never restacks onto a slice whose pull request merged or closed
 * (`settled`, as the command reads prs.json). Such a slice is kept as it is,
 * neither rebased nor built (`kept`). A slice stacked on one stands where it
 * stands (graph.js, standingOf), and is held (`held`), each with the line that
 * says why and the way on: rebased onto the merged slice's branch it would
 * carry that slice's commits again, or fail on a branch that is gone, and
 * moving a slice onto a newer upstream is /pd:resume's, slice by slice. On a
 * closed slice it stands on work that will not land, which is a new cut.
 *
 * @param {{issue: number, from: number, repoRoot: string, home?: string, config?: object, packageMap?: object, settled?: Settled[]}} input
 * @param {Graphs} deps
 * @returns {Promise<{ok: boolean, rebased: number[], regressed: number[], conflicted: number[], results: Array<{index: number, ok: boolean, error?: string}>,
 *   kept: number[], held: Array<{index: number, below: number, pr: number, state: string, detail: string}>}>}
 */
export async function cascade(input, deps) {
  const { read, verifyBranch } = deps;
  const home = input.home ?? resolveHome();
  const config = input.config ?? (await load({ repoRoot: input.repoRoot, home }));

  let graph = await read(input.issue, { home });
  if (!graph) throw new Error(`issue ${input.issue} has no slice graph`);

  const before = new Map(graph.slices.map((slice) => [slice.index, slice.verification?.ok ?? null]));
  const affected = [input.from, ...dependentsOf(graph, input.from)];
  const { order } = mergeOrder(graph.slices);
  const walk = order.filter((index) => affected.includes(index));
  const settled = new Map((input.settled ?? []).map((entry) => [entry.index, entry]));

  const rebased = [];
  const regressed = [];
  const conflicted = [];
  const results = [];
  const kept = [];
  const held = [];

  for (const index of walk) {
    const slice = graph.slices.find((entry) => entry.index === index);

    if (settled.has(index)) {
      kept.push(index);
      continue;
    }
    const below = slice.baseSlice === null ? undefined : settled.get(slice.baseSlice);
    if (below && index !== input.from) {
      held.push({ index, below: below.index, pr: below.pr, state: below.state, detail: heldDetail(slice, below, { issue: input.issue, base: graph.source.base }) });
      continue;
    }

    if (index !== input.from) {
      // On an open slice below, held above otherwise: the branch below, which
      // is what a restack is for.
      const baseRef = /** @type {Standing & {ok: true}} */ (await standingOf(graph, slice, { repoRoot: input.repoRoot, config, settled: input.settled })).base;
      await git.succeeds(['checkout', slice.branch], { cwd: input.repoRoot });
      const done = await git.succeeds(['rebase', baseRef], { cwd: input.repoRoot });

      if (!done) {
        await git.succeeds(['rebase', '--abort'], { cwd: input.repoRoot });
        conflicted.push(index);
        results.push({ index, ok: false, error: `rebasing ${slice.branch} onto ${baseRef} conflicts` });
        // Everything after this one is stacked on a branch that did not move.
        break;
      }
      rebased.push(index);
    }

    const verified = await verifyBranch({ ...input, index, graph, home, config });
    graph = verified.graph ?? graph;
    results.push({ index, ok: verified.ok, error: verified.error });

    if (before.get(index) === true && !verified.ok) regressed.push(index);
  }

  await appendJournal(
    {
      issue: input.issue,
      slice: input.from,
      event: regressed.length > 0 || conflicted.length > 0 ? 'slice-regressed' : 'slice-cascade',
      detail:
        `from #${input.from}: rebased ${rebased.map((index) => `#${index}`).join(', ') || 'none'}` +
        `${regressed.length ? `; no longer green: ${regressed.map((index) => `#${index}`).join(', ')}` : ''}` +
        `${conflicted.length ? `; conflicts on ${conflicted.map((index) => `#${index}`).join(', ')}` : ''}` +
        kept.map((index) => `; #${index} kept as it is, #${settled.get(index)?.pr} ${settled.get(index)?.state}`).join('') +
        held.map((entry) => `; #${entry.index} held on #${entry.below}, #${entry.pr} ${entry.state}`).join(''),
    },
    { home },
  );

  return { ok: regressed.length === 0 && conflicted.length === 0, rebased, regressed, conflicted, results, kept, held };
}

/**
 * Why the cascade leaves a slice stacked on a settled one where it stands,
 * and the way on: /pd:resume moves it onto the base branch past a merge; on a
 * slice closed unmerged it stands on work that will not land, and what it
 * carries is a new cut's to decide.
 *
 * @param {Slice} slice
 * @param {Settled} below
 * @param {{issue: number, base: string}} context  base: the graph's base branch, by name
 * @returns {string}
 */
function heldDetail(slice, below, context) {
  const on = `#${slice.index} stands on #${below.index}, whose pull request #${below.pr}`;
  return below.state === 'merged'
    ? `${on} merged: the cascade restacks nothing onto it; /pd:resume ${context.issue} moves #${slice.index} onto ${context.base} past the merge`
    : `${on} closed without merging: its work will not land, and #${slice.index} as cut stands on it — a new cut, /pd:slice ${context.issue}, approved again`;
}
