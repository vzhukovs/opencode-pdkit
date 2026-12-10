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

// The auditor's answer on record: audit.md, written as pd-auditor returned it
// under a header naming the commit it read, and read back for that commit.
//
// pd-auditor holds the diff to the plan — the spec axis of a review, beside
// upstream's skill on the standards — and it reads the branch twice: at the
// end of `/pd:exec`, beside the review of the branch, and in `/pd:audit` after
// validation. The second reading is worth its cost only when the branch moved
// in between, and only a record that names the commit can say whether it did.
// The same rule as the review of the branch (lib/self-review.js): a reading of
// another commit says nothing about this one.
//
// What the person decides of each finding is written under it afterwards, by
// the session that asked; the answer itself is not edited. An earlier answer
// is kept beside it as audit.r<k>.md rather than overwritten, with the
// decisions written under it.
//
// Nothing here decides: the count of findings is a count, and whether the
// branch moved is a comparison of two commits.

import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { findingsIn } from './audit.js';
import { issueDir, resolveHome } from './config.js';
import { append as appendJournal } from './journal.js';

/** The journal event a recorded answer writes. */
export const RECORDED = 'audit-recorded';

/** The header line that names the commit the answer read. */
const COMMIT_LINE = /^Commit:[ \t]+([0-9a-f]{40})[ \t]*$/m;

/** The header line that says when it was recorded. */
const RECORDED_LINE = /^Recorded:[ \t]+(\S+)[ \t]*$/m;

/** An earlier answer, kept: `audit.r<k>.md`. */
export const KEPT = /^audit\.r(\d+)\.md$/;

/**
 * @param {string} home
 * @param {number} issue
 */
const answerPath = (home, issue) => join(issueDir(home, issue), 'audit.md');

/**
 * @typedef {object} Answer
 * @property {string} path
 * @property {string|null} sha            the commit the answer read; null when the file names none
 * @property {string|null} recordedAt
 * @property {number|null} count          its findings; null when findingsIn cannot count them
 * @property {string|null} reason         why there is no count
 */

/**
 * The answer on record, or null when the issue has no audit.md.
 *
 * `sha` is null for an audit.md written before answers were recorded with
 * their commit: what it read cannot be told, so it stands for no commit.
 *
 * @param {number} issue
 * @param {{home?: string}} [options]
 * @returns {Promise<Answer|null>}
 */
export async function onRecord(issue, options = {}) {
  const path = answerPath(options.home ?? resolveHome(), issue);
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text === null) return null;

  const head = headOf(text);
  const counted = findingsIn(text);
  return {
    path,
    sha: COMMIT_LINE.exec(head)?.[1] ?? null,
    recordedAt: RECORDED_LINE.exec(head)?.[1] ?? null,
    count: counted.count,
    reason: counted.reason,
  };
}

/**
 * The header of an audit.md: everything before its first `##` section, so a
 * `Commit:` line quoted inside the answer is never taken for the record's.
 *
 * @param {string} text
 * @returns {string}
 */
function headOf(text) {
  const section = text.search(/^##[ \t]/m);
  return section === -1 ? text : text.slice(0, section);
}

/**
 * Record pd-auditor's answer for the commit it read.
 *
 * The answer is written as it came back, under a header naming the commit;
 * one with no "## Findings" section this can count is refused, since it is
 * not the auditor's return shape and nothing downstream could read it. An
 * audit.md already there is kept as audit.r<k>.md, the next free k, with
 * whatever was written under its findings.
 *
 * @param {{issue: number, sha: string, text: string, home?: string}} input
 * @returns {Promise<{ok: true, path: string, count: number, kept: string|null} | {ok: false, error: string}>}
 */
export async function record(input) {
  const home = input.home ?? resolveHome();
  if (typeof input.sha !== 'string' || !/^[0-9a-f]{40}$/.test(input.sha)) return { ok: false, error: 'the commit the auditor read is not a full sha' };

  const answer = String(input.text ?? '').trim();
  const counted = findingsIn(answer);
  if (counted.count === null) {
    return {
      ok: false,
      error: `this is not pd-auditor's answer as it returns it: ${counted.reason}. Record the answer whole, as it came back`,
    };
  }

  const path = answerPath(home, input.issue);
  await mkdir(dirname(path), { recursive: true });
  const kept = await keepEarlier(path);

  const recordedAt = new Date().toISOString();
  const header = [
    `# Audit — issue ${input.issue}`,
    '',
    `Commit: ${input.sha}`,
    `Recorded: ${recordedAt}`,
    '',
    "<!-- pd-auditor's answer as it returned it, recorded by `pdkit audit record`",
    '     against the commit above. What the person decides of each finding is',
    '     written under it; the answer itself is not edited. -->',
    '',
  ];
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${header.join('\n')}\n${answer}\n`);
  await rename(temporary, path);

  await appendJournal({ issue: input.issue, event: RECORDED, detail: `${input.sha.slice(0, 8)}: ${counted.count} finding(s)` }, { home });
  return { ok: true, path, count: counted.count, kept };
}

/**
 * Move an audit.md already there to the next free audit.r<k>.md.
 *
 * @param {string} path
 * @returns {Promise<string|null>}   where it went, or null when there was none
 */
async function keepEarlier(path) {
  const existing = await readFile(path, 'utf8').catch(() => null);
  if (existing === null) return null;

  const dir = dirname(path);
  const taken = (await readdir(dir)).map((name) => KEPT.exec(name)).filter(Boolean).map((match) => Number(match[1]));
  const kept = join(dir, `audit.r${Math.max(0, ...taken) + 1}.md`);
  await rename(path, kept);
  return kept;
}
