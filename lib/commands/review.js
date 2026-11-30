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

// `pdkit review`: facts about someone else's pull request, and the report they
// feed.
//
// The handler only. Argument parsing and dispatch stay in lib/cli.js, which
// registers this module in REGISTRY; what more than one handler needs is in
// ./support.js.

import { readFile } from 'node:fs/promises';

import { resolveHome } from '../config.js';
import * as gh from '../gh.js';
import { reveal } from '../reveal.js';
import * as reviewSkill from '../review-skill.js';
import * as review from '../review.js';
import { EXIT, printJson, repoContext } from './support.js';

export const flags = ['pr', 'report', 'reveal'];

/**
 * Facts about someone else's pull request, and the report they feed.
 *
 * @param {string[]} args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
export async function run(args, flags) {
  const [subcommand] = args;
  const number = Number.parseInt(String(args[1] ?? flags.pr), 10);

  if (!Number.isInteger(number)) {
    process.stderr.write('pdkit review: a pull request number is required\n');
    return EXIT.ERROR;
  }

  const repo = await repoContext(flags);

  switch (subcommand) {
    case 'fetch': {
      if (!repo.root) {
        process.stderr.write(`pdkit review fetch: ${repo.problems.join('; ')}\n`);
        return EXIT.ERROR;
      }

      const report = await review.collect({ pr: number, repoRoot: repo.root, config: repo.config });
      // Where upstream's review skill is, read from upstream/main: the review
      // of this pull request is that skill, and the session hands its paths to
      // pd-upstream-review, which has no shell to ask.
      const kept = await reviewSkill.snapshot({ repoRoot: repo.root, config: repo.config, home: resolveHome({ repoRoot: repo.root }) });
      if (flags.json) printJson({ ...report, skill: kept.ok ? { version: kept.version, files: kept.files } : { problem: kept.problem } });
      else {
        process.stdout.write(review.format(report));
        process.stdout.write(
          kept.ok
            ? `  review       : ${reviewSkill.versionText(kept.version)}\n` +
                ['skill', 'procedure', 'rules', 'comment'].map((key) => `    ${key.padEnd(10)} ${kept.files[/** @type {keyof typeof reviewSkill.FILES} */ (key)]}\n`).join('')
            : `  review       : ${kept.problem}\n`,
        );
      }
      // Always zero, for the same reason audit is: this reports, and an exit
      // code here would be a verdict the review has not reached yet.
      return EXIT.OK;
    }

    case 'render': {
      if (typeof flags.report !== 'string') {
        process.stderr.write('pdkit review render: --report <file.md> is required — the review pd-upstream-review returned, whole\n');
        return EXIT.ERROR;
      }

      const text = await readFile(flags.report, 'utf8');
      const title = await gh
        .pullRequest(number, { config: repo.config })
        .then((pull) => pull.title)
        .catch(() => '(title not read)');
      const version = repo.root ? await reviewSkill.locate({ repoRoot: repo.root, config: repo.config }) : null;
      const written = await review.render({
        pr: number,
        title,
        report: text,
        reviewed: version?.ok ? reviewSkill.versionText(version) : null,
        home: resolveHome({ repoRoot: repo.root ?? undefined }),
      });
      if (!written.ok) {
        process.stderr.write(`pdkit review render: ${written.error}\n  Render the review as pd-upstream-review returned it: the comment, whole.\n`);
        return EXIT.ERROR;
      }

      process.stdout.write(`${written.path}\n`);

      // The path is the answer; the window is a convenience. So it is asked
      // for, and a refusal to open is a note rather than a failure — the
      // report is written either way, and the exit code says so.
      if (flags.reveal) {
        const shown = await reveal(written.path);
        if (!shown.opened) process.stdout.write(`  (not opened: ${shown.reason})\n`);
      }

      return EXIT.OK;
    }

    default:
      process.stderr.write('pdkit review: fetch <k> | render <k> --report <file.md>\n');
      return EXIT.ERROR;
  }
}
