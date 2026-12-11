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

// Tests for lib/artefacts.js.
//
// Two halves. The parser has to read back what render.js writes, so the fixture
// is a plan in the shape the template produces rather than a convenient one.
// checkPlan is the mechanical review, and every case here is a failure section
// 4 says gets a plan redone — the point of putting them in code is that a grep
// cannot be talked out of finding them.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ANSWER_SECTIONS,
  TASK_PARTS,
  addPlanTasks,
  amendmentCoverageProblems,
  amendmentTaskProblems,
  amendmentTaskValues,
  checkPlan,
  codeIn,
  disclosuresFor,
  parseAmendment,
  parsePlan,
  parseTask,
  requirementRows,
  setAmendmentStatus,
  setPlanRequirements,
  setTaskStatus,
  taskParts,
  testsIn,
  textChecks,
  withdrawalOf,
  withdrawnStatus,
  sectionsCited,
} from '../lib/artefacts.js';
import { render } from '../lib/render.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * A plan in template shape, with the pieces a case needs replaced.
 *
 * @param {{requirements?: string, e2e?: string, context?: string, tasks?: string, sliceHypothesis?: string, decisions?: string}} [over]
 */
function plan(over = {}) {
  return [
    '# PLAN: DESKTOP-4610',
    '',
    `- Requirements: ${over.requirements ?? 'R1, R2'} (frozen on approval)`,
    `- e2e coverage: ${over.e2e ?? 'no — a one-line fix on a route where e2e is off'}`,
    '- Slice hypothesis: 1 slices',
    '',
    '## Context',
    '<!-- Every point cites file:line. -->',
    over.context ?? '- `packages/main/src/plugin/container-registry.ts:559` — the offending line',
    '',
    '## Frozen interfaces',
    '```ts',
    'none',
    '```',
    '',
    '## Tasks',
    over.tasks ??
      [
        '### T1: join the command arguments',
        '- Satisfies: R1',
        '- Owns: packages/main/src/plugin/container-registry.ts',
        '- Done when: `pnpm test:main -- container-registry.spec.ts`',
        '- Steps:',
        '  1. Replace Command[0] with Command.join(" ")',
        '',
        '### T2: cover it with a test',
        '- Satisfies: R2',
        '- Owns: packages/main/src/plugin/container-registry.spec.ts',
        '- Done when: `pnpm test:main -- container-registry.spec.ts`',
        '- Steps:',
        '  1. Add a case with three arguments',
      ].join('\n'),
    '',
    '## Upstream compliance',
    '- SPDX headers needed: no new files',
    '- Schemas touched: no',
    '- `extension-api.d.ts` touched: no',
    '- Commit scope: main',
    '',
    '## Slice hypothesis',
    over.sliceHypothesis ?? 'One slice: the fix and its test ship together.',
    '',
    '## Open decisions',
    over.decisions ?? 'none',
    '',
  ].join('\n');
}

describe('parsePlan', () => {
  test('reads the header, the tasks and the sections', () => {
    const parsed = parsePlan(plan());

    assert.equal(parsed.issue, 4610);
    assert.deepEqual(parsed.requirements, ['R1', 'R2']);
    assert.match(parsed.e2eCoverage, /^no —/);
    assert.equal(parsed.tasks.length, 2);
    assert.equal(parsed.needsDecision, false);
    assert.match(parsed.sliceHypothesis, /One slice/);
  });

  test('a task carries its ownership, its requirements and its command', () => {
    const [task] = parsePlan(plan()).tasks;

    assert.equal(task.id, 'T1');
    assert.equal(task.title, 'join the command arguments');
    assert.deepEqual(task.satisfies, ['R1']);
    assert.deepEqual(task.owns, ['packages/main/src/plugin/container-registry.ts']);
    assert.equal(task.command, 'pnpm test:main -- container-registry.spec.ts');
  });

  // The guidance in a template is written for whoever fills it in. A parser
  // that read it back would find every rule the comment describes stated as
  // though it had been followed.
  test('template comments are not read as content', () => {
    const parsed = parsePlan(plan({ tasks: '<!-- ### T9: a task that only exists in a comment -->\n### T1: real\n- Satisfies: R1\n- Owns: a.ts\n- Done when: `x`' }));

    assert.deepEqual(parsed.tasks.map((task) => task.id), ['T1']);
  });

  // What `Owns` says when a task writes nothing. Split on its comma, this
  // sentence became two paths that match no file, and every rule downstream
  // read the task as owning two files nobody could find (18835).
  test('an ownership written as prose is no files, not two of them', () => {
    const parsed = parsePlan(
      plan({ tasks: ['### T1: whole-suite gate', '- Satisfies: R1', '- Owns: (none — verification only, writes no files)', '- Done when: `pnpm test`'].join('\n') }),
    );

    assert.deepEqual(parsed.tasks[0].owns, []);
  });

  test('an empty plan parses to an empty plan rather than throwing', () => {
    const parsed = parsePlan('');

    assert.equal(parsed.issue, null);
    assert.deepEqual(parsed.tasks, []);
  });
});

// A task's Context, Steps and Notes moved out of plan.md into its task file:
// written in both, every revision edited two places and every review compared
// them. Plans approved before the move keep the old shape until they are done,
// and nothing that reads the header may tell the two apart — not plan check,
// not the order exec follows, not the ownership a stop report is checked
// against.
describe('the two shapes of a task block', () => {
  /** The header both shapes share. */
  const HEADER = [
    '### T1: join the command arguments',
    '- Satisfies: R1',
    '- Owns: packages/main/src/plugin/container-registry.ts',
    '- Done when: `pnpm test:main -- container-registry.spec.ts`',
  ];
  const T2 = ['### T2: cover it with a test', '- Satisfies: R2', '- Owns: packages/main/src/plugin/container-registry.spec.ts', '- Done when: `pnpm test:main -- container-registry.spec.ts`', '- After: T1', '- Slice: S1'];

  /** What the template writes now: the header and one sentence. */
  const INDEX = [
    ...HEADER,
    '- Slice: S1',
    '- Intent: run the command a container was created with, not only its first word (R1).',
    '',
    ...T2,
    '- Intent: pin R1 with a three-argument case.',
  ].join('\n');

  /**
   * What it wrote before: Steps and Context in the block, an indented line in
   * each shaped like a field — which belongs to the step or the context it is
   * in, not to the task.
   */
  const INLINE = [
    ...HEADER,
    '- Slice: S1',
    '- Steps:',
    '  1. Replace Command[0] with Command.join(" ")',
    '     - Owns: nothing new, the line is already T1\'s',
    '- Context:',
    '  - `packages/main/src/plugin/container-registry.ts:559` — the offending line',
    '  - Done when: is read off the spec, see `container-registry.spec.ts:40`',
    '',
    ...T2,
    '- Steps:',
    '  1. Add a case with three arguments',
  ].join('\n');

  const header = (task) => [task.id, task.title, task.satisfies, task.owns, task.command, task.after, task.slice];

  test('read the same header, and the same order', () => {
    const index = parsePlan(plan({ tasks: INDEX })).tasks;
    const inline = parsePlan(plan({ tasks: INLINE })).tasks;

    assert.deepEqual(index.map(header), inline.map(header));
    assert.deepEqual(index.map(header), [
      ['T1', 'join the command arguments', ['R1'], ['packages/main/src/plugin/container-registry.ts'], 'pnpm test:main -- container-registry.spec.ts', [], 'S1'],
      ['T2', 'cover it with a test', ['R2'], ['packages/main/src/plugin/container-registry.spec.ts'], 'pnpm test:main -- container-registry.spec.ts', ['T1'], 'S1'],
    ]);
  });

  test('the index carries the intent and no body; the inline shape carries its body', () => {
    const [index] = parsePlan(plan({ tasks: INDEX })).tasks;
    const [inline] = parsePlan(plan({ tasks: INLINE })).tasks;

    assert.equal(index.intent, 'run the command a container was created with, not only its first word (R1).');
    assert.deepEqual([index.steps, index.context, index.notes], ['', '', '']);

    assert.equal(inline.intent, '');
    assert.equal(inline.steps, '1. Replace Command[0] with Command.join(" ")\n   - Owns: nothing new, the line is already T1\'s');
    assert.match(inline.context, /^- `packages\/main\/src\/plugin\/container-registry\.ts:559`[^\n]*\n- Done when: is read off the spec/);
  });

  test('plan check passes on both', async () => {
    for (const tasks of [INDEX, INLINE]) {
      const result = await checkPlan({ plan: parsePlan(plan({ tasks })), content: plan({ tasks }) });
      assert.deepEqual(result.problems, [], tasks.slice(0, 40));
    }
  });
});

