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

// What Open Code hands the hook bridge, shaped as each version delivers it,
// for the bridge's tests: every event of a hook point, every result of a tool,
// every record of a session, built here and nowhere else.
//
// Each builder says which Open Code it comes from and which fact of the
// porting notes records the shape: Open Code 2.4.1 for every point, from what
// a probe of its hooks recorded (F359), Open Code 2.3.0, the oldest the plugin
// runs on, where it differs, and the version that reshaped something since
// (2.4.2's read, F360). Open Code 2.3.1 reshaped what its read tool reports,
// and post-read was silent on podman-desktop from the day 2.4.0 was installed
// there while every test passed on fixtures of 2.3.0's shape (section 13 of
// the specification): a version that reshapes an event gets a builder of its
// own here, from what a probe of that version saw. The bridge reads a few
// fields of each event; the rest is here because the host sends it, and a
// fixture that drops it is a shape no version sends.
//
// The values are made up and the keys are the host's: a session ID in the
// shape Open Code gives one, a project ID as long as Open Code's, times in
// milliseconds. Every builder takes fields to put over its own, which is how a
// test makes a field odd, missing or another value.

/** A made-up project ID, as long as the ones Open Code derives from a repository's first commit. */
const PROJECT = '0123456789abcdef0123456789abcdef01234567';

/** A model as a session's record and the compaction hook name one (F92, F359). */
const MODEL = Object.freeze({ id: 'echo', providerID: 'mock', variant: 'default' });

/** A session's usage before any request (F163, F359). */
const NO_TOKENS = Object.freeze({ input: 0, output: 0, reasoning: 0, cache: Object.freeze({ read: 0, write: 0 }) });

/**
 * A call's event at execute.before, as Open Code 2.4.1 delivers it (F359):
 * the tool, its definition (`info` — the tool's whole registration, of which
 * the name is kept here), whether Code Mode made the call, the session, agent,
 * message and call, and the input as the model wrote it.
 *
 * @param {string} tool
 * @param {unknown} input
 * @param {object} [fields]
 */
export function toolCall(tool, input, fields = {}) {
  return { tool, info: { name: tool }, codemode: false, sessionID: 'ses_test', agent: 'build', messageID: 'msg_test', id: 'call_test', input, ...fields };
}

/**
 * The same call as Open Code 2.3.0 delivered it (F26): without `info` and
 * `codemode`, which 2.4 added and the bridge does not read.
 *
 * @param {string} tool
 * @param {unknown} input
 * @param {object} [fields]
 */
export function toolCall230(tool, input, fields = {}) {
  const { info: _info, codemode: _codemode, ...call } = toolCall(tool, input);
  return { ...call, ...fields };
}

/**
 * What a model writes for an automation that runs a shell command, as the
 * automation tools of Open Code 2.4.1 and 2.5.1 take it (F363): a name, a
 * trigger, and the action, whose command the host runs in a shell when the
 * trigger fires, with no model and no tool call (F361).
 *
 * @param {unknown} command
 * @param {object} [fields]
 */
export const shellAutomation = (command, fields = {}) => ({ name: 'nightly', trigger: { type: 'at', at: 'in 2 seconds' }, action: { type: 'shell', command }, ...fields });

/** An automation whose action is a prompt for the session that made it, as Open Code 2.4.1 and 2.5.1 take one (F363): nothing a shell runs. */
export const promptAutomation = (prompt) => ({ name: 'remind', trigger: { type: 'at', at: 'in 2 seconds' }, action: { type: 'prompt', prompt } });

/** An automation whose action is a Code Mode program, in the shape Open Code 2.4.1 and 2.5.1 take: no command of the action's own for a shell. */
export const codeAutomation = (code) => ({ name: 'check', trigger: { type: 'every', every: '1 hour' }, action: { type: 'code', code } });

/**
 * automation_create's call at execute.before, as Open Code 2.4.1 and 2.5.1
 * deliver it when the model calls the tool itself, which it does when Code
 * Mode is denied it (F363): with `codemode: false`.
 *
 * @param {unknown} input
 * @param {object} [fields]
 */
export const automationCreate = (input, fields = {}) => toolCall('automation_create', input, fields);

