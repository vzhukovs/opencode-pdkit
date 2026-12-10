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

// The facts for a look back over one issue's record (`pdkit retro facts`),
// for /pd:retro to read before it proposes any change to the plugin.
//
// An issue that went sideways — reworked, reset, abandoned, amended again and
// again — is the one with the most to teach, and what it teaches is on disk:
// the amendments and what raised each, the stop reports, the review rounds
// and what the person decided in them, the gate's refusals, what each phase
// cost and how much context it carried, and the files a session made because
// the plugin had no home for them. Each is read through the module that owns
// it; nothing is derived twice.
//
// Facts only, as lib/cost.js and lib/planning.js report: no score, no verdict,
// no ranking. Which of these is a lesson is the skill's to judge and the
// person's to decide. And what the record cannot show is said, in `unshown`:
// a fact that could not be read is not a fact that is absent.
//
// It runs on any issue with a record, whatever its state: this is not a
// transition, and it writes nothing. The cost is read from Open Code's
// session database through lib/cost.js; session transcripts are not mined.

import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { amendmentOutcomes, proposalOf, readAmendments } from './amendment.js';
import { codeIn, parseTask } from './artefacts.js';
import * as attempts from './attempts.js';
import { findingsListed } from './audit.js';
import { KEPT as KEPT_AUDIT, onRecord as auditOnRecord } from './audit-answer.js';
import { issueDir, resolveHome } from './config.js';
import * as cost from './cost.js';
import * as deferrals from './deferrals.js';
import * as diagnosis from './diagnosis.js';
import { unwrittenIn } from './issue-files.js';
import * as journal from './journal.js';
import * as planReview from './plan-review.js';
import * as pr from './pr.js';
import { measuredIn } from './preflight/checks/pr-body-size.js';
import { shownIn } from './preflight/checks/ui-evidence.js';
import { KEEP_RUNS, read as readPreflight } from './preflight/record.js';
import * as red from './red.js';
import * as selfReview from './self-review.js';
import * as state from './state.js';
import * as stops from './stops.js';

/**
 * What raised an amendment, by the words of its `Raised by:` line. The line is
 * free text a session wrote, so this is a reading of words, kept beside the
 * line itself; one line can name several, and one that names none is `other`.
 *
 * Extend by adding a row, and the row's label to the comment beside the line
 * in templates/plan-amendment.md, which is what the session reads before it
 * writes one: a source the template does not name is a source sessions do
 * not think to write. test/retro.test.js holds the two to each other — each
 * label read as one kind, and each kind labeled.
 *
 * @type {Array<[string, RegExp]>}
 */
