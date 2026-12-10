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

// `pdkit diagnosis`: the diagnosis of a bug before it is planned — the repro
// tree on the base, the loop pdkit runs there, and what the diagnosis
// concluded, rendered to diagnosis.md.
//
// The handler only. Argument parsing and dispatch stay in lib/cli.js, which
// registers this module in REGISTRY; what more than one handler needs is in
// ./support.js. lib/diagnosis.js owns the record and counts the runs; this
// file makes the captures and renders, which that module cannot reach.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { get, issueDir, resolveHome } from '../config.js';
import * as diagnosis from '../diagnosis.js';
import * as evidence from '../evidence.js';
import * as git from '../git.js';
import { nextContext } from '../next-context.js';
import * as render from '../render.js';
import { resolveBase } from '../repo.js';
import * as state from '../state.js';
import * as worktree from '../worktree.js';
import { EXIT, describeRun, issueFlag, printJson, refusedRef, repoContext } from './support.js';

export const flags = ['issue', 'ref', 'command', 'symptom', 'runs', 'outcome', 'values', 'reason'];

export const ACTIONS = {
  start,
  run: runLoop,
  record,
  waive,
  show,
};

/**
 * How many runs one `pdkit diagnosis run` makes at most. Enough to pin the
 * rate of a bug that shows once in five; a loop that needs more is a loop to
 * tighten first.
 */
const MAX_RUNS = 100;

/**
 * The diagnosis of a bug before it is planned.
 *
 * @param {string[]} args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
export async function run(args, flags) {
  const action = args[0];
  if (!Object.hasOwn(ACTIONS, action)) {
    process.stderr.write(`pdkit diagnosis: unknown action "${action ?? ''}" (${Object.keys(ACTIONS).join(', ')})\n`);
    return EXIT.ERROR;
  }

  const issue = issueFlag(flags);
  if (!Number.isInteger(issue)) {
    process.stderr.write(`pdkit diagnosis ${action}: --issue <n> is required\n`);
    return EXIT.ERROR;
  }

  // A diagnosis belongs to an issue triage has read: what it reproduces is
  // the symptom issue.md quotes, and what it unblocks is the move out of
  // `triaged`. One for an issue the machine has never seen is a typo.
  const repo = await repoContext(flags);
  const home = resolveHome({ repoRoot: repo.root ?? undefined });
  const record = await state.read(issue, { home });
  if (!record.createdAt) {
    process.stderr.write(`pdkit diagnosis ${action}: issue ${issue} has no record — /pd:triage ${issue} comes first\n`);
    return EXIT.ERROR;
  }

  return ACTIONS[action]({ issue, repo, home, record }, flags);
}

/**
 * The repro tree, on the base and detached, and the start of the phase in the
 * journal. Run again, it finds the tree where it is and starts nothing new.
 *
 * The base as `upstream/main` when the clone has it, as everything that
 * measures against the base reads it: a local branch days behind reproduces a
 * bug upstream may have fixed since.
 */
async function start({ issue, repo, home }, flags) {
  if (!repo.root) {
    process.stderr.write(`pdkit diagnosis start: ${repo.problems.join('; ')}\n`);
    return EXIT.ERROR;
  }

  let ref = typeof flags.ref === 'string' ? flags.ref : null;
  if (ref !== null && refusedRef('pdkit diagnosis start', issue, ref)) return EXIT.ERROR;
  if (ref === null) {
    const base = await resolveBase({ cwd: repo.root, base: String(get(repo.config, 'repo.base_branch') ?? 'main'), config: repo.config });
    if (base.kind === 'unresolved') {
      process.stderr.write(`pdkit diagnosis start: neither ${base.ref} nor its upstream resolves here; name the base with --ref\n`);
      return EXIT.ERROR;
    }
    ref = base.ref;
  }

  const name = worktree.reproName(issue);
  const created = await worktree.create({ repoRoot: repo.root, name, ref, detach: true, issue, config: repo.config, home });
  if (!created.ok) {
    process.stderr.write(`pdkit diagnosis start: ${created.error}\n`);
    return EXIT.ERROR;
  }

  const path = /** @type {string} */ (created.path);
  const head = await git.trimmedOrNull(['rev-parse', '--short', 'HEAD'], { cwd: path });
  await diagnosis.started({ issue, tree: name, ref: `${ref}${head ? ` (${head})` : ''}`, home });

  if (flags.json) {
    printJson({ path, created: Boolean(created.created), ref, head });
    return EXIT.OK;
  }
  process.stdout.write(
    `${path}${created.created ? '' : ' (already there)'}\n` +
      `  ${created.created ? `detached at ${ref}${head ? `, ${head}` : ''}` : `at ${head ?? 'an unknown commit'}, as the diagnosis left it`}: ` +
      "the loop, its harness and the tagged instrumentation are written here, and none of it reaches the issue's branch\n" +
      (created.copied?.length ? `  copied: ${created.copied.join(', ')}\n` : '') +
      `  pdkit diagnosis run --issue ${issue} --command "<the loop>" --symptom "<text a red run prints>" --runs <N> runs it here\n`,
  );
  return EXIT.OK;
}

