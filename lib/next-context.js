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

// The facts from outside the state record that change what runs next,
// gathered in one place for `state.nextStep`, which touches no file.
//
// Three sources, each owned elsewhere. For `planned`, what the plan's revision
// changed (lib/plan-revision.js). For the states the review of the whole
// branch runs in, whether upstream's review left something open
// (lib/self-review.js): every change is made in /pd:exec — or in /pd:quickfix
// on that route — so an open review sends the issue back there rather than on
// to the audit or to preflight, and `pdkit next` has to say so. And for a
// published pull request, whether the latest run of upstream's review skill
// somebody posted on it requested changes on the commit it stands on
// (lib/pr.js): that is a review round, and /pd:pr-sync is where it is
// answered.

import * as planRevision from './plan-revision.js';
import { read as readPullRequests, sameCommit } from './pr.js';
import { wholeOpen } from './self-review.js';

/** The states where an open review of the whole branch changes the next step. */
const REVIEWED = ['quickfix', 'validated'];

/** The states where a posted review by upstream's skill changes the next step. */
const PUBLISHED = ['pr-open', 'review-in-progress'];

/**
 * @param {{issue: number, state: string, withdrawn?: Record<string, {replacedBy?: string[]}>}} record
 * @param {{home?: string}} [options]
 * @returns {Promise<import('./state/machine.js').NextContext>}
 */
export async function nextContext(record, options = {}) {
  const planned = await planRevision.nextContext(record, options);
  if (REVIEWED.includes(record.state)) return { ...planned, wholeReview: await wholeOpen(record.issue, options) };
  if (PUBLISHED.includes(record.state)) return { ...planned, agentReview: await agentRejection(record.issue, options) };
  return planned;
}

/**
 * The first open pull request of the issue whose latest posted review by
 * upstream's skill requested changes on the commit it still stands on. One
 * on an older head is not: the push after it is the answer, and the next run
 * is the maintainer's.
 *
 * @param {number} issue
 * @param {{home?: string}} options
 * @returns {Promise<{number: number, verdictText: string, blockers: number, commit: string|null, author: string|null}|null>}
 */
async function agentRejection(issue, options) {
  const book = await readPullRequests(issue, options);
  const found = (book?.prs ?? []).find(
    (entry) => entry.state === 'open' && entry.review?.agent?.verdict === 'rejected' && sameCommit(entry.review.agent.commit, entry.ci?.head ?? null),
  );
  if (!found?.review?.agent) return null;
  const agent = found.review.agent;
  return { number: found.number, verdictText: agent.verdictText, blockers: agent.blockers, commit: agent.commit, author: agent.author };
}
