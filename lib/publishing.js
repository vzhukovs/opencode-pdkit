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

// Where a pull request is opened, and the three writes that follow the opening:
// the base it opens against, checked; the pull request itself, through the
// gate; its record in prs.json; the move to pr-open. Apart from the CLI because
// this is the plugin's most consequential write to somebody else's repository,
// and `pr create` and `publish` are two ways to ask for it, not two owners of it.

import { get } from './config.js';
import * as gh from './gh.js';
import * as git from './git.js';
import * as pr from './pr.js';
import * as slice from './slice.js';
import * as state from './state.js';

/**
 * The base a pull request for this branch opens against, checked.
 *
 * The graph is read BEFORE the write, not after it. A stacked slice's base is
 * the predecessor's branch — preflight measured the diff against exactly that —
 * and the pull request has to open against the same thing or it carries work
 * its own body says it does not.
 *
 * Stacked on a slice whose pull request merged or closed, as prs.json has it,
 * the base comes from where the branch stands, as preflight measured it
 * (lib/slice.js, standingOf), which this measures in the checkout: plannedBase
 * says what follows from it.
 *
 * Shared by `pr create` and `publish`, and in `publish` it runs before the push:
 * a base upstream does not have is then refused while nothing is public yet.
 * Everything but where the branch stands and the one question to upstream is
 * plannedBase's, which `pdkit next` asks too, so the step it names and the
 * refusal here cannot disagree.
 *
 * @param {{issue: number, branch: string, base?: unknown, config: object, home: string, repoRoot?: string}} input
 *   repoRoot: a checkout of the fork, where the branch is; the directory the command runs in otherwise
 * @returns {Promise<{ok: true, base: string, index: number|null} | {ok: false, error: string}>}
 */
export async function pullRequestBase(input) {
  const { config } = input;
  const graph = await slice.read(input.issue, { home: input.home });
  const entry = graph?.slices.find((item) => item.branch === input.branch) ?? null;

  const defaultBase = String(get(config, 'repo.base_branch') ?? 'main');
  const named = typeof input.base === 'string' ? input.base : null;
  const lower = lowerOf(graph, entry);

  // Where the branch stands is asked only above a slice whose pull request
  // merged or closed, and only when no other base was named by hand.
  let standing = null;
  const settled = lower ? pr.settledSlices(await pr.read(input.issue, { home: input.home }).catch(() => null), graph) : [];
  if (graph && entry && settled.some((item) => item.index === lower?.index) && (named === null || named === defaultBase)) {
    const repoRoot = input.repoRoot ?? process.cwd();
    const ref = `refs/heads/${input.branch}`;
    if (!(await git.succeeds(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: repoRoot }))) {
      return {
        ok: false,
        error:
          `${input.branch} is not a branch of the checkout at ${repoRoot}, so where it stands cannot be measured, and slice #${entry.baseSlice} ` +
          'below it is no longer open: run this from a checkout of the fork that has the branch.\n',
      };
    }
    standing = await slice.standingOf(graph, entry, { repoRoot, config, settled, ref });
  }

  const planned = plannedBase({ issue: input.issue, branch: input.branch, graph, entry, standing, named, defaultBase });
  if (planned.ok === false) return { ok: false, error: planned.error };
  if (planned.ok === true) return { ok: true, base: planned.base, index: planned.index };

  // A base that is not the default has to be a branch of the repository the
  // pull request opens against, and a slice branch lives in the fork. This is
  // where the first multi-slice live run went wrong: the stack was verified,
  // preflighted and shown to the user against slice #1's branch, and then
  // opened against `main` with four files instead of two.
  //
  // Checked before gh.createPullRequest, so a refusal leaves the token
  // unspent and no pull request behind.
  const { base, index, stackedOn } = planned;
  const exists = await gh.upstreamBranchExists(base, { config });
  if (exists === false) {
    return {
      ok: false,
      error:
        `${base} is not a branch of ${get(config, 'repo.upstream')}, so no pull request can open against it.\n` +
        (stackedOn === base
          ? `  Slice #${index} is stacked on it, and a stack is only expressible when the branches and the pull\n` +
            '  requests live in the same repository. Working from a fork, they do not.\n' +
            `  Either merge that slice first: once ${readMerged(planned.lower?.pr)} this opens against\n` +
            `  ${defaultBase} from where the branch stands past the merge, and /pd:${state.ABOVE_SETTLED.merged} moves it there if it is not;\n` +
            `  then run this again. Or open against ${defaultBase} with --base ${defaultBase} —\n` +
            '  and then the body has to say that the diff carries the other slice until it lands.\n'
          : '  A base is a branch of the repository the pull request opens against, not of your fork.\n'),
    };
  }
  if (exists === null) {
    return { ok: false, error: `could not check whether ${base} exists in ${get(config, 'repo.upstream')}\n` };
  }

  return { ok: true, base, index };
}

