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

// `pdkit close`: the facts of an issue at its close — what merged, the
// amendments, what was set aside, the trees still on disk; --finish moves the
// issue to merged, and --part to part-merged, when what merged is a part of
// the issue and the issue goes on. The look back over what it taught is /pd:retro's, over
// `pdkit retro facts`.
//
// The handler only. Argument parsing and dispatch stay in lib/cli.js, which
// registers this module in REGISTRY; what more than one handler needs is in
// ./support.js.

import { basename } from 'node:path';

import { amendmentOutcomes, readAmendments } from '../amendment.js';
import { resolveHome } from '../config.js';
import * as deferrals from '../deferrals.js';
import * as journal from '../journal.js';
import * as part from '../part.js';
import * as pr from '../pr.js';
import * as state from '../state.js';
import * as worktree from '../worktree.js';
import { EXIT, printJson, repoContext, treeHasLanded } from './support.js';

export const flags = ['issue', 'finish', 'part', 'force', 'confirmed'];

/**
 * The facts of an issue at its close; --finish moves the issue to merged, but
 * only once every pull request has landed, and cleans up worktrees.
 *
 * @param {string[]} args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
export async function run(args, flags) {
  const issue = Number.parseInt(String(args[0] ?? flags.issue), 10);
  if (!Number.isInteger(issue)) {
    process.stderr.write('pdkit close: an issue number is required\n');
    return EXIT.ERROR;
  }

  const repo = await repoContext(flags);
  const home = resolveHome({ repoRoot: repo.root ?? undefined });
  const config = repo.config;

  const record = await state.read(issue, { home });

  // Read GitHub before the rollup, not after. The rollup is the only thing that
  // may move an issue to a terminal state, and the record it reads is the one
  // most likely to be out of date: the merge happens in the browser, hours or
  // weeks after whatever last ran `pr refresh`. Once it was seven weeks, so
  // `close` said `pr-open` and `allMerged: false` about a pull request that had
  // merged that morning, and the way out was for the person to guess which
  // command to run.
  const reread = await pr.refreshOpen({ issue, config, home });

  const summary = await pr.rollup(issue, { home });
  const entries = await journal.read({ issue }, { home });
  const amendments = await readAmendments(issue, home);

  // The issue's trees and no other's, by the rule `reset` reads: --finish
  // removes every one of these that stands in the worktrees root, and a
  // substring test took DESKTOP-1234's trees for issue 123.
  const trees = (repo.root ? await worktree.list(repo.root) : []).filter((tree) => !tree.main && worktree.belongsTo(tree, issue));

  const facts = {
    issue,
    state: record.state,
    route: record.route,
    requirements: record.requirements.ids,
    pullRequests: summary,
    // What was read from GitHub just now, and what could not be. The second
    // list is the one that changes how the rest should be read: a pull request
    // whose state could not be established is reported from a record of the
    // stated age, and the rollup has counted it as it was.
    refreshed: reread.refreshed,
    refreshFailed: reread.failed.map((entry) => ({
      number: entry.number,
      error: entry.error,
      read: entry.reading.at,
      age: entry.reading.at ? entry.reading.label : 'never',
    })),
    amendments: amendmentOutcomes(amendments, entries),
    // What the journal remembers and the code does not: why a slice ended up
    // stacked, which upstream commit forced an amendment, what went red.
    notable: entries
      .filter((entry) => ['slice-regressed', 'conflict-semantic', 'pr-closed', 'requirements-frozen'].includes(entry.event))
      .map((entry) => `${entry.event}: ${entry.detail}`),
    worktrees: trees.map((tree) => tree.path),
    // What was set aside and never settled. It belongs in these facts for the
    // same reason the amendments do — it is a decision this issue produced that
    // outlives it — and it belongs in the human output because closing is the
    // last step, so this is the last moment anyone looks.
    deferred: await deferrals.open({ issue, home }),
  };

  if (flags.json) printJson(facts);
  else {
    process.stdout.write(`DESKTOP-${issue} is ${record.state}\n`);
    process.stdout.write(`  pull requests: ${summary.merged.length} merged, ${summary.open.length} open, ${summary.closed.length} closed\n`);
    // Said before anything that rests on it. Every line below this one is
    // computed from the record, and for these pull requests the record is not
    // what GitHub says — it is what GitHub said, once, at the stated time.
    for (const entry of facts.refreshFailed) {
      process.stdout.write(
        `  could not re-read #${entry.number}: ${entry.error}\n` +
          `      counted as it stands in prs.json, last read ${entry.read ? `${entry.age} ago` : 'never'}\n`,
      );
    }
    // Printed here and not only in --json for the same reason the deferrals
    // are: what happened to the plan is half of what a close looks back on,
    // and the human output was the half of `close` that never said it.
    for (const line of facts.amendments) process.stdout.write(`  amendment: ${line}\n`);
    for (const line of facts.notable) process.stdout.write(`  ${line}\n`);
    for (const entry of facts.deferred) {
      const from = [entry.raisedBy, entry.pr ? `#${entry.pr}` : ''].filter(Boolean).join(', ');
      process.stdout.write(`  deferred, still open: ${entry.id} — ${entry.what}${from ? ` (${from})` : ''}\n`);
    }
    for (const tree of facts.worktrees) process.stdout.write(`  worktree: ${tree}\n`);
    // The look back is /pd:retro's, and it is best taken before the trees go.
    if (!flags.finish && !flags.part) process.stdout.write(`  before --finish or --part: /pd:retro ${issue} looks back over this record while it is whole\n`);
  }

  if (flags.finish && flags.part) {
    process.stderr.write('pdkit close: --finish ends the issue and --part keeps it open for its next part; give one\n');
    return EXIT.ERROR;
  }
  if (flags.part) return closePart({ issue, record, summary, home });
  if (!flags.finish) return EXIT.OK;

  // Two ways an issue finishes, and they are not the same fact. Code that
  // landed is a rollup over pull requests; an answer that settled it is a state
  // the machine only reaches over captured evidence (section 1). Sending the
  // second through the first is what produced "not finished — no pull request
  // was ever opened" about #18284, which was true and about nothing.
  const byAnswer = record.state === 'answered';
  // After a part landed, the pull requests on record are the next part's, and
  // there may be none: the issue can end by somebody else's pull request, or
  // by a maintainer closing it. What is still open holds the close as it
  // always does.
  const afterPart = record.state === 'part-merged' && summary.open.length === 0 && summary.closed.length === 0;

  if (!byAnswer && !afterPart && !summary.allMerged) {
    // The rollup is the only thing that may move an issue to a terminal state.
    // Upstream merges slices one at a time, and finishing on the first would
    // strand every slice after it.
    process.stderr.write(
      `pdkit close: DESKTOP-${issue} is not finished — ` +
        `${[...summary.open, ...summary.closed].map((entry) => `#${entry}`).join(', ') || 'no pull request was ever opened'}\n` +
        (summary.total === 0
          ? `  If the answer was the deliverable rather than a diff, the state for that is \`answered\`: ` +
            `pdkit state ${issue} --to answered --reason "<what the answer is>"\n`
          : ''),
    );
    return EXIT.ERROR;
  }

  if (byAnswer && !flags.confirmed) {
    // Answered means the findings are published and the reporter has not spoken
    // yet. Closing on our own say-so would make the plugin the judge of whether
    // someone else's problem went away — the same thing `awaiting-review`
    // refuses to do for domain owners. The other way on is the product work
    // the answer implied, where the machine sends it: a plan over the R-IDs on
    // record, or triage, which allocates them.
    process.stderr.write(
      `pdkit close: DESKTOP-${issue} is answered, which means the findings are out and nobody has confirmed them yet.\n` +
        `  --confirmed says the reporter or a maintainer did: that is a fact about them, not a verdict of ours.\n` +
        (state.productWork(record) === 'plan'
          ? `  If the answer implied product work instead, planning starts again: /pd:plan ${issue}\n`
          : `  If the answer implied product work instead, triage settles it first: /pd:triage ${issue}\n`),
    );
    return EXIT.ERROR;
  }

  // Warned about, and not refused. Closing is the last step, so there is no
  // later gate this could be caught at — which is an argument for blocking until
  // you notice the other half: a gate that is expensive to pass gets routed
  // around, and one standing between a finished issue and its terminal state
  // would be paid every time and earn its keep almost never. What actually keeps
  // the promise is that the journal is append-only, so the entry outlives the
  // state this transition is about to write.
  for (const entry of facts.deferred) {
    const from = [entry.raisedBy, entry.pr ? `#${entry.pr}` : ''].filter(Boolean).join(', ');
    process.stdout.write(
      `  ! ${entry.id} is still open, and closing does not settle it:\n` +
        `      ${entry.what}${from ? ` — ${from}` : ''}\n` +
        (entry.url ? `      ${entry.url}\n` : '') +
        `      \`pdkit defer resolve ${entry.id} --issue ${issue} --follow-up <n>\` when you open one.\n`,
    );
  }

  const moved = byAnswer
    ? await state.transition(issue, 'resolved', {
        reason: typeof flags.confirmed === 'string' ? flags.confirmed : 'the published answer settled it; no diff of ours did',
        home,
      })
    : await state.transition(issue, 'merged', {
        reason: afterPart
          ? `the issue ended after its parts landed (${(record.requirements.landed ?? []).join(', ') || 'no R-ID recorded'})`
          : `${summary.merged.length} pull request(s) merged`,
        home,
      });
  if (!moved.ok) {
    process.stderr.write(`pdkit close: ${moved.error}\n`);
    return EXIT.ERROR;
  }

  // Each tree by the path git listed it at, never by its folder name. Removed
  // by its name in the worktrees root, a tree outside the root that shared its
  // name with one inside had that one removed under its own line, the issue's
  // or another issue's alike. What `remove` does with a tree outside the root
  // is in its answer: kept, and why.
  for (const { path: tree } of trees) {
    const removed = await worktree.remove({
      repoRoot: repo.root,
      path: tree,
      issue,
      config,
      home,
      // The same record `close` has just reported one merged pull request from,
      // read for the tree at this path. Without it this refuses every
      // squash-merged branch, which upstream is all of them.
      landed: await treeHasLanded(repo.root, tree, issue, home),
      // The repro tree goes whatever it holds: the loop, its harness and the
      // tagged instrumentation are throwaway by design, and git refuses a
      // tree with changes in it without --force.
      force: Boolean(flags.force) || basename(tree) === worktree.reproName(issue),
    });

    // Five outcomes and they are not two. `kept` is only true of a tree git
    // still has registered — saying it about one git has already unregistered
    // sends the person to look at a directory nothing will ever offer them
    // again, which is what happened once.
    //
    // Nor is `removed` true of every answer that is not an error: where no
    // tree is registered at the path any more, nothing was removed. It went
    // after it was listed. Said as `pdkit worktree remove` says it.
    if (removed.ok && !removed.removed) {
      process.stdout.write(`  not removed: ${tree} — no tree is registered there\n`);
    } else if (removed.ok && removed.leftover) {
      process.stdout.write(`  removed ${tree} — git left files behind; deleted\n`);
    } else if (removed.ok) {
      process.stdout.write(`  removed ${tree}\n`);
    } else if (removed.unregistered) {
      process.stdout.write(
        `  unregistered but still on disk: ${tree}\n` +
          `      ${removed.error}\n` +
          `      git no longer tracks it, so nothing here will offer it again: \`rm -rf ${tree}\` once you have looked\n`,
      );
    } else {
      process.stdout.write(`  kept ${tree} — ${removed.error}\n`);
    }
  }

  process.stdout.write(`DESKTOP-${issue} is ${byAnswer ? 'resolved — settled by the answer, not by a diff' : 'merged'}\n`);
  return EXIT.OK;
}

/**
 * A part of the issue landed, and the issue goes on: every pull request of
 * this part merged, its record goes to the archive, and the issue moves to
 * part-merged, from which the next part starts at triage. The trees stay: the
 * next part is worked in the same one.
 *
 * @param {{issue: number, record: import('../state.js').Record_, summary: Awaited<ReturnType<typeof pr.rollup>>, home: string}} input
 * @returns {Promise<number>}
 */
