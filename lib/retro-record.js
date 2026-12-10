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

// The retrospective on record: retro.md, rendered from templates/retro.md out
// of what /pd:retro proposed and the person decided, and a journal entry.
//
// A retro reads an issue's record and proposes changes to the plugin. The
// person decides each, and an accepted one is carried to the plugin's own
// repository as a commit — so what was proposed, and why, and what was
// decided, has to outlive the session that asked. It is kept here, beside
// the record it was read from; an earlier retro of the same issue is kept as
// retro.r<k>.md rather than overwritten.
//
// What is checked is the shape a later reader stands on, not the judgment:
// each candidate is one of the classes the skill names, with evidence, a
// file it changes and how, and the person's decision; an accepted one has a
// draft. A draft is written for a repository everybody installs, so it may
// carry no local path, and — unless it is a rule drafted for upstream — no
// issue or pull request number. Whether it names a person is not a thing a
// pattern can tell, and the skill says so.
//
// Owns retro.md. Nothing here decides what a record taught.

import { mkdir, readFile, readdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { PLUGIN_ROOT, issueDir, resolveHome } from './config.js';
import { append as appendJournal } from './journal.js';
import * as render from './render.js';

/** The journal event a recorded retro writes. */
export const RECORDED = 'retro-recorded';

/** The record, in the issue's directory. */
const FILE = 'retro.md';

/** An earlier retro, kept: `retro.r<k>.md`. */
export const KEPT = /^retro\.r(\d+)\.md$/;

/**
 * What a candidate is, after the retro skill of mattpocock/skills: a
 * deterministic check for a mechanical mistake; a rule for the reader with the
 * least context pressure, or an entry of the knowledge base, for a judgment
 * call; a rule upstream ought to have, drafted for the person to take there; a
 * skill or agent text change; a new artifact or command where a session
 * improvised a file; tool economy; information access.
 */
export const CLASSES = ['check', 'reader-rule', 'knowledge', 'upstream-draft', 'prompt', 'artifact', 'tool-economy', 'information-access'];

/** The person's answer to a candidate. */
export const DECISIONS = ['accepted', 'rejected'];

/** The class whose draft goes upstream rather than into the plugin. */
const UPSTREAM = 'upstream-draft';

/** The top-level entries of the plugin's repository that the package does not ship. */
const UNSHIPPED = ['test', 'scripts'];

/** A local absolute path: a home directory, a drive, a tilde. */
const LOCAL_PATH = /(?:^|[\s`'"(])(?:\/(?:Users|home|private|tmp|var\/folders)\/|~\/|[A-Za-z]:\\)/;

/**
 * An issue or pull request by number. Three digits and more after `#`: a
 * slice is `#2` in the plugin's own prose, and upstream's numbers run to five.
 * A repository's name before the `#` leaves it one (`podman-desktop#<n>`); the
 * `&#` of an HTML entity does not make one.
 *
 * Exported for test/invariants.test.js, which holds the prompts and the
 * knowledge base the plugin ships to it: one pattern for what is written for
 * everybody who installs the plugin, a draft or a skill.
 */
export const NUMBERED = /(?:^|[^&])#\d{3,}\b|\bDESKTOP-\d+\b|\/(?:pull|issues)\/\d+\b/;

/**
 * One candidate, as the values file gives it.
 *
 * @typedef {object} Candidate
 * @property {string} title
 * @property {string} class        one of CLASSES
 * @property {string[]} evidence    the record file and line, the journal entry
 * @property {string} file          the file it changes, relative to the plugin's repository (upstream's, for an upstream draft)
 * @property {string} change        what changes in it
 * @property {string} decision      one of DECISIONS
 * @property {string} [note]        the person's words on it
 * @property {string} [draft]       for an accepted one: the change, written out
 */

/**
 * @typedef {object} Values
 * @property {Candidate[]} candidates   most severe first
 * @property {string} [none]            why there is no candidate, when there is none
 * @property {string[]} [unshown]       what the record could not show
 */

/**
 * Why a values file cannot be recorded, one sentence each; empty when it can.
 *
 * @param {unknown} values
 * @param {{roots?: string[]}} [context]  the top-level entries of the plugin's repository
 * @returns {string[]}
 */
export function problemsOf(values, context = {}) {
  const given = /** @type {Partial<Values>} */ (values ?? {});
  if (!Array.isArray(given.candidates)) return ['"candidates" is a list, most severe first — empty, with "none" saying why, when the record taught nothing'];
  if (given.candidates.length === 0 && !filled(given.none)) return ['no candidate, and "none" does not say why the record taught nothing'];
  if (given.unshown !== undefined && (!Array.isArray(given.unshown) || !given.unshown.every(filled))) return ['"unshown" is a list of sentences'];

  const roots = context.roots ?? null;
  const problems = [];
  given.candidates.forEach((candidate, index) => {
    const at = `candidate ${index + 1}${filled(candidate?.title) ? ` (${candidate.title.trim()})` : ''}`;
    if (!candidate || typeof candidate !== 'object') return problems.push(`${at} is not an object`);
    if (!filled(candidate.title)) problems.push(`${at} has no "title"`);
    if (!CLASSES.includes(candidate.class)) problems.push(`${at}: "class" is one of ${CLASSES.join(', ')}`);
    if (!Array.isArray(candidate.evidence) || candidate.evidence.length === 0 || !candidate.evidence.every(filled)) {
      problems.push(`${at}: "evidence" lists where the record shows it — a file and line, a journal entry`);
    }
    if (!filled(candidate.change)) problems.push(`${at}: "change" says what changes, not "be more careful"`);
    problems.push(...fileProblems(at, candidate, roots));
    if (!DECISIONS.includes(candidate.decision)) problems.push(`${at}: "decision" is the person's: ${DECISIONS.join(' or ')}`);
    if (candidate.decision === 'accepted') problems.push(...draftProblems(at, candidate));
  });
  return problems;
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function filled(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * The file a candidate changes: relative, and the plugin's own unless the
 * candidate is a rule drafted for upstream.
 *
 * @param {string} at
 * @param {Candidate} candidate
 * @param {string[]|null} roots
 * @returns {string[]}
 */
function fileProblems(at, candidate, roots) {
  if (!filled(candidate.file)) return [`${at}: "file" names the file it changes`];
  const file = candidate.file.trim();
  if (LOCAL_PATH.test(` ${file}`) || file.startsWith('/') || file.split(/[\\/]/).includes('..')) {
    return [`${at}: "file" is a path in the repository it changes, relative to its root: ${file}`];
  }
  if (candidate.class === UPSTREAM || roots === null) return [];
  const first = file.split(/[\\/]/)[0];
  return roots.includes(first) ? [] : [`${at}: "file" is not the plugin's — its repository has no ${first}; a change to podman-desktop is not a retro's`];
}

/**
 * An accepted candidate's draft: there, and fit for a repository everybody
 * installs.
 *
 * @param {string} at
 * @param {Candidate} candidate
 * @returns {string[]}
 */
function draftProblems(at, candidate) {
  if (!filled(candidate.draft)) return [`${at} is accepted and has no "draft": the change, written out for the plugin's repository`];
  const problems = [];
  if (LOCAL_PATH.test(candidate.draft)) problems.push(`${at}: the draft carries a local path; name the file from the repository's root`);
  if (candidate.class !== UPSTREAM && NUMBERED.test(candidate.draft)) {
    problems.push(`${at}: the draft names an issue or a pull request by number; state the situation and the rule it led to instead`);
  }
  return problems;
}

/**
 * The top-level entries of the plugin's repository: what the installed copy
 * has, and what the repository keeps that the package does not ship.
 *
 * @returns {Promise<string[]>}
 */
export async function pluginRoots() {
  return [...new Set([...(await readdir(PLUGIN_ROOT).catch(() => [])), ...UNSHIPPED])];
}

/**
 * A run of backticks longer than any the text holds, to fence it with.
 *
 * @param {string} text
 * @returns {string}
 */
function fenceFor(text) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * One candidate, as retro.md shows it.
 *
 * @param {Candidate} candidate
 * @param {number} index
 * @returns {string}
 */
function candidateBlock(candidate, index) {
  const lines = [
    `### C${index + 1}. ${candidate.title.trim()}`,
    '',
    `- Class: ${candidate.class}`,
    `- Evidence: ${candidate.evidence.map((one) => one.trim()).join('; ')}`,
    `- Change: \`${candidate.file.trim()}\` — ${candidate.change.trim()}`,
    `- Decision: ${candidate.decision}${filled(candidate.note) ? ` — ${candidate.note.trim()}` : ''}`,
  ];
  if (candidate.decision === 'accepted') {
    const draft = /** @type {string} */ (candidate.draft).trim();
    const fence = fenceFor(draft);
    lines.push('', 'Draft:', '', fence, draft, fence);
  }
  return lines.join('\n');
}

/**
 * The values the template takes.
 *
 * @param {{issue: number, state: string, values: Values, at: string}} input
 * @returns {Record<string, unknown>}
 */
export function renderValues(input) {
  const candidates = input.values.candidates;
  const accepted = candidates.filter((candidate) => candidate.decision === 'accepted').length;
  return {
    issue: input.issue,
    state: input.state,
    recordedAt: input.at,
    counts: candidates.length === 0 ? 'none' : `${candidates.length}: ${accepted} accepted, ${candidates.length - accepted} rejected`,
    candidates: candidates.length === 0 ? `None: ${/** @type {string} */ (input.values.none).trim()}` : candidates.map(candidateBlock).join('\n\n'),
    unshown: (input.values.unshown ?? []).length > 0 ? (input.values.unshown ?? []).map((line) => `- ${line.trim()}`) : '—',
  };
}

/**
 * Record a retro: render retro.md, keep the one before it, journal it.
 *
 * @param {{issue: number, state: string, values: unknown, home?: string, now?: Date}} input
 * @returns {Promise<{ok: true, path: string, kept: string|null, accepted: number, rejected: number} | {ok: false, problems: string[]}>}
 */
export async function record(input) {
  const problems = problemsOf(input.values, { roots: await pluginRoots() });
  if (problems.length > 0) return { ok: false, problems };

  const home = input.home ?? resolveHome();
  const values = /** @type {Values} */ (input.values);
  const path = join(issueDir(home, input.issue), FILE);
  await mkdir(dirname(path), { recursive: true });
  const kept = await keepEarlier(path);

  const written = await render.write({
    issue: input.issue,
    template: 'retro',
    path: FILE,
    home,
    values: renderValues({ issue: input.issue, state: input.state, values, at: (input.now ?? new Date()).toISOString() }),
  });

  const accepted = values.candidates.filter((candidate) => candidate.decision === 'accepted').length;
  const rejected = values.candidates.length - accepted;
  await appendJournal(
    { issue: input.issue, event: RECORDED, detail: values.candidates.length === 0 ? 'no candidate' : `${values.candidates.length} candidate(s): ${accepted} accepted, ${rejected} rejected` },
    { home },
  );
  return { ok: true, path: written, kept, accepted, rejected };
}

/**
 * Move a retro.md already there to the next free retro.r<k>.md.
 *
 * @param {string} path
 * @returns {Promise<string|null>}   where it went, or null when there was none
 */
async function keepEarlier(path) {
  const existing = await readFile(path, 'utf8').catch(() => null);
  if (existing === null) return null;

  const dir = dirname(path);
  const taken = (await readdir(dir)).map((name) => KEPT.exec(name)).filter(Boolean).map((match) => Number(/** @type {RegExpExecArray} */ (match)[1]));
  const kept = join(dir, `retro.r${Math.max(0, ...taken) + 1}.md`);
  await rename(path, kept);
  return kept;
}
