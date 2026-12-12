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

// `pdkit publish`: earn preflight-green, open the token, push, open the pull
// request — /pd:pr step 9 as one command.
//
// The handler only. Argument parsing and dispatch stay in lib/cli.js, which
// registers this module in REGISTRY; what more than one handler needs is in
// ./support.js.

import { readFile } from 'node:fs/promises';

import { get, resolveHome } from '../config.js';
import * as gate from '../gate.js';
import * as git from '../git.js';
import * as lease from '../lease.js';
import * as pr from '../pr.js';
import * as preflightRecord from '../preflight/record.js';
import { currentBranch, revision } from '../repo.js';
import * as state from '../state.js';
import {
  bringInLines,
  commitLines,
  EXIT,
  FAILURE_TAIL_LINES,
  issueFlag,
  openPullRequest,
  oursLine,
  pullRequestBase,
  repoContext,
  stamp,
} from './support.js';

export const flags = ['issue', 'branch', 'title', 'body', 'slice', 'base', 'pr'];

/**
 * Publish a branch: earn preflight-green, open the token, push, open the pull
 * request. The four commands of `/pd:pr` step 9, in their order, as one.
 *
 * Nothing here asks anything, and nothing here is consent. Consent is steps 7
 * and 8 of `/pd:pr` — the body and the branch, read by a person, then their
 * yes — and it happens BEFORE this command is typed. What this removes is the model holding a sequence of
 * four commands in the right order: the journal had 152 push refusals against
 * 22 open pull requests, almost all of them that sequence run out of order.
 *
 * It wraps, it does not replace. `state`, `gate open`, `git push` and
 * `pr create` all still work alone, because someone standing in the middle of a
 * half-finished publication needs exactly one of them, not all four again.
 *
 * And it weakens nothing. preflight-green is reached by the same transition,
 * which reads what preflight wrote; the token is the same token, spent on the
 * push before the push runs — the hook's rule, because a push that failed after
 * reaching the remote is still a push — and on the pull request by
 * gh.createPullRequest, which checks it itself. There is deliberately no flag
 * to skip, force or extend any of it: one that seemed needed would be a finding
 * about the gate, not an option for this command. A branch that moved after a
 * push whose pull request never opened is refused by the fork as not a
 * fast-forward, every time: the refusal names the hand path the skills give
 * (handPath), and nothing here pushes it.
 *
 * With --pr, the branch already has an open pull request and this is
 * `/pd:pr-sync` step 9's push: the same earning and the same token, then a
 * force-push, because that is how a rebased or cascaded branch reaches its
 * pull request, and the issue goes back to pr-open. Somebody else may have
 * pushed to that branch — a maintainer with edits allowed, the author from
 * another clone — and a force-push drops whatever the branch does not hold.
 * So before anything moves, the head the fork holds is measured as
 * `pdkit pr diff` measures it (measurePush), and a push that would drop a
 * commit that is not ours is refused before the token. The push is then
 * leased on that head, by name: git refuses it if the branch moves in
 * between, whatever a fetch did to the remote-tracking ref, which is all a
 * bare --force-with-lease looks at.
 *
 * Either way the commit pushed is kept in prs.json as where the pull request
 * stands (keepPush): `pdkit next` compares each open pull request's branch
 * with it.
 *
 * @param {string[]} args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
export async function run(args, flags) {
  const issue = issueFlag(flags);
  const branch = typeof flags.branch === 'string' ? flags.branch : null;
  const updating = flags.pr !== undefined;
  const prNumber = updating ? Number.parseInt(String(flags.pr), 10) : null;
  const sliceIndex = flags.slice === undefined ? null : Number.parseInt(String(flags.slice), 10);

  const say = (text) => process.stdout.write(`${text}\n`);
  const refuse = (text) => {
    process.stderr.write(`pdkit publish: ${text}\n`);
    return EXIT.ERROR;
  };

  if (!Number.isInteger(issue) || !branch) {
    return refuse('--issue and --branch are required');
  }
  if (updating) {
    if (!Number.isInteger(prNumber)) return refuse('--pr takes the number of the open pull request this branch updates');
    if (flags.title !== undefined || flags.body !== undefined || flags.base !== undefined) {
      return refuse('--pr updates a pull request that is already open; --title, --body and --base are for opening one');
    }
  } else if (typeof flags.title !== 'string' || typeof flags.body !== 'string') {
    return refuse('--title and --body <file> are required to open a pull request (or --pr <k> to update an open one)');
  }

  const repo = await repoContext(flags);
  if (!repo.root) return refuse(repo.problems.join('; '));
  const config = repo.config;
  const home = resolveHome({ repoRoot: typeof flags.repo === 'string' ? flags.repo : undefined });
  const remote = String(get(config, 'repo.fork_remote') ?? 'origin');

  // Everything that can refuse without publishing anything refuses first.
  //
  // Opening, the base first. Before the push rather than before the pull
  // request, which is where `pr create` alone has to check: a base upstream
  // does not have is then a refusal with nothing public, instead of a pushed
  // branch with no PR. And before where the checkout stands, since it is read
  // from the graph and the record whatever is checked out: a slice not cut,
  // stacked on one closed without merging, has no branch to stand on, and was
  // refused for standing elsewhere rather than for the new cut it needs.
  let target = null;
  if (!updating) {
    const resolved = await pullRequestBase({ issue, branch, base: flags.base, config, home, repoRoot: repo.root });
    if (!resolved.ok) return refuse(resolved.error.trimEnd());
    target = resolved;
  }

  // The checkout has to be the branch: preflight-green is earned by the commit
  // that is checked out, and pushing another branch on the strength of it would
  // publish something no check ever saw.
  const standing = await currentBranch({ cwd: repo.root });
  if (standing !== branch) {
    return refuse(
      `the checkout is on ${standing ?? 'a detached HEAD'}, not ${branch}. preflight-green is earned by the commit ` +
        'checked out, so the branch being published has to be the one standing here',
    );
  }
  const head = await revision('HEAD', { cwd: repo.root });

  const body = updating ? null : await readFile(/** @type {string} */ (flags.body), 'utf8');

  /** What the push would drop, measured before anything moves; --pr only. */
  let measured = null;
  if (updating) {
    const book = await pr.read(issue, { home });
    const record = book?.prs.find((entry) => entry.number === prNumber) ?? null;
    if (!record) return refuse(`#${prNumber} is not registered under issue ${issue} (pdkit pr register)`);
    if (record.branch && record.branch !== branch) return refuse(`#${prNumber} is the pull request of ${record.branch}, not ${branch}`);

    const standing = await measurePush({ issue, number: /** @type {number} */ (prNumber), branch, remote, cwd: repo.root, config, home });
    if (!standing.ok) return refuse(standing.error);
    measured = standing.measured;
  }

  // 1. preflight-green, earned. The same transition `pdkit state --to` runs,
  // reading what preflight wrote for this commit on this branch.
  //
  // Already there is the case of a publish that stopped before its push, run
  // again. The state is not set a second time — it cannot be — and the evidence
  // is read again for the commit that is checked out now, with the same
  // function the transition uses. A HEAD that moved since is refused here.
  const before = await state.read(issue, { home });
  if (before.state === 'preflight-green') {
    const found = await preflightRecord.evidence(issue, { home, head, branch });
    if (!found.ok) {
      return refuse(
        `issue ${issue} is preflight-green, and preflight has not shown this commit ready:\n` +
          found.problems.map((problem) => `    ${problem}\n`).join('') +
          `  Run: pdkit preflight ${issue}${sliceIndex ? ` --slice ${sliceIndex}` : ''}, then again with --body-only --body <file>`,
      );
    }
    say(`issue ${issue}: preflight-green, and preflight's record still holds for ${String(head).slice(0, 9)}`);
  } else {
    const moved = await state.transition(issue, 'preflight-green', { slice: sliceIndex, head, branch, home });
    if (!moved.ok) {
      return refuse(
        `stopped before a token was issued or anything was pushed.\n${moved.error}\n` +
          '  What is missing is a preflight run. There is no other way to this state, and this command has none.',
      );
    }
    say(`issue ${issue}: ${moved.from} -> preflight-green`);
  }

  // 2. The token. One, for this branch, covering the push and — when opening —
  // the pull request, once each.
  const opened = await gate.open({ issue, branch, slice: sliceIndex ?? undefined, home });
  if (!opened.ok) return refuse(`no token was issued, nothing was pushed: ${opened.error}`);
  say(`push token for ${branch}, valid until ${opened.expiresAt}`);

  // 3. The push. Spent before it runs, as the hook spends it: this process
  // starts git itself, so the hook never sees the push and the token has to be
  // spent here or nowhere.
  const spent = await gate.close({ branch, kind: 'push' }, { home, use: 'push' });
  if (!spent.ok) return refuse(`nothing was pushed: ${spent.error}`);

  // What opens the pull request on its own, with the token's other half: said
  // by a refusal that stops before it.
  const create = updating
    ? null
    : `pdkit pr create --issue ${issue} --branch ${branch} --title ${JSON.stringify(flags.title)} --body ${flags.body}` +
      `${typeof flags.base === 'string' ? ` --base ${flags.base}` : ''}`;

  // --no-follow-tags, whatever the configuration says: push.followTags set
  // there sends the annotated tags the branch's commits reach — upstream's
  // releases, on a fork that lacks them — and the token is consent for the
  // branch alone. The hook refuses such a push typed by hand; this one it
  // never sees.
  const leased = measured ? lease.leaseFlag(branch, measured.head) : null;
  const pushArgs = ['push', '--no-follow-tags', ...(leased ? [leased] : []), remote, branch];
  try {
    await git.text(pushArgs, { cwd: repo.root, maxBuffer: 32 * 1024 * 1024 });
  } catch (error) {
    const stderr = String(error.stderr ?? error.message);
    const said = stderr.trimEnd().split('\n').slice(-FAILURE_TAIL_LINES);
    return refuse(
      `git ${pushArgs.join(' ')} failed:\n${said.map((line) => `  | ${line}`).join('\n')}\n` +
        `  The token's push is spent and the issue is still preflight-green${updating ? '' : '; no pull request was opened'}.\n` +
        (create && notFastForward(stderr)
          ? handPath({ issue, branch, remote, create })
          : '  Show the person what failed. Once the cause is fixed and they confirm again, run this same\n' +
            '  pdkit publish: it re-reads the preflight record and issues a fresh token.'),
    );
  }
  say(`pushed ${branch} to ${remote}${leased ? ` (${leased})` : ''}`);
  if (measured) say(`  ${leaseNote(measured, remote)}`);

  if (updating) {
    await keepPush({ issue, number: /** @type {number} */ (prNumber), head, home });
    const moved = await state.transition(issue, 'pr-open', { reason: `#${prNumber} updated from ${String(head).slice(0, 9)}`, home });
    if (!moved.ok) {
      process.stderr.write(`pdkit publish: pushed to #${prNumber}, but the issue could not move back to pr-open: ${moved.error}\n`);
      return EXIT.ERROR;
    }
    say(`issue ${issue}: preflight-green -> pr-open`);
    return EXIT.OK;
  }

  // 4. The pull request, on the other half of the same token.
  let outcome;
  try {
    outcome = await openPullRequest({ issue, branch, base: target.base, index: target.index, title: /** @type {string} */ (flags.title), body: /** @type {string} */ (body), config, home });
  } catch (error) {
    // The one state worse than either outcome: public branch, no pull request.
    // Said in full, because the next person to read it has to finish it.
    return refuse(
      `${branch} IS PUSHED to ${remote}, and the pull request was NOT opened: ${error.message}\n` +
        `  The token is half spent: the push is used, the pull request is not, until ${opened.expiresAt}.\n` +
        '  Do not push again. Once the cause is fixed, finish with:\n' +
        `    ${create}\n` +
        `  After ${opened.expiresAt} the remaining half has expired as well; open a new token first —\n` +
        `    pdkit gate open --issue ${issue} --branch ${branch}\n` +
        '  — which the issue, still preflight-green, allows.',
    );
  }

  if (outcome.result.number) await keepPush({ issue, number: outcome.result.number, head, home });
  if (outcome.unrecorded) {
    process.stderr.write(`pdkit publish: opened ${outcome.result.url} but could not record it: ${outcome.unrecorded}\n`);
  }
  say(outcome.result.url);
  return EXIT.OK;
}

