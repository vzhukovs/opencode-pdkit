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

// What the plan decided a pull request's body has to tell its reviewer: the
// lines of `Body must disclose` that name the pull request.
//
// A maintainer's review reads the title and the body before the code, and
// what the plan settled — a behavior that changes without being asked for, a
// duplication kept on purpose, a decision the person made — reaches it only
// through the body. The `body-must-disclose` preflight check holds a body to
// these lines; whether the body says each of them is the review's to judge.
//
// Facts, quoted as written.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { disclosuresFor, parsePlan } from './artefacts.js';
import { issueDir, resolveHome } from './config.js';

/**
 * The lines of `Body must disclose` a pull request owes, or that the plan has
 * none to give: `predates` for a plan written before the sections that answer
 * the review, which wrote what a body must say, if anything, in its prose.
 *
 * @typedef {object} Disclosed
 * @property {boolean} predates
 * @property {string[]} lines
 * @property {number} others   lines that name other slices
 */

/**
 * The issue's plan, read, or null when there is none.
 *
 * @param {string} home
 * @param {number} issue
 */
async function planOf(home, issue) {
  const path = join(issueDir(home, issue), 'plan.md');
  const text = await readFile(path, 'utf8').catch(() => null);
  return { path, plan: text === null ? null : parsePlan(text) };
}

/**
 * What a plan says a pull request's body must disclose: for a slice, the lines
 * that name it or name none; for a single pull request, every line.
 *
 * @param {import('./artefacts.js').Plan} plan
 * @param {number|null|undefined} slice
 * @returns {Disclosed}
 */
function disclosedBy(plan, slice) {
  if ((plan.answers ?? []).length === 0) return { predates: true, lines: [], others: 0 };
  return { predates: false, ...disclosuresFor(plan.bodyMustDisclose, slice) };
}

/**
 * The lines of the plan's `Body must disclose` a pull request owes: what the
 * `body-must-disclose` preflight check holds a body to.
 *
 * @param {number} issue
 * @param {{home?: string, slice?: number|null}} [options]
 * @returns {Promise<{plan: {path: string, exists: boolean}} & Disclosed>}
 */
export async function disclosures(issue, options = {}) {
  const { path, plan } = await planOf(options.home ?? resolveHome(), issue);
  if (plan === null) return { plan: { path, exists: false }, predates: false, lines: [], others: 0 };
  return { plan: { path, exists: true }, ...disclosedBy(plan, options.slice) };
}
