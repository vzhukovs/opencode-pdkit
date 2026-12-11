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

// `pdkit self-review target` and `record`, end to end: what they hand
// upstream's review skill, and that a round of the review starts where the
// review gets the commit.
//
// The review is the skill a maintainer runs, so it reads what a maintainer's
// run reads and nothing else: the skill's files, the diff and its commits, and
// for a pull request its title and body. Not the plan and not the triage
// record — a review handed them predicts a review that will not happen. And a
// session that runs the review and fixes without ever recording still runs
// rounds: the count has to start here.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { writeReceipt } from '../lib/evidence.js';
import { read as readJournal } from '../lib/journal.js';
import { render } from '../lib/render.js';
import { EVENTS, WHOLE_EVENTS } from '../lib/self-review.js';
import * as slice from '../lib/slice.js';
import { adopt, allocateRequirement, freezeRequirements, read as readState, setOwns, transition } from '../lib/state.js';
import { approvablePlan } from './helpers/approvable-plan.js';
import { auditReviewed, skillReview } from './helpers/audit-review.js';
import { emits } from './helpers/commands.js';
import { cleanup, commitAll, git, initRepo, packageMap, seedReviewSkill, seedWorkspace, writeFiles, writeTask } from './helpers/repo-fixture.js';
import { validationFinished } from './helpers/validation-record.js';

const exec = promisify(execFile);
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');
const ISSUE = 4244;
const TITLE = 'fix(main): the thing';
const BODY = '### What does this PR do?\n\nFixes the thing.\n';

let home;
let repo;
let tree;
let body;

/** @returns {Promise<{code: number, stdout: string, stderr: string}>} */
async function pdkitIn(cwd, ...args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, PDKIT_HOME: home },
      encoding: 'utf8',
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

/** @returns {Promise<{code: number, stdout: string, stderr: string}>} */
const pdkit = (...args) => pdkitIn(tree, ...args);

/** `target` for the single pull request of ISSUE, with its title and body. */
const targetPr = (...more) => pdkit('self-review', 'target', '--issue', String(ISSUE), '--title', TITLE, '--body', body, ...more);

/** One more commit on the issue's branch, so the next target reads a new one. */
async function nextCommit(n) {
  await writeFiles(tree, { 'fix.ts': `export const fixed = ${n};\n` });
  return commitAll(tree, `fix(main): the thing, take ${n}`);
}

/** The line `target` printed under a label, the label included. */
const lineOf = (stdout, name) => stdout.split('\n').find((text) => text.startsWith(`${name}:`)) ?? null;

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-self-review-target-'));

  repo = await initRepo('pdkit-self-review-target-repo-');
  await writeFiles(repo, { 'README.md': 'x\n' });
  await commitAll(repo, 'chore: start');
  await seedReviewSkill(repo);
  tree = await mkdtemp(join(tmpdir(), 'pdkit-self-review-target-tree-'));
  await rm(tree, { recursive: true });
  await git(['worktree', 'add', '-b', `DESKTOP-${ISSUE}/fix-thing`, tree, 'main'], repo);
  await nextCommit(1);

  await writeFile(join(home, 'config.yaml'), 'repo:\n  fork: me/podman-desktop\n');
  await mkdir(join(home, 'issues'), { recursive: true });
  const adopted = await adopt(ISSUE, { home, state: 'quickfix', route: 'quickfix', reason: 'a fixture' });
  assert.ok(adopted.ok, adopted.error);
  body = join(home, 'issues', String(ISSUE), 'body.md');
  await writeFile(body, BODY);
});

after(async () => {
  await cleanup(home, tree, repo);
});

