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


// Tests for lib/self-review.js and the `self-review` preflight check.
//
// The question every test here asks: can a review of something other than
// what is being published, a review that is not upstream's skill, or a review
// that left something open let the push through? The record ties upstream's
// verdict to a commit and a body; the check refuses on any mismatch and on
// anything still open.
//
// And the second one: does the loop end? Open is what upstream's verdict table
// rejects a pull request for, so a review that leaves only nits and questions
// is done, and a review that keeps finding something stops after a set number
// of commits until a person says why another one will differ.

import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { parse } from '../lib/agent-review.js';
import { append as appendJournal, read as readJournal } from '../lib/journal.js';
import { run as check } from '../lib/preflight/checks/self-review.js';
import * as selfReview from '../lib/self-review.js';
import { skillReport, skillReview } from './helpers/audit-review.js';

const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');
const exec = promisify(execFile);

const ISSUE = 7001;
const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const THIRD = 'c'.repeat(40);
const FOURTH = 'd'.repeat(40);
const BODY = '### What does this PR do?\n\nFixes the thing.\n';
const SKILL = { ref: 'upstream/main', tree: 'f'.repeat(40), commit: '1'.repeat(40) };
/** What maintainer-rules says of a commit no rule a grep sees is broken in. */
const GREEN = { status: 'pass', summary: 'none of the greppable maintainer rules hit' };

/** One open blocker, as the comment format writes it. */
const BLOCKER = '`a.spec.ts:12` — issue: vi.spyOn on the class under test';

let home;

beforeEach(async () => {
  if (home) await rm(home, { recursive: true, force: true });
  home = await mkdtemp(join(tmpdir(), 'pdkit-self-review-'));
});

after(async () => {
  await rm(home, { recursive: true, force: true });
});

/** The context the check reads, with the commit and body under check. */
const context = (overrides = {}) => ({ issue: ISSUE, slice: undefined, headSha: SHA, prBody: BODY, home, ...overrides });

/**
 * Record a review of the single pull request. `review` is what the review
 * says, in the helper's words; the rest overrides the record's input.
 */
const record = ({ review = {}, ...overrides } = {}) =>
  selfReview.record({ issue: ISSUE, sha: SHA, body: BODY, report: skillReport(review), skill: SKILL, home, ...overrides });

