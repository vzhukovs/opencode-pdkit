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

// Tests for lib/hooks/task-completed.js and lib/hooks/session-start.js.
//
// Both hooks read the same pointer, so they share a fixture. What is asserted
// for the first is that "done" cannot be claimed: the three ways to arrive
// without evidence — no receipt, an edited one, a red one — are each a refusal
// with a different message, because "run this command" and "your tests fail"
// are different problems.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { current, start, stop } from '../lib/active.js';
import { record as recordAttempt, unblock as unblockTask } from '../lib/attempts.js';
import { issueDir, paths } from '../lib/config.js';
import { writeReceipt } from '../lib/evidence.js';
import { handle as sessionStart } from '../lib/hooks/session-start.js';
import { HOOK_HANDLERS } from '../lib/hooks/events.js';
import { IMPLEMENTER, STALL_LIMIT, handle as taskCompleted } from '../lib/hooks/task-completed.js';
import { escapeRegExp as esc } from '../lib/globs.js';
import { read as readJournal } from '../lib/journal.js';
import { recordDecisions, register } from '../lib/pr.js';
import { adopt, allocateRequirement, movesFrom, setOwns, transition } from '../lib/state.js';
import { WIRING } from '../opencode/bridge/hooks.js';
import { subagentStop as subagentStopPayloads } from '../opencode/bridge/payload.js';
import { childRecord, idleEvent } from './helpers/opencode-events.js';
import { database } from './helpers/opencode-db.js';
import { preflightGreen } from './helpers/preflight-evidence.js';

const execFileAsync = promisify(execFile);

const ISSUE = 4610;

let home;
// A real repository, because both hooks resolve the working tree by asking
// git which one a directory belongs to.
let WORKTREE;
const savedHome = process.env.PDKIT_HOME;

/** @param {{exitCode?: number, stdout?: string}} [over] */
const run = (over = {}) => ({
  command: 'pnpm test:main -- container-registry.spec.ts',
  exitCode: 0,
  stdout: 'Test Files  1 passed (1)\n',
  stderr: '',
  durationMs: 4210,
  at: '2026-07-31T10:00:00.000Z',
  complete: true,
  ...over,
});

const receiptPath = () => join(issueDir(home, ISSUE), 'receipts', 'T1.md');

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-taskdone-'));
  WORKTREE = await realpath(await mkdtemp(join(tmpdir(), 'pdkit-taskdone-repo-')));
  process.env.PDKIT_HOME = home;

  await execFileAsync('git', ['init', '-q', '-b', 'main'], { cwd: WORKTREE });

  await transition(ISSUE, 'triaged', { home });
  // The R-ID T1 satisfies, as triage's record step allocates it: without one,
  // the step named is triage's.
  await allocateRequirement(ISSUE, { home });
  await setOwns(ISSUE, 'T1', ['packages/main/src/plugin/container-registry.ts'], { home });

  await mkdir(join(issueDir(home, ISSUE), 'tasks'), { recursive: true });
  await writeFile(
    join(issueDir(home, ISSUE), 'tasks', 'T1.md'),
    '# T1: join the command arguments\n\n- Issue: 4610\n- Satisfies: R1\n\n## Owns\npackages/main/src/plugin/container-registry.ts\n',
  );
});

beforeEach(async () => {
  await rm(receiptPath(), { force: true });
  await start({ issue: ISSUE, taskId: 'T1', worktree: WORKTREE, session: null, home });
});

after(async () => {
  if (savedHome === undefined) delete process.env.PDKIT_HOME;
  else process.env.PDKIT_HOME = savedHome;

  for (const dir of [home, WORKTREE]) await rm(dir, { recursive: true, force: true });
});

// A fresh run id per call: each call stands for a separate run, and the stall
// limit counts stops per run, so one shared id would make every test depend on
// how many came before it.
let runs = 0;
const complete = () =>
  taskCompleted({ task_id: `agent-7-${(runs += 1)}`, cwd: WORKTREE }, { event: 'task-completed', pluginRoot: '' });

// How much machinery an issue took. Dollars alone cannot tell a big issue from
// a wasteful one — an issue with seven tasks and two slices is supposed to cost
// more than a one-task fix — and this hook is the only place that sees every
// subagent finish. Counted here rather than reported by the session, because a
// count an agent writes about itself is one it can forget to write.
//
// The journal is global and append-only, so these assert on the newest entry
// and on deltas rather than on totals: entries from the tests above are part of
// the same file's history, which is the property being relied on everywhere
// else.
// The structural half of the fix, and the half a unit test can actually hold.
// Every test below calls the handler directly, so they pass identically whether
// the host ever runs it or not — which is how a receipt gate wired to
// `TaskCompleted` stayed green for four months while subagents, which raise
// `SubagentStop`, never reached it. What can be pinned here is the wiring
// itself: the plugin stands the event on the point a subagent's session
// reaches before it goes idle (opencode/bridge/hooks.js, WIRING), and the
// table sends that event to this module. test/opencode-wiring.test.js runs
// it from that point to this module; whether the host keeps its side of it
// is what `pdkit doctor` watches, through `agent-done` in the journal.
describe('the hook is registered where subagents finish', () => {
  /** Each point of Open Code the plugin stands an event of this module's on, once for each such event. */
  const points = () =>
    Object.entries(WIRING)
      .filter(([event]) => HOOK_HANDLERS[event] === 'task-completed.js')
      .flatMap(([, rows]) => rows.map((row) => row.point));

  test('experimental.idle runs this module', () => {
    assert.equal(
      points().filter((point) => point === 'session experimental.idle').length,
      1,
      'exactly one event on experimental.idle reaches lib/hooks/task-completed.js',
    );
  });

  // No matcher: Open Code calls the point for every session, and the bridge
  // looks at a subagent's whatever its agent. The count is only worth anything
  // if every agent is in it.
  test('for every agent', () => {
    for (const agent of ['pd-implementer', 'pd-scout', 'general', 'explore', 'another-plugins-agent']) {
      // The event and the record, as Open Code 2.3.0 and 2.4.1 deliver them (test/helpers/opencode-events.js).
      const session = childRecord('ses_child', WORKTREE, 'ses_parent', agent);
      const payloads = subagentStopPayloads(idleEvent('ses_child'), { session, root: 'ses_parent', held: false });

      assert.equal(payloads.length, 1, `the stop of ${agent} is not looked at`);
      assert.equal(payloads[0].agent_type, agent);
    }
  });

  // Under Claude Code, TaskCompleted fired on TaskUpdate and on agent-team
  // teammates, neither of which this plugin uses: a handler there counted
  // task-list ticks as subagents, and — the original defect — looked like
  // coverage while being none. The point that looks like the right one here is
  // the end of a subagent's run, and by then the parent has its report: a gate
  // there gates nothing.
  test('and no other point does', () => {
    assert.deepEqual(points(), ['session experimental.idle']);
  });
});