/**
 * Keep the commit just pushed as where the pull request stands, until a
 * refresh reads it again: the refresh before a round read the head its push
 * replaces, and `pdkit next` would compare the branch with that.
 *
 * After the push, so a record that cannot follow does not fail the command —
 * the push has happened whatever prs.json says. It is said instead, with the
 * command that reads the same head from GitHub.
 *
 * @param {{issue: number, number: number, head: string|null, home: string}} input
 * @returns {Promise<void>}
 */
async function keepPush(input) {
  if (!input.head) return;
  try {
    await pr.recordPush({ issue: input.issue, number: input.number, head: input.head, home: input.home });
  } catch (error) {
    process.stderr.write(
      `pdkit publish: pushed ${input.head.slice(0, 9)} to #${input.number}, and prs.json could not keep it: ${error instanceof Error ? error.message : String(error)}\n` +
        `  pdkit pr refresh ${input.number} reads where #${input.number} stands from GitHub\n`,
    );
  }
}

/**
 * Whether git refused a push because what the remote holds for the branch is
 * not in the history of what was pushed: `[rejected] … (non-fast-forward)`, or
 * `(fetch first)` when this clone lacks that commit. git's own status line,
 * which it does not translate.
 *
 * @param {string} stderr
 * @returns {boolean}
 */