describe('pdkit self-review target, for a pull request', () => {
  test('refuses without the title and the body, which a maintainer\'s run reads first', async () => {
    const result = await pdkit('self-review', 'target', '--issue', String(ISSUE));
    assert.equal(result.code, 1);
    assert.match(result.stderr, /a pull request is reviewed title and body first, as upstream reads it: --title <t> --body <file>/);
    assert.match(result.stderr, /the whole branch is reviewed with --whole/);
  });

  test('hands the review the skill, the change, the title and the body, and nothing of the plan', async () => {
    await writeFile(join(home, 'issues', String(ISSUE), 'issue.md'), '## Summary\n\n[operator] the legacy section only.\n');
    const result = await targetPr();
    assert.equal(result.code, 0, result.stderr);

    assert.match(lineOf(result.stdout, 'review'), /^review: {2}review-podman-desktop at upstream\/main, changed last in [0-9a-f]{12} \(\d{4}-\d{2}-\d{2}\), tree [0-9a-f]{12}$/);
    for (const key of ['skill', 'procedure', 'rules', 'comment']) {
      const path = result.stdout.split('\n').find((line) => line.trimStart().startsWith(`${key} `))?.trim().split(/\s+/).at(-1);
      assert.ok(path?.includes(join(home, 'review-skill')), `${key}: ${path}`);
      await access(path);
    }
    assert.match(lineOf(result.stdout, 'target'), new RegExp(`^target: {2}the pull request of issue ${ISSUE}, before it is published — title and body below$`));
    assert.match(lineOf(result.stdout, 'diff'), /^diff: {4}git diff upstream\/main\.\.\.HEAD$/);
    assert.match(lineOf(result.stdout, 'log'), /^log: {5}git log --format='%h %s%n%n%b' upstream\/main\.\.HEAD$/);
    assert.equal(lineOf(result.stdout, 'title'), `title:   ${TITLE}`);
    assert.equal(lineOf(result.stdout, 'body'), `body:    ${body}`);
    assert.match(lineOf(result.stdout, 'ci'), /^ci: {6}none — there is no pull request yet, so no check has run upstream\. CI is pending, not red; nothing has run on this tree yet/);
    assert.match(lineOf(result.stdout, 'save'), new RegExp(`^save: {4}.*issues[\\\\/]${ISSUE}[\\\\/]upstream-review-single\\.md — `));
    for (const name of ['triage', 'plan', 'decided', 'disclose', 'tests']) assert.equal(lineOf(result.stdout, name), null, `${name} is not the review's to read`);

    const json = JSON.parse((await targetPr('--json')).stdout);
    assert.equal(json.subject, 'pull-request');
    assert.equal(json.title, TITLE);
    assert.equal(json.body, body);
    assert.match(json.skill.version.tree, /^[0-9a-f]{40}$/);
    assert.deepEqual(json.ci.local.map((entry) => entry.id), ['tests', 'lint', 'typecheck']);
    assert.match(json.save, /upstream-review-single\.md$/);
  });

  test('starts a round on each new commit, and refuses the fourth until a person says why', async () => {
    await nextCommit(2);
    assert.equal((await targetPr()).code, 0);
    await nextCommit(3);
    const third = await targetPr();
    assert.equal(third.code, 0, third.stderr);
    assert.match(third.stdout, /round: {3}3 of 3 since the last clean review/);

    await nextCommit(4);
    const fourth = await targetPr();
    assert.equal(fourth.code, 1);
    assert.match(fourth.stderr, /Stop and ask the person/);
    assert.match(fourth.stderr, new RegExp(`pdkit self-review continue --issue ${ISSUE} --reason "`));
    assert.equal(fourth.stdout, '', 'nothing for the review to read');

    const started = await readJournal({ issue: ISSUE, event: EVENTS.started }, { home });
    assert.equal(new Set(started.map((entry) => entry.detail)).size, 3, 'the refused round wrote nothing');

    const said = await pdkit('self-review', 'continue', '--issue', String(ISSUE), '--reason', 'the last test was the one left');
    assert.equal(said.code, 0, said.stderr);
    assert.equal((await targetPr()).code, 0);
  });

  test('records the review from the file, and says what is open about the code apart from the text', async () => {
    const sha = await nextCommit(5);
    assert.equal((await targetPr()).code, 0);
    const report = join(home, 'review.md');
    await writeFile(
      report,
      `Here is the review.\n\n\`\`\`\`markdown\n${skillReview({ commit: sha, findings: ['`fix.ts:1` — issue: no test for the new value', 'issue: the title says fix and the change adds a feature', 'nit: a name'] })}\`\`\`\`\n`,
    );

    const recorded = await pdkit('self-review', 'record', '--issue', String(ISSUE), '--report', report, '--body', body, '--title', TITLE);
    assert.equal(recorded.code, 0, recorded.stderr);
    assert.match(recorded.stdout, new RegExp(`^recorded for ${sha.slice(0, 8)}: ❌ Rejected — 2 blocker\\(s\\) — 3 finding\\(s\\), 2 open$`, 'm'));
    assert.match(recorded.stdout, /1 about the title, the body or the commits: fixed in \/pd:pr, which writes them/);
    assert.match(recorded.stdout, new RegExp(`1 about the code: /pd:pr changes no code\\. The work goes back to /pd:exec ${ISSUE}`));

    const json = JSON.parse((await pdkit('self-review', 'record', '--issue', String(ISSUE), '--report', report, '--body', body, '--json')).stdout);
    assert.deepEqual([json.verdict, json.code, json.text, json.nits], ['rejected', 1, 1, 1]);
  });

  test('refuses a review whose counts disagree with its bullets, and one in the interactive format', async () => {
    const report = join(home, 'review-bad.md');
    await writeFile(report, skillReview({ findings: ['`fix.ts:1` — issue: x'], counts: { blockers: 0, nits: 0, questions: 0 }, verdict: '❌ Rejected — 0' }));
    const uncounted = await pdkit('self-review', 'record', '--issue', String(ISSUE), '--report', report, '--body', body);
    assert.equal(uncounted.code, 1);
    assert.match(uncounted.stderr, /the review disagrees with itself: it counts 0 blockers and lists 1 `issue:` finding\(s\)/);

    await writeFile(report, 'agent review:\n\n> **Verdict:** Approve\n');
    const interactive = await pdkit('self-review', 'record', '--issue', String(ISSUE), '--report', report, '--body', body);
    assert.equal(interactive.code, 1);
    assert.match(interactive.stderr, /not the comment format/);
  });

  // Two facts for the round of fixes an open review starts: whether an open
  // finding sits on a line no fix touched since the review before — the same
  // code, read again — and which nits the round takes with it: under a rule,
  // not pre-existing, on a line the change wrote. A round of nits alone never
  // starts, so with nothing open none is listed apart.
  test('says whether an open finding\'s line changed since the review before, and lists apart the nits a round of fixes takes', async () => {
    assert.equal((await pdkit('self-review', 'continue', '--issue', String(ISSUE), '--reason', 'a fixture starts over')).code, 0);
    const report = join(home, 'review-facts.md');
    const findings = [
      '`fix.ts:2` — issue: kept has no test',
      '`fix.ts:1` — nit: name the value after what it counts',
      '`fix.ts:1` — nit: a word the rules do not ask about (outside the rule set)',
      '`README.md:1` — nit: an old typo (pre-existing)',
    ];

    await writeFiles(tree, { 'fix.ts': 'export const fixed = 6;\nexport const kept = 1;\n' });
    const first = await commitAll(tree, 'fix(main): the thing, take 6');
    assert.equal((await targetPr()).code, 0);
    await writeFile(report, skillReview({ commit: first, findings }));
    const before = await pdkit('self-review', 'record', '--issue', String(ISSUE), '--report', report, '--body', body, '--json');
    assert.equal(before.code, 0, before.stderr);
    const json = JSON.parse(before.stdout);
    assert.equal(json.unresolved[0].changedSince, true, 'fix.ts:2 was written since the review before');
    assert.deepEqual(
      json.nitsOnWrittenLines.map((finding) => `${finding.path}:${finding.line}`),
      ['fix.ts:1'],
      'not the one outside the rule set, not the pre-existing one, which lies outside the change',
    );

    await writeFiles(tree, { 'other.ts': 'export const other = 1;\n' });
    const second = await commitAll(tree, 'fix(main): the thing, take 7');
    assert.equal((await targetPr()).code, 0);
    await writeFile(report, skillReview({ commit: second, findings }));
    const recorded = await pdkit('self-review', 'record', '--issue', String(ISSUE), '--report', report, '--body', body, '--title', TITLE);
    assert.equal(recorded.code, 0, recorded.stderr);
    assert.match(recorded.stdout, new RegExp(`fix\\.ts:2 — issue: kept has no test \\(line unchanged since ${first.slice(0, 8)}\\)$`, 'm'));
    assert.match(recorded.stdout, /^ {2}1 nit\(s\) under a rule, on lines the change wrote — fixed with the open findings, under the task that owns each file:$/m);
    assert.match(recorded.stdout, /^ {4}fix\.ts:1 — nit: name the value after what it counts$/m);
    assert.match(recorded.stdout, /^ {2}2 nit\(s\) and 0 question\(s\) left, which do not hold the push/m);

    const shown = await pdkit('self-review', 'show', '--issue', String(ISSUE));
    assert.match(shown.stdout, /\[ours, under a rule\] fix\.ts:1 — nit: name the value after what it counts/);
    assert.match(shown.stdout, /\[not blocking\] fix\.ts:1 — nit: a word the rules do not ask about/);
    assert.match(shown.stdout, /\[pre-existing\] README\.md:1 — nit: an old typo/);
    assert.match(shown.stdout, /the nits marked \[ours, under a rule\] are fixed with the open findings/);

    await writeFile(report, skillReview({ commit: second, findings: findings.slice(1) }));
    const clean = await pdkit('self-review', 'record', '--issue', String(ISSUE), '--report', report, '--body', body, '--json');
    assert.deepEqual(JSON.parse(clean.stdout).nitsOnWrittenLines, [], 'nothing open: no round, and no nit starts one');
  });
});

