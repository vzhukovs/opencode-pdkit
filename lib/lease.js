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

// What a push to an open pull request would take off it, which of that is not
// ours to take, and the lease that holds the push to what was measured.
//
// A pull request's branch is not ours alone: a maintainer may push to it when
// the author allows edits, and so may the author from another clone. A push
// replaces the branch, so it drops every commit of the head the local branch
// does not hold. Some of those are ours — the commits a rebase or an amend
// replaced, and replacing them is the point of the push — and the rest are
// somebody else's work. git records who wrote a commit, not who pushed it, so
// which is which is measured from the commit pdkit last pushed, which the
// caller reads from prs.json through lib/pr.js.
//
// The lease is the other half. git's bare --force-with-lease leases on the
// remote-tracking ref, and any fetch moves that ref to whatever the remote
// holds — `pdkit pr diff` fetches the branch when it lacks the head — so the
// lease held exactly when it should not have, and the push dropped the
// commits somebody else had pushed without a word. The explicit form names
// the commit the remote must still hold, and git refuses the push otherwise.
//
// Facts, and one rule over them, foreign(): which commits a push may not
// drop. Refusing is the command's.

import * as git from './git.js';

/**
 * One commit a push would take off the pull request.
 *
 * @typedef {object} Dropped
 * @property {string} sha
 * @property {string} subject
 * @property {string} author        the author's name, as the commit records it
 * @property {string} email
 * @property {boolean} merge
 * @property {boolean|null} ours    in the history of the commit on record; null when there is none, or this clone does not have it
 * @property {boolean} equivalent   the local branch has a commit with the same patch: git's own test of a commit already applied, the one `git cherry` and `git rebase` make. Never a merge, which has no patch of its own
 */

/** A whole commit id: SHA-1, or SHA-256 in a repository that uses it. */
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Fields of one commit, NUL between them and a record separator after: a
 * subject or a name can hold anything else.
 */
const FORMAT = '%H%x00%P%x00%an%x00%ae%x00%s%x1e';

/**
 * What a push of `local` would take off a pull request whose head is `head`,
 * and whose each commit is.
 *
 * Dropped is every commit of the head that the local branch does not hold
 * and the base does not either: upstream's commits on the head — merged in by
 * GitHub's "Update branch", say — are upstream's, and stay upstream whatever
 * the pull request carries. Oldest first, the order they were made in.
 *
 * `ours` is the commit the push is measured from. A commit in its history is
 * ours; one after it was pushed since, by somebody else as far as this can
 * tell. With none, or one this clone does not have, nothing is ours, and
 * `known` says so.
 *
 * The head, the local branch and `ours` are taken as commits this clone has:
 * fetching the head is the caller's, since only the caller knows the remote.
 *
 * @param {{cwd: string, head: string, local: string, ours: string|null, base: string|null, maxBuffer?: number}} input
 * @returns {Promise<{ok: true, known: boolean, buildsOnOurs: boolean|null, since: number|null, dropped: Dropped[]} | {ok: false, error: string}>}
 *   buildsOnOurs: the local branch has `ours` in its history, so only its own new commits sit on top of it;
 *   since: how many commits the head has that `ours` and the base do not
 */