// Only the implementer's finish claims a task. On SubagentStop a refusal keeps
// the agent running, so a scout or an auditor caught by the gate mid-exec would
// be held until it wrote a receipt for work that was never its job.
describe('who the gate is for', () => {
  const finish = (agentType) =>
    taskCompleted({ agent_id: 'agent-21', agent_type: agentType, cwd: WORKTREE }, { event: 'subagent-stop', pluginRoot: '' });

  test('the implementer is held to the receipt', async () => {
    const decision = await finish(IMPLEMENTER);

    assert.equal(decision.block, true);
    assert.match(decision.reason, /there is no receipt/);
  });

  test('any other agent under an active task is let through, and still counted', async () => {
    const before = (await readJournal({ issue: ISSUE, event: 'agent-done' }, { home })).length;

    for (const agentType of ['pd:pd-scout', 'pd:pd-auditor', 'general-purpose']) {
      const decision = await finish(agentType);
      assert.equal(decision.block, false, `${agentType} is not asked for T1's receipt`);
    }

    const runs = await readJournal({ issue: ISSUE, event: 'agent-done' }, { home });
    assert.equal(runs.length, before + 3);
    assert.match(runs.at(-1).detail, /general-purpose; while T1 was active/);
  });

  // A host that stops naming agents must not open the gate.
  test('a finish that does not say who it was is gated', async () => {
    const decision = await taskCompleted({ agent_id: 'agent-22', cwd: WORKTREE }, { event: 'subagent-stop', pluginRoot: '' });
    assert.equal(decision.block, true);
  });

  // The host's own agents, prompt suggestions among them, report an empty
  // agent_type. Once they were held for T2's receipt, then journaled as "T2
  // accepted".
  test('one of the host\'s own agents is neither held nor counted', async () => {
    const before = (await readJournal({ issue: ISSUE, event: 'agent-done' }, { home })).length;

    const decision = await finish('');

    assert.equal(decision.block, false);
    assert.equal((await readJournal({ issue: ISSUE, event: 'agent-done' }, { home })).length, before);
  });

  describe('when the task records the session that started it', () => {
    const SESSION = 'session-running-T1';
    const finishIn = (sessionId) =>
      taskCompleted(
        { agent_id: 'agent-23', agent_type: IMPLEMENTER, session_id: sessionId, cwd: WORKTREE },
        { event: 'subagent-stop', pluginRoot: '' },
      );

    beforeEach(async () => {
      await start({ issue: ISSUE, taskId: 'T1', worktree: WORKTREE, session: SESSION, home });
    });

    test('its own implementer is held to the receipt', async () => {
      const decision = await finishIn(SESSION);
      assert.equal(decision.block, true);
    });

    // A review agent another session started in the same checkout was once
    // filed under T2.
    test('another session\'s agent in the same tree is let through, and counted as not the task\'s', async () => {
      const decision = await finishIn('session-elsewhere');

      assert.equal(decision.block, false);
      const last = (await readJournal({ event: 'agent-done' }, { home })).at(-1);
      assert.doesNotMatch(last.detail, /while T1 was active/);
      assert.match(last.detail, /from another session than the one running T1/);
    });

    test('a payload that does not say its session is held as before', async () => {
      const decision = await taskCompleted({ agent_id: 'agent-24', agent_type: IMPLEMENTER, cwd: WORKTREE }, { event: 'subagent-stop', pluginRoot: '' });
      assert.equal(decision.block, true);
    });
  });

  test('a pointer that recorded no session holds every session\'s implementer', async () => {
    await start({ issue: ISSUE, taskId: 'T1', worktree: WORKTREE, session: null, home });

    const decision = await taskCompleted(
      { agent_id: 'agent-25', agent_type: IMPLEMENTER, session_id: 'any-session', cwd: WORKTREE },
      { event: 'subagent-stop', pluginRoot: '' },
    );

    assert.equal(decision.block, true);
  });

  // Under Open Code the two sides come from different places (F91, F252). The
  // pointer takes the session from the shell `pdkit task start` runs in, which
  // /pd:exec runs in the session a person drives. A stop comes from the hook
  // bridge, which gives the session at the top of the subagent's chain of
  // parents — not the subagent's own, which is what its shell would say. The
  // variable is named literally, as in test/active.test.js: the name is Open
  // Code's.
  describe('the session, as Open Code names it on each side', () => {
    const PERSON = 'ses_person';
    // A subagent of PERSON's with a shell — any agent can run `pdkit task start`.
    const WORKER = 'ses_worker';

    // Open Code's database, where `pdkit task start` looks up the top of its
    // shell's chain of parents (lib/opencode-parents.js).
    let DB;
    before(async () => {
      DB = join(home, 'opencode.db');
      await database(DB, {
        sessions: [
          { id: PERSON, directory: WORKTREE, created: 1 },
          { id: WORKER, parent: PERSON, directory: WORKTREE, created: 2 },
        ],
        messages: [],
      });
    });

    /** `pdkit task start` from the shell of `session`, as /pd:exec runs it. */
    const startFrom = async (t, session, db = DB) => {
      const saved = { OPENCODE_SESSION_ID: process.env.OPENCODE_SESSION_ID, OPENCODE_DB: process.env.OPENCODE_DB };
      t.after(() => {
        for (const [name, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      });
      process.env.OPENCODE_SESSION_ID = session;
      process.env.OPENCODE_DB = db;
      await start({ issue: ISSUE, taskId: 'T1', worktree: WORKTREE, home });
    };

    /** The implementer's stop, as the bridge builds it for child session `id` of `parentID`. */
    const stopOf = (id, parentID = PERSON) =>
      subagentStopPayloads(
        { sessionID: id },
        { session: { parentID, agent: IMPLEMENTER, location: { directory: WORKTREE } }, root: parentID, held: false },
      )[0];

    const lastRun = async () => (await readJournal({ event: 'agent-done' }, { home })).at(-1);

    test("the implementer the task's session started is held, though its own shell names its own session", async (t) => {
      await startFrom(t, PERSON);
      const stopped = stopOf('ses_child_held');

      assert.equal(stopped.agent_id, 'ses_child_held', 'the run is the child session');
      assert.equal(stopped.session_id, PERSON, 'the session compared is its parent');
      const decision = await taskCompleted(stopped, { event: 'subagent-stop', pluginRoot: '' });

      assert.equal(decision.block, true);
      assert.match(decision.reason, /there is no receipt/);
      assert.match((await lastRun()).detail, /^agent task ses_child_held; pd-implementer; while T1 was active$/);
    });

    test("one another session started in the same tree is let through, and counted as not the task's", async (t) => {
      await startFrom(t, PERSON);

      const decision = await taskCompleted(stopOf('ses_child_elsewhere', 'ses_other'), { event: 'subagent-stop', pluginRoot: '' });

      assert.equal(decision.block, false);
      assert.match((await lastRun()).detail, /^agent task ses_child_elsewhere; pd-implementer; from another session than the one running T1$/);
    });

    // T7.17: any agent with a shell can run `pdkit task start`, and its shell
    // names its own session. Open Code nests one level by default, so the
    // implementers of the task are that agent's siblings, not its children:
    // the pointer has to name their common parent, as the Claude Code version's
    // did — there a subagent's shell named its parent's session.
    test("started from a subagent's shell, the task holds the implementer its parent started", async (t) => {
      await startFrom(t, WORKER);
      assert.equal((await current({ worktree: WORKTREE, home })).session, PERSON);

      const decision = await taskCompleted(stopOf('ses_child_sibling'), { event: 'subagent-stop', pluginRoot: '' });

      assert.equal(decision.block, true);
      assert.match(decision.reason, /there is no receipt/);
      assert.match((await lastRun()).detail, /^agent task ses_child_sibling; pd-implementer; while T1 was active$/);
    });

    test("when the top of the chain cannot be found, the subagent's own session is not recorded, and the implementer is held", async (t) => {
      await startFrom(t, WORKER, join(home, 'absent.db'));
      assert.equal('session' in (await current({ worktree: WORKTREE, home })), false);

      const decision = await taskCompleted(stopOf('ses_child_unknown_top'), { event: 'subagent-stop', pluginRoot: '' });

      assert.equal(decision.block, true);
      assert.match(decision.reason, /there is no receipt/);
    });

    // D10 (condition 6): $PDKIT_HOME is shared, and a task the Claude Code
    // version started left a pointer naming a session of that harness — a
    // UUID, which no Open Code session is. Its implementer here is another
    // session's, as a new Claude Code session's was there, until /pd:exec
    // starts the task again. Nothing in the code is there for the switch.
    test('a task the Claude Code version started holds no implementer here until it is started again', async (t) => {
      await start({ issue: ISSUE, taskId: 'T1', worktree: WORKTREE, session: '0e1f7c52-3b9a-4d8e-a6f1-5c2d9b7e4a10', home });

      const left = await taskCompleted(stopOf('ses_child_after_cc'), { event: 'subagent-stop', pluginRoot: '' });
      assert.equal(left.block, false);
      assert.match((await lastRun()).detail, /from another session than the one running T1$/);

      await startFrom(t, PERSON);
      const restarted = await taskCompleted(stopOf('ses_child_restarted'), { event: 'subagent-stop', pluginRoot: '' });
      assert.equal(restarted.block, true);
      assert.match(restarted.reason, /there is no receipt/);
    });
  });

  // The constant and the agent definition are two spellings of one name, and
  // only one of them is what the host reports. Renaming the agent alone would
  // turn the gate off without failing anything else.
  test('the name matches the agent this plugin ships', async () => {
    const definition = await readFile(join(process.cwd(), 'agents', 'pd-implementer.md'), 'utf8');
    const name = /^name:\s*(\S+)\s*$/m.exec(definition)?.[1];

    assert.equal(IMPLEMENTER, name);
  });

  // Open Code reports an agent by its bare ID; Claude Code reported a plugin's
  // agent as `<plugin>:<name>`. Compared with one spelling only, the gate would
  // let the implementer through under the other host, and say nothing.
  describe('the implementer is held whichever host names it', () => {
    // A run of its own for each, so that no case counts toward another's stall limit.
    const finishAs = (agentId, agentType) =>
      taskCompleted({ agent_id: agentId, agent_type: agentType, cwd: WORKTREE }, { event: 'subagent-stop', pluginRoot: '' });

    for (const [host, agentId, agentType] of [
      ['Open Code', 'ses_named-bare', 'pd-implementer'],
      ['Claude Code', 'a-named-prefixed', 'pd:pd-implementer'],
    ]) {
      test(`as ${host} reports it: ${agentType}`, async () => {
        const decision = await finishAs(agentId, agentType);

        assert.equal(decision.block, true);
        assert.match(decision.reason, /there is no receipt/);
        const last = (await readJournal({ issue: ISSUE, event: 'agent-done' }, { home })).at(-1);
        assert.equal(last.detail, `agent task ${agentId}; ${agentType}; while T1 was active`);
      });
    }

    // The whole name, not a part of it.
    for (const agentType of ['pd-implementer-helper', 'my-pd-implementer', 'pd:pd-implementer:review', 'PD-IMPLEMENTER']) {
      test(`and no other agent is: ${agentType}`, async () => {
        const decision = await finishAs(`a-other-${agentType}`, agentType);
        assert.equal(decision.block, false);
      });
    }
  });
});

describe('counting the agents that ran', () => {
  const agentRuns = async (issue) => (await readJournal({ issue }, { home })).filter((entry) => entry.event === 'agent-done');

  // Back to where the rest of the file expects to stand. `checkout main` cannot
  // do it: the fixture has no commits, so `main` never became a ref — and
  // repointing HEAD works on an unborn branch, which is the state under test.
  after(async () => {
    await execFileAsync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: WORKTREE });
  });

  test('a completion is counted, and carries the agent task id', async () => {
    await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run(), home });
    await complete();

    const entry = (await agentRuns(ISSUE)).at(-1);
    assert.ok(entry, 'the run reached the journal');
    assert.match(entry.detail, /agent task agent-7/);
    assert.match(entry.detail, /while T1 was active/);
  });

  // The ordering that makes the count honest. An agent that finishes has run,
  // whatever the handler then decides about its claim — counting only accepted
  // completions would make the record cheapest exactly where the work went
  // worst, which is the opposite of what it is for.
  test('a refused completion is counted too', async () => {
    const before = (await agentRuns(ISSUE)).length;

    const decision = await complete();
    assert.equal(decision.block, true, 'no receipt, so the completion is refused');

    assert.equal((await agentRuns(ISSUE)).length, before + 1);
  });

  // Scouts, the plan critic, the auditor, the slicer: none of them runs under
  // an active task, and all of them used to pass through in silence.
  test('an agent that runs under no task is counted, and the branch says whose it is', async () => {
    await stop({ worktree: WORKTREE, home });
    await execFileAsync('git', ['checkout', '-q', '-b', `DESKTOP-${ISSUE}/scouting`], { cwd: WORKTREE });

    const before = (await agentRuns(ISSUE)).length;
    const decision = await taskCompleted({ task_id: 'agent-9', cwd: WORKTREE }, { event: 'task-completed', pluginRoot: '' });

    assert.equal(decision.block, false, 'no task is active, so there is no claim to check');

    const runs = await agentRuns(ISSUE);
    assert.equal(runs.length, before + 1, 'attributed to the issue its branch names');
    assert.match(runs.at(-1).detail, /agent task agent-9/);
    assert.ok(!/while/.test(runs.at(-1).detail), 'no task was active, and the entry does not invent one');
  });

  // The payload SubagentStop actually sends, as captured from Claude Code
  // 2.1.301: `agent_id` and `agent_type`, no `task_id`. Before this the entry
  // would have read "agent task unnamed" for every run.
  test('the SubagentStop payload names the run and the kind of agent', async () => {
    await stop({ worktree: WORKTREE, home });
    await execFileAsync('git', ['checkout', '-q', '-b', `DESKTOP-${ISSUE}/subagent-stop`], { cwd: WORKTREE });

    await taskCompleted(
      { hook_event_name: 'SubagentStop', agent_id: 'a8b1072c', agent_type: 'pd:pd-scout', stop_hook_active: false, cwd: WORKTREE },
      { event: 'subagent-stop', pluginRoot: '' },
    );

    const entry = (await agentRuns(ISSUE)).at(-1);
    assert.equal(entry.detail, 'agent task a8b1072c; pd:pd-scout');
  });

  // A wrong attribution is worse than none in the one file nothing may rewrite.
  test('an agent nothing can attribute is recorded without an issue', async () => {
    await stop({ worktree: WORKTREE, home });
    await execFileAsync('git', ['checkout', '-q', '-b', 'some-other-branch'], { cwd: WORKTREE });

    await taskCompleted({ task_id: 'agent-11', cwd: WORKTREE }, { event: 'task-completed', pluginRoot: '' });

    const entry = (await readJournal({}, { home })).filter((line) => line.event === 'agent-done' && line.issue === null).at(-1);
    assert.ok(entry, 'recorded, and attributed to nobody');
    assert.match(entry.detail, /agent task agent-11/);
  });

  // An afternoon on a live run: the main checkout stood on one issue's branch
  // while another was sliced, verified and published from it, and every
  // subagent was filed under the first — and `pdkit cost` followed the entries.
  describe('when the branch names one issue and another was moved since', () => {
    const RIVAL = 4620;
    const unattributed = async () => (await readJournal({}, { home })).filter((line) => line.event === 'agent-done' && line.issue === null);

    const withRival = async (body) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await transition(RIVAL, 'triaged', { home });
      try {
        await body();
      } finally {
        await transition(RIVAL, 'abandoned', { home, reason: 'a fixture: the rival is done with' });
        await rm(issueDir(home, RIVAL), { recursive: true, force: true });
      }
    };

    test('the run is filed under no issue, and the entry says why', async () => {
      await stop({ worktree: WORKTREE, home });
      await execFileAsync('git', ['checkout', '-q', '-b', `DESKTOP-${ISSUE}/left-behind`], { cwd: WORKTREE });

      await withRival(async () => {
        const before = (await agentRuns(ISSUE)).length;
        await taskCompleted({ agent_id: 'a5f0', agent_type: 'pd:pd-slicer', cwd: WORKTREE }, { event: 'subagent-stop', pluginRoot: '' });

        assert.equal((await agentRuns(ISSUE)).length, before, 'not filed under the branch\'s issue');
        assert.equal((await agentRuns(RIVAL)).length, 0, 'nor under the one that moved: two sessions can run at once');

        const entry = (await unattributed()).at(-1);
        assert.equal(entry.detail, `agent task a5f0; pd:pd-slicer; not filed under ${ISSUE}: the tree is on DESKTOP-${ISSUE}/left-behind, and ${RIVAL} moved since`);
      });
    });

    test('an issue moved before the branch\'s one does not count against it', async () => {
      await stop({ worktree: WORKTREE, home });
      await execFileAsync('git', ['checkout', '-q', '-b', `DESKTOP-${ISSUE}/still-current`], { cwd: WORKTREE });
      await transition(RIVAL, 'triaged', { home });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await setOwns(ISSUE, 'T8', [], { home });

      try {
        const before = (await agentRuns(ISSUE)).length;
        await taskCompleted({ agent_id: 'a5f1', agent_type: 'pd:pd-scout', cwd: WORKTREE }, { event: 'subagent-stop', pluginRoot: '' });
        assert.equal((await agentRuns(ISSUE)).length, before + 1);
      } finally {
        await transition(RIVAL, 'abandoned', { home, reason: 'a fixture: the rival is done with' });
        await rm(issueDir(home, RIVAL), { recursive: true, force: true });
      }
    });

    // The pointer is written in this tree by `task start`; it is not a guess,
    // and nothing that happens to another issue makes it one.
    test('a running task still owns the run', async () =>
      withRival(async () => {
        const before = (await agentRuns(ISSUE)).length;
        await taskCompleted({ agent_id: 'a5f2', agent_type: 'pd:pd-scout', cwd: WORKTREE }, { event: 'subagent-stop', pluginRoot: '' });
        assert.equal((await agentRuns(ISSUE)).length, before + 1);
      }));
  });
});