// The grep before a round: maintainer-rules on the commit the review would
// read. A rule with no exception broken there is fixed first, and no round is
// spent finding it; a rule with a condition of its own is the review's to
// judge, so its lines come with the rest of what it gets.
describe('pdkit self-review target and the grep', () => {
  const GREPPED = 4248;
  const SPEC = 'packages/renderer/src/lib/Card.spec.ts';
  let grepTree;
  let grepBody;

  /** @param {...string} args */
  const inGrep = (...args) => pdkitIn(grepTree, ...args);
  const targetGrep = (...more) => inGrep('self-review', 'target', '--issue', String(GREPPED), '--title', 'test(renderer): the card', '--body', grepBody, ...more);

  /** Commit the spec with these lines in it. */
  async function spec(lines, message) {
    await writeFiles(grepTree, { [SPEC]: `${lines.join('\n')}\n` });
    return commitAll(grepTree, message);
  }

  before(async () => {
    grepTree = await mkdtemp(join(tmpdir(), 'pdkit-self-review-grep-tree-'));
    await rm(grepTree, { recursive: true });
    await git(['worktree', 'add', '-b', `DESKTOP-${GREPPED}/card`, grepTree, 'main'], repo);
    const adopted = await adopt(GREPPED, { home, state: 'quickfix', route: 'quickfix', reason: 'a fixture' });
    assert.ok(adopted.ok, adopted.error);
    grepBody = join(home, 'issues', String(GREPPED), 'body.md');
    await writeFile(grepBody, BODY);
  });

  after(async () => {
    await git(['worktree', 'remove', '--force', grepTree], repo).catch(() => {});
    await cleanup(grepTree);
  });

  test('refuses a commit the grep fails, before a round starts', async () => {
    const sha = await spec(
      ["test('the card', () => {", "  vi.spyOn(window, 'getConfiguration');", '  const card = found as HTMLElement;', '});'],
      'test(renderer): spy on it',
    );

    const refused = await targetGrep();
    assert.equal(refused.code, 1);
    assert.equal(refused.stdout, '', 'nothing for the review to read');
    assert.match(
      refused.stderr,
      new RegExp(
        `^pdkit self-review target: maintainer-rules fails on ${sha.slice(0, 8)}: vi\\.spyOn ×1 \\(§2\\), as <Type> on a value ×1 \\(§4\\)\\. ` +
          'What a grep sees is fixed before the review reads the code, so no round has started\\n',
      ),
    );
    assert.match(refused.stderr, /^ {2}vi\.spyOn — §2\n {4}packages\/renderer\/src\/lib\/Card\.spec\.ts: vi\.spyOn\(window, 'getConfiguration'\);$/m);
    assert.match(refused.stderr, /^ {2}as <Type> on a value — §4\n {4}packages\/renderer\/src\/lib\/Card\.spec\.ts: const card = found as HTMLElement;$/m);
    assert.match(refused.stderr, /fix the code, commit it, and run pdkit self-review target again/);
    assert.deepEqual(await readJournal({ issue: GREPPED, event: EVENTS.started }, { home }), [], 'the refused round wrote nothing');
  });

  // The rule against comments is the plugin's own, stricter than section 4,
  // so the refusal names the file that made it strict rather than sending the
  // reader to a section that only asks for useless comments to go.
  test('refuses a comment, and names the file that made the rule strict', async () => {
    const sha = await spec(["test('the card', () => {", '  // keep in sync with the list', '  expect(cards).toEqual([]);', '});'], 'test(renderer): a note');

    const refused = await targetGrep();
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, new RegExp(`^pdkit self-review target: maintainer-rules fails on ${sha.slice(0, 8)}: a comment ×1 \\(§4\\)\\. `));
    assert.match(
      refused.stderr,
      /^ {2}a comment — §4, made strict by agents\/pd-implementer\.md\n {4}packages\/renderer\/src\/lib\/Card\.spec\.ts: \/\/ keep in sync with the list$/m,
    );
    assert.match(
      refused.stderr,
      /Each is a rule with no exception \(upstream's rules\.md, the section named; the plugin's own where a file made it strict\): fix the code, commit it, and run pdkit self-review target again/,
    );
    assert.deepEqual(await readJournal({ issue: GREPPED, event: EVENTS.started }, { home }), [], 'the refused round wrote nothing');
  });

  test('prints what the grep leaves to the review, and starts the round', async () => {
    const sha = await spec(["test('the card', () => {", "  const images = [{ Id: '1' } as ImageInfo];", '});'], 'test(renderer): a fixture');

    const result = await targetGrep();
    assert.equal(result.code, 0, result.stderr);
    assert.match(
      result.stdout,
      /^grep: {4}to judge: as <Type> on an object or array literal ×1 \(§4\) — rules with a condition of their own, which the review rules on line by line:$/m,
    );
    assert.match(
      result.stdout,
      /^ {2}as <Type> on an object or array literal — §4\n {4}packages\/renderer\/src\/lib\/Card\.spec\.ts: const images = \[\{ Id: '1' \} as ImageInfo\];$/m,
    );
    const lines = result.stdout.split('\n');
    assert.ok(lines.findIndex((line) => line.startsWith('grep:')) < lines.findIndex((line) => line.startsWith('round:')), 'the grep before the round');
    const started = await readJournal({ issue: GREPPED, event: EVENTS.started }, { home });
    assert.deepEqual(started.map((entry) => entry.detail), [sha.slice(0, 8)]);

    const json = JSON.parse((await targetGrep('--json')).stdout);
    assert.equal(json.grep.status, 'warn');
    assert.deepEqual(json.grep.hits.map((hit) => [hit.label, hit.strict, hit.path]), [['as <Type> on an object or array literal', false, SPEC]]);
  });

  test('says in one line when the grep found nothing', async () => {
    await spec(["test('the card', () => {});"], 'test(renderer): plain');

    const result = await targetGrep();
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^grep: {4}none of the greppable maintainer rules hit$/m);

    const json = JSON.parse((await targetGrep('--json')).stdout);
    assert.deepEqual(json.grep, { status: 'pass', summary: 'none of the greppable maintainer rules hit', hits: [] });
  });

  test('at the round limit says so, before anything the grep found', async () => {
    // Two rounds so far, the fixture's and the plain one: a third, then a fourth that breaks a rule.
    await spec(["test('the card', () => { expect(1).toBe(1); });"], 'test(renderer): a third');
    assert.equal((await targetGrep()).code, 0);
    await spec(["test('the card', () => {", "  vi.spyOn(window, 'getConfiguration');", '});'], 'test(renderer): spy again');

    const refused = await targetGrep();
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /Stop and ask the person/);
    assert.doesNotMatch(refused.stderr, /maintainer-rules/);
  });
});

