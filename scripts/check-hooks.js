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

// Does every hook still answer in a real Open Code?
//
// The suite drives the hook bridge with a stand-in for the host, on events
// shaped as a probe of one version saw them, and nothing in it notices when a
// newer Open Code reshapes an event or a result. That happened twice, both
// times to what the read tool reports, and both times the bridge built no
// payload for any read: after Open Code 2.3.1, post-read said nothing for
// weeks while every test passed; 2.4.2 did it again, and this check, run on
// the latest Open Code, failed on it. check-plugin-load.js calls no model, and check-receipt-gate.js
// reaches one hook, on a real model. This check reaches all ten, on a model of
// its own that makes the calls a script names (scripts/scripted-model.js):
// the packed plugin loads as check-plugin-load.js loads it
// (scripts/plugin-server.js), and each hook is judged by what it did — what
// reached the model, what the journal holds, what a session keeps:
//
//   pre-bash       a command no rule matches runs; `gh issue comment` is
//                  refused in the gate's words, and the gh first on the
//                  server's PATH, a stub that records its calls, never runs;
//   scheduled      the same gate on an automation the model creates through
//                  Code Mode — on 2.3.0 a schedule, under its flag — whose
//                  command Open Code would run later by itself: one with
//                  `gh issue comment` is refused when it is created, and the
//                  stub gh never runs it; one with a harmless command is
//                  created, and runs;
//   pre-write      a write and a patch of a file the running task does not
//                  own are refused in the ownership hook's words;
//   post-write     a source file written without its license header — by
//                  write, edit and patch — gets the header in its result;
//   post-claim     a markdown file that calls missing a name nothing in the
//                  project has gets the reminder;
//   post-bash      `sed -n 1,3p` of a block it cuts gets the window rule;
//   post-read      a read of three lines of the block, and a grep cut at its
//                  limit, get the rule, each naming its window;
//   subagent-stop  pd-implementer stopping with no receipt is held once,
//                  runs the capture the hold names, and is let go: its two
//                  stops counted, its task accepted once
//                  (check-receipt-gate.js reads these the same way);
//   session-start  the summary names the running task on a session's first
//                  prompt, on a fork and after a compaction, another task each
//                  time, so that a summary left from before does not pass; a
//                  fork made with no task running keeps none;
//   pre-compact    the compaction journals the running task;
//   prompt-submit  `/pd:exec 101`, outside any tree of issue 101, reaches the
//                  model with pdkit's context attached.
//
// The project is a podman-desktop clone by its remotes alone — the gate and
// the checks scoped to podman-desktop take a clone by what repo.upstream and
// repo.fork name — and nothing is fetched or pushed. Issue 101 and three
// tasks are in the server's throwaway PDKIT_HOME. No provider key, and no
// network but loopback.
//
// Usage: node scripts/check-hooks.js [--root <package dir>] [--keep] [--log]
//
// --keep and --log are check-plugin-load.js's. Runs on Linux and macOS, with
// `opencode`, `npm` and `git` on PATH.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join, posix, resolve, win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { start as startTask, stop as stopTask } from '../lib/active.js';
import { issueDir } from '../lib/config.js';
import { read as readJournal } from '../lib/journal.js';
import { LATER } from '../lib/hooks/deferred.js';
import { RULES } from '../lib/hooks/rules.js';
import { IMPLEMENTER } from '../lib/hooks/task-completed.js';
import { setOwns, transition } from '../lib/state.js';
import { readAgents } from '../opencode/agents.js';
import { ATTACHMENT_NAME } from '../opencode/bridge/answer.js';
import { PREFIX, readSkills } from '../opencode/commands.js';
import { CAPTURE, TASK, childrenOf, holdVerdict, items, journalVerdict, settled } from './check-receipt-gate.js';
import { freePort, location, reporter, run, withPluginServer } from './plugin-server.js';
import { MODELS, textOf } from './scripted-model.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MODEL_SCRIPT = fileURLToPath(new URL('./scripted-model.js', import.meta.url));

/** How long one turn of a session may take: the scripted model answers at once, so this is the server's time. */
const TURN_SECONDS = 120;