const RAISED_BY = [
  ['stop-report', /\bstop reports?\b/i],
  ['self-review', /\bself-review\b|\breview of the (?:whole )?branch\b|\breview-podman-desktop\b/i],
  ['review', /\breview threads?\b|\breview (?:comment|on)\b|\bCHANGES_REQUESTED\b|\bthreads? on\b|\breviewer\b|\bon (?:PR )?#\d+/i],
  ['upstream-drift', /\bupstream drift\b|\bdrift\b|\brebase\b|\bconflict\b/i],
  ['validation', /\bvalidation\b/i],
  ['audit', /\baudit\b/i],
];

/** The kinds a `Raised by:` line is read as, `other` aside. */
export const RAISED_BY_KINDS = RAISED_BY.map(([kind]) => kind);

/** The words a person's decision on an auditor's finding opens with, as /pd:exec and /pd:audit ask it. */
const AUDIT_DECISIONS = [
  ['fixed in the code', /\bfixed in the code\b/i],
  ['a plan change', /\b(?:a )?plan change\b/i],
  ['accepted', /\baccepted\b/i],
];

/** The auditor's own answer to a Q3 finding, at the end of its line. */
const AUDITOR_ANSWER = /—\s*(amend the plan|revert the code|unclear)\s*$/i;

/**
 * The kinds an amendment's `Raised by:` line names.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function raisedBy(text) {
  const found = RAISED_BY.filter(([, words]) => words.test(String(text ?? ''))).map(([kind]) => kind);
  return found.length > 0 ? found : ['other'];
}

/**
 * The moves of the current cycle that went back: a rework, a re-cut, an
 * escalation of a quickfix; and an abandonment.
 *
 * @param {Array<{at: string, from: string, to: string, reason?: string|null}>} history
 */
function movesOf(history) {
  const pick = (move) => ({ at: move.at, from: move.from, to: move.to, reason: move.reason ?? null });
  return {
    transitions: history.length,
    reworks: history.filter((move) => state.isRework(/** @type {any} */ (move.from), /** @type {any} */ (move.to))).map(pick),
    recuts: history.filter((move) => state.isRecut(/** @type {any} */ (move.from), /** @type {any} */ (move.to))).map(pick),
    escalations: history.filter((move) => state.isEscalation(/** @type {any} */ (move.from), /** @type {any} */ (move.to))).map(pick),
    abandoned: history.filter((move) => move.to === 'abandoned').map(pick).at(-1) ?? null,
  };
}

/**
 * Every task file of the issue: whether an amendment withdrew it, and whether
 * it owns code a test is written for — the tasks `plan check` asks to list
 * their tests, and whose red lines a pull request body quotes.
 *
 * @param {string} dir
 * @param {{withdrawn?: Record<string, unknown>}} record
 * @returns {Promise<Array<{id: string, withdrawn: boolean, code: boolean}>|null>} null when there is no tasks/ directory
 */
async function tasksOf(dir, record) {
  const names = await readdir(join(dir, 'tasks')).catch(() => null);
  if (names === null) return null;

  const tasks = [];
  for (const name of names.filter((entry) => /^T\d+\.md$/.test(entry)).sort((a, b) => Number(a.slice(1, -3)) - Number(b.slice(1, -3)))) {
    const parsed = parseTask(await readFile(join(dir, 'tasks', name), 'utf8'));
    const id = parsed.id || name.slice(0, -3);
    tasks.push({ id, withdrawn: Boolean(record.withdrawn?.[id]) || Boolean(parsed.withdrawn), code: codeIn(parsed.owns).behavior.length > 0 });
  }
  return tasks;
}

/**
 * The reviews by upstream's skill of our own work, by subject — the whole
 * branch, the single pull request, a slice — as the journal counts them, with
 * what self-review.json keeps of the latest.
 *
 * A round is a commit the review started on or recorded, as lib/self-review.js
 * counts it. The journal says how many findings each recorded review had and
 * how many it left open; blockers, nits and questions apart are kept for the
 * latest review of each subject only.
 *
 * @param {import('./journal.js').Entry[]} cycle
 * @param {{entries: Record<string, import('./self-review.js').Entry>}|null} kept
 */
function oursOf(cycle, kept) {
  /** @type {Map<string, {key: string, slice: number|null, whole: boolean, recorded: Array<{at: string, commit: string|null, findings: number|null, open: number|null}>, started: string[], continued: Array<{at: string, reason: string}>}>} */
  const subjects = new Map();
  for (const entry of cycle) {
    const whole = Object.values(selfReview.WHOLE_EVENTS).includes(entry.event);
    if (!whole && !Object.values(selfReview.EVENTS).includes(entry.event)) continue;
    const events = whole ? selfReview.WHOLE_EVENTS : selfReview.EVENTS;
    const key = selfReview.keyOf(whole ? null : entry.slice, whole);
    if (!subjects.has(key)) subjects.set(key, { key, slice: whole ? null : entry.slice, whole, recorded: [], started: [], continued: [] });
    const subject = /** @type {NonNullable<ReturnType<typeof subjects.get>>} */ (subjects.get(key));

    if (entry.event === events.recorded) {
      const parsed = selfReview.parseRecorded(entry.detail);
      subject.recorded.push({ at: entry.at, commit: parsed?.commit ?? null, findings: parsed?.findings ?? null, open: parsed?.open ?? null });
    } else if (entry.event === events.started) {
      const commit = selfReview.parseStarted(entry.detail);
      if (commit && !subject.started.includes(commit)) subject.started.push(commit);
    } else {
      subject.continued.push({ at: entry.at, reason: entry.detail });
    }
  }

  return [...subjects.values()].map((subject) => {
    const latest = kept?.entries?.[subject.key] ?? null;
    const recordedCommits = new Set(subject.recorded.map((round) => round.commit));
    return {
      key: subject.key,
      whole: subject.whole,
      slice: subject.slice,
      rounds: subject.recorded,
      // A round a review was started on and nothing was recorded for: the
      // session reviewed and fixed without recording, and the round cost the
      // same.
      unrecorded: subject.started.filter((commit) => !recordedCommits.has(commit)),
      continued: subject.continued,
      latest: latest
        ? {
            commit: latest.sha.slice(0, 8),
            verdictText: latest.verdictText ?? null,
            blockers: latest.counts?.blockers ?? latest.findings.filter((finding) => finding.label === 'issue').length,
            nits: latest.counts?.nits ?? latest.findings.filter((finding) => finding.label === 'nit').length,
            questions: latest.counts?.questions ?? latest.findings.filter((finding) => finding.label === 'question').length,
            open: selfReview.unresolved(latest).length,
            recordedAt: latest.recordedAt ?? null,
          }
        : null,
    };
  });
}

/**
 * The pull requests on record, each with the posted runs of upstream's
 * skill on it, its review state on GitHub as last read, and what the person
 * decided in each review round.
 *
 * @param {import('./pr.js').Book|null} book
 * @param {import('./journal.js').Entry[]} cycle
 */
function pullRequestsOf(book, cycle) {
  const runs = cycle.filter((entry) => entry.event === 'agent-review').map((entry) => ({ at: entry.at, ...pr.agentReviewIn(entry.detail) }));
  return (book?.prs ?? []).map((record) => {
    const agent = record.review?.agent ?? null;
    return {
      number: record.number,
      slice: record.slice ?? null,
      state: record.state,
      reviewDecision: record.review?.decision ?? null,
      threads: { open: record.review?.threadsOpen ?? null, total: record.review?.threadsTotal ?? null },
      refreshedAt: record.refreshedAt ?? null,
      runs: runs.filter((run) => run.number === record.number).map(({ at, verdictText, commit, author }) => ({ at, verdictText, commit, author })),
      latestRun: agent
        ? { at: agent.at, verdictText: agent.verdictText, blockers: agent.blockers, nits: agent.nits, questions: agent.questions, commit: agent.commit ? agent.commit.slice(0, 8) : null, author: agent.author }
        : null,
      decisions: (record.decisions ?? []).map((round) => {
        const read = round.lines.map((line) => pr.decisionOf(line));
        /** @type {Record<string, number>} */
        const verbs = {};
        for (const one of read) if (one) verbs[one.verb] = (verbs[one.verb] ?? 0) + 1;
        return {
          at: round.at,
          head: round.head ? round.head.slice(0, 8) : null,
          lines: round.lines.length,
          recommended: read.filter((one) => one?.taken === 'recommended').length,
          own: read.filter((one) => one?.taken === 'own').length,
          verbs,
        };
      }),
    };
  });
}

/**
 * For one check of the body, the latest result each pull request's body got:
 * from the runs that had the body in hand, keyed by slice.
 *
 * @param {import('./preflight/record.js').Run[]} runs
 * @param {string} id
 * @returns {Array<{slice: number|null, head: string|null, at: string, status: string, summary: string}>}
 */
function bodyResults(runs, id) {
  /** @type {Map<number|null, {slice: number|null, head: string|null, at: string, status: string, summary: string}>} */
  const latest = new Map();
  for (const run of runs) {
    if (!run.body) continue;
    const result = run.results.find((entry) => entry.id === id);
    if (!result) continue;
    latest.set(run.slice ?? null, { slice: run.slice ?? null, head: run.head ? run.head.slice(0, 8) : null, at: run.at, status: result.status, summary: result.summary });
  }
  return [...latest.values()];
}

/**
 * The decision the words of some lines name, or null.
 *
 * @param {string[]} lines
 * @returns {string|null}
 */
function decisionIn(lines) {
  return AUDIT_DECISIONS.find(([, words]) => lines.some((line) => words.test(line)))?.[0] ?? null;
}

/**
 * The auditor's answer on record, each finding with its auditor's answer and
 * the decision written for it: under it, or on a line that names it in a
 * section after the answer (lib/audit.js, findingsListed). `where` says which,
 * and `apart` keeps those lines, so a line that names a finding in words none
 * of the three decisions has, or names a label two findings share, is shown
 * as written rather than read as no decision.
 *
 * @param {string} dir
 * @param {number} issue
 * @param {string} home
 */
async function auditOf(dir, issue, home) {
  const answer = await auditOnRecord(issue, { home });
  if (answer === null) return null;
  const text = await readFile(answer.path, 'utf8').catch(() => '');
  const kept = (await readdir(dir).catch(() => [])).filter((name) => KEPT_AUDIT.test(name)).length;
  return {
    commit: answer.sha ? answer.sha.slice(0, 8) : null,
    count: answer.count,
    reason: answer.reason,
    kept,
    findings: findingsListed(text).map((finding) => {
      const under = decisionIn(finding.under);
      const apart = under ? undefined : finding.apart.find((each) => !each.shared && decisionIn([each.line]));
      return {
        label: finding.label,
        answer: AUDITOR_ANSWER.exec(finding.line)?.[1]?.toLowerCase() ?? null,
        decision: under ?? (apart ? decisionIn([apart.line]) : null),
        where: under ? 'under it' : (apart?.section ?? null),
        apart: finding.apart,
      };
    }),
  };
}

/**
 * What an issue cost, by phase, from Open Code's session database, through
 * lib/cost.js. Never a reason to fail the rest: what could not be measured
 * says why.
 *
 * @param {{issue: number, home: string, repoRoot?: string|null, config?: object, db?: string|null, read?: Function, unavailable?: string|null}} input
 */
async function costOf(input) {
  if (input.unavailable || !input.repoRoot) return { measured: false, reason: input.unavailable ?? 'no clone to read the sessions of' };
  let report;
  try {
    report = await cost.collect({
      db: input.db,
      repoRoot: input.repoRoot,
      config: input.config ?? {},
      home: input.home,
      issue: input.issue,
      // The retro reads the record and the sessions, not GitHub: the size of
      // the diff is a denominator, and a figure per changed line is not one
      // of these facts.
      sizeOf: async () => {
        throw new Error('not read here');
      },
      ...(input.read ? { read: input.read } : {}),
    });
  } catch (error) {
    return { measured: false, reason: String(error?.message ?? error).split('\n')[0] };
  }
  if (report.skip) return { measured: false, reason: report.skip.reason };

  const entry = report.issues.find((one) => one.issue === input.issue);
  if (!entry || entry.totals.calls === 0) {
    // Work before the move from Claude Code is in no Open Code session: an
    // issue worked there has no call here, which is not a cost of zero.
    const since = entry?.measuredSince ? ` since ${entry.measuredSince}, where Open Code's data starts; what came before is not in it` : '';
    return { measured: false, reason: `no call of Open Code was attributed to this issue${since}` };
  }
  const t = entry.totals;
  return {
    measured: true,
    measuredSince: entry.measuredSince,
    totals: { calls: t.calls, subagentCalls: t.subagentCalls, units: t.units, avgContext: t.avgContext, peakContext: t.peakContext, sessions: t.sessions, agentRuns: t.agentRuns, compactions: t.compactions },
    phases: entry.phases.map(({ phase, calls, units, share, avgContext, peakContext }) => ({ phase, calls, units, share, avgContext, peakContext })),
    unattributedShare: report.coverage?.unattributedShare ?? null,
  };
}

/**
 * Read every source, through the module that owns it, and assemble the facts.
 *
 * @param {object} input
 * @param {number} input.issue
 * @param {string} [input.home]
 * @param {string|null} [input.repoRoot]      the clone whose sessions the cost is read from
 * @param {object} [input.config]
 * @param {string|null} [input.db]            Open Code's database; where Open Code keeps it by default
 * @param {Function} [input.read]             the calls; Open Code's session database by default
 * @param {string|null} [input.costUnavailable]  why the cost cannot be read here, when it cannot
 * @param {Date} [input.now]
 * @returns {Promise<{ok: true, facts: Facts} | {ok: false, error: string}>}
 */
export async function collect(input) {
  const home = input.home ?? resolveHome();
  const issue = input.issue;
  const dir = issueDir(home, issue);
  const record = await state.read(issue, { home });
  const recorded = record.createdAt !== null;
  const all = await journal.read({ issue }, { home });
  if (!recorded && all.length === 0) return { ok: false, error: `issue ${issue} has no record and no journal entry: there is nothing to look back over` };

  const cycle = journal.sinceLastReset(all);
  const resets = all.filter((entry) => entry.event === journal.RESET_EVENT).map(({ at, detail }) => ({ at, detail }));
  const phaseOf = cost.phaser(cycle);

  // A record that is not readable JSON is said, and read as nothing: the rest
  // of the facts stand without it, and none of them is taken from a guess.
  /** @type {string[]} */
  const unreadable = [];
  /** @template T @param {string} name @param {() => Promise<T>} read @param {T} fallback @returns {Promise<T>} */
  const readOr = async (name, read, fallback) => {
    try {
      return await read();
    } catch (error) {
      unreadable.push(`${name} could not be read, and is read as nothing: ${String(error?.message ?? error).split('\n')[0]}`);
      return fallback;
    }
  };

  const files = await readAmendments(issue, home);
  const outcomes = amendmentOutcomes(files, cycle);
  const amendments = files.map((amendment, index) => {
    const proposal = cycle.find(proposalOf(amendment.id)) ?? null;
    return {
      id: amendment.id,
      status: amendment.status || null,
      outcome: outcomes[index],
      raisedBy: amendment.source,
      kinds: raisedBy(amendment.source),
      date: amendment.date || null,
      proposedAt: proposal?.at ?? null,
      phase: proposal ? phaseOf(proposal.at) : null,
      tasks: amendment.tasks.length,
    };
  });

  const tasks = await tasksOf(dir, record);
  const live = (tasks ?? []).filter((task) => !task.withdrawn);
  const lines = await readOr('red.json', () => red.read(issue, { home }), []);
  const keptFor = new Set(lines.map((line) => line.task));
  const ownCode = live.filter((task) => task.code).map((task) => task.id);

  const nature = await diagnosis.nature(issue, { home });
  const diagnosed = await readOr('diagnosis.json', () => diagnosis.read(issue, { home }), { loops: [], outcomes: [] });
  const outcome = diagnosis.current(diagnosed);
  const lastDiagnosed = cycle.filter((entry) => entry.event === diagnosis.DIAGNOSED).at(-1) ?? null;

  const preflight = await readPreflight(issue, { home });
  const kept = await readOr('self-review.json', () => selfReview.read(issue, { home }), null);
  const book = await readOr('prs.json', () => pr.read(issue, { home }), null);
  const deferred = await deferrals.list({ issue, home });
  const denied = cycle.filter((entry) => entry.event === 'denied');
  /** @type {Record<string, number>} */
  const byRule = {};
  for (const entry of denied) {
    const rule = entry.detail.split(':')[0].trim() || 'unknown';
    byRule[rule] = (byRule[rule] ?? 0) + 1;
  }

  const facts = {
    issue,
    generatedAt: (input.now ?? new Date()).toISOString(),
    recorded,
    state: record.state,
    route: record.route ?? null,
    adopted: record.adopted ? { at: record.adopted.at, state: record.adopted.state } : null,
    cycle: { resets, since: resets.at(-1)?.at ?? null, entries: cycle.length },
    moves: movesOf(record.history ?? []),
    amendments,
    planReview: {
      rounds: (await planReview.summaries(issue, { home })).map(({ file, round, mode, items, decisions }) => ({ file, round, mode, items, decisions })),
      revised: cycle.filter((entry) => entry.event === planReview.REVISED).length,
    },
    tasks: tasks === null ? null : { total: tasks.length, withdrawn: tasks.filter((task) => task.withdrawn).map((task) => task.id), ownCode },
    stops: (await stops.read(issue, { home })).map((report) => ({
      id: report.id,
      task: report.task,
      affects: report.affects,
      status: report.status,
      wrong: report.wrong,
      resolvedBy: report.resolvedBy,
      clearedBecause: report.clearedBecause,
    })),
    attempts: {
      failed: await attempts.failures({ issue, home }),
      unblocked: cycle
        .filter((entry) => entry.event === attempts.EVENTS.unblocked)
        .map((entry) => ({ at: entry.at, task: attempts.taskOf(entry.detail), reason: entry.detail.replace(/^T\d+\s*/, '') })),
    },
    red: { lines: lines.length, tasks: [...keptFor].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))), ownCodeWithout: ownCode.filter((id) => !keptFor.has(id)) },
    reviews: {
      ours: oursOf(cycle, kept),
      pullRequests: pullRequestsOf(book, cycle),
    },
    deferrals: {
      opened: deferred.length,
      items: deferred.map(({ id, status, what, raisedBy: by, pr: number, outcome: settled }) => ({ id, status, what, raisedBy: by || null, pr: number, outcome: settled || null })),
    },
    denials: { count: denied.length, byRule, entries: denied.map(({ at, detail }) => ({ at, detail })) },
    diagnosis: {
      nature,
      due: diagnosis.due(record, nature),
      outcome: outcome?.outcome ?? null,
      at: outcome?.at ?? null,
      loops: diagnosed.loops.map(({ id, runs, red: reds, other, green, killed }) => ({ id, runs, red: reds, other, green, killed })),
      hypotheses: (outcome?.hypotheses ?? []).map((hypothesis) => hypothesis.status),
      seam: outcome?.seam?.verdict ?? null,
      amendedAfter: lastDiagnosed ? amendments.filter((one) => one.proposedAt && one.proposedAt > lastDiagnosed.at).map((one) => one.id) : [],
    },
    cost: await costOf({ issue, home, repoRoot: input.repoRoot ?? null, config: input.config, db: input.db, read: input.read, unavailable: input.costUnavailable ?? null }),
    files: { unwritten: await unwrittenIn(dir) },
    effects: {
      preflightRuns: preflight.runs.length,
      bodyRuns: preflight.runs.filter((run) => run.body).length,
      prBody: bodyResults(preflight.runs, 'pr-body-size').map((result) => ({ ...result, measured: measuredIn(result.summary) })),
      uiEvidence: bodyResults(preflight.runs, 'ui-evidence').map((result) => ({ ...result, shown: shownIn(result.summary) })),
      audit: await auditOf(dir, issue, home),
    },
    unshown: /** @type {string[]} */ ([]),
  };
  facts.unshown = [...unreadable, ...unshownOf(facts)];
  return { ok: true, facts };
}

