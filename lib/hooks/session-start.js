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

// session-start and pre-compact handler.
//
// Both events answer the same question — "what was I doing?" — at opposite
// ends. session-start injects the answer; pre-compact writes it down before
// compaction can take it away. One module, branching on the event.
//
// The injected summary is deliberately small: active issue, state, next step.
// Injecting the journal itself would grow month over month until it consumed
// the context it exists to restore.
//
// That smallness is what makes a session per phase affordable. Context is
// re-read whole on every call, so a session costs the square of its length,
// and one that carries an issue from triage to merge pays for the triage on
// every turn of pr-sync. A restart costs this summary: a dozen lines.

import { current } from '../active.js';
import { parseTask } from '../artefacts.js';
import { blockedMessage, status as attempts } from '../attempts.js';
import { get, issueDir, load, resolveHome } from '../config.js';
import { revokeFor } from '../gate.js';
import { MOVE_TOOL, moveCall } from '../harness.js';
import { parseBranch } from '../ids.js';
import { nextContext } from '../next-context.js';
import { openBranches } from '../pr.js';
import { append as appendJournal, reanchor } from '../journal.js';
import { currentBranch } from '../repo.js';
import { movedSince, movesFrom, nextStep, read as readState } from '../state.js';
import { enterDirections, forIssue } from '../worktree.js';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Answer "what was I doing?" — by injecting it at the start, or writing it down
 * before compaction takes it away.
 *
 * Both events are served here because they are the same question at opposite
 * ends, and two modules would drift on what the answer contains. Never blocks:
 * there is nothing here worth stopping a session over.
 *
 * @param {object|null} payload
 * @param {{event: string, pluginRoot: string}} context
 * @returns {Promise<import('./dispatch.js').Decision & {message?: string}>}
 */
export async function handle(payload, context) {
  const home = resolveHome();
  const active = await current({ cwd: payload?.cwd });

  if (context.event === 'pre-compact') {
    if (!active) return { block: false };

    const record = await readState(active.issue, { home });
    await appendJournal(
      {
        issue: active.issue,
        event: 'compact',
        detail: `${active.taskId} active, issue ${record.state}${record.route ? ` (${record.route})` : ''}`,
      },
      { home },
    );

    // Nothing injected: the point of the entry is that it survives compaction,
    // and a message here would be the first thing compaction discards.
    return { block: false };
  }

  // The tree's branch, read once, for the tokens below and for the summary
  // after them: both go by one reading of which issue the tree is for.
  const branch = await currentBranch({ cwd: active?.worktree ?? payload?.cwd });
  const parsed = parseBranch(branch ?? '');

  // A consent token must not outlive the session it was granted in. The TTL
  // says so already; this is what makes it true after a crash, when nobody
  // reached `gate close` — for the issue this tree is for (issuesOf), and no
  // other. Every session on the machine shares $PDKIT_HOME, and the plugin
  // runs this hook in each of them, whatever project it is in, so a token of
  // another issue was granted in another session, which may still be
  // running: a start that revoked every token cut a review round short in
  // another tree, its remaining replies refused. Such a token is left to its
  // TTL, as one is in a session continued as it was, where this hook does not
  // run. A tree that names no issue — the main checkout on its base branch,
  // another project's checkout — revokes nothing, so a session that crashed
  // keeps its tokens to their TTL when the next one starts there (section 11).
  for (const issue of issuesOf(active, parsed)) await revokeFor(issue, { home });

  if (!active) return betweenPhases(payload?.cwd, home, parsed);

  const record = await readState(active.issue, { home });
  const lines = [
    `pdkit: issue ${active.issue} — ${record.state}${record.route ? `, ${record.route}` : ''}`,
    `  task    : ${active.taskId}${await titleOf(home, active)} (${active.worktree})`,
  ];

  // The pointer says which issue's task runs here; the branch says which
  // issue's work the tree holds. They are written by different commands, and
  // when they disagree neither is the answer — saying which is which is.
  const named = parsed?.issue ?? null;
  const split = named !== null && named !== active.issue;
  if (split) lines.push(`  branch  : ${branch}, which is issue ${named}'s — the task running here is ${active.issue}'s`);

  const owns = record.owns?.[active.taskId];
  if (owns?.length) lines.push(`  owns    : ${owns.join(', ')}`);
  // Restoring a session onto a verification task, the restored summary has to
  // say which kind of empty this is: the hook refuses every write for it.
  else if (Array.isArray(owns)) lines.push('  owns    : nothing — a verification task, so writes are refused');

  // The one line that has to survive a restart. A fresh session is exactly
  // where a blocked task gets picked up and tried a fourth time, because the
  // three failures are in the context that just went away.
  const tried = await attempts({ issue: active.issue, taskId: active.taskId, config: await load({}), home });
  if (tried.attempts > 0) {
    lines.push(`  tried   : ${tried.attempts}${tried.max > 0 ? ` of ${tried.max}` : ''} failed capture(s)${tried.blocked ? ' — BLOCKED, see below' : ''}`);
  }

  const next = movesFrom(record.state);
  lines.push(`  next    : ${next.length ? next.join(', ') : 'nothing — this state is terminal'}`);

  // Starting the task is itself a move on the issue, and the latest one an exec
  // session has: state.json is not written between `task start` and the receipt.
  const since = [record.updatedAt, active.startedAt].filter(Boolean).sort().at(-1) ?? null;
  const moved = await elsewhere({ issue: active.issue, since, cwd: active.worktree, home });
  lines.push(...moved);

  // The summary that restores a session has to name a command, not only a
  // state. This line used to end at `next: implemented`, and a state name in
  // the position where a next action belongs is one a model will type: once
  // it produced `/pd:implement`, which is not a command.
  //
  // Unless the tree is not the whole answer. Then the command, the budget and
  // the story are all another issue's for as many sessions as were not opened
  // for it, and a model reads them as the session's purpose.
  if (split || moved.length) {
    lines.push(UNNAMED);
  } else {
    // The step `pdkit next` names, as between phases. The lines above say
    // what is in progress and this one what runs next, which a running task
    // does not change: it runs inside the phase the step names, or one a
    // proposed amendment or a review round puts before it. Read from the
    // state alone, as this line once was, a session restored mid-round was
    // told `/pd:pr-sync <pr>` where `pdkit next` named the pull request.
    lines.push(...(await stepLines(record, { cwd: payload?.cwd, home })));

    const history = await reanchor(active.issue, { home });
    if (history) lines.push('  recent  :', ...history.split('\n').map((entry) => `    ${entry}`));
  }

  if (tried.blocked) lines.push('', blockedMessage({ issue: active.issue }, tried));

  return { block: false, message: lines.join('\n') };
}

