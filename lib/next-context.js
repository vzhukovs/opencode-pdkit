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

// The facts from outside the state record that change what runs next,
// gathered in one place for `state.nextStep`, which touches no file.
// `pdkit next`, `pdkit state` and the session-start summary read them through
// nextContext alone, so the three name one step.
//
// Twelve sources, each owned elsewhere. For `planned`, where the plan's review
// stands and what its revision changed (lib/plan-revision.js). For the states
// an amendment's tasks run in, the first amendment still proposed
// (lib/amendment.js) and where its review stands, read the same way: an
// amendment that adds or replaces tasks is reviewed in /pd:plan before the
// person approves it, and until then none of its tasks can start. For the
// states the review of the whole branch runs in, whether upstream's review
// left something open (lib/self-review.js): every change is made in /pd:exec
// — or in /pd:quickfix on that route — so an open review sends the issue back
// there rather than on to the audit or to preflight, and `pdkit next` has to
// say so. For a published pull request, whether the latest run of
// upstream's review skill somebody posted on it requested changes on the
// commit it stands on (lib/pr.js): that is a review round, and /pd:pr-sync is
// where it is answered. For the same states, where each open pull request's
// local branch stands, which git answers, beside the head prs.json last
// recorded for it, in the slice graph's merge order (lib/slice.js): /pd:resume
// rebases and pushes nothing, the issue stays `pr-open`, and a branch that no
// longer stands where its pull request does waits for /pd:pr-sync. For
// `review-in-progress`, the pull request a round of ours is under way on,
// from the decisions kept in it (lib/pr.js): the machine names /pd:pr-sync
// there, and the number is in prs.json. For `triaged`, whether the issue is a
// bug that is diagnosed before it is planned, what its diagnosis concluded,
// and whether it was answered (lib/diagnosis.js): until there is one,
// /pd:diagnose comes before /pd:plan, and a cause outside the repository
// sends the issue there for the answer until the answer is given. For
// `quickfix`, the latest run of every preflight check
// (lib/preflight/record.js) and where its branch stands now, which git
// answers: /pd:preflight moves no state, so that run is what says the issue
// has been through it and goes on to /pd:pr. For `validated`, the latest
// finish of the validation (lib/validation.js) and where its branch stands
// now, which git answers: a round of fixes after the validation runs with the
// issue still `validated`, so the tree is what says the validation still
// describes the code, and the audit comes after it. And after the cut, in the
// states SERIES_STATES lists, the series of the codified e2e on record
// (lib/validation.js) against the files of the slice that ships the spec, as
// the slice graph gives them (lib/slice.js) and its branch holds them, which
// git answers: a fix lands on the slice's branch, the working branch the
// slices were cut from stays at the cut, and the state does not move, so the
// files are what say the code changed since the e2e last ran. And for
// `pr-open`, `slices-approved` and `preflight-green`, the slices of the graph
// as `pr create` would answer for them, short of upstream
// (lib/publishing.js): those still on the end of a slice whose pull request
// merged or closed, which /pd:resume or a new cut moves on, in all three —
// after a re-cut, and in a publish stopped partway, publish refuses them as
// from `pr-open` — and from `pr-open` the first with no pull request yet that
// opens now, which /pd:pr runs from there for. /pd:pr and /pd:resume move no
// state, so only the graph, prs.json and where git says the branches stand
// tell either. And in the same states, a slice whose publish stopped after its
// push: a push token half spent, as the journal has it (lib/gate.js), for a
// slice with no pull request on record — its branch is on the fork as pushed,
// `publish` pushes without a lease, and finishing it comes before whatever
// moves the branch. On every issue: one with a graph of one slice, or none, as
// on the quickfix route, has its one branch read the same way.

import { proposalOf, readAmendments } from './amendment.js';
import { get, load, resolveHome } from './config.js';
import * as diagnosis from './diagnosis.js';
import { halfSpent } from './gate.js';
import * as planRevision from './plan-revision.js';
import { branchOfSlice, lastDecided, read as readPullRequests, recordedHead, sameCommit, settledSlices } from './pr.js';
import { CHECK_IDS } from './preflight/index.js';
import { latestFull } from './preflight/record.js';
import { plannedBase, upstreamOnRecord } from './publishing.js';
import { revision, worktreeRoot } from './repo.js';
import { wholeOpen } from './self-review.js';
import { filesShipped, mergeOrder, read as readGraph, standingOf } from './slice.js';
import { EXEC_ELIGIBLE, SERIES_STATES, STACK_STATES } from './state.js';
import { latestFinish, read as readValidation, seriesHolding } from './validation.js';

