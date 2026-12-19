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

// The session-start summary names the step `pdkit next` names.
//
// The summary is what a session opened after a phase, a fork or a compaction
// reads as the command to run; `pdkit next` is what a person types for the
// same answer, and `pdkit state` prints it under the record. The summary used
// to put its own context together — three of the reads `pdkit next` makes
// between phases, none with a task running — and named another step wherever
// one of the others applied: /pd:pr-status where `pdkit next` named
// /pd:pr-sync for a maintainer's rejection or a rebased branch, /pd:exec where
// a proposed amendment came first, /pd:audit where the review of the branch
// was still open.
//
// Each case puts on disk, in a $PDKIT_HOME of its own, what one rule of the
// machine reads, puts the issue's tree on its branch in a real repository, and
// holds four answers equal: the summary's `run` line between phases and with a
// task running, `pdkit next`, and `pdkit state`'s `run` line. Each case also
// says which rule it is for, so that one whose fixture stops reaching it fails
// instead of agreeing on the machine's bare line.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { start } from '../lib/active.js';
import { recordOutcome } from '../lib/diagnosis.js';
import { close as closeGate, open as openGate } from '../lib/gate.js';
import { handle } from '../lib/hooks/session-start.js';
import { append } from '../lib/journal.js';
import { markRevised } from '../lib/plan-review.js';
import { snapshot } from '../lib/plan-rounds.js';
import { recordDecisions } from '../lib/pr.js';
import { BODY_DEPENDENT, CHECK_IDS } from '../lib/preflight/index.js';
import { write as writePreflight } from '../lib/preflight/record.js';
import { record as recordReview } from '../lib/self-review.js';
import { adopt, allocateRequirement, transition } from '../lib/state.js';
import { skillReport } from './helpers/audit-review.js';
import { preflightGreen } from './helpers/preflight-evidence.js';
import { cleanup, commitAll, git, initRepo, writeFiles } from './helpers/repo-fixture.js';
import { seriesRecorded, validationFinished } from './helpers/validation-record.js';

const exec = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BIN = join(ROOT, 'bin', 'pdkit');

const ISSUE = 7301;
const FIX = `DESKTOP-${ISSUE}/fix`;
const READ_AT = '2026-12-01T10:00:00.000Z';

/**
 * The commits branches are placed on: the base, a pull request's head, a
 * commit past it, and a commit of the head's tree with another message — a
 * squash, which keeps what was validated. And for the cases after the cut, a
 * change that ships its e2e spec, and a fix made to it since.
 */
const sha = { base: '', head: '', ahead: '', squash: '', shipped: '', fixed: '' };

/** The head's tree, which a validation in a case ran on. */
let headTree = '';

/** The codified e2e spec, and the branch of the one slice that ships it. */
const SPEC = 'tests/playwright/src/specs/a.spec.ts';
const SLICE = `DESKTOP-${ISSUE}/1-a`;

/** The tree of the change that ships the spec, which a series in a case ran on. */
let shippedTree = '';

/** Text as a regular expression matches it, character for character. */
const literally = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let repo;
let linked;
const homes = [];

before(async () => {
  repo = await initRepo('pdkit-step-');
  await writeFiles(repo, { 'a.ts': 'export const a = 1;\n' });
  sha.base = await commitAll(repo, 'chore: base');
  await git(['checkout', '-q', '-b', 'work'], repo);
  await writeFiles(repo, { 'a.ts': 'export const a = 2;\n' });
  sha.head = await commitAll(repo, 'fix(main): a');
  await writeFiles(repo, { 'b.ts': 'export const b = 1;\n' });
  sha.ahead = await commitAll(repo, 'fix(main): b, not pushed');
  await git(['checkout', '-q', 'main'], repo);
  headTree = await git(['rev-parse', `${sha.head}^{tree}`], repo);
  sha.squash = await git(['commit-tree', headTree, '-p', sha.base, '-m', 'fix(main): a, squashed'], repo);

  await git(['checkout', '-q', '-b', 'shipped', 'main'], repo);
  await writeFiles(repo, { 'a.ts': 'export const a = 2;\n', [SPEC]: 'test("a", () => {});\n' });
  sha.shipped = await commitAll(repo, 'feat(main): a, and its e2e');
  await writeFiles(repo, { 'a.ts': 'export const a = 3;\n' });
  sha.fixed = await commitAll(repo, 'fix(main): a, as the reviewer asked');
  await git(['checkout', '-q', 'main'], repo);
  shippedTree = await git(['rev-parse', `${sha.shipped}^{tree}`], repo);

  // Between phases a session stands in the issue's tree, not the main
  // checkout, which is nobody's tree whatever branch it is on.
  linked = join(await realpath(tmpdir()), `pdkit-step-linked-${process.pid}`, 'issue-tree');
  await git(['worktree', 'add', '-q', '--detach', linked, 'main'], repo);
});

after(async () => {
  await git(['worktree', 'remove', '--force', linked], repo);
  await cleanup(repo, dirname(linked), ...homes);
});

/** Where a branch stands in the clone. */
const place = (branch, commit) => git(['update-ref', `refs/heads/${branch}`, commit], repo);

/** `pdkit` in the issue's tree, with the case's home. */
async function pdkit(home, ...args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], { cwd: linked, env: { ...process.env, PDKIT_HOME: home }, encoding: 'utf8' });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

/** The summary a session opened in the issue's tree is given. */
async function summary() {
  const decision = await handle({ cwd: linked }, { event: 'session-start', pluginRoot: ROOT });
  assert.equal(decision.block, false);
  return decision.message ?? '';
}

/** The summary's `run` line, or null when it has none. */
const runLine = (message) => /^ {2}run {5}: (.*)$/m.exec(message)?.[1] ?? null;

/**
 * Seed a fresh home with `seed`, which returns the branch the issue's tree is
 * on, and read every answer to what runs next: the summary between phases,
 * the summary with a task running, `pdkit next`, `pdkit state`.
 *
 * @param {(home: string) => Promise<string>} seed
 */
async function answers(seed) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'pdkit-step-home-')));
  homes.push(home);
  // The hook reads $PDKIT_HOME, as it does in the process the bridge starts.
  const saved = process.env.PDKIT_HOME;
  process.env.PDKIT_HOME = home;
  try {
    const branch = await seed(home);
    // HEAD is moved rather than checked out: what is read is where branches
    // stand, and an unborn branch is still the one `git branch --show-current`
    // names.
    await git(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], linked);
    try {
      const between = await summary();
      await start({ issue: ISSUE, taskId: 'T1', worktree: linked, session: null, home });
      const running = await summary();
      const [next, shown] = await Promise.all([pdkit(home, 'next', String(ISSUE)), pdkit(home, 'state', String(ISSUE))]);
      return { between, running, next, shown };
    } finally {
      await git(['update-ref', '--no-deref', 'HEAD', sha.base], linked);
    }
  } finally {
    process.env.PDKIT_HOME = saved;
  }
}

