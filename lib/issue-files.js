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

// What the plugin writes at the top of an issue's directory, and who writes
// each name: the one list of them.
//
// A session that needs a file the plugin has no home for makes one, beside the
// plugin's own: reproduction notes, a baseline and its measurements, a list of
// frozen interfaces, reply drafts, a copy of a record taken before editing it
// by hand. Each is a step the plugin did not have, and the record is where it
// shows — if something can tell the improvised file from the plugin's. Read
// by `pdkit retro facts`, which lists what this table does not match.
//
// A row names a file or a directory, and the module or the skill that writes
// it. Where the owner already answers for its name — the state record, the
// slice graph, the plan review's files, the plan's review snapshots — the row
// asks the owner rather than spelling the name a second time: two of those
// files may be named by their writer alone (section 2.2, invariants 1 and 3).
// test/issue-files.test.js holds the rest to the writers: a name a row spells
// is in its writer's code or its skill's text, and every module of lib/ that
// writes into an issue directory writes some row's name.
//
// Only the top level is compared. What lies inside a directory the plugin
// writes is that directory's, and is not read here.

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { KEPT as KEPT_AUDIT } from './audit-answer.js';
import { REVIEW_FILE } from './plan-review.js';
import { SNAPSHOTS } from './plan-rounds.js';
import { TEMPLATES } from './render.js';
import { KEPT as KEPT_RETRO } from './retro-record.js';
import { isGraphFile } from './slice.js';
import { isRecordFile } from './state.js';

/**
 * One name, or one family of names, the plugin writes at the top of an issue
 * directory.
 *
 * `name` is the name as written; `pattern` a family (`audit.r2.md`); `test`
 * the owner's own answer, for a name only its owner may spell. `stem` is the
 * text a family's writer names it by, which the test looks for there. `by` is
 * every writer: a module of lib/, or the skill whose session writes the file
 * where it tells it to.
 *
 * @typedef {object} Row
 * @property {'file'|'dir'} kind
 * @property {string} [name]
 * @property {RegExp} [pattern]
 * @property {(name: string) => boolean} [test]
 * @property {string} [stem]
 * @property {string[]} by
 */

/**
 * The stem of the pull request body's template: /pd:pr renders `prBody` to a
 * file under the issue directory, which it names. `pr-body.md`, and a slice's
 * `pr-body-<i>.md` or a later round's, are the same body.
 */
const PR_BODY = TEMPLATES.prBody.replace(/\.md$/, '');