/** The states where an open review of the whole branch changes the next step. */
const REVIEWED = ['quickfix', 'validated'];

/** The states where a posted review by upstream's skill changes the next step. */
const PUBLISHED = ['pr-open', 'review-in-progress'];

/**
 * `cwd` is where git is asked where a branch stands: any checkout of the
 * fork, the directory the command runs in unless a caller names another —
 * the session-start summary names the session's, where `pdkit next` would
 * run from it. `home` is $PDKIT_HOME unless a caller names another.
 *
 * Some records throw when they are there and will not read — a prs.json or
 * a self-review.json that is not JSON — and the caller decides what that
 * means: `pdkit next` fails on it, and the summary names the step from the
 * state alone and says so.
 *
 * @param {{issue: number, state: string, withdrawn?: Record<string, {replacedBy?: string[]}>}} record
 * @param {{home?: string, cwd?: string}} [options]
 * @returns {Promise<import('./state/machine.js').NextContext>}
 */
export async function nextContext(record, options = {}) {
  const planned = await planRevision.nextContext(record, options);
  const amendment = EXEC_ELIGIBLE.includes(/** @type {any} */ (record.state)) ? await proposedAmendment(record, options) : null;
  const facts = amendment ? { ...planned, amendment } : planned;
  if (REVIEWED.includes(record.state)) {
    return {
      ...facts,
      wholeReview: await wholeOpen(record.issue, options),
      ...(await preflightContext(record, options)),
      ...(await validationContext(record, options)),
    };
  }
  if (PUBLISHED.includes(record.state)) {
    const branches = await pullRequestBranches(record.issue, options);
    return {
      ...facts,
      agentReview: await agentRejection(record.issue, options),
      ...(await reviewRoundContext(record, options)),
      branches,
      ...(await seriesContext(record, options)),
      ...(await stackContext(record, options, branches)),
    };
  }
  return {
    ...facts,
    ...(await diagnosisContext(record, options)),
    ...(await seriesContext(record, options)),
    // No open pull request's branch is read here: no round of /pd:pr-sync is
    // named from these states.
    ...(await stackContext(record, options, [])),
  };
}

/**
 * The series' part of the context, for the states SERIES_STATES lists: the
 * slice that ships the codified spec, and whether a series of the spec on
 * record ran on its files as its branch holds them — its own and those of the
 * slices it stands on, short of one whose pull request merged or closed, and
 * whatever else the branch changes over where it stands (filesShipped),
 * as preflight's `e2e-stability` asks, so the step named and the check
 * refused cannot disagree.
 *
 * The branch is the one its pull request is on when that is another name, as
 * preflight takes it, where it is in this clone. Before the slice is cut there
 * is none, and the commit the slices are cut from is read: it is what the
 * slice will be cut with. `read` is false when every tree on record could not
 * be compared — outside a checkout of the fork, trees git no longer has —
 * and then nobody is sent to a phase on it.
 *
 * Null when no spec is codified, no slice ships it — a spec of upstream's
 * used to validate, a slice dropped from the graph — or the pull request of
 * the slice that ships it is no longer open: there is nothing left to push.
 *
 * @param {{issue: number, state: string}} record
 * @param {{home?: string, cwd?: string}} [options]
 * @returns {Promise<{e2e?: import('./state/machine.js').SeriesStanding|null}>}
 */
