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

// The diagnosis of a bug before it is planned (/pd:diagnose): whether one is
// due, the loops pdkit ran in the repro tree and what each showed, and what
// the diagnosis concluded.
//
// A bug used to go from triage to a plan designed from the scouts' map, and
// the record says what that cost: three of the four bugs that went through a
// plan had it rebuilt once the cause was finally measured. One plan's first
// task was to reproduce the bug, and the run it made blamed the other of its
// two hypotheses; another's first task was to attribute a freeze to a defect,
// and the plan was rewritten on what it found; in a third, a cause was
// retracted twice because the measurement could not tell the user's symptom
// from a look-alike. So the bug is reproduced on the base before the plan, and
// the plan starts from what was measured.
//
// Owns `diagnosis.json`. Two lists, appended to and never rewritten:
//
//   loops     each `pdkit diagnosis run`: the command, the text a red run's
//             output carries, and what its runs did. Counted here from the
//             captures pdkit made itself, the way `validate attach --run`
//             captures: there is no input through which a count, an exit code
//             or an output could be handed in, so a `reproduced` outcome
//             stands on a red run pdkit saw rather than on prose.
//   outcomes  what the diagnosis concluded; the last one is the diagnosis.
//             One taken again — the reporter answered, the bug was diagnosed
//             afresh — keeps the earlier one beside it.
//
// Collect facts, reach no verdict: whether a hypothesis is the cause is the
// diagnosis's reading, kept as it was written. What is checked is what can be:
// that a reproduced bug has a loop that went red on its symptom, that every
// part an outcome names is there.
//
// A leaf: config.js and journal.js and nothing else of lib/, so the entry rule
// (lib/state/entry.js), lib/next-context.js and the session-start summary read
// it without a cycle. Capturing a run and rendering diagnosis.md need
// lib/evidence.js and lib/render.js, which reach lib/state.js; `pdkit
// diagnosis` does both, and hands the captures in.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { issueDir, resolveHome } from './config.js';
import { append as appendJournal } from './journal.js';

/** The record, in the issue's directory. */
const FILE = 'diagnosis.json';

/**
 * The routes a bug is diagnosed on before it is planned. Not quickfix: a fix
 * small enough for that route is described in one sentence at triage, and the
 * route has no plan to be rebuilt.
 */
export const ROUTES = ['standard', 'multi-slice', 'redo'];

/** What a diagnosis can conclude. */
export const OUTCOMES = ['reproduced', 'not-reproduced', 'out-of-repo', 'waived'];

/**
 * The outcomes `pdkit diagnosis record` writes. `waived` is not one: it is the
 * person's, with a reason, through `pdkit diagnosis waive`, as `task unblock`
 * takes its reason.
 */
export const RECORDED = ['reproduced', 'not-reproduced', 'out-of-repo'];

/** Where a hypothesis stands. */
export const STATUSES = ['confirmed', 'ruled-out', 'untested'];

/**
 * The runs a loop a `reproduced` outcome stands on has to have made. One run
 * is not a rate, and says nothing about whether the next one goes red too:
 * a loop is either red on every run or red at a rate that was measured.
 */
export const MIN_RUNS = 3;

/**
 * Hypotheses a `reproduced` outcome lists, at the least. One anchors on the
 * first plausible idea, which is how a plan came to carry two hypotheses and
 * blame the wrong one.
 */
export const MIN_HYPOTHESES = 3;

/** The journal event where the phase starts: the repro tree is there. */
export const STARTED = 'diagnosis-started';

/** The journal event of an outcome, whichever it is. */
export const DIAGNOSED = 'diagnosed';

/** How many lines of a red run that carry the symptom diagnosis.md quotes. */
const QUOTED_LINES = 5;

/** How much of one such line. */
const QUOTED_WIDTH = 300;

/** `- Nature: bug` in issue.md, as templates/issue.md writes it. */
const NATURE = /^-[ \t]*Nature:[ \t]*([A-Za-z][\w-]*)/m;

/** `file:line`, `file:line-line`: where a cause is. */
const LOCATION = /\S+:\d+(?:-\d+)?/;

/**
 * One run of a loop, as pdkit captured it.
 *
 * @typedef {object} Run
 * @property {number|null} exitCode   null when the run was killed or its output cut short
 * @property {number} durationMs
 * @property {boolean} symptom        the output carried the loop's symptom text
 * @property {'red'|'other'|'green'|'killed'} verdict
 */

