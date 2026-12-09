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

// The auditor's answer on record, and `pdkit audit record` and `show`.
//
// pd-auditor reads the branch at the end of /pd:exec, beside upstream's review
// of the same commit, and /pd:audit reads it again only when the branch moved
// since. Only an answer that names the commit it read can say whether it did,
// so the answer is kept under a header naming it, an earlier one is kept
// rather than overwritten, and the commit is the tree's, never one typed in.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { RECORDED, onRecord, record } from '../lib/audit-answer.js';
import { read as readJournal } from '../lib/journal.js';
import { adopt } from '../lib/state.js';
import { cleanup, commitAll, git, initRepo, writeFiles } from './helpers/repo-fixture.js';

const exec = promisify(execFile);
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');
const ISSUE = 4321;
const SHA = 'a'.repeat(40);

/** An answer in pd-auditor's return shape, with the findings given. */
function answer(findings = []) {
  return [
    '## Mechanical (pdkit audit)',
    'outside ownership: none · no task: none · no requirement: none · receipts not ok: none · withdrawn: none · no pd-implementer: none',
    '',
    '## Rules read',
    'review-podman-desktop at upstream/main',
    '',
    '## Findings',
    ...(findings.length > 0 ? findings : ['none']),
    '',
    '## Could not verify',
    'none',
    '',
  ].join('\n');
}

const FINDINGS = [
  '- [Q2] packages/main/src/a.ts:12 — T1 — renames a variable no requirement asked to rename',
  '- [Q5] packages/main/src/a.spec.ts:30 — T1 — the expected value is computed the way the code computes it',
];

describe('the answer on record', () => {
  let home;

  before(async () => {
    home = await mkdtemp(join(tmpdir(), 'pdkit-audit-answer-'));
  });

  after(async () => {
    await cleanup(home);
  });

  test('is kept under a header naming the commit it read, and read back for that commit and its count', async () => {
    const written = await record({ issue: 1, sha: SHA, text: answer(FINDINGS), home });
    assert.ok(written.ok, written.error);
    assert.equal(written.count, 2);
    assert.equal(written.kept, null);

    const text = await readFile(written.path, 'utf8');
    assert.match(text, new RegExp(`^# Audit — issue 1\\n\\nCommit: ${SHA}\\nRecorded: \\d{4}-\\d{2}-\\d{2}T`));
    assert.ok(text.includes(answer(FINDINGS).trim()), 'the answer, as it came back');

    const found = await onRecord(1, { home });
    assert.equal(found.sha, SHA);
    assert.equal(found.count, 2);
    assert.match(found.recordedAt, /^\d{4}-\d{2}-\d{2}T/);

    const journaled = await readJournal({ issue: 1, event: RECORDED }, { home });
    assert.deepEqual(
      journaled.map((entry) => entry.detail),
      ['aaaaaaaa: 2 finding(s)'],
    );
  });

  test('keeps the answer it replaces, with what was decided under it, as audit.r<k>.md', async () => {
    const path = join(home, 'issues', '2', 'audit.md');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `# Audit\n\n${answer(FINDINGS)}\n  - decided: fixed in the code\n`);

    const second = await record({ issue: 2, sha: SHA, text: answer(), home });
    assert.ok(second.ok, second.error);
    assert.equal(second.kept, join(home, 'issues', '2', 'audit.r1.md'));
    assert.match(await readFile(second.kept, 'utf8'), /decided: fixed in the code/);
    assert.equal(second.count, 0, '"none" is a count of zero');

    const third = await record({ issue: 2, sha: 'b'.repeat(40), text: answer(FINDINGS), home });
    assert.equal(third.kept, join(home, 'issues', '2', 'audit.r2.md'));
    assert.equal((await onRecord(2, { home })).sha, 'b'.repeat(40));
  });

  test('refuses an answer it cannot count, and a commit that is not a full sha, writing nothing', async () => {
    const unreadable = await record({ issue: 3, sha: SHA, text: 'The branch looks fine to me.', home });
    assert.equal(unreadable.ok, false);
    assert.match(unreadable.error, /^this is not pd-auditor's answer as it returns it: no "## Findings" section/);

    const short = await record({ issue: 3, sha: 'abc1234', text: answer(), home });
    assert.equal(short.ok, false);
    assert.equal(await onRecord(3, { home }), null);
  });

  test('an audit.md written before answers named their commit stands for none, and a Commit line inside the answer is not the record\'s', async () => {
    const path = join(home, 'issues', '4', 'audit.md');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `# AUDIT: 4\n\n${answer(FINDINGS)}\nCommit: ${SHA}\n`);

    const found = await onRecord(4, { home });
    assert.equal(found.sha, null);
    assert.equal(found.count, 2);
  });
});