async function seriesContext(record, options = {}) {
  if (!SERIES_STATES.includes(/** @type {any} */ (record.state))) return {};
  const validation = await readValidation(record.issue, { home: options.home });
  const spec = validation?.e2e.spec ?? null;
  if (!spec) return { e2e: null };

  const graph = await readGraph(record.issue, options);
  const target = graph?.slices.find((entry) => entry.files.includes(spec));
  if (!graph || !target) return { e2e: null };

  // Its pull request: the one the graph names, or with none named those of its
  // index that nothing replaced — a pull request of an earlier cut can share
  // the index and be closed while this one is open.
  const book = await readPullRequests(record.issue, options);
  const own = (book?.prs ?? []).filter((entry) => (target.pr ? entry.number === target.pr : entry.slice === target.index && !entry.supersededBy));
  if (own.length > 0 && own.every((entry) => entry.state !== 'open')) return { e2e: null };

  const cwd = options.cwd ?? process.cwd();
  const candidates = [...new Set([branchOfSlice(book, target).branch, target.branch])];
  let branch = null;
  for (const name of candidates) {
    if (branch === null && (await revision(`refs/heads/${name}`, { cwd }))) branch = name;
  }
  const config = await load({ repoRoot: (await worktreeRoot(cwd)) ?? undefined, home: options.home });
  const wanted = Number(get(config, 'validation.e2e_stability_runs') ?? 3);
  const ref = branch ?? graph.source.ref;
  // Short of a slice whose pull request merged or closed, as preflight reads
  // them: its files are upstream's now, or abandoned.
  const paths = await filesShipped(graph, target, { repoRoot: cwd, config, ref: branch, settled: settledSlices(book, graph) });
  const series = await seriesHolding({ issue: record.issue, home: options.home, record: validation, ref, paths, repoRoot: cwd, wanted });

  return {
    e2e: {
      slice: target.index,
      branch,
      ref,
      spec,
      wanted: series.wanted,
      standing: series.standing,
      trees: series.trees,
      untreed: series.untreed,
      read: series.trees.length === 0 || series.trees.some((entry) => entry.differs !== null),
    },
  };
}

/**
 * The slices' part of the context, for STACK_STATES and nothing else: the
 * slices that still stand on the end of one whose pull request merged or
 * closed, the first slice with no pull request yet that opens now, and what
 * could not be told here — each as `pr create` would answer it
 * (lib/publishing.js, plannedBase), from where the slice stands as every
 * consumer reads it (lib/slice.js, standingOf), with the slices prs.json says
 * merged or closed (lib/pr.js, settledSlices). So the step named and the
 * refusal cannot disagree.
 *
 * The next slice to open, and what could hide it — a base upstream may not
 * have with repo.fork not set, a pull request open on no slice — is looked
 * for from `pr-open` alone, where /pd:pr runs for it. From `slices-approved`
 * and `preflight-green` /pd:pr is the state's own step: a re-cut brings the
 * issue back there with its pull requests kept, and a publish stopped partway
 * leaves it at the second, and only a slice publish refuses changes what is
 * named.
 *
 * A publish under way is looked for from all three: a slice with no pull
 * request on record whose branch's push token is half spent (lib/gate.js,
 * halfSpent) — its push let through, its pull request not — and which `pr
 * create` would open. The token is revoked at the next session's start, and
 * the journal keeps the spend; whether the push reached the fork is not read
 * here, and the publish is the one to finish either way.
 *
 * Where `pr create` asks upstream whether it has the branch a stacked slice
 * opens against, the record answers (upstreamOnRecord): `pdkit next` asks the
 * network nothing. A slice not cut yet is read where standingOf says /pd:pr's
 * first cut stands — above a slice closed without merging there is none, and
 * it is among the ends, as `pr create` refuses it and materialize refuses to
 * cut it. One whose pull request is open is read where its branch stands,
 * and not at all where git did not answer for it: from `pr-open` the
 * dashboard's line already says that branch was not read, and elsewhere it
 * is said among what could not be told.
 *
 * A slice has a pull request when the graph names one for it, or prs.json has
 * one on its index or its branch that nothing replaced (onSlice). A pull
 * request open on no slice — adopted before the cut, on another branch —
 * could be the one a slice seems to lack, and then no slice is named to open,
 * and the line says why.
 *
 * For an issue with no graph, or a graph of one slice, a publish under way
 * alone (singleContext): once its pull request is open nothing is left to
 * open, and nothing is stacked.
 *
 * @param {{issue: number, state: string}} record
 * @param {{home?: string, cwd?: string}} options
 * @param {import('./state/machine.js').PullRequestBranch[]} branches  the open pull requests' branches, as read for the same context
 * @returns {Promise<{stack?: import('./state/machine.js').StackStanding}>}
 */