describe('the record', () => {
  test('keeps the verdict, the counts, the findings, the version of the skill and the review itself', async () => {
    const result = await record({ review: { findings: [BLOCKER, '`a.ts:3` — nit: a name (pre-existing)', 'question: why amd64? (outside the rule set)'] } });
    assert.equal(result.ok, true, result.error);

    const entry = selfReview.entryFor(await selfReview.read(ISSUE, { home }), undefined);
    assert.equal(entry.verdict, 'rejected');
    assert.equal(entry.reviewer, 'review-podman-desktop');
    assert.deepEqual(entry.skill, SKILL);
    assert.deepEqual(entry.counts, { blockers: 1, nits: 1, questions: 1, filesReviewed: 1, filesTotal: 1 });
    assert.deepEqual(
      entry.findings.map((finding) => [finding.label, finding.path, finding.line, finding.preExisting, finding.outside]),
      [
        ['issue', 'a.spec.ts', 12, false, false],
        ['nit', 'a.ts', 3, true, false],
        ['question', null, null, false, true],
      ],
    );
    assert.match(entry.report, /^## Review: ❌ Rejected/);
  });

  test('refuses a body nobody could have read, and a sha that is not one', async () => {
    assert.equal((await record({ body: '  ' })).ok, false);
    assert.equal((await record({ sha: 'HEAD' })).ok, false);
  });

  // Read without the strict reading, as a review handed straight to the
  // record would be: the record holds the same line the command does.
  const unchecked = (options) => parse(skillReview(options)).report;

  test('refuses a review that disagrees with itself: a blocker uncounted, or a blocker under an accepting verdict', async () => {
    const uncounted = await record({ report: unchecked({ findings: [BLOCKER], counts: { blockers: 0, nits: 0, questions: 0 }, verdict: '❌ Rejected — 0' }) });
    assert.equal(uncounted.ok, false);
    assert.match(uncounted.error, /counts 0 blockers and lists 1 `issue:` finding/);

    const accepting = await record({ report: unchecked({ findings: [BLOCKER], verdict: '✅ Accepted — nothing to report' }) });
    assert.equal(accepting.ok, false);
    assert.match(accepting.error, /its verdict is "✅ Accepted — nothing to report", where a blocker rejects/);
  });

  test('refuses the interactive format, which carries no counts to hold the findings to', async () => {
    const interactive = parse('agent review:\n\n> **Verdict:** Approve\n>\n> Nothing to report.\n');
    assert.equal(interactive.ok, true);
    const result = await selfReview.record({ issue: ISSUE, sha: SHA, body: BODY, report: interactive.report, home });
    assert.equal(result.ok, false);
    assert.match(result.error, /comment format/);
  });

  test('keeps one entry per pull request, the latest one', async () => {
    await record({ review: { findings: [BLOCKER] } });
    await record({ sha: OTHER });
    await record({ slice: 2, review: { findings: ['nit: sliced'] } });

    const stored = await selfReview.read(ISSUE, { home });
    assert.equal(selfReview.entryFor(stored, undefined).sha, OTHER);
    assert.equal(selfReview.entryFor(stored, undefined).findings.length, 0);
    assert.equal(selfReview.entryFor(stored, 2).findings[0].text, 'sliced');

    const raw = JSON.parse(await readFile(join(home, 'issues', String(ISSUE), 'self-review.json'), 'utf8'));
    assert.deepEqual(Object.keys(raw.entries).sort(), ['single', 'slice-2']);
  });

  test('what stays open: every issue, what upstream rejects for — not a nit, not a question', async () => {
    const result = await record({
      review: {
        findings: ['`a.ts:1` — issue: blocks', '`b.ts:2` — issue: blocks even when old (pre-existing)', '`a.ts:3` — nit: new code', 'question: why?'],
      },
    });

    assert.equal(result.ok, true);
    assert.deepEqual(
      result.unresolved.map((finding) => finding.text),
      ['blocks', 'blocks even when old (pre-existing)'],
    );
  });

  test('a Rejected verdict with no blocker listed stands as one open finding, saying so', async () => {
    const result = await record({ review: { verdict: '❌ Rejected — CI is red', counts: { blockers: 0, nits: 0, questions: 0 }, scope: 'matches' } });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.unresolved.length, 1);
    assert.match(result.unresolved[0].text, /the verdict is ❌ Rejected — CI is red with no blocker listed; its scope check says: matches/);
  });

  test('the body digest ignores what GitHub does to line endings and trailing space', () => {
    assert.equal(selfReview.bodyDigest('a\r\nb\n\n'), selfReview.bodyDigest('a\nb'));
    assert.notEqual(selfReview.bodyDigest('a\nb'), selfReview.bodyDigest('a\nc'));
  });

  // Whether a nit's line is one the change wrote is read from git by the
  // command and kept on the nit, so that a round of fixes run later, from
  // another phase, reads which nits it takes from the record.
  test('keeps on each nit whether the change wrote its line, and says which nits a round of fixes takes', async () => {
    const findings = [BLOCKER, '`a.ts:3` — nit: ours, under a rule', '`a.ts:4` — nit: ours, beside the rules (outside the rule set)', '`b.ts:1` — nit: not ours', '`c.ts:2` — nit: old (pre-existing)', 'question: why?'];
    const result = await record({ review: { findings }, written: [null, true, true, false, true, null] });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.previous, null, 'nothing was replaced');

    const entry = selfReview.entryFor(await selfReview.read(ISSUE, { home }), undefined);
    assert.deepEqual(
      entry.findings.map((finding) => finding.written),
      [undefined, true, true, false, true, undefined],
      'kept on the nits only',
    );
    assert.deepEqual(
      entry.findings.filter(selfReview.ownRuleNit).map((finding) => finding.text),
      ['ours, under a rule'],
    );

    const unknown = await record({ sha: OTHER, review: { findings: ['`a.ts:3` — nit: told nothing'] } });
    assert.equal(unknown.previous, SHA, 'the commit the replaced entry read');
    assert.equal(selfReview.entryFor(await selfReview.read(ISSUE, { home }), undefined).findings[0].written, null, 'not told is not known');
  });
});