describe('parseTask', () => {
  const file = [
    '# T1: join the command arguments',
    '',
    '- Issue: 4610',
    '- Satisfies: R1',
    '- Status: in progress',
    '- Attempts: 1',
    '',
    '## Owns',
    'packages/main/src/plugin/container-registry.ts',
    'packages/main/src/plugin/container-registry.spec.ts',
    '',
    '## Done when',
    '```bash',
    'pnpm test:main -- container-registry.spec.ts',
    '```',
    'Expected: 1 passed',
    '',
    '## Context',
    'line 559, not 684 as the issue says',
    '',
    '## Steps',
    '1. Replace Command[0]',
    '',
    '## Notes',
    '',
  ].join('\n');

  test('reads the fields the hooks and the receipt writer need', () => {
    const task = parseTask(file);

    assert.equal(task.id, 'T1');
    assert.equal(task.issue, 4610);
    assert.deepEqual(task.satisfies, ['R1']);
    assert.equal(task.command, 'pnpm test:main -- container-registry.spec.ts');
    assert.equal(task.expected, '1 passed');
  });

  // This list is what `pdkit task sync` puts into state.json for the pre-write
  // hook, so the task file is the authority on what a task may write.
  test('the Owns section is a list of paths, one per line', () => {
    assert.deepEqual(parseTask(file).owns, [
      'packages/main/src/plugin/container-registry.ts',
      'packages/main/src/plugin/container-registry.spec.ts',
    ]);
  });

  // The task file is what `pdkit task sync` writes state.json from, so this is
  // where the sentence turned into ownership: `"T8": ["(none — verification
  // only", "writes no files)"]` in the record the pre-write hook reads, and a
  // non-empty list everywhere anything asked (18834 and 18835, both of them).
  test('an Owns section that says none owns nothing, and says so as an empty list', () => {
    const gate = file.replace(/## Owns\n[\s\S]*?\n\n/, '## Owns\n(none — verification only, writes no files)\n\n');

    assert.deepEqual(parseTask(gate).owns, []);
  });

  // Two runs of the same skill wrote this section two ways: bare paths one day,
  // ``- `path` `` bullets the next. The bullet was already stripped and the code
  // span was not, so `task sync` stored entries that match no file — and the
  // pre-write hook refused a write to a file it named as owned in the same
  // breath. Every task, every file, on 18832.
  test('markdown decoration around a path is stripped, bullet and code span alike', () => {
    const decorated = file.replace(
      /## Owns\n[\s\S]*?\n\n/,
      '## Owns\n' +
        '- `packages/main/src/plugin/container-registry.ts`\n' +
        '- `packages/main/src/plugin/container-registry.spec.ts`\n\n',
    );

    assert.deepEqual(parseTask(decorated).owns, [
      'packages/main/src/plugin/container-registry.ts',
      'packages/main/src/plugin/container-registry.spec.ts',
    ]);
  });
});

describe('checkPlan', () => {
  /** @param {object} [over] */
  const check = (over) => checkPlan({ plan: parsePlan(plan(over)) });

  test('a plan that follows the rules passes', async () => {
    const result = await check();

    assert.equal(result.ok, true, JSON.stringify(result.problems));
  });

  // A negative claim about the codebase has no file:line to cite, so the
  // location rule let it through with nothing behind it. A field missed past
  // the end of a cut read, or searched under another project's name, arrives
  // as exactly this line.
  test('an absence citing neither a place nor a search is refused', async () => {
    const result = await check({ context: '- The extension API has no field for the URL scheme.' });

    assert.equal(result.ok, false);
    assert.deepEqual(
      result.problems.map((problem) => problem.check),
      ['absence'],
    );
    assert.match(result.problems[0].detail, /searched: <query> in <where> -> 0/);
  });

  test('an absence that cites its search, or the place it was read in, passes', async () => {
    const searched = await check({
      context: '- The extension API has no field for the URL scheme. searched: git grep -i "scheme|protocol" packages/extension-api -> 0',
    });
    const located = await check({ context: '- `event-store.ts:134-178`: `performUpdate` has no `catch`.' });

    assert.equal(searched.ok, true, JSON.stringify(searched.problems));
    assert.equal(located.ok, true, JSON.stringify(located.problems));
  });

  // The failure the pre-write hook cannot catch and the whole ownership model
  // depends on: if two tasks claim a file, they cannot run in parallel and the
  // hook will refuse whichever of them writes second.
  test('two tasks claiming the same file is refused', async () => {
    const result = await check({
      tasks: [
        '### T1: one',
        '- Satisfies: R1',
        '- Owns: packages/main/src/plugin/container-registry.ts',
        '- Done when: `pnpm test:main`',
        '',
        '### T2: two',
        '- Satisfies: R2',
        '- Owns: packages/main/src/plugin/container-registry.ts',
        '- Done when: `pnpm test:main`',
      ].join('\n'),
    });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.check === 'exclusive-owns'));
  });

  test('a pattern that swallows another task’s file is refused too', async () => {
    const result = await check({
      tasks: [
        '### T1: one',
        '- Satisfies: R1',
        '- Owns: packages/main/**',
        '- Done when: `pnpm test:main`',
        '',
        '### T2: two',
        '- Satisfies: R2',
        '- Owns: packages/main/src/plugin/container-registry.ts',
        '- Done when: `pnpm test:main`',
      ].join('\n'),
    });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.check === 'exclusive-owns'));
  });

  test('“Done when” written as prose is refused', async () => {
    const result = await check({
      tasks: ['### T1: one', '- Satisfies: R1, R2', '- Owns: a.ts', '- Done when: the dropdown works correctly'].join('\n'),
    });

    assert.equal(result.ok, false);
    const problem = result.problems.find((entry) => entry.check === 'done-when');
    assert.match(problem.detail, /works correctly/);
  });

  test('a requirement with no task is refused', async () => {
    const result = await check({
      tasks: ['### T1: one', '- Satisfies: R1', '- Owns: a.ts', '- Done when: `x`'].join('\n'),
    });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.check === 'coverage' && problem.detail.startsWith('R2')));
  });

  // 18835: T8 was the whole-suite gate, the only task claiming R7, R8 and R15,
  // and it writes nothing by design. The rule it used to break is the one that
  // pushed two runs into writing a sentence where paths go.
  test('a task that owns nothing but runs something is a verification, and passes', async () => {
    const result = await check({
      requirements: 'R1, R2',
      tasks: [
        '### T1: the change itself',
        '- Satisfies: R1',
        '- Owns: packages/main/src/plugin/container-registry.ts',
        '- Done when: `pnpm test:main`',
        '',
        '### T2: whole-suite gate',
        '- Satisfies: R2',
        '- Owns: (none — verification only, writes no files)',
        '- Done when: `pnpm typecheck && pnpm test:unit`',
      ].join('\n'),
    });

    assert.equal(result.ok, true, JSON.stringify(result.problems));
  });

  test('a task with no requirement is refused', async () => {
    const result = await check({
      requirements: 'R1',
      tasks: ['### T1: one', '- Satisfies: R1', '- Owns: a.ts', '- Done when: `x`', '', '### T2: two', '- Owns: b.ts', '- Done when: `y`'].join('\n'),
    });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.check === 'satisfies'));
  });

  // The other half of the pair above: writing nothing is a shape a plan may
  // take, running nothing is not. A task that does neither does nothing.
  test('a task that owns nothing and runs nothing is refused', async () => {
    const result = await check({
      requirements: 'R1',
      tasks: ['### T1: one', '- Satisfies: R1', '- Done when: it looks right'].join('\n'),
    });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.check === 'owns'));
  });

  test('an unanswered decision blocks the plan', async () => {
    const result = await check({ decisions: '[NEEDS DECISION] which theme tokens to reuse' });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.check === 'decisions'));
  });

  test('e2e coverage left undecided blocks the plan', async () => {
    const result = await check({ e2e: '' });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.check === 'e2e'));
  });

  test('a missing slice hypothesis blocks the plan', async () => {
    const result = await check({ sliceHypothesis: '' });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.check === 'slice-hypothesis'));
  });

  // Judgment, not a defect: a task touching four files is a conversation.
  test('more than three files per task is a warning, not a refusal', async () => {
    const result = await check({
      requirements: 'R1',
      tasks: ['### T1: one', '- Satisfies: R1', '- Owns: a.ts, b.ts, c.ts, d.ts', '- Done when: `x`'].join('\n'),
    });

    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.ok(result.warnings.some((warning) => warning.check === 'owns'));
  });

  test('the plan is checked against the allocated requirement set when there is one', async () => {
    const result = await checkPlan({
      plan: parsePlan(plan()),
      record: { requirements: { ids: ['R1', 'R2', 'R3'], frozen: true } },
    });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.detail.includes('R3')));
  });

  // The freeze flag is not the trigger, and the test above was named as if it
  // were. Freezing happens at plan approval, so a check that waited for it would
  // be inert during the only phase that writes a plan. On 18832 a replan
  // introduced R9 for work moved into scope; had it been written into the plan
  // without `pdkit ids requirement` allocating it, this is what refuses it —
  // before anybody approves, not after.
  test('and against an unfrozen set too, because that is when a plan is written', async () => {
    const invented = await checkPlan({
      plan: parsePlan(plan({ requirements: 'R1, R2, R9' })),
      record: { requirements: { ids: ['R1', 'R2'], frozen: false } },
    });

    assert.equal(invented.ok, false);
    assert.ok(
      invented.problems.some((problem) => problem.check === 'requirements' && problem.detail.includes('R9')),
      JSON.stringify(invented.problems),
    );
  });

  // An empty set is a set. The check read one as no record at all, and a plan
  // over R1 and R2 passed on an issue that had allocated nothing: frozen
  // empty and approved, it traced to nothing, and every reader of the set
  // after it — the audit's trace, the pull request's table — read nothing.
  test('and against an empty set, on every route that plans and on a record with no route', async () => {
    for (const route of ['standard', 'multi-slice', 'redo', null]) {
      const result = await checkPlan({ plan: parsePlan(plan()), record: { route, requirements: { ids: [], frozen: false } } });

      assert.equal(result.ok, false, String(route));
      const found = result.problems.filter((problem) => problem.check === 'requirements');
      assert.equal(found.length, 1, `one line, not one per R-ID: ${JSON.stringify(found)}`);
      assert.match(found[0].detail, /^the issue has no R-ID allocated, so the plan's R1, R2 trace to nothing on record: /);
      assert.match(found[0].detail, /`pdkit ids requirement`, in triage's record step/);
    }
  });

  // The quickfix route allocates no R-IDs, tracing by issue number; and a
  // record not given, or one that carries no set, has none to read.
  test('but not on the quickfix route, nor without a set to check against', async () => {
    for (const record of [{ route: 'quickfix', requirements: { ids: [], frozen: false } }, { route: 'standard' }, undefined]) {
      const result = await checkPlan({ plan: parsePlan(plan()), record });
      assert.equal(result.ok, true, `${JSON.stringify(record)}: ${JSON.stringify(result.problems)}`);
    }
  });

  test('a dropped section is reported when the content is given', async () => {
    const withoutContext = plan().replace(/## Context[\s\S]*?\n## Frozen/, '## Frozen');
    const result = await checkPlan({ plan: parsePlan(withoutContext), content: withoutContext });

    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.check === 'sections' && problem.detail.includes('Context')));
  });
});