async function stackContext(record, options, branches) {
  if (!STACK_STATES.includes(/** @type {any} */ (record.state))) return {};
  const graph = await readGraph(record.issue, options);
  if (!graph || graph.slices.length < 2) return singleContext(record, options, graph);
  // Whether the next slice to open is looked for at all: from `pr-open`.
  const opening = record.state === 'pr-open';

  const book = await readPullRequests(record.issue, options);
  // The branches whose push the gate let through, with no pull request let
  // through after it, as the journal has it: the token itself is gone with
  // the session that issued it.
  const pushed = await halfSpent(record.issue, { home: options.home });
  const cwd = options.cwd ?? process.cwd();
  // Outside a checkout git answers for no branch, and a slice not read would
  // be taken for one not cut yet: where it stands is then said not to be read.
  const checkout = await worktreeRoot(cwd);
  const config = await load({ repoRoot: checkout ?? undefined, home: options.home });
  const defaultBase = String(get(config, 'repo.base_branch') ?? 'main');
  const settled = settledSlices(book, graph);
  const settledAs = (index) => settled.find((item) => item.index === index);
  const brief = (/** @type {{index: number, pr: number, state: 'merged'|'closed'}} */ below) => ({ index: below.index, pr: below.pr, state: below.state });

  const replaced = new Set(graph.slices.flatMap((entry) => entry.supersedes ?? []));
  const live = (book?.prs ?? []).filter((pull) => !pull.supersededBy && !replaced.has(pull.number));
  const strays = opening ? live.filter((pull) => pull.state === 'open' && !graph.slices.some((entry) => onSlice(pull, entry))).map((pull) => pull.number) : [];

  /** @type {import('./state/machine.js').StackStanding} */
  const stack = { ends: [], next: null, pushed: null, unknown: [] };
  // Whether the next slice to open is still looked for: until the first that
  // opens now, in merge order — or that one, with a pull request open on no
  // slice, which might be its own.
  let looking = opening;
  for (const index of mergeOrder(graph.slices).order) {
    const entry = /** @type {import('./slice.js').Slice} */ (graph.slices.find((item) => item.index === index));
    if (settledAs(entry.index)) continue;
    const below = entry.baseSlice === null ? undefined : settledAs(entry.baseSlice);
    const mine = live.filter((pull) => onSlice(pull, entry));
    const own = mine.find((pull) => pull.number === entry.pr) ?? mine.find((pull) => pull.state === 'open') ?? mine[0] ?? null;

    if (Number.isInteger(entry.pr) || own) {
      // Opened: whether it still stands on the end of a settled slice, read
      // where its branch stands.
      if (!below || own?.state !== 'open') continue;
      const branch = typeof own.branch === 'string' && own.branch !== '' ? own.branch : entry.branch;
      const tip = branches.find((item) => item.number === own.number)?.tip ?? (await revision(`refs/heads/${branch}`, { cwd }));
      if (tip === null) {
        // From `pr-open` the open pull requests' branches are read, and the
        // dashboard's line says this one was not; elsewhere nothing would.
        if (!opening) stack.unknown.push({ kind: 'standing', index: entry.index, error: `${branch} was not read here` });
        continue;
      }
      const standing = await standingOf(graph, entry, { repoRoot: cwd, config, settled, ref: `refs/heads/${branch}` });
      if (!standing.ok) stack.unknown.push({ kind: 'standing', index: entry.index, error: standing.error });
      else if (standing.kind === 'settled' && !standing.onBase) {
        stack.ends.push({ index: entry.index, branch, pr: own.number, below: brief(standing.below), base: standing.base, baseBranch: standing.baseBranch, cut: true, onBase: false });
      }
      continue;
    }

    // Not opened: what `pr create` would answer for it, short of upstream.
    if (below && checkout === null) {
      stack.unknown.push({ kind: 'standing', index: entry.index, error: `${entry.branch} was not read here` });
      continue;
    }
    const standing = below ? await standingOf(graph, entry, { repoRoot: cwd, config, settled, ref: `refs/heads/${entry.branch}` }) : null;
    const planned = plannedBase({ issue: record.issue, branch: entry.branch, graph, entry, standing, named: null, defaultBase });
    if (planned.ok === false) {
      // Refused where it stands — on the end of a slice that merged or
      // closed, or on the base branch above a closed one — or not cut, above a
      // closed one: the step the refusal names, with where it stands.
      if (planned.below && standing?.ok && standing.kind === 'settled') {
        stack.ends.push({
          index: entry.index,
          branch: entry.branch,
          pr: null,
          below: brief(planned.below),
          base: standing.cut ? standing.base : null,
          baseBranch: standing.baseBranch,
          cut: standing.cut,
          onBase: standing.onBase,
        });
      } else if (standing && !standing.ok) {
        stack.unknown.push({ kind: 'standing', index: entry.index, error: standing.error });
      }
      continue;
    }
    const opens = planned.ok === true ? true : upstreamOnRecord({ config, branch: planned.base, book });
    // A publish that stopped after its push, which `pr create` would open:
    // the first in merge order, from every state here, and not looked for as
    // the next slice — it comes before that one, and before what moves a
    // branch. One `pr create` refuses where it stands is among the ends above,
    // the step its refusal names.
    const at = pushed.get(entry.branch);
    if (at !== undefined && opens === true) {
      stack.pushed ??= { index: entry.index, branch: entry.branch, at, base: planned.base };
      continue;
    }
    if (!looking) continue;
    if (opens === null) stack.unknown.push({ kind: 'fork', index: entry.index, base: planned.base });
    if (opens !== true) continue;
    looking = false;
    if (strays.length > 0) {
      stack.unknown.push({ kind: 'strays', prs: strays });
      continue;
    }
    stack.next = {
      index: entry.index,
      branch: entry.branch,
      base: planned.base,
      cut: (await revision(`refs/heads/${entry.branch}`, { cwd })) !== null,
      below: below ? brief(below) : null,
      on: below && standing?.ok ? standing.baseBranch : null,
    };
  }
  return { stack };
}