/**
 * The facts, as `collect` assembles them above; `format` prints them.
 *
 * @typedef {Record<string, any>} Facts
 */

/**
 * What the record cannot show, said rather than left out.
 *
 * @param {any} facts
 * @returns {string[]}
 */
function unshownOf(facts) {
  const lines = ['Session transcripts are not read: the tool calls that failed, the retries, and what an agent looked for and did not find are not in these facts.'];
  if (!facts.recorded) lines.push('There is no state record: only the journal is read, and every file of the issue is gone or was never written.');
  if (facts.cycle.resets.length > 0) {
    lines.push(`${facts.cycle.resets.length} earlier cycle(s) ended in pdkit reset: their files are in the archive and not read; their journal entries are counted only as resets.`);
  }
  if (facts.adopted) lines.push(`Adopted at ${facts.adopted.state}: the states before it were never recorded.`);
  if (!facts.cost.measured) lines.push(`The cost is not measured: ${facts.cost.reason}.`);
  else if (facts.cost.measuredSince) lines.push(`The cost is measured only since ${facts.cost.measuredSince}, where Open Code's data starts; what came before is not in it.`);
  if (facts.reviews.ours.length > 0) {
    lines.push('Our reviews per round: findings and how many stayed open, from the journal; blockers, nits and questions apart only for the latest review of each subject.');
  }
  if (facts.reviews.pullRequests.some((one) => one.runs.length > 0 || one.latestRun)) {
    lines.push("Posted runs of upstream's skill: counts only for the latest run on each pull request; the earlier ones are journal lines — verdict, commit, author.");
  }
  lines.push('A gate refusal is filed under an issue only when a task of it was active; refusals filed under no issue are not counted here.');
  if (facts.files.unwritten === null) lines.push('The issue directory is not there: no file of it was compared.');
  else lines.push('Only the top level of the issue directory is compared with what the plugin writes; inside a directory the plugin writes, nothing is.');
  if (facts.effects.bodyRuns === 0) lines.push('No preflight run had a pull request body in hand: the body size and the UI evidence of a published body are not shown.');
  else {
    if (facts.effects.prBody.length === 0) lines.push('No run with a body has a pr-body-size result: the size of the body is not shown.');
    if (facts.effects.uiEvidence.length === 0) lines.push('No run with a body has a ui-evidence result: what the UI section of the body showed is not shown.');
  }
  if (facts.effects.preflightRuns >= KEEP_RUNS) lines.push(`preflight.json keeps the last ${KEEP_RUNS} runs: earlier bodies and their results are gone from it.`);
  if (facts.effects.uiEvidence.some((one) => (one.shown?.media ?? 0) > 0)) {
    lines.push('Which image in a body is the before is not recorded: the record counts the images and videos the section shows, not what each is.');
  }
  if (facts.red.lines === 0 && (facts.tasks?.ownCode.length ?? 0) > 0) {
    lines.push('No red line is kept for any task: an issue executed before `pdkit task red` existed has none, and the record does not say which this is.');
  }
  if (facts.effects.audit && facts.effects.audit.findings.length === 0 && (facts.effects.audit.count ?? 0) > 0) {
    lines.push('The audit names its findings in an earlier shape: their decisions are not read.');
  }
  return lines;
}

