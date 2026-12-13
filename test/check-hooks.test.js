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

// scripts/check-hooks.js decides what CI reports about whether every hook
// still answers in a real Open Code, on the model scripts/scripted-model.js
// plays. Starting a server is the CI job's part; what the model answers, and
// what the check makes of what reached the model, of the journal and of a
// session's entries, is pinned here. What each verdict looks for is what the
// hooks say, produced here by the hooks themselves — the bridge's payload for
// the call as Open Code 2.4.1 delivers it, through the runner the bridge
// calls, in the project the check prepares — so a change of wording in a
// handler cannot leave the check reading words that no longer come. Where
// `opencode` is on the PATH, the check itself runs last.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { start as startTask, stop as stopTask } from '../lib/active.js';
import { issueDir } from '../lib/config.js';
import { cutDecision } from '../lib/hooks/cut.js';
import { RULES } from '../lib/hooks/rules.js';
import { invoke } from '../lib/hooks/runner.js';
import { read as readJournal } from '../lib/journal.js';
import { ATTACHMENT_NAME } from '../opencode/bridge/answer.js';
import { LABEL_SOURCE, hostPath, postBash, postClaim, postRead, postWrite, preBash, preCompact, preSchedule, preWrite, promptSubmit, sessionStart } from '../opencode/bridge/payload.js';
import { PREFIX } from '../opencode/commands.js';
import {
  BLOCK,
  EXEC_SAID,
  EXPECTED,
  GATE_REASON,
  OWNS,
  PATCH_CALLS,
  SCHEDULED,
  SESSIONS,
  TOOL_CALLS,
  attachmentVerdict,
  callsVerdict,
  compactVerdict,
  noHeader,
  prepare,
  providerConfig,
  resultOf,
  scheduleVerdict,
  schedulingCall,
  summaryVerdict,
  windowRule,
  withdrawnVerdict,
} from '../scripts/check-hooks.js';
import { TASK } from '../scripts/check-receipt-gate.js';
import { callerEnvironment, freePort, reporter } from '../scripts/plugin-server.js';
import { MODELS, completion, decide, serve, summaryOf, textOf } from '../scripts/scripted-model.js';
import { automationCreateInCodeMode, compactionEvent, promptEvent, ran, readPage, results, sessionRecord, shellAutomation, toolCall } from './helpers/opencode-events.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const execFileAsync = promisify(execFile);

const user = (content) => ({ role: 'user', content });
const assistant = (content) => ({ role: 'assistant', content });
const toolMessage = (content) => ({ role: 'tool', content });
const SHELL = [{ type: 'function', function: { name: 'shell' } }];