/**
 * Whether a pull request on record is a slice's: the graph names it for the
 * slice, or it was opened on the slice's index or from its branch.
 *
 * @param {{number: number, slice?: number|null, branch?: string|null}} pull
 * @param {{index: number, branch: string, pr?: number|null}} entry
 * @returns {boolean}
 */
const onSlice = (pull, entry) => entry.pr === pull.number || pull.slice === entry.index || (typeof pull.branch === 'string' && pull.branch === entry.branch);

/**
 * The slices' part of the context for an issue with one branch to open — a
 * graph of one slice, or none, as on the quickfix route — in STACK_STATES: a
 * publish under way, and nothing else. Nothing is stacked there, so no slice
 * stands on a settled end, and once the one pull request is open nothing is
 * left to open. A publish stops after its push there as under a graph of
 * several, though, and nothing read it: the next /pd:pr started over, the
 * squash of its step 2 moved the branch the fork holds as pushed, and
 * `publish`, which pushes without a lease where it opens a pull request, was
 * refused.
 *
 * The signal is stackContext's: the branch's push token half spent, as the
 * journal has it (lib/gate.js, halfSpent), and no pull request on record for
 * it. A graph's slice has one as stackContext reads it (onSlice). With no
 * graph, the branch is any of the issue's whose push is half spent — a token
 * is issued for a branch of the issue alone — the pull requests on record read
 * by their branch; one with no branch on record could be any branch's, and
 * then none is named, as a pull request open on no slice keeps stackContext
 * from naming the next one. Of several, the latest push. What its pull request
 * opens against is plannedBase's answer, which with nothing stacked is the
 * base branch. `publish` earns `preflight-green` before its token, so that is
 * the state a stop leaves such an issue in, on the quickfix route as on any.
 *
 * Present with a publish under way alone, and then with `pushed` alone: an
 * issue with none reads as before.
 *
 * @param {{issue: number, state: string}} record
 * @param {{home?: string, cwd?: string}} options
 * @param {import('./slice.js').Graph|null} graph  of one slice, or none
 * @returns {Promise<{stack?: import('./state/machine.js').StackStanding}>}
 */