export async function measure(input) {
  const options = { cwd: input.cwd, ...(input.maxBuffer === undefined ? {} : { maxBuffer: input.maxBuffer }) };
  const commit = async (ref) => (ref ? git.trimmedOrNull(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], options) : null);

  const ours = await commit(input.ours);
  const base = await commit(input.base);
  const beside = base ? [`^${base}`] : [];

  try {
    const dropped = parse(await git.text(['log', '--topo-order', '--reverse', `--format=${FORMAT}`, input.head, `^${input.local}`, ...beside], options));

    // Ours is what the commit on record has in its history; the rest of what
    // is dropped came after it.
    const after = ours ? new Set(lines(await git.text(['rev-list', input.head, `^${input.local}`, `^${ours}`, ...beside], options))) : null;

    // The same patch on the local branch, as git's cherry-pick test finds it.
    // The commit on record stays out of the walk's limits: a maintainer who
    // rebased our commit onto a newer base pushed one whose equivalent is
    // that very commit, and the walk has to see it.
    const equivalent = dropped.some((entry) => !entry.merge)
      ? new Set(
          lines(await git.text(['log', '--cherry-mark', '--right-only', '--no-merges', '--format=%m%H', `${input.local}...${input.head}`, ...beside], options))
            .filter((line) => line.startsWith('='))
            .map((line) => line.slice(1)),
        )
      : new Set();

    return {
      ok: true,
      known: ours !== null,
      buildsOnOurs: ours ? await git.succeeds(['merge-base', '--is-ancestor', ours, input.local], options) : null,
      since: ours ? Number.parseInt(await git.text(['rev-list', '--count', input.head, `^${ours}`, ...beside], options), 10) : null,
      dropped: dropped.map((entry) => ({
        ...entry,
        ours: after ? !after.has(entry.sha) : null,
        equivalent: !entry.merge && equivalent.has(entry.sha),
      })),
    };
  } catch (error) {
    return { ok: false, error: `could not tell what a push of ${input.local.slice(0, 11)} would drop from ${input.head.slice(0, 11)}: ${String(error?.stderr || error?.message || error).trim()}` };
  }
}

/**
 * The commits a push may not drop: not ours — pushed since the commit on
 * record, or any at all when nothing on record tells — and not on the local
 * branch as the same patch either.
 *
 * Empty when nothing is dropped, whatever is known: a branch that holds the
 * head takes nothing off the pull request.
 *
 * @param {{dropped: Dropped[]}} measured
 * @returns {Dropped[]}
 */
export function foreign(measured) {
  return measured.dropped.filter((entry) => entry.ours !== true && !entry.equivalent);
}

/**
 * The lease for a push to `branch`: the remote ref has to hold `head` still,
 * or git refuses the push.
 *
 * `--force-with-lease=<refname>:<expect>`, which git-push(1) gives as the one
 * form whose expectation is stated rather than read from the remote-tracking
 * ref. The ref is named in full, the one the push updates, so nothing rests
 * on how git expands a short name; the commit whole, so nothing rests on how
 * it expands a short one either.
 *
 * @param {string} branch
 * @param {string} head
 * @returns {string}
 */
export function leaseFlag(branch, head) {
  if (!COMMIT_ID.test(String(head ?? ''))) throw new Error(`a lease names a whole commit id, and ${JSON.stringify(head)} is not one`);
  return `--force-with-lease=refs/heads/${branch}:${head}`;
}

/**
 * The commit a remote holds for a branch, read from the remote itself: what
 * the lease is checked against, and not the remote-tracking ref, which is
 * only as fresh as the last fetch.
 *
 * @param {{cwd: string, remote: string, branch: string}} input
 * @returns {Promise<{ok: true, head: string|null} | {ok: false, error: string}>}  head null: the remote has no such branch
 */
export async function remoteHead(input) {
  const ref = `refs/heads/${input.branch}`;
  const result = await git.trimmedResult(['ls-remote', input.remote, ref], { cwd: input.cwd });
  if (!result.ok) return { ok: false, error: result.stderr || `git ls-remote ${input.remote} ${ref} failed` };

  // ls-remote matches a pattern against the end of each name; only the ref
  // itself is the branch.
  const found = result.stdout
    .split('\n')
    .map((line) => line.split('\t'))
    .find(([, name]) => name === ref);
  return { ok: true, head: found?.[0] ?? null };
}

/**
 * @param {string} output
 * @returns {string[]}
 */
function lines(output) {
  return output.split('\n').map((line) => line.trim()).filter(Boolean);
}

/**
 * @param {string} output  `git log --format=FORMAT`
 * @returns {Array<Omit<Dropped, 'ours'|'equivalent'>>}
 */
function parse(output) {
  return output
    .split('\x1e')
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record.trim() !== '')
    .map((record) => {
      const [sha, parents = '', author = '', email = '', subject = ''] = record.split('\x00');
      return { sha, subject, author, email, merge: parents.split(' ').filter(Boolean).length > 1 };
    });
}