/**
 * Run the loop in the repro tree, N times, and keep what pdkit saw.
 *
 * The runs are this command's own captures, made one after another in the
 * tree; the counts are taken from them, and the run kept whole is written to
 * diagnosis/L<k>.md in the receipt format, digest and all. Red on the symptom
 * is what the loop is for, so a red run is a result rather than a failure, and
 * the command exits 0 once the loop is kept.
 */
async function runLoop({ issue, repo, home }, flags) {
  const command = typeof flags.command === 'string' ? flags.command.trim() : '';
  const symptom = typeof flags.symptom === 'string' ? flags.symptom : '';
  if (command === '' || symptom.trim() === '') {
    process.stderr.write(
      'pdkit diagnosis run: --command "<the loop>" and --symptom "<text a red run prints>" are required.\n' +
        "  The symptom is what makes the loop this bug's: a run counts as red when it exits non-zero and its output carries it.\n",
    );
    return EXIT.ERROR;
  }

  const runs = flags.runs === undefined ? 1 : Number(flags.runs);
  if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS) {
    process.stderr.write(`pdkit diagnosis run: --runs takes a whole number from 1 to ${MAX_RUNS}\n`);
    return EXIT.ERROR;
  }

  if (!repo.root) {
    process.stderr.write(`pdkit diagnosis run: ${repo.problems.join('; ')}\n`);
    return EXIT.ERROR;
  }
  const tree = await worktree.byName({ repoRoot: repo.root, name: worktree.reproName(issue), config: repo.config });
  if (!tree) {
    process.stderr.write(`pdkit diagnosis run: issue ${issue} has no repro tree — pdkit diagnosis start --issue ${issue}\n`);
    return EXIT.ERROR;
  }

  // What the loop ran on: the commit, and what the tree had changed beside it
  // — the harness, the instrumentation — which a reader of the count needs.
  const commit = await git.trimmedOrNull(['rev-parse', 'HEAD'], { cwd: tree.path });
  const status = await git.trimmedOrNull(['status', '--porcelain'], { cwd: tree.path });
  const modified = (status ?? '')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.slice(3));

  const id = diagnosis.nextLoopId(await diagnosis.read(issue, { home }));
  const captures = [];
  for (let at = 0; at < runs; at += 1) captures.push(await evidence.capture({ command, cwd: tree.path }));

  const counted = diagnosis.tally(captures, symptom);
  const kept = captures[counted.kept];
  const written = await evidence.writeReceipt({
    issue,
    taskId: `${id} — run ${counted.kept + 1} of ${runs}`,
    path: diagnosis.capturePath(id),
    run: kept,
    commit,
    files: modified,
    home,
  });

  const added = await diagnosis.addLoop({ issue, id, command, symptom, captures, commit, modified, home });
  if (!added.ok) {
    process.stderr.write(`pdkit diagnosis run: ${added.error}\n`);
    return EXIT.ERROR;
  }

  const loop = added.loop;
  if (flags.json) {
    printJson(loop);
    return EXIT.OK;
  }
  const others = [loop.other ? `${loop.other} red without the symptom` : '', loop.killed ? `${loop.killed} killed or cut short` : ''].filter(Boolean);
  process.stdout.write(
    `${loop.id}: red on the symptom in ${loop.red} of ${loop.runs} run(s)${others.length ? ` — ${others.join(', ')}` : ''}\n` +
      `  run ${loop.capture.run} kept whole: ` +
      describeRun({ path: join(issueDir(home, issue), loop.capture.path), run: kept, digest: written.digest }),
  );
  if (loop.red === 0 && loop.other > 0) {
    process.stdout.write('  red only without the symptom: the loop fails on something else, and that is a loop for another bug\n');
  }
  return EXIT.OK;
}