/**
 * The same call as Open Code 2.4.1 and 2.5.1 deliver it from Code Mode, for
 * `tools.automation.create(...)` in the program of an `execute` call (F363):
 * `codemode: true`, and the message of that call. The `execute` call around it
 * reaches execute.before first, with the program as its input.
 *
 * @param {unknown} input
 * @param {object} [fields]
 */
export const automationCreateInCodeMode = (input, fields = {}) => toolCall('automation_create', input, { codemode: true, ...fields });

/**
 * What a model writes for a schedule of Open Code 2.3.0 whose check runs a
 * shell command (F363): `until` or `if`, with `run`, which the host runs in a
 * shell when the schedule is created and on every slot after it.
 *
 * @param {'until'|'if'} check
 * @param {unknown} run
 * @param {object} [fields]
 */
export const shellSchedule230 = (check, run, fields = {}) => ({ name: 'watch', ...(check === 'if' ? { when: { every: '1 minute' } } : {}), [check]: { run }, prompt: 'Look at it.', ...fields });

/**
 * schedule_create's call at execute.before, as Open Code 2.3.0 delivers it with
 * its `schedules` flag on (F363): `opencode_schedule_create`, called directly
 * or from Code Mode alike, without the two fields 2.4 added (toolCall230).
 *
 * @param {unknown} input
 * @param {object} [fields]
 */
export const scheduleCreate230 = (input, fields = {}) => toolCall230('opencode_schedule_create', input, fields);

/**
 * A call's event at execute.after once the tool has run, as Open Code 2.3.0
 * and 2.4.1 deliver it (F28, F359): the call's own fields, `status`, and the
 * tool's result. Pass a call of the version wanted.
 *
 * @param {object} call  toolCall() or toolCall230()
 * @param {object} result
 * @param {string} [status]
 */
export const ran = (call, result, status = 'completed') => ({ ...call, status, result });

/**
 * A call's event at execute.after when the tool failed, as Open Code 2.3.0 and
 * 2.4.1 deliver it (F265, F359): the error, and no result.
 *
 * @param {object} call
 * @param {string} message
 */
export const failed = (call, message) => ({ ...call, status: 'error', error: { _tag: 'Tool.Error', message } });

/** A result's text part (F28). */
const text = (value) => ({ type: 'text', text: value });

/**
 * What each tool but read reports to execute.after, as Open Code 2.3.0 and
 * 2.4.1 report it (F43, F52, F264, F359). read is readPage() and its kin:
 * its output changed in 2.3.1 and again in 2.4.2 (F358, F360).
 */
export const results = Object.freeze({
  /** write: a line for the file, as output and as text; no metadata (F43). */
  write: (path) => ({ output: `Created file successfully: ${path}`, content: [text(`Created file successfully: ${path}`)] }),
  /** edit: a line for the file, and its diff in the metadata (F43). */
  edit: (path) => ({
    output: `Edited ${path} (1 replacement)`,
    content: [text(`Edited ${path} (1 replacement)`)],
    metadata: { files: [{ file: path, patch: `Index: ${path}\n`, status: 'modified', additions: 1, deletions: 1 }] },
  }),
  /** patch: no output, a line per file, and their diffs in the metadata (F43). */
  patch: (files) => ({
    output: {},
    content: [text(`Success. Updated the following files:\n${files.map((file) => `M ${file}`).join('\n')}`)],
    metadata: { files: files.map((file) => ({ file, patch: `Index: ${file}\n`, status: 'modified', additions: 1, deletions: 1 })) },
  }),
  /**
   * shell, for a command that ran in the foreground: what it printed, stdout
   * and stderr in one, and its exit code (F264); a code other than 0 is a
   * second text part. Open Code reports a command that printed nothing as
   * `(no output)`.
   */
  shell: (output, exitCode) => ({
    output: { exitCode, wallTimeSeconds: 0.02, output },
    content: [text(output), ...(exitCode === 0 ? [] : [text(`Exit code: ${exitCode}`)])],
    metadata: { status: 'completed', truncated: false, exit: exitCode },
  }),
  /** grep: the matches, each with its line's text, and whether the limit cut them (F52, F265). */
  grep: (texts, truncated, file = 'api.d.ts') => ({
    output: texts.map((line, i) => ({ entry: { path: file, type: 'file' }, line: i + 1, offset: 0, text: line, submatches: [] })),
    content: [text(`Found ${texts.length} matches`)],
    metadata: { matches: texts.length, truncated },
  }),
});