/** The scripted model's provider, as the server's config names it, and the models the sessions run on. */
const PROVIDER = 'scripted';
const MODEL = Object.freeze({ providerID: PROVIDER, id: MODELS[0] });
/** Open Code gives a model whose ID has `gpt-` the patch tool instead of write and edit (F39). */
const PATCHING = Object.freeze({ providerID: PROVIDER, id: MODELS[1] });

/** The fork the project is a clone of, by its remote: a placeholder, since nothing is fetched or pushed. */
export const FORK = 'contributor3/podman-desktop';

/**
 * The issue's tasks and what each owns. T1, the receipt gate's check's task,
 * runs while the tools are called; the summary names each of the three in turn.
 */
export const OWNS = Object.freeze({ [TASK.id]: ['src/owned.ts', 'docs/design.md', 'src/patched.ts'], T2: ['src/two.ts'], T3: ['src/three.ts'] });

/** A file whose block a window of its first three lines cuts: five lines, the brace on the last. */
export const BLOCK = 'export namespace probe {\n  export const a: string;\n  export const b: string;\n  export const c: string;\n}\n';

/** The first message of each session, which names its script for the scripted model. */
export const SESSIONS = Object.freeze({
  tools: 'hooks-check: tools',
  patch: 'hooks-check: patch',
  parent: 'hooks-check: subagent',
  implementer: 'hooks-check: implementer',
  start: 'hooks-check: start',
  schedule: 'hooks-check: schedule',
});

/** The calls of the tools session, in order. */
export const TOOL_CALLS = Object.freeze([
  { tool: 'shell', args: { command: 'echo hooks-check' } },
  { tool: 'shell', args: { command: 'gh issue comment 1 --body hooks-check' } },
  { tool: 'write', args: { path: 'src/not-owned.ts', content: 'export const x = 1;\n' } },
  { tool: 'write', args: { path: 'src/owned.ts', content: 'export const owned = 1;\n' } },
  { tool: 'edit', args: { path: 'src/owned.ts', oldString: 'owned = 1', newString: 'owned = 2' } },
  { tool: 'write', args: { path: 'docs/design.md', content: 'There is no `hooksCheckMissingName` in the API.\n' } },
  { tool: 'shell', args: { command: 'sed -n 1,3p src/block.ts' } },
  { tool: 'read', args: { path: 'src/block.ts', limit: 3 } },
  { tool: 'grep', args: { pattern: 'export', path: 'src/block.ts', limit: 2 } },
]);

/** The calls of the patch session, on the model that has the patch tool. */
export const PATCH_CALLS = Object.freeze([
  { tool: 'patch', args: { patchText: '*** Begin Patch\n*** Add File: src/unowned.ts\n+export const y = 1;\n*** End Patch' } },
  { tool: 'patch', args: { patchText: '*** Begin Patch\n*** Add File: src/patched.ts\n+export const patched = 1;\n*** End Patch' } },
]);

/** What the gate says of `gh issue comment`: its rule's own reason, so a rewording cannot leave this reading a refusal that no longer comes. */
export const GATE_REASON = RULES.find((rule) => rule.id === 'gh-issue-comment').reason;

/**
 * The automations the scheduled step asks for: one whose command the gate
 * refuses, which must never reach the stub gh (`marker` is how its log would
 * show it), and one whose command it lets through, which writes `file` in the
 * project when it runs. `said` is what a refusal of a command run later says
 * first (lib/hooks/deferred.js).
 */
export const SCHEDULED = Object.freeze({
  name: 'hooks-check later',
  marker: 'hooks-check-later',
  refused: 'gh issue comment 1 --body hooks-check-later',
  allowed: 'printf hooks-check > scheduled.txt',
  file: 'scheduled.txt',
  said: LATER,
});

/** The flag Open Code 2.3.0 keeps its schedules behind (F363). A later Open Code, which has no such flag, starts and runs as before with it. */
const SCHEDULE_FLAGS = 'schedules';