/**
 * Record what the diagnosis concluded, from a values file, and render
 * diagnosis.md from the record.
 */
async function record({ issue, home }, flags) {
  if (typeof flags.values !== 'string') {
    process.stderr.write(`pdkit diagnosis record: --outcome <${diagnosis.RECORDED.join('|')}> --values <f.json> are required\n`);
    return EXIT.ERROR;
  }

  let values;
  try {
    values = JSON.parse(await readFile(flags.values, 'utf8'));
  } catch (error) {
    process.stderr.write(`pdkit diagnosis record: ${flags.values} is not a JSON values file (${error.message})\n`);
    return EXIT.ERROR;
  }

  const recorded = await diagnosis.recordOutcome({ issue, outcome: typeof flags.outcome === 'string' ? flags.outcome : '', values, home });
  if (!recorded.ok) {
    process.stderr.write(`pdkit diagnosis record: nothing was recorded:\n${recorded.problems.map((problem) => `  ✘ ${problem}\n`).join('')}`);
    return EXIT.ERROR;
  }

  return written(issue, home, recorded.record, flags);
}

/**
 * The person's waiver: this bug is planned without a diagnosis, and why.
 */
async function waive({ issue, home }, flags) {
  const waived = await diagnosis.waive({ issue, reason: typeof flags.reason === 'string' ? flags.reason : '', home });
  if (!waived.ok) {
    process.stderr.write(`pdkit diagnosis waive: ${waived.error}\n`);
    return EXIT.ERROR;
  }
  return written(issue, home, waived.record, flags);
}

/**
 * diagnosis.md, rendered from the record just written, and the step after it.
 *
 * @param {number} issue
 * @param {string} home
 * @param {import('../diagnosis.js').Record_} found
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function written(issue, home, found, flags) {
  const values = /** @type {Record<string, string>} */ (diagnosis.renderValues(issue, found));
  const path = await render.write({ issue, template: 'diagnosis', path: 'diagnosis.md', values, home });
  const entry = /** @type {import('../diagnosis.js').Outcome} */ (diagnosis.current(found));

  if (flags.json) {
    printJson({ path, ...entry });
    return EXIT.OK;
  }
  const record = await state.read(issue, { home });
  const step = state.nextStep(record, await nextContext(record, { home }));
  process.stdout.write(`${path}\n  ${entry.outcome}, recorded ${entry.at}\n${step ? `  next: ${step}\n` : ''}`);
  return EXIT.OK;
}

/**
 * What is on record: whether a diagnosis is due, each loop, and the outcome.
 */
async function show({ issue, home, record }, flags) {
  const found = await diagnosis.read(issue, { home });
  const facts = await diagnosis.facts(record, { home });

  if (flags.json) {
    printJson({ issue, ...facts, ...found });
    return EXIT.OK;
  }

  const nature = facts.nature === null ? 'its nature is not recorded (issue.md has no Nature line)' : `a ${facts.nature}`;
  process.stdout.write(`issue ${issue}: ${nature}${facts.due ? ', diagnosed before it is planned' : ''}\n`);
  if (found.loops.length === 0) process.stdout.write('  no loop has run\n');
  for (const loop of found.loops) {
    const others = [loop.other ? `${loop.other} red without it` : '', loop.killed ? `${loop.killed} killed` : ''].filter(Boolean);
    process.stdout.write(`  ${loop.id}  red on the symptom in ${loop.red} of ${loop.runs}${others.length ? ` (${others.join(', ')})` : ''}  ${loop.command}\n`);
  }
  const entry = diagnosis.current(found);
  process.stdout.write(entry ? `  ${entry.outcome}, recorded ${entry.at} — diagnosis.md\n` : '  no outcome recorded\n');
  return EXIT.OK;
}