describe('the self-review check', () => {
  test('waits for the body: the review reads it, so there is nothing to match before it exists', async () => {
    const result = await check(context({ prBody: null }));
    assert.equal(result.status, 'skip');
    assert.equal(result.waitingFor, 'body');
  });

  test('fails when no review was recorded, and names the review to run', async () => {
    const result = await check(context());
    assert.equal(result.status, 'fail');
    assert.equal(result.blocking, true);
    assert.match(result.summary, /no review by upstream's skill is recorded/);
    assert.match(result.remedy, /pd-upstream-review/);
  });

  test('fails on a review recorded before upstream\'s skill was the reviewer', async () => {
    const dir = join(home, 'issues', String(ISSUE));
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(dir, { recursive: true });
    const old = { sha: SHA, bodyDigest: selfReview.bodyDigest(BODY), axes: ['architecture', 'api-compat', 'tests', 'product'], findings: [], recordedAt: '2026-11-20T00:00:00.000Z' };
    await writeFile(join(dir, 'self-review.json'), `${JSON.stringify({ issue: ISSUE, entries: { single: old } })}\n`);

    const result = await check(context());
    assert.equal(result.status, 'fail');
    assert.match(result.summary, /predates pd-upstream-review/);
  });

  test('fails when the review read another commit', async () => {
    await record({ sha: OTHER });
    const result = await check(context());
    assert.equal(result.status, 'fail');
    assert.match(result.summary, /read bbbbbbbb, and the branch is at aaaaaaaa/);
  });

  test('fails when the body changed after the review', async () => {
    await record();
    const result = await check(context({ prBody: `${BODY}\nOne more line.\n` }));
    assert.equal(result.status, 'fail');
    assert.match(result.summary, /body changed/);
  });

  test('fails on an open finding, lists it, and sends code to /pd:exec', async () => {
    await record({ review: { findings: [BLOCKER] } });
    const result = await check(context());
    assert.equal(result.status, 'fail');
    assert.match(result.summary, /❌ Rejected — 1 blocker\(s\) on aaaaaaaa: 1 finding\(s\) open/);
    assert.match(result.output, /a\.spec\.ts:12 — issue: vi\.spyOn on the class under test/);
    assert.match(result.remedy, /goes back to \/pd:exec 7001, since \/pd:pr changes no code/);
  });

  test('reads the entry of the slice under check, not another one', async () => {
    await record({ slice: 1 });
    assert.equal((await check(context({ slice: 2 }))).status, 'fail');
    assert.equal((await check(context({ slice: 1 }))).status, 'pass');
  });

  test('passes a clean review of this commit and this body', async () => {
    await record({ review: { findings: ['`a.ts:1` — nit: old (pre-existing)'] } });
    const result = await check(context({ prBody: BODY.replace(/\n/g, '\r\n') }));
    assert.equal(result.status, 'pass');
    assert.match(result.summary, /no issue; 1 nit\(s\) left, 1 of them pre-existing/);
  });

  test('passes a review that left only nits and questions, and counts them rather than calling it clean', async () => {
    await record({ review: { findings: ['`a.spec.ts:9` — nit: test title reads awkwardly', '`a.ts:3` — nit: readonly array', 'question: intended?'] } });
    const result = await check(context());

    assert.equal(result.status, 'pass');
    assert.match(result.summary, /^✅ Accepted with nits — some nits on aaaaaaaa: no issue; 2 nit\(s\) left, 1 question\(s\), which the body may answer$/);
  });

  test('names nothing found only when nothing was', async () => {
    await record();
    const result = await check(context());
    assert.equal(result.status, 'pass');
    assert.equal(result.summary, '✅ Accepted — nothing to report on aaaaaaaa, nothing found');
  });
});

describe('rounds of the review', () => {
  /** A review of `sha` that left one issue open. */
  const open = (sha, overrides = {}) => record({ sha, review: { findings: [`\`a.ts:1\` — issue: missing test on ${sha.slice(0, 4)}`] }, ...overrides });

  test('counts the commits a review left something open on, and stops a review of the next one at three', async () => {
    assert.equal(selfReview.DEFAULT_ROUNDS, 3);
    await open(SHA);
    await open(OTHER);
    const third = await open(THIRD);

    assert.equal(third.ok, true);
    assert.equal(third.rounds.rounds, 3);
    assert.equal(third.rounds.blocked, true);

    const fourth = await open(FOURTH);
    assert.equal(fourth.ok, false);
    assert.match(fourth.error, /3 commits/);
    assert.match(fourth.error, /stop and ask/i);
    assert.match(fourth.error, /pdkit self-review continue --issue 7001 --reason "/);

    const stored = selfReview.entryFor(await selfReview.read(ISSUE, { home }), undefined);
    assert.equal(stored.sha, THIRD, 'a refused round writes nothing');
  });

  test('the same commit again is not another round: a new body is recorded at the limit', async () => {
    await open(SHA);
    await open(OTHER);
    await open(THIRD);

    const again = await record({ sha: THIRD, body: `${BODY}\nNotes: why it holds.\n`, review: { findings: ['question: intended?'] } });
    assert.equal(again.ok, true);
    assert.deepEqual(again.unresolved, []);
  });

  test('a review that leaves nothing open starts the count over', async () => {
    await open(SHA);
    await open(OTHER);
    await record({ sha: THIRD, review: { findings: ['nit: only a nit'] } });

    const status = await selfReview.rounds({ issue: ISSUE, home });
    assert.equal(status.rounds, 0);
    assert.equal(status.blocked, false);
    assert.equal((await open(FOURTH)).ok, true);
  });

  test('a person starts it over with a sentence, and only with one', async () => {
    await open(SHA);
    await open(OTHER);
    await open(THIRD);

    assert.equal((await selfReview.continueRounds({ issue: ISSUE, reason: '  ', home })).ok, false);
    assert.equal((await open(FOURTH)).ok, false);

    const allowed = await selfReview.continueRounds({ issue: ISSUE, reason: 'the two missing tests are the last of the issue', home });
    assert.equal(allowed.ok, true);
    assert.equal((await open(FOURTH)).ok, true);

    const entry = (await readJournal({ issue: ISSUE, event: selfReview.EVENTS.continued }, { home })).at(-1);
    assert.equal(entry.detail, 'the two missing tests are the last of the issue');
  });

  test('starting the issue over starts the count over', async () => {
    await open(SHA);
    await open(OTHER);
    await open(THIRD);
    await appendJournal({ issue: ISSUE, event: 'reset', detail: 'archived' }, { home });

    assert.equal((await open(FOURTH)).ok, true);
  });

  test('each pull request of the issue counts its own', async () => {
    await open(SHA, { slice: 1 });
    await open(OTHER, { slice: 1 });
    await open(THIRD, { slice: 1 });

    assert.equal((await open(FOURTH, { slice: 1 })).ok, false);
    assert.equal((await open(FOURTH, { slice: 2 })).ok, true);
    assert.equal((await open(FOURTH)).ok, true);
  });

  test('the limit is configured, and zero switches it off', async () => {
    const one = { review: { self_review_rounds: 1 } };
    await open(SHA, { config: one });
    assert.equal((await open(OTHER, { config: one })).ok, false);

    const off = { review: { self_review_rounds: 0 } };
    assert.equal((await open(OTHER, { config: off })).ok, true);
    assert.equal((await open(THIRD, { config: off })).ok, true);
    assert.equal(selfReview.roundLimit(off), 0);
    assert.equal(selfReview.roundLimit({}), 3);
  });

  test('a round starts where the review starts: three commits targeted and never recorded stop the fourth', async () => {
    const start = (sha) => selfReview.startRound({ issue: ISSUE, sha, grep: GREEN, home });

    assert.equal((await start(SHA)).ok, true);
    assert.equal((await start(OTHER)).ok, true);
    const third = await start(THIRD);
    assert.equal(third.ok, true);
    assert.equal(third.rounds.rounds, 3);
    assert.equal(third.rounds.blocked, true);

    const fourth = await start(FOURTH);
    assert.equal(fourth.ok, false);
    assert.match(fourth.error, /stop and ask/i);
    assert.equal((await open(FOURTH)).ok, false, 'nor can the fourth be recorded');

    const entries = await readJournal({ issue: ISSUE, event: selfReview.EVENTS.started }, { home });
    assert.deepEqual(
      entries.map((entry) => entry.detail),
      ['aaaaaaaa', 'bbbbbbbb', 'cccccccc'],
      'a refused start writes nothing',
    );
  });

  test('starting the same commit again is the same round, and its record closes it', async () => {
    const start = (sha) => selfReview.startRound({ issue: ISSUE, sha, grep: GREEN, home });
    await start(SHA);
    await start(SHA);
    await open(SHA);
    await start(OTHER);
    await start(THIRD);

    assert.equal((await selfReview.rounds({ issue: ISSUE, home })).rounds, 3);
    assert.equal((await start(THIRD)).ok, true, 'the commit at the limit can be read again');
    assert.equal((await start(FOURTH)).ok, false);
  });

  test('a clean record after started rounds starts the count over', async () => {
    const start = (sha) => selfReview.startRound({ issue: ISSUE, sha, grep: GREEN, home });
    await start(SHA);
    await start(OTHER);
    await start(THIRD);
    await record({ sha: THIRD, review: { findings: ['nit: left'] } });

    assert.equal((await selfReview.rounds({ issue: ISSUE, home })).rounds, 0);
    assert.equal((await start(FOURTH)).ok, true);
  });

  test('the check says to stop and ask once the limit is reached, not to review again', async () => {
    await open(OTHER);
    await open(THIRD);
    await open(SHA);

    const result = await check(context());
    assert.equal(result.status, 'fail');
    assert.match(result.remedy, /stop and ask/i);
    assert.match(result.remedy, /pdkit self-review continue --issue 7001 --reason "/);
  });

  test('below the limit the check says where each kind of finding is fixed', async () => {
    await open(SHA);

    const result = await check(context());
    assert.equal(result.status, 'fail');
    assert.match(result.remedy, /fixed in \/pd:pr, which writes them/);
    assert.doesNotMatch(result.remedy, /stop and ask/i);
  });
});

// On a slice two rounds once started without preflight, and the review spent
// one of them finding `vi.spyOn` and `afterEach`, which maintainer-rules
// refuses on a line of grep. A round now starts only on a commit that grep has
// read and found no rule with no exception broken in.
describe('the grep before a round', () => {
  const RED = { status: 'fail', summary: 'vi.spyOn ×1 (§2)' };

  test('a commit the grep fails starts no round, and nothing is written', async () => {
    const refused = await selfReview.startRound({ issue: ISSUE, sha: SHA, grep: RED, home });

    assert.equal(refused.ok, false);
    assert.equal(refused.refused, 'grep');
    assert.equal(
      refused.error,
      'maintainer-rules fails on aaaaaaaa: vi.spyOn ×1 (§2). What a grep sees is fixed before the review reads the code, so no round has started',
    );
    assert.deepEqual(await readJournal({ issue: ISSUE }, { home }), []);
  });

  test("a warning starts the round: rules with a condition of their own are the review's to judge", async () => {
    const started = await selfReview.startRound({ issue: ISSUE, sha: SHA, grep: { status: 'warn', summary: 'to judge: vi.hoisted ×1 (§2)' }, home });

    assert.equal(started.ok, true);
    assert.equal(started.rounds.rounds, 1);
  });

  test('a round the grep has not read is refused, for the whole branch as well', async () => {
    for (const whole of [false, true]) {
      const refused = await selfReview.startRound({ issue: ISSUE, whole, sha: SHA, home });
      assert.equal(refused.ok, false);
      assert.equal(refused.refused, 'grep');
      assert.match(refused.error, /^maintainer-rules has not run on aaaaaaaa, and a round starts only on a commit the grep has read$/);
    }
    assert.deepEqual(await readJournal({ issue: ISSUE }, { home }), []);
  });

  test('at the limit the limit is what it says, before anything about the grep', async () => {
    for (const sha of [SHA, OTHER, THIRD]) await selfReview.startRound({ issue: ISSUE, sha, grep: GREEN, home });

    const refused = await selfReview.startRound({ issue: ISSUE, sha: FOURTH, grep: RED, home });
    assert.equal(refused.refused, 'limit');
    assert.match(refused.error, /Stop and ask the person/);
  });
});

describe('pdkit self-review, end to end', () => {
  /**
   * @param {...string} args
   * @returns {Promise<{code: number, stdout: string, stderr: string}>}
   */
  async function pdkit(...args) {
    try {
      const { stdout, stderr } = await exec(process.execPath, [BIN, 'self-review', ...args], {
        cwd: home,
        env: { ...process.env, PDKIT_HOME: home },
        encoding: 'utf8',
      });
      return { code: 0, stdout, stderr };
    } catch (error) {
      return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
    }
  }

  const open = (sha) => record({ sha, review: { findings: ['`a.ts:1` — issue: missing test', 'nit: title'] } });

  test('show gives the verdict, each finding and its state, and that the next round waits', async () => {
    await open(SHA);
    await open(OTHER);
    await open(THIRD);

    const shown = await pdkit('show', '--issue', String(ISSUE));
    assert.equal(shown.code, 0);
    assert.match(shown.stdout, /by review-podman-desktop, tree ffffffffffff: ❌ Rejected — 1 blocker\(s\) — 2 finding\(s\), 1 open/);
    assert.match(shown.stdout, /\[open\] a\.ts:1 — issue: missing test/);
    assert.match(shown.stdout, /\[not blocking\] nit: title/);
    assert.match(shown.stdout, /rounds since the last clean review: 3 of 3 — a review of another commit waits for a person/);
  });

  test('continue takes a sentence, writes it to the journal and starts the count over', async () => {
    await open(SHA);
    await open(OTHER);
    await open(THIRD);

    const bare = await pdkit('continue', '--issue', String(ISSUE));
    assert.equal(bare.code, 1);
    assert.match(bare.stderr, /--reason "<what is different this time>" is required/);

    const said = await pdkit('continue', '--issue', String(ISSUE), '--reason', 'one test left, and it is the last');
    assert.equal(said.code, 0);
    assert.match(said.stdout, /may run again; the count of rounds starts over/);

    const status = await selfReview.rounds({ issue: ISSUE, home });
    assert.equal(status.rounds, 0);
    assert.equal(status.blocked, false);
  });

  test('--whole and --slice are one or the other, and --whole takes no value', async () => {
    const both = await pdkit('show', '--issue', String(ISSUE), '--whole', '--slice', '2');
    assert.equal(both.code, 1);
    assert.match(both.stderr, /one or the other/);
  });
});

// The review of the whole branch: upstream's skill reads it at the end of
// /pd:exec, and again in /pd:audit, before it is cut into pull requests. There
// is no body yet, so none is asked for, and its rounds are its own — a review
// of the branch never counts against a pull request's limit, and a pull
// request's rounds never stop the branch's.
describe('the review of the whole branch', () => {
  const reviewed = ({ review = {}, ...overrides } = {}) =>
    selfReview.record({ issue: ISSUE, whole: true, sha: SHA, report: skillReport(review), home, ...overrides });

  test('is recorded with no body, under its own key', async () => {
    const result = await reviewed({ review: { findings: ['`a.svelte:4` — issue: logic in the component'] } });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.unresolved.length, 1);

    const stored = await selfReview.read(ISSUE, { home });
    const entry = selfReview.entryFor(stored, undefined, true);
    assert.equal(entry.sha, SHA);
    assert.equal(entry.bodyDigest, null);
    assert.equal(selfReview.entryFor(stored, undefined), null, 'the branch is not the single pull request');

    const raw = JSON.parse(await readFile(join(home, 'issues', String(ISSUE), 'self-review.json'), 'utf8'));
    assert.deepEqual(Object.keys(raw.entries), [selfReview.WHOLE_KEY]);
  });

  test('refuses a body, which the review of each pull request reads instead', async () => {
    const result = await reviewed({ body: BODY });
    assert.equal(result.ok, false);
    assert.match(result.error, /reads no body/);
  });

  test('a pull request still needs its body', async () => {
    const result = await selfReview.record({ issue: ISSUE, sha: SHA, report: skillReport(), home });
    assert.equal(result.ok, false);
    assert.match(result.error, /the PR body is empty/);
  });

  test('wholeOpen says what the review of the branch left open, and nothing before one is recorded', async () => {
    assert.equal(await selfReview.wholeOpen(ISSUE, { home }), null);
    await reviewed({ review: { findings: ['`a.ts:1` — issue: x'] } });
    assert.deepEqual(await selfReview.wholeOpen(ISSUE, { home }), { open: 1, verdictText: '❌ Rejected — 1 blocker(s)', sha: SHA });
  });

  test('writes its own events to the journal', async () => {
    await selfReview.startRound({ issue: ISSUE, whole: true, sha: SHA, grep: GREEN, home });
    await reviewed({ review: { findings: ['`a.ts:1` — issue: x'] } });
    await selfReview.continueRounds({ issue: ISSUE, whole: true, reason: 'the plan was amended', home });

    const entries = await readJournal({ issue: ISSUE }, { home });
    assert.deepEqual(
      entries.map((entry) => [entry.event, entry.slice, entry.detail]),
      [
        [selfReview.WHOLE_EVENTS.started, null, SHA.slice(0, 8)],
        [selfReview.WHOLE_EVENTS.recorded, null, `${SHA.slice(0, 8)}: 1 finding(s), 1 unresolved`],
        [selfReview.WHOLE_EVENTS.continued, null, 'the plan was amended'],
      ],
    );
    assert.deepEqual(Object.values(selfReview.WHOLE_EVENTS), ['audit-review-target', 'audit-review', 'audit-review-continued']);
  });

  test('counts its rounds apart from the pull requests, both ways', async () => {
    for (const sha of [SHA, OTHER, THIRD]) await selfReview.startRound({ issue: ISSUE, whole: true, sha, grep: GREEN, home });

    const branch = await selfReview.rounds({ issue: ISSUE, whole: true, home });
    assert.deepEqual([branch.rounds, branch.blocked], [3, true]);
    const single = await selfReview.rounds({ issue: ISSUE, home });
    assert.deepEqual([single.rounds, single.blocked], [0, false], 'the branch does not stop the pull request');

    for (const sha of [SHA, OTHER, THIRD]) await selfReview.startRound({ issue: ISSUE, sha, grep: GREEN, home });
    await selfReview.continueRounds({ issue: ISSUE, whole: true, reason: 'amended', home });
    assert.equal((await selfReview.rounds({ issue: ISSUE, whole: true, home })).rounds, 0);
    assert.equal((await selfReview.rounds({ issue: ISSUE, home })).rounds, 3, 'a sentence for the branch does not start the pull request over');
  });

  test('stops at the limit, and says how to go on with --whole', async () => {
    for (const sha of [SHA, OTHER, THIRD]) await reviewed({ sha, review: { findings: ['`a.ts:1` — issue: x'] } });

    const refused = await selfReview.startRound({ issue: ISSUE, whole: true, sha: FOURTH, grep: GREEN, home });
    assert.equal(refused.ok, false);
    assert.match(refused.error, new RegExp(`pdkit self-review continue --issue ${ISSUE} --whole --reason "`));

    const recorded = await reviewed({ sha: FOURTH });
    assert.equal(recorded.ok, false, 'a record of a fourth commit is refused as well');

    assert.equal((await reviewed({ sha: THIRD, review: { findings: ['question: q'] } })).ok, true, 'the same commit again is the same round');
  });

  test('is not what the self-review check of a pull request reads', async () => {
    await reviewed();

    const result = await check(context());
    assert.equal(result.status, 'fail');
    assert.match(result.summary, /no review by upstream's skill is recorded for this pull request/);
  });
});

describe('the helper the other suites record with', () => {
  test('writes the comment format the skill writes, which the strict reading accepts', () => {
    assert.match(skillReview(), /^## Review: ✅ Accepted — nothing to report\n\nReviewed commit `eeeeeee` · Blockers 0 · Nits 0 · Questions 0 · Files reviewed 1\/1/);
  });
});
