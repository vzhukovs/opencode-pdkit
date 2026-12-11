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

// Validation as an entity (spec section 2.2, invariant 5) — where each run and
// step was measured, against the tree a finish records: what was measured on
// that tree, what is carried over from another, and what a finish asks for
// that was not measured there; and the trees the e2e series ran on, each with
// its green runs in a row, for what reads the series against a branch.
//
// Derived from the record and the tree handed in, and nothing else: no file is
// read and git is not run here. Whether the codified spec is in the tree, and
// which files a tree holds as a branch does, are the facade's questions,
// asked of git through lib/repo.js. A leaf of the package beside verdict.js,
// which it imports.

import { green, statusOf, streak } from './verdict.js';

/** @typedef {import('../validation.js').Record_} Record_ */

/**
 * A step a finish counted that was measured on another tree than the one the
 * finish ran on: its ID, and the commit and the tree it was attached on, null
 * where none was read.
 *
 * @typedef {object} Carried
 * @property {string} id
 * @property {string|null} head
 * @property {string|null} tree
 */

/**
 * What a finish asks for that the record does not hold on its tree: `run`, a
 * green `pdkit validate run` of the codified spec; `series`, the spec's runs
 * green in a row; `step`, a step with an artefact or a run.
 *
 * @typedef {{kind: 'run', spec: string} | {kind: 'series', spec: string, consecutive: number, wanted: number} | {kind: 'step'}} Missing
 */

/**
 * The steps the outcome counts — every one not set aside — that were measured
 * on another tree than `tree`, or where no tree was read: a step attached
 * outside a repository, or before steps kept theirs.
 *
 * Not a refusal. A change need not touch every scenario, and which of these
 * still describe the code is the validation's judgment; the list is what that
 * judgment rests on, kept with the finish so the record says what was
 * measured where. None for a finish that names no tree: nothing can be said
 * to be measured on it.
 *
 * @param {Record_} record
 * @param {string|null} tree
 * @returns {Carried[]}
 */
export function carriedOver(record, tree) {
  if (!tree) return [];
  return record.steps
    .filter((step) => !step.superseded && step.tree !== tree)
    .map((step) => ({ id: step.id, head: step.head ?? null, tree: step.tree ?? null }));
}

/**
 * The codified spec's runs on `tree`: how many were green in a row, counted
 * from the latest of them, and whether one of the green ones was
 * `pdkit validate run`'s — the run attached as a step, whose evidence its
 * entry in the series names. A run of `pdkit e2e stability` is no step's.
 *
 * Runs on other trees are left out rather than read as breaks in the streak:
 * a red run on a tree the branch has left says nothing about this one.
 *
 * @param {Record_} record
 * @param {string} tree
 * @returns {{consecutive: number, stepped: boolean}}
 */
export function seriesOn(record, tree) {
  const runs = (record.e2e?.runs ?? []).filter((run) => run.tree === tree);
  const attached = new Set(record.steps.map((step) => step.evidence?.path).filter(Boolean));
  return {
    consecutive: streak(runs),
    stepped: runs.some((run) => green(run) && attached.has(run.evidence)),
  };
}

/**
 * The trees the codified spec's runs were made on, the one run on last first,
 * each with how many of its runs were green in a row there (seriesOn); and
 * how many runs name no tree — recorded before runs kept theirs — which stand
 * for none and lengthen no series.
 *
 * @param {Record_} record
 * @returns {{trees: Array<{tree: string, consecutive: number}>, untreed: number}}
 */
export function seriesTrees(record) {
  const runs = record.e2e?.runs ?? [];
  /** @type {string[]} */
  const order = [];
  for (const run of [...runs].reverse()) {
    if (run.tree && !order.includes(run.tree)) order.push(run.tree);
  }
  return {
    trees: order.map((tree) => ({ tree, consecutive: seriesOn(record, tree).consecutive })),
    untreed: runs.filter((run) => !run.tree).length,
  };
}

/**
 * What a finish on `tree` asks for that the record does not hold there.
 *
 * With a spec codified that the tree holds — `spec`, null otherwise — the
 * codified e2e: a green `pdkit validate run` of it on the tree, the run PASS
 * rests on, and `wanted` runs of it green in a row there, which
 * `pdkit e2e stability` makes. Of any finish, the first from `implemented`
 * too: runs made before the commit that put the spec in the branch ran on
 * another tree. The series as well as the run, because a flake is a property
 * of the test and the code it drives together, and a series run on other code
 * says nothing of this code's.
 *
 * Without one, from `validated` or a state after it — `again`, the validation
 * run again after a fix — a step measured on the tree with an artefact or a
 * run: nothing else would show the code as it is now. From `implemented`,
 * nothing more than the outcome asks.
 *
 * The caller asks this of a finish that would stand — a pass, or unverified.
 * A failed one is a finding about the change, kept as such. A finish that
 * names no tree asks for nothing: it stands for no tree, and the move to
 * `audited` refuses it.
 *
 * @param {{record: Record_, tree: string|null, spec: string|null, wanted: number, again: boolean}} input
 * @returns {Missing[]}
 */