const notFastForward = (stderr) => /\[rejected\][^\n]*\((?:non-fast-forward|fetch first)\)/.test(stderr);

/**
 * The way on once git refused the push that opens a pull request as not a
 * fast-forward. This command pushes without a lease there, so it is refused
 * the same every time, and the refusal said to run it again. When what the
 * fork holds is an earlier push of this branch whose pull request never
 * opened — a publish that stopped after its push, its branch moved since, as
 * /pd:resume moves a slice past a merge — the skills replace it by hand
 * (skills/pr/stopped.md): a token, a push leased on the commit that push
 * sent, which the gate lets through with the token, and the pull request.
 * Text alone: no second way to push lives here. The commit is measured, never
 * guessed — git's record of this clone's push of the branch, and what the
 * fork holds — and a wrong one makes the lease refuse, which keeps the fork
 * as it was.
 *
 * @param {{issue: number, branch: string, remote: string, create: string}} input  create: the `pdkit pr create` that opens the pull request
 * @returns {string}
 */
function handPath({ issue, branch, remote, create }) {
  return [
    `  ${remote} holds a commit of ${branch} that this branch does not build on, and this command pushes without a`,
    '  lease where it opens a pull request, so running it again is refused the same. When that commit is an',
    '  earlier push of this branch whose pull request never opened — a publish that stopped after its push, the',
    '  branch moved since, as /pd:resume moves one past a merge — show the person what is pushed, and on their',
    '  yes again replace it by hand, the push leased on that commit:',
    `    pdkit gate open --issue ${issue} --branch ${branch}`,
    `    git push --force-with-lease=refs/heads/${branch}:<commit> ${remote} ${branch}`,
    `    ${create}`,
    '  <commit> is the whole id of the commit that push sent: the latest line that reads "update by push" in',
    `    git reflog show --format='%H %gs' refs/remotes/${remote}/${branch}`,
    '  and the commit that',
    `    git ls-remote ${remote} refs/heads/${branch}`,
    `  says ${remote} holds. Two different commits, or either missing: stop, and show the person both.`,
  ].join('\n');
}