/**
 * The issues a tree is for, whose consent tokens a session start there
 * revokes: the one whose task runs in it, and the one its `DESKTOP-<n>/…`
 * branch names — the two records the summary reads.
 *
 * Both, where the two disagree. The summary names neither as the answer then,
 * and a session of either issue may have worked in the tree; one that crashed
 * there would leave its consent behind if only the other's tokens went.
 *
 * @param {import('../active.js').Active|null} active
 * @param {{issue: number}|null} branch  the tree's branch taken apart, or null
 * @returns {Set<number>}
 */
function issuesOf(active, branch) {
  return new Set([active?.issue, branch?.issue].filter(Number.isInteger));
}

/**
 * The summary for a tree with no task running in it — which is every phase
 * boundary but the ones inside exec.
 *
 * A task pointer only exists between `task start` and `task stop`. Read alone,
 * it left the summary empty exactly where a session per phase needs it: after
 * triage, plan, validate, audit, slice, preflight and pr. The branch says which
 * issue the tree is for, in the one shape preflight and the gate already hold it
 * to, so that is what is read.
 *
 * Still nothing for a tree on any other branch, for an issue nothing has been
 * recorded about, or for a terminal one. An empty session should not open with
 * plugin noise — the first thing a user reads sets what they skip — and a
 * merged issue's worktree is not a reason to talk.
 *
 * The branch is a witness, not the answer. Nothing returns a checkout to where
 * it was, and session-start never reads the prompt that says what the session
 * is for — in Open Code it runs on that first prompt and its payload does not
 * carry it; under Claude Code SessionStart fired before it — so the branch is
 * wherever the last piece of work left it. In the Claude Code version, every
 * session opened for one issue after plan-approved started in the main
 * checkout, on another issue's branch, and was told that issue's state, its
 * journal and `run: /pd:pr-status` — and the first answer of the session took
 * `/pd:preflight <n>` for a typo. So when the records show another issue moved
 * after this one, the summary says so, with where each tree is, and names no
 * command.
 *
 * @param {string|undefined} cwd
 * @param {string} home
 * @param {{issue: number, index: number|null, slug: string}|null} branch  the tree's branch taken apart, as handle read it; null when it names no issue
 * @returns {Promise<import('./dispatch.js').Decision & {message?: string}>}
 */