export function unmeasured(input) {
  const { record, tree, spec } = input;
  if (!tree) return [];

  if (spec) {
    const wanted = Math.max(1, input.wanted);
    const series = seriesOn(record, tree);
    /** @type {Missing[]} */
    const missing = [];
    if (!series.stepped) missing.push({ kind: 'run', spec });
    if (series.consecutive < wanted) missing.push({ kind: 'series', spec, consecutive: series.consecutive, wanted });
    return missing;
  }

  if (!input.again) return [];
  const shown = record.steps.some((step) => !step.superseded && step.tree === tree && statusOf(step) !== 'unverified');
  return shown ? [] : [{ kind: 'step' }];
}

/**
 * The refusal of a finish that misses what `unmeasured` found, naming the
 * tree it would stand for and what to run there: `pdkit validate run` and
 * `pdkit e2e stability`, each when it is missing, or the step to attach.
 *
 * @param {{issue: number, head: string|null, tree: string, missing: Missing[], record: Record_}} input
 * @returns {string}
 */
export function refusal(input) {
  const { issue, missing, record } = input;
  const where = `tree ${short(input.tree)}${input.head ? ` at ${short(input.head)}` : ''}`;
  const finishAgain = `  then pdkit validate finish --issue ${issue} again.`;

  if (missing.some((entry) => entry.kind === 'step')) {
    const carried = carriedOver(record, input.tree);
    return (
      `issue ${issue}: nothing on record was measured on ${where}, the tree this finish would stand for — no step attached on it has an artefact or a run.` +
      `${carried.length ? ` The steps it would count were measured elsewhere: ${byTree(carried)}.` : ''}\n` +
      `  Drive what the change touched, and attach it from the issue's tree:\n` +
      `    pdkit validate attach --issue ${issue} --title "<what was checked>" --evidence <file> --observed "<what it shows>"\n` +
      `    or --run "<command>" in place of --evidence and --observed, for what a command shows\n` +
      finishAgain
    );
  }

  const run = missing.find((entry) => entry.kind === 'run');
  const series = /** @type {{kind: 'series', spec: string, consecutive: number, wanted: number}|undefined} */ (missing.find((entry) => entry.kind === 'series'));
  const spec = /** @type {{spec: string}} */ (run ?? series).spec;
  const facts = [run ? 'no green run of pdkit validate run on it' : null, series ? `${series.consecutive} of ${series.wanted} green in a row on it` : null]
    .filter(Boolean)
    .join(', and ');
  const elsewhere = [...new Set((record.e2e?.runs ?? []).filter((entry) => entry.tree !== input.tree).map((entry) => entry.tree ?? null))];

  return (
    `issue ${issue}: ${spec} is codified, and has not run green on ${where}, the tree this finish would stand for — ${facts}.` +
    `${elsewhere.length ? ` Its runs on record ran on ${elsewhere.map((tree) => (tree ? `tree ${short(tree)}` : 'no recorded tree')).join(', ')}: before a commit, or on code the branch has left.` : ''}\n` +
    `  Run, from the issue's tree:\n` +
    `${run ? `    pdkit validate run --issue ${issue}        the run PASS rests on, attached as a step\n` : ''}` +
    `${series ? `    pdkit e2e stability --issue ${issue}       ${series.wanted} green in a row\n` : ''}` +
    finishAgain
  );
}

/**
 * Carried steps grouped by the tree each was measured on:
 * `V1, V2 on tree 2f1c09ab; V4 on no recorded tree`.
 *
 * @param {Carried[]} carried
 * @returns {string}
 */
function byTree(carried) {
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const entry of carried) {
    const where = entry.tree ? `tree ${short(entry.tree)}` : 'no recorded tree';
    groups.set(where, [...(groups.get(where) ?? []), entry.id]);
  }
  return [...groups].map(([where, ids]) => `${ids.join(', ')} on ${where}`).join('; ');
}

/**
 * A commit or a tree by its first eight characters, as the entry rules and
 * the journal name them.
 *
 * @param {string} sha
 * @returns {string}
 */
function short(sha) {
  return sha.slice(0, 8);
}
