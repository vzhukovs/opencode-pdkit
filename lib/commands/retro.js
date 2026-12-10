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

// `pdkit retro`: the facts of one issue's record for a look back over it, and
// the retro on record once the person has decided what it proposed.
//
// The handler only. Argument parsing and dispatch stay in lib/cli.js, which
// registers this module in REGISTRY; what more than one handler needs is in
// ./support.js. lib/retro.js reads the facts, lib/retro-record.js owns
// retro.md.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { resolveHome } from '../config.js';
import { notTheClone } from '../repo.js';
import * as retro from '../retro.js';
import * as retroRecord from '../retro-record.js';
import * as state from '../state.js';
import { EXIT, issueFlag, printJson, repoContext } from './support.js';

export const flags = ['issue', 'values', 'db'];

export const ACTIONS = {
  facts,
  record,
};

/**
 * The facts of an issue's record, or the retro on record.
 *
 * @param {string[]} args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
export async function run(args, flags) {
  const action = args[0];
  if (!Object.hasOwn(ACTIONS, action)) {
    process.stderr.write(`pdkit retro: unknown action "${action ?? ''}" (${Object.keys(ACTIONS).join(', ')})\n`);
    return EXIT.ERROR;
  }

  const issue = issueFlag(flags);
  if (!Number.isInteger(issue)) {
    process.stderr.write(`pdkit retro ${action}: --issue <n> is required\n`);
    return EXIT.ERROR;
  }

  const repo = await repoContext(flags);
  const home = resolveHome({ repoRoot: repo.root ?? undefined });
  return ACTIONS[action]({ issue, repo, home }, flags);
}

/**
 * Facts only, read-only: what the record holds, and what it cannot show.
 *
 * Open Code keeps one session database for every project, and a session
 * belongs to the clone by the directory it ran in — so the cost, as for
 * `pdkit cost`, is read only from the configured clone. Elsewhere it is not
 * measured, and the facts say why; the rest is $PDKIT_HOME's and stands.
 */
async function facts({ issue, repo, home }, flags) {
  if (flags.db !== undefined && typeof flags.db !== 'string') {
    process.stderr.write("pdkit retro facts: --db takes the path of Open Code's database file\n");
    return EXIT.ERROR;
  }

  const elsewhere = notTheClone(repo);
  const collected = await retro.collect({
    issue,
    home,
    repoRoot: elsewhere ? null : repo.root,
    config: repo.config,
    db: typeof flags.db === 'string' ? resolve(flags.db) : undefined,
    costUnavailable: elsewhere ? `${elsewhere}; sessions are picked by the directory they ran in — run it inside the clone, or pass --repo <clone>` : null,
  });
  if (!collected.ok) {
    process.stderr.write(`pdkit retro facts: ${collected.error}\n`);
    return EXIT.ERROR;
  }

  if (flags.json) printJson(collected.facts);
  else process.stdout.write(retro.format(collected.facts));
  // Zero, whatever the facts say: they are not a pass or a fail.
  return EXIT.OK;
}

/**
 * Keep what the retro proposed and the person decided: retro.md under the
 * issue, an earlier one kept beside it, and a journal entry.
 */
async function record({ issue, home }, flags) {
  if (typeof flags.values !== 'string') {
    process.stderr.write(
      'pdkit retro record: --values <file.json> is required: the candidates, most severe first, each with its class, evidence, file, change and decision\n',
    );
    return EXIT.ERROR;
  }

  const current = await state.read(issue, { home });
  if (!current.createdAt) {
    process.stderr.write(`pdkit retro record: issue ${issue} has no record to keep a retro beside\n`);
    return EXIT.ERROR;
  }

  let values;
  try {
    values = JSON.parse(await readFile(flags.values, 'utf8'));
  } catch (error) {
    process.stderr.write(`pdkit retro record: cannot read ${flags.values} (${error.message})\n`);
    return EXIT.ERROR;
  }

  const recorded = await retroRecord.record({ issue, state: current.state, values, home });
  if (!recorded.ok) {
    process.stderr.write(`pdkit retro record: refused — ${recorded.problems.length} problem(s):\n${recorded.problems.map((problem) => `  ${problem}\n`).join('')}`);
    return EXIT.ERROR;
  }

  if (flags.json) {
    printJson(recorded);
    return EXIT.OK;
  }
  process.stdout.write(`${recorded.path}\n`);
  if (recorded.kept) process.stdout.write(`  the retro before it is kept as ${recorded.kept}\n`);
  process.stdout.write(
    `  ${recorded.accepted} accepted, ${recorded.rejected} rejected. An accepted draft is a commit to the plugin's own repository; nothing was applied here.\n`,
  );
  return EXIT.OK;
}