/**
 * @typedef {object} Loop
 * @property {string} id                 L1, L2…
 * @property {string} command
 * @property {string} symptom            the text a red run's output carries
 * @property {string|null} commit        HEAD of the repro tree
 * @property {string[]} modified         what the tree had changed beside it: the harness, the instrumentation
 * @property {number} runs
 * @property {number} red                exited non-zero, and the output carried the symptom
 * @property {number} other              exited non-zero without it: red for another reason
 * @property {number} green              exited 0
 * @property {number} killed             killed, or cut short: they say nothing either way
 * @property {Run[]} each
 * @property {{path: string, run: number}} capture   the run kept whole: the first red one, or the last
 * @property {string[]} lines            the lines of that run that carry the symptom
 * @property {string} at
 */

/**
 * @typedef {object} Hypothesis
 * @property {string} text
 * @property {string} prediction   "if X is the cause, changing Y makes it disappear"
 * @property {'confirmed'|'ruled-out'|'untested'} status
 */

/**
 * @typedef {object} Outcome
 * @property {'reproduced'|'not-reproduced'|'out-of-repo'|'waived'} outcome
 * @property {string} at
 * @property {string} [reported]           the symptom, in the reporter's words
 * @property {string|null} [loop]          the loop it stands on
 * @property {string} [minimized]
 * @property {Hypothesis[]} [hypotheses]
 * @property {{text: string, at: string[]}} [cause]
 * @property {{verdict: 'exists'|'none', at: string|null, why: string}} [seam]
 * @property {string[]} [tried]
 * @property {string} [why]
 * @property {string[]} [established]
 * @property {string[]} [needed]
 * @property {string} [reason]             waived: the person's
 */

/**
 * @typedef {object} Record_
 * @property {Loop[]} loops
 * @property {Outcome[]} outcomes
 */

/**
 * The nature triage recorded in an issue record's text, lowercase, or null.
 *
 * @param {unknown} text   issue.md
 * @returns {string|null}
 */
export function natureOf(text) {
  const match = NATURE.exec(String(text ?? ''));
  return match ? match[1].toLowerCase() : null;
}

/**
 * The nature of an issue, from the `- Nature:` line of its issue.md.
 *
 * Read there rather than recorded a second time in state.json: issue.md is
 * what triage wrote after reading it back to the person, every issue triaged
 * since the line existed has it, and a copy of one fact in two files is a
 * copy that disagrees after the next triage renders issue.md again. Null when
 * there is no issue.md or no such line — an adopted issue, one triaged before
 * the line existed — and null is not `bug`: the rule that keys on it refuses
 * only what it knows.
 *
 * @param {number} issue
 * @param {{home?: string}} [options]
 * @returns {Promise<string|null>}
 */
