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

// Preflight check: e2e stability
//
// A new test under tests/playwright has to pass validation.e2e_stability_runs
// times in a row before it can go anywhere. A flake carried into someone
// else's repository is the worst thing this workflow could deliver.
//
// And the series has to have run on the code being shipped. A flake is a
// property of the test and the code it drives together, and after the cut a
// fix lands on the slice's branch while the working branch the slices were
// cut from stays at the cut: a series run before the fix measured other code.
// So the series stands for a slice only on a tree that holds the slice's files
// — its own and those of the slices it stands on, short of one whose pull
// request merged or closed — exactly as its branch does
// (validation.seriesHolding). The tree the validation ran its series on holds
// a slice cut cleanly from it, so the first push runs nothing again; a series
// run on the branch after a fix holds it by construction; a squash keeps both.
// The spec is one of those files, so an edit to it is a difference like any
// other — which is what the digest of the spec on disk was checked for here,
// while saying nothing of the code it drives. A run that names no tree stands
// for none.

import { get } from '../../config.js';
import { filesShipped } from '../../slice.js';
import { read, seriesHolding } from '../../validation.js';

/** @type {string} */
export const id = 'e2e-stability';

/** @type {boolean} */
export const blocking = true;

/** Where e2e tests live in this repository. */
const E2E = /(^|\/)tests\/playwright\/.*\.spec\.[cm]?ts$/;

/**
 * @param {import('../index.js').PreflightContext} context
 * @returns {Promise<import('../index.js').CheckResult>}
 */
export async function run(context) {
  const added = context.changed.filter((entry) => entry.status !== 'D' && E2E.test(entry.path)).map((entry) => entry.path);

  if (added.length === 0) {
    return { id, status: 'pass', blocking, summary: 'no e2e test in this diff' };
  }

  const wanted = Number(get(context.config, 'validation.e2e_stability_runs') ?? 3);
  const record = await read(context.issue, { home: context.home });

  if (!record?.e2e.spec) {
    return {
      id,
      status: 'fail',
      blocking,
      summary: `${added.length} e2e test(s) in the diff, and no series was recorded for any of them`,
      output: added.join('\n'),
      remedy: `pdkit validate codify --issue ${context.issue} --spec <path>, then pdkit e2e stability --issue ${context.issue}`,
    };
  }

  // The diff can carry a test the series never measured. Reporting the series
  // as covering it would be this check answering about a different file.
  if (!added.includes(record.e2e.spec)) {
    return {
      id,
      status: 'fail',
      blocking,
      summary: `the recorded series is for ${record.e2e.spec}, which is not what this diff adds`,
      output: added.join('\n'),
      remedy: `run the series for the test being shipped: pdkit e2e stability --issue ${context.issue}`,
    };
  }

  const spec = record.e2e.spec;
  // The slice's branch under a graph; with none, the branch the tree is on,
  // unless a ref was named.
  const branch = context.ref !== 'HEAD' ? context.ref : (context.branch ?? context.ref);
  // Under a graph, the slice's files and those below it, with whatever else
  // its branch changes; with none, the branch is the whole change. Not a
  // slice whose pull request merged or closed, nor any below it: its files are
  // upstream's now, or abandoned, and no longer the stack's to ship.
  const paths =
    context.sliceGraph && context.sliceRecord
      ? await filesShipped(context.sliceGraph, context.sliceRecord, { repoRoot: context.repoRoot, config: context.config, ref: context.ref, settled: context.settled })
      : context.changedFiles;
  const series = await seriesHolding({ issue: context.issue, home: context.home, record, ref: context.headSha ?? context.ref, paths, repoRoot: context.repoRoot, wanted });
  const ships = `the ${paths.length} file(s) ${branch} ships as the branch has them`;

  if (series.standing) {
    return {
      id,
      status: 'pass',
      blocking,
      summary: `${spec} passed ${series.standing.consecutive} times in a row on tree ${short(series.standing.tree)}, which has ${ships}`,
    };
  }

  return {
    id,
    status: 'fail',
    blocking,
    summary: why(series, { spec, branch, ships }),
    output: [
      ...series.trees.map(
        (entry) =>
          `tree ${entry.tree.slice(0, 12)}: ${entry.consecutive} green in a row; ` +
          (entry.differs === null ? 'not compared — git could not read it here' : entry.differs.length > 0 ? `differs in ${entry.differs.join(', ')}` : 'holds the files'),
      ),
      ...(series.untreed > 0 ? [`${series.untreed} run(s) name no tree`] : []),
    ].join('\n'),
    remedy: `on ${branch}, from the issue's tree: pdkit validate run --issue ${context.issue}, then pdkit e2e stability --issue ${context.issue}`,
  };
}

/**
 * Why no series on record stands for the branch, no wider than what was
 * read: no run that names a tree, a tree that holds the files short of the
 * runs wanted, or the files the latest series' tree holds otherwise.
 *
 * @param {Awaited<ReturnType<typeof seriesHolding>>} series
 * @param {{spec: string, branch: string, ships: string}} about
 * @returns {string}
 */
function why(series, about) {
  if (series.trees.length === 0) {
    return series.untreed > 0
      ? `the ${series.untreed} run(s) of ${about.spec} on record name no tree, so none stands for the code on ${about.branch}`
      : `${about.spec} has no run on record, so no series stands for the code on ${about.branch}`;
  }

  const holding = series.trees.find((entry) => entry.differs?.length === 0);
  if (holding) return `${holding.consecutive} of ${series.wanted} green in a row on tree ${short(holding.tree)}, which has ${about.ships}`;

  const [latest] = series.trees;
  const how = latest.differs === null ? 'could not be compared here' : `differs in ${fewOf(latest.differs)}`;
  return `no series of ${about.spec} ran on the code ${about.branch} ships: the latest, ${latest.consecutive} green in a row on tree ${short(latest.tree)}, ${how}`;
}

/**
 * Paths in a sentence, three at most and the count of the rest.
 *
 * @param {string[]} paths
 * @returns {string}
 */
function fewOf(paths) {
  if (paths.length > 3) return `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more`;
  return paths.length < 2 ? paths.join('') : `${paths.slice(0, -1).join(', ')} and ${paths.at(-1)}`;
}

/**
 * A commit or a tree by its first eight characters.
 *
 * @param {string} sha
 * @returns {string}
 */
function short(sha) {
  return sha.slice(0, 8);
}