// `--whole`: the review of the whole branch, before it is cut — at the end of
// /pd:exec, and again in /pd:audit. Where it may run, what it reads, and what
// it says about each open finding: the task that owns its file, which is the
// one a fix in /pd:exec starts under.
describe('pdkit self-review --whole', () => {
  const AUDITED = 4246;
  const OWNED = 'packages/main/src/index.ts';
  let branchTree;
  let report;

  /** One more commit on the audited branch. */
  async function nextAuditCommit(n) {
    await writeFiles(branchTree, { [OWNED]: `export const platform = ${n};\n` });
    return commitAll(branchTree, `feat(main): platform, take ${n}`);
  }

  /** @param {...string} args */
  const inBranch = (...args) => pdkitIn(branchTree, ...args);

  before(async () => {
    branchTree = await mkdtemp(join(tmpdir(), 'pdkit-self-review-audit-tree-'));
    await rm(branchTree, { recursive: true });
    await git(['worktree', 'add', '-b', `DESKTOP-${AUDITED}/pull-platform`, branchTree, 'main'], repo);
    await nextAuditCommit(1);

    await approvablePlan(AUDITED, { home });
    await auditReviewed(AUDITED, { home });
    for (const to of ['triaged', 'planned', 'plan-approved', 'implemented', 'validated']) {
      const moved = await transition(AUDITED, to, { home });
      assert.ok(moved.ok, `${to}: ${moved.error}`);
    }
    await writeTask({ home, issue: AUDITED, id: 'T1', satisfies: ['R1'], owns: [OWNED] });
    await setOwns(AUDITED, 'T1', [OWNED], { home });
    await writeReceipt({
      issue: AUDITED,
      taskId: 'T1',
      run: { command: 'true', exitCode: 0, stdout: '', stderr: '', durationMs: 1, at: '2026-11-23T10:00:00.000Z', complete: true },
      files: [OWNED],
      home,
    });
    report = join(home, 'whole-review.md');
  });

  after(async () => {
    await git(['worktree', 'remove', '--force', branchTree], repo).catch(() => {});
    await cleanup(branchTree);
  });

  test('hands the review the whole branch with no title or body, and starts a round of its own', async () => {
    const result = await inBranch('self-review', 'target', '--issue', String(AUDITED), '--whole');
    assert.equal(result.code, 0, result.stderr);

    assert.match(lineOf(result.stdout, 'target'), new RegExp(`^target: {2}issue ${AUDITED}'s whole branch, before it is cut into pull requests — no title or body yet$`));
    assert.match(lineOf(result.stdout, 'diff'), /^diff: {4}git diff upstream\/main\.\.\.HEAD$/);
    assert.equal(lineOf(result.stdout, 'title'), null);
    assert.equal(lineOf(result.stdout, 'body'), null);
    assert.match(lineOf(result.stdout, 'round'), /^round: {3}1 of 3 since the last clean review$/);
    assert.match(lineOf(result.stdout, 'save'), /upstream-review-whole\.md — /);

    assert.equal((await readJournal({ issue: AUDITED, event: WHOLE_EVENTS.started }, { home })).length, 1);
    assert.equal((await readJournal({ issue: AUDITED, event: EVENTS.started }, { home })).length, 0, 'not a round of a pull request');
  });

  test('records the branch with no body, and names the task that owns each open finding', async () => {
    const sha = (await git(['rev-parse', 'HEAD'], branchTree)).trim();
    await writeFile(
      report,
      skillReview({
        commit: sha,
        findings: [`\`${OWNED}:1\` — issue: logic in the component`, '`packages/renderer/src/x.ts:2` — issue: a file nobody planned', `\`${OWNED}:1\` — nit: a name`],
      }),
    );

    const withBody = await inBranch('self-review', 'record', '--issue', String(AUDITED), '--whole', '--report', report, '--body', report);
    assert.equal(withBody.code, 1);
    assert.match(withBody.stderr, /the review of the whole branch reads no body/);

    const before = (await readJournal({ issue: AUDITED, event: WHOLE_EVENTS.recorded }, { home })).length;
    const recorded = await inBranch('self-review', 'record', '--issue', String(AUDITED), '--whole', '--report', report);
    assert.equal(recorded.code, 0, recorded.stderr);
    assert.match(recorded.stdout, /: ❌ Rejected — 2 blocker\(s\) — 3 finding\(s\), 2 open/);
    assert.match(recorded.stdout, new RegExp(`${OWNED.replace(/\./g, '\\.')}:1 — issue: logic in the component → T1`));
    assert.match(recorded.stdout, /packages\/renderer\/src\/x\.ts:2 — issue: a file nobody planned → no live task owns it: a finding about the plan/);
    assert.match(recorded.stdout, /every change is made in \/pd:exec/);

    const shown = await inBranch('self-review', 'show', '--issue', String(AUDITED), '--whole');
    assert.equal(shown.code, 0, shown.stderr);
    assert.match(shown.stdout, /\[open\] packages\/main\/src\/index\.ts:1 — issue: logic in the component → T1/);
    assert.match(shown.stdout, /rounds since the last clean review: 1 of 3/);

    assert.equal((await readJournal({ issue: AUDITED, event: WHOLE_EVENTS.recorded }, { home })).length, before + 1);
  });

  test('pdkit next sends a validated issue with an open review back to /pd:exec', async () => {
    const next = await inBranch('next', String(AUDITED));
    assert.equal(next.code, 0, next.stderr);
    assert.match(
      next.stdout,
      new RegExp(`^/pd:exec ${AUDITED} — upstream's review of the branch left 2 finding\\(s\\) open on [0-9a-f]{8} \\(❌ Rejected — 2 blocker\\(s\\)\\): they are fixed there, then /pd:validate ${AUDITED} and /pd:audit ${AUDITED} again$`, 'm'),
    );
  });

  test('audited is refused while the review is open, refused for another commit, and earned by a clean review of the one it stands on', async () => {
    const open = await inBranch('state', String(AUDITED), '--to', 'audited');
    assert.equal(open.code, 1);
    assert.match(open.stderr, /2 finding\(s\) open — pdkit self-review show --issue 4246 --whole/);

    const sha = await nextAuditCommit(2);
    const moved = await inBranch('state', String(AUDITED), '--to', 'audited');
    assert.equal(moved.code, 1);
    assert.match(moved.stderr, new RegExp(`the review read [0-9a-f]{8}, and HEAD here is ${sha.slice(0, 8)}`));

    assert.equal((await inBranch('self-review', 'target', '--issue', String(AUDITED), '--whole')).code, 0);
    await writeFile(report, skillReview({ commit: sha }));
    assert.equal((await inBranch('self-review', 'record', '--issue', String(AUDITED), '--whole', '--report', report)).code, 0);

    // The review stands, and the validation of the tree it read is the
    // audit's other condition: finished in the branch's tree, it names it,
    // and from `validated` it stands on a step attached on that tree.
    const unvalidated = await inBranch('state', String(AUDITED), '--to', 'audited');
    assert.equal(unvalidated.code, 1);
    assert.match(unvalidated.stderr, /no validation on record names the tree it ran on/);
    const attached = await inBranch('validate', 'attach', '--issue', String(AUDITED), '--title', 'the scenario, driven', '--run', emits('ok\n'));
    assert.equal(attached.code, 0, attached.stderr);
    const validated = await inBranch('validate', 'finish', '--issue', String(AUDITED));
    assert.equal(validated.code, 0, validated.stderr);

    const earned = await inBranch('state', String(AUDITED), '--to', 'audited');
    assert.equal(earned.code, 0, earned.stderr);
    assert.match(earned.stdout, new RegExp(`next: /pd:slice ${AUDITED}`));
    assert.equal((await readState(AUDITED, { home })).state, 'audited');
  });

  test('task start on a task that is done says its receipt predates the start', async () => {
    const started = await inBranch('task', 'start', '--issue', String(AUDITED), '--task', 'T1');
    assert.equal(started.code, 0, started.stderr);
    assert.match(
      started.stdout,
      new RegExp(`T1 is done, and its receipt was captured before this start: what changes now is not in it until pdkit receipt write --issue ${AUDITED} --task T1 captures again`),
    );
    assert.equal((await inBranch('task', 'stop')).code, 0);
  });

  test('continue takes a sentence for the branch alone', async () => {
    const said = await inBranch('self-review', 'continue', '--issue', String(AUDITED), '--whole', '--reason', 'the plan was amended');
    assert.equal(said.code, 0, said.stderr);
    assert.match(said.stdout, new RegExp(`the review of issue ${AUDITED}'s whole branch may run again; the count of rounds starts over`));
    assert.equal((await readJournal({ issue: AUDITED, event: WHOLE_EVENTS.continued }, { home })).length, 1);
  });

  test('is refused with --slice, and outside the states before the cut; the quickfix route reviews its branch too', async () => {
    const both = await inBranch('self-review', 'target', '--issue', String(AUDITED), '--whole', '--slice', '1');
    assert.equal(both.code, 1);
    assert.match(both.stderr, /--whole is the branch before it is cut, --slice one pull request after; one or the other/);

    const quick = await pdkit('self-review', 'target', '--issue', String(ISSUE), '--whole');
    assert.equal(quick.code, 0, quick.stderr);

    const early = 4247;
    await approvablePlan(early, { home });
    for (const to of ['triaged', 'planned']) await transition(early, to, { home });
    const before = await inBranch('self-review', 'target', '--issue', String(early), '--whole');
    assert.equal(before.code, 1);
    assert.match(before.stderr, new RegExp(`issue ${early} is planned; the whole branch is reviewed before it is cut, from quickfix, plan-approved, implemented, validated, audited`));
  });

  test("is refused from another issue's tree", async () => {
    const foreign = await pdkit('self-review', 'target', '--issue', String(AUDITED), '--whole');
    assert.equal(foreign.code, 1);
    assert.match(foreign.stderr, new RegExp(`this tree is not DESKTOP-${AUDITED}'s`));
  });

  test('refuses a branch the grep fails, naming the task that owns each line', async () => {
    await writeFiles(branchTree, { [OWNED]: 'export function platform(): number {\n  return 3;\n}\n' });
    const sha = await commitAll(branchTree, 'feat(main): platform as a function');
    const before = (await readJournal({ issue: AUDITED, event: WHOLE_EVENTS.started }, { home })).length;

    const refused = await inBranch('self-review', 'target', '--issue', String(AUDITED), '--whole');
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, new RegExp(`maintainer-rules fails on ${sha.slice(0, 8)}: export function in packages/main ×1 \\(§6\\)\\.`));
    assert.match(refused.stderr, /^ {4}packages\/main\/src\/index\.ts: export function platform\(\): number \{ → T1$/m);
    assert.equal((await readJournal({ issue: AUDITED, event: WHOLE_EVENTS.started }, { home })).length, before, 'no round started');

    await nextAuditCommit(5);
    const fixed = await inBranch('self-review', 'target', '--issue', String(AUDITED), '--whole');
    assert.equal(fixed.code, 0, fixed.stderr);
    assert.match(fixed.stdout, /^grep: {4}none of the greppable maintainer rules hit$/m);
  });
});

