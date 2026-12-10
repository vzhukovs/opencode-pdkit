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

// Preflight check: debug tags
//
// A `[DEBUG-<4 hex>]` tag in the added lines. /pd:diagnose instruments the
// repro tree with logs tagged that way, so one grep finds every one of them;
// the tree is thrown away, and a tag that reaches a branch is instrumentation
// that came along with code copied out of it.
//
// A check of its own rather than a row of debug-leftovers, because that check
// warns by design — everything it lists is sometimes correct, and its header
// says why blocking there would teach people to route around the gate. This
// tag is never correct in a branch: nothing writes it but the diagnosis, and
// the diagnosis writes nothing that is meant to be kept. So it blocks, and
// whether it blocks is the check's own export, as every check's is.

import { capture } from '../../evidence.js';

/** @type {string} */
export const id = 'debug-tags';

/** @type {boolean} */
export const blocking = true;

/** The tag /pd:diagnose puts on its instrumentation. */
export const TAG = /\[DEBUG-[0-9a-f]{4}\]/i;

/**
 * @param {import('../index.js').PreflightContext} context
 * @returns {Promise<import('../index.js').CheckResult>}
 */
export async function run(context) {
  const diff = await capture({
    command: `git diff ${context.base}...${context.ref} --unified=0`,
    cwd: context.repoRoot,
  });

  // Not a pass: a diff that could not be read is a branch nobody looked at.
  if (diff.exitCode !== 0 || !diff.complete) {
    return {
      id,
      status: 'skip',
      blocking,
      summary: `the diff could not be read (exit ${diff.exitCode ?? 'none — killed'}), so the added lines were not searched`,
      output: `${diff.stdout}${diff.stderr}`.trim(),
    };
  }

  const found = [];
  let file = '';
  for (const raw of diff.stdout.split('\n')) {
    // The `\r` first, as debug-leftovers takes it off, so a file name read on a
    // checkout with CRLF does not end in an invisible character.
    const line = raw.replace(/\r$/, '');
    const header = /^\+\+\+ b\/(.+)$/.exec(line);
    if (header) {
      file = header[1];
      continue;
    }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (TAG.test(line)) found.push(`${file}: ${line.slice(1).trim()}`);
  }

  if (found.length === 0) return { id, status: 'pass', blocking, summary: 'no [DEBUG-xxxx] tag in the added lines' };

  return {
    id,
    status: 'fail',
    blocking,
    summary: `${found.length} added line${found.length === 1 ? ' carries' : 's carry'} a [DEBUG-xxxx] tag: instrumentation from a diagnosis`,
    output: found.join('\n'),
    remedy: "take the tagged lines out — `git grep -n '\\[DEBUG-'` finds them all — then run preflight again; the fix and its test are what the branch keeps",
  };
}