/**
 * The base a slice's pull request opens against — pullRequestBase's answer
 * short of git and of upstream, from what the caller measured and the record.
 * pullRequestBase asks it, and so does `pdkit next` (lib/next-context.js),
 * with the same standing: the step `pdkit next` names and the refusal here
 * come from one answer and cannot disagree.
 *
 * `standing` is standingOf's answer (lib/slice.js) for a slice stacked on one
 * whose pull request merged or closed — where the branch stands, or, not cut
 * yet, where a first cut stands — and null otherwise, or where a base other
 * than the base branch was named by hand: it is not asked then. Stacked on a
 * slice whose pull request merged or closed, the predecessor's branch is no
 * longer the stack's, and may be gone. Asked of it, a slice whose slice below
 * had merged was refused with the advice to merge that slice first. So the
 * base comes from where the branch stands, as preflight measured it. On the
 * base branch — moved there past the merge, or merged with a commit that
 * keeps the slice below's own — the pull request opens against the base
 * branch, and carries the slice's own commits alone. Still on the slice
 * below's end, which the base branch does not have, it would carry that
 * slice's commits as well: merged, as squashing leaves it, refused, naming
 * /pd:resume, which moves it past the merge, for the base branch named by hand
 * too; closed unmerged, refused, naming a new cut, since its work will not
 * land — unless the base branch is named by hand, the person's choice to ship
 * that work with it. Measured, not assumed: either merge method reads true.
 * The skill each refusal names is ABOVE_SETTLED's (lib/state/machine.js),
 * which `pdkit next` names.
 *
 * `ok: null` is a base that is not the base branch — the slice below's
 * branch, or one named by hand: it opens only if upstream has a branch of that
 * name, which upstream alone can say. pullRequestBase asks it; `pdkit next`
 * reads what the record says (upstreamOnRecord), and asks the network nothing.
 *
 * @param {{issue: number, branch: string, graph: import('./slice.js').Graph|null, entry: import('./slice.js').Slice|null,
 *   standing: import('./slice.js').Standing|null, named: string|null, defaultBase: string}} input
 * @returns {{ok: true, base: string, index: number|null} |
 *   {ok: false, error: string, below?: import('./slice.js').Settled} |
 *   {ok: null, base: string, index: number|null, stackedOn: string|null, lower: import('./slice.js').Slice|null}}
 *   below: refused on the end of a slice whose pull request merged or closed, the step ABOVE_SETTLED[below.state];
 *   refused without it only where standingOf was: where the slice stands is not known
 */
export function plannedBase(input) {
  const { graph, entry, standing, named, defaultBase } = input;
  const index = entry?.index ?? null;
  const lower = lowerOf(graph, entry);

  if (standing?.kind === 'settled') {
    if (!standing.ok) return { ok: false, error: `${standing.error}\n` };
    if (standing.onBase) return { ok: true, base: defaultBase, index };

    const below = standing.below;
    if (below.state === 'merged') {
      return {
        ok: false,
        below,
        error:
          `${input.branch} stands on ${standing.base.slice(0, 12)}, where slice #${below.index} ended, and #${below.pr} merged: ` +
          `${standing.baseBranch} does not have that commit, so a pull request against ${defaultBase} would carry slice #${below.index}'s ` +
          'commits as well as its own.\n' +
          `  /pd:${state.ABOVE_SETTLED.merged} ${input.issue} moves the branch onto ${defaultBase} past the merge, and this runs again from there.\n`,
      };
    }
    // Closed, with the base branch named by hand: the person's, and it opens.
    if (named !== defaultBase) {
      return {
        ok: false,
        below,
        error:
          `slice #${below.index}'s pull request #${below.pr} closed without merging: its work will not land, and ${input.branch} stands on it, ` +
          'so no pull request opens for it as it is cut.\n' +
          `  What slice #${index} carries is then a new cut — /pd:${state.ABOVE_SETTLED.closed} ${input.issue}, approved again — or, to ship it with\n` +
          `  that work, open against ${defaultBase} with --base ${defaultBase}, and the body says the diff carries slice #${below.index}'s.\n`,
      };
    }
  }

  const stackedOn = lower?.branch ?? null;
  const base = named ?? stackedOn ?? defaultBase;
  if (base !== defaultBase) return { ok: null, base, index, stackedOn, lower };
  return { ok: true, base, index };
}