/** The issue directory in a home. */
const dir = (home) => join(home, 'issues', String(ISSUE));

/**
 * Adopt the issue at `state`, on the standard route unless one is given, with
 * the R-ID the work traces on a route that plans; `allocated: false` leaves
 * the set empty, as adoption itself does.
 */
async function adopted(home, state, route, { allocated = true } = {}) {
  const result = await adopt(ISSUE, { state, reason: 'a fixture', home, ...(route ? { route } : {}) });
  assert.equal(result.ok, true, result.error);
  if (allocated && route !== 'quickfix') assert.equal((await allocateRequirement(ISSUE, { home })).ok, true);
}

/** An open pull request as `pdkit pr refresh` leaves it, read on `head`. */
const open = (number, branch, head, over = {}) => ({
  number,
  slice: null,
  branch,
  state: 'open',
  refreshedAt: READ_AT,
  review: { decision: null, threadsOpen: 0, threadsTotal: 0, lastActivityAt: null },
  ci: { verdict: 'pass', checkedAt: READ_AT, head, jobs: [] },
  ...over,
});

async function pullRequests(home, prs) {
  await mkdir(dir(home), { recursive: true });
  await writeFile(join(dir(home), 'prs.json'), JSON.stringify({ issue: ISSUE, prs }));
}

/**
 * A graph of one slice, cut from the commit that ships the spec: `a.ts` and
 * the spec, on SLICE, with `pr` the pull request opened from it.
 */
async function cut(home, pr = null) {
  await mkdir(dir(home), { recursive: true });
  const slices = [{ index: 1, slug: 'a', branch: SLICE, title: 'a', baseSlice: null, files: ['a.ts', SPEC], layers: ['other'], requirements: [], whySeparate: 'all of it', selfJustifying: 'yes', verification: null, pr }];
  await writeFile(
    join(dir(home), 'slices.json'),
    JSON.stringify({ issue: ISSUE, strategy: 'prefer-independent', updatedAt: READ_AT, source: { base: 'main', ref: sha.shipped, refName: 'shipped', branch: 'shipped', repo: null }, hypothesis: null, slices }),
  );
}

/** The branches of a graph of two slices, `a.ts` and `b.ts`, apart from SLICE. */
const BELOW = `DESKTOP-${ISSUE}/1-below`;
const ABOVE = `DESKTOP-${ISSUE}/2-above`;

/**
 * A graph of two slices cut from `work`: `a.ts` on BELOW, opened as `below`,
 * #4001 unless told, and `b.ts` on ABOVE, opened as `above` or not at all,
 * stacked on the first when `stacked`.
 */
async function twoSlices(home, { stacked, below = 4001, above = null }) {
  await mkdir(dir(home), { recursive: true });
  const entry = (index, slug, branch, files, baseSlice, pr) => ({
    index, slug, branch, title: slug, baseSlice, files, layers: ['other'], requirements: [], whySeparate: 'apart', selfJustifying: 'yes', verification: null, pr,
  });
  const slices = [entry(1, 'below', BELOW, ['a.ts'], null, below), entry(2, 'above', ABOVE, ['b.ts'], stacked ? 1 : null, above)];
  await writeFile(
    join(dir(home), 'slices.json'),
    JSON.stringify({ issue: ISSUE, strategy: 'prefer-independent', updatedAt: READ_AT, source: { base: 'main', ref: sha.ahead, refName: 'work', branch: 'work', repo: null }, hypothesis: null, slices }),
  );
}

/** The line that names the validation for SLICE, ending on why its series does not stand. */
const seriesDue = (why) =>
  new RegExp(`^/pd:validate ${ISSUE} — slice #1 ships ${literally(SPEC)}, and no series of 3 green runs on record ran on its files as ${literally(SLICE)} has them: ${why}$`);

/** A maintainer's posted run of upstream's review skill, requesting changes on `commit`. */
const rejection = (commit) => ({
  decision: 'CHANGES_REQUESTED',
  threadsOpen: 0,
  threadsTotal: 0,
  lastActivityAt: READ_AT,
  agent: { verdict: 'rejected', verdictText: '❌ Rejected — 1 blocker(s)', derived: false, blockers: 1, nits: 0, questions: 0, commit, author: 'maintainer1', at: READ_AT, url: null, kind: 'review', state: 'CHANGES_REQUESTED' },
});

/** Amendment A1, proposed, replacing T2 — or adding and replacing nothing. */
function amendment(tasks) {
  return [
    `# AMENDMENT A1: DESKTOP-${ISSUE}`,
    '',
    '- Raised by: a validation finding',
    '- Date: 2026-12-01',
    '- Status: proposed',
    '',
    '## Requirements affected',
    '',
    '| R-ID | Change | Detail |',
    '|------|--------|--------|',
    '| R1 | unchanged | still the requirement |',
    '',
    '## Slices affected',
    ...(tasks ? ['### T3 (replaces T2): wiring again', '- Satisfies: R1', '- Owns: src/index.ts', '- Done when: `npx vitest run src/index.spec.ts`', '- After: T1'] : ['None.']),
    '',
    '## Why the original plan no longer holds',
    'It missed a path.',
    '',
  ].join('\n');
}

async function proposed(home, tasks) {
  await mkdir(join(dir(home), 'amendments'), { recursive: true });
  await writeFile(join(dir(home), 'amendments', 'A1.md'), amendment(tasks));
  await append({ issue: ISSUE, event: 'amendment-proposed', detail: 'A1 — awaiting approval' }, { home });
}

/** A two-task plan and its task files. */
async function plan(home) {
  await mkdir(join(dir(home), 'tasks'), { recursive: true });
  await writeFile(
    join(dir(home), 'plan.md'),
    [
      `# PLAN: DESKTOP-${ISSUE}`,
      '',
      '- Requirements: R1 (frozen on approval)',
      '',
      '## Tasks',
      '### T1: registry',
      '- Satisfies: R1',
      '- Owns: src/registry.ts',
      '- Done when: `npx vitest run src/registry.spec.ts`',
      '### T2: wiring',
      '- Satisfies: R1',
      '- Owns: src/index.ts',
      '- Done when: `npx vitest run src/index.spec.ts`',
      '- After: T1',
      '',
    ].join('\n'),
  );
  for (const [id, owns] of [
    ['T1', 'src/registry.ts'],
    ['T2', 'src/index.ts'],
  ]) {
    await writeFile(join(dir(home), 'tasks', `${id}.md`), [`# ${id}: a task`, '', `- Issue: ${ISSUE}`, '- Satisfies: R1', '', '## Owns', `- ${owns}`, ''].join('\n'));
  }
}

/** Round 1's report as the critic leaves it, and its decisions when there are any. */
const report = (...decisions) =>
  [
    `# PLAN REVIEW: DESKTOP-${ISSUE} — round 1`,
    '',
    '## A — must change before approval',
    '### A1. x',
    '',
    '## B — worth discussing',
    '### B1. y',
    '',
    ...(decisions.length > 0 ? ['## Operator decisions (round 1)', ...decisions, ''] : []),
  ].join('\n');

