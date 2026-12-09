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

// The self-review record: what upstream's own review skill said of our work
// before anybody upstream read it — of a pull request, for which commit and
// which body, and of the issue's whole branch before it is cut.
//
// INVARIANT: this module is the only writer of
// $PDKIT_HOME/issues/<n>/self-review.json.
//
// A maintainer runs podman-desktop's review skill, review-podman-desktop, on
// every pull request, and a verdict of Request changes holds it until a later
// run approves. The self-review is that skill, run by us first —
// `pd-upstream-review` reads it from the repository and follows it as
// written — and this record is how the gates know it ran on what they are
// about to let through: the commit and the body are part of the entry, so a
// review of an earlier commit or an earlier body proves nothing about this one.
//
// Two subjects. The whole branch, before it is cut: `/pd:exec` reviews it
// once every task has its receipt and fixes what the review rejects, the move
// to `implemented` reads that record, and `/pd:audit` reads the branch again
// and reports. And each pull request, title and body first, as upstream reads
// it: `/pd:pr` and `/pd:pr-sync` review the commit and the body about to be
// published, and the `self-review` preflight check reads that record.
//
// It holds facts: the verdict the review wrote, its counts, its findings, the
// version of upstream's skill it ran, and the review itself. What is still
// open is derived from them by `unresolved` — every `issue:`, and a Rejected
// verdict with none listed — the way validation derives a step's status from
// its evidence. There is no input through which "the review is clean" can be
// typed, and a review whose bullets disagree with its own counts is refused.
//
// The rounds are counted too, from the journal: a round starts when
// `self-review target` hands the review a commit, and a review that keeps
// finding something to fix on each new commit stops after
// `review.self_review_rounds` of them; the next round waits for a sentence
// from a person — the mechanism lib/attempts.js gives a task that keeps
// failing. And a round starts only on a commit the grep has read and found no
// rule with no exception broken in: what a grep sees is not worth a round.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { VERDICTS, inconsistencies } from './agent-review.js';
import { get, issueDir, resolveHome } from './config.js';
import { append as appendJournal, read as readJournal, sinceLastReset } from './journal.js';
import { SKILL_NAME } from './review-skill.js';

/**
 * One finding, as the review wrote it.
 *
 * @typedef {object} Finding
 * @property {'issue'|'nit'|'question'} label
 * @property {string} text
 * @property {string|null} path
 * @property {number|null} line
 * @property {boolean} preExisting       marked pre-existing: there before this branch
 * @property {boolean} [outside]         marked outside the rule set
 * @property {boolean} [alreadyRaised]   marked as raised by another reviewer
 * @property {boolean|null} [written]    for a nit: whether its line is one the change wrote, from git when it was
 *                                       recorded; null when that could not be told, absent on other findings
 */

/**
 * A nit a round of fixes takes with it: under a rule — not marked outside the
 * rule set — not pre-existing, on a line the change wrote.
 *
 * A fact about the finding, not a verdict on it: such a nit is one a later
 * run of the same skill, a maintainer's included, may weigh as an `issue:`,
 * and the skills that run a round of fixes take it with the open findings.
 * With nothing open, nothing takes it: no round starts for nits alone.
 *
 * @param {Finding} finding
 * @returns {boolean}
 */
export const ownRuleNit = (finding) => finding.label === 'nit' && finding.written === true && finding.outside !== true && finding.preExisting !== true;

/**
 * @typedef {object} Entry
 * @property {string} sha                the commit the review read
 * @property {string|null} bodyDigest    sha256 of the normalized PR body it read; null for the whole branch, which has none yet
 * @property {string|null} [title]       the title it read, when one was given
 * @property {string} [reviewer]         which review: upstream's skill, by name
 * @property {{ref: string, tree: string, commit: string|null}|null} [skill]   the version of it that ran
 * @property {string} [verdict]          one of agent-review.js VERDICTS
 * @property {string} [verdictText]      the verdict as the review wrote it
 * @property {string|null} [qualifier]
 * @property {import('./agent-review.js').Counts|null} [counts]
 * @property {Finding[]} findings
 * @property {string|null} [scope]       its scope check, as written
 * @property {string[]} [notVerified]    what it says a human has to check
 * @property {string} [report]           the review itself
 * @property {string} recordedAt
 */

/**
 * @param {string} home
 * @param {number} issue
 */
const recordPath = (home, issue) => join(issueDir(home, issue), 'self-review.json');

/**
 * The key of the review of the whole branch. It reads `audit` because the
 * audit was the first to record it; the name on disk stays.
 */
export const WHOLE_KEY = 'audit';