async function betweenPhases(cwd, home, branch) {
  if (!branch) return { block: false };

  const record = await readState(branch.issue, { home });
  const next = movesFrom(record.state);
  if (!record.createdAt || next.length === 0) return { block: false };

  // The main checkout on an issue's branch is the state one issue's review
  // fixes were once committed in. Saying "this tree is issue N's" here is what
  // kept that session going; the summary below is for the tree it moves to.
  const recorded = await openBranches(branch.issue, { home }).catch(() => []);
  const tree = await forIssue({ issue: branch.issue, cwd: cwd ?? process.cwd(), recorded });
  if (tree.here.main) {
    const directions = await enterDirections(tree).catch(() => null);
    const lines = [
      `pdkit: this is the main checkout, standing on ${tree.here.branch} — issue ${branch.issue}'s, ${record.state}.`,
      '  The main checkout is the template worktrees are made from, not a tree to work in.',
    ];
    if (directions?.steps.length) {
      lines.push('  Before working on the issue, show the person these commands and run them once they agree:');
      for (const step of directions.steps) lines.push(`    ${step}`);
    }
    if (directions) lines.push(`  Then call the ${MOVE_TOOL} tool with ${moveCall(directions.path)}`);
    return { block: false, message: lines.join('\n') };
  }

  const moved = await elsewhere({ issue: branch.issue, since: record.updatedAt, cwd, home });
  if (moved.length) {
    const lines = [
      `pdkit: this tree is issue ${branch.issue}'s — ${record.state}${record.route ? `, ${record.route}` : ''}`,
      `  tree    : ${tree.here.path} on ${tree.here.branch}`,
      '  task    : none running',
      `  next    : ${next.join(', ')}`,
      ...moved,
      UNNAMED,
    ];
    return { block: false, message: lines.join('\n') };
  }

  const lines = [
    `pdkit: issue ${branch.issue} — ${record.state}${record.route ? `, ${record.route}` : ''}`,
    '  task    : none running',
    `  next    : ${next.join(', ')}`,
    ...(await stepLines(record, { cwd, home })),
  ];

  const history = await reanchor(branch.issue, { home });
  if (history) lines.push('  recent  :', ...history.split('\n').map((entry) => `    ${entry}`));

  return { block: false, message: lines.join('\n') };
}

/**
 * What stands in for `run` when the tree is not the whole answer.
 *
 * Silence would leave the reader to fill the gap with the issue in the header;
 * this line says the gap is deliberate and where the answer is.
 */
const UNNAMED =
  '  run     : not named — this tree may not be what the session is for. `pdkit next <issue>` for the issue you came for, and work on it from its own tree';

/** How many other issues the summary lists before it only counts them. */
const ELSEWHERE_LIMIT = 4;

/**
 * Other issues in progress that were moved after this tree's issue, as summary
 * lines, or none.
 *
 * "Moved" is state.json's `updatedAt`, read by state.movedSince — the same
 * test subagent-stop applies before it files a run under the branch's issue.
 * The journal is not used for this: `agent-done` was attributed by the tree a
 * subagent stopped in, which is the very guess under question.
 *
 * Read, not written. A focus pointer that commands keep up to date would be one
 * more pointer nobody returns — the defect here — and one per $PDKIT_HOME
 * cannot be right for two sessions in two worktrees at once.
 *
 * Issues moved before this one are left out: a record left at pr-open in
 * August is not what a session opened today is for, and listing every one of
 * them would teach the reader to skip the line.
 *
 * @param {{issue: number, since: string|null, cwd: string|undefined, home: string}} input
 * @returns {Promise<string[]>}
 */
async function elsewhere(input) {
  const later = await movedSince(input.since, { home: input.home, except: input.issue });
  if (later.length === 0) return [];

  const lines = [`  moved   : after ${input.issue} was, and this session may be for one of them:`];
  for (const record of later.slice(0, ELSEWHERE_LIMIT)) {
    const at = String(record.updatedAt).slice(0, 16).replace('T', ' ');
    lines.push(`    ${record.issue} — ${record.state}, moved ${at}, ${await whereIs(record.issue, input.cwd, input.home)}`);
  }
  if (later.length > ELSEWHERE_LIMIT) lines.push(`    and ${later.length - ELSEWHERE_LIMIT} more`);

  return lines;
}

