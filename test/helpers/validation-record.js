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

// A validation finished on a tree, for suites that walk an issue through
// `audited` and are not about the validation.
//
// The move to `audited` reads the latest finish of the validation, as it
// reads the review of the branch, and refuses one that names no tree, ran on
// another tree than the branch stands on, or failed. A fixture standing past
// it finishes one through lib/validation.js, from a step it attached, rather
// than writing validation.json by hand, which would keep passing after the
// shape changed.
//
// Outside `test/*.test.js`, so the runner does not collect it as a suite.

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { capture } from '../../lib/evidence.js';
import { attach, codify, finish, read, recordRun } from '../../lib/validation.js';
import { emits, exits } from './commands.js';

/** The tree a fixture's validation ran on, unless it names another. */
export const VALIDATED_TREE = 'f'.repeat(40);

/**
 * Attach one step and finish the validation on `tree`, moving nothing: a
 * fixture walks the machine itself. The step is a captured run, green unless
 * `failing`, so the outcome is `pass` or `fail` and no step is left without
 * an artefact for a preflight check to ask about. It is attached on the tree
 * the finish records, as a finish from `validated` asks a step to be.
 *
 * @param {number} issue
 * @param {{home: string, head?: string|null, tree?: string|null, branch?: string|null, failing?: boolean}} options
 * @returns {Promise<Awaited<ReturnType<typeof finish>>>}
 */
export async function validationFinished(issue, options) {
  const head = options.head ?? null;
  const tree = options.tree === undefined ? VALIDATED_TREE : options.tree;
  const run = await capture({ command: options.failing ? exits(1) : emits('ok\n') });
  const attached = await attach({ issue, home: options.home, title: 'the scenario, driven in a fixture', run, head, tree });
  if (!attached.ok) throw new Error(`validationFinished: ${attached.error}`);

  const finished = await finish({
    issue,
    home: options.home,
    head,
    tree,
    branch: options.branch ?? null,
    transition: false,
  });
  if (!finished.ok && !options.failing) throw new Error(`validationFinished: ${finished.error}`);
  return finished;
}

/**
 * `spec` codified, and `runs` green runs of it recorded on `tree` — or on no
 * tree, with `tree: null`, as runs recorded before runs kept theirs — through
 * lib/validation.js, for suites about what reads the series rather than what
 * runs it. Codifying reads the spec from a repository, so it is written into
 * a scratch one first: what is compared later is the tree, not the spec's
 * digest.
 *
 * @param {number} issue
 * @param {{home: string, spec: string, tree: string|null, runs?: number}} options
 */
export async function seriesRecorded(issue, options) {
  const scratch = await mkdtemp(join(tmpdir(), 'pdkit-series-'));
  try {
    await mkdir(dirname(join(scratch, options.spec)), { recursive: true });
    await writeFile(join(scratch, options.spec), 'test("a fixture", () => {});\n');
    const codified = await codify({ issue, home: options.home, repoRoot: scratch, spec: options.spec });
    if (!codified.ok) throw new Error(`seriesRecorded: ${codified.error}`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  for (let count = 0; count < (options.runs ?? 3); count += 1) {
    const index = ((await read(issue, { home: options.home }))?.e2e.runs.length ?? 0) + 1;
    const run = await capture({ command: emits('1 passed\n') });
    const recorded = await recordRun({ issue, home: options.home, index, run, head: null, tree: options.tree });
    if (!recorded.ok) throw new Error(`seriesRecorded: ${recorded.error}`);
  }
}
