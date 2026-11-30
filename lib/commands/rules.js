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

// `pdkit rules`: upstream's review skill, where every stage that writes or
// judges code reads it — which version, where its files are, which of its
// sections a set of files falls under, and where it no longer says what the
// plugin assumes.
//
// The handler only. Argument parsing and dispatch stay in lib/cli.js, which
// registers this module in REGISTRY; what more than one handler needs is in
// ./support.js.

import { resolveHome } from '../config.js';
import { ANCHORS } from '../preflight/checks/maintainer-rules.js';
import * as reviewSkill from '../review-skill.js';
import { EXIT, printJson, repoContext } from './support.js';

export const flags = ['ref'];

export const ACTIONS = {
  path: paths,
  for: forFiles,
  check,
};

/**
 * @param {string[]} args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
export async function run(args, flags) {
  const action = args[0] ?? '';
  if (!Object.hasOwn(ACTIONS, action)) {
    process.stderr.write(`pdkit rules: unknown action "${action}" (${Object.keys(ACTIONS).join(', ')})\n`);
    return EXIT.ERROR;
  }

  const repo = await repoContext(flags);
  if (!repo.root) {
    process.stderr.write(`pdkit rules ${action}: ${repo.problems.join('; ')}\n`);
    return EXIT.ERROR;
  }

  const kept = await reviewSkill.snapshot({
    repoRoot: repo.root,
    config: repo.config,
    ref: typeof flags.ref === 'string' ? flags.ref : undefined,
    home: resolveHome({ repoRoot: repo.root }),
  });
  if (!kept.ok) {
    process.stderr.write(`pdkit rules ${action}: ${kept.problem}\n`);
    return EXIT.ERROR;
  }

  return ACTIONS[/** @type {keyof typeof ACTIONS} */ (action)](kept, args.slice(1), flags);
}

const versionLine = reviewSkill.versionText;

/**
 * Where each file of the skill is kept, for a review and for a subagent that
 * has no shell to ask.
 *
 * @param {import('../review-skill.js').Snapshot} kept
 * @param {string[]} _args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function paths(kept, _args, flags) {
  const procedure = await reviewSkill.textOf(kept, 'procedure');
  const blocking = reviewSkill.blockingInPractice(procedure ?? '');

  if (flags.json) {
    printJson({ version: kept.version, dir: kept.dir, files: kept.files, sections: kept.sections, blocking });
    return EXIT.OK;
  }

  const width = Math.max(...Object.keys(kept.files).map((key) => key.length));
  const files = Object.entries(kept.files).map(([key, path]) => `  ${key.padEnd(width)}  ${path ?? '(not in this version)'}`);
  process.stdout.write(
    `${versionLine(kept.version)}\n${files.join('\n')}\n` +
      `sections: ${kept.sections.map((entry) => `§${entry.number} ${entry.title}`).join(' · ')}\n` +
      (blocking ? `blocking in practice: ${blocking}\n` : ''),
  );
  return EXIT.OK;
}

/**
 * The sections whose area each of the given files lies in: the least a task
 * owning them answers to.
 *
 * @param {import('../review-skill.js').Snapshot} kept
 * @param {string[]} files
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function forFiles(kept, files, flags) {
  if (files.length === 0) {
    process.stderr.write('pdkit rules for: name the files, repository-relative: pdkit rules for <path> [<path>…]\n');
    return EXIT.ERROR;
  }

  const areas = reviewSkill.rulesFor(files, kept.sections);
  if (flags.json) {
    printJson({ version: kept.version, files, sections: areas });
    return EXIT.OK;
  }

  const lines = areas.map((area) => {
    const which = area.files.length === files.length ? 'every file' : area.files.join(', ');
    return `  §${String(area.number).padEnd(3)}${area.title ?? '(no such section in this version)'} — ${which}`;
  });
  process.stdout.write(`${versionLine(kept.version)}: the sections whose area these files lie in\n${lines.join('\n')}\n`);
  return EXIT.OK;
}

/**
 * Where upstream's rules no longer say what the plugin assumes: a cited
 * section that moved, a rule the grep enforces whose wording is gone. Facts;
 * the exit code is zero either way, as for every report that judges nothing.
 *
 * @param {import('../review-skill.js').Snapshot} kept
 * @param {string[]} _args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function check(kept, _args, flags) {
  const found = reviewSkill.drift({ rules: (await reviewSkill.textOf(kept, 'rules')) ?? '', anchors: ANCHORS });

  if (flags.json) {
    printJson({ version: kept.version, ...found });
    return EXIT.OK;
  }

  const lines = [versionLine(kept.version)];
  if (found.sections.length === 0 && found.anchors.length === 0) {
    lines.push('  the sections the plugin cites are where it expects them, and every rule the grep enforces is still written');
  }
  for (const moved of found.sections) {
    lines.push(`  §${moved.number} is ${moved.found === null ? 'gone' : `now "${moved.found}"`}: every §${moved.number} the plugin prints points at the wrong rule`);
  }
  if (found.anchors.length > 0) {
    lines.push(
      `  the grep enforces ${found.anchors.length} rule(s) whose wording rules.md no longer has: ${found.anchors.join(', ')}`,
      '  each is a rule upstream changed or dropped; until the pattern follows it, the check is stricter than the review it stands for',
    );
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  return EXIT.OK;
}