async function singleContext(record, options, graph) {
  const pushed = await halfSpent(record.issue, { home: options.home });
  if (pushed.size === 0) return {};
  const book = await readPullRequests(record.issue, options);
  const [entry = null] = graph?.slices ?? [];
  const replaced = new Set(entry?.supersedes ?? []);
  const live = (book?.prs ?? []).filter((pull) => !pull.supersededBy && !replaced.has(pull.number));

  /** @type {Array<[string, string]>} branch, when its push was let through */
  let candidates = [];
  if (entry) {
    const at = pushed.get(entry.branch);
    if (at !== undefined && !Number.isInteger(entry.pr) && !live.some((pull) => onSlice(pull, entry))) candidates = [[entry.branch, at]];
  } else if (!live.some((pull) => typeof pull.branch !== 'string' || pull.branch === '')) {
    candidates = [...pushed].filter(([branch]) => !live.some((pull) => pull.branch === branch));
  }
  if (candidates.length === 0) return {};
  const [branch, at] = candidates.reduce((latest, candidate) => (Date.parse(candidate[1]) > Date.parse(latest[1]) ? candidate : latest));

  const checkout = await worktreeRoot(options.cwd ?? process.cwd());
  const config = await load({ repoRoot: checkout ?? undefined, home: options.home });
  const defaultBase = String(get(config, 'repo.base_branch') ?? 'main');
  const planned = plannedBase({ issue: record.issue, branch, graph, entry, standing: null, named: null, defaultBase });
  if (planned.ok !== true) return {};
  return { stack: { ends: [], next: null, pushed: { index: entry?.index ?? null, branch, at, base: planned.base }, unknown: [] } };
}

/**
 * The review round's part of the context, for `review-in-progress` and
 * nothing else: the pull request a round of ours is under way on.
 *
 * `pdkit pr decisions` starts a round, moving an issue in `pr-open` here once
 * the decisions are kept, so the decisions kept last name its pull request —
 * if they were kept in this round. The ones that started it were kept a moment
 * before the move into this state, so a round's decisions are those kept since
 * the move before that one; any older are an earlier round's, on whichever
 * pull request that was. None kept since — a round begun by a move typed by
 * hand — and the pull request is not told: null, and the line keeps its
 * placeholder. An issue adopted in this state has no move before it, and
 * every decision kept counts.
 *
 * @param {{issue: number, state: string, history?: Array<{at: string, to: string}>}} record
 * @param {{home?: string}} [options]
 * @returns {Promise<{reviewRound?: {number: number, at: string}|null}>}
 */
async function reviewRoundContext(record, options = {}) {
  if (record.state !== 'review-in-progress') return {};
  const decided = lastDecided(await readPullRequests(record.issue, options));
  const since = roundSince(record);
  return { reviewRound: decided && (since === null || Date.parse(decided.at) >= Date.parse(since)) ? decided : null };
}

/**
 * When the move before the latest one into `review-in-progress` was made:
 * the earliest a decision of the round under way can have been kept. Null
 * when there is none before it.
 *
 * @param {{history?: Array<{at: string, to: string}>}} record
 * @returns {string|null}
 */
function roundSince(record) {
  const history = record.history ?? [];
  const entered = history.findLastIndex((move) => move.to === 'review-in-progress');
  return entered > 0 ? history[entered - 1].at : null;
}

/**
 * The preflight's part of the context, for `quickfix` and nothing else: the
 * latest run of every check on record, the checks that block and failed in
 * it, and where the branch it ran on stands now.
 *
 * Where the branch stands is the commit `refs/heads/<branch>` resolves to,
 * which every checkout of the fork sees alike — the issue's tree holds that
 * branch, so its HEAD is that commit. `moved` is whether that commit holds
 * another tree than the one the run measured: a squash, which /pd:pr makes
 * before its own preflight, keeps the tree, and that preflight takes the
 * tree's pass of the scripts rather than running them again. A run recorded
 * before trees were has none to compare, and a commit other than its own is
 * taken as moved. `tip` is null where git did not answer — outside a checkout
 * of the fork, a branch since deleted — and then nothing is said to have
 * moved: sending the issue back to a preflight would leave the same question
 * unanswered after it.
 *
 * @param {{issue: number, state: string}} record
 * @param {{home?: string, cwd?: string}} [options]
 * @returns {Promise<{preflight?: import('./state/machine.js').NextContext['preflight']}>}
 */
async function preflightContext(record, options = {}) {
  if (record.state !== 'quickfix') return {};
  const run = await latestFull(record.issue, { home: options.home, checks: CHECK_IDS });
  if (!run) return { preflight: null };

  const tip = run.branch ? await revision(`refs/heads/${run.branch}`, { cwd: options.cwd }) : null;
  const moved = tip !== null && tip !== run.head && (run.tree === null || (await revision(`${tip}^{tree}`, { cwd: options.cwd })) !== run.tree);
  return { preflight: { head: run.head, branch: run.branch, at: run.at, failed: run.failed, tip, moved } };
}