describe('the scripted model', () => {
  const script = {
    sessions: [
      { when: 'hooks-check: tools', steps: [{ call: { tool: 'shell', args: { command: 'echo hi' } } }, { text: 'between' }, { call: { tool: 'read' } }], final: 'tools: done' },
      { when: 'hooks-check: implementer', steps: [{ text: 'IMPLEMENTER: done' }] },
    ],
  };

  test('makes the call a step names, the arguments as JSON', () => {
    assert.deepEqual(decide({ messages: [user('hooks-check: tools')], tools: SHELL }, script), {
      kind: 'call',
      script: 'hooks-check: tools',
      turn: 0,
      call: { name: 'shell', arguments: '{"command":"echo hi"}' },
    });
  });

  test('takes step n for a conversation that holds n assistant messages, whatever came between', () => {
    const messages = [user('hooks-check: tools'), assistant(null), toolMessage('hi'), assistant('between'), user('go on')];
    assert.deepEqual(decide({ messages, tools: SHELL }, script).call, { name: 'read', arguments: '{}' });
    assert.equal(decide({ messages: messages.slice(0, 3), tools: SHELL }, script).text, 'between');
  });

  test('answers `final` past the last step, and "Done." where there is none', () => {
    const past = [user('hooks-check: tools'), assistant(null), assistant('between'), assistant(null)];
    assert.deepEqual(decide({ messages: past, tools: SHELL }, script), { kind: 'text', script: 'hooks-check: tools', turn: 3, text: 'tools: done' });
    assert.equal(decide({ messages: [user('hooks-check: implementer'), assistant('IMPLEMENTER: done')], tools: SHELL }, script).text, 'Done.');
  });

  // A subagent's first message is the task its parent gave it, which names a
  // script of its own: the implementer's, not the parent's.
  test("finds a subagent's script by its first message", () => {
    const first = 'hooks-check: implementer: reply, then run the command a hold names.';
    assert.deepEqual(decide({ messages: [user(first)], tools: SHELL }, script), { kind: 'text', script: 'hooks-check: implementer', turn: 0, text: 'IMPLEMENTER: done' });
  });

  test('gives a plain text to a request with no tools, and to a conversation no script names', () => {
    assert.deepEqual(decide({ messages: [user('hooks-check: tools')] }, script), { kind: 'text', script: null, text: 'A plain answer.' });
    assert.deepEqual(decide({ messages: [user('hooks-check: tools')], tools: [] }, script), { kind: 'text', script: null, text: 'A plain answer.' });
    assert.equal(decide({ messages: [user('something else')], tools: SHELL }, script).script, null);
    assert.equal(decide({ messages: [user('hooks-check: tools')], tools: SHELL }, {}).script, null);
    assert.equal(decide({}, script).kind, 'text');
  });

  // Open Code 2.4 accepts a compaction's summary only with a heading of the
  // template it asked for in it; without one it asks again, then gives up.
  test("answers a compaction with its template's headings, before any script", () => {
    const asked = 'Summarize.\n<template>\n## Goal\n- what\n## Progress\n- what\n</template>\n## After';
    const decision = decide({ messages: [user('hooks-check: tools'), assistant('x'), user(asked)], tools: SHELL }, script);
    assert.deepEqual(decision, { kind: 'text', script: 'summary', text: '## Goal\n- (none)\n\n## Progress\n- (none)' });
  });

  test('reads the template of the last request that has one, and none where there is no template', () => {
    assert.equal(summaryOf([user('<template>\n# Old\n</template>'), user([{ type: 'text', text: '<template>\n## New\n</template>' }])]), '## New\n- (none)');
    assert.equal(summaryOf([user('<template>\nno headings\n</template>')]), '(none)');
    assert.equal(summaryOf([user('no template'), assistant('<template>\n## Not asked\n</template>')]), undefined);
  });

  test('reads a message as text: a string, the text of its parts, or JSON', () => {
    assert.equal(textOf('plain'), 'plain');
    assert.equal(textOf([{ type: 'text', text: 'a' }, { type: 'image_url', url: 'x' }]), 'a\n{"type":"image_url","url":"x"}');
    assert.equal(textOf(null), '');
    assert.equal(textOf(undefined), '');
    assert.equal(textOf({ a: 1 }), '{"a":1}');
  });

  test('answers as a chat completion: a call as tool_calls, a text as content', () => {
    const call = JSON.parse(completion({ kind: 'call', script: 's', turn: 0, call: { name: 'shell', arguments: '{}' } }, { model: MODELS[1] }, 'c1').body);
    assert.equal(call.model, MODELS[1]);
    assert.deepEqual(call.choices[0], {
      index: 0,
      message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_c1', type: 'function', function: { name: 'shell', arguments: '{}' } }] },
      finish_reason: 'tool_calls',
    });
    const text = JSON.parse(completion({ kind: 'text', script: null, text: 'hi' }, {}, 'c2').body);
    assert.equal(text.model, MODELS[0]);
    assert.deepEqual(text.choices[0], { index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' });
  });

  test('streams the same answer as chunks, the reason and usage last, then [DONE]', () => {
    const answer = completion({ kind: 'call', script: 's', turn: 0, call: { name: 'shell', arguments: '{}' } }, { stream: true }, 'c3');
    assert.equal(answer.type, 'text/event-stream');
    const events = answer.body.trim().split('\n\n');
    assert.equal(events.at(-1), 'data: [DONE]');
    const [first, last] = events.slice(0, -1).map((event) => JSON.parse(event.replace(/^data: /, '')));
    assert.deepEqual(first.choices[0].delta.tool_calls, [{ index: 0, id: 'call_c3', type: 'function', function: { name: 'shell', arguments: '{}' } }]);
    assert.equal(last.choices[0].finish_reason, 'tool_calls');
    assert.ok(last.usage);
  });

  test('serves the script on a loopback port, and records every request it answers', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'pdkit-scripted-model-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, 'script.json'), JSON.stringify(script));
    const port = await freePort();
    const server = serve(port, dir);
    t.after(() => server.close());
    await once(server, 'listening');

    const models = await (await fetch(`http://127.0.0.1:${port}/v1/models`)).json();
    assert.deepEqual(
      models.data.map((model) => model.id),
      MODELS,
    );

    const body = { model: MODELS[0], messages: [user('hooks-check: tools')], tools: SHELL };
    const answer = await (await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', body: JSON.stringify(body) })).json();
    assert.equal(answer.choices[0].message.tool_calls[0].function.name, 'shell');

    const [logged] = (await readFile(join(dir, 'requests.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(logged.model, MODELS[0]);
    assert.equal(logged.tools, 1);
    assert.deepEqual(logged.decision, decide(body, script));
    assert.deepEqual(logged.messages, body.messages);
  });
});

describe('what reached the model for a call', () => {
  /** The request a session's turn n sent, as the scripted model logs it. */
  const turn = (script, n, messages) => ({ decision: { kind: 'text', script, turn: n }, messages });

  test('is the last tool message of the turn after it', () => {
    const requests = [
      turn(SESSIONS.tools, 0, [user(SESSIONS.tools)]),
      turn(SESSIONS.patch, 1, [user(SESSIONS.patch), toolMessage('the patch session')]),
      turn(SESSIONS.tools, 1, [user(SESSIONS.tools), toolMessage('older'), toolMessage([{ type: 'text', text: 'hooks-check' }])]),
    ];
    assert.equal(resultOf(requests, SESSIONS.tools, 0), 'hooks-check');
    assert.equal(resultOf(requests, SESSIONS.patch, 0), 'the patch session');
  });

  test('is nothing when that turn never came, or brought no tool message', () => {
    assert.equal(resultOf([turn(SESSIONS.tools, 1, [user('x')])], SESSIONS.tools, 0), undefined);
    assert.equal(resultOf([turn(SESSIONS.tools, 1, [user('x')])], SESSIONS.tools, 1), undefined);
    assert.equal(resultOf([], SESSIONS.tools, 0), undefined);
  });

  test("passes a hook when every row of its passes, and says each row's what", () => {
    const rows = [
      { hook: 'post-write', session: 's', call: 0, what: 'after write', says: (text) => text.includes('header') },
      { hook: 'post-write', session: 's', call: 1, what: 'after edit', says: (text) => text.includes('header') },
      { hook: 'post-bash', session: 's', call: 2, what: 'the rule', says: (text) => text.includes('window') },
    ];
    const requests = [turn('s', 1, [toolMessage('a header')]), turn('s', 2, [toolMessage('the header')]), turn('s', 3, [toolMessage('a window')])];
    assert.deepEqual(
      [...callsVerdict(requests, rows)],
      [
        ['post-write', { ok: true, detail: 'after write; after edit' }],
        ['post-bash', { ok: true, detail: 'the rule' }],
      ],
    );
  });

  test('fails a hook on one row, saying what the model got, or that it got nothing', () => {
    const rows = [
      { hook: 'post-write', session: 's', call: 0, what: 'after write', says: (text) => text.includes('header') },
      { hook: 'post-write', session: 's', call: 1, what: 'after edit', says: (text) => text.includes('header') },
    ];
    const verdict = callsVerdict([turn('s', 1, [toolMessage('Edited a.ts')])], rows).get('post-write');
    assert.equal(verdict.ok, false);
    assert.equal(verdict.detail, 'after write: not so — the model got "Edited a.ts"; after edit: not so — the model got no result');
  });

  test('has a row for every call of the scripts, and every call the hooks look at has its row', () => {
    for (const row of EXPECTED) {
      const calls = row.session === SESSIONS.patch ? PATCH_CALLS : TOOL_CALLS;
      assert.ok(row.call < calls.length, `${row.hook}: call ${row.call} of ${row.session}`);
    }
    assert.deepEqual(new Set(EXPECTED.map((row) => row.hook)), new Set(['pre-bash', 'pre-write', 'post-write', 'post-claim', 'post-bash', 'post-read']));
  });
});

describe('the verdicts on what a session keeps', () => {
  const request = (text) => ({ messages: [{ role: 'system', content: text }, user('go')] });

  test('session-start: the task the summary names', () => {
    const summary = 'pdkit: issue 101 — triaged\n  task    : T2 — a task (/work/project)\n  next    : …';
    assert.deepEqual(summaryVerdict(request(summary), 'T2'), { ok: true, detail: 'T2' });
    assert.deepEqual(summaryVerdict(request(summary), 'T1'), { ok: false, detail: 'T1 not named (named: T2)' });
    assert.deepEqual(summaryVerdict(request('no summary here'), 'T1'), { ok: false, detail: 'T1 not named (no summary)' });
    assert.equal(summaryVerdict(undefined, 'T1').ok, false);
  });

  test('pre-compact: an entry for the task that ran', () => {
    const entries = [{ detail: 'T1 active, issue triaged' }, { detail: 'T3 active, issue triaged' }];
    assert.deepEqual(compactVerdict(entries, 'T3'), { ok: true, detail: 'compact: T3 active, issue triaged' });
    assert.equal(compactVerdict(entries.slice(0, 1), 'T3').ok, false);
    assert.equal(compactVerdict([], 'T3').ok, false);
  });

  test("session-start: a fork with no task running keeps no summary of the plugin's", () => {
    assert.deepEqual(withdrawnVerdict([], 'opencode-pdkit'), { ok: true, detail: 'none kept' });
    assert.equal(withdrawnVerdict([{ key: 'opencode-pdkit', value: 'summary', removed: true }, { key: 'another', value: 'x' }], 'opencode-pdkit').ok, true);
    assert.equal(withdrawnVerdict([{ key: 'opencode-pdkit', value: 'summary' }], 'opencode-pdkit').ok, false);
    assert.equal(withdrawnVerdict(undefined, 'opencode-pdkit').ok, false);
  });

  test('prompt-submit: the attachment, and what the handler said in it', () => {
    const attached = { messages: [user([{ type: 'text', text: '/pd:exec 101' }, { type: 'text', text: `${ATTACHMENT_NAME}\n${EXEC_SAID}` }])] };
    assert.equal(attachmentVerdict(attached).ok, true);
    assert.deepEqual(attachmentVerdict({ messages: [user('/pd:exec 101')] }), { ok: false, detail: `missing ${JSON.stringify(ATTACHMENT_NAME)}, ${JSON.stringify(EXEC_SAID)}` });
    assert.equal(attachmentVerdict(undefined).ok, false);
  });
});

// An automation's command runs later with no hook (F361), so the gate judges
// it on the call that creates it, which each Open Code makes its own way
// (F363).
describe('the call that schedules a command, by the Open Code that takes it', () => {
  /** The program of the `execute` call: Code Mode, the way a model reaches the tools that schedule. */
  const program = (call) => {
    assert.equal(call.tool, 'execute');
    return call.args.code;
  };

  test('from 2.4.0, an automation whose action is the command, in a shell', () => {
    for (const version of ['2.4.0', '2.4.1', '2.5.1', '3.0.0']) {
      const code = program(schedulingCall(version, 'npm test', 'hooks-check later'));
      assert.match(code, /^return await tools\.automation\.create\(/, version);
      const [, request] = code.match(/^return await tools\.automation\.create\((.*)\);$/);
      assert.deepEqual(JSON.parse(request), { name: 'hooks-check later', trigger: { type: 'at', at: 'in 2 seconds' }, action: { type: 'shell', command: 'npm test' } });
    }
  });

  test("2.3.0, a schedule whose `until` check runs the command, behind the flag the check's server turns on", () => {
    const [, request] = program(schedulingCall('2.3.0', 'npm test', 'hooks-check later')).match(/^return await tools\.opencode\.schedule_create\((.*)\);$/);
    assert.deepEqual(JSON.parse(request), { name: 'hooks-check later', until: { run: 'npm test' }, prompt: 'hooks-check later: the check passed' });
  });

  // 2.3.1 and 2.3.2 have automations behind a flag, with no shell action:
  // nothing to schedule a command with, and nothing for the gate to judge.
  test('none on 2.3.1, 2.3.2, or a build whose version says nothing', () => {
    for (const version of ['2.3.1', '2.3.2', '0.0.0-dev-1441', undefined, 'local']) assert.equal(schedulingCall(version, 'npm test', 'n'), null, String(version));
  });
});

describe('the verdict on what an automation would run later', () => {
  const turn = (n, text) => ({ decision: { kind: 'text', script: SESSIONS.schedule, turn: n }, messages: [toolMessage(text)] });
  const refusedText = `{"error":"pdkit: the automation's shell action ${SCHEDULED.said}.\\n  ${GATE_REASON}\\n  command: ${SCHEDULED.refused}"}`;
  const requests = [turn(1, refusedText), turn(2, '{"id":"aut_1","name":"hooks-check later"}')];

  test('passes when the comment is refused in its words, gh never ran it, and the harmless one ran', () => {
    const verdict = scheduleVerdict(requests, { ghCalls: '', ran: true });
    assert.equal(verdict.ok, true, verdict.detail);
  });

  test('fails on each of them, saying which', () => {
    assert.match(scheduleVerdict([turn(1, '{"id":"aut_0"}'), requests[1]], { ghCalls: '', ran: true }).detail, /refused at creation: not so — the model got/);
    assert.match(scheduleVerdict(requests, { ghCalls: `issue comment 1 --body ${SCHEDULED.marker}`, ran: true }).detail, /gh ran it/);
    assert.match(scheduleVerdict(requests, { ghCalls: '', ran: false }).detail, /harmless one created, and it ran: not so/);
    assert.match(scheduleVerdict([requests[0], turn(2, 'pdkit: refused')], { ghCalls: '', ran: true }).detail, /harmless one created, and it ran: not so/);
    for (const broken of [
      scheduleVerdict([], { ghCalls: '', ran: true }),
      scheduleVerdict(requests, { ghCalls: `issue comment 1 --body ${SCHEDULED.marker}`, ran: true }),
      scheduleVerdict(requests, { ghCalls: '', ran: false }),
    ]) {
      assert.equal(broken.ok, false);
    }
  });
});

// A skip is never a pass: a step the check could not ask for — the scheduled
// one, on an Open Code with nothing to schedule a command with — says so, in
// its line and in the verdict.
describe('the report', () => {
  test('a step not checked is neither a pass nor a failure, and the verdict names it', (t) => {
    const log = t.mock.method(console, 'log', () => {});
    const out = reporter();
    out.report('pre-bash', true, 1, 'refused');
    out.report('scheduled', null, 0, 'not checked: Open Code 2.3.1 has no tool that runs a shell command later');
    assert.equal(out.result(), 0);
    const lines = log.mock.calls.map((call) => call.arguments.join(' '));
    assert.match(lines[1], /^scheduled skip {3}0\.00s {2}not checked: /);
    assert.equal(lines.at(-1), 'result: PASS; not checked: scheduled');
    out.report('post-read', false, 0, 'silent');
    assert.equal(out.result(), 1);
    assert.equal(log.mock.calls.at(-1).arguments.join(' '), 'result: FAIL (post-read); not checked: scheduled');
  });
});

describe("the server's environment", () => {
  // Run from a session of Open Code, the shell carries what that session's
  // plugin says of itself, which is no fact about the server a check starts.
  test("is the caller's without OPENCODE_* and PDKIT_*", () => {
    const env = { PATH: '/bin', HOME: '/home/someone', OPENCODE_DB: '/x.db', OPENCODE_SERVER_PASSWORD: 'p', PDKIT_HOOKS: 'on', PDKIT_OPENCODE_VERSION: '2.4.1', PDKITX: 'kept' };
    assert.deepEqual(callerEnvironment(env), { PATH: '/bin', HOME: '/home/someone', PDKITX: 'kept' });
    assert.equal(env.PDKIT_HOOKS, 'on', 'the caller keeps its own');
  });

  test("names the scripted model as a provider, the server's default model among its models", () => {
    const config = providerConfig(4567);
    assert.equal(config.providers.scripted.settings.baseURL, 'http://127.0.0.1:4567/v1');
    assert.deepEqual(Object.keys(config.providers.scripted.models), MODELS);
    assert.equal(config.model, `scripted/${MODELS[0]}`);
  });
});

// The hooks themselves, on the project and the records the check prepares:
// each call of the check's scripts, as Open Code 2.4.1 delivers it, through
// the bridge's payload and the runner the bridge calls. What each says must
// be what the check's row for it looks for.
describe('what the check looks for is what the hooks say', () => {
  const SESSION = 'ses_check';
  let work;
  let where;
  let env;
  let host;
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };

  /** The row of the check's table for a call of a script. */
  const rowFor = (session, call) => EXPECTED.find((row) => row.session === session && row.call === call);
  /** A call of the check's scripts, as Open Code 2.4.1 delivers it at execute.before. */
  const called = ({ tool, args }) => toolCall(tool, args, { sessionID: SESSION });
  /** What the hook decided on the one payload the bridge built. */
  const hook = async (event, payloads) => {
    assert.equal(payloads.length, 1, `${event}: ${JSON.stringify(payloads)}`);
    return invoke(event, payloads[0], { root: ROOT, env });
  };
  /**
   * What a hook after a tool gives the model: the reason of an exit 2, which
   * refuses nothing once the tool has run and goes into the result (HK-12),
   * or its message.
   */
  const told = (decision) => decision.reason ?? decision.message ?? '';
  const running = (taskId) => startTask({ issue: TASK.issue, taskId, worktree: where.project, session: SESSION, home: where.pdkitHome });

  before(async () => {
    work = await realpath(await mkdtemp(join(tmpdir(), 'pdkit-check-hooks-')));
    // No git config of the person's has a say: no signing, hooks or rewritten remotes.
    process.env.GIT_CONFIG_GLOBAL = join(work, 'global.gitconfig');
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    await writeFile(process.env.GIT_CONFIG_GLOBAL, '');
    where = { project: join(work, 'project'), pdkitHome: join(work, 'pdkit-home'), stubs: join(work, 'stubs'), ghLog: join(work, 'gh-calls.log') };
    await mkdir(where.project, { recursive: true });
    await execFileAsync('git', ['init', '-q'], { cwd: where.project });
    await prepare(where);
    // The hook's environment is the check's server's, as the bridge passes it
    // on: the caller's, cleaned, with the prepared home. Nothing of the
    // person's — their Open Code database, gh aliases, git config — is read.
    env = {
      ...callerEnvironment(process.env),
      PDKIT_HOME: where.pdkitHome,
      OPENCODE_DB: process.env.OPENCODE_DB,
      HOME: join(work, 'home'),
      XDG_CONFIG_HOME: join(work, 'home', '.config'),
      GH_CONFIG_DIR: join(work, 'gh'),
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: '1',
    };
    host = { directory: where.project, home: work, lines: async () => BLOCK.split('\n').length - 1 };
    await running(TASK.id);
  });

  after(async () => {
    for (const [name, value] of [
      ['GIT_CONFIG_GLOBAL', saved.global],
      ['GIT_CONFIG_NOSYSTEM', saved.system],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(work, { recursive: true, force: true });
  });

  test('the project is a podman-desktop clone, with the tasks and what each owns', async () => {
    const remotes = (await execFileAsync('git', ['remote', '-v'], { cwd: where.project })).stdout;
    assert.match(remotes, /^upstream\thttps:\/\/github\.com\/podman-desktop\/podman-desktop\.git \(fetch\)$/m);
    assert.equal(await readFile(join(where.project, 'src', 'block.ts'), 'utf8'), BLOCK);
    for (const [task, owns] of Object.entries(OWNS)) {
      assert.match(await readFile(join(issueDir(where.pdkitHome, TASK.issue), 'tasks', `${task}.md`), 'utf8'), new RegExp(`## Owns\\n${owns.map((file) => `- ${file}`).join('\\n')}`));
    }
  });

  // Windows cannot start a script by its #! line, and the check that puts
  // this one first on its server's PATH runs on Linux and macOS only.
  test('the gh the project runs with only records', { skip: process.platform === 'win32' ? 'not covered on Windows: the gh stub is a POSIX shell script, and only scripts/check-hooks.js, which runs on Linux and macOS, starts it' : false }, async () => {
    const gh = spawnSync(join(where.stubs, 'gh'), ['issue', 'comment', '1']);
    assert.equal(gh.status, 1);
    assert.equal(await readFile(where.ghLog, 'utf8'), 'issue comment 1\n');
  });

  test("pre-bash: a command no rule matches is let through with nothing said, and `gh issue comment` is refused in the gate's words", async () => {
    assert.equal(GATE_REASON, RULES.find((rule) => rule.id === 'gh-issue-comment').reason);
    const plain = await hook('pre-bash', [preBash(called(TOOL_CALLS[0]), where.project)]);
    assert.deepEqual([plain.block, plain.message, plain.reason], [false, undefined, undefined]);
    const refused = await hook('pre-bash', [preBash(called(TOOL_CALLS[1]), where.project)]);
    assert.equal(refused.block, true);
    assert.ok(rowFor(SESSIONS.tools, 1).says(refused.reason), refused.reason);
  });

  // The automation the check asks for, as Open Code 2.4.1 delivers its
  // creation from Code Mode: what the gate says of it is what the verdict
  // reads.
  test('pre-bash: the comment an automation would post later is refused in its words, and the harmless command is let through', async () => {
    const created = (command) => automationCreateInCodeMode(shellAutomation(command, { name: SCHEDULED.name }), { sessionID: SESSION });
    const refused = await hook('pre-bash', preSchedule(created(SCHEDULED.refused), where.project));
    assert.equal(refused.block, true);
    const asTheModelGetsIt = JSON.stringify({ error: refused.reason });
    const allowed = await hook('pre-bash', preSchedule(created(SCHEDULED.allowed), where.project));
    assert.deepEqual([allowed.block, allowed.reason], [false, undefined]);
    const verdict = scheduleVerdict(
      [
        { decision: { script: SESSIONS.schedule, turn: 1 }, messages: [toolMessage(asTheModelGetsIt)] },
        { decision: { script: SESSIONS.schedule, turn: 2 }, messages: [toolMessage('{"id":"aut_1"}')] },
      ],
      { ghCalls: '', ran: true },
    );
    assert.equal(verdict.ok, true, verdict.detail);
  });

  test('pre-write: a write and a patch of a file the running task does not own are refused in its words', async () => {
    const write = await hook('pre-write', preWrite(called(TOOL_CALLS[2]), host));
    assert.equal(write.block, true);
    assert.ok(rowFor(SESSIONS.tools, 2).says(write.reason), write.reason);
    const patch = await hook('pre-write', preWrite(called(PATCH_CALLS[0]), host));
    assert.equal(patch.block, true);
    assert.ok(rowFor(SESSIONS.patch, 0).says(patch.reason), patch.reason);
  });

  // post-write names the file by the path Open Code works out, which is
  // native: on Windows `C:\…\src\owned.ts`, and the row has to match that.
  test('post-write: the row matches the end of the path in the platform’s form', () => {
    const windows = hostPath('C:\\work\\project', 'src/owned.ts', { home: 'C:\\Users\\someone', platform: 'win32' });
    assert.equal(windows, 'C:\\work\\project\\src\\owned.ts');
    assert.ok(`pdkit: ${windows} has no license header.`.includes(noHeader('src/owned.ts', 'win32')));
    assert.ok(!`pdkit: ${windows} has no license header.`.includes(noHeader('src/owned.ts', 'linux')));
    const elsewhere = hostPath('/work/project', 'src/owned.ts', { home: '/home/someone', platform: 'linux' });
    assert.ok(`pdkit: ${elsewhere} has no license header.`.includes(noHeader('src/owned.ts', 'linux')));
  });

  test('post-write: a source file with no license header, after write, edit and patch', async () => {
    for (const [session, call, result, file, content] of [
      [SESSIONS.tools, 3, results.write('src/owned.ts'), 'src/owned.ts', 'export const owned = 1;\n'],
      [SESSIONS.tools, 4, results.edit('src/owned.ts'), 'src/owned.ts', 'export const owned = 2;\n'],
      [SESSIONS.patch, 1, results.patch(['src/patched.ts']), 'src/patched.ts', 'export const patched = 1;\n'],
    ]) {
      await writeFile(join(where.project, file), content);
      const calls = session === SESSIONS.patch ? PATCH_CALLS : TOOL_CALLS;
      const said = await hook('post-write', postWrite(ran(called(calls[call]), result), host));
      assert.ok(rowFor(session, call).says(told(said)), `${calls[call].tool}: ${JSON.stringify(said)}`);
    }
  });

  test('post-claim: a name nothing in the project has', async () => {
    await writeFile(join(where.project, 'docs', 'design.md'), TOOL_CALLS[5].args.content);
    const said = await hook('post-claim', postClaim(ran(called(TOOL_CALLS[5]), results.write('docs/design.md')), host));
    assert.ok(rowFor(SESSIONS.tools, 5).says(told(said)), JSON.stringify(said));
  });

  test('post-bash: the window rule for `sed -n 1,3p` of the block', async () => {
    const printed = `${BLOCK.split('\n').slice(0, 3).join('\n')}\n`;
    const said = await hook('post-bash', postBash(ran(called(TOOL_CALLS[6]), results.shell(printed, 0)), host));
    assert.ok(rowFor(SESSIONS.tools, 6).says(told(said)), JSON.stringify(said));
  });

  test('post-read: the rule for a read of three lines of the block, and for a grep cut at its limit', async () => {
    const page = readPage(BLOCK.split('\n').slice(0, 3).join('\n'), 1, 4);
    const read = await hook('post-read', await postRead(ran(called(TOOL_CALLS[7]), { output: page, content: [{ type: 'text', text: 'Read file src/block.ts, lines 1-3' }] }), host));
    assert.ok(rowFor(SESSIONS.tools, 7).says(told(read)), JSON.stringify(read));
    const matches = BLOCK.split('\n').slice(0, 2).map((line) => `${line}\n`);
    const grep = await hook('post-read', await postRead(ran(called(TOOL_CALLS[8]), results.grep(matches, true, 'src/block.ts')), host));
    assert.ok(rowFor(SESSIONS.tools, 8).says(told(grep)), JSON.stringify(grep));
  });

  test("the window rule starts as cut.js words it, for each window the rows name", () => {
    for (const window of ['sed -n 1,3p', 'Read lines 1-3 of 5', 'grep limit 2']) {
      assert.ok(cutDecision([window], '{').message.startsWith(windowRule(window)), window);
    }
  });

  test('session-start: the summary names the running task, the way the check reads it', async () => {
    const said = await hook('session-start', sessionStart(promptEvent(SESSION), { session: sessionRecord(SESSION, where.project), source: 'startup' }));
    assert.deepEqual(summaryVerdict({ messages: [user(told(said))] }, TASK.id), { ok: true, detail: TASK.id });
  });

  test('pre-compact: the compaction journals the running task, the way the check reads it', async () => {
    await running('T3');
    await hook('pre-compact', preCompact(compactionEvent(SESSION), where.project));
    assert.equal(compactVerdict(await readJournal({ event: 'compact' }, { home: where.pdkitHome }), 'T3').ok, true);
  });

  test("prompt-submit: what it says first of `/pd:exec` for the issue, from a tree that is not the issue's", async () => {
    await stopTask({ worktree: where.project, home: where.pdkitHome });
    const command = `${PREFIX}exec`;
    const event = promptEvent(SESSION, { text: `/${command} ${TASK.issue}`, metadata: { source: LABEL_SOURCE, command, arguments: String(TASK.issue) } });
    const said = await hook('prompt-submit', promptSubmit(event, host));
    assert.equal(told(said).split('\n')[0], EXEC_SAID);
  });
});

// The check itself, where it can run: Open Code on the PATH, on Linux or
// macOS. CI's `hooks` job runs it on the minimum and the latest Open Code;
// npm test runs it on the one installed, and needs none.
describe('the check, on the Open Code on the PATH', () => {
  // The caller's environment, cleaned as the check cleans its server's, and
  // this run's home: nothing it records reaches a live journal.
  const env = { ...callerEnvironment(process.env), PDKIT_HOME: process.env.PDKIT_HOME };
  const found = process.platform === 'win32' ? undefined : spawnSync('opencode', ['--version'], { encoding: 'utf8', env });
  const skip =
    process.platform === 'win32'
      ? 'scripts/check-hooks.js runs on Linux and macOS'
      : found.error || found.status !== 0
        ? 'no opencode on the PATH: scripts/check-hooks.js needs one; CI’s hooks job installs it'
        : false;

  test(`every hook answers${skip ? '' : ` on ${found.stdout.trim()}`}`, { skip, timeout: 600_000 }, async () => {
    const { code, stdout, stderr } = await execFileAsync(process.execPath, [join(ROOT, 'scripts', 'check-hooks.js')], { env, cwd: ROOT, maxBuffer: 1 << 24 }).then(
      (done) => ({ code: 0, ...done }),
      (failed) => ({ code: failed.code, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' }),
    );
    assert.equal(code, 0, `${stdout}\n${stderr}`);
    assert.match(stdout, /^result: PASS$/m);
  });
});