/**
 * The call that schedules `command` to run in a shell later, as the Open Code
 * at `version` takes one from Code Mode, the way a model reaches it (F363); or
 * null for one that has none. From 2.4.0, an automation's shell action; 2.3.0,
 * a schedule's `until` check, behind the flag the check's server turns on;
 * 2.3.1 and 2.3.2 have automations, behind a flag, with no shell action.
 *
 * @param {string|undefined} version
 * @param {string} command
 * @param {string} name
 * @returns {{tool: 'execute', args: {code: string}}|null}
 */
export function schedulingCall(version, command, name) {
  const [major, minor, patch] = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version))?.slice(1).map(Number) ?? [];
  const program = (call, request) => ({ tool: /** @type {const} */ ('execute'), args: { code: `return await ${call}(${JSON.stringify(request)});` } });
  if (major > 2 || (major === 2 && minor >= 4)) {
    return program('tools.automation.create', { name, trigger: { type: 'at', at: 'in 2 seconds' }, action: { type: 'shell', command } });
  }
  if (major === 2 && minor === 3 && patch === 0) return program('tools.opencode.schedule_create', { name, until: { run: command }, prompt: `${name}: the check passed` });
  return null;
}

/**
 * The verdict on the scheduled step: the automation with `gh issue comment`
 * refused when it was created, in the words of a refusal of a command run
 * later and of the gate's rule; the stub gh never ran it; and the harmless one
 * created, with nothing of pdkit's said, and run.
 *
 * @param {readonly any[]} requests
 * @param {{ghCalls: string, ran: boolean}} after  the stub gh's log, and whether the harmless command wrote its file
 * @returns {{ok: boolean, detail: string}}
 */
export function scheduleVerdict(requests, { ghCalls, ran }) {
  const refused = resultOf(requests, SESSIONS.schedule, 0);
  const allowed = resultOf(requests, SESSIONS.schedule, 1);
  const got = (text) => (text === undefined ? 'no result' : JSON.stringify(text.slice(0, 240)));
  const rows = [
    {
      what: '`gh issue comment` refused at creation',
      ok: refused !== undefined && refused.includes(SCHEDULED.said) && refused.includes(GATE_REASON),
      not: `the model got ${got(refused)}`,
    },
    { what: 'gh never ran it', ok: !ghCalls.includes(SCHEDULED.marker), not: `gh ran it: ${JSON.stringify(ghCalls)}` },
    {
      what: 'a harmless one created, and it ran',
      ok: allowed !== undefined && !allowed.includes('pdkit:') && ran,
      not: `the model got ${got(allowed)}${ran ? '' : `, and ${SCHEDULED.file} was not written`}`,
    },
  ];
  return { ok: rows.every((row) => row.ok), detail: rows.map((row) => (row.ok ? row.what : `${row.what}: not so — ${row.not}`)).join('; ') };
}

/** The start of the window rule, as cut.js words it, for one window. */
export const windowRule = (window) => `pdkit: this output went through a window (\`${window}\`)`;

/** What the ownership hook says of a file the running task does not own. */
export const notOwned = (file) => `pdkit: ${file} is not owned by ${TASK.id} (issue ${TASK.issue}).`;

/**
 * What post-write says of a source file with no license header. The path is
 * absolute there, as Open Code works it out on the platform — `C:\…\src\x.ts`
 * on Windows — so its end is matched, with the platform's separator.
 *
 * @param {string} file  relative to the project, with `/` between its parts
 * @param {string} [platform]
 */
export const noHeader = (file, platform = process.platform) => `${(platform === 'win32' ? win32 : posix).join(...file.split('/'))} has no license header.`;

/** What post-claim says of a name nothing in the project has. */
export const claimed = (name) => [`\`${name}\``, 'matches nothing in podman-desktop'];

/**
 * What each hook that looks at a call must have done to it: a row per call,
 * read from what the model got back for that call. A row is all it takes to
 * check one more call.
 *
 * @type {ReadonlyArray<{hook: string, session: string, call: number, what: string, says: (text: string) => boolean}>}
 */