describe('pdkit audit record and show, end to end', () => {
  let home;
  let repo;
  let tree;
  let report;

  /** @returns {Promise<{code: number, stdout: string, stderr: string}>} */
  async function pdkit(...args) {
    try {
      const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], { cwd: tree, env: { ...process.env, PDKIT_HOME: home }, encoding: 'utf8' });
      return { code: 0, stdout, stderr };
    } catch (error) {
      return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
    }
  }

  before(async () => {
    home = await mkdtemp(join(tmpdir(), 'pdkit-audit-record-'));
    repo = await initRepo('pdkit-audit-record-repo-');
    await writeFiles(repo, { 'README.md': 'x\n' });
    await commitAll(repo, 'chore: start');
    tree = await mkdtemp(join(tmpdir(), 'pdkit-audit-record-tree-'));
    await rm(tree, { recursive: true });
    await git(['worktree', 'add', '-b', `DESKTOP-${ISSUE}/the-change`, tree, 'main'], repo);
    await writeFiles(tree, { 'a.ts': 'export const a = 1;\n' });
    await commitAll(tree, 'feat(main): the change');

    await writeFile(join(home, 'config.yaml'), 'repo:\n  fork: me/podman-desktop\n');
    await mkdir(join(home, 'issues'), { recursive: true });
    const adopted = await adopt(ISSUE, { home, state: 'plan-approved', route: 'standard', reason: 'a fixture' });
    assert.ok(adopted.ok, adopted.error);
    report = join(home, 'auditor.md');
    await writeFile(report, answer(FINDINGS));
  });

  after(async () => {
    await cleanup(home, tree, repo);
  });

  test('records against the commit the tree stands on, and show says the answer stands until the branch moves', async () => {
    const head = (await git(['rev-parse', 'HEAD'], tree)).trim();

    const none = await pdkit('audit', 'show', '--issue', String(ISSUE));
    assert.equal(none.code, 0, none.stderr);
    assert.match(none.stdout, /^no audit\.md for issue 4321: pd-auditor has not read this branch$/m);

    const recorded = await pdkit('audit', 'record', '--issue', String(ISSUE), '--report', report);
    assert.equal(recorded.code, 0, recorded.stderr);
    assert.match(recorded.stdout, new RegExp(`^recorded .*audit\\.md for ${head.slice(0, 8)}: 2 finding\\(s\\)$`, 'm'));

    const stands = await pdkit('audit', 'show', '--issue', String(ISSUE));
    assert.match(stands.stdout, new RegExp(`pd-auditor's answer on ${head.slice(0, 8)}, recorded \\S+, 2 finding\\(s\\)\\n {2}HEAD here is that commit: the answer stands`));
    assert.equal(JSON.parse((await pdkit('audit', 'show', '--issue', String(ISSUE), '--json')).stdout).stands, true);

    await writeFiles(tree, { 'a.ts': 'export const a = 2;\n' });
    const moved = await commitAll(tree, 'fix(main): a fix');
    const after = await pdkit('audit', 'show', '--issue', String(ISSUE));
    assert.match(after.stdout, new RegExp(`HEAD here is ${moved.slice(0, 8)}: the branch moved since`));

    const again = await pdkit('audit', 'record', '--issue', String(ISSUE), '--report', report);
    assert.match(again.stdout, /the answer it replaces is kept as .*audit\.r1\.md, with what was decided under it/);
  });

  test('wants the issue and the answer, and refuses what is not the auditor\'s', async () => {
    assert.match((await pdkit('audit', 'record', '--report', report)).stderr, /pdkit audit record: --issue <n> is required/);
    assert.match((await pdkit('audit', 'record', '--issue', String(ISSUE))).stderr, /--report <file\.md> is required — pd-auditor's answer, as it returned it/);

    const prose = join(home, 'prose.md');
    await writeFile(prose, 'Looks good.\n');
    const refused = await pdkit('audit', 'record', '--issue', String(ISSUE), '--report', prose);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /this is not pd-auditor's answer as it returns it/);
  });

  test('the facts are still `pdkit audit <issue>`', async () => {
    const facts = await pdkit('audit', String(ISSUE), '--json');
    assert.equal(facts.code, 0, facts.stderr);
    assert.equal(JSON.parse(facts.stdout).issue, ISSUE);
  });
});
