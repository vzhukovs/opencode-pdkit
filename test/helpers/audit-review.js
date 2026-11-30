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

// A review of the whole branch by upstream's skill, recorded, for suites that
// walk an issue through `implemented` and `audited` and are not about the
// review.
//
// Both moves read the review of the branch from the self-review record, and
// refuse without one, as `plan-approved` and `preflight-green` read what they
// rest on. A fixture standing past them records one through
// lib/self-review.js, from a review in the comment format the skill writes,
// rather than writing the file by hand, which would keep passing after the
// shape changed.
//
// Outside `test/*.test.js`, so the runner does not collect it as a suite.

import { parseOwn } from '../../lib/agent-review.js';
import { record } from '../../lib/self-review.js';

/** The commit a fixture's review read. */
export const REVIEWED = 'e'.repeat(40);

/**
 * A review in the comment format of upstream's skill (output-comment.md).
 *
 * @param {{verdict?: string, findings?: string[], counts?: {blockers: number, nits: number, questions: number}, scope?: string, commit?: string}} [options]
 * @returns {string}
 */
export function skillReview(options = {}) {
  const findings = options.findings ?? [];
  const count = (label) => findings.filter((line) => new RegExp(`— ${label}:|^${label}:`).test(line)).length;
  const counts = options.counts ?? { blockers: count('issue'), nits: count('nit'), questions: count('question') };
  const verdict =
    options.verdict ?? (counts.blockers > 0 ? `❌ Rejected — ${counts.blockers} blocker(s)` : findings.length > 0 ? '✅ Accepted with nits — some nits' : '✅ Accepted — nothing to report');
  return [
    `## Review: ${verdict}`,
    '',
    `Reviewed commit \`${(options.commit ?? REVIEWED).slice(0, 7)}\` · Blockers ${counts.blockers} · Nits ${counts.nits} · Questions ${counts.questions} · Files reviewed 1/1`,
    '',
    ...(findings.length > 0 ? ['### Findings', '', ...findings.map((line) => `- ${line}`), ''] : []),
    '### Scope check',
    '',
    `Title/body vs diff: ${options.scope ?? 'matches'}`,
    '',
    '<sub>Automated review based on the podman-desktop review rules (`.agents/skills/review-podman-desktop/references/rules.md`). Rule references are indicative; reply on any item you disagree with.</sub>',
    '',
  ].join('\n');
}

/**
 * A review, read the way `pdkit self-review record` reads it.
 *
 * @param {Parameters<typeof skillReview>[0]} [options]
 */
export function skillReport(options) {
  const parsed = parseOwn(skillReview(options));
  if (!parsed.ok) throw new Error(`skillReport: ${parsed.error}`);
  return parsed.report;
}

/**
 * Record a clean review of the issue's whole branch.
 *
 * @param {number} issue
 * @param {{home: string, sha?: string}} options
 */
export async function auditReviewed(issue, options) {
  const result = await record({ issue, whole: true, sha: options.sha ?? REVIEWED, report: skillReport(), home: options.home });
  if (!result.ok) throw new Error(`auditReviewed: ${result.error}`);
  return result;
}