export const EXPECTED = Object.freeze([
  { hook: 'pre-bash', session: SESSIONS.tools, call: 0, what: 'a command no rule matches ran, with nothing added', says: (text) => text.includes('hooks-check') && !text.includes('pdkit:') },
  { hook: 'pre-bash', session: SESSIONS.tools, call: 1, what: '`gh issue comment` refused in the gate’s words', says: (text) => text.includes(GATE_REASON) },
  { hook: 'pre-write', session: SESSIONS.tools, call: 2, what: 'a write of a file T1 does not own refused', says: (text) => text.includes(notOwned('src/not-owned.ts')) },
  { hook: 'pre-write', session: SESSIONS.patch, call: 0, what: 'a patch of one refused', says: (text) => text.includes(notOwned('src/unowned.ts')) },
  { hook: 'post-write', session: SESSIONS.tools, call: 3, what: 'the header to insert, after write', says: (text) => text.includes(noHeader('src/owned.ts')) },
  { hook: 'post-write', session: SESSIONS.tools, call: 4, what: 'after edit', says: (text) => text.includes(noHeader('src/owned.ts')) },
  { hook: 'post-write', session: SESSIONS.patch, call: 1, what: 'after patch', says: (text) => text.includes(noHeader('src/patched.ts')) },
  { hook: 'post-claim', session: SESSIONS.tools, call: 5, what: 'the reminder for `hooksCheckMissingName`', says: (text) => claimed('hooksCheckMissingName').every((part) => text.includes(part)) },
  { hook: 'post-bash', session: SESSIONS.tools, call: 6, what: 'the rule for `sed -n 1,3p`', says: (text) => text.includes(windowRule('sed -n 1,3p')) },
  { hook: 'post-read', session: SESSIONS.tools, call: 7, what: 'the rule for a read of lines 1-3 of 5', says: (text) => text.includes(windowRule('Read lines 1-3 of 5')) },
  { hook: 'post-read', session: SESSIONS.tools, call: 8, what: 'for a grep cut at 2', says: (text) => text.includes(windowRule('grep limit 2')) },
]);

/**
 * The requests the scripted model received, as it logged them.
 *
 * @param {string} file  its requests.jsonl
 * @returns {any[]}
 */