/**
 * The validation's part of the context, for `validated` and nothing else: the
 * latest finish on record — its outcome, the commit, the tree and the branch
 * it ran on, the steps that failed — and where that branch stands now.
 *
 * Where the branch stands is the commit `refs/heads/<branch>` resolves to,
 * which every checkout of the fork sees alike, and `tipTree` that commit's
 * tree. `moved` is whether that tree is another than the one the validation
 * ran on: trees, as preflightContext compares them, since a squash or a
 * reworded message keeps the code the application was built from. `tip` is
 * null where git did not answer — outside a checkout of the fork, a finish on
 * a detached HEAD, a branch since deleted — and then nothing is said to have
 * moved: the move to `audited`, which reads the tree in the issue's tree, is
 * where that is held.
 *
 * Null when no finish is on record: nothing finished, or a record written
 * before finishes kept their tree.
 *
 * @param {{issue: number, state: string}} record
 * @param {{home?: string, cwd?: string}} [options]
 * @returns {Promise<{validation?: import('./state/machine.js').NextContext['validation']}>}
 */
async function validationContext(record, options = {}) {
  if (record.state !== 'validated') return {};
  const latest = await latestFinish(record.issue, { home: options.home });
  if (!latest) return { validation: null };
  // A finish that names no tree stands for none, and there is nothing to
  // compare where the branch is with.
  if (!latest.tree) return { validation: { ...latest, tip: null, tipTree: null, moved: false } };

  const at = latest.branch ? await revision(`refs/heads/${latest.branch}`, { cwd: options.cwd }) : null;
  const atTree = at === null ? null : at === latest.head ? latest.tree : await revision(`${at}^{tree}`, { cwd: options.cwd });
  // A tip whose tree did not resolve was not read, whatever its commit.
  const tip = atTree === null ? null : at;
  return { validation: { ...latest, tip, tipTree: tip === null ? null : atTree, moved: tip !== null && atTree !== latest.tree } };
}

/**
 * The diagnosis's part of the context, for `triaged` and nothing else: the
 * one state it changes the next step of. Whether the issue was answered goes
 * with it: a cause outside this repository sends the issue to the answer
 * until it is given, and not again once it comes back for the product work.
 *
 * @param {{issue: number, state: string, route?: string|null, adopted?: object|null, history?: Array<{to: string}>}} record
 * @param {{home?: string}} [options]
 * @returns {Promise<{diagnosis?: {due: boolean, outcome: string|null, answered: boolean}}>}
 */
async function diagnosisContext(record, options = {}) {
  if (record.state !== 'triaged') return {};
  const found = await diagnosis.facts(record, options);
  return { diagnosis: { due: found.due, outcome: found.outcome, answered: found.answered } };
}

/**
 * The first amendment still proposed, and where its review stands; null when
 * none is. One that adds and replaces no task is not reviewed as a plan, and
 * says so; for one that does, the rounds counted are those reviewed since it
 * was proposed — the plan's own came before it and are about something else.
 *
 * @param {{issue: number, withdrawn?: Record<string, {replacedBy?: string[]}>}} record
 * @param {{home?: string}} options
 * @returns {Promise<import('./state/machine.js').AmendmentReview|null>}
 */
async function proposedAmendment(record, options) {
  const amendments = await readAmendments(record.issue, options.home ?? resolveHome()).catch(() => []);
  const found = amendments.find((entry) => entry.status === 'proposed');
  return found ? amendmentReview(record, found, options) : null;
}

/**
 * Where the review of one amendment stands: what `pdkit next` reads for the
 * first one still proposed, and `pdkit amendment approve` for the one it is
 * asked to approve.
 *
 * @param {{issue: number, withdrawn?: Record<string, {replacedBy?: string[]}>}} record
 * @param {{id: string, tasks: unknown[]}} found
 * @param {{home?: string}} [options]
 * @returns {Promise<import('./state/machine.js').AmendmentReview>}
 */
export async function amendmentReview(record, found, options = {}) {
  if (found.tasks.length === 0) return { id: found.id, tasks: false };
  return { id: found.id, tasks: true, ...(await planRevision.stageSince(record, proposalOf(found.id), options)) };
}