// An amendment is the one artefact whose status a command has to change after
// the fact. Everything else here is written once and read back; this one records
// a decision that is taken later, by a person, and the file has to agree with it.
describe('parseAmendment', () => {
  const amendment = (status = 'proposed') => `# AMENDMENT A2: DESKTOP-4670

- Raised by: validation finding — local reproduction on macOS     <!-- review thread, upstream drift -->
- Date: 2026-08-06
- Status: ${status}        <!-- proposed | approved | rejected -->

## What changed upstream or in review
The instrumentation fired twice, and both reports are false positives.
`;

  test('reads the id, the issue, what raised it and its status', () => {
    const parsed = parseAmendment(amendment());

    assert.equal(parsed.id, 'A2');
    assert.equal(parsed.issue, 4670);
    assert.equal(parsed.date, '2026-08-06');
    assert.equal(parsed.status, 'proposed');
    assert.match(parsed.source, /validation finding/);
  });

  // The template puts a comment after the value on that line. Reading it as part
  // of the status is how `proposed <!-- proposed | approved | rejected -->`
  // becomes a status nothing matches.
  test('the trailing template comment is not part of the status', () => {
    assert.equal(parseAmendment(amendment('approved')).status, 'approved');
  });

  test('a file that is not an amendment parses to empty rather than throwing', () => {
    const parsed = parseAmendment('# PLAN: DESKTOP-1\n\nnothing here\n');

    assert.equal(parsed.id, '');
    assert.equal(parsed.issue, null);
    assert.equal(parsed.status, '');
  });
});

describe('setAmendmentStatus', () => {
  const amendment = `# AMENDMENT A1: DESKTOP-4670

- Raised by: a reviewer
- Date: 2026-08-06
- Status: proposed        <!-- proposed | approved | rejected -->

## Why the original plan no longer holds
The maintainer runs AdGuard, so the telemetry lines prove nothing.
`;

  test('replaces the status and nothing else', () => {
    const next = setAmendmentStatus(amendment, 'approved');

    assert.equal(parseAmendment(next).status, 'approved');
    // Everything a person wrote by hand is the record. Re-rendering from the
    // template would need values nobody kept, and would drop exactly this.
    assert.match(next, /The maintainer runs AdGuard/);
    assert.match(next, /<!-- proposed \| approved \| rejected -->/);
    assert.equal(next.split('\n').length, amendment.split('\n').length);
  });

  test('a status outside the vocabulary is refused', () => {
    assert.equal(setAmendmentStatus(amendment, 'superseded'), null);
    assert.equal(setAmendmentStatus(amendment, 'APPROVED'), null);
  });

  // Null rather than an appended line: a caller told "written" about a file with
  // no status line would report a decision the file does not carry.
  test('a file with no status line returns null instead of gaining one', () => {
    assert.equal(setAmendmentStatus('# AMENDMENT A1: DESKTOP-1\n\nno status here\n', 'approved'), null);
  });
});

// The table `amendment approve` applies to a frozen requirement set. On 18915 A1
// said R7 and R8 were added and R2, R4, R6 left the set, and nothing read that:
// the record kept R1–R6 for twenty hours. The rows are copied from that file.
describe('parseAmendment: Requirements affected', () => {
  const amendment = (rows) => `# AMENDMENT A1: DESKTOP-4620

- Raised by: validation finding
- Date: 2026-10-18
- Status: proposed        <!-- proposed | approved | rejected -->

## Requirements affected
<!-- New R-IDs continue the existing numbering.
     | R9 | added | in a comment, and not a row | -->

| R-ID | Change | Detail |
|------|--------|--------|
${rows}

## Slices affected
| R99 | added | under the next heading, and not this table's |
`;

  const A1 = [
    '| R7 | added | Once the quit chain has started, no `before-quit` may let the app proceed. |',
    '| R8 | added | Unit tests in index.spec.ts. |',
    '| R2, R6 | withdrawn | Close-handler ordering guarded against H1. IDs are kept, not renumbered. |',
    '| R4 | superseded by R8 | R8 covers the path that failed. |',
    // The trailing empty cell is in the real file.
    '| R1, R3, R5 | unchanged | R5 stands as written except for R7. | |',
  ].join('\n');

  test('reads every row, several IDs to a cell, and nothing outside the section', () => {
    const rows = parseAmendment(amendment(A1)).requirements;

    assert.deepEqual(
      rows.map(({ ids, change, by, problem }) => ({ ids, change, by, problem })),
      [
        { ids: ['R7'], change: 'added', by: null, problem: null },
        { ids: ['R8'], change: 'added', by: null, problem: null },
        { ids: ['R2', 'R6'], change: 'withdrawn', by: null, problem: null },
        { ids: ['R4'], change: 'superseded', by: 'R8', problem: null },
        { ids: ['R1', 'R3', 'R5'], change: 'unchanged', by: null, problem: null },
      ],
    );
    assert.equal(rows[4].detail, 'R5 stands as written except for R7.');
  });

  test('says which line each row is on, comments counted', () => {
    const text = amendment(A1);
    const rows = parseAmendment(text).requirements;

    assert.equal(text.split('\n')[rows[3].line - 1], '| R4 | superseded by R8 | R8 covers the path that failed. |');
  });

  test('every word of the vocabulary, in any case, with code spans', () => {
    const rows = parseAmendment(
      amendment(['| `R1` | Added | x |', '| R2 | WITHDRAWN. | x |', '| R3 | unchanged | x |', '| R4 | replaced by `R1` | x |', '| R5 | Superseded by r1 | x |'].join('\n')),
    ).requirements;

    assert.deepEqual(
      rows.map((row) => [row.ids.join(), row.change, row.by]),
      [
        ['R1', 'added', null],
        ['R2', 'withdrawn', null],
        ['R3', 'unchanged', null],
        ['R4', 'replaced', 'R1'],
        ['R5', 'superseded', 'R1'],
      ],
    );
    assert.ok(rows.every((row) => row.problem === null));
  });

  // Not guessed at. "dropped" probably means withdrawn, and "probably" is not a
  // standard for removing a requirement from a frozen set.
  test('a word outside the vocabulary is returned unrecognized, with what it said', () => {
    const [row] = parseAmendment(amendment('| R2 | dropped | not needed after all |')).requirements;

    assert.equal(row.change, null);
    assert.deepEqual(row.ids, ['R2']);
    assert.equal(row.wrote, 'dropped');
    assert.match(row.problem, /"dropped" is not a change/);
  });

  test('so is "superseded" with nothing to supersede it', () => {
    const [row] = parseAmendment(amendment('| R4 | superseded | by the new tests |')).requirements;

    assert.equal(row.change, null);
    assert.ok(row.problem);
  });

  test('an R-ID cell that is not R-IDs is a problem, not an empty row', () => {
    const rows = parseAmendment(amendment(['| {{rid}} | added | the template, unfilled |', '|  | added | nothing |'].join('\n'))).requirements;

    assert.match(rows[0].problem, /"\{\{rid\}\}" is not an R-ID/);
    assert.match(rows[1].problem, /empty/);
  });

  test('an amendment with no such section has no rows', () => {
    assert.deepEqual(parseAmendment('# AMENDMENT A2: DESKTOP-4670\n\n- Status: proposed\n').requirements, []);
  });

  // The template renders from these, and the parser has to read back exactly
  // what was rendered — or the table gets finished by hand again.
  test('requirementRows round-trips through the parser, pipes and newlines included', () => {
    const rendered = requirementRows([
      { rid: ['R2', 'R6'], change: 'withdrawn', detail: 'a | b\nc' },
      { rid: 'R7', change: 'added', detail: 'new' },
    ]);
    const rows = parseAmendment(amendment(rendered)).requirements;

    assert.deepEqual(rows.map((row) => row.ids), [['R2', 'R6'], ['R7']]);
    assert.equal(rows[0].detail, 'a | b c');
    assert.ok(rows.every((row) => row.problem === null));
  });
});

