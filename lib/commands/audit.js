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

// `pdkit audit`: collect the facts an audit works from, and keep the
// auditor's answer against the commit it read.
//
// The handler only. Argument parsing and dispatch stay in lib/cli.js, which
// registers this module in REGISTRY; what more than one handler needs is in
// ./support.js.

import { readFile } from 'node:fs/promises';

import * as answers from '../audit-answer.js';
import * as audit from '../audit.js';
import { resolveHome } from '../config.js';
import { revision } from '../repo.js';
import { EXIT, commandLine, issueFlag, printJson, refusedRef, repoContext, requireIssueTree, shellWord } from './support.js';

export const flags = ['base', 'ref', 'issue', 'report'];

/**
 * What `pdkit audit` does besides collecting the facts, which takes the issue
 * number in place of an action.
 */
export const ACTIONS = {
  record,
  show,
};

/**
 * Collect the facts an audit works from, or run one of ACTIONS.
 *
 * @param {string[]} args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
export async function run(args, flags) {
  if (Object.hasOwn(ACTIONS, args[0] ?? '')) return ACTIONS[/** @type {keyof typeof ACTIONS} */ (args[0])](flags);

  const issue = Number.parseInt(args[0], 10);
  if (!Number.isInteger(issue)) {
    process.stderr.write('pdkit audit: an issue number is required\n');
    return EXIT.ERROR;
  }

  const repo = await repoContext(flags);

  // The auditor reads this diff as the issue's and judges it against the
  // issue's plan; read from the wrong tree, it judges another issue's work and
  // says so with confidence. `--ref` names the diff outright, so it is held to
  // the branch it names rather than to the tree.
  if (typeof flags.ref === 'string') {
    if (refusedRef('pdkit audit', issue, flags.ref)) return EXIT.ERROR;
  } else if (repo.root) {
    const held = await requireIssueTree({
      issue,
      repo,
      command: 'pdkit audit',
      words: ['audit', ...args],
      flags,
      alternative: (found) => (found.branch ? `${commandLine(['audit', ...args], flags)} --ref ${shellWord(found.branch)}` : null),
    });
    if (!held.ok) return EXIT.ERROR;
  }

  const report = await audit.collect({
    issue,
    repoRoot: repo.root ?? undefined,
    config: repo.config,
    base: typeof flags.base === 'string' ? flags.base : undefined,
    ref: typeof flags.ref === 'string' ? flags.ref : undefined,
  });

  if (flags.json) printJson(report);
  else process.stdout.write(audit.format(report));

  // Always zero. This command reports; deciding whether the findings matter is
  // what pd-auditor is for, and an exit code here would be a verdict.
  return EXIT.OK;
}

/**
 * The issue, and the commit its tree stands on — the one the auditor read —
 * or null when either cannot be had, having said why. From the issue's own
 * tree only: the commit of another tree is another issue's.
 *
 * @param {string} action
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<{issue: number, sha: string}|null>}
 */
async function issueAndHead(action, flags) {
  const issue = issueFlag(flags);
  if (!Number.isInteger(issue)) {
    process.stderr.write(`pdkit audit ${action}: --issue <n> is required\n`);
    return null;
  }

  const repo = await repoContext(flags);
  if (!repo.root) {
    process.stderr.write(`pdkit audit ${action}: ${repo.problems.join('; ')}\n`);
    return null;
  }
  const held = await requireIssueTree({ issue, repo, command: `pdkit audit ${action}`, words: ['audit', action], flags });
  if (!held.ok) return null;

  const sha = await revision('HEAD', { cwd: repo.root });
  if (sha === null) {
    process.stderr.write(`pdkit audit ${action}: HEAD does not resolve to a commit here\n`);
    return null;
  }
  return { issue, sha };
}

/**
 * Keep pd-auditor's answer as audit.md, against the commit the issue's tree
 * stands on: the commit the auditor read, resolved here rather than typed,
 * as `self-review record` resolves the review's.
 *
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function record(flags) {
  if (typeof flags.report !== 'string') {
    process.stderr.write("pdkit audit record: --report <file.md> is required — pd-auditor's answer, as it returned it\n");
    return EXIT.ERROR;
  }
  const target = await issueAndHead('record', flags);
  if (target === null) return EXIT.ERROR;

  let text;
  try {
    text = await readFile(flags.report, 'utf8');
  } catch (error) {
    process.stderr.write(`pdkit audit record: ${error.message}\n`);
    return EXIT.ERROR;
  }

  const result = await answers.record({ issue: target.issue, sha: target.sha, text, home: resolveHome() });
  if (!result.ok) {
    process.stderr.write(`pdkit audit record: ${result.error}\n`);
    return EXIT.ERROR;
  }

  if (flags.json) {
    printJson({ issue: target.issue, sha: target.sha, path: result.path, findings: result.count, kept: result.kept });
    return EXIT.OK;
  }
  process.stdout.write(`recorded ${result.path} for ${target.sha.slice(0, 8)}: ${result.count} finding(s)\n`);
  if (result.kept) process.stdout.write(`  the answer it replaces is kept as ${result.kept}, with what was decided under it\n`);
  return EXIT.OK;
}

/**
 * The auditor's answer on record, and whether the branch still stands on the
 * commit it read: if it does, the answer stands, and reading the same commit
 * again would cost a run to say what it said.
 *
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function show(flags) {
  const target = await issueAndHead('show', flags);
  if (target === null) return EXIT.ERROR;

  const answer = await answers.onRecord(target.issue, { home: resolveHome() });
  const stands = answer?.sha === target.sha;

  if (flags.json) {
    printJson({ issue: target.issue, head: target.sha, answer, stands });
    return EXIT.OK;
  }

  if (answer === null) {
    process.stdout.write(`no audit.md for issue ${target.issue}: pd-auditor has not read this branch\n`);
    return EXIT.OK;
  }
  const count = answer.count === null ? `findings not countable (${answer.reason})` : `${answer.count} finding(s)`;
  if (answer.sha === null) {
    process.stdout.write(`${answer.path}: ${count}; it names no commit — written before answers were recorded with one — so it stands for none\n`);
    return EXIT.OK;
  }
  const at = answer.recordedAt ? `, recorded ${answer.recordedAt}` : '';
  process.stdout.write(
    `${answer.path}: pd-auditor's answer on ${answer.sha.slice(0, 8)}${at}, ${count}\n` +
      (stands
        ? `  HEAD here is that commit: the answer stands\n`
        : `  HEAD here is ${target.sha.slice(0, 8)}: the branch moved since, and the answer is of a commit it no longer stands on\n`),
  );
  return EXIT.OK;
}