// A base branch fetched before upstream merged its review skill has nothing to
// review against. The review refuses rather than falls back on a copy, and
// says how to get the skill.
describe('pdkit self-review target with no skill on the base branch', () => {
  const BARE = 4253;
  let bare;
  let bareTree;

  before(async () => {
    bare = await initRepo('pdkit-self-review-bare-');
    await writeFiles(bare, { 'README.md': 'x\n' });
    await commitAll(bare, 'chore: start');
    await seedReviewSkill(bare, { without: true });
    bareTree = await mkdtemp(join(tmpdir(), 'pdkit-self-review-bare-tree-'));
    await rm(bareTree, { recursive: true });
    await git(['worktree', 'add', '-b', `DESKTOP-${BARE}/fix`, bareTree, 'main'], bare);
    await writeFiles(bareTree, { 'fix.ts': 'export const fixed = true;\n' });
    await commitAll(bareTree, 'fix(main): a fix');
    assert.ok((await adopt(BARE, { home, state: 'quickfix', route: 'quickfix', reason: 'a fixture' })).ok);
  });

  after(async () => {
    await cleanup(bareTree, bare);
  });

  test('refuses, says how to fetch it, and starts no round', async () => {
    const refused = await pdkitIn(bareTree, 'self-review', 'target', '--issue', String(BARE), '--whole');
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /upstream\/main has no \.agents\/skills\/review-podman-desktop, so there are no rules to review against/);
    assert.match(refused.stderr, /run `git fetch upstream`/);
    assert.deepEqual(await readJournal({ issue: BARE, event: WHOLE_EVENTS.started }, { home }), []);
  });
});