/** Upstream's review of the whole branch, recorded with one finding open. */
async function branchReviewOpen(home) {
  const result = await recordReview({
    issue: ISSUE,
    whole: true,
    sha: sha.head,
    report: skillReport({ commit: sha.head, findings: ['`packages/main/src/a.ts:3` — issue: an exported function nobody calls'] }),
    home,
  });
  assert.equal(result.ok, true, result.ok ? '' : result.error);
}

/** A full run of preflight on `head` of FIX, with `failed` failing. */
async function preflightRun(home, failed) {
  await writePreflight({
    issue: ISSUE,
    report: { ok: false, results: CHECK_IDS.map((id) => ({ id, status: id === failed ? 'fail' : 'pass', blocking: true, summary: 'a fixture' })) },
    context: { branch: FIX, slice: null, headSha: sha.head, baseInfo: { ref: 'main', sha: null }, prBody: '## What does this PR do?\n\nA fixture.\n' },
    bodyDependent: BODY_DEPENDENT,
    home,
  });
}

/**
 * One case per rule of the machine's nextSkill, and of the lines nextStep
 * writes from what lib/next-context.js reads: `rule` is the line the case is
 * for, `seed` puts on disk what it reads and returns the tree's branch.
 *
 * @type {Array<{name: string, rule: RegExp, seed: (home: string) => Promise<string>}>}
 */