/** `2026-11-12 22:47`, from an ISO instant. */
function when(at) {
  return at ? String(at).slice(0, 16).replace('T', ' ') : '—';
}

/** A list, or a dash for an empty one. */
function listed(items, separator = ', ') {
  return items.length > 0 ? items.join(separator) : '—';
}

/** A count of each key, `accept 3, defer 1`. */
function counted(map) {
  return listed(Object.entries(map).map(([key, value]) => `${key} ${value}`));
}

/** Which review of our own work a subject is. */
function subjectName(subject) {
  if (subject.whole) return 'whole branch';
  return Number.isInteger(subject.slice) ? `slice ${subject.slice}` : 'single pull request';
}

/**
 * What was written for an auditor's finding, as wide as what was read: the
 * decision and where it stands; else the first line that names the finding
 * after the answer, as written; else that nothing under it or after the
 * answer names it.
 *
 * @param {{label: string, decision: string|null, where: string|null, apart: Array<{section: string, line: string, shared: boolean}>}} finding
 * @returns {string}
 */
function auditDecisionLine(finding) {
  if (finding.decision) return finding.where === 'under it' ? finding.decision : `${finding.decision}, under "${finding.where}"`;
  const [first] = finding.apart;
  if (!first) return 'no decision written under it, and no line after the answer names it';
  const line = first.line.replace(/^[-*+][ \t]+/, '');
  const said = line.length > 100 ? `${line.slice(0, 99)}…` : line;
  if (first.shared) return `"${first.section}" names ${finding.label}, which more than one finding carries: ${said}`;
  return `"${first.section}" names it, in none of the decisions' words: ${said}`;
}