describe('setPlanRequirements', () => {
  test('rewrites the line to the live set and names the amendments, nothing else', () => {
    const before = plan({ requirements: 'R1, R2' });
    const after = setPlanRequirements(before, ['R1', 'R3'], ['A1']);

    assert.equal(parsePlan(after).requirements.join(), 'R1,R3');
    assert.match(after, /^- Requirements: R1, R3 \(frozen on approval\) \(amended by A1\)$/m);
    assert.equal(after.split('\n').length, before.split('\n').length);
  });

  // `(frozen on approval)` is fixed text of the template, and validateSections
  // reports a plan without it as missing a section.
  test('the plan still has every section its template asks for', async () => {
    const after = setPlanRequirements(plan(), ['R1', 'R2'], ['A1', 'A2']);
    const result = await checkPlan({ plan: parsePlan(after), content: after });

    assert.ok(!result.problems.some((problem) => problem.check === 'sections'), JSON.stringify(result.problems));
  });

  test('a plan with no Requirements line returns null instead of gaining one', () => {
    assert.equal(setPlanRequirements('# PLAN: DESKTOP-1\n', ['R1'], ['A1']), null);
  });
});

// The tasks section of an A1 from a live run, abridged only in the long lines.
// The shape is the point: free text, two task blocks whose headings carry
// `(replaces …)`, and a heading after them that is not a task.
const A1_TASKS = [
  '# AMENDMENT A1: DESKTOP-4620',
  '',
  '- Raised by: validation finding',
  '- Date: 2026-10-18',
  '- Status: approved        <!-- proposed | approved | rejected -->',
  '',
  '## Requirements affected',
  '| R-ID | Change | Detail |',
  '|------|--------|--------|',
  '| R7 | added | a second before-quit is vetoed |',
  '',
  '## Slices affected',
  'Still 1 slice. T2/T3 (mainWindow.ts, updater.ts) are NOT shipped; they are replaced by:',
  '',
  '### T5 (replaces T2 and T3): the before-quit handler outlives the first quit request',
  '- Satisfies: R1, R7, R8',
  '- Owns: packages/main/src/index.ts, packages/main/src/index.spec.ts',
  '- Done when: `npx vitest run packages/main/src/index.spec.ts && npx eslint packages/main/src/index.ts` -> exit 0; test count = baseline + 4',
  '- Steps:',
  '  1. index.ts (:65-82): replace `app.once(\'before-quit\', ...)` with `app.on(...)`.',
  '  2. index.spec.ts: add the four R8 tests.',
  '',
  "### T6 (replaces T4's gate): whole-change gate, close handler and updater untouched",
  '- Satisfies: R5, R7',
  '- Owns: (none, verification only)',
  '- Done when: `pnpm typecheck:main && echo R5-OK` -> exit 0, last line `R5-OK`',
  '',
  '### Validation (manual, by /pd:validate): rebuild vN-1 with T5 and run 20 attempts.',
  '',
  '## Why the original plan no longer holds',
  '### T9: not a task — outside the section',
  '',
].join('\n');

describe('the tasks of an amendment', () => {
  test('are read from "Slices affected" by the plan parser, with what they replace', () => {
    const amendment = parseAmendment(A1_TASKS);

    assert.deepEqual(
      amendment.tasks.map((task) => [task.id, task.replaces, task.satisfies, task.owns, task.command]),
      [
        ['T5', ['T2', 'T3'], ['R1', 'R7', 'R8'], ['packages/main/src/index.ts', 'packages/main/src/index.spec.ts'], 'npx vitest run packages/main/src/index.spec.ts && npx eslint packages/main/src/index.ts'],
        ['T6', ['T4'], ['R5', 'R7'], [], 'pnpm typecheck:main && echo R5-OK'],
      ],
    );
    assert.equal(amendment.tasks[0].title, 'the before-quit handler outlives the first quit request');
    assert.equal(amendment.tasks[0].steps, "1. index.ts (:65-82): replace `app.once('before-quit', ...)` with `app.on(...)`.\n2. index.spec.ts: add the four R8 tests.");
    assert.deepEqual(amendment.unreadTasks, []);
  });

  test('a heading that starts like a task and is not in the shape is returned, not skipped', () => {
    const amendment = parseAmendment(A1_TASKS.replace('### T6 (replaces T4\'s gate):', '### T6 — replaces T4 —'));

    assert.deepEqual(amendment.tasks.map((task) => task.id), ['T5']);
    assert.equal(amendment.unreadTasks.length, 1);
    assert.match(amendmentTaskProblems({ amendment })[0], /"### T6 — replaces T4 — whole-change gate.*" in "Slices affected" is not a task heading/);
  });

  test('an amendment without the section has no tasks and no problems', () => {
    const amendment = parseAmendment('# AMENDMENT A2: DESKTOP-1\n\n- Status: proposed\n');
    assert.deepEqual([amendment.tasks, amendment.unreadTasks], [[], []]);
  });

  test('problems: no command, a requirement outside the set, a withdrawn task the plan lacks, and a file still owned', () => {
    const plan = parsePlan(
      ['# PLAN: DESKTOP-4620', '', '- Requirements: R1', '', '## Tasks', '### T1: x', '- Satisfies: R1', '- Owns: packages/main/src/index.ts', '- Done when: `true`', '', '### T2: y', '- Satisfies: R1', '- Owns: a.ts', '- Done when: `true`', ''].join('\n'),
    );
    const amendment = parseAmendment(A1_TASKS.replace('- Done when: `pnpm typecheck:main && echo R5-OK` -> exit 0, last line `R5-OK`', '- Done when: the gate passes'));

    const problems = amendmentTaskProblems({ amendment, plan, requirements: ['R1', 'R7', 'R8'] });

    assert.ok(problems.includes('T6 has no executable "Done when": "the gate passes"'), problems.join('\n'));
    assert.ok(problems.includes('T6 satisfies R5, which is not in the requirement set once A1 applies'));
    assert.ok(problems.includes('T3 is withdrawn by A1, and the plan has no T3'));
    assert.ok(problems.some((problem) => /T1 and T5 both claim packages\/main\/src\/index\.ts/.test(problem)), problems.join('\n'));
  });
});

describe('amendmentCoverageProblems', () => {
  const PLAN = parsePlan(
    ['# PLAN: DESKTOP-4640', '', '- Requirements: R1, R2', '', '## Tasks', '### T1: x', '- Satisfies: R1', '- Owns: a.ts', '- Done when: `true`', '', '### T2: y', '- Satisfies: R2', '- Owns: b.ts', '- Done when: `true`', ''].join('\n'),
  );
  const amendment = (tasks) => ({ id: 'A3', tasks, unreadTasks: [], requirements: [] });
  const task = (id, satisfies, replaces = []) => ({ id, title: id, satisfies, owns: [], command: 'true', doneWhen: '`true`', steps: '', replaces, block: '' });

  test('an added requirement with no task is reported', () => {
    assert.deepEqual(amendmentCoverageProblems({ amendment: amendment([]), plan: PLAN, before: ['R1', 'R2'], after: ['R1', 'R2', 'R3'] }), ['R3']);
  });

  test('an added requirement a new task satisfies is not', () => {
    assert.deepEqual(amendmentCoverageProblems({ amendment: amendment([task('T3', ['R3'])]), plan: PLAN, before: ['R1', 'R2'], after: ['R1', 'R2', 'R3'] }), []);
  });

  test('withdrawing the only task behind a requirement orphans it', () => {
    assert.deepEqual(amendmentCoverageProblems({ amendment: amendment([task('T3', ['R1'], ['T2'])]), plan: PLAN, before: ['R1', 'R2'], after: ['R1', 'R2'] }), ['R2']);
  });

  // Not this amendment's doing, so not this amendment's refusal.
  test('a requirement already uncovered before it is left alone', () => {
    assert.deepEqual(amendmentCoverageProblems({ amendment: amendment([]), plan: PLAN, before: ['R1', 'R2', 'R9'], after: ['R1', 'R2', 'R9'] }), []);
  });
});