/**
 * Which review of the issue an entry is for: a pull request — the single one,
 * or a slice — or, with `whole`, the whole branch before it is cut.
 *
 * @param {number|null|undefined} slice
 * @param {boolean} [whole]
 */
export const keyOf = (slice, whole = false) => {
  if (whole) return WHOLE_KEY;
  return Number.isInteger(slice) ? `slice-${slice}` : 'single';
};

/**
 * The digest of a PR body, insensitive to what GitHub does to line endings
 * and trailing whitespace on the way in and out.
 *
 * @param {string} body
 * @returns {string}
 */
export function bodyDigest(body) {
  const normalized = body.replace(/\r\n/g, '\n').trim();
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * What still stands between this work and the next step: what upstream's
 * review rejects a pull request for, and nothing stricter.
 *
 * Every `issue:`, since upstream's verdict table rejects on one. And a
 * Rejected verdict with no `issue:` listed — red CI, or a diff the title and
 * body do not describe — stands as one open finding, saying so.
 *
 * A `nit:` is not here, and neither is a `question:`: upstream's verdict
 * accepts a pull request with both. A gate stricter than the reviewer it
 * imitates did not converge — fresh readers find nits in every round, many of
 * them in the code written to answer the round before. They stay in the
 * record, the check counts them, and the person sees them before the push.
 *
 * @param {Entry} entry
 * @returns {Finding[]}
 */
export function unresolved(entry) {
  const issues = entry.findings.filter((finding) => finding.label === 'issue');
  if (issues.length > 0 || entry.verdict !== 'rejected') return issues;
  return [
    {
      label: 'issue',
      text: `the verdict is ${entry.verdictText ?? 'Rejected'} with no blocker listed${entry.scope ? `; its scope check says: ${entry.scope}` : ''}`,
      path: null,
      line: null,
      preExisting: false,
    },
  ];
}

/** Journal events this module writes for the review of a pull request. */
export const EVENTS = {
  started: 'self-review-target',
  recorded: 'self-review',
  continued: 'self-review-continued',
};

/**
 * The same three for the review of the whole branch. Names of their own,
 * because the journal's `slice` column holds a number or nothing, and nothing
 * already means the single pull request. They read `audit` for the reason
 * WHOLE_KEY does.
 */
export const WHOLE_EVENTS = {
  started: 'audit-review-target',
  recorded: 'audit-review',
  continued: 'audit-review-continued',
};

/**
 * What tells one kind of review from the other: whether it reads a body, and
 * the events its rounds are counted from. A pull request is read title and
 * body first, as upstream reads it; the branch is read before any body exists,
 * and the review of each pull request reads the bodies.
 */
const SUBJECTS = {
  pr: { body: true, events: EVENTS },
  whole: { body: false, events: WHOLE_EVENTS },
};

/**
 * @param {{whole?: boolean}} input
 * @returns {{body: boolean, events: typeof EVENTS}}
 */
const subjectOf = (input) => (input.whole ? SUBJECTS.whole : SUBJECTS.pr);

/**
 * The journal's `slice` column for a review: the slice of a pull request, or
 * nothing for the single one and for the whole branch, whose events are apart.
 *
 * @param {{slice?: number|null, whole?: boolean}} input
 * @returns {number|null}
 */
const sliceOf = (input) => (!input.whole && Number.isInteger(input.slice) ? /** @type {number} */ (input.slice) : null);

/**
 * How many commits in a row a review may leave something open on before the
 * next round waits for a person, when the configuration says nothing.
 *
 * Three, as `exec.max_attempts`. A first round with findings is ordinary, a
 * second is a hint, and a third that still finds something to fix means the
 * loop is not converging: the review reads with fresh eyes every round, and
 * the code written to answer one round is what the next one finds fault with.
 */
export const DEFAULT_ROUNDS = 3;

/**
 * The configured limit. Zero or less switches it off.
 *
 * @param {object} [config]
 * @returns {number}
 */
export function roundLimit(config) {
  const configured = get(config ?? {}, 'review.self_review_rounds');
  return configured === undefined || configured === null ? DEFAULT_ROUNDS : Number(configured);
}

/**
 * What a `self-review` journal entry says, as `record` writes it. Parsed here,
 * next to the writer, so the convention is one module's and a test pins it.
 *
 * @param {string} detail
 * @returns {{commit: string, findings: number, open: number}|null}
 */
export function parseRecorded(detail) {
  const match = /^([0-9a-f]{8}): (\d+) finding\(s\), (\d+) unresolved$/.exec(String(detail ?? '').trim());
  return match ? { commit: match[1], findings: Number(match[2]), open: Number(match[3]) } : null;
}

/**
 * The commit a `self-review-target` entry started a round on, as `startRound`
 * writes it.
 *
 * @param {string} detail
 * @returns {string|null}
 */
export function parseStarted(detail) {
  const match = /^([0-9a-f]{8})$/.exec(String(detail ?? '').trim());
  return match ? match[1] : null;
}

/**
 * @typedef {object} Rounds
 * @property {number} rounds          commits a round started or left something open on, since the count restarted
 * @property {number} max             zero or less means no limit
 * @property {boolean} blocked        the limit is reached: a review of another commit waits for a person
 * @property {string[]} commits       those commits, short
 * @property {string|null} since      when the count restarted, if it did
 */

/**
 * How many commits in a row the review of one pull request, or of the whole
 * branch, has been run on without a review that left nothing open.
 *
 * Counted from the journal rather than stored, as lib/attempts.js counts a
 * task's failures: the journal already says what happened, and a stored
 * counter would be a second source of truth. A round is a commit, not a
 * record — reading the same commit again, recording it again after the review
 * read a corrected body, is the same round. It counts from `startRound`, which
 * `self-review target` calls before the review runs, as well as from a record:
 * a session that reviews and fixes without ever recording still runs rounds,
 * and they cost the same. The count starts over at a review that left nothing
 * open, at a person's sentence (`continueRounds`), and when the issue was
 * started over (`pdkit reset`). The whole branch is counted the same way, from
 * its own events (`whole`).
 *
 * @param {{issue: number, slice?: number|null, whole?: boolean, config?: object, home?: string}} input
 * @returns {Promise<Rounds>}
 */
export async function rounds(input) {
  const { events } = subjectOf(input);
  const slice = sliceOf(input);
  const entries = sinceLastReset(await readJournal({ issue: input.issue }, { home: input.home }));
  const mine = entries.filter((entry) => entry.slice === slice && Object.values(events).includes(entry.event));

  /** @type {string[]} */
  const commits = [];
  let since = null;
  for (let i = mine.length - 1; i >= 0; i -= 1) {
    const entry = mine[i];
    const recorded = entry.event === events.recorded ? parseRecorded(entry.detail) : null;
    if (entry.event === events.continued || recorded?.open === 0) {
      since = entry.at;
      break;
    }
    const commit = recorded?.commit ?? (entry.event === events.started ? parseStarted(entry.detail) : null);
    if (commit && !commits.includes(commit)) commits.unshift(commit);
  }

  const max = roundLimit(input.config);
  return { rounds: commits.length, max, blocked: max > 0 && commits.length >= max, commits, since };
}

/**
 * Whether a review of `sha` is a round past the limit. The commits already
 * counted are not: recording one of them again is the same round.
 *
 * @param {Rounds} state
 * @param {string} sha
 * @returns {boolean}
 */
export function pastLimit(state, sha) {
  return state.blocked && !state.commits.includes(sha.slice(0, 8));
}

/**
 * The refusal at the limit, and the way past it.
 *
 * @param {{issue: number, slice?: number|null, whole?: boolean}} input
 * @param {Rounds} state
 * @returns {string}
 */
export function limitMessage(input, state) {
  const slice = input.whole ? ' --whole' : Number.isInteger(input.slice) ? ` --slice ${input.slice}` : '';
  return (
    `the review ran on ${state.rounds} commits in a row (${state.commits.join(', ')}) without a clean one, one that leaves nothing open, ` +
    `and the limit is ${state.max} (review.self_review_rounds).\n` +
    '  Another round costs what the last one did, and the code written to answer a round is what the next one\n' +
    '  finds fault with. Stop and ask the person: show what is still open and how the diff grew since the first\n' +
    '  round, and let them decide whether to go on, to escalate a quickfix, or to stop here.\n' +
    `  When they decide to go on: pdkit self-review continue --issue ${input.issue}${slice} --reason "<what is different this time>"`
  );
}

/**
 * The preflight check a round waits for: the greppable part of upstream's
 * rules, on the commit the review is about to read.
 */
export const GREP = 'maintainer-rules';

/**
 * Why the grep keeps a round from starting on `sha`, or null when it does not.
 *
 * A rule with no exception that a grep sees is fixed before the review reads
 * the code: on a slice two rounds once started without preflight, and the
 * review spent one of them finding `vi.spyOn` and `afterEach`, which the grep
 * refuses on a line. A warning does not hold the round — a rule with a
 * condition of its own is the review's to judge — and a grep that has not run
 * on the commit holds it as surely as one that failed there.
 *
 * @param {{sha: string, grep?: {status: string, summary?: string}|null}} input
 * @returns {string|null}
 */
export function grepRefusal(input) {
  const commit = input.sha.slice(0, 8);
  if (!input.grep || typeof input.grep.status !== 'string') {
    return `${GREP} has not run on ${commit}, and a round starts only on a commit the grep has read`;
  }
  if (input.grep.status !== 'fail') return null;
  return `${GREP} fails on ${commit}: ${input.grep.summary ?? ''}. What a grep sees is fixed before the review reads the code, so no round has started`;
}

/**
 * Start a round of the review on `sha`: what `self-review target` does before
 * it hands the review the diff. Refused past the limit, and then while the
 * grep fails on the commit, before anything is written: the review does not
 * run on a commit nobody decided to review, nor on one a grep already turns
 * back. The limit comes first, because past it the next move is the person's
 * whatever the grep says.
 *
 * @param {{issue: number, slice?: number|null, whole?: boolean, sha: string, grep?: {status: string, summary?: string}|null, config?: object, home?: string}} input
 * @returns {Promise<{ok: true, rounds: Rounds} | {ok: false, refused: 'limit'|'grep', error: string, rounds: Rounds}>}
 */
export async function startRound(input) {
  const counted = { issue: input.issue, slice: input.slice, whole: input.whole, config: input.config, home: input.home };
  const before = await rounds(counted);
  if (pastLimit(before, input.sha)) return { ok: false, refused: 'limit', error: limitMessage(input, before), rounds: before };

  const greppable = grepRefusal(input);
  if (greppable) return { ok: false, refused: 'grep', error: greppable, rounds: before };

  await appendJournal(
    { issue: input.issue, slice: sliceOf(input), event: subjectOf(input).events.started, detail: input.sha.slice(0, 8) },
    { home: input.home },
  );
  return { ok: true, rounds: await rounds(counted) };
}

/**
 * Let the review go past its limit.
 *
 * The reason is required and has no default, for the reason `task unblock`
 * requires one: the count starts over at this line, and it is the only record
 * of why anyone expected the next round to find less.
 *
 * @param {{issue: number, slice?: number|null, whole?: boolean, reason: string, home?: string}} input
 * @returns {Promise<{ok: true} | {ok: false, error: string}>}
 */
export async function continueRounds(input) {
  const reason = String(input.reason ?? '').trim();
  if (reason === '') {
    return {
      ok: false,
      error: '--reason "<what is different this time>" is required: the count starts over here, and this line is the only record of why',
    };
  }

  await appendJournal({ issue: input.issue, slice: sliceOf(input), event: subjectOf(input).events.continued, detail: reason }, { home: input.home });
  return { ok: true };
}

/**
 * Read the record for an issue.
 *
 * @param {number} issue
 * @param {{home?: string}} [options]
 * @returns {Promise<{issue: number, entries: Record<string, Entry>}|null>} null when no self-review ran
 */
export async function read(issue, options = {}) {
  const home = options.home ?? resolveHome();

  let raw;
  try {
    raw = await readFile(recordPath(home, issue), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  try {
    const parsed = JSON.parse(raw);
    return { issue, entries: parsed.entries ?? {} };
  } catch (error) {
    throw new Error(`${recordPath(home, issue)}: the self-review record is not readable JSON`, { cause: error });
  }
}

/**
 * The entry for one pull request of the issue, or with `whole` the review of
 * the whole branch, or null.
 *
 * @param {{entries: Record<string, Entry>}|null} record
 * @param {number|null|undefined} slice
 * @param {boolean} [whole]
 * @returns {Entry|null}
 */
export function entryFor(record, slice, whole = false) {
  return record?.entries[keyOf(slice, whole)] ?? null;
}

/**
 * What the review of the whole branch on record says, for the step after it:
 * how many findings it left open, and its verdict as written. Null when no
 * review by upstream's skill is recorded.
 *
 * @param {number} issue
 * @param {{home?: string}} [options]
 * @returns {Promise<{open: number, verdictText: string|null, sha: string}|null>}
 */
export async function wholeOpen(issue, options = {}) {
  const entry = entryFor(await read(issue, options), null, true);
  if (!entry?.verdict) return null;
  return { open: unresolved(entry).length, verdictText: entry.verdictText ?? null, sha: entry.sha };
}

/**
 * Record a review. Replaces the previous entry for the same pull request, or
 * for the whole branch: a review of an older commit says nothing about this
 * one, so keeping it would only give the gates something stale to read.
 *
 * The review is the one `pd-upstream-review` returned, read by
 * lib/agent-review.js: the comment format, a verdict upstream's procedure
 * names, counts that agree with its bullets. Anything else is refused here as
 * well as by the command that read it, since a gate trusts this record.
 *
 * A review of a new commit past the round limit is refused, and nothing is
 * written: that round should not have run, and `self-review target` already
 * said so.
 *
 * `written` says, finding by finding in the review's order, whether the line
 * is one the change wrote — a fact the command reads from git and this module
 * keeps on each nit, so that whoever runs the round of fixes later reads it
 * from the record. `previous` is the commit the entry it replaced had read —
 * the round before, or the same commit when it is recorded again — and null
 * when there was none.
 *
 * @param {{issue: number, slice?: number|null, whole?: boolean, sha: string, body?: string, title?: string|null, report: import('./agent-review.js').Report, written?: Array<boolean|null>, skill?: {ref: string, tree: string, commit: string|null}|null, config?: object, home?: string}} input
 * @returns {Promise<{ok: true, entry: Entry, unresolved: Finding[], rounds: Rounds, previous: string|null} | {ok: false, error: string, rounds?: Rounds}>}
 */
export async function record(input) {
  const home = input.home ?? resolveHome();
  const subject = subjectOf(input);

  if (typeof input.sha !== 'string' || !/^[0-9a-f]{40}$/.test(input.sha)) return { ok: false, error: 'the commit under review is not a full sha' };
  if (!subject.body && input.body !== undefined && input.body !== null) {
    return { ok: false, error: 'the review of the whole branch reads no body: bodies are written per pull request in /pd:pr, and its review reads them' };
  }
  if (subject.body && (typeof input.body !== 'string' || input.body.trim() === '')) {
    return { ok: false, error: 'the PR body is empty: the review reads the title and body before the code, as upstream does' };
  }

  const report = input.report;
  if (!report || typeof report !== 'object' || !Array.isArray(report.findings)) return { ok: false, error: 'there is no review to record' };
  if (report.format !== 'comment') return { ok: false, error: 'a review of our own work is recorded from the comment format, which carries the counts' };
  const problems = inconsistencies(report);
  if (problems.length > 0 || !VERDICTS.includes(String(report.verdict))) {
    return { ok: false, error: `the review disagrees with itself: ${problems.join('; ') || `"${report.verdictText}" is none of upstream's verdicts`}` };
  }

  const counted = { issue: input.issue, slice: input.slice, whole: input.whole, config: input.config, home };
  const before = await rounds(counted);
  if (pastLimit(before, input.sha)) return { ok: false, error: limitMessage(input, before), rounds: before };

  /** @type {Entry} */
  const entry = {
    sha: input.sha,
    bodyDigest: subject.body ? bodyDigest(/** @type {string} */ (input.body)) : null,
    title: typeof input.title === 'string' && input.title.trim() !== '' ? input.title.trim() : null,
    reviewer: SKILL_NAME,
    skill: input.skill ? { ref: input.skill.ref, tree: input.skill.tree, commit: input.skill.commit ?? null } : null,
    verdict: /** @type {string} */ (report.verdict),
    verdictText: report.verdictText,
    qualifier: report.qualifier ?? null,
    counts: report.counts,
    findings: report.findings.map((finding, index) => ({
      label: finding.label,
      text: finding.text,
      path: finding.path ?? null,
      line: finding.line ?? null,
      preExisting: finding.preExisting === true,
      outside: finding.outside === true,
      alreadyRaised: finding.alreadyRaised === true,
      ...(finding.label === 'nit' ? { written: typeof input.written?.[index] === 'boolean' ? input.written[index] : null } : {}),
    })),
    scope: report.scope ?? null,
    notVerified: report.notVerified ?? [],
    report: report.text,
    recordedAt: new Date().toISOString(),
  };

  const current = (await read(input.issue, { home })) ?? { issue: input.issue, entries: {} };
  const key = keyOf(input.slice, input.whole);
  // The review this one replaces read the commit of the round before, and what
  // changed between the two is what the next round's findings are measured
  // against: one on a line nobody touched since is the same code read again.
  const previous = current.entries[key]?.sha ?? null;
  const next = { issue: input.issue, entries: { ...current.entries, [key]: entry } };

  const file = recordPath(home, input.issue);
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`);
  await rename(temporary, file);

  const open = unresolved(entry);
  await appendJournal(
    {
      issue: input.issue,
      slice: sliceOf(input),
      event: subject.events.recorded,
      detail: `${input.sha.slice(0, 8)}: ${entry.findings.length} finding(s), ${open.length} unresolved`,
    },
    { home },
  );

  return { ok: true, entry, unresolved: open, rounds: await rounds(counted), previous };
}