/**
 * The facts as a person reads them. Every section is printed, empty or not:
 * a section left out reads as one that was not looked at.
 *
 * @param {Facts} facts
 * @returns {string}
 */
export function format(facts) {
  const f = facts;
  const out = [];
  const route = f.route ? `, ${f.route} route` : '';
  out.push(`retro facts: DESKTOP-${f.issue} — ${f.state}${route}${f.adopted ? `, adopted at ${f.adopted.state}` : ''}`);
  if (f.cycle.resets.length > 0) out.push(`  cycle since ${when(f.cycle.since)}, after ${f.cycle.resets.length} reset(s)`);
  out.push('');

  const m = f.moves;
  out.push(`moves: ${m.transitions} transition(s)`);
  for (const move of m.reworks) out.push(`  rework      ${when(move.at)}  ${move.from} → ${move.to} — ${move.reason ?? 'no reason recorded'}`);
  for (const move of m.recuts) out.push(`  re-cut      ${when(move.at)}  ${move.from} → ${move.to} — ${move.reason ?? 'no reason recorded'}`);
  for (const move of m.escalations) out.push(`  escalation  ${when(move.at)}  quickfix → triaged — ${move.reason ?? 'no reason recorded'}`);
  for (const reset of f.cycle.resets) out.push(`  reset       ${when(reset.at)}  ${reset.detail}`);
  if (m.abandoned) out.push(`  abandoned   ${when(m.abandoned.at)}  ${m.abandoned.reason ?? 'no reason recorded'}`);
  if (m.reworks.length + m.recuts.length + m.escalations.length + f.cycle.resets.length === 0 && !m.abandoned) out.push('  none went back: no rework, re-cut, escalation or reset');
  out.push('');

  out.push(`amendments: ${f.amendments.length}`);
  for (const a of f.amendments) {
    out.push(`  ${a.id.padEnd(4)} ${String(a.status ?? '—').padEnd(9)} ${a.kinds.join('+').padEnd(16)} ${String(a.phase ?? 'phase —').padEnd(12)} ${a.tasks} task(s)`);
    out.push(`       raised by: ${a.raisedBy || '—'}`);
  }
  out.push('');

  const rounds = f.planReview.rounds;
  out.push(`plan review: ${rounds.length} round(s), ${f.planReview.revised} revision(s) applied`);
  for (const r of rounds) {
    const items = r.items ? `A ${r.items.A ?? '—'}  B ${r.items.B ?? '—'}  C ${r.items.C ?? '—'}` : 'items —';
    const d = r.decisions ? `accepted ${r.decisions.accepted}, rejected ${r.decisions.rejected}, other ${r.decisions.undecided + r.decisions.unread + r.decisions.missing}` : 'no decisions section';
    out.push(`  r${String(r.round).padEnd(3)} ${String(r.mode).padEnd(8)} ${items}   ${d}   ${r.file}`);
  }
  out.push('');

  out.push(
    f.tasks === null
      ? 'tasks: no tasks/ directory'
      : `tasks: ${f.tasks.total} file(s), ${f.tasks.withdrawn.length} withdrawn${f.tasks.withdrawn.length ? ` (${f.tasks.withdrawn.join(', ')})` : ''}; ${f.tasks.ownCode.length} live task(s) own code`,
  );
  out.push(`  stop reports: ${f.stops.length}`);
  for (const s of f.stops) {
    const settled = s.status === 'resolved' ? ` by ${listed(s.resolvedBy)}` : s.status === 'cleared' ? ` — ${s.clearedBecause || 'no reason'}` : '';
    out.push(`    ${s.id.padEnd(7)} ${s.status}${settled}: ${s.wrong || '—'}`);
  }
  out.push(`  failed captures: ${listed(f.attempts.failed.map((one) => `${one.taskId} ×${one.failed}`))}`);
  for (const u of f.attempts.unblocked) out.push(`  unblocked   ${when(u.at)}  ${u.task ?? '—'} — ${u.reason}`);
  out.push(`  red lines: ${f.red.lines} kept${f.red.tasks.length ? `, for ${f.red.tasks.join(', ')}` : ''}; live tasks owning code without one: ${listed(f.red.ownCodeWithout)}`);
  out.push('');

  out.push("reviews by upstream's skill of our own work");
  if (f.reviews.ours.length === 0) out.push('  none recorded or started');
  for (const s of f.reviews.ours) {
    out.push(`  ${subjectName(s)}: ${s.rounds.length} recorded round(s)${s.unrecorded.length ? `, ${s.unrecorded.length} started and never recorded (${s.unrecorded.join(', ')})` : ''}`);
    for (const r of s.rounds) out.push(`    ${when(r.at)}  ${r.commit ?? '—'}  ${r.findings ?? '—'} finding(s), ${r.open ?? '—'} open`);
    for (const c of s.continued) out.push(`    ${when(c.at)}  continued past the limit — ${c.reason}`);
    if (s.latest) {
      out.push(`    latest on ${s.latest.commit}: ${s.latest.verdictText ?? '—'} — ${s.latest.blockers} blocker(s), ${s.latest.nits} nit(s), ${s.latest.questions} question(s); ${s.latest.open} open`);
    }
  }
  out.push('');

  out.push(`pull requests: ${f.reviews.pullRequests.length}`);
  for (const p of f.reviews.pullRequests) {
    const slice = Number.isInteger(p.slice) ? `slice ${p.slice}, ` : '';
    out.push(`  #${p.number} ${slice}${p.state}, review ${p.reviewDecision ?? '—'}, threads ${p.threads.open ?? '—'} open of ${p.threads.total ?? '—'} (read ${when(p.refreshedAt)})`);
    // Posted by whoever ran it, which is usually a maintainer and not always:
    // the record knows who, not what they are.
    for (const r of p.runs) out.push(`    posted run  ${when(r.at)}  ${r.verdictText ?? '—'} on ${r.commit ?? 'an unnamed commit'}${r.author ? ` by ${r.author}` : ''}`);
    if (p.latestRun) {
      out.push(`    latest run: ${p.latestRun.verdictText} — ${p.latestRun.blockers} blocker(s), ${p.latestRun.nits} nit(s), ${p.latestRun.questions} question(s) on ${p.latestRun.commit ?? 'an unnamed commit'}`);
    }
    for (const d of p.decisions) {
      out.push(`    decided ${when(d.at)} on ${d.head ?? '—'}: ${d.lines} line(s), ${d.recommended} recommended, ${d.own} own; ${counted(d.verbs)}`);
    }
  }
  out.push('');

  const byStatus = (status) => f.deferrals.items.filter((one) => one.status === status).length;
  out.push(`deferrals: ${f.deferrals.opened} — ${byStatus('open')} open, ${byStatus('resolved')} resolved, ${byStatus('dropped')} dropped`);
  for (const d of f.deferrals.items) out.push(`  ${d.id.padEnd(4)} ${d.status.padEnd(9)} ${d.what}${d.outcome ? ` — ${d.outcome}` : ''}`);
  out.push(`gate refusals: ${f.denials.count}${f.denials.count ? ` — ${counted(f.denials.byRule)}` : ''}`);
  out.push('');

  const g = f.diagnosis;
  const loops = g.loops.map((loop) => `${loop.id} ${loop.red}/${loop.runs} red`);
  out.push(`diagnosis: nature ${g.nature ?? '—'}; ${g.outcome ? `${g.outcome} ${when(g.at)}` : 'no outcome recorded'}${g.due ? ', due' : ''}`);
  if (loops.length || g.hypotheses.length || g.seam) {
    out.push(`  loops ${listed(loops)}; hypotheses ${listed(g.hypotheses)}; seam ${g.seam ?? '—'}`);
  }
  out.push(`  amended after it: ${listed(g.amendedAfter)}`);
  out.push('');

  const c = f.cost;
  if (!c.measured) out.push(`cost: not measured — ${c.reason}`);
  else {
    const t = c.totals;
    out.push(`cost: ${cost.human(t.units)} units in ${t.calls} call(s) (${t.subagentCalls} in subagents); avg context ${cost.human(t.avgContext)}, peak ${cost.human(t.peakContext)}`);
    out.push(`  ${t.sessions} session(s), ${t.agentRuns} agent run(s), ${t.compactions} compaction(s)${c.measuredSince ? `; measured since ${when(c.measuredSince)}` : ''}`);
    out.push('  phase            calls   cost units   share   avg ctx   peak ctx');
    for (const p of c.phases) {
      const share = Number.isFinite(p.share) ? `${Math.round(p.share * 100)} %` : '—';
      out.push(
        `  ${p.phase.padEnd(14)} ${String(p.calls).padStart(7)}   ${cost.human(p.units).padStart(10)}   ${share.padStart(5)}   ${cost.human(p.avgContext).padStart(7)}   ${cost.human(p.peakContext).padStart(8)}`,
      );
    }
  }
  out.push('');

  out.push('effects to watch');
  const e = f.effects;
  // Two reasons a body has no result, and they are not one: no run had the
  // body, or the runs that had it came before the check did.
  const noResult = (check) => (e.bodyRuns === 0 ? 'no preflight run had the body in hand' : `no run with the body has a ${check} result`);
  if (e.prBody.length === 0) out.push(`  body size: not shown — ${noResult('pr-body-size')}`);
  for (const b of e.prBody) {
    const subject = Number.isInteger(b.slice) ? `slice ${b.slice}` : 'the pull request';
    out.push(
      `  body size, ${subject} on ${b.head ?? '—'}: ${b.measured ? `${b.measured.chars} chars against ${b.measured.budget}, ${b.measured.over} section(s) over` : b.summary} (${b.status})`,
    );
  }
  if (e.uiEvidence.length === 0) out.push(`  UI evidence: not shown — ${noResult('ui-evidence')}`);
  for (const u of e.uiEvidence) {
    const subject = Number.isInteger(u.slice) ? `slice ${u.slice}` : 'the pull request';
    const shown = u.shown
      ? u.shown.placeholder
        ? 'a placeholder left in'
        : u.shown.components === 0
          ? 'no component changed'
          : `${u.shown.components} component(s) changed, ${u.shown.notApplicable ? 'n/a given' : `${u.shown.media} image(s) or video(s) shown`}`
      : u.summary;
    out.push(`  UI evidence, ${subject} on ${u.head ?? '—'}: ${shown} (${u.status})`);
  }
  out.push(`  red lines: ${f.red.lines} kept; live tasks owning code without one: ${listed(f.red.ownCodeWithout)}`);
  const audit = e.audit;
  if (!audit) out.push('  audit: no audit.md');
  else {
    out.push(`  audit on ${audit.commit ?? 'no named commit'}: ${audit.count ?? `— (${audit.reason})`} finding(s); ${audit.kept} earlier answer(s) kept`);
    for (const finding of audit.findings) out.push(`    ${finding.label || '—'}${finding.answer ? ` (${finding.answer})` : ''} → ${auditDecisionLine(finding)}`);
  }
  out.push('');

  if (f.files.unwritten === null) out.push('files no module of the plugin writes: the issue directory is not there');
  else {
    out.push(`files no module of the plugin writes, at the top of the issue directory: ${f.files.unwritten.length}`);
    for (const one of f.files.unwritten) out.push(`  ${one.kind === 'dir' ? `${one.name}/ (${one.entries})` : one.name}`);
  }
  out.push('');

  out.push('not shown by the record');
  for (const line of f.unshown) out.push(`  - ${line}`);
  out.push('');
  return out.join('\n');
}