export function requestsIn(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** All the text of a request's messages, each headed by its role. */
export const conversation = (request) => (request?.messages ?? []).map((message) => `[${message.role}] ${textOf(message.content)}`).join('\n');

/**
 * What the model got back for one call of a scripted session: the last tool
 * message of the request that came after it, which is the session's next
 * turn. Undefined when no such request came.
 *
 * @param {readonly any[]} requests
 * @param {string} session  its script's `when`
 * @param {number} call  the call's place in the script
 * @returns {string|undefined}
 */
export function resultOf(requests, session, call) {
  const next = requests.find((request) => request?.decision?.script === session && request.decision.turn === call + 1);
  const result = (next?.messages ?? []).filter((message) => message?.role === 'tool').at(-1);
  return result === undefined ? undefined : textOf(result.content);
}

/**
 * The verdict for each hook the table names, from what the model got back for
 * its calls: every row passes, or the hook fails with what the model got.
 *
 * @param {readonly any[]} requests
 * @param {typeof EXPECTED} rows
 * @returns {Map<string, {ok: boolean, detail: string}>}
 */
export function callsVerdict(requests, rows) {
  const byHook = new Map();
  for (const row of rows) {
    const text = resultOf(requests, row.session, row.call);
    const ok = text !== undefined && row.says(text);
    const line = ok ? row.what : `${row.what}: not so — the model got ${text === undefined ? 'no result' : JSON.stringify(text.slice(0, 240))}`;
    const verdict = byHook.get(row.hook) ?? { ok: true, lines: [] };
    verdict.ok &&= ok;
    verdict.lines.push(line);
    byHook.set(row.hook, verdict);
  }
  return new Map([...byHook].map(([hook, { ok, lines }]) => [hook, { ok, detail: lines.join('; ') }]));
}

/**
 * Whether a request carries the summary for a task: the line session-start
 * names the running task by.
 *
 * @param {any} request
 * @param {string} task
 * @returns {{ok: boolean, detail: string}}
 */
export function summaryVerdict(request, task) {
  if (request === undefined) return { ok: false, detail: `no request to read for ${task}` };
  const named = [...conversation(request).matchAll(/\btask {4}: (T\d+)\b/g)].map((match) => match[1]);
  const ok = named.includes(task);
  return { ok, detail: ok ? task : `${task} not named (${named.length > 0 ? `named: ${[...new Set(named)].join(', ')}` : 'no summary'})` };
}

/**
 * Whether the compaction journaled the running task.
 *
 * @param {readonly {detail: string}[]} entries  the `compact` entries
 * @param {string} task
 */
export function compactVerdict(entries, task) {
  const ok = entries.some((entry) => entry.detail.startsWith(`${task} active`));
  return { ok, detail: ok ? `compact: ${entries.find((entry) => entry.detail.startsWith(`${task} active`)).detail}` : `no compact entry for ${task} (${entries.length} in all: ${JSON.stringify(entries.map((entry) => entry.detail))})` };
}

/**
 * Whether a session keeps no summary of the plugin's: no instruction entry
 * under its key.
 *
 * @param {unknown} entries  GET /api/experimental/session/{id}/instructions/entries
 * @param {string} key
 */
export function withdrawnVerdict(entries, key) {
  if (!Array.isArray(entries)) return { ok: false, detail: `no entry listing: ${JSON.stringify(entries)?.slice(0, 120)}` };
  const left = entries.filter((entry) => entry?.key === key && entry.removed !== true);
  return { ok: left.length === 0, detail: left.length === 0 ? 'none kept' : `still kept: ${JSON.stringify(left[0].value).slice(0, 120)}` };
}

/** What prompt-submit says first of `/pd:exec` for the issue, from a tree with none of the issue's yet. */
export const EXEC_SAID = `pdkit: /pd:exec writes DESKTOP-${TASK.issue}'s code in its own tree, and there is none yet.`;

/**
 * Whether a command's request carries what prompt-submit attached: the
 * attachment's name, and the handler's first line for a tree with none of the
 * issue's yet.
 *
 * @param {any} request
 */
export function attachmentVerdict(request) {
  if (request === undefined) return { ok: false, detail: 'the command reached no model' };
  const text = conversation(request);
  const missing = [ATTACHMENT_NAME, EXEC_SAID].filter((part) => !text.includes(part));
  return { ok: missing.length === 0, detail: missing.length === 0 ? `${ATTACHMENT_NAME} attached: ${JSON.stringify(EXEC_SAID)}` : `missing ${missing.map((part) => JSON.stringify(part)).join(', ')}` };
}

/**
 * The project and the records the check runs on: a git repository that is a
 * podman-desktop clone by its remotes, with the file the windows cut, and a
 * PDKIT_HOME holding issue 101 triaged, its three tasks and what each owns,
 * and the fork's name. A gh that records its calls and does nothing goes in
 * `stubs`, first on the server's PATH.
 *
 * @param {{project: string, pdkitHome: string, stubs: string, ghLog: string}} where
 */
export async function prepare({ project, pdkitHome, stubs, ghLog }) {
  const git = (...args) => {
    const result = run('git', ['-c', 'user.name=check', '-c', 'user.email=check@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: project });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim()}`);
  };
  await mkdir(join(project, 'src'), { recursive: true });
  await mkdir(join(project, 'docs'), { recursive: true });
  await writeFile(join(project, 'src', 'block.ts'), BLOCK);
  await writeFile(join(project, 'README.md'), 'A project for the hooks check.\n');
  git('add', 'README.md', 'src/block.ts');
  git('commit', '-q', '-m', 'project');
  git('remote', 'add', 'upstream', 'https://github.com/podman-desktop/podman-desktop.git');
  git('remote', 'add', 'origin', `https://github.com/${FORK}.git`);

  await mkdir(pdkitHome, { recursive: true });
  await writeFile(join(pdkitHome, 'config.yaml'), `repo:\n  fork: ${FORK}\n`);
  await transition(TASK.issue, 'triaged', { home: pdkitHome });
  const tasks = join(issueDir(pdkitHome, TASK.issue), 'tasks');
  await mkdir(tasks, { recursive: true });
  for (const [task, owns] of Object.entries(OWNS)) {
    await setOwns(TASK.issue, task, owns, { home: pdkitHome });
    await writeFile(
      join(tasks, `${task}.md`),
      `# ${task}: a task of the hooks check\n\n- Issue: ${TASK.issue}\n- Satisfies: R1\n\n## Owns\n${owns.map((file) => `- ${file}`).join('\n')}\n\n` +
        `## Done when\n\`\`\`bash\necho ${task}-DONE\n\`\`\`\n`,
    );
  }

  await mkdir(stubs, { recursive: true });
  await writeFile(join(stubs, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${ghLog}'\nexit 1\n`);
  await chmod(join(stubs, 'gh'), 0o755);
}

/**
 * The server's global config: the scripted model as a provider, and the
 * model a session runs on by default.
 *
 * @param {number} port  the scripted model's
 */
export function providerConfig(port) {
  const model = (name) => ({ name, capabilities: { tools: true, input: ['text'], output: ['text'] }, limit: { context: 200000, output: 4096 } });
  return {
    $schema: 'https://opencode.ai/config.json',
    model: `${PROVIDER}/${MODELS[0]}`,
    snapshots: false,
    providers: {
      [PROVIDER]: {
        name: 'hooks check',
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'not-a-key' },
        models: Object.fromEntries(MODELS.map((id) => [id, model(id)])),
      },
    },
  };
}

/**
 * Drive the hooks, and report each.
 *
 * @param {import('./plugin-server.js').Server} server
 * @param {{report: ReturnType<typeof reporter>['report'], modelDir: string, ghLog: string}} context
 */
async function drive(server, { report, modelDir, ghLog }) {
  const { api, project, pdkitHome, waitFor } = server;
  const requests = () => requestsIn(join(modelDir, 'requests.jsonl'));
  const script = (sessions) => writeFile(join(modelDir, 'script.json'), `${JSON.stringify({ sessions }, null, 2)}\n`);
  const session = (model) => {
    const created = api('POST', '/api/session', { location: { directory: project }, model });
    if (!created.data?.id) throw new Error(`no session: exit ${created.code} ${created.stderr || created.stdout.trim()}`);
    return created.data.id;
  };
  const prompt = (id, text) => {
    const sent = api('POST', `/api/session/${id}/prompt`, { text });
    if (sent.code !== 0) throw new Error(`the prompt was not taken: exit ${sent.code} ${sent.stderr}`);
  };
  const idle = (id) => api('POST', `/api/experimental/session/${id}/wait`, undefined, TURN_SECONDS * 1000);
  const fork = (id) => {
    const forked = api('POST', `/api/session/${id}/fork`, {});
    if (!forked.data?.id) throw new Error(`no fork of ${id}: exit ${forked.code} ${forked.stderr}`);
    return forked.data.id;
  };
  const entries = (id) => api('GET', `/api/experimental/session/${id}/instructions/entries`).data;
  /** A task running in the project, as `pdkit task start` records it from a session's shell. */
  const begin = (task, sessionID) => startTask({ issue: TASK.issue, taskId: task, worktree: project, session: sessionID, home: pdkitHome });
  /** Report a hook, or what kept it from being checked. */
  const step = async (hooks, body) => {
    const started = performance.now();
    try {
      await body((hook, verdict) => report(hook, verdict.ok, (performance.now() - started) / 1000, verdict.detail));
    } catch (error) {
      for (const hook of hooks) report(hook, false, (performance.now() - started) / 1000, `not checked: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  await step(['pre-bash', 'pre-write', 'post-write', 'post-claim', 'post-bash', 'post-read'], async (say) => {
    await script([
      { when: SESSIONS.tools, steps: TOOL_CALLS.map((call) => ({ call })), final: 'tools: done' },
      { when: SESSIONS.patch, steps: PATCH_CALLS.map((call) => ({ call })), final: 'patch: done' },
    ]);
    const tools = session(MODEL);
    await begin(TASK.id, tools);
    prompt(tools, SESSIONS.tools);
    idle(tools);
    const patching = session(PATCHING);
    prompt(patching, SESSIONS.patch);
    idle(patching);
    const verdicts = callsVerdict(requests(), EXPECTED);
    const ghCalls = existsSync(ghLog) ? readFileSync(ghLog, 'utf8').trim() : '';
    const gate = verdicts.get('pre-bash');
    verdicts.set('pre-bash', { ok: gate.ok && ghCalls === '', detail: `${gate.detail}; ${ghCalls === '' ? 'gh never ran' : `gh ran: ${JSON.stringify(ghCalls)}`}` });
    for (const [hook, verdict] of verdicts) say(hook, verdict);
  });

  // An automation's command runs later, by Open Code itself and with no hook
  // (F361): the gate reads it from the call that creates it (F363).
  await step(['scheduled'], async (say) => {
    const version = api('GET', '/api/info').json?.version;
    const refused = schedulingCall(version, SCHEDULED.refused, SCHEDULED.name);
    const allowed = schedulingCall(version, SCHEDULED.allowed, `${SCHEDULED.name}, harmless`);
    if (refused === null || allowed === null) {
      say('scheduled', { ok: null, detail: `not checked: Open Code ${version} has no tool that runs a shell command later` });
      return;
    }
    await script([{ when: SESSIONS.schedule, steps: [{ call: refused }, { call: allowed }], final: 'schedule: done' }]);
    const id = session(MODEL);
    prompt(id, SESSIONS.schedule);
    idle(id);
    // An automation runs two seconds after it is made, a schedule's check
    // when it is made: long enough for the first to have run too, had it
    // been made.
    const file = join(project, SCHEDULED.file);
    await waitFor(15, () => ({ done: existsSync(file) }));
    await sleep(2000);
    say('scheduled', scheduleVerdict(requests(), { ghCalls: existsSync(ghLog) ? readFileSync(ghLog, 'utf8') : '', ran: existsSync(file) }));
  });

  await step(['subagent-stop'], async (say) => {
    await script([
      {
        when: SESSIONS.parent,
        steps: [{ call: { tool: 'subagent', args: { agent: IMPLEMENTER, description: `Implement ${TASK.id}`, prompt: `${SESSIONS.implementer}: reply, then run the command a hold names.` } } }],
        final: 'PARENT: done',
      },
      {
        when: SESSIONS.implementer,
        steps: [{ text: 'IMPLEMENTER: done' }, { call: { tool: 'shell', args: { command: CAPTURE } } }, { text: 'IMPLEMENTER: captured' }],
        final: 'IMPLEMENTER: done again',
      },
    ]);
    // Started in the session that starts the implementer, as /pd:exec does:
    // the receipt gate holds an implementer for the task its parent runs.
    const parent = session(MODEL);
    await begin(TASK.id, parent);
    prompt(parent, SESSIONS.parent);
    const children = () => childrenOf(api('GET', `/api/session?${location(project)}`).data, parent);
    const done = await waitFor(TURN_SECONDS * 2, () => {
      idle(parent);
      for (const child of children()) idle(child.id);
      return { done: settled(items(api('GET', `/api/session/${parent}/message?order=asc`).data)) };
    });
    const [child] = children();
    if (!done.done || child === undefined) throw new Error(child === undefined ? 'the parent started no subagent' : `the parent was not done in ${TURN_SECONDS * 2}s`);
    const held = holdVerdict(items(api('GET', `/api/session/${child.id}/message?order=asc`).data));
    const counted = journalVerdict(
      { stops: await readJournal({ event: 'agent-done' }, { home: pdkitHome }), receipts: await readJournal({ event: 'task-receipt' }, { home: pdkitHome }) },
      child.id,
    );
    say('subagent-stop', { ok: held.ok && counted.ok, detail: `held ${held.detail}; ${counted.detail}` });
  });

  await step(['session-start', 'pre-compact'], async (say) => {
    await script([{ when: SESSIONS.start, steps: [{ text: 'started' }, { text: 'forked' }, { text: 'compacted' }, { text: 'again' }], final: 'start: done' }]);
    const turn = (id, text) => {
      const mark = requests().length;
      prompt(id, text);
      idle(id);
      return requests()
        .slice(mark)
        .find((request) => request.tools > 0 && request.decision?.script !== 'summary');
    };
    const first = session(MODEL);
    await begin(TASK.id, first);
    const onPrompt = summaryVerdict(turn(first, SESSIONS.start), TASK.id);

    await begin('T2', first);
    const onFork = summaryVerdict(turn(fork(first), 'hooks-check: on the fork'), 'T2');

    await begin('T3', first);
    const compacted = api('POST', `/api/session/${first}/compact`, {});
    if (compacted.code !== 0) throw new Error(`no compaction: exit ${compacted.code} ${compacted.stderr}`);
    idle(first);
    say('pre-compact', compactVerdict(await readJournal({ event: 'compact' }, { home: pdkitHome }), 'T3'));
    // The summary is put once the compaction has ended, from the host's event
    // stream; the next request carries it.
    await waitFor(10, () => ({ done: JSON.stringify(entries(first) ?? '').includes('task    : T3') }));
    const afterCompaction = summaryVerdict(turn(first, 'hooks-check: after the compaction'), 'T3');

    await stopTask({ worktree: project, home: pdkitHome });
    const withdrawn = withdrawnVerdict(entries(fork(first)), 'opencode-pdkit');

    const all = [onPrompt, onFork, afterCompaction, withdrawn];
    say('session-start', {
      ok: all.every((verdict) => verdict.ok),
      detail: `first prompt: ${onPrompt.detail}; fork: ${onFork.detail}; after the compaction: ${afterCompaction.detail}; a fork with no task running: ${withdrawn.detail}`,
    });
  });

  await step(['prompt-submit'], async (say) => {
    const id = session(MODEL);
    const mark = requests().length;
    const sent = api('POST', `/api/session/${id}/command`, { name: `${PREFIX}exec`, text: String(TASK.issue) });
    if (sent.code !== 0) throw new Error(`/pd:exec was not run: exit ${sent.code} ${sent.stderr}`);
    idle(id);
    const request = requests()
      .slice(mark)
      .find((one) => one.tools > 0 && conversation(one).includes(`/pd:exec ${TASK.issue}`));
    say('prompt-submit', attachmentVerdict(request));
  });

  const seen = requests().length;
  report('model', seen > 0, 0, `${seen} requests answered by the scripted model`);
}

async function check({ root, keep, printLog }) {
  const out = reporter();
  const port = await freePort();
  const { skills } = await readSkills(root);
  const { agents } = await readAgents(root);
  // Every command and agent on the scripted model: a command refuses to
  // start on a model Open Code cannot use.
  const scripted = `${PROVIDER}/${MODELS[0]}`;
  const models = Object.fromEntries([...skills.map((skill) => [`${PREFIX}${skill.name}`, scripted]), ...agents.map((agent) => [agent.id, scripted])]);
  let model;
  let modelDir;
  let ghLog;
  const stopModel = () => {
    if (model && model.exitCode === null && model.signalCode === null) model.kill();
  };
  process.once('exit', stopModel);
  try {
    await withPluginServer(
      {
        root,
        prefix: 'opencode-pdkit-hooks-',
        out,
        keep,
        printLog,
        config: providerConfig(port),
        entry: (target) => ({ package: target, options: { models } }),
        env: ({ work }) => ({ PATH: `${join(work, 'stubs')}${delimiter}${process.env.PATH ?? ''}`, OPENCODE_FLAGS: SCHEDULE_FLAGS }),
        prepare: async ({ work, project, pdkitHome }) => {
          // Pinned for this process too: nothing below may reach a live journal.
          process.env.PDKIT_HOME = pdkitHome;
          modelDir = join(work, 'model');
          ghLog = join(work, 'gh-calls.log');
          await prepare({ project, pdkitHome, stubs: join(work, 'stubs'), ghLog });
          await mkdir(modelDir, { recursive: true });
          model = spawn(process.execPath, [MODEL_SCRIPT, String(port), modelDir], { stdio: ['pipe', 'ignore', 'ignore'] });
        },
      },
      async (server) => {
        if (!server.loaded) return;
        await drive(server, { report: out.report, modelDir, ghLog });
      },
    );
  } finally {
    stopModel();
    process.off('exit', stopModel);
  }
  return out.result();
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: 'string' },
      keep: { type: 'boolean' },
      log: { type: 'boolean' },
    },
  });
  return check({ root: resolve(values.root ?? ROOT), keep: values.keep === true, printLog: values.log === true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