/**
 * The first open pull request of the issue whose latest posted review by
 * upstream's skill requested changes on the commit it still stands on. One
 * on an older head is not: the push after it is the answer, and the next run
 * is the maintainer's. Where it stands is the head on record (recordedHead),
 * so the round's own push, which publish keeps, answers it before the next
 * refresh has read that push.
 *
 * @param {number} issue
 * @param {{home?: string}} options
 * @returns {Promise<{number: number, verdictText: string, blockers: number, commit: string|null, author: string|null}|null>}
 */
async function agentRejection(issue, options) {
  const book = await readPullRequests(issue, options);
  const found = (book?.prs ?? []).find(
    (entry) => entry.state === 'open' && entry.review?.agent?.verdict === 'rejected' && sameCommit(entry.review.agent.commit, recordedHead(entry)?.head ?? null),
  );
  if (!found?.review?.agent) return null;
  const agent = found.review.agent;
  return { number: found.number, verdictText: agent.verdictText, blockers: agent.blockers, commit: agent.commit, author: agent.author };
}

/**
 * Each open pull request of the issue beside its local branch, in merge
 * order: the head on record for the pull request — what `pdkit pr refresh`
 * read from GitHub, or what `pdkit publish` pushed since, whichever is later
 * (recordedHead) — and the commit `refs/heads/<branch>` resolves to, which
 * every checkout of the fork sees alike.
 *
 * `moved` is whether the two are different commits. Commits, not trees as
 * preflightContext compares: its question is whether a run measured this
 * code, and this one is what the pull request shows, which a push changes
 * for a new commit on the same tree too — a squash a reviewer asked for, a
 * message reworded. A rebase gives new commits on a new base; a branch behind
 * its pull request, somebody else's push the clone has not followed, is a
 * case too, for /pd:pr-sync's refresh and its rebase. The same commit is not.
 *
 * Nothing is said to have moved where a side is unknown: `tip` is null where
 * git did not answer — outside a checkout of the fork, a branch not in this
 * clone — and `head` where nothing is on record, a pull request never read
 * and never pushed by publish. The line says which. A pull request with no
 * branch on record has nothing to read, and is left out, as openBranches in
 * lib/pr.js leaves it out.
 *
 * @param {number} issue
 * @param {{home?: string, cwd?: string}} options
 * @returns {Promise<import('./state/machine.js').PullRequestBranch[]>}
 */
async function pullRequestBranches(issue, options) {
  const book = await readPullRequests(issue, options);
  const open = (book?.prs ?? []).filter((entry) => entry.state === 'open' && !entry.supersededBy && typeof entry.branch === 'string' && entry.branch !== '');
  // The order names one of several and decides nothing else: a graph that
  // will not read leaves them in the order of their numbers.
  const graph = open.length > 1 ? await readGraph(issue, options).catch(() => null) : null;

  const branches = [];
  for (const entry of inMergeOrder(open, graph)) {
    const recorded = recordedHead(entry);
    const tip = await revision(`refs/heads/${entry.branch}`, { cwd: options.cwd });
    branches.push({
      number: entry.number,
      branch: /** @type {string} */ (entry.branch),
      head: recorded?.head ?? null,
      at: recorded?.at ?? null,
      source: recorded?.source ?? null,
      tip,
      moved: tip !== null && recorded !== null && !sameCommit(recorded.head, tip),
    });
  }
  return branches;
}

/**
 * Pull requests in the order their slices merge, every slice after the one
 * it is stacked on: the order /pd:resume rebases them in, so a pull request
 * whose branch moved is named before any stacked on it, and pushed before
 * them. One whose slice the graph does not order — a single pull request,
 * one opened before the cut — comes after those it does; ties go by number.
 *
 * @template {{number: number, slice?: number|null}} T
 * @param {T[]} records
 * @param {{slices?: Array<{index: number, baseSlice: number|null}>}|null} graph
 * @returns {T[]}
 */
function inMergeOrder(records, graph) {
  const { order } = mergeOrder(graph?.slices ?? []);
  const rank = (/** @type {T} */ entry) => {
    const at = entry.slice === null || entry.slice === undefined ? -1 : order.indexOf(entry.slice);
    return at === -1 ? order.length : at;
  };
  return [...records].sort((left, right) => rank(left) - rank(right) || left.number - right.number);
}