describe('a plan with replaced tasks', () => {
  const PLAN = [
    '# PLAN: DESKTOP-4620',
    '',
    '- Requirements: R1, R7 (frozen on approval) (amended by A1)',
    '- e2e coverage: no — manual',
    '',
    '## Tasks',
    '### T2: updater marks an update-quit',
    '- Satisfies: R2',
    '- Owns: packages/main/src/plugin/updater.ts',
    '- Done when: `npx vitest run updater.spec.ts`',
    '',
    '### T5 (replaces T2): the before-quit handler outlives the first quit request',
    '- Satisfies: R1, R7',
    '- Owns: packages/main/src/plugin/updater.ts',
    '- Done when: `npx vitest run index.spec.ts`',
    '',
    '## Slice hypothesis',
    'One slice.',
    '',
  ].join('\n');

  test('the replaced task knows what replaced it', () => {
    const tasks = parsePlan(PLAN).tasks;
    assert.deepEqual(tasks.map((task) => [task.id, task.replaces, task.replacedBy]), [['T2', [], 'T5'], ['T5', ['T2'], null]]);
  });

  // On 18915 the hand-copied T5/T6 were not read at all, and plan check said
  // R7 had no task while T2 cited a withdrawn R2.
  test('plan check leaves the replaced task out: no withdrawn requirement cited, no shared file', async () => {
    const result = await checkPlan({ plan: parsePlan(PLAN), record: { requirements: { ids: ['R1', 'R7'], frozen: true } } });
    assert.deepEqual(result.problems, []);
  });

  test('a task the record holds as withdrawn is left out the same way', async () => {
    const plan = parsePlan(PLAN.replace('### T5 (replaces T2):', '### T5:'));
    const without = await checkPlan({ plan, record: { requirements: { ids: ['R1', 'R7'], frozen: true } } });
    assert.ok(without.problems.some((problem) => problem.check === 'exclusive-owns'));

    const withdrawn = await checkPlan({ plan, record: { requirements: { ids: ['R1', 'R7'], frozen: true }, withdrawn: { T2: {} } } });
    assert.deepEqual(withdrawn.problems, []);
  });

  test('addPlanTasks puts the blocks the plan lacks at the end of "## Tasks", and only those', () => {
    const tasks = parseAmendment(A1_TASKS).tasks;
    const result = addPlanTasks(PLAN.replace('### T5 (replaces T2): the before-quit', '### T5 (replaces T2 and T3): the before-quit'), tasks);

    assert.deepEqual(result.added, ['T6']);
    assert.match(result.text, /R5-OK`\n\n## Slice hypothesis/);
    assert.deepEqual(parsePlan(result.text).tasks.map((task) => task.id), ['T2', 'T5', 'T6']);
    assert.deepEqual(addPlanTasks(result.text, tasks).added, []);
    assert.equal(addPlanTasks('# PLAN: DESKTOP-1\n', tasks), null);
  });

  // The task file is rendered from the same block; a second copy of the steps
  // in plan.md is one more place the next revision has to keep in step.
  test('addPlanTasks adds a block\'s header and leaves its Steps and Context to the task file', () => {
    const tasks = parseAmendment(A1_TASKS.replace('  2. index.spec.ts: add the four R8 tests.', '  2. index.spec.ts: add the four R8 tests.\n- Context:\n  - `index.ts:65` — the handler')).tasks;
    const result = addPlanTasks(PLAN.replace(/### T5[\s\S]*?\n\n## Slice/, '## Slice'), tasks);

    assert.deepEqual(result.added, ['T5', 'T6']);
    assert.doesNotMatch(result.text, /- Steps:|- Context:|app\.once|index\.ts:65/);
    assert.match(result.text, /### T5 \(replaces T2 and T3\): the before-quit handler outlives the first quit request\n- Satisfies: R1, R7, R8\n- Owns: [^\n]+\n- Done when: [^\n]+\n\n### T6/);
    const [, t5] = parsePlan(result.text).tasks;
    assert.deepEqual([t5.id, t5.replaces, t5.command], ['T5', ['T2', 'T3'], 'npx vitest run packages/main/src/index.spec.ts && npx eslint packages/main/src/index.ts']);
  });

  test('the task file an amendment\'s block renders carries the block\'s Steps, Context and Notes', () => {
    const [t5] = parseAmendment(
      A1_TASKS.replace('  2. index.spec.ts: add the four R8 tests.', '  2. index.spec.ts: add the four R8 tests.\n- Context:\n  - `index.ts:65` — the handler\n- Notes:\n  The spec already loads the fixture.'),
    ).tasks;
    const values = amendmentTaskValues(t5, { issue: 4620, amendment: 'A1' });

    assert.match(String(values.steps), /^1\. index\.ts \(:65-82\)/);
    assert.equal(values.context, 'From A1 (amendments/A1.md; replaces T2, T3). See plan.md Context; frozen interfaces in plan.md are binding.\n- `index.ts:65` — the handler');
    assert.equal(values.notes, 'The spec already loads the fixture.\nRendered from A1\'s "Slices affected" when it was approved.');
  });
});

describe('a withdrawn task file', () => {
  const TASK = ['# T2: updater marks an update-quit', '', '- Issue: 4620', '- Satisfies: R2, R6', '- Status: pending', '- Attempts: 0', '', '## Owns', '- packages/main/src/plugin/updater.ts', ''].join('\n');

  test('the status round-trips through the file, and everything else stays byte for byte', () => {
    const status = withdrawnStatus({ amendment: 'A1', replacedBy: ['T5'] });
    const text = setTaskStatus(TASK, status);

    assert.equal(status, 'withdrawn by A1 (replaced by T5)');
    assert.equal(text, TASK.replace('- Status: pending', '- Status: withdrawn by A1 (replaced by T5)'));
    assert.deepEqual(parseTask(text).withdrawn, { amendment: 'A1', replacedBy: ['T5'] });
    // Still parses as T2 with what it owned: the ID and the record are kept.
    assert.deepEqual([parseTask(text).id, parseTask(text).owns], ['T2', ['packages/main/src/plugin/updater.ts']]);
  });

  test('a live status is not a withdrawal, and a bare "withdrawn" written by hand is one', () => {
    assert.equal(parseTask(TASK).withdrawn, null);
    assert.deepEqual(withdrawalOf('withdrawn'), { amendment: null, replacedBy: [] });
    assert.equal(setTaskStatus('# T2: x\n', 'withdrawn'), null);
  });
});

// A plan written after the review's questions became sections of it: Reuse,
// Modes, Gates and Body must disclose in plan.md, and a `## Tests` in every
// task file. What the critic checks, the plan answers in writing before it is
// asked; what a grep can see of those answers, `plan check` refuses here.

/** One case, as a row of the table a task file's `## Tests` carries. */
const ROW = '| a command of three words | the container was created with them | `start` passes all three to the engine | `Command[0]` drops two |';

/** The typecheck, the lint of both its files and the spec: the gate a code task runs. */
const GATED = '`pnpm typecheck:main && pnpm exec eslint packages/main/src/plugin/container-registry.ts packages/main/src/plugin/container-registry.spec.ts && pnpm test:main -- container-registry.spec.ts`';

/** A task that owns code and its spec, its Done when gated. */
const CODE_TASK = [
  '### T1: join the command arguments',
  '- Satisfies: R1',
  '- Owns: packages/main/src/plugin/container-registry.ts, packages/main/src/plugin/container-registry.spec.ts',
  `- Done when: ${GATED}`,
  '- Intent: run the command a container was created with, not only its first word (R1).',
].join('\n');

/**
 * A plan in the template's present shape. `drop` leaves out answer sections by
 * name; `tasks` replaces the one task.
 *
 * @param {{tasks?: string, drop?: string[]}} [over]
 */
function fullPlan(over = {}) {
  const drop = new Set(over.drop ?? []);
  const section = (name, body) => (drop.has(name) ? [] : [`## ${name}`, body, '']);
  return [
    '# PLAN: DESKTOP-4610',
    '',
    '- Requirements: R1 (frozen on approval)',
    '- e2e coverage: no — a one-line fix on a route where e2e is off',
    '- Slice hypothesis: 1 slices',
    '',
    '## Context',
    '- `packages/main/src/plugin/container-registry.ts:559` — the offending line',
    '',
    ...section('Reuse', 'searched: `join(` in packages/main/src/plugin -> 3; none joins a command'),
    ...section('Modes', '- the main process only: nothing renders, one runner (`test:main`)'),
    '## Frozen interfaces',
    '```ts',
    'none',
    '```',
    '',
    '## Tasks',
    over.tasks ?? CODE_TASK,
    '',
    ...section('Gates', '- T1: `typecheck:main`, eslint on its two files, its spec'),
    '## Upstream compliance',
    '- SPDX headers needed: no new files',
    '- Schemas touched: no',
    '- `extension-api.d.ts` touched: no',
    '- Commit scope: main',
    '',
    '## Slice hypothesis',
    'One slice: the fix and its test ship together.',
    '',
    ...section('Body must disclose', 'none'),
    '## Open decisions',
    'none',
    '',
  ].join('\n');
}

/**
 * The `## Rules` of a task owning container-registry.ts: every section whose
 * area that file lies in, each with what the design does about it.
 */
const RULES = [
  '- §1 one concern: the join, nothing beside it',
  '- §2 the case below, through the class itself',
  '- §4 no cast, no `!`',
  '- §5 imports through `/@/`',
  '- §6 a method of the registry, not a file-scope function',
  '- §10 named after the sibling helpers',
];

/** The values of a task file, as the template renders it. */
const TASK_VALUES = {
  taskId: 'T1',
  title: 'a task',
  issue: '4610',
  satisfies: 'R1',
  status: 'pending',
  attempts: '0',
  ownedFiles: ['- packages/main/src/plugin/container-registry.ts'],
  command: 'pnpm test:main',
  expected: 'exit 0',
  context: '—',
  steps: '1. Replace Command[0] with Command.join(" ")',
  notes: '—',
};

/**
 * A task file as the template renders it, with `tests` as the rows of its
 * `## Tests` and `rules` as its `## Rules`.
 *
 * @param {string} id
 * @param {string} tests
 * @param {string[]} [rules]
 */
async function taskFile(id, tests, rules = RULES) {
  const text = await render('task', {
    taskId: id,
    title: 'a task',
    issue: '4610',
    satisfies: 'R1',
    status: 'pending',
    attempts: '0',
    ownedFiles: ['- packages/main/src/plugin/container-registry.ts'],
    rules,
    command: 'pnpm test:main',
    expected: 'exit 0',
    context: '—',
    tests,
    steps: '1. Replace Command[0] with Command.join(" ")',
    notes: '—',
  });
  return parseTask(text);
}

/** Check a plan's text with its content, so the sections are compared too. */
const checkFull = (text, extra = {}) => checkPlan({ plan: parsePlan(text), content: text, ...extra });

const checks = (result, check) => result.problems.filter((problem) => problem.check === check).map((problem) => problem.detail);

describe('a plan that answers the review before it is asked', () => {
  test('the plan says which answer sections it has, and the template has all four', async () => {
    assert.deepEqual(ANSWER_SECTIONS, ['Reuse', 'Modes', 'Gates', 'Body must disclose']);
    assert.deepEqual(parsePlan(fullPlan()).answers, ANSWER_SECTIONS);
    assert.deepEqual(parsePlan(fullPlan({ drop: ['Modes', 'Gates'] })).answers, ['Reuse', 'Body must disclose']);
    assert.deepEqual(parsePlan(plan()).answers, []);

    const template = await readFile(join(ROOT, 'templates', 'plan.md'), 'utf8');
    for (const name of ANSWER_SECTIONS) assert.match(template, new RegExp(`^## ${name}$`, 'm'), name);
  });

  test('a task file reads its cases from "## Tests", the table\'s heading and rule left out', async () => {
    const two = await taskFile('T1', `${ROW}\n| a command of one word | — | it still runs | — |`);
    assert.deepEqual(two.tests, [ROW, '| a command of one word | — | it still runs | — |']);

    assert.deepEqual((await taskFile('T1', '')).tests, []);
    assert.deepEqual((await taskFile('T1', '—')).tests, []);
  });

  test('passes when every task that owns code lists its tests and gates its files', async () => {
    const result = await checkFull(fullPlan(), { tasks: { T1: await taskFile('T1', ROW) } });

    assert.deepEqual(result.problems, []);
    assert.equal(result.warnings.some((warning) => warning.check === 'format'), false);
    assert.equal(result.warnings.some((warning) => warning.check === 'rules'), false);
  });

  // The implementer reads the sections its task names twice and reports on
  // each, and upstream's review reads them all: a Rules that leaves out a
  // section whose area the task's files lie in says something untrue about it.
  test('a task file reads the sections its Rules cites', async () => {
    assert.deepEqual((await taskFile('T1', ROW)).rules, [1, 2, 4, 5, 6, 10]);
    assert.deepEqual(sectionsCited('- §2 the test\n- §12 telemetry, § 4 typed'), [2, 12, 4]);
  });

  test('a Rules that leaves out a section the task\'s files lie in is refused, and says which', async () => {
    const result = await checkFull(fullPlan(), { tasks: { T1: await taskFile('T1', ROW, ['- §1 one concern', '- §2 the case below']) } });
    assert.deepEqual(checks(result, 'rules'), [
      "T1's Rules leaves out §4, §5, §6, §10, whose area its files lie in: the implementer reads the sections its task names, and the review reads them all",
    ]);
  });

  test('a task file with no Rules is warned about, and the warning names the sections', async () => {
    const text = (await render('task', { ...TASK_VALUES, tests: ROW, rules: [] })).replace(/## Rules[\s\S]*?(?=## Done when)/, '');
    const result = await checkFull(fullPlan(), { tasks: { T1: parseTask(text) } });
    assert.deepEqual(checks(result, 'rules'), []);
    assert.deepEqual(
      result.warnings.filter((warning) => warning.check === 'rules').map((warning) => warning.detail),
      ['T1 names no Rules: the sections whose area its files lie in are §1, §2, §4, §5, §6, §10 (pdkit rules for <its files>)'],
    );
  });

  test('a section the plan dropped is refused, as any other', async () => {
    const result = await checkFull(fullPlan({ drop: ['Gates'] }), { tasks: { T1: await taskFile('T1', ROW) } });

    assert.deepEqual(checks(result, 'sections'), ['the plan has no "Gates" section']);
  });

  test('a task that owns code with no case under "## Tests" is refused', async () => {
    for (const tasks of [{ T1: await taskFile('T1', '') }, {}]) {
      const result = await checkFull(fullPlan(), { tasks });
      assert.deepEqual(checks(result, 'tests'), [
        'T1 owns code (packages/main/src/plugin/container-registry.ts) and lists no test case under "## Tests" — that list is what the implementer writes and the review checks',
      ]);
    }
  });

  test('a task with no file of its own may carry its cases in its block, as an amendment\'s does', async () => {
    const inline = fullPlan({ tasks: `${CODE_TASK}\n- Tests:\n  ${ROW}` });
    assert.deepEqual(checks(await checkFull(inline, { tasks: {} }), 'tests'), []);
  });

  test('a task that owns only specs, a declaration file, or nothing lists no tests and is not refused for it', async () => {
    const tasks = [
      '### T1: pin the current behavior',
      '- Satisfies: R1',
      '- Owns: packages/main/src/plugin/container-registry.spec.ts',
      '- Done when: `pnpm typecheck:main && pnpm exec eslint packages/main/src/plugin/container-registry.spec.ts && pnpm test:main`',
      '',
      '### T2: declare the option',
      '- Satisfies: R1',
      '- Owns: packages/extension-api/src/extension-api.d.ts',
      '- Done when: `pnpm typecheck:extension-api && pnpm exec eslint packages/extension-api/src/extension-api.d.ts`',
      '',
      '### T3: the whole suite',
      '- Satisfies: R1',
      '- Owns: (none — verification only, writes no files)',
      '- Done when: `pnpm test:main`',
    ].join('\n');

    const result = await checkFull(fullPlan({ tasks }), { tasks: {} });
    assert.deepEqual(result.problems, []);
  });

  test('a Done when that leaves out the typecheck or the lint of the task\'s files is refused, and says which', async () => {
    const owned = ['packages/main/src/plugin/container-registry.ts', 'packages/main/src/plugin/container-registry.spec.ts'];
    const withCommand = (command) => fullPlan({ tasks: CODE_TASK.replace(GATED, `\`${command}\``) });
    const tasks = { T1: await taskFile('T1', ROW) };
    const gates = async (command) => checks(await checkFull(withCommand(command), { tasks }), 'gates');

    assert.deepEqual(await gates(`pnpm exec eslint ${owned.join(' ')} && pnpm test:main`), [
      'T1\'s Done when runs no typecheck: an error its own command does not show surfaces in a later task, which may not write the file',
    ]);
    assert.deepEqual(await gates('pnpm typecheck:main && pnpm test:main -- container-registry.spec.ts'), [
      'T1\'s Done when runs no lint: an error its own command does not show surfaces in a later task, which may not write the file',
    ]);
    // The spec is named, by the test runner — not by the lint.
    assert.deepEqual(await gates(`pnpm typecheck:main && pnpm exec eslint ${owned[0]} && pnpm exec vitest run ${owned[1]}`), [
      `T1's Done when does not lint ${owned[1]}: an error its own command does not show surfaces in a later task, which may not write the file`,
    ]);
    assert.deepEqual(await gates('pnpm test:main'), [
      'T1\'s Done when runs no typecheck and runs no lint: an error its own command does not show surfaces in a later task, which may not write the file',
    ]);
  });

  test('a lint of the whole project covers the task\'s files, and code a typecheck does not read needs none', async () => {
    const tasks = { T1: await taskFile('T1', ROW) };
    for (const command of ['pnpm typecheck:main && pnpm lint:check && pnpm test:main', 'npx tsc --noEmit -p packages/main && npx eslint . && pnpm test:main']) {
      const result = await checkFull(fullPlan({ tasks: CODE_TASK.replace(GATED, `\`${command}\``) }), { tasks });
      assert.deepEqual(checks(result, 'gates'), [], command);
    }

    const script = ['### T1: a script', '- Satisfies: R1', '- Owns: scripts/watch.mjs', '- Done when: `pnpm exec eslint scripts/watch.mjs && node scripts/watch.mjs --check`'].join('\n');
    const result = await checkFull(fullPlan({ tasks: script }), { tasks: { T1: await taskFile('T1', ROW) } });
    assert.deepEqual(result.problems, []);
  });

  test('a task that owns only specs is still held to its typecheck and its lint', async () => {
    const tasks = ['### T1: pin the current behavior', '- Satisfies: R1', '- Owns: packages/main/src/plugin/container-registry.spec.ts', '- Done when: `pnpm test:main`'].join('\n');
    assert.deepEqual(checks(await checkFull(fullPlan({ tasks }), { tasks: {} }), 'gates'), [
      'T1\'s Done when runs no typecheck and runs no lint: an error its own command does not show surfaces in a later task, which may not write the file',
    ]);
  });

  // A Done when that checks the code's wording holds the code to it: the
  // first review that asks for the same behavior written otherwise, or for one
  // more test, fails a command that was green, and the fix waits on an
  // amendment. Warned about, never refused: the plan passes as it did.
  test('a Done when that searches the code, expects a number of tests or measures the diff is warned about, and the plan still passes', async () => {
    const tasks = { T1: await taskFile('T1', ROW) };
    const gate = GATED.slice(1, -1);
    const warned = async (more) => {
      const result = await checkFull(fullPlan({ tasks: CODE_TASK.replace(GATED, `\`${gate}${more}\``) }), { tasks });
      assert.deepEqual(result.problems, [], more);
      return result.warnings.filter((warning) => warning.check === 'done-when-text').map((warning) => warning.detail);
    };

    assert.deepEqual(await warned(''), [], 'the typecheck, the lint and the spec check what the code does');
    const [grep] = await warned(" && grep -q 'uri-handler:' packages/main/src/plugin/container-registry.spec.ts");
    assert.match(grep, /^T1's Done when searches the text of a file \(`grep -q 'uri-handler:' packages\/main\/src\/plugin\/container\.\.\.`\): it holds the code to its wording/);
    assert.match(grep, /a test at the agreed seam holds the behavior$/);
    assert.match((await warned(" | grep -F 'Tests  79 passed (79)'"))[0], /expects a number of tests \(`Tests {2}79`\)/);
    assert.match((await warned(' && test "$(git diff --numstat HEAD -- packages/main/src/plugin/container-registry.ts | cut -f1,2)" = "1 1"'))[0], /measures the size of a diff/);
  });

  test('what a Done when checks of the code\'s wording, program by program', () => {
    assert.deepEqual(textChecks('pnpm typecheck:main && pnpm exec eslint a.ts && npx vitest run a.spec.ts'), []);
    assert.deepEqual(textChecks(null), []);
    assert.deepEqual(textChecks('! grep -q "Object.create(" packages/main/src/d.spec.ts'), ['searches the text of a file (`! grep -q "Object.create(" packages/main/src/d.spec.ts`)']);
    assert.deepEqual(textChecks('test "$(grep -c \'Pick<\' a.spec.ts)" = 1'), ['searches the text of a file (`test "$(grep -c \'Pick<\' a.spec.ts)" = 1`)']);
    assert.deepEqual(textChecks("git grep -n 'window.listImages' -- packages/renderer"), ["searches the text of a file (`git grep -n 'window.listImages' -- packages/renderer`)"]);
    // A pattern with a pipe in it is one program, and its file is still read.
    assert.deepEqual(textChecks("grep -E 'a|b' packages/x.ts"), ["searches the text of a file (`grep -E 'a|b' packages/x.ts`)"]);
    assert.deepEqual(textChecks('grep -e foo -e bar packages/x.ts'), ['searches the text of a file (`grep -e foo -e bar packages/x.ts`)']);
    assert.deepEqual(textChecks('node scripts/check.js | grep -q OK'), ['searches what a run printed (`grep -q OK`)']);
    assert.deepEqual(textChecks('pnpm test:main | grep -q "3 passed"'), ['expects a number of tests (`3 passed`)'], 'a count, not a search of the output besides');
    assert.deepEqual(textChecks('test $(wc -l < docs/x.md) -le 300'), ['counts lines (`test $(wc -l < docs/x.md) -le 300`)']);
  });

  // `test:renderer` runs with `--passWithNoTests`: on the base, before the
  // spec exists, the command passes, and it would pass after an implementer
  // who wrote none. A warning and not a refusal: a refactor's command passes
  // on both sides, and so does one that runs a spec its task only extends.
  test('a code task whose Done when already passes on the base is warned about; a spec-only one is not', async () => {
    const run = (task, command, exitCode) => ({ task, command, exitCode, complete: true, durationMs: 1, at: '2026-11-23T00:00:00.000Z', head: 'abc1234', dirty: false, tail: ['done'] });
    const SPEC_ONLY = ['### T2: pin the current behavior', '- Satisfies: R1', '- Owns: packages/main/src/plugin/other.spec.ts', '- Done when: `pnpm typecheck:main && pnpm exec eslint packages/main/src/plugin/other.spec.ts && pnpm test:main`'].join('\n');
    const text = fullPlan({ tasks: `${CODE_TASK}\n\n${SPEC_ONLY}` });
    const parsed = parsePlan(text);
    const probe = Object.fromEntries(parsed.tasks.map((task) => [task.id, run(task.id, task.command, 0)]));

    const result = await checkFull(text, { tasks: { T1: await taskFile('T1', ROW) }, probe });

    assert.deepEqual(result.problems, []);
    const warned = result.warnings.filter((warning) => warning.check === 'done-when-run').map((warning) => warning.detail);
    assert.deepEqual(warned, [
      'T1\'s Done when exits 0 on abc1234 already, before T1\'s change: as written it passes without it — a new spec file, a filter naming the new cases or a guard that fails on the base would make it prove the change',
    ]);
  });
});

// The live $PDKIT_HOME holds plans approved before those sections existed,
// with tasks in exec. Nothing they were not asked for is asked of them now.
describe('a plan written before the review\'s questions were sections of it', () => {
  /** A task file as the template rendered it before `## Tests`. */
  const OLD_TASK = [
    '# T1: join the command arguments',
    '',
    '- Issue: 4610',
    '- Satisfies: R1',
    '- Status: pending',
    '- Attempts: 0',
    '',
    '## Owns',
    '- packages/main/src/plugin/container-registry.ts',
    '',
    '## Done when',
    '```bash',
    'pnpm test:main -- container-registry.spec.ts',
    '```',
    'Expected: exit 0',
    '',
    '## Context',
    '- `container-registry.ts:559` — the offending line',
    '',
    '## Steps',
    '1. Replace Command[0] with Command.join(" ")',
    '',
    '## Notes',
    '—',
    '',
  ].join('\n');

  test('passes as it did, its code tasks not held to tests or gates, and says so once', async () => {
    const result = await checkPlan({ plan: parsePlan(plan()), content: plan(), tasks: { T1: parseTask(OLD_TASK) } });

    assert.deepEqual(result.problems, []);
    const format = result.warnings.filter((warning) => warning.check === 'format').map((warning) => warning.detail);
    assert.deepEqual(format, [
      'the plan has none of the sections Reuse, Modes, Gates and Body must disclose: written before they were asked, it is not held to them, and its tasks are not held to "## Tests" or to a typecheck and a lint in "Done when"',
    ]);
  });

  test('its task file reads as it did, with no tests', () => {
    const task = parseTask(OLD_TASK);
    assert.deepEqual(
      [task.id, task.owns, task.command, task.expected, task.status, task.tests],
      ['T1', ['packages/main/src/plugin/container-registry.ts'], 'pnpm test:main -- container-registry.spec.ts', 'exit 0', 'pending', []],
    );
  });

  test('a green probe on it is not warned about: that rule came with the sections', async () => {
    const parsed = parsePlan(plan());
    const probe = Object.fromEntries(parsed.tasks.map((task) => [task.id, { task: task.id, command: task.command, exitCode: 0, complete: true, durationMs: 1, at: '2026-11-23T00:00:00.000Z', head: 'abc1234', dirty: false, tail: [] }]));
    const result = await checkPlan({ plan: parsed, content: plan(), probe });
    assert.equal(result.warnings.some((warning) => warning.check === 'done-when-run'), false);
  });
});

describe('what a task\'s code is', () => {
  test('specs, tests directories and declaration files are not code with behavior of its own', () => {
    assert.deepEqual(
      codeIn([
        'packages/main/src/a.ts',
        'packages/renderer/src/lib/B.svelte',
        'packages/main/src/a.spec.ts',
        'packages/renderer/src/lib/B.spec.ts',
        'tests/playwright/src/specs/c.spec.ts',
        'tests/playwright/src/model/page.ts',
        'packages/extension-api/src/extension-api.d.ts',
        'scripts/watch.mjs',
        'website/docs/intro.md',
        'package.json',
      ]),
      {
        source: [
          'packages/main/src/a.ts',
          'packages/renderer/src/lib/B.svelte',
          'packages/main/src/a.spec.ts',
          'packages/renderer/src/lib/B.spec.ts',
          'tests/playwright/src/specs/c.spec.ts',
          'tests/playwright/src/model/page.ts',
          'packages/extension-api/src/extension-api.d.ts',
          'scripts/watch.mjs',
        ],
        behavior: ['packages/main/src/a.ts', 'packages/renderer/src/lib/B.svelte', 'scripts/watch.mjs'],
        typed: [
          'packages/main/src/a.ts',
          'packages/renderer/src/lib/B.svelte',
          'packages/main/src/a.spec.ts',
          'packages/renderer/src/lib/B.spec.ts',
          'tests/playwright/src/specs/c.spec.ts',
          'tests/playwright/src/model/page.ts',
          'packages/extension-api/src/extension-api.d.ts',
        ],
      },
    );
  });
});

describe('the tests of a task an amendment writes', () => {
  const BLOCK = [
    '# AMENDMENT A1: DESKTOP-4610',
    '',
    '- Status: proposed',
    '',
    '## Slices affected',
    '### T5 (replaces T1): join the command arguments, escaped',
    '- Satisfies: R1',
    '- Owns: packages/main/src/plugin/container-registry.ts',
    `- Done when: ${GATED}`,
    '- Tests:',
    `  ${ROW}`,
    '- Steps:',
    '  1. Escape each argument before joining.',
    '',
  ].join('\n');

  test('are read from the block, go to the task file, and stay out of plan.md', async () => {
    const [t5] = parseAmendment(BLOCK).tasks;
    assert.equal(t5.tests, ROW);

    const values = amendmentTaskValues(t5, { issue: 4610, amendment: 'A1' });
    assert.equal(values.tests, ROW);
    const rendered = parseTask(await render('task', values));
    assert.deepEqual(rendered.tests, [ROW]);

    const added = addPlanTasks(fullPlan(), [t5]);
    assert.doesNotMatch(added.text, /- Tests:|Command\[0\] drops two/);
  });

  test('approval refuses one that owns code and lists none, in a plan whose tasks list theirs — and only there', () => {
    const [t5] = parseAmendment(BLOCK.replace(`- Tests:\n  ${ROW}\n`, '')).tasks;
    const amendment = { ...parseAmendment(BLOCK), tasks: [t5] };

    const full = amendmentTaskProblems({ amendment, plan: parsePlan(fullPlan()), requirements: ['R1'] });
    assert.deepEqual(full, ['T5 owns code (packages/main/src/plugin/container-registry.ts) and lists no test case under "- Tests:" — in a plan whose tasks list their tests, a task an amendment adds lists its own']);

    assert.deepEqual(amendmentTaskProblems({ amendment, plan: parsePlan(plan()), requirements: ['R1'] }), []);
  });

  test('the task file\'s cases and the plan block\'s are a part of their own when two rounds are compared', () => {
    assert.ok(TASK_PARTS.includes('Tests'));
    assert.equal(TASK_PARTS.indexOf('Tests'), TASK_PARTS.indexOf('Context') + 1);
    assert.equal(taskParts(`# T1: a\n\n## Tests\n| Case | When | Asserts | Fails without the change because |\n|---|---|---|---|\n${ROW}\n`).get('Tests'), `| Case | When | Asserts | Fails without the change because |\n|---|---|---|---|\n${ROW}`);
  });
});

// What a plan decided, as the review of the code reads it after the code is
// written: the lines a pull request body must disclose, each naming its slice,
// and the Open decisions and e2e coverage as the plan wrote them. The axes of
// slice 2 of a sandbox issue asked what its plan had settled, and the person
// answered on the pull request the same thing a second time.
describe('what a plan decided, as the review of the code reads it', () => {
  const DISCLOSE = [
    '<!-- One line per item, naming its slice. -->',
    '- S1: the pull spec stops asserting a platform it never chose',
    '',
    '- S2: a default pull now sends linux/<desktop arch> instead of leaving the platform to the engine',
    '* S2 and S3: the platform list is duplicated on purpose, and Build moves onto it later',
    'every pull request: the Build page is untouched',
  ].join('\n');
  const decided = (lines) => fullPlan().replace('## Body must disclose\nnone', `## Body must disclose\n${lines}`);

  test('reads each line of Body must disclose, without its bullet, its comment or a blank line', () => {
    assert.deepEqual(parsePlan(decided(DISCLOSE)).bodyMustDisclose, [
      'S1: the pull spec stops asserting a platform it never chose',
      'S2: a default pull now sends linux/<desktop arch> instead of leaving the platform to the engine',
      'S2 and S3: the platform list is duplicated on purpose, and Build moves onto it later',
      'every pull request: the Build page is untouched',
    ]);
  });

  test('none is no line, and so is a plan written before the section', () => {
    assert.deepEqual(parsePlan(fullPlan()).bodyMustDisclose, []);
    assert.deepEqual(parsePlan(decided('None.')).bodyMustDisclose, []);
    assert.deepEqual(parsePlan(plan()).bodyMustDisclose, []);
    assert.deepEqual(parsePlan(plan()).answers, [], 'and the plan says it predates the section');
  });

  test('a slice gets the lines that name it and the lines that name none; a single pull request gets all', () => {
    const lines = parsePlan(decided(DISCLOSE)).bodyMustDisclose;

    assert.deepEqual(disclosuresFor(lines, 2), { lines: [lines[1], lines[2], lines[3]], others: 1 });
    assert.deepEqual(disclosuresFor(lines, 3), { lines: [lines[2], lines[3]], others: 2 });
    assert.deepEqual(disclosuresFor(lines, 1), { lines: [lines[0], lines[3]], others: 2 });
    assert.deepEqual(disclosuresFor(lines, null), { lines, others: 0 });
    assert.deepEqual(disclosuresFor(['S12: the twelfth'], 1), { lines: [], others: 1 }, 'S12 is not S1');
  });

  test('the Open decisions and the e2e coverage come as the plan wrote them, comments cut', () => {
    const parsed = parsePlan(plan({ decisions: 'Asked and answered:\n- the fallback: amd64, as Build does (operator)\n<!-- not this -->' }));

    assert.equal(parsed.openDecisions, 'Asked and answered:\n- the fallback: amd64, as Build does (operator)');
    assert.equal(parsed.e2eCoverage, 'no — a one-line fix on a route where e2e is off');
  });
});

// The quickfix route has no plan: its list of tests is the `## Tests` the
// session writes at the end of issue.md before the fix.
describe('the tests issue.md lists', () => {
  const ISSUE_MD = '# ISSUE 7: a fix\n\n## Verdict\nquickfix\n';

  test('a row per case under ## Tests, the heading and the rule left out', () => {
    const listed = `${ISSUE_MD}\n## Tests\n| Case | When | Asserts | Fails without the fix because |\n|---|---|---|---|\n${ROW}\n| the error path | the engine refuses | the entry is removed | the catch never ran |\n`;

    assert.deepEqual(testsIn(listed), { listed: true, cases: [ROW, '| the error path | the engine refuses | the entry is removed | the catch never ran |'] });
  });

  test('no heading is none listed, which an empty table is not', () => {
    assert.deepEqual(testsIn(ISSUE_MD), { listed: false, cases: [] });
    assert.deepEqual(testsIn(`${ISSUE_MD}\n## Tests\n| Case | When | Asserts | Fails without the fix because |\n|---|---|---|---|\n`), { listed: true, cases: [] });
  });
});