/** What a refusal before the token leaves as it was: everything. */
const UNCHANGED = 'Nothing was pushed, no token was issued, and the issue has not moved.';

/**
 * What a push of the checkout would drop from the pull request, measured
 * before anything moves: no state, no token.
 *
 * pr.pending, the measurement `pdkit pr diff` shows, taken from the head the
 * fork holds now — the ref the lease is checked against — rather than from
 * GitHub's account of it, which may trail a push by a moment. A push that
 * would drop a commit that is not ours (lease.foreign) is refused, with the
 * commits and the ways to bring them in.
 *
 * @param {{issue: number, number: number, branch: string, remote: string, cwd: string, config: object, home: string}} input
 * @returns {Promise<{ok: true, measured: Extract<Awaited<ReturnType<typeof pr.pending>>, {ok: true}>} | {ok: false, error: string}>}
 */
async function measurePush(input) {
  const { number, branch, remote } = input;
  const found = await lease.remoteHead({ cwd: input.cwd, remote, branch });
  if (!found.ok) return { ok: false, error: `could not read where ${branch} stands on ${remote}, so nothing was measured. ${UNCHANGED}\n  ${found.error}` };
  if (!found.head) return { ok: false, error: `${branch} is not on ${remote}, so #${number} has no branch there for this push to update. ${UNCHANGED}` };

  const measured = await pr.pending({ issue: input.issue, number, cwd: input.cwd, config: input.config, home: input.home, head: found.head, stat: true });
  if (!measured.ok) return { ok: false, error: `nothing was measured: ${measured.error}\n  ${UNCHANGED}` };

  const foreign = lease.foreign(measured);
  if (foreign.length === 0) return { ok: true, measured };
  return { ok: false, error: refusalOf({ number, branch, remote, measured, foreign }) };
}