describe('completing a task', () => {
  test('a task with no receipt cannot be completed, and the refusal is the command', async () => {
    const decision = await complete();

    assert.equal(decision.block, true);
    assert.match(decision.reason, /there is no receipt/);
    assert.match(decision.reason, /pdkit receipt write --issue 4610 --task T1/);
  });

  test('a task with a genuine passing receipt completes', async () => {
    await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run(), home });

    const decision = await complete();
    assert.equal(decision.block, false);
    assert.match(decision.message, /T1 has a receipt/);
  });

  test('an edited receipt is refused', async () => {
    await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run(), home });
    const content = await readFile(receiptPath(), 'utf8');
    await writeFile(receiptPath(), content.replace('1 passed (1)', '9 passed (9)'));

    const decision = await complete();
    assert.equal(decision.block, true);
    assert.match(decision.reason, /edited after it was captured/);
  });

  // The receipt is valid; the run failed. Those are different problems and the
  // message has to say which, or the fix is guessed at.
  test('a genuine receipt for a failing run refuses the completion, not the receipt', async () => {
    await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run({ exitCode: 1 }), home });

    const decision = await complete();
    assert.equal(decision.block, true);
    assert.match(decision.reason, /valid receipt for a command that failed/);
    assert.match(decision.reason, /report it rather than editing/);
  });

  // Twice, "fix it and capture again" is the right advice. The third time it is
  // the advice that built the loop, and the hook has to say something else.
  test('at the ceiling the refusal stops being about the receipt', async () => {
    await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run({ exitCode: 1 }), home });
    for (let i = 0; i < 3; i += 1) {
      await recordAttempt({ issue: ISSUE, taskId: 'T1', exitCode: 1, home });
    }

    const decision = await complete();
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'attempts');
    assert.match(decision.reason, /is blocked: 3 failed captures/);
    assert.match(decision.reason, /pdkit task unblock/);
  });

  // On SubagentStop a refusal keeps the subagent running with the reason as its
  // next instruction. At the ceiling that instruction is "you are blocked", and
  // holding the agent a second time would make it try a fourth time — so the
  // host's second ask (stop_hook_active) is let through, with the same words.
  test('at the ceiling a subagent already told is let go, not held for a fourth try', async () => {
    await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run({ exitCode: 1 }), home });
    for (let i = 0; i < 3; i += 1) {
      await recordAttempt({ issue: ISSUE, taskId: 'T1', exitCode: 1, home });
    }

    const decision = await taskCompleted(
      { agent_id: 'agent-7', stop_hook_active: true, cwd: WORKTREE },
      { event: 'subagent-stop', pluginRoot: '' },
    );
    assert.equal(decision.block, false);
    assert.equal(decision.rule, 'attempts');
    assert.match(decision.message, /is blocked: \d+ failed captures/);
  });

  // Only the ceiling. A missing or red receipt is something the subagent can
  // still fix, so a second ask is refused like the first.
  test('below the ceiling a second ask is refused like the first', async () => {
    await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run({ exitCode: 1 }), home });
    await unblockTask({ issue: ISSUE, taskId: 'T1', reason: 'reset for the test', home });

    const decision = await taskCompleted(
      { agent_id: 'agent-7', stop_hook_active: true, cwd: WORKTREE },
      { event: 'subagent-stop', pluginRoot: '' },
    );
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'receipt');
  });

  test('and an unblock puts the ordinary refusal back', async () => {
    await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run({ exitCode: 1 }), home });
    for (let i = 0; i < 3; i += 1) {
      await recordAttempt({ issue: ISSUE, taskId: 'T1', exitCode: 1, home });
    }
    await unblockTask({ issue: ISSUE, taskId: 'T1', reason: 'plan amended: A1', home });

    const decision = await complete();
    assert.equal(decision.block, true);
    assert.equal(decision.rule, 'receipt');
    assert.match(decision.reason, /valid receipt for a command that failed/);
  });

  // `pdkit receipt write` can fail before it captures anything: a missing task
  // file, or a `Done when` that is prose. No attempt is recorded, so the
  // ceiling never comes. Without a limit of its own, the hook would hold the
  // agent forever, telling it to run a command that cannot run.
  describe('a run that cannot capture', () => {
    const stopAs = (id) =>
      taskCompleted({ agent_id: id, agent_type: IMPLEMENTER, cwd: WORKTREE }, { event: 'subagent-stop', pluginRoot: '' });

    test(`is warned on stop ${STALL_LIMIT} and let go after, without being accepted`, async () => {
      const accepted = async () => (await readJournal({ issue: ISSUE, event: 'task-receipt' }, { home })).length;
      const acceptedBefore = await accepted();

      for (let stop = 1; stop < STALL_LIMIT; stop += 1) {
        const decision = await stopAs('stuck-1');
        assert.equal(decision.block, true, `stop ${stop} is held`);
        assert.ok(!/next stop is let go/.test(decision.reason), `stop ${stop} carries no warning yet`);
      }

      const warned = await stopAs('stuck-1');
      assert.equal(warned.block, true);
      assert.match(warned.reason, /there is no receipt/);
      assert.match(warned.reason, /next stop is let go/);

      const released = await stopAs('stuck-1');
      assert.equal(released.block, false);
      assert.equal(released.rule, 'stalled');
      assert.match(released.message, /NOT accepted/);
      assert.equal(await accepted(), acceptedBefore, 'letting go is not acceptance');
    });

    // The loop the limit guards against is stops with nothing between them. A
    // run that keeps capturing is making progress, and the attempts ceiling
    // governs it instead.
    test('a capture starts the count again', async () => {
      await unblockTask({ issue: ISSUE, taskId: 'T1', reason: 'reset for the test', home });
      await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run({ exitCode: 1 }), home });

      for (let stop = 0; stop < STALL_LIMIT; stop += 1) await stopAs('capturing-1');
      await recordAttempt({ issue: ISSUE, taskId: 'T1', exitCode: 1, home });

      const decision = await stopAs('capturing-1');
      assert.equal(decision.block, true);
      assert.match(decision.reason, /valid receipt for a command that failed/);
      assert.ok(!/next stop is let go/.test(decision.reason));
    });

    // Per run: one agent's stuck stops do not use up the next one's.
    test('another run starts from nothing', async () => {
      for (let stop = 0; stop <= STALL_LIMIT; stop += 1) await stopAs('stuck-2');

      const decision = await stopAs('fresh-1');
      assert.equal(decision.block, true);
      assert.equal(decision.rule, 'receipt');
    });
  });

  test('acceptance is journaled with the agent’s own task id', async () => {
    await writeReceipt({ issue: ISSUE, taskId: 'T1', run: run(), home });
    await complete();

    const entry = (await readJournal({ issue: ISSUE, event: 'task-receipt' }, { home })).at(-1);
    assert.match(entry.detail, /T1 accepted/);
    assert.match(entry.detail, /agent-7/);
  });

  // Outside a tree that is executing a planned task, this hook has no business
  // holding up anything.
  test('with no active task the event passes through', async () => {
    await stop({ worktree: WORKTREE, home });

    const decision = await complete();
    assert.equal(decision.block, false);
  });
});