/** How many lines a page's text holds: none when it is empty. */
const lineCount = (content) => (content === '' ? 0 : content.split('\n').length);

/**
 * A page of a text file, as the read tool of Open Code 2.4.1 reports one
 * (F358), in the shape it has had from 2.3.1 (F360): where it starts, how many
 * lines it holds, and, when lines follow it, the line to go on from.
 *
 * @param {string} content  the lines, without their numbers
 * @param {number} offset
 * @param {number} [next]
 */
export const readPage = (content, offset, next) => ({ type: 'text', offset, lineCount: lineCount(content), ...(next === undefined ? {} : { next }), content });

/**
 * A whole file, as the read tool of Open Code 2.4.1 reports one read with
 * neither offset nor limit while it has at most 2000 lines and 50 KB (F358),
 * as from 2.3.1 (F360): a page from its first line with none after it, which
 * keeps the file's last line feed.
 *
 * @param {string} content
 */
export const readWhole = (content) => ({ type: 'text', offset: 1, lineCount: lineCount(content.replace(/\n$/, '')), content });

/**
 * A page of a text file, as the read tool of Open Code 2.4.2 and later
 * reports one — probes of 2.4.2 and of 2.5.1 saw the same (F360): 2.4.1's
 * without `lineCount`, which the tool still counts and no longer reports to a
 * plugin. Every line of the page is shown, joined by line feeds.
 *
 * @param {string} content
 * @param {number} offset
 * @param {number} [next]
 */
export const readPage242 = (content, offset, next) => ({ type: 'text', offset, ...(next === undefined ? {} : { next }), content });

/** A whole file, as the read tool of Open Code 2.4.2 and later reports one read with neither offset nor limit (F360): the file as it is, its last line feed kept. */
export const readWhole242 = (content) => ({ type: 'text', offset: 1, content });

/**
 * A page of a text file, as Open Code 2.3.0 reported one (F48): whether lines
 * follow it is a flag.
 */
export const readPage230 = (content, offset, truncated, next) => ({ type: 'text-page', content, mime: 'video/mp2t', offset, truncated, ...(next === undefined ? {} : { next }) });

/** A whole file, as Open Code 2.3.0 reported one under 50 KB read with neither offset nor limit, however many lines it had (F48). */
export const readWhole230 = (path, content) => ({ type: 'file', uri: `file:///${path}`, name: path, content, encoding: 'utf8', mime: 'video/mp2t' });

/** A directory, as the read tool of Open Code 2.4.1 reports one (F358). */
export const readDirectory = (entries, next) => ({ type: 'directory', entries, ...(next === undefined ? {} : { next }) });

/** A directory, as Open Code 2.3.0 reported one (F48). */
export const readDirectory230 = (entries, next) => ({ type: 'list-page', entries: entries.map((path) => ({ path, type: path.endsWith('/') ? 'directory' : 'file' })), truncated: next !== undefined, ...(next === undefined ? {} : { next }) });

/** An image or a PDF, as the read tool of Open Code 2.4.1 reports one (F358). */
export const readMedia = (path, mime = 'image/png') => ({ type: 'media', uri: `file:///${path}`, mime, name: path });

/** An image, as Open Code 2.3.0 reported one: a file in base64 (F48). */
export const readMedia230 = (path, mime = 'image/png') => ({ type: 'file', uri: `file:///${path}`, name: path, content: 'iVBORw0K', encoding: 'base64', mime });

/**
 * A session's record, as ctx.session.get gives it in Open Code 2.3.0 and
 * 2.4.1 (F42, F54, F92, F359): a session a person drives, created and not run.
 * A subagent's has `parentID`, `agent` and the title its parent gave it, a
 * fork `fork`, and a session that ran `time.busy`, `time.idle` and `outcome`
 * (sessionRecord's fields below).
 *
 * @param {string} id
 * @param {string|undefined} directory
 * @param {object} [fields]
 */
export function sessionRecord(id, directory, fields = {}) {
  return {
    id,
    projectID: PROJECT,
    model: MODEL,
    cost: 0,
    tokens: NO_TOKENS,
    time: { created: 1794850025467, updated: 1794850025472 },
    location: { directory },
    ...fields,
  };
}

/** The record of a subagent's session (F54, F359): its parent, its agent, and the description it was started with as its title. */
export const childRecord = (id, directory, parentID, agent, fields = {}) => sessionRecord(id, directory, { parentID, agent, title: `Implement ${agent}`, ...fields });