/**
 * Whether upstream has a branch, as the record says: what `pdkit next` reads
 * where pullRequestBase asks gh (plannedBase's `ok: null`), since it asks the
 * network nothing.
 *
 * Every pull request opens from the fork, `--head <owner>:<branch>`, and
 * publish pushes the branch there. A branch of the fork is a branch of
 * upstream only when the fork is upstream itself; then one whose pull request
 * is open is there, since GitHub keeps the head of an open pull request. From
 * a fork it is the fork's, and upstream refuses it as a base: a stack is not
 * expressible there, which is the refusal pullRequestBase measures. Null when
 * repo.fork is not set: where the branches are pushed is not on record.
 *
 * @param {{config: object, branch: string, book: {prs?: Array<{state: string, branch?: string|null}>}|null}} input
 * @returns {boolean|null}
 */
export function upstreamOnRecord(input) {
  const fork = get(input.config, 'repo.fork');
  if (typeof fork !== 'string' || !fork.includes('/')) return null;
  if (fork.toLowerCase() !== String(get(input.config, 'repo.upstream') ?? '').toLowerCase()) return false;
  return (input.book?.prs ?? []).some((entry) => entry.state === 'open' && entry.branch === input.branch);
}

/**
 * The slice a slice is stacked on, as the graph declares it, or null.
 *
 * @param {import('./slice.js').Graph|null} graph
 * @param {import('./slice.js').Slice|null} entry
 * @returns {import('./slice.js').Slice|null}
 */
function lowerOf(graph, entry) {
  return entry?.baseSlice ? (graph?.slices.find((item) => item.index === entry.baseSlice) ?? null) : null;
}

/**
 * How the record comes to say the slice below merged, which is what lets the
 * pull request open against the base branch: a refresh reads it from GitHub.
 *
 * @param {number|null|undefined} number  the slice below's pull request
 * @returns {string}
 */
function readMerged(number) {
  return Number.isInteger(number) ? `#${number} is read merged — pdkit pr refresh ${number} —` : 'its pull request is read merged — pdkit pr refresh <k> —';
}

/**
 * Open the pull request, record it, and move the issue to pr-open.
 *
 * Throws when GitHub refuses; `unrecorded` is set when the pull request exists
 * and the record could not follow it.
 *
 * @param {{issue: number, branch: string, base: string, index: number|null, title: string, body: string, config: object, home: string}} input
 * @returns {Promise<{result: {number: number|null, url: string, base: string}, unrecorded: string|null}>}
 */
export async function openPullRequest(input) {
  // gh.createPullRequest verifies and spends the token itself. It is not
  // trusted from here: the pre-bash hook cannot see a child process, so this is
  // the only place that check can live for the plugin's own path.
  const result = await gh.createPullRequest({
    head: input.branch,
    base: input.base,
    title: input.title,
    body: input.body,
    config: input.config,
    home: input.home,
  });

  // Registered here rather than left to the flow. A pull request whose number
  // exists only in the transition reason is a pull request no later command
  // can find, and a step that can be forgotten is a step that will be.
  if (result.number) {
    await pr.register({
      issue: input.issue,
      number: result.number,
      slice: input.index,
      branch: input.branch,
      // What was opened, not what was asked for.
      base: result.base,
      url: result.url,
      home: input.home,
    });
  }

  const moved = await state.transition(input.issue, 'pr-open', { reason: `#${result.number} ${result.url}`, home: input.home });
  return { result, unrecorded: moved.ok ? null : moved.error };
}
