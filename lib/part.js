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

// A part of an issue landed, and the issue goes on: what `pdkit close --part`
// puts away before the issue moves to `part-merged`.
//
// Upstream carries some issues over several pull requests that are not one
// change set: an epic cut into parts, each planned, reviewed and merged on its
// own, and the issue closed by the last of them, which may not be ours. The
// machine had two ends for a merged cycle and neither fit. `merged` claimed
// the issue was done and removed its trees; `pdkit reset` forgot that the part
// had landed at all, and the next cycle started from `new`.
//
// What a part leaves behind is its record: the plan, the tasks, the cut, the
// pull requests, the validation. The next part plans over none of it, so it is
// archived here as a reset archives it — and unlike a reset, the state record
// stays, because the issue's history is the one thing that must say a part
// landed. A copy of it goes into the archive with the rest, so the archive is
// the whole record of the part as it ended. The trees stay too: the next part
// is worked in the same one.
//
// The journal keeps every entry, as always: deferrals made on the landed
// part's pull requests are still open after this, and `pdkit close` names
// them at the end of the issue.

import { copyFile, mkdir, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';

import * as active from './active.js';
import { issueDir, resolveHome } from './config.js';
import * as gate from './gate.js';
import { archivePath } from './reset.js';
import { isRecordFile } from './state.js';

/**
 * What putting a part away did.
 *
 * @typedef {object} Archived
 * @property {string|null} archived  where the part's record went; null when there was no directory
 * @property {string[]} moved        the entries moved, as they were named in the issue directory
 * @property {string[]} tokens       consent tokens revoked
 * @property {string[]} active       working trees whose pointer was cleared
 */

/**
 * Archive the record of the part that landed, leaving the state record where
 * it is.
 *
 * Pointers and tokens first, as `reset` takes them: no hook is left holding a
 * task whose file is about to move, and no consent outlives the record that
 * justified it.
 *
 * @param {{issue: number, home?: string}} input
 * @returns {Promise<Archived>}
 */
export async function archive(input) {
  const home = input.home ?? resolveHome();
  const issue = input.issue;

  const pointers = (await active.list({ home })).filter((pointer) => pointer.issue === issue);
  for (const pointer of pointers) await active.stop({ worktree: pointer.worktree, home });
  const tokens = await gate.revokeFor(issue, { home });

  const dir = issueDir(home, issue);
  const entries = await readdir(dir).catch(() => null);
  if (entries === null) return { archived: null, moved: [], tokens, active: pointers.map((pointer) => pointer.worktree) };

  const target = await archivePath(home, issue);
  await mkdir(target, { recursive: true });

  const moved = [];
  for (const name of entries.sort()) {
    if (isRecordFile(name)) {
      await copyFile(join(dir, name), join(target, name));
      continue;
    }
    await rename(join(dir, name), join(target, name));
    moved.push(name);
  }

  return { archived: target, moved, tokens, active: pointers.map((pointer) => pointer.worktree) };
}