/**
 * The refusal of a push that would drop commits that are not ours: what they
 * are, against what they were measured, and how to bring them in.
 *
 * @param {{number: number, branch: string, remote: string, measured: any, foreign: import('../lease.js').Dropped[]}} input
 * @returns {string}
 */
function refusalOf({ number, branch, remote, measured, foreign }) {
  const count = foreign.length;
  const these = count === 1 ? 'this one' : `these ${count}`;

  const opening = !measured.ours
    ? `nothing on record says which commits of #${number} are ours — no push by pdkit publish and no pdkit pr refresh — and the push would drop ${these}. ${UNCHANGED}`
    : !measured.known
      ? `the commit on record for #${number}, ${measured.ours.head.slice(0, 11)}, is not in this clone, so which of its commits are ours cannot be told, ` +
        `and the push would drop ${these}. ${UNCHANGED}`
      : `#${number} has ${count === 1 ? '1 commit' : `${count} commits`} pushed since the ${measured.ours.source === 'pushed' ? 'last push' : 'head pdkit pr refresh read'} ` +
        `that ${branch} does not have, and the push would drop ${count === 1 ? 'it' : 'them'}. ${UNCHANGED}`;

  const lines = [
    opening,
    `  ${`on ${remote}`.padEnd(9)} : ${measured.head.slice(0, 11)}`,
    oursLine(measured, count),
    `  ${measured.known ? 'pushed since, and not in the local branch' : 'not in the local branch, and nothing on record tells whose'}:`,
    ...commitLines(foreign),
  ];
  if (!measured.ours) {
    lines.push(
      `  pdkit pr refresh ${number} records the head as it stands, to stand in for ours; pdkit pr diff ${number} then lists what the push drops, ` +
        "with each one's author. A commit that is not the person's is brought in first.",
    );
  }
  lines.push(
    ...bringInLines({ remote, branch, head: measured.head, buildsOnOurs: measured.buildsOnOurs, commits: foreign }),
    `  The commit changes, so preflight runs again on it, both passes, before pdkit pr diff ${number} and this same pdkit publish.`,
  );
  return lines.join('\n');
}

/**
 * What the push was leased on, and why that commit, for the line after it.
 *
 * @param {any} measured   what measurePush measured
 * @param {string} remote
 * @returns {string}
 */
function leaseNote(measured, remote) {
  const on = `leased on ${measured.head.slice(0, 11)}`;
  const { ours } = measured;
  if (!ours || !measured.known) {
    return measured.dropped.length === 0
      ? `${on}, the head on ${remote}: the branch holds it, so the push drops nothing`
      : `${on}, the head on ${remote}: nothing on record says which commits are ours, and the branch has every one the push drops as the same patch`;
  }
  if (ours.source === 'read') {
    return `${on}, the head on ${remote}; no push by pdkit publish is on record, so it was measured from the head pdkit pr refresh read ${stamp(ours.at)}`;
  }
  if (ours.head === measured.head) return `${on}, the commit last pushed`;
  const since = measured.since ?? 0;
  if (since === 0) return `${on}, the head on ${remote}, which holds nothing pushed since the last push`;
  return `${on}, the head on ${remote}: ${since === 1 ? '1 commit was' : `${since} commits were`} pushed since the last push, and the branch has ${since === 1 ? 'it' : 'every one'}`;
}