/**
 * A two-task plan of the present shape, each task owning one file and listing
 * one test, with the task files and the ownership map.
 *
 * @param {number} issue
 * @param {{home: string, files: [string, string]}} options
 */
async function twoTaskPlan(issue, { home: where, files: [first, second] }) {
  const gated = (file) => `\`pnpm typecheck && pnpm exec eslint ${file} && pnpm test:main\``;
  const text = await render(
    'plan',
    {
      issue,
      requirementIds: 'R1, R2',
      e2eCoverage: 'no — a fixture',
      sliceCount: 2,
      context: `- \`${first}:1\` — the first file`,
      reuse: 'searched: `RunOptions` in packages -> 0',
      modes: 'none: a fixture',
      interfaces: 'none',
      tasks: [
        '### T1: the first file',
        '- Satisfies: R1',
        `- Owns: ${first}`,
        `- Done when: ${gated(first)}`,
        '- Intent: the first change (R1)',
        '',
        '### T2: the second file',
        '- Satisfies: R2',
        `- Owns: ${second}`,
        `- Done when: ${gated(second)}`,
        '- Intent: the second change (R2)',
      ].join('\n'),
      gates: '- T1, T2: typecheck, eslint on its file, test:main',
      spdx: 'no new files',
      schemas: 'no',
      extensionApi: 'no',
      scope: 'main',
      sliceHypothesis: 'S1 feat(extension-api), then S2 feat(main).',
      bodyMustDisclose: 'none',
      decisions: 'none',
    },
    { home: where },
  );
  const path = join(where, 'issues', String(issue), 'plan.md');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  await writeTask({ home: where, issue, id: 'T1', satisfies: ['R1'], owns: [first] });
  await writeTask({ home: where, issue, id: 'T2', satisfies: ['R2'], owns: [second] });
  await setOwns(issue, 'T1', [first], { home: where });
  await setOwns(issue, 'T2', [second], { home: where });
}