/**
 * Where an issue's work is, in a few words, by the resolver commands are held
 * to — so the summary and a refusal from `pdkit preflight` name the same tree.
 *
 * @param {number} issue
 * @param {string|undefined} cwd
 * @param {string} home
 * @returns {Promise<string>}
 */
async function whereIs(issue, cwd, home) {
  const recorded = await openBranches(issue, { home }).catch(() => []);
  const tree = await forIssue({ issue, cwd: cwd ?? process.cwd(), recorded });
  const off = tree.stale ? ` — its open pull request is on ${tree.stale.wanted}` : '';
  if (tree.verdict === 'ours') return `this tree${off}`;
  if (tree.home?.source === 'worktree') return `tree ${tree.home.path} on ${tree.home.branch ?? 'a detached HEAD'}${off}`;
  if (tree.home?.source === 'checkout') return `branch ${tree.home.branch}, held by the main checkout`;
  if (tree.home?.source === 'branch') return `branch ${tree.home.branch}, checked out nowhere`;
  return `no tree or DESKTOP-${issue}/… branch names it`;
}

/**
 * The summary's lines for what runs next: the step, what kept it to the
 * state alone when something did, and the budget of the phase it starts.
 *
 * The step is the one `pdkit next` names, from the same facts read through
 * the same function, lib/next-context.js, with the same home and the session's
 * directory as the place git is asked where a branch stands — the directory
 * `pdkit next` would run in from that session. The summary used to gather
 * three of those facts itself and none with a task running, and named another
 * step wherever one of the others applied: the dashboard for a maintainer's
 * rejection or a rebased branch, the phase where a proposed amendment comes
 * first. `test/session-start-step.test.js` holds the two to one answer.
 *
 * It fails open, as the hook does. A fact that will not read leaves the step
 * the machine names from the state alone, as it was when the summary read
 * none of them, rather than the summary gone; and a line says which, since
 * the bare step would claim the facts were read. Where the state names no
 * step there is nothing for them to change, and nothing to say.
 *
 * No line for the phase's model: the command a step names switches the
 * session to it, and the session stays on it until somebody changes it.
 *
 * @param {import('../state.js').Record_} record
 * @param {{cwd: string|undefined, home: string}} where
 * @returns {Promise<string[]>}
 */
async function stepLines(record, where) {
  let step;
  let unread = null;
  try {
    step = nextStep(record, await nextContext(record, { home: where.home, cwd: where.cwd }));
  } catch (error) {
    step = nextStep(record);
    unread = String(error?.message ?? error).split('\n')[0];
  }
  if (!step) return [];
  return [
    `  run     : ${step}`,
    ...(unread === null ? [] : [`  facts   : not read — ${unread}; the step above is named from the state alone`]),
    ...(await budgetFor(step)),
  ];
}

/**
 * The turn budget for the phase a step starts, as a summary line, or none.
 *
 * Printed here because this is the one place every phase passes through at its
 * start, and a ceiling the skill has to go and look up is one it will not. It
 * stays a guide: nothing counts the turns, and the line says so rather than
 * implying a limit somebody enforces.
 *
 * @param {string|null} step
 * @returns {Promise<string[]>}
 */
async function budgetFor(step) {
  const skill = step?.match(/^\/pd:([a-z-]+)/)?.[1];
  if (!skill) return [];

  const key = skill === 'exec' ? 'exec_per_task' : skill.replace(/-/g, '_');
  const turns = get(await load({}), `budget.turns.${key}`);
  if (typeof turns !== 'number' || turns <= 0) return [];

  return [`  budget  : about ${turns} turns${skill === 'exec' ? ' per task' : ''}, then a fresh session — a guide, nothing counts them`];
}

/**
 * The task's title, when its file can be read. Best effort on purpose: a
 * missing task file is worth neither a failure nor a line of apology in the
 * summary, since everything else in it is still true.
 *
 * @param {string} home
 * @param {{issue: number, taskId: string}} active
 * @returns {Promise<string>}
 */
async function titleOf(home, active) {
  try {
    const text = await readFile(join(issueDir(home, active.issue), 'tasks', `${active.taskId}.md`), 'utf8');
    const task = parseTask(text);
    return task.title ? ` (${task.title})` : '';
  } catch {
    return '';
  }
}