/** @type {Row[]} */
export const WRITTEN = [
  { kind: 'file', test: isRecordFile, by: ['lib/state.js'] },
  { kind: 'file', name: 'preflight.json', by: ['lib/preflight/record.js'] },
  { kind: 'file', name: 'issue.md', by: ['skills/triage/SKILL.md'] },
  { kind: 'file', name: 'research.md', by: ['skills/triage/SKILL.md', 'skills/plan/SKILL.md'] },
  { kind: 'file', name: 'archaeology.json', by: ['lib/archaeology.js'] },
  { kind: 'file', name: 'archaeology.md', by: ['skills/triage/SKILL.md'] },
  { kind: 'file', name: 'diagnosis.json', by: ['lib/diagnosis.js'] },
  { kind: 'file', name: 'diagnosis.md', by: ['lib/commands/diagnosis.js'] },
  { kind: 'dir', name: 'diagnosis', by: ['lib/diagnosis.js'] },
  { kind: 'file', name: 'plan.md', by: ['skills/plan/SKILL.md', 'lib/amendment.js'] },
  { kind: 'file', pattern: REVIEW_FILE, stem: 'plan-review.md', by: ['skills/plan/SKILL.md'] },
  { kind: 'dir', name: SNAPSHOTS, by: ['lib/plan-rounds.js'] },
  { kind: 'file', name: 'probe.json', by: ['lib/probe.js'] },
  { kind: 'dir', name: 'tasks', by: ['skills/plan/SKILL.md', 'lib/amendment.js'] },
  { kind: 'dir', name: 'receipts', by: ['lib/commands/receipt.js'] },
  { kind: 'file', name: 'red.json', by: ['lib/red.js'] },
  { kind: 'dir', name: 'stops', by: ['lib/stops.js'] },
  { kind: 'file', name: 'amendment-values.json', by: ['skills/exec/SKILL.md'] },
  { kind: 'dir', name: 'amendments', by: ['lib/commands/amendment.js'] },
  { kind: 'file', name: 'validation.json', by: ['lib/validation.js'] },
  { kind: 'file', name: 'validation.md', by: ['lib/validation/format.js'] },
  { kind: 'dir', name: 'validation', by: ['lib/validation.js'] },
  { kind: 'file', name: 'audit.md', by: ['lib/audit-answer.js'] },
  { kind: 'file', pattern: KEPT_AUDIT, stem: 'audit.r', by: ['lib/audit-answer.js'] },
  { kind: 'file', name: 'self-review.json', by: ['lib/self-review.js'] },
  { kind: 'file', pattern: /^upstream-review-(?:whole|single|slice-\d+)\.md$/, stem: 'upstream-review-', by: ['lib/commands/self-review.js'] },
  { kind: 'file', name: 'findings.md', by: ['lib/commands/findings.js'] },
  { kind: 'file', test: isGraphFile, by: ['lib/slice.js'] },
  { kind: 'file', name: 'slices.md', by: ['lib/commands/slice.js'] },
  { kind: 'dir', name: 'verify', by: ['lib/slice/verify.js'] },
  { kind: 'file', pattern: new RegExp(`^${PR_BODY}(?:[-.][^/]*)?\\.md$`), stem: 'render prBody', by: ['skills/pr/SKILL.md'] },
  { kind: 'file', name: 'prs.json', by: ['lib/pr.js'] },
  { kind: 'dir', name: 'prs', by: ['lib/commands/pr.js'] },
  { kind: 'dir', name: 'deferrals', by: ['lib/commands/defer.js'] },
  { kind: 'dir', name: 'blockers', by: ['lib/commands/issue.js'] },
  { kind: 'file', name: 'retro.md', by: ['lib/retro-record.js'] },
  { kind: 'file', pattern: KEPT_RETRO, stem: 'retro.r', by: ['lib/retro-record.js'] },
];

/**
 * The row that writes a name, or null when none does.
 *
 * A file and a directory of one name are not the same entry: `validation`
 * the directory is the validation's, and a file named so is nobody's.
 *
 * @param {string} name   an entry at the top of an issue directory
 * @param {'file'|'dir'} kind
 * @returns {Row|null}
 */
export function writerOf(name, kind) {
  return (
    WRITTEN.find(
      (row) => row.kind === kind && (row.name !== undefined ? row.name === name : row.pattern ? row.pattern.test(name) : Boolean(row.test?.(name))),
    ) ?? null
  );
}

/**
 * @typedef {object} Unwritten
 * @property {string} name
 * @property {'file'|'dir'} kind
 * @property {number|null} entries   for a directory, how many entries it holds
 */

/**
 * The entries at the top of an issue directory that no row writes, in name
 * order. Dotfiles are left out, as `pdkit reset` leaves them out of its
 * listing: `.DS_Store` is the file browser's, not a session's.
 *
 * @param {string} dir   the issue directory
 * @returns {Promise<Unwritten[]|null>} null when there is no such directory
 */
export async function unwrittenIn(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  const found = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (entry.name.startsWith('.')) continue;
    const kind = entry.isDirectory() ? 'dir' : 'file';
    if (writerOf(entry.name, kind)) continue;
    const inside = kind === 'dir' ? (await readdir(join(dir, entry.name)).catch(() => [])).filter((name) => !name.startsWith('.')).length : null;
    found.push({ name: entry.name, kind, entries: inside });
  }
  return found;
}