async function closePart(input) {
  const { issue, record, summary, home } = input;

  // The same rollup --finish reads, for the same reason: a part is landed only
  // when every pull request of it is, and one still open would be stranded by
  // an archive that forgets it.
  if (summary.total === 0 || !summary.allMerged) {
    process.stderr.write(
      `pdkit close: this part of DESKTOP-${issue} has not landed — ` +
        `${[...summary.open, ...summary.closed].map((entry) => `#${entry}`).join(', ') || 'no pull request was ever opened'}\n`,
    );
    return EXIT.ERROR;
  }

  const reason = `${summary.merged.map((number) => `#${number}`).join(', ')} merged; the issue stays open for its next part`;
  const checked = await state.checkTransition(issue, 'part-merged', { landed: true, reason, home });
  if (!checked.ok) {
    process.stderr.write(`pdkit close: ${checked.error}\n`);
    return EXIT.ERROR;
  }

  const archived = await part.archive({ issue, home });
  const moved = await state.transition(issue, 'part-merged', {
    landed: true,
    reason: `${reason}${archived.archived ? `; record archived to ${archived.archived}` : ''}`,
    home,
  });
  if (!moved.ok) {
    process.stderr.write(`pdkit close: ${moved.error}\n`);
    return EXIT.ERROR;
  }

  if (archived.archived) process.stdout.write(`  archived: ${archived.moved.join(', ')} -> ${archived.archived}\n`);
  for (const key of archived.tokens) process.stdout.write(`  revoked: ${key}\n`);
  process.stdout.write(
    `DESKTOP-${issue} is part-merged — ${record.requirements.ids.join(', ') || 'no R-ID'} landed; the trees stay\n` +
      `  next: /pd:triage ${issue} for the next part; /pd:close ${issue} once upstream closed the issue\n`,
  );
  return EXIT.OK;
}