/** The record of a session after a run that ended (F329, F359). */
export const ranRecord = (id, directory, fields = {}) =>
  sessionRecord(id, directory, { outcome: 'succeeded', time: { created: 1794850025467, updated: 1794850025924, busy: 1794850025888, idle: 1794850025921 }, title: 'Session', ...fields });

/** The record of a fork (F166, F271, F359): the session it was forked from, and where. */
export const forkRecord = (id, directory, from, fields = {}) =>
  sessionRecord(id, directory, { fork: { sessionID: from, boundary: { type: 'through', messageID: 'msg_1' } }, title: 'Session (fork #1)', ...fields });

/**
 * The prompt hook's event, as Open Code 2.3.0 and 2.4.1 deliver it (F75,
 * F359): the session, the message to be, the prompt — its text, and its files
 * when it has any — the label a command put on it (D6, F80), and how it is
 * delivered.
 *
 * @param {string} sessionID
 * @param {{text?: string, files?: unknown[], metadata?: unknown}} [prompt]
 * @param {object} [fields]
 */
export function promptEvent(sessionID, { text: words = 'Go on.', files, metadata } = {}, fields = {}) {
  return {
    sessionID,
    messageID: 'msg_test',
    prompt: { text: words, ...(files === undefined ? {} : { files }) },
    ...(metadata === undefined ? {} : { metadata }),
    delivery: 'steer',
    ...fields,
  };
}

/** The fork hook's event, as Open Code 2.3.0 and 2.4.1 deliver it (F271, F359): the fork, and nothing else. */
export const forkEvent = (sessionID) => ({ sessionID });

/**
 * experimental.idle's event, as Open Code 2.3.0 and 2.4.1 deliver it (F57,
 * F359): the session, and the background work still running in it or below
 * it — none here. 2.4 added kinds of background work (`codemode`, `video`);
 * the bridge reads none.
 */
export const idleEvent = (sessionID) => ({ sessionID, background: [] });

/**
 * The compaction hook's event, as Open Code 2.3.0 and 2.4.1 deliver it (F72,
 * F285, F359): the session, and what the summary would be asked with — no
 * directory, and no word of whether the compaction was asked for.
 *
 * @param {string} sessionID
 * @param {object} [fields]
 */
export const compactionEvent = (sessionID, fields = {}) => ({ sessionID, model: MODEL, system: [], messages: [], options: { maxTokens: 4096 }, agent: 'build', tools: {}, ...fields });

/** The fields every event of the host's stream carries (F56, F359). */
const streamed = (type, sessionID, seq) => ({ id: `evt_${type.replaceAll('.', '_')}_${sessionID}`, created: 1794850026000, type, durable: { aggregateID: sessionID, seq, version: 1 } });

/**
 * An event of a session on the host's stream, of a type the bridge does not
 * follow and no probe recorded: the stream's own fields (F56, F359), and the
 * session as its data.
 *
 * @param {string} type
 * @param {string} sessionID
 */
export const sessionEvent = (type, sessionID) => ({ ...streamed(type, sessionID, 9), data: { sessionID } });

/**
 * `session.compaction.ended` on the host's event stream, as Open Code 2.3.0
 * and 2.4.1 publish it (F70, F359): the session, why it was compacted, the
 * model, the summary and its cost.
 *
 * @param {string} sessionID
 * @param {string|undefined} directory
 */
export const compactionEnded = (sessionID, directory) => ({
  ...streamed('session.compaction.ended', sessionID, 19),
  location: { directory },
  data: { sessionID, reason: 'auto', model: MODEL, text: '## Objective\n- (none)', cost: 0, tokens: NO_TOKENS },
});

/**
 * The end of a run that no stop follows, on the host's event stream, as Open
 * Code 2.3.0 and 2.4.1 publish it (F57, F359): `session.execution.failed` with
 * its error, or `session.execution.interrupted` with why.
 *
 * @param {'session.execution.failed'|'session.execution.interrupted'} type
 * @param {string} sessionID
 */
export const executionEnded = (type, sessionID) => ({
  ...streamed(type, sessionID, 9),
  data: type === 'session.execution.interrupted' ? { sessionID, reason: 'user' } : { sessionID, error: { type: 'provider.invalid-request', message: 'Bad request', status: 400 } },
});