describe('re-anchoring', () => {
  const startSession = () => sessionStart({ cwd: WORKTREE }, { event: 'session-start', pluginRoot: '' });

  // Between phases the session stands in the issue's worktree. The fixture
  // repository is a main checkout, and that is nobody's tree whatever branch it
  // is on — the summary for a branch is given from a linked tree.
  let LINKED;
  const startIn = (cwd) => sessionStart({ cwd }, { event: 'session-start', pluginRoot: '' });

  before(async () => {
    // git needs a commit before it can add a worktree.
    await execFileAsync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: WORKTREE });
    LINKED = join(await realpath(tmpdir()), `pdkit-linked-${process.pid}`, 'issue-tree');
    await execFileAsync('git', ['worktree', 'add', '-q', '--detach', LINKED], { cwd: WORKTREE });
  });

  after(async () => {
    await execFileAsync('git', ['worktree', 'remove', '--force', LINKED], { cwd: WORKTREE });
    await rm(dirname(LINKED), { recursive: true, force: true });
  });

  test('the summary names the issue, the task, its files and where it can go next', async () => {
    const decision = await startSession();

    assert.equal(decision.block, false);
    assert.match(decision.message, /issue 4610 — triaged/);
    assert.match(decision.message, /T1 \(join the command arguments\)/);
    assert.match(decision.message, /packages\/main\/src\/plugin\/container-registry\.ts/);
    // Read from the transition table rather than pinned as a string: this line
    // exists to prove the summary offers the moves the machine allows, and a
    // literal copy of them turns every edge added to section 1 into a failing
    // test about nothing. `answered` was the edge that showed it (2026-08-07,
    // in the Claude Code version).
    assert.match(decision.message, new RegExp(`next {4}: ${movesFrom('triaged').join(', ')}`));
  });

  // D12: the command a step names sets the phase's model, and the session
  // stays on it; there is no `/model` to type (§13 DV4).
  test('the summary names no model to switch to', async () => {
    const { message } = await startSession();

    assert.match(message, /run {5}: /);
    assert.doesNotMatch(message, /model {3}:|\/model /);
  });

  // HK-36: a consent token must not outlive the session it was granted in.
  // The TTL says so already; a session start is what makes it true after a
  // crash — for the issue its tree is for, and no other. Every session on the
  // machine shares $PDKIT_HOME, and a start that revoked every token refused
  // the rest of a review round answering in another tree.
  describe('the consent tokens a session start revokes', () => {
    const OTHER = 4690;
    const THIRD = 4691;

    /** A token as `pdkit gate open` leaves it: a file per key, the issue in the record. */
    const grant = async (issue, key) => {
      await mkdir(paths(home).gates, { recursive: true });
      await writeFile(
        join(paths(home).gates, `${encodeURIComponent(key)}.json`),
        `${JSON.stringify({ token: key, kind: key.split(':')[0], key, issue, expiresAt: '2999-01-01T00:00:00.000Z', spentAt: null })}\n`,
      );
    };

    /** The keys of the tokens still on disk. */
    const outstanding = async () =>
      (await readdir(paths(home).gates).catch(() => []))
        .filter((name) => name.endsWith('.json'))
        .map((name) => decodeURIComponent(name.slice(0, -'.json'.length)))
        .sort();

    const ELSEWHERE = [`push:DESKTOP-${OTHER}/fix-other`, 'reply:pr-1235'];

    beforeEach(async () => {
      await rm(paths(home).gates, { recursive: true, force: true });
      await grant(ISSUE, `push:DESKTOP-${ISSUE}/1-one`);
      await grant(ISSUE, 'reply:pr-1234');
      await grant(OTHER, ELSEWHERE[0]);
      await grant(OTHER, ELSEWHERE[1]);
    });

    after(async () => {
      await rm(paths(home).gates, { recursive: true, force: true });
    });

    test("in the tree an issue's task runs in: that issue's, push and reply, and no other issue's", async () => {
      await startSession();
      assert.deepEqual(await outstanding(), ELSEWHERE);
    });

    test('between phases: those of the issue the branch names, and no other', async () => {
      await stop({ worktree: WORKTREE, home });

      await execFileAsync('git', ['symbolic-ref', 'HEAD', `refs/heads/DESKTOP-${ISSUE}/short-description`], { cwd: LINKED });
      try {
        await startIn(LINKED);
      } finally {
        await execFileAsync('git', ['checkout', '-q', '--detach', 'main'], { cwd: LINKED });
      }
      assert.deepEqual(await outstanding(), ELSEWHERE);
    });

    // The main checkout on its base branch is where a session is started
    // before `/pd:<skill> <n>` moves it into the issue's tree, and the tree of
    // another project names no issue either. A token there is left to its
    // TTL, whoever it was granted for.
    test('a tree that names no issue revokes nothing', async () => {
      await stop({ worktree: WORKTREE, home });

      const decision = await startSession();
      assert.equal(decision.message, undefined);
      assert.deepEqual(await outstanding(), [...ELSEWHERE, `push:DESKTOP-${ISSUE}/1-one`, 'reply:pr-1234'].sort());
    });

    // The summary names neither as the answer then, and a session of either
    // may have worked in the tree.
    test("a task of one issue on another's branch: both issues', and no third's", async () => {
      await grant(THIRD, 'reply:pr-1236');

      await execFileAsync('git', ['symbolic-ref', 'HEAD', `refs/heads/${ELSEWHERE[0].slice('push:'.length)}`], { cwd: WORKTREE });
      try {
        const { message } = await startSession();
        assert.match(message, new RegExp(`which is issue ${OTHER}'s — the task running here is ${ISSUE}'s`));
      } finally {
        await execFileAsync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: WORKTREE });
      }
      assert.deepEqual(await outstanding(), ['reply:pr-1236']);
    });
  });

  test('the journal is summarized, not injected whole', async () => {
    const decision = await startSession();

    assert.match(decision.message, /recent/);
    assert.ok(decision.message.split('\n').length < 20, 'the summary should stay small enough to be worth injecting');
  });

  // A fresh session is exactly where a blocked task gets tried a fourth time:
  // the three failures are in the context that just went away.
  test('a blocked task survives the restart that lost the reason it is blocked', async () => {
    for (let i = 0; i < 3; i += 1) {
      await recordAttempt({ issue: ISSUE, taskId: 'T1', exitCode: 1, home });
    }

    const decision = await startSession();
    assert.match(decision.message, /tried {3}: 3 of 3 failed capture\(s\) — BLOCKED/);
    assert.match(decision.message, /pdkit task unblock/);
  });

  // An empty session should not open with plugin noise: the first thing a user
  // reads sets what they learn to skip.
  test('no active task on a branch that is not ours means no output at all', async () => {
    await stop({ worktree: WORKTREE, home });

    const decision = await startSession();
    assert.equal(decision.block, false);
    assert.equal(decision.message, undefined);
  });

  // A task pointer only exists inside exec. Every other phase boundary is a
  // tree with no task running, and a session per phase is only cheap if the
  // session that opens there is told where it is.
  describe('between phases, the branch names the issue', () => {
    // HEAD is moved rather than checked out: an unborn branch is still the
    // answer `git branch --show-current` gives, and nothing has to be created.
    const onBranch = async (name, body) => {
      await execFileAsync('git', ['symbolic-ref', 'HEAD', `refs/heads/${name}`], { cwd: LINKED });
      try {
        await body();
      } finally {
        await execFileAsync('git', ['checkout', '-q', '--detach', 'main'], { cwd: LINKED });
      }
    };

    test('and the summary says what to run, with no task in it', async () => {
      await stop({ worktree: WORKTREE, home });

      await onBranch(`DESKTOP-${ISSUE}/short-description`, async () => {
        const decision = await startIn(LINKED);
        assert.equal(decision.block, false);
        assert.match(decision.message, /issue 4610 — triaged/);
        assert.match(decision.message, /task {4}: none running/);
        assert.match(decision.message, /run {5}: \/pd:plan 4610/);
        assert.doesNotMatch(decision.message, /model {3}:|\/model /);
        // The ceiling for the phase the step opens, from budget.turns. Read
        // from the defaults rather than pinned, for the same reason as `next`.
        const { get, load } = await import('../lib/config.js');
        const turns = get(await load({}), 'budget.turns.plan');
        assert.match(decision.message, new RegExp(`budget {2}: about ${turns} turns, then a fresh session`));
      });
    });

    // The step `pdkit next` names, and the budget of the phase it opens: a
    // triaged bug not yet diagnosed goes to /pd:diagnose, not to the plan.
    test('a triaged bug not yet diagnosed is sent to /pd:diagnose, with its budget', async () => {
      await stop({ worktree: WORKTREE, home });
      await allocateRequirement(7140, { home });
      await transition(7140, 'triaged', { home, route: 'standard' });
      await writeFile(join(home, 'issues', '7140', 'issue.md'), '# ISSUE 7140: a title\n\n- Route: standard\n- Nature: bug\n');

      await onBranch('DESKTOP-7140/status-after-resume', async () => {
        const decision = await startIn(LINKED);
        assert.match(decision.message, /run {5}: \/pd:diagnose 7140 — a bug, and nothing has reproduced it yet/);
        const { get, load } = await import('../lib/config.js');
        const turns = get(await load({}), 'budget.turns.diagnose');
        assert.equal(typeof turns, 'number');
        assert.match(decision.message, new RegExp(`budget {2}: about ${turns} turns, then a fresh session`));
      });
    });

    // On the quickfix route /pd:preflight runs between /pd:quickfix and /pd:pr
    // and moves no state. The session /pd:pr opens in is told /pd:pr, as
    // `pdkit next` says, and not /pd:preflight a second time.
    test('a quickfix whose full preflight run is green is sent to /pd:pr, with its budget', async () => {
      await stop({ worktree: WORKTREE, home });
      const branch = 'DESKTOP-7150/fix-label';
      const head = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: LINKED })).stdout.trim();
      await execFileAsync('git', ['branch', branch, head], { cwd: LINKED });
      await transition(7150, 'triaged', { home, route: 'quickfix' });
      await transition(7150, 'quickfix', { home });

      try {
        await onBranch(branch, async () => {
          assert.match((await startIn(LINKED)).message, /run {5}: \/pd:preflight 7150$/m, 'before the run');

          await preflightGreen(7150, { home, head, branch });
          const decision = await startIn(LINKED);
          assert.match(decision.message, new RegExp(`run {5}: /pd:pr 7150 — a full preflight run found nothing that blocks on ${head.slice(0, 8)}, where ${esc(branch)} stands$`, 'm'));
          const { get, load } = await import('../lib/config.js');
          const turns = get(await load({}), 'budget.turns.pr');
          assert.equal(typeof turns, 'number');
          assert.match(decision.message, new RegExp(`budget {2}: about ${turns} turns, then a fresh session`));
        });
      } finally {
        await execFileAsync('git', ['branch', '-D', branch], { cwd: LINKED });
      }
    });

    // A round of ours on a review is under way from the decisions `pdkit pr
    // decisions` kept. The session that carries it on is told its pull
    // request, as `pdkit next` says, and not the placeholder.
    test('a review round under way is sent to /pd:pr-sync with its pull request, with its budget', async () => {
      await stop({ worktree: WORKTREE, home });
      await adopt(7160, { state: 'pr-open', reason: 'a fixture', home });
      await register({ issue: 7160, number: 17577, home });
      const decided = await recordDecisions({ issue: 7160, number: 17577, lines: ['#1 · reviewer1, a.ts:3 → accept: rename it · recommended'], home });
      assert.equal(decided.ok, true);
      await transition(7160, 'review-in-progress', { home, reason: 'review round on #17577: 1 decision(s) kept' });

      await onBranch('DESKTOP-7160/answer-review', async () => {
        const decision = await startIn(LINKED);
        const at = decided.ok ? decided.record.decisions?.[0].at.slice(0, 16).replace('T', ' ') : '';
        assert.match(decision.message, new RegExp(`run {5}: /pd:pr-sync 17577 — the round on #17577 is under way: its decisions were last kept ${at}$`, 'm'));
        const { get, load } = await import('../lib/config.js');
        const turns = get(await load({}), 'budget.turns.pr_sync');
        assert.equal(typeof turns, 'number');
        assert.match(decision.message, new RegExp(`budget {2}: about ${turns} turns, then a fresh session`));
      });
    });

    test('but a terminal issue is not a reason to talk', async () => {
      await stop({ worktree: WORKTREE, home });
      await transition(4611, 'triaged', { home });
      await transition(4611, 'abandoned', { home, reason: 'not to be worked on' });

      await onBranch('DESKTOP-4611/gone', async () => {
        assert.equal((await startIn(LINKED)).message, undefined);
      });
    });

    test('nor is an issue nothing has been recorded about', async () => {
      await stop({ worktree: WORKTREE, home });

      await onBranch('DESKTOP-4699/unknown', async () => {
        assert.equal((await startIn(LINKED)).message, undefined);
      });
    });

    // Seen on a live run: the pull request's branch in the main checkout, and a
    // summary saying "this tree is issue N's" kept the review round there.
    test('in the main checkout there is no summary, only the way to the issue\'s tree', async () => {
      await stop({ worktree: WORKTREE, home });
      const branch = `DESKTOP-${ISSUE}/short-description`;

      await execFileAsync('git', ['symbolic-ref', 'HEAD', `refs/heads/${branch}`], { cwd: WORKTREE });
      try {
        const { message } = await startSession();
        assert.match(message, new RegExp(`this is the main checkout, standing on ${branch} — issue ${ISSUE}'s, triaged`));
        assert.match(message, new RegExp(`^ +git -C ${esc(WORKTREE)} switch main$`, 'm'));
        assert.match(message, new RegExp(`^ +pdkit worktree create --issue ${ISSUE} --branch ${branch}$`, 'm'));
        assert.match(
          message,
          new RegExp(
            `^ +Then call the execute tool with tools\\.opencode\\.session_move\\(\\{ directory: ${esc(JSON.stringify(join(dirname(WORKTREE), 'pd-worktrees', `DESKTOP-${ISSUE}`)))} \\}\\)$`,
            'm',
          ),
        );
        assert.doesNotMatch(message, /run {5}:/);
      } finally {
        await execFileAsync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: WORKTREE });
      }
    });
  });

  // Seen on a live run: every session of one issue after plan-approved opened
  // in the main checkout, which stood on another issue's branch, and was told
  // that issue's state and `run: /pd:pr-status`. The model took
  // `/pd:preflight <n>` for a typo.
  describe('when the tree is on one issue and the work moved to another', () => {
    const RIVAL = 4620;
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

    // The rival is moved after the tree's issue — the fact the summary reads —
    // and abandoned afterwards, so the tests above and below see one live issue.
    const withRival = async (body) => {
      await tick();
      await transition(RIVAL, 'triaged', { home });
      try {
        await body();
      } finally {
        await transition(RIVAL, 'abandoned', { home, reason: 'a fixture: the rival is done with' });
        await rm(issueDir(home, RIVAL), { recursive: true, force: true });
      }
    };

    // Between phases in the linked tree; with a task running, in the main
    // checkout the task pointer is keyed on.
    const onBranch = async (name, body, cwd = LINKED) => {
      await execFileAsync('git', ['symbolic-ref', 'HEAD', `refs/heads/${name}`], { cwd });
      try {
        await body();
      } finally {
        if (cwd === LINKED) await execFileAsync('git', ['checkout', '-q', '--detach', 'main'], { cwd });
        else await execFileAsync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd });
      }
    };

    test('between phases, both trees are named and no command is', async () => {
      await stop({ worktree: WORKTREE, home });

      // A real tree for the rival, so the line has a path to name.
      const rivalTree = join(await realpath(tmpdir()), `pdkit-rival-${process.pid}`, `DESKTOP-${RIVAL}`);
      await execFileAsync('git', ['worktree', 'add', '-q', '-b', `DESKTOP-${RIVAL}/other-fix`, rivalTree], { cwd: WORKTREE });

      try {
        await onBranch(`DESKTOP-${ISSUE}/short-description`, () =>
          withRival(async () => {
            const { message } = await startIn(LINKED);

            assert.match(message, /this tree is issue 4610's — triaged/);
            assert.match(message, new RegExp(`tree {4}: ${esc(LINKED)} on DESKTOP-4610/short-description`));
            assert.match(message, new RegExp(`${RIVAL} — triaged, moved .*, tree ${esc(rivalTree)} on DESKTOP-${RIVAL}/other-fix`));
            assert.match(message, /run {5}: not named/);
            assert.doesNotMatch(message, /\/pd:plan/);
            assert.doesNotMatch(message, /recent/);
          }),
        );
      } finally {
        await execFileAsync('git', ['worktree', 'remove', '--force', rivalTree], { cwd: WORKTREE });
        await execFileAsync('git', ['branch', '-q', '-D', `DESKTOP-${RIVAL}/other-fix`], { cwd: WORKTREE });
      }
    });

    test('an issue moved before this one is not mentioned', async () => {
      await stop({ worktree: WORKTREE, home });
      await transition(RIVAL, 'triaged', { home });
      await tick();
      // Moving the tree's issue makes it the newer of the two.
      await setOwns(ISSUE, 'T9', [], { home });

      try {
        await onBranch(`DESKTOP-${ISSUE}/short-description`, async () => {
          const { message } = await startIn(LINKED);
          assert.doesNotMatch(message, /moved/);
          assert.match(message, /run {5}: \/pd:plan 4610/);
        });
      } finally {
        await transition(RIVAL, 'abandoned', { home, reason: 'a fixture: the rival is done with' });
        await rm(issueDir(home, RIVAL), { recursive: true, force: true });
      }
    });

    test('with a task running, the task stays and the command goes', async () =>
      withRival(async () => {
        const { message } = await startSession();

        assert.match(message, /T1 \(join the command arguments\)/);
        assert.match(message, new RegExp(`${RIVAL} — triaged, moved .*, no tree or DESKTOP-${RIVAL}/… branch names it`));
        assert.match(message, /run {5}: not named/);
      }));

    // The task pointer and the branch are written by different commands. When
    // they name different issues, neither is the answer on its own.
    test('a task of one issue on a branch of another is said out loud', async () => {
      await onBranch(
        `DESKTOP-${RIVAL}/other-fix`,
        async () => {
          const { message } = await startSession();

          assert.match(message, /issue 4610 — triaged/);
          assert.match(message, new RegExp(`branch {2}: DESKTOP-${RIVAL}/other-fix, which is issue ${RIVAL}'s — the task running here is 4610's`));
          assert.match(message, /run {5}: not named/);
        },
        WORKTREE,
      );
    });
  });
});

describe('before compaction', () => {
  test('the active task is written to the journal rather than injected', async () => {
    const decision = await sessionStart({ cwd: WORKTREE }, { event: 'pre-compact', pluginRoot: '' });

    assert.equal(decision.block, false);
    assert.equal(decision.message, undefined);

    const entry = (await readJournal({ issue: ISSUE, event: 'compact' }, { home })).at(-1);
    assert.match(entry.detail, /T1 active, issue triaged/);
  });
});