// A slice: the pull request is the slice's branch against the slice's base,
// and the review reads that, with the title and the body of that pull request.
describe('pdkit self-review target on a slice', () => {
  const SLICED = 4252;
  const API = 'packages/extension-api/src/api.ts';
  const EXEC = 'packages/main/src/exec.ts';
  let sliced;
  let slicedHome;
  let slicedTrees;

  const config = () => ({
    repo: { base_branch: 'main', package_manager: 'npm' },
    branches: { sliced: 'DESKTOP-{issue}/{index}-{slug}' },
    slicing: { layer_order: ['extension-api', 'main', 'ui', 'tests'], verify: { install: 'never' } },
    worktrees: { root: slicedTrees, copy_files: [] },
  });

  /** @param {...string} args */
  async function inSliced(...args) {
    try {
      const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], { cwd: sliced, env: { ...process.env, PDKIT_HOME: slicedHome }, encoding: 'utf8' });
      return { code: 0, stdout, stderr };
    } catch (error) {
      return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
    }
  }

  before(async () => {
    sliced = await initRepo('pdkit-self-review-sliced-');
    slicedHome = await mkdtemp(join(tmpdir(), 'pdkit-self-review-sliced-home-'));
    slicedTrees = join(sliced, '..', `${basename(sliced)}-trees`);
    await writeFile(
      join(slicedHome, 'config.yaml'),
      [
        'repo:',
        '  fork: me/podman-desktop',
        '  base_branch: main',
        '  package_manager: npm',
        'branches:',
        "  sliced: 'DESKTOP-{issue}/{index}-{slug}'",
        'slicing:',
        '  layer_order: [extension-api, main, ui, tests]',
        '  verify:',
        '    install: never',
        'worktrees:',
        `  root: '${slicedTrees}'`,
        '  copy_files: []',
        '',
      ].join('\n'),
    );

    await seedWorkspace(sliced);
    await commitAll(sliced, 'chore: seed');
    await seedReviewSkill(sliced);
    await git(['checkout', '-b', `DESKTOP-${SLICED}/work`], sliced);
    await writeFiles(sliced, {
      [API]: '// SPDX-License-Identifier: Apache-2.0\nexport interface RunOptions { env?: string }\n',
      [EXEC]: '// SPDX-License-Identifier: Apache-2.0\nexport function exec() {}\nexport const EXEC_VERSION = 2;\n',
    });
    await commitAll(sliced, 'feat: change set');

    for (let i = 0; i < 2; i += 1) assert.ok((await allocateRequirement(SLICED, { home: slicedHome })).ok);
    assert.ok((await freezeRequirements(SLICED, { home: slicedHome })).ok);
    await twoTaskPlan(SLICED, { home: slicedHome, files: [API, EXEC] });

    const facts = await slice.facts({ issue: SLICED, repoRoot: sliced, home: slicedHome, config: config(), packageMap: packageMap(sliced) });
    const stored = await slice.set({
      issue: SLICED,
      proposal: {
        slices: [
          { slug: 'api', title: 'add RunOptions', files: [API], baseSlice: null },
          { slug: 'exec', title: 'name the version', files: [EXEC], baseSlice: null },
        ],
      },
      facts,
      config: config(),
      home: slicedHome,
    });
    assert.equal(stored.ok, true, JSON.stringify(stored.problems));
    await slice.verifyAll({ issue: SLICED, repoRoot: sliced, home: slicedHome, config: config(), packageMap: packageMap(sliced) });
    await auditReviewed(SLICED, { home: slicedHome });
    await validationFinished(SLICED, { home: slicedHome });

    for (const to of ['triaged', 'planned', 'plan-approved', 'implemented', 'validated', 'audited', 'sliced', 'slices-approved']) {
      await transition(SLICED, to, { home: slicedHome, approvedBy: 'test' });
    }
    for (const [index, subject] of [[1, 'feat(extension-api): add RunOptions'], [2, 'feat(main): name the version']]) {
      const made = await slice.materialize({ issue: SLICED, index, repoRoot: sliced, subject, home: slicedHome, config: config() });
      assert.equal(made.ok, true, made.error);
    }
  });

  after(async () => {
    await cleanup(sliced, slicedHome, slicedTrees);
  });

  test('reads the slice against its base, with the title and the body of its pull request', async () => {
    const sliceBody = join(slicedHome, 'body-2.md');
    await writeFile(sliceBody, BODY);
    const second = await inSliced('self-review', 'target', '--issue', String(SLICED), '--slice', '2', '--title', 'feat(main): name the version', '--body', sliceBody);
    assert.equal(second.code, 0, second.stderr);
    assert.match(lineOf(second.stdout, 'target'), new RegExp(`^target: {2}the pull request of issue ${SLICED}, slice 2, before it is published`));
    assert.match(second.stdout, /^files: {3}1\n {2}packages\/main\/src\/exec\.ts$/m);
    assert.match(lineOf(second.stdout, 'save'), /upstream-review-slice-2\.md — /);

    const whole = await inSliced('self-review', 'target', '--issue', String(SLICED), '--whole');
    assert.equal(whole.code, 1);
    assert.match(whole.stderr, /the whole branch is reviewed before it is cut/);
  });
});