export async function nature(issue, options = {}) {
  try {
    return natureOf(await readFile(join(issueDir(options.home ?? resolveHome(), issue), 'issue.md'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Whether an issue has been answered: a move to `answered` is on record. Its
 * cause is then on record too — the capture the answer asks for, and the
 * findings — and what brings it back to `triaged` is the product work the
 * answer implied.
 *
 * @param {{history?: Array<{to: string}>}} record   the state record
 * @returns {boolean}
 */
export function answered(record) {
  return (record.history ?? []).some((move) => move.to === 'answered');
}

/**
 * Whether an issue is diagnosed before it is planned: a bug, on a route that
 * plans, that has never been planned nor answered.
 *
 * Never planned, and never adopted, because the rule is for new work. An issue
 * planned before it existed — a pull request reworked back to triage, an
 * answer that turned into product work — was planned from what it knew then,
 * and asking it for a diagnosis on its way back would refuse a move it could
 * make the day before. An adopted issue's states before adoption were never
 * recorded, so its history cannot say it was not planned.
 *
 * Never answered: the answer measured the cause, outside this repository, and
 * the issue comes back to triage for the product work the answer implied. A
 * diagnosis there would find the cause outside again, and end in the answer
 * already given; the work went straight to `planned` before that edge
 * existed, and no diagnosis was asked of it either.
 *
 * The route the move to `planned` would record, which is the triaged route or,
 * where none is on record, `standard`. One a move back cleared is not asked
 * here: the move waits for triage to choose it again, and that rule comes
 * first (lib/state/entry.js).
 *
 * @param {{route?: string|null, adopted?: object|null, history?: Array<{to: string}>}} record   the state record
 * @param {string|null} found   the issue's nature
 * @returns {boolean}
 */
export function due(record, found) {
  return (
    found === 'bug' &&
    ROUTES.includes(record.route ?? 'standard') &&
    !record.adopted &&
    !answered(record) &&
    !(record.history ?? []).some((move) => move.to === 'planned')
  );
}

/**
 * Everything recorded for an issue: no loop and no outcome when there is no
 * diagnosis.json.
 *
 * @param {number} issue
 * @param {{home?: string}} [options]
 * @returns {Promise<Record_>}
 */
export async function read(issue, options = {}) {
  let text;
  try {
    text = await readFile(join(issueDir(options.home ?? resolveHome(), issue), FILE), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { loops: [], outcomes: [] };
    throw error;
  }

  const parsed = JSON.parse(text);
  return {
    loops: Array.isArray(parsed?.loops) ? parsed.loops : [],
    outcomes: Array.isArray(parsed?.outcomes) ? parsed.outcomes : [],
  };
}

/**
 * The diagnosis: the last outcome recorded, or null when there is none.
 *
 * @param {Record_} record
 * @returns {Outcome|null}
 */
export function current(record) {
  return record.outcomes.at(-1) ?? null;
}

/**
 * What the next step and the move to `planned` ask of an issue: its nature,
 * whether a diagnosis is due, the outcome on record, and whether the issue
 * was answered — after which a cause outside this repository sends it to no
 * answer again.
 *
 * @param {{issue: number, route?: string|null, adopted?: object|null, history?: Array<{to: string}>}} record   the state record
 * @param {{home?: string}} [options]
 * @returns {Promise<{nature: string|null, due: boolean, outcome: string|null, answered: boolean}>}
 */
export async function facts(record, options = {}) {
  const found = await nature(record.issue, options);
  return {
    nature: found,
    due: due(record, found),
    outcome: current(await read(record.issue, options))?.outcome ?? null,
    answered: answered(record),
  };
}

/**
 * The loop's next ID.
 *
 * @param {Record_} record
 * @returns {string}
 */
export function nextLoopId(record) {
  const highest = Math.max(0, ...record.loops.map((loop) => Number.parseInt(String(loop.id ?? '').slice(1), 10)).filter(Number.isInteger));
  return `L${highest + 1}`;
}

/**
 * Where a loop's kept run is written, under the issue's directory.
 *
 * @param {string} id
 * @returns {string}
 */
export const capturePath = (id) => `diagnosis/${id}.md`;

/**
 * Each run's verdict, the counts, and which run is kept whole: the first one
 * red on the symptom, or the last.
 *
 * Red is a run that exited non-zero with the symptom in its output. Non-zero
 * without it is red for another reason — a build that broke, a timeout the
 * loop set for itself on something else — and a loop that is red only that
 * way is a loop for another bug. A run killed or cut short says nothing either
 * way, so it is counted apart rather than read as red: the loop that is red on
 * a hang carries its own deadline and says so in its output.
 *
 * @param {Array<{exitCode: number|null, stdout?: string, stderr?: string, durationMs: number}>} captures
 * @param {string} symptom
 * @returns {{each: Run[], red: number, other: number, green: number, killed: number, kept: number}}
 */
export function tally(captures, symptom) {
  const each = captures.map((run) => {
    const carries = symptom !== '' && `${run.stdout ?? ''}${run.stderr ?? ''}`.includes(symptom);
    /** @type {Run['verdict']} */
    const verdict = run.exitCode === null ? 'killed' : run.exitCode === 0 ? 'green' : carries ? 'red' : 'other';
    return { exitCode: run.exitCode, durationMs: run.durationMs, symptom: carries, verdict };
  });
  const count = (verdict) => each.filter((run) => run.verdict === verdict).length;
  const firstRed = each.findIndex((run) => run.verdict === 'red');

  return { each, red: count('red'), other: count('other'), green: count('green'), killed: count('killed'), kept: firstRed === -1 ? each.length - 1 : firstRed };
}

/**
 * The lines of a run that carry the symptom: what diagnosis.md quotes of it.
 *
 * Only those lines, because they are the signal and the rest of a run is where
 * a header or a token lands; the run whole stays in its capture, under
 * $PDKIT_HOME.
 *
 * @param {{stdout?: string, stderr?: string}} run
 * @param {string} symptom
 * @returns {string[]}
 */
export function symptomLines(run, symptom) {
  if (symptom === '') return [];
  return `${run.stdout ?? ''}${run.stderr ?? ''}`
    .split(/\r?\n/)
    .filter((line) => line.includes(symptom))
    .slice(0, QUOTED_LINES)
    .map((line) => (line.length > QUOTED_WIDTH ? `${line.slice(0, QUOTED_WIDTH)}…` : line));
}

/**
 * Keep a loop: its runs, as pdkit captured them in the repro tree.
 *
 * `captures` are what lib/evidence.js's capture() returned, one per run, and
 * the counts are made here from them; the run kept whole has already been
 * written to capturePath(id) by the caller, which can reach lib/evidence.js.
 *
 * @param {{issue: number, id: string, command: string, symptom: string, captures: Array<{exitCode: number|null, stdout?: string, stderr?: string, durationMs: number}>, commit?: string|null, modified?: string[], home?: string, now?: Date}} input
 * @returns {Promise<{ok: true, loop: Loop} | {ok: false, error: string}>}
 */
export async function addLoop(input) {
  const command = String(input.command ?? '').trim();
  const symptom = String(input.symptom ?? '');
  if (command === '') return { ok: false, error: '--command "<the loop>" is required' };
  if (symptom.trim() === '') {
    return { ok: false, error: '--symptom "<text a red run prints>" is required: a loop is red on the reporter\'s symptom, not on any failure' };
  }
  if (!Array.isArray(input.captures) || input.captures.length === 0) return { ok: false, error: 'no run was captured' };

  const home = input.home ?? resolveHome();
  const record = await read(input.issue, { home });
  if (input.id !== nextLoopId(record)) return { ok: false, error: `${input.id} is not the next loop of issue ${input.issue}: ${nextLoopId(record)} is` };

  const counted = tally(input.captures, symptom);
  /** @type {Loop} */
  const loop = {
    id: input.id,
    command,
    symptom,
    commit: input.commit ?? null,
    modified: input.modified ?? [],
    runs: input.captures.length,
    red: counted.red,
    other: counted.other,
    green: counted.green,
    killed: counted.killed,
    each: counted.each,
    capture: { path: capturePath(input.id), run: counted.kept + 1 },
    lines: symptomLines(input.captures[counted.kept], symptom),
    at: (input.now ?? new Date()).toISOString(),
  };

  await save(input.issue, { ...record, loops: [...record.loops, loop] }, home);
  return { ok: true, loop };
}

/**
 * The loop an outcome shows: the one its values name, or by default, for a bug
 * reproduced or caused outside this repository, the latest that went red on
 * its symptom over enough runs, and for one not reproduced, the latest of
 * all — what was tried, green as it stayed.
 *
 * @param {string} outcome
 * @param {Record_} record
 * @param {unknown} named
 * @returns {Loop|null}
 */
function loopFor(outcome, record, named) {
  if (names(named)) return record.loops.find((loop) => loop.id === String(named).trim().toUpperCase()) ?? null;
  if (outcome === 'not-reproduced') return record.loops.at(-1) ?? null;
  return record.loops.findLast((loop) => loop.red > 0 && loop.runs >= MIN_RUNS) ?? null;
}

/**
 * Whether the values name a loop.
 *
 * @param {unknown} named
 * @returns {boolean}
 */
function names(named) {
  return typeof named === 'string' && named.trim() !== '';
}

/** @param {unknown} value */
const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** @param {unknown} value */
const lines = (value) => (Array.isArray(value) ? value.map(text).filter((line) => line !== '') : []);

/**
 * What is missing from, or wrong with, the values of an outcome. Empty when it
 * can be recorded.
 *
 * Only what can be checked without judgment: that a part is there, and for a
 * reproduced bug, that pdkit saw its loop go red. Whether the cause is right
 * is the diagnosis's reading, which nothing here can grade.
 *
 * @param {string} outcome
 * @param {Record<string, any>} values
 * @param {Record_} record
 * @returns {string[]}
 */
export function problemsOf(outcome, values, record) {
  if (outcome === 'waived') return ['waived is the person\'s, with a reason: pdkit diagnosis waive --issue <n> --reason "<why>"'];
  if (!RECORDED.includes(outcome)) return [`--outcome ${outcome || '<missing>'}: expected ${RECORDED.join(', ')}`];

  const problems = [];
  if (!text(values.reported)) problems.push('"reported": the symptom in the reporter\'s words, quoted from the issue');

  const hypotheses = Array.isArray(values.hypotheses) ? values.hypotheses : [];
  hypotheses.forEach((hypothesis, index) => {
    const at = `hypotheses[${index}]`;
    if (!text(hypothesis?.text)) problems.push(`${at}.text: what the cause would be`);
    if (!text(hypothesis?.prediction)) problems.push(`${at}.prediction: "if <it> is the cause, changing <this> makes the bug disappear"`);
    if (!STATUSES.includes(hypothesis?.status)) problems.push(`${at}.status: ${STATUSES.join(', ')}`);
  });

  const loop = loopFor(outcome, record, values.loop);
  if (names(values.loop) && !loop) problems.push(`"loop": ${values.loop} is not a loop of this issue (pdkit diagnosis show)`);

  if (outcome === 'reproduced') {
    if (!loop) {
      if (!names(values.loop)) {
        problems.push(
          `no loop went red on its symptom over ${MIN_RUNS} runs or more: a reproduced bug stands on a red run pdkit saw — ` +
            'pdkit diagnosis run --issue <n> --command "<loop>" --symptom "<text>" --runs <N>',
        );
      }
    } else if (loop.red === 0) {
      problems.push(`"loop": ${loop.id} went red on its symptom in 0 of ${loop.runs} runs`);
    } else if (loop.runs < MIN_RUNS) {
      problems.push(`"loop": ${loop.id} ran ${loop.runs} time(s), and a rate is measured over ${MIN_RUNS} at least: run it again with --runs`);
    }
    if (!text(values.minimized)) problems.push('"minimized": the smallest scenario that still goes red, every part of it load-bearing');
    if (hypotheses.length < MIN_HYPOTHESES) problems.push(`"hypotheses": ${MIN_HYPOTHESES} at least, ranked, each falsifiable — ${hypotheses.length} given`);
    else if (!hypotheses.some((hypothesis) => hypothesis?.status === 'confirmed')) problems.push('"hypotheses": none is confirmed, and a reproduced bug names its cause');
    if (!text(values.cause?.text)) problems.push('"cause.text": the confirmed cause');
    const where = lines(values.cause?.at);
    if (where.length === 0 || !where.every((place) => LOCATION.test(place))) problems.push('"cause.at": where it is, as file:line, one or more');
    if (!['exists', 'none'].includes(values.seam?.verdict)) problems.push('"seam.verdict": exists or none — whether a correct seam holds the regression test');
    else if (values.seam.verdict === 'exists' && !text(values.seam.at)) problems.push('"seam.at": the seam the regression test sits at');
    if (!text(values.seam?.why)) problems.push('"seam.why": why that seam reaches the bug as it happens at the call site, or why none does');
  }

  if (outcome === 'not-reproduced') {
    if (hypotheses.some((hypothesis) => hypothesis?.status === 'confirmed')) {
      problems.push('"hypotheses": nothing is confirmed without a loop that went red; the plan carries the cause as a hypothesis');
    }
    if (lines(values.tried).length === 0) problems.push('"tried": what was tried, one line each');
    if (!text(values.why)) problems.push('"why": why the loop could not be built here — the platform, the hardware, the data');
    if (lines(values.established).length === 0) problems.push('"established": what we have established so far, for the comment to the reporter');
    if (lines(values.needed).length === 0) problems.push('"needed": what we still need from the reporter, the most important first');
  }

  if (outcome === 'out-of-repo' && !text(values.cause?.text)) {
    problems.push('"cause.text": the component outside this repository, and the versions on either side of it');
  }

  return problems;
}

/**
 * The outcome as the record keeps it: the parts its kind has, trimmed.
 *
 * @param {string} outcome
 * @param {Record<string, any>} values
 * @param {Record_} record
 * @param {string} at
 * @returns {Outcome}
 */
function outcomeFrom(outcome, values, record, at) {
  const loop = loopFor(outcome, record, values.loop);
  const hypotheses = (Array.isArray(values.hypotheses) ? values.hypotheses : []).map((hypothesis) => ({
    text: text(hypothesis.text),
    prediction: text(hypothesis.prediction),
    status: hypothesis.status,
  }));
  const seam = values.seam && ['exists', 'none'].includes(values.seam.verdict) ? { verdict: values.seam.verdict, at: text(values.seam.at) || null, why: text(values.seam.why) } : null;

  return /** @type {Outcome} */ ({
    outcome,
    at,
    reported: text(values.reported),
    loop: loop?.id ?? null,
    minimized: text(values.minimized),
    hypotheses,
    cause: text(values.cause?.text) ? { text: text(values.cause.text), at: lines(values.cause.at) } : null,
    seam,
    tried: lines(values.tried),
    why: text(values.why),
    established: lines(values.established),
    needed: lines(values.needed),
  });
}

/**
 * One line for the journal: what the diagnosis concluded.
 *
 * @param {Outcome} entry
 * @param {Record_} record
 * @returns {string}
 */
function journalLine(entry, record) {
  const loop = entry.loop ? record.loops.find((candidate) => candidate.id === entry.loop) : null;
  switch (entry.outcome) {
    case 'reproduced':
      return `reproduced: ${loop ? `${loop.id} red on its symptom in ${loop.red} of ${loop.runs}` : 'no loop'}; cause at ${entry.cause?.at.join(', ')}; seam ${entry.seam?.verdict}`;
    case 'not-reproduced':
      return `not reproduced: ${entry.why}`;
    case 'out-of-repo':
      return `cause outside this repository: ${entry.cause?.text}`;
    default:
      return `waived: ${entry.reason}`;
  }
}

/**
 * Record what the diagnosis concluded: reproduced, not reproduced, or a cause
 * outside this repository. Refused while a part its kind needs is missing,
 * and for `waived`, which only the person records.
 *
 * @param {{issue: number, outcome: string, values: Record<string, any>, home?: string, now?: Date}} input
 * @returns {Promise<{ok: true, entry: Outcome, record: Record_} | {ok: false, problems: string[]}>}
 */
export async function recordOutcome(input) {
  const home = input.home ?? resolveHome();
  const record = await read(input.issue, { home });
  const values = input.values && typeof input.values === 'object' ? input.values : {};

  const problems = problemsOf(input.outcome, values, record);
  if (problems.length > 0) return { ok: false, problems };

  const entry = outcomeFrom(input.outcome, values, record, (input.now ?? new Date()).toISOString());
  const next = { ...record, outcomes: [...record.outcomes, entry] };
  await save(input.issue, next, home);
  await appendJournal({ issue: input.issue, event: DIAGNOSED, detail: journalLine(entry, next) }, { home });

  return { ok: true, entry, record: next };
}

/**
 * The person's decision to plan this bug without a diagnosis, and why.
 *
 * The reason is required and journaled, as `task unblock` takes its reason:
 * a waiver nobody explained reads, later, exactly like a step somebody forgot.
 *
 * @param {{issue: number, reason?: string, home?: string, now?: Date}} input
 * @returns {Promise<{ok: true, entry: Outcome, record: Record_} | {ok: false, error: string}>}
 */
export async function waive(input) {
  const reason = text(input.reason);
  if (reason === '') {
    return { ok: false, error: '--reason "<why this bug is planned without a diagnosis>" is required: it is the only record of why nobody reproduced it' };
  }

  const home = input.home ?? resolveHome();
  const record = await read(input.issue, { home });
  /** @type {Outcome} */
  const entry = { outcome: 'waived', at: (input.now ?? new Date()).toISOString(), reason };
  const next = { ...record, outcomes: [...record.outcomes, entry] };
  await save(input.issue, next, home);
  await appendJournal({ issue: input.issue, event: DIAGNOSED, detail: journalLine(entry, next) }, { home });

  return { ok: true, entry, record: next };
}

/**
 * Journal the start of the phase: the repro tree is there, at this ref.
 *
 * Written by `pdkit diagnosis start`, every time it runs; `pdkit cost` reads
 * it as the start of the diagnosis, which the move to `planned` would
 * otherwise fold into the plan's.
 *
 * @param {{issue: number, tree: string, ref: string, home?: string}} input
 * @returns {Promise<void>}
 */
export async function started(input) {
  await appendJournal({ issue: input.issue, event: STARTED, detail: `${input.tree} at ${input.ref}` }, { home: input.home ?? resolveHome() });
}

/**
 * Write the record. Private: what can happen to it is the functions above.
 *
 * @param {number} issue
 * @param {Record_} record
 * @param {string} home
 * @returns {Promise<void>}
 */
async function save(issue, record, home) {
  const dir = issueDir(home, issue);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, FILE), `${JSON.stringify({ loops: record.loops, outcomes: record.outcomes }, null, 2)}\n`);
}

/** What a section says when the outcome has nothing for it. */
const NONE = '—';

/**
 * A loop as diagnosis.md shows it.
 *
 * @param {Loop} loop
 * @returns {string}
 */
export function describeLoop(loop) {
  const others = [loop.other ? `${loop.other} red without it` : '', loop.killed ? `${loop.killed} killed or cut short` : ''].filter(Boolean);
  const durations = loop.each.map((run) => run.durationMs).filter(Number.isFinite);
  const span = durations.length ? `${(Math.min(...durations) / 1000).toFixed(1)}–${(Math.max(...durations) / 1000).toFixed(1)}s a run` : 'duration not recorded';
  const tree = `${loop.commit ? loop.commit.slice(0, 12) : 'an unknown commit'}${loop.modified.length ? `, with ${loop.modified.length} file(s) changed in the repro tree` : ''}`;
  return [
    `${loop.id}: red on its symptom in ${loop.red} of ${loop.runs} run(s)${others.length ? ` (${others.join(', ')})` : ''}, on ${tree}; ${span}`,
    '',
    `    ${loop.command}`,
    '',
    `- Red when the output carries: \`${loop.symptom.replaceAll('`', "'")}\``,
    `- Kept whole: \`${loop.capture.path}\`, run ${loop.capture.run}`,
  ].join('\n');
}

/**
 * The values templates/diagnosis.md is rendered with, for the outcome on
 * record. A section the outcome has nothing for says so.
 *
 * @param {number} issue
 * @param {Record_} record
 * @returns {Record<string, string>|null}   null when no outcome is recorded
 */
export function renderValues(issue, record) {
  const entry = current(record);
  if (!entry) return null;

  const loop = entry.loop ? (record.loops.find((candidate) => candidate.id === entry.loop) ?? null) : null;
  const quoted = loop && loop.lines.length > 0 ? `\n\nThe lines of run ${loop.capture.run} that carry it:\n\n${loop.lines.map((line) => `    ${line}`).join('\n')}` : '';
  const hypotheses = (entry.hypotheses ?? []).map((hypothesis, index) => `${index + 1}. [${hypothesis.status}] ${hypothesis.text}\n   Prediction: ${hypothesis.prediction}`);
  const seam = entry.seam
    ? entry.seam.verdict === 'exists'
      ? `Exists — ${entry.seam.at}: ${entry.seam.why}`
      : `None — ${entry.seam.why}\n\nThat is the finding: the plan decides the refactor that makes a seam first.`
    : NONE;

  return {
    issue: String(issue),
    outcome: entry.outcome,
    recordedAt: entry.at,
    reported: entry.reported || NONE,
    loop: loop ? `${describeLoop(loop)}${quoted}` : NONE,
    minimized: entry.minimized || NONE,
    hypotheses: hypotheses.length ? hypotheses.join('\n') : NONE,
    cause: entry.cause ? `${entry.cause.text}${entry.cause.at.length ? `\n\nAt: ${entry.cause.at.join(', ')}` : ''}` : NONE,
    seam,
    notReproduced:
      entry.outcome === 'not-reproduced' ? [...(entry.tried ?? []).map((line) => `- ${line}`), '', `Why not here: ${entry.why}`].join('\n') : NONE,
    comment:
      entry.outcome === 'not-reproduced'
        ? [
            "**What we've established so far**",
            '',
            ...(entry.established ?? []).map((line) => `- ${line}`),
            '',
            '**What we still need from you**',
            '',
            ...(entry.needed ?? []).map((line, index) => `${index + 1}. ${line}`),
          ].join('\n')
        : NONE,
    waiver: entry.outcome === 'waived' ? String(entry.reason) : NONE,
  };
}
