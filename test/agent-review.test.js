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

// Tests for lib/agent-review.js: a review written by upstream's skill, read.
//
// The two formats are taken from the skill's own files, as test/fixtures
// keeps them: what the skill's template shows is what the parser has to read.
// A review of our own work is recorded only when it agrees with itself, and a
// maintainer's post is read even when an older run of the skill wrote no
// verdict line.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { inconsistencies, isSkillReview, parse, parseOwn, verdictOf, VERDICTS } from '../lib/agent-review.js';
import { skillReview } from './helpers/audit-review.js';

const SKILL = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'review-podman-desktop', 'references');

/** The one fenced block of a format file that holds its example. */
async function example(name) {
  const text = await readFile(join(SKILL, name), 'utf8');
  const fenced = /^(`{3,})markdown\n([\s\S]*?)\n\1$/m.exec(text);
  assert.ok(fenced, `${name} has a fenced markdown example`);
  return fenced[0];
}

describe('the verdicts', () => {
  test("are upstream's table, worst first", () => {
    assert.deepEqual(VERDICTS, ['rejected', 'needs-human-check', 'accepted-with-nits', 'accepted']);
  });

  test('read in both formats, "with nits" before the plain word', () => {
    const cases = [
      ['❌ Rejected — 3 blockers', 'rejected'],
      ['Request changes', 'rejected'],
      ['⚠️ Needs human check — nothing to report', 'needs-human-check'],
      ['✅ Accepted with nits — 2 nits', 'accepted-with-nits'],
      ['Approve with nits', 'accepted-with-nits'],
      ['✅ Accepted — nothing to report', 'accepted'],
      ['Approve', 'accepted'],
      ['Looks fine to me', null],
    ];
    for (const [words, verdict] of cases) assert.equal(verdictOf(words), verdict, words);
  });
});

describe('the comment format', () => {
  test("reads the skill's own template: verdict, counts, commit, each finding with its place, scope and what a human checks", async () => {
    const parsed = parse(`Rejected, 3 blockers.\n\n${await example('output-comment.md')}\n`);
    assert.equal(parsed.ok, true, parsed.error);
    const { report } = parsed;

    assert.equal(report.format, 'comment');
    assert.equal(report.verdict, 'rejected');
    assert.equal(report.verdictText, '❌ Rejected — 3 blockers');
    assert.equal(report.derived, false);
    assert.equal(report.commit, 'abc1234');
    assert.deepEqual(report.counts, { blockers: 3, nits: 2, questions: 1, filesReviewed: 4, filesTotal: 4 });
    assert.deepEqual(
      report.findings.map((finding) => [finding.label, finding.path, finding.line]),
      [
        ['issue', 'packages/main/src/foo.ts', 42],
        ['nit', 'packages/renderer/src/Bar.svelte', 10],
        ['question', 'packages/api/src/baz.ts', 7],
      ],
    );
    assert.match(report.scope, /^<one line: "matches"/);
    assert.deepEqual(report.notVerified, ['<platform validation / UX approval / ran the app end-to-end>']);
  });

  // The template is an example, not a review: it counts three blockers and
  // shows one. Recorded as a review, that is exactly what has to be refused.
  test('the template itself disagrees with its counts, and a record says how', async () => {
    const parsed = parse(await example('output-comment.md'));
    assert.deepEqual(inconsistencies(parsed.report), ['it counts 3 blockers and lists 1 `issue:` finding(s)', 'it counts 2 nits and lists 1 `nit:` finding(s)']);

    const own = parseOwn(await example('output-comment.md'));
    assert.equal(own.ok, false);
    assert.match(own.error, /^the review disagrees with itself: it counts 3 blockers and lists 1 `issue:` finding\(s\); it counts 2 nits/);
  });

  test('a review that agrees with itself is recorded as written', () => {
    const own = parseOwn(skillReview({ commit: '1234567abc', findings: ['`a.ts:3` — nit: a name', 'question: is this intended?'] }));
    assert.equal(own.ok, true, own.error);
    assert.equal(own.report.verdict, 'accepted-with-nits');
    assert.equal(own.report.commit, '1234567');
    assert.deepEqual(own.report.findings.map((finding) => [finding.label, finding.path]), [['nit', 'a.ts'], ['question', null]]);
  });

  test('an `issue:` under an accepting verdict is refused: a blocker rejects', () => {
    const own = parseOwn(skillReview({ findings: ['`a.ts:1` — issue: x'], verdict: '✅ Accepted — nothing to report' }));
    assert.equal(own.ok, false);
    assert.match(own.error, /it lists 1 `issue:` finding\(s\) and its verdict is "✅ Accepted — nothing to report", where a blocker rejects/);
  });

  test('a verdict upstream does not have, and a review with no counts, are refused', () => {
    const odd = parseOwn('## Review: 🤷 Fine\n\n- `a.ts:1` — nit: x\n');
    assert.equal(odd.ok, false);
    assert.match(odd.error, /the verdict "🤷 Fine" is none of upstream's: rejected, needs-human-check, accepted-with-nits, accepted/);
    assert.match(odd.error, /no counts line: "Blockers N · Nits N · Questions N · Files reviewed N\/N"/);
  });

  test('marks what the bullet says of itself: pre-existing, outside the rule set, already raised', () => {
    const parsed = parse(
      skillReview({
        findings: [
          '`old.spec.ts:4` — nit (pre-existing): clearAllMocks in an old spec',
          'question: a second store for one value? (outside the rule set)',
          '`a.ts:9` — issue: an unchecked cast (already raised)',
        ],
      }),
    );
    const marks = parsed.report.findings.map((finding) => [finding.label, finding.preExisting, finding.outside, finding.alreadyRaised]);
    assert.deepEqual(marks, [
      ['nit', true, false, false],
      ['question', false, true, false],
      ['issue', false, false, true],
    ]);
  });

  test('a place with a range keeps its first line; a bare path keeps no line', () => {
    const parsed = parse(skillReview({ findings: ['`packages/main/src/a.ts:10-14` — issue: x', 'packages/main/src/b.ts — nit: y'] }));
    assert.deepEqual(parsed.report.findings.map((finding) => [finding.path, finding.line]), [['packages/main/src/a.ts', 10], ['packages/main/src/b.ts', null]]);
  });

  test('a qualifier in brackets after the verdict is kept apart from it', () => {
    const parsed = parse('## Review: ⚠️ Needs human check (pending CI) — nothing to report\n\nReviewed commit `abc1234` · Blockers 0 · Nits 0 · Questions 0\n');
    assert.equal(parsed.report.verdict, 'needs-human-check');
    assert.equal(parsed.report.qualifier, 'pending CI');
  });
});

describe('the interactive format', () => {
  test("reads the skill's own example: the blockquote, the verdict, the findings — and not the Blocking list, which names them again", async () => {
    const parsed = parse(await example('output-interactive.md'));
    assert.equal(parsed.ok, true, parsed.error);
    const { report } = parsed;

    assert.equal(report.format, 'interactive');
    assert.equal(report.verdict, 'rejected');
    assert.equal(report.verdictText, 'Request changes');
    assert.equal(report.counts, null, 'the interactive format writes no counts');
    assert.deepEqual(
      report.findings.map((finding) => [finding.label, finding.path, finding.line]),
      [
        ['issue', 'packages/main/src/foo.ts', 42],
        ['nit', 'packages/renderer/src/Bar.svelte', 10],
        ['question', null, null],
      ],
    );
    assert.deepEqual(report.notVerified, ['platform validation on Windows, UX approval, running the app.']);
  });

  test('is not what a review of our own work is recorded from', async () => {
    const own = parseOwn(await example('output-interactive.md'));
    assert.equal(own.ok, false);
    assert.match(own.error, /^not the comment format/);
  });
});

describe('a review with no verdict line', () => {
  const older = ['agent review:', '', '> 1. `packages/main/src/a.ts:3` — issue: an exported function in an Inversify package', '> 2. `b.ts:1` — nit: a name', ''].join('\n');

  test('is refused as it stands', () => {
    const parsed = parse(older);
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /^no verdict/);
  });

  test("read leniently, takes the first row of upstream's table its findings match, and says it did", () => {
    const parsed = parse(older, { lenient: true });
    assert.equal(parsed.ok, true, parsed.error);
    assert.equal(parsed.report.verdict, 'rejected');
    assert.equal(parsed.report.derived, true);
    assert.equal(parsed.report.verdictText, '(no verdict line; 1 issue finding(s))');

    const nits = parse('agent review:\n\n> - `b.ts:1` — nit: a name\n', { lenient: true });
    assert.equal(nits.report.verdict, 'accepted-with-nits');
  });

  test('with no finding either, is nothing to read, lenient or not', () => {
    for (const text of ['', 'LGTM, thanks!']) {
      assert.equal(parse(text, { lenient: true }).ok, false, text);
    }
  });
});

describe('what marks a post as the skill', () => {
  test('either format, the footer, or a quoted first line', async () => {
    assert.equal(isSkillReview(await example('output-comment.md')), true);
    assert.equal(isSkillReview(await example('output-interactive.md')), true);
    assert.equal(isSkillReview('> agent review:\n>\n> **Verdict:** Approve\n'), true);
    assert.equal(isSkillReview('Some words.\n\n<sub>Automated review based on the podman-desktop review rules (`rules.md`).</sub>'), true);
  });

  test("not a person's review, even one that says Verdict", () => {
    for (const body of ['LGTM', 'Verdict: looks good to me, thanks', '## Review notes\n\nPlease rename.', '', null]) {
      assert.equal(isSkillReview(body), false, String(body));
    }
  });
});