const CASES = [
  // A proposed amendment comes before the phase, in every state its tasks run in.
  {
    name: 'a proposed amendment that adds tasks: its review in /pd:plan, before the phase',
    rule: new RegExp(`^/pd:plan ${ISSUE} — amendment A1 adds or replaces tasks: it is reviewed as a plan before you approve it$`),
    seed: async (home) => {
      await adopted(home, 'plan-approved');
      await proposed(home, true);
      return FIX;
    },
  },
  {
    name: 'a proposed amendment that adds no task: its approval, which is the person\'s',
    rule: new RegExp(`^pdkit amendment approve A1 --issue ${ISSUE} --by <you> — approval is yours; A1 adds and replaces no task`),
    seed: async (home) => {
      await adopted(home, 'implemented');
      await proposed(home, false);
      return FIX;
    },
  },
  // Two states whose next move is a decision, not a phase.
  {
    name: 'sliced: the approval of the graph',
    rule: new RegExp(`^pdkit state ${ISSUE} --to slices-approved — approval is yours`),
    seed: async (home) => {
      await adopted(home, 'sliced');
      return FIX;
    },
  },
  // `answered` names the close, and the product work after it: straight to a
  // plan over the R-IDs on record, or to triage, which allocates them.
  {
    name: 'answered with R-IDs: the close, once the reporter confirms, or /pd:plan for product work',
    rule: new RegExp(`^/pd:close ${ISSUE} — once the reporter confirms; back to /pd:plan ${ISSUE} if the answer implied product work$`),
    seed: async (home) => {
      await adopted(home, 'answered');
      return FIX;
    },
  },
  {
    name: 'answered with no R-ID: the close, or /pd:triage for product work',
    rule: new RegExp(
      `^/pd:close ${ISSUE} — once the reporter confirms; /pd:triage ${ISSUE} if the answer implied product work: ` +
        'no requirement is allocated for it, and triage settles its requirements and route$',
    ),
    seed: async (home) => {
      await adopted(home, 'answered', undefined, { allocated: false });
      return FIX;
    },
  },
  // Where /pd:plan resumes, and the approval after a revision that changed
  // nothing execution reads — the allocation before both, on a plan with none.
  {
    name: 'planned with no R-ID: the allocation, which the approval waits for',
    rule: new RegExp(
      `^pdkit ids requirement ${ISSUE} — no requirement is allocated, and the approval refuses an empty set: ` +
        'once for each requirement the plan lists, in its order$',
    ),
    seed: async (home) => {
      await adopted(home, 'planned', undefined, { allocated: false });
      await plan(home);
      return FIX;
    },
  },
  {
    name: 'planned, the review applied and nothing changed: the approval',
    rule: new RegExp(`^pdkit ids freeze ${ISSUE} && pdkit state ${ISSUE} --to plan-approved — approval is yours; the revision changed nothing in the plan$`),
    seed: async (home) => {
      await adopted(home, 'planned');
      await plan(home);
      await snapshot(ISSUE, { home });
      await writeFile(join(dir(home), 'plan-review.md'), report('- A1: rejected — covered', '- B1: accepted'));
      await markRevised(ISSUE, 1, { home });
      return FIX;
    },
  },
  {
    name: 'planned, the critic reported and nobody decided: the findings',
    rule: new RegExp(`^/pd:plan ${ISSUE} — the findings of review round 1 wait for your decisions`),
    seed: async (home) => {
      await adopted(home, 'planned');
      await plan(home);
      await append({ issue: ISSUE, event: 'planned' }, { home });
      await writeFile(join(dir(home), 'plan-review.md'), report());
      await append({ issue: ISSUE, event: 'plan-reviewed', detail: 'round-1 mode=full A=1 B=1 C=0' }, { home });
      return FIX;
    },
  },
  {
    name: 'planned, the decisions not applied: the revision',
    rule: new RegExp(`^/pd:plan ${ISSUE} — applies the operator decisions of review round 1`),
    seed: async (home) => {
      await adopted(home, 'planned');
      await plan(home);
      await writeFile(join(dir(home), 'plan-review.md'), report('- B1: accepted'));
      return FIX;
    },
  },
  // An open review of the whole branch goes back to where code is written,
  // and its fix moves the tree, so the validation runs again before the audit.
  {
    name: 'validated, the review of the branch open: /pd:exec, then the validation and the audit again',
    rule: new RegExp(`^/pd:exec ${ISSUE} — upstream's review of the branch left 1 finding\\(s\\) open on [0-9a-f]{8} .*: they are fixed there, then /pd:validate ${ISSUE} and /pd:audit ${ISSUE} again$`),
    seed: async (home) => {
      await adopted(home, 'validated');
      await branchReviewOpen(home);
      return FIX;
    },
  },
  // A validation stands for the tree it ran on.
  {
    name: 'validated, the validation of the tree the branch stands on: /pd:audit, saying so',
    rule: new RegExp(`^/pd:audit ${ISSUE} — the validation on record \\(pass\\) ran on tree [0-9a-f]{8}, where ${FIX} stands$`),
    seed: async (home) => {
      await adopted(home, 'validated');
      await place(FIX, sha.head);
      await validationFinished(ISSUE, { home, head: sha.head, tree: headTree, branch: FIX });
      return FIX;
    },
  },
  {
    name: 'validated, a squash since: the same tree at another commit, so /pd:audit',
    rule: new RegExp(`^/pd:audit ${ISSUE} — the validation on record \\(pass\\) ran on tree [0-9a-f]{8}, and ${FIX} stands on the same tree at [0-9a-f]{8}$`),
    seed: async (home) => {
      await adopted(home, 'validated');
      await place(FIX, sha.squash);
      await validationFinished(ISSUE, { home, head: sha.head, tree: headTree, branch: FIX });
      return FIX;
    },
  },
  {
    name: 'validated, the branch moved off the tree validated: /pd:validate, both trees',
    rule: new RegExp(`^/pd:validate ${ISSUE} — the validation ran on tree [0-9a-f]{8} at [0-9a-f]{8}, and ${FIX} stands on tree [0-9a-f]{8} at [0-9a-f]{8}: the code moved since$`),
    seed: async (home) => {
      await adopted(home, 'validated');
      await place(FIX, sha.ahead);
      await validationFinished(ISSUE, { home, head: sha.head, tree: headTree, branch: FIX });
      return FIX;
    },
  },
  {
    name: 'validated, the validation of this tree failed: a round of fixes in /pd:exec',
    rule: new RegExp(`^/pd:exec ${ISSUE} — the validation of tree [0-9a-f]{8} at [0-9a-f]{8} failed V2: a failure is a finding about the change, fixed there, then /pd:validate ${ISSUE} again$`),
    seed: async (home) => {
      await adopted(home, 'validated');
      await place(FIX, sha.head);
      await validationFinished(ISSUE, { home, head: sha.head, tree: headTree, branch: FIX });
      await validationFinished(ISSUE, { home, head: sha.head, tree: headTree, branch: FIX, failing: true });
      return FIX;
    },
  },
  {
    name: 'validated, no validation names a tree: /pd:validate',
    rule: new RegExp(`^/pd:validate ${ISSUE} — no validation on record names the tree it ran on, so none stands for the code on the branch$`),
    seed: async (home) => {
      await adopted(home, 'validated');
      return FIX;
    },
  },
  {
    name: 'a quickfix, the review of the branch open: /pd:quickfix',
    rule: new RegExp(`^/pd:quickfix ${ISSUE} — upstream's review of the branch left 1 finding\\(s\\) open on [0-9a-f]{8} .*they are fixed there$`),
    seed: async (home) => {
      await adopted(home, 'quickfix', 'quickfix');
      await branchReviewOpen(home);
      return FIX;
    },
  },
  // /pd:preflight moves no state: its run on record says which side of it a quickfix is.
  {
    name: 'a quickfix whose full preflight run stands: /pd:pr, naming the commit',
    rule: new RegExp(`^/pd:pr ${ISSUE} — a full preflight run found nothing that blocks on [0-9a-f]{8}, where ${FIX} stands$`),
    seed: async (home) => {
      await adopted(home, 'quickfix', 'quickfix');
      await place(FIX, sha.head);
      await preflightGreen(ISSUE, { home, head: sha.head, branch: FIX });
      return FIX;
    },
  },
  {
    name: 'a quickfix whose full run failed: /pd:preflight again, saying what failed',
    rule: new RegExp(`^/pd:preflight ${ISSUE} — the latest full run, on [0-9a-f]{8}, failed ${CHECK_IDS[0]}$`),
    seed: async (home) => {
      await adopted(home, 'quickfix', 'quickfix');
      await place(FIX, sha.head);
      await preflightRun(home, CHECK_IDS[0]);
      return FIX;
    },
  },
  // An open pull request: a maintainer's rejection, a branch that moved, the
  // dashboard, and what could not be compared.
  {
    name: "pr-open, a maintainer's rejection on the head: /pd:pr-sync for it",
    rule: /^\/pd:pr-sync 4001 — upstream's review skill, run by maintainer1, requested changes on [0-9a-f]{8}: 1 blocker\(s\)/,
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await place(FIX, sha.head);
      await pullRequests(home, [open(4001, FIX, sha.head, { review: rejection(sha.head) })]);
      return FIX;
    },
  },
  {
    name: 'pr-open, a branch that no longer stands where its pull request does: /pd:pr-sync, both commits',
    rule: new RegExp(`^/pd:pr-sync 4001 — ${FIX} no longer stands where #4001 does: [0-9a-f]{8} here, [0-9a-f]{8} on the pull request as read from GitHub 2026-12-01 10:00$`),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await place(FIX, sha.ahead);
      await pullRequests(home, [open(4001, FIX, sha.head)]);
      return FIX;
    },
  },
  {
    name: 'pr-open, the branch where its pull request stands: the dashboard',
    rule: /^\/pd:pr-status$/,
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await place(FIX, sha.head);
      await pullRequests(home, [open(4001, FIX, sha.head)]);
      return FIX;
    },
  },
  {
    name: 'pr-open, a branch the clone does not have: the dashboard, saying it was not compared',
    rule: new RegExp(`^/pd:pr-status — whether a branch waits for /pd:pr-sync is not known: DESKTOP-${ISSUE}/elsewhere was not read here$`),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await pullRequests(home, [open(4001, `DESKTOP-${ISSUE}/elsewhere`, sha.head)]);
      return FIX;
    },
  },
  {
    name: 'pr-open, a pull request with no head on record: the dashboard, with the refresh that reads one',
    rule: /^\/pd:pr-status — whether a branch waits for \/pd:pr-sync is not known: #4001 has no head on record \(pdkit pr refresh 4001\)$/,
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await place(FIX, sha.head);
      await pullRequests(home, [{ ...open(4001, FIX, null), ci: { verdict: 'pending', checkedAt: null, jobs: [] }, refreshedAt: null }]);
      return FIX;
    },
  },
  // A round of ours under way names its pull request.
  {
    name: 'review-in-progress, decisions kept in the round: /pd:pr-sync on their pull request',
    rule: /^\/pd:pr-sync 4001 — the round on #4001 is under way: its decisions were last kept \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await place(FIX, sha.head);
      await pullRequests(home, [open(4001, FIX, sha.head)]);
      const kept = await recordDecisions({ issue: ISSUE, number: 4001, lines: ['#1 · reviewer1, a.ts:3 → accept: rename it · recommended'], home });
      assert.equal(kept.ok, true);
      assert.equal((await transition(ISSUE, 'review-in-progress', { home, reason: 'review round on #4001: 1 decision(s) kept' })).ok, true);
      return FIX;
    },
  },
  {
    name: 'review-in-progress with none kept, a branch that moved: /pd:pr-sync on that pull request',
    rule: new RegExp(`^/pd:pr-sync 4001 — ${FIX} no longer stands where #4001 does`),
    seed: async (home) => {
      await adopted(home, 'review-in-progress');
      await place(FIX, sha.ahead);
      await pullRequests(home, [open(4001, FIX, sha.head)]);
      return FIX;
    },
  },
  {
    name: 'review-in-progress with none kept and nothing moved: the placeholder',
    rule: /^\/pd:pr-sync <pr>$/,
    seed: async (home) => {
      await adopted(home, 'review-in-progress');
      await place(FIX, sha.head);
      await pullRequests(home, [open(4001, FIX, sha.head)]);
      return FIX;
    },
  },
  // After the cut the slice's branch is the slice, and a series of the
  // codified e2e stands for it only where its files are as the branch has
  // them. Before a push no round of /pd:pr-sync makes, /pd:validate; a
  // maintainer's rejection, a round under way and an unpushed rebase first,
  // since /pd:pr-sync runs the e2e at its own preflight step.
  {
    name: 'slices-approved, a fix on the slice that ships the spec since its series: /pd:validate, before /pd:pr',
    rule: seriesDue('the latest, 3 green in a row on tree [0-9a-f]{8}, differs in a\\.ts'),
    seed: async (home) => {
      await adopted(home, 'slices-approved');
      await cut(home);
      await place(SLICE, sha.fixed);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: shippedTree });
      return SLICE;
    },
  },
  {
    name: 'slices-approved, the slice cut cleanly from the tree its series ran on: /pd:pr',
    rule: new RegExp(`^/pd:pr ${ISSUE}$`),
    seed: async (home) => {
      await adopted(home, 'slices-approved');
      await cut(home);
      await place(SLICE, sha.shipped);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: shippedTree });
      return SLICE;
    },
  },
  {
    name: 'slices-approved, the slice not cut yet and the runs naming no tree: /pd:validate, read against the commit it is cut from',
    rule: new RegExp(
      `^/pd:validate ${ISSUE} — slice #1 ships ${literally(SPEC)}, and no series of 3 green runs on record ran on its files as [0-9a-f]{8}, ` +
        'the commit the slices are cut from, has them: the 3 run\\(s\\) on record name no tree$',
    ),
    seed: async (home) => {
      await adopted(home, 'slices-approved');
      await cut(home);
      // Not cut: no branch of the slice in the clone, whatever a case before left.
      await git(['update-ref', '-d', `refs/heads/${SLICE}`], repo).catch(() => '');
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: null });
      return FIX;
    },
  },
  {
    name: 'preflight-green, a fix on the slice that ships the spec since its series: /pd:validate',
    rule: seriesDue('the latest, 3 green in a row on tree [0-9a-f]{8}, differs in a\\.ts'),
    seed: async (home) => {
      await adopted(home, 'preflight-green');
      await cut(home);
      await place(SLICE, sha.fixed);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: shippedTree });
      return SLICE;
    },
  },
  {
    name: 'pr-open, pushed, its files run by no series on record: /pd:validate, before the dashboard',
    rule: seriesDue('the latest, 3 green in a row on tree [0-9a-f]{8}, differs in a\\.ts'),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await cut(home, 4001);
      await place(SLICE, sha.fixed);
      await pullRequests(home, [open(4001, SLICE, sha.fixed, { slice: 1 })]);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: shippedTree });
      return SLICE;
    },
  },
  // The next slice to open ships the spec, and its series ran on a tree git
  // does not have: /pd:pr says the series was not read — and, as the next
  // slice's own line does, that the open pull request's branch was not either.
  {
    name: 'pr-open, the next slice ships the spec, its series not compared, and the open one\'s branch not read: /pd:pr says both',
    rule: new RegExp(
      `^/pd:pr ${ISSUE} — whether a series of ${literally(SPEC)} on record ran on slice #2's files as ${literally(`DESKTOP-${ISSUE}/2-ships`)} has them ` +
        `was not read here; whether a branch waits for /pd:pr-sync is not known: ${literally(`DESKTOP-${ISSUE}/1-elsewhere`)} was not read here$`,
    ),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await mkdir(dir(home), { recursive: true });
      const entry = (index, slug, files, pr) => ({
        index, slug, branch: `DESKTOP-${ISSUE}/${index}-${slug}`, title: slug, baseSlice: null, files, layers: ['other'], requirements: [], whySeparate: 'apart', selfJustifying: 'yes', verification: null, pr,
      });
      await writeFile(
        join(dir(home), 'slices.json'),
        JSON.stringify({
          issue: ISSUE,
          strategy: 'prefer-independent',
          updatedAt: READ_AT,
          source: { base: 'main', ref: sha.shipped, refName: 'shipped', branch: 'shipped', repo: null },
          hypothesis: null,
          slices: [entry(1, 'elsewhere', ['b.ts'], 4001), entry(2, 'ships', ['a.ts', SPEC], null)],
        }),
      );
      await place(`DESKTOP-${ISSUE}/2-ships`, sha.shipped);
      await pullRequests(home, [open(4001, `DESKTOP-${ISSUE}/1-elsewhere`, sha.head, { slice: 1 })]);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: 'f'.repeat(40) });
      return `DESKTOP-${ISSUE}/2-ships`;
    },
  },
  {
    name: 'pr-open, the pull request of the slice that ships the spec merged: nothing is asked of it',
    rule: /^\/pd:pr-status$/,
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await cut(home, 4001);
      await place(SLICE, sha.fixed);
      await pullRequests(home, [open(4001, SLICE, sha.fixed, { slice: 1, state: 'merged', mergedAt: READ_AT })]);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: shippedTree });
      return SLICE;
    },
  },
  // The slices of a graph from `pr-open`: the next one to open, and one on
  // the end of a slice whose pull request merged or closed, as `pr create`
  // would answer for it. One slice, open, is the dashboard as before.
  {
    name: 'pr-open, one slice, its pull request open: the dashboard, as before',
    rule: /^\/pd:pr-status$/,
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await cut(home, 4001);
      await place(SLICE, sha.shipped);
      await pullRequests(home, [open(4001, SLICE, sha.shipped, { slice: 1 })]);
      return SLICE;
    },
  },
  {
    name: 'pr-open, a second slice with no pull request: /pd:pr for it, which opens against main',
    rule: new RegExp(`^/pd:pr ${ISSUE} — slice #2 has no pull request yet, and opens against main$`),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await twoSlices(home, { stacked: false });
      await place(BELOW, sha.head);
      await pullRequests(home, [open(4001, BELOW, sha.head, { slice: 1 })]);
      return BELOW;
    },
  },
  {
    name: 'pr-open, a second slice still on the end of the first, which merged: /pd:resume',
    rule: new RegExp(
      `^/pd:resume ${ISSUE} — ${literally(ABOVE)} stands on [0-9a-f]{8}, where slice #1 ended, and #4001 merged: ` +
        'main does not have that commit, and the branch moves onto it past the merge$',
    ),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await twoSlices(home, { stacked: true });
      await place(BELOW, sha.head);
      await place(ABOVE, sha.ahead);
      await pullRequests(home, [open(4001, BELOW, sha.head, { slice: 1, state: 'merged', mergedAt: READ_AT })]);
      return ABOVE;
    },
  },
  {
    name: 'pr-open, a second slice on the end of the first, which closed without merging: /pd:slice, a new cut',
    rule: new RegExp(
      `^/pd:slice ${ISSUE} — slice #1's pull request #4001 closed without merging: its work will not land, and ${literally(ABOVE)} stands on it: ` +
        'what slice #2 carries is a new cut, approved again$',
    ),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await twoSlices(home, { stacked: true, above: 4002 });
      await place(BELOW, sha.head);
      await place(ABOVE, sha.ahead);
      await pullRequests(home, [
        open(4001, BELOW, sha.head, { slice: 1, state: 'closed', closedAt: READ_AT }),
        open(4002, ABOVE, sha.ahead, { slice: 2 }),
      ]);
      return ABOVE;
    },
  },
  // Not cut when the slice below closed: the cut approved stacks it on work
  // that will not land, and materialize refuses to cut it on main.
  {
    name: 'pr-open, a second slice not cut, stacked on the first, which closed without merging: /pd:slice, a new cut',
    rule: new RegExp(
      `^/pd:slice ${ISSUE} — slice #1's pull request #4001 closed without merging: its work will not land, and slice #2 is stacked on it, with no branch here: ` +
        'what slice #2 carries is a new cut, approved again$',
    ),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await twoSlices(home, { stacked: true });
      await place(BELOW, sha.head);
      await git(['update-ref', '-d', `refs/heads/${ABOVE}`], repo).catch(() => '');
      await pullRequests(home, [open(4001, BELOW, sha.head, { slice: 1, state: 'closed', closedAt: READ_AT })]);
      return BELOW;
    },
  },
  // A re-cut brings the issue back to `slices-approved` with its pull
  // requests, and `preflight-green` is a publish that stopped partway: both
  // name what the refusal to open the slice names, and otherwise /pd:pr as
  // before.
  {
    name: 'slices-approved, two slices and none opened: /pd:pr, as before',
    rule: new RegExp(`^/pd:pr ${ISSUE}$`),
    seed: async (home) => {
      await adopted(home, 'slices-approved');
      await twoSlices(home, { stacked: true, below: null });
      await place(BELOW, sha.head);
      await place(ABOVE, sha.ahead);
      return BELOW;
    },
  },
  {
    name: 'slices-approved after a re-cut, a second slice still on the end of the first, which merged: /pd:resume',
    rule: new RegExp(
      `^/pd:resume ${ISSUE} — ${literally(ABOVE)} stands on [0-9a-f]{8}, where slice #1 ended, and #4001 merged: ` +
        'main does not have that commit, and the branch moves onto it past the merge$',
    ),
    seed: async (home) => {
      await adopted(home, 'slices-approved');
      await twoSlices(home, { stacked: true });
      await place(BELOW, sha.head);
      await place(ABOVE, sha.ahead);
      await pullRequests(home, [open(4001, BELOW, sha.head, { slice: 1, state: 'merged', mergedAt: READ_AT })]);
      return ABOVE;
    },
  },
  {
    name: 'slices-approved after a re-cut, a second slice not cut, stacked on the first, which closed: /pd:slice',
    rule: new RegExp(
      `^/pd:slice ${ISSUE} — slice #1's pull request #4001 closed without merging: its work will not land, and slice #2 is stacked on it, with no branch here: ` +
        'what slice #2 carries is a new cut, approved again$',
    ),
    seed: async (home) => {
      await adopted(home, 'slices-approved');
      await twoSlices(home, { stacked: true });
      await place(BELOW, sha.head);
      await git(['update-ref', '-d', `refs/heads/${ABOVE}`], repo).catch(() => '');
      await pullRequests(home, [open(4001, BELOW, sha.head, { slice: 1, state: 'closed', closedAt: READ_AT })]);
      return BELOW;
    },
  },
  {
    name: 'preflight-green, two slices and none opened: /pd:pr, as before',
    rule: new RegExp(`^/pd:pr ${ISSUE}$`),
    seed: async (home) => {
      await adopted(home, 'preflight-green');
      await twoSlices(home, { stacked: true, below: null });
      await place(BELOW, sha.head);
      await place(ABOVE, sha.ahead);
      return BELOW;
    },
  },
  {
    name: 'preflight-green, a second slice still on the end of the first, which merged: /pd:resume',
    rule: new RegExp(
      `^/pd:resume ${ISSUE} — ${literally(ABOVE)} stands on [0-9a-f]{8}, where slice #1 ended, and #4001 merged: ` +
        'main does not have that commit, and the branch moves onto it past the merge$',
    ),
    seed: async (home) => {
      await adopted(home, 'preflight-green');
      await twoSlices(home, { stacked: true });
      await place(BELOW, sha.head);
      await place(ABOVE, sha.ahead);
      await pullRequests(home, [open(4001, BELOW, sha.head, { slice: 1, state: 'merged', mergedAt: READ_AT })]);
      return ABOVE;
    },
  },
  // A publish that stopped after its push: the token half spent — its TTL
  // ends the token, or a session start in the issue's tree revokes it, and
  // the journal keeps the spend — and no pull request on record for the
  // slice. Finishing it comes before a round on the open pull request, whose
  // branch moved here.
  {
    name: "pr-open, a second slice's publish under way, the first slice's branch moved: /pd:pr for the publish first",
    rule: new RegExp(
      `^/pd:pr ${ISSUE} — slice #2's publish is under way: the gate let a push of ${literally(ABOVE)} through \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}, ` +
        'and no pull request on record opens from it; it opens against main$',
    ),
    seed: async (home) => {
      await adopted(home, 'preflight-green');
      await twoSlices(home, { stacked: false });
      await place(BELOW, sha.ahead);
      await place(ABOVE, sha.head);
      await pullRequests(home, [open(4001, BELOW, sha.head, { slice: 1 })]);
      assert.equal((await openGate({ issue: ISSUE, branch: ABOVE, home })).ok, true);
      assert.equal((await closeGate({ branch: ABOVE, kind: 'push' }, { home, use: 'push' })).ok, true);
      assert.equal((await transition(ISSUE, 'pr-open', { home, reason: '#4001 updated' })).ok, true);
      return ABOVE;
    },
  },
  // The same stop on an issue with one branch to open — a graph of one slice,
  // or none, as on the quickfix route — where no publish under way was read:
  // the line was the state's bare /pd:pr, the next /pd:pr started over, and
  // the squash of its step 2 moved the branch the fork holds as pushed.
  // `publish` earns preflight-green before its token, so that is the state
  // such a stop leaves the issue in, on the quickfix route too.
  {
    name: "preflight-green, one slice, its publish stopped after its push: /pd:pr for it, as for a slice of several",
    rule: new RegExp(
      `^/pd:pr ${ISSUE} — slice #1's publish is under way: the gate let a push of ${literally(SLICE)} through \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}, ` +
        'and no pull request on record opens from it; it opens against main$',
    ),
    seed: async (home) => {
      await adopted(home, 'preflight-green');
      await cut(home);
      await place(SLICE, sha.shipped);
      assert.equal((await openGate({ issue: ISSUE, branch: SLICE, home })).ok, true);
      assert.equal((await closeGate({ branch: SLICE, kind: 'push' }, { home, use: 'push' })).ok, true);
      return SLICE;
    },
  },
  {
    name: "preflight-green, the quickfix route, its publish stopped after its push: /pd:pr for it, the issue's own",
    rule: new RegExp(
      `^/pd:pr ${ISSUE} — its publish is under way: the gate let a push of ${literally(FIX)} through \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}, ` +
        'and no pull request on record opens from it; it opens against main$',
    ),
    seed: async (home) => {
      await adopted(home, 'preflight-green', 'quickfix');
      await place(FIX, sha.head);
      assert.equal((await openGate({ issue: ISSUE, branch: FIX, home })).ok, true);
      assert.equal((await closeGate({ branch: FIX, kind: 'push' }, { home, use: 'push' })).ok, true);
      return FIX;
    },
  },
  // What stays: a push to an open pull request — publish --pr — half spends
  // its token as well, and the branch has its pull request on record. So do
  // the live issues that hold one. A pull request on record with no branch
  // could be the one a branch seems to lack, and nothing is named over it.
  {
    name: 'pr-open, the quickfix route, a push to its open pull request: the dashboard, as before',
    rule: /^\/pd:pr-status$/,
    seed: async (home) => {
      await adopted(home, 'preflight-green', 'quickfix');
      await place(FIX, sha.head);
      await pullRequests(home, [open(4001, FIX, sha.head)]);
      assert.equal((await openGate({ issue: ISSUE, branch: FIX, home })).ok, true);
      assert.equal((await closeGate({ branch: FIX, kind: 'push' }, { home, use: 'push' })).ok, true);
      assert.equal((await transition(ISSUE, 'pr-open', { home, reason: '#4001 updated' })).ok, true);
      return FIX;
    },
  },
  {
    name: 'pr-open, one slice, a push to its open pull request: the dashboard, as before',
    rule: /^\/pd:pr-status$/,
    seed: async (home) => {
      await adopted(home, 'preflight-green');
      await cut(home, 4001);
      await place(SLICE, sha.shipped);
      await pullRequests(home, [open(4001, SLICE, sha.shipped, { slice: 1 })]);
      assert.equal((await openGate({ issue: ISSUE, branch: SLICE, home })).ok, true);
      assert.equal((await closeGate({ branch: SLICE, kind: 'push' }, { home, use: 'push' })).ok, true);
      assert.equal((await transition(ISSUE, 'pr-open', { home, reason: '#4001 updated' })).ok, true);
      return SLICE;
    },
  },
  {
    name: 'pr-open, no graph, a pull request on record with no branch and a push half spent: the dashboard, as before',
    rule: /^\/pd:pr-status$/,
    seed: async (home) => {
      await adopted(home, 'preflight-green', 'quickfix');
      await place(FIX, sha.head);
      await pullRequests(home, [open(4001, null, sha.head)]);
      assert.equal((await openGate({ issue: ISSUE, branch: FIX, home })).ok, true);
      assert.equal((await closeGate({ branch: FIX, kind: 'push' }, { home, use: 'push' })).ok, true);
      assert.equal((await transition(ISSUE, 'pr-open', { home, reason: '#4001 updated' })).ok, true);
      return FIX;
    },
  },
  {
    name: "pr-open, a maintainer's rejection and a series due: the rejection first",
    rule: /^\/pd:pr-sync 4001 — upstream's review skill, run by maintainer1, requested changes on [0-9a-f]{8}: 1 blocker\(s\)/,
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await cut(home, 4001);
      await place(SLICE, sha.fixed);
      await pullRequests(home, [open(4001, SLICE, sha.fixed, { slice: 1, review: rejection(sha.fixed) })]);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: shippedTree });
      return SLICE;
    },
  },
  {
    name: 'pr-open, a rebase not pushed and a series due: /pd:pr-sync, which runs the e2e at its preflight',
    rule: new RegExp(`^/pd:pr-sync 4001 — ${literally(SLICE)} no longer stands where #4001 does: [0-9a-f]{8} here, [0-9a-f]{8} on the pull request`),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await cut(home, 4001);
      await place(SLICE, sha.fixed);
      await pullRequests(home, [open(4001, SLICE, sha.shipped, { slice: 1 })]);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: shippedTree });
      return SLICE;
    },
  },
  {
    name: 'review-in-progress, a round under way and a series due: the round first',
    rule: /^\/pd:pr-sync 4001 — the round on #4001 is under way: its decisions were last kept \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
    seed: async (home) => {
      await adopted(home, 'pr-open');
      await cut(home, 4001);
      await place(SLICE, sha.fixed);
      await pullRequests(home, [open(4001, SLICE, sha.fixed, { slice: 1 })]);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: shippedTree });
      const kept = await recordDecisions({ issue: ISSUE, number: 4001, lines: ['#1 · reviewer1, a.ts:1 → accept: a is 3 · recommended'], home });
      assert.equal(kept.ok, true);
      assert.equal((await transition(ISSUE, 'review-in-progress', { home, reason: 'review round on #4001: 1 decision(s) kept' })).ok, true);
      return SLICE;
    },
  },
  {
    name: 'preflight-green, a proposed amendment and a series due: the amendment first',
    rule: new RegExp(`^/pd:plan ${ISSUE} — amendment A1 adds or replaces tasks: it is reviewed as a plan before you approve it$`),
    seed: async (home) => {
      await adopted(home, 'preflight-green');
      await proposed(home, true);
      await cut(home);
      await place(SLICE, sha.fixed);
      await seriesRecorded(ISSUE, { home, spec: SPEC, tree: shippedTree });
      return SLICE;
    },
  },
  // Triage again after a rework, an escalation or a quickfix route cleared
  // before any code, a diagnosis before a bug's plan, and the quickfix route.
  {
    name: 'a rework triage has not read: /pd:triage',
    rule: new RegExp(`^/pd:triage ${ISSUE} — the review rejected the approach`),
    seed: async (home) => {
      await adopted(home, 'pr-open');
      assert.equal((await transition(ISSUE, 'triaged', { home, reason: 'rework: the approach was refused' })).ok, true);
      return FIX;
    },
  },
  {
    name: 'an escalation triage has not run after: /pd:triage, for the requirements',
    rule: new RegExp(`^/pd:triage ${ISSUE} — the quickfix was escalated: the requirements are derived from the issue, .*their R-IDs allocated, and the route chosen again$`),
    seed: async (home) => {
      await adopted(home, 'quickfix', 'quickfix');
      assert.equal((await transition(ISSUE, 'triaged', { home, reason: 'escalated from quickfix' })).ok, true);
      return FIX;
    },
  },
  {
    name: 'an escalation, then triage again with its route: /pd:plan',
    rule: new RegExp(`^/pd:plan ${ISSUE}$`),
    seed: async (home) => {
      await adopted(home, 'quickfix', 'quickfix');
      assert.equal((await transition(ISSUE, 'triaged', { home, reason: 'escalated from quickfix' })).ok, true);
      assert.equal((await allocateRequirement(ISSUE, { home })).ok, true);
      assert.equal((await transition(ISSUE, 'triaged', { home, route: 'standard', reason: 'the requirements from the issue; Q1 decided' })).ok, true);
      return FIX;
    },
  },
  {
    name: 'a quickfix route cleared before any code, triage not run since: /pd:triage, for the route',
    rule: new RegExp(`^/pd:triage ${ISSUE} — the quickfix route was cleared with no code written: the route is chosen again, and R-IDs are allocated on the new one$`),
    seed: async (home) => {
      assert.equal((await transition(ISSUE, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' })).ok, true);
      assert.equal((await transition(ISSUE, 'triaged', { home, reason: 'planned after all' })).ok, true);
      return FIX;
    },
  },
  {
    name: 'a quickfix route cleared, then triage again with its route: /pd:plan',
    rule: new RegExp(`^/pd:plan ${ISSUE}$`),
    seed: async (home) => {
      assert.equal((await transition(ISSUE, 'triaged', { home, route: 'quickfix', reason: 'a one-line fix' })).ok, true);
      assert.equal((await transition(ISSUE, 'triaged', { home, reason: 'planned after all' })).ok, true);
      assert.equal((await allocateRequirement(ISSUE, { home })).ok, true);
      assert.equal((await transition(ISSUE, 'triaged', { home, route: 'standard', reason: 'R1 from the issue; Q1 decided' })).ok, true);
      return FIX;
    },
  },
  {
    name: 'triaged with no R-ID allocated: /pd:triage, for the requirements a plan traces',
    rule: new RegExp(`^/pd:triage ${ISSUE} — no requirement is allocated, and a plan traces each task to one: triage allocates the R-IDs in its record step$`),
    seed: async (home) => {
      await adopted(home, 'triaged', undefined, { allocated: false });
      return FIX;
    },
  },
  {
    name: 'a triaged bug with no diagnosis: /pd:diagnose',
    rule: new RegExp(`^/pd:diagnose ${ISSUE} — a bug, and nothing has reproduced it yet`),
    seed: async (home) => {
      assert.equal((await allocateRequirement(ISSUE, { home })).ok, true);
      assert.equal((await transition(ISSUE, 'triaged', { home, route: 'standard' })).ok, true);
      await writeFile(join(dir(home), 'issue.md'), `# ISSUE ${ISSUE}: a title\n\n- Route: standard\n- Nature: bug\n`);
      return FIX;
    },
  },
  // The answer was given: what brings the bug back to triage is the product
  // work the answer implied, and that is planned, not answered again.
  {
    name: 'a bug answered after its diagnosis, back for the product work: /pd:plan, not /pd:diagnose',
    rule: new RegExp(`^/pd:plan ${ISSUE}$`),
    seed: async (home) => {
      assert.equal((await allocateRequirement(ISSUE, { home })).ok, true);
      assert.equal((await transition(ISSUE, 'triaged', { home, route: 'standard', reason: 'R1; Q1 decided' })).ok, true);
      await writeFile(join(dir(home), 'issue.md'), `# ISSUE ${ISSUE}: a title\n\n- Route: standard\n- Nature: bug\n`);
      const recorded = await recordOutcome({ issue: ISSUE, outcome: 'out-of-repo', values: { reported: 'q', cause: { text: 'the client against an older machine' } }, home });
      assert.equal(recorded.ok, true);
      await mkdir(join(dir(home), 'validation'), { recursive: true });
      await writeFile(join(dir(home), 'validation', 'V1.md'), '# RECEIPT V1\n');
      assert.equal((await transition(ISSUE, 'answered', { home, reason: 'version skew' })).ok, true);
      assert.equal((await transition(ISSUE, 'triaged', { home, route: 'standard', reason: 'warn on the skew; Q1 decided' })).ok, true);
      return FIX;
    },
  },
  {
    name: 'triaged on the quickfix route: /pd:quickfix',
    rule: new RegExp(`^/pd:quickfix ${ISSUE}$`),
    seed: async (home) => {
      assert.equal((await transition(ISSUE, 'triaged', { home, route: 'quickfix' })).ok, true);
      return FIX;
    },
  },
  // Otherwise the skill each state advances by, which no fact changes.
  ...[
    ['triaged', `/pd:plan ${ISSUE}`],
    ['plan-approved', `/pd:exec ${ISSUE}`],
    ['implemented', `/pd:validate ${ISSUE}`],
    ['audited', `/pd:slice ${ISSUE}`],
    ['quickfix', `/pd:preflight ${ISSUE}`],
    ['slices-approved', `/pd:pr ${ISSUE}`],
    ['preflight-green', `/pd:pr ${ISSUE}`],
  ].map(([state, line]) => ({
    name: `${state}, nothing else on record: ${line}`,
    rule: new RegExp(`^${line}$`),
    seed: async (/** @type {string} */ home) => {
      await adopted(home, state, state === 'quickfix' ? 'quickfix' : undefined);
      return FIX;
    },
  })),
];

describe('the session-start summary names the step pdkit next names', () => {
  for (const { name, rule, seed } of CASES) {
    test(name, async () => {
      const { between, running, next, shown } = await answers(seed);
      assert.equal(next.code, 0, next.stderr);
      assert.equal(shown.code, 0, shown.stderr);
      const line = next.stdout.trimEnd().split('\n').at(-1) ?? '';

      assert.match(line, rule, 'the case reaches the rule it is for');
      assert.equal(runLine(between), line, 'the summary between phases');
      assert.match(running, /^ {2}task {4}: T1 /m, 'a task runs in the tree');
      assert.equal(runLine(running), line, 'the summary with a task running');
      assert.equal(/^ {2}run {10}: (.*)$/m.exec(shown.stdout)?.[1], line, 'pdkit state');
    });
  }
});

// The summary is never lost to a fact it cannot read: its step falls back to
// the one the machine names from the state alone, as it was when the summary
// read none of them, and a line says so, since the bare step would claim the
// facts were read. `pdkit next` reads the same facts, and says what failed
// instead of naming a step.
test('a fact that will not read leaves the step to the machine alone, and the summary says so', async () => {
  const { between, running, next } = await answers(async (home) => {
    await adopted(home, 'pr-open');
    await writeFile(join(dir(home), 'prs.json'), '{ not json');
    return FIX;
  });

  const unread = /^ {2}facts {3}: not read — .*prs\.json: the pull request record is not readable JSON; the step above is named from the state alone$/m;
  for (const [when, message] of [
    ['between phases', between],
    ['with a task running', running],
  ]) {
    assert.equal(runLine(message), '/pd:pr-status', when);
    assert.match(message, unread, when);
  }
  assert.notEqual(next.code, 0);
  assert.match(next.stderr, /^pdkit next: .*prs\.json: the pull request record is not readable JSON\n$/);
});
