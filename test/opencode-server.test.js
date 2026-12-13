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

// The plugin's entry point, run against a stand-in for the context Open Code
// passes to setup().
//
// What is pinned here is what no session would show until it went wrong: that
// the gate's callback is registered before anything that can fail, that a
// plugin which could not load refuses every shell command instead of letting
// them all through, that below the minimum Open Code version only the gate
// and refusing commands are registered, and that cleanup closes what the
// plugin opened itself and leaves the registrations to the host (F250). The
// stand-in records every registration in order; a broken plugin is a copy of
// opencode/ with one file replaced.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import plugin from '../opencode/server.js';
import { HOOK_HANDLERS } from '../lib/hooks/events.js';
import { minimumVersion, unavailableSummary } from '../lib/opencode-version.js';
import { automationCreate, compactionEvent, promptAutomation, promptEvent, ran as ranCall, readPage, readWhole, results, shellAutomation, toolCall } from './helpers/opencode-events.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

const RELEASE = Object.freeze({ name: 'cli', version: '2.3.0', channel: 'latest' });
const OLD = Object.freeze({ name: 'cli', version: '2.2.7', channel: 'latest' });

const FULL = [
  // The gate's, which the entry point registers itself, first.
  'tool.hook execute.before',
  // pre-write's, which the bridge registers on the same point.
  'tool.hook execute.before',
  'tool.hook execute.after',
  // subagent-stop's, on the point a session reaches before it goes idle.
  'session.hook experimental.idle',
  // session-start's and prompt-submit's, in one callback, on a prompt —
  // a session's first, a pdkit command's; session-start's on a fork.
  'session.hook prompt',
  'session.hook fork',
  // pre-compact's, on a compaction, before the summary is asked for.
  'session.hook compaction',
  'shell.hook create.before',
  // The answer that keeps the plugin's own files readable under a strict config.
  'permission.hook evaluate',
  // The tools of Open Code's own that edit shows besides write and edit,
  // taken out of the agents' requests before the agents are registered.
  'session.hook context',
  'session.hook compaction',
  'session.hook generate',
  'agent.transform',
  // What a command's allowed-tools lets run without a question: the prompt
  // hook that ends the grant, then the answer, before the commands.
  'session.hook prompt',
  'permission.hook evaluate',
  'command.transform',
  'skill.transform',
];

/**
 * A shell event as execute.before receives it from Open Code 2.4.1
 * (toolCall: input as the model wrote it). The bridge runs the real gate on
 * it, in the stand-in's directory — a plain temporary directory, not a
 * repository — where `git status` matches no rule and `git add -A` is
 * refused: nothing proves the directory is not podman-desktop
 * (lib/hooks/scope.js).
 */
const shell = (command = 'git status') => toolCall('shell', { command });

/** The directory the stand-in's location names. */
const DIRECTORY = tmpdir();

/** A write's event at execute.before, as Open Code 2.4.1 delivers it (toolCall). */
const write = () => toolCall('write', { path: 'a.txt', content: 'a' });

/**
 * A stand-in for setup()'s context: every hook and transform registration is
 * recorded in order, with its callback, and each gets a handle of its own
 * that says whether it was disposed. `fail` names registrations that reject.
 */
function host({ app = RELEASE, options, fail = [] } = {}) {
  const order = [];
  const callbacks = new Map();
  const registrations = [];
  const record = (name, callback) => {
    if (fail.includes(name)) throw new Error(`${name} is unavailable`);
    order.push(name);
    callbacks.set(name, [...(callbacks.get(name) ?? []), callback]);
    const registration = {
      name,
      disposed: false,
      dispose: async () => {
        registration.disposed = true;
      },
    };
    registrations.push(registration);
    return registration;
  };
  const hooks = (domain) => ({ hook: async (name, callback) => record(`${domain}.hook ${name}`, callback) });
  const transform = (domain) => ({ transform: async (callback) => record(`${domain}.transform`, callback) });

  const ctx = {
    app,
    options,
    location: { directory: DIRECTORY, project: { id: 'global', directory: DIRECTORY, canonical: DIRECTORY } },
    tool: hooks('tool'),
    session: hooks('session'),
    event: { subscribe: async function* () {} },
    shell: hooks('shell'),
    permission: hooks('permission'),
    agent: transform('agent'),
    command: transform('command'),
    skill: transform('skill'),
  };
  return {
    ctx,
    order,
    registrations,
    gate: (event) => callbacks.get('tool.hook execute.before')[0](event),
    callbacks: (name) => callbacks.get(name) ?? [],
  };
}

/**
 * An event stream as ctx.event.subscribe gives one, open until the signal it
 * was given ends it. `streams` gets one entry per subscription: the types it
 * asked for, its signal, whether its reader waits on it, and whether the
 * reader was told it ended.
 */
function stream(options, streams) {
  const entry = { types: options?.types, signal: options?.signal, waiting: false, closed: false };
  streams.push(entry);
  const end = () => {
    entry.waiting = false;
    entry.closed = true;
    return { done: true, value: undefined };
  };
  return {
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (entry.signal?.aborted) return Promise.resolve(end());
          entry.waiting = true;
          return new Promise((resolve) => entry.signal?.addEventListener('abort', () => resolve(end()), { once: true }));
        },
        return: () => Promise.resolve(end()),
      };
    },
  };
}

/** Until what is due on the event loop has run: the readers of the streams have had their turn. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** Run transform callbacks against an editor that records every call made on it. */
function edits(callbacks) {
  const calls = [];
  const editor = new Proxy({}, { get: (_, method) => (...args) => calls.push({ method, args }) });
  for (const callback of callbacks) callback(editor);
  return calls;
}

/** What setup() writes to the server log, one entry per console.error call. */
function logOf(t) {
  const error = t.mock.method(console, 'error', () => {});
  return () => error.mock.calls.map((call) => call.arguments.join(' '));
}

/**
 * A copy of the plugin — the entry point, what it loads, and what the gate's
 * child process runs — with some files replaced (a string) or removed (null).
 * Returns the copy's default export.
 */
async function copy(t, files) {
  const dir = await mkdtemp(join(tmpdir(), 'pdkit-entry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const entry of ['opencode', 'lib', 'bin', 'defaults', 'agents', 'skills', 'package.json']) {
    await cp(join(ROOT, entry), join(dir, entry), { recursive: true });
  }
  for (const [path, content] of Object.entries(files)) {
    if (content === null) await rm(join(dir, path));
    else await writeFile(join(dir, path), content);
  }
  return (await import(pathToFileURL(join(dir, 'opencode', 'server.js')).href)).default;
}

/** Every directory under skills/ with a SKILL.md: each is a command a person can type. */
async function skills() {
  const names = [];
  for (const entry of await readdir(join(ROOT, 'skills'), { withFileTypes: true })) {
    if (entry.isDirectory() && (await stat(join(ROOT, 'skills', entry.name, 'SKILL.md')).catch(() => null))) {
      names.push(entry.name);
    }
  }
  return names.sort();
}

describe('the gate comes first', () => {
  for (const [label, app] of [
    ['on a supported Open Code', RELEASE],
    ['below the minimum', OLD],
  ]) {
    test(`execute.before is the first thing setup registers, ${label}`, async (t) => {
      logOf(t);
      const { ctx, order, gate } = host({ app });

      await plugin.setup(ctx);

      assert.equal(order[0], 'tool.hook execute.before');
      // The entry point registers one callback there, the gate's; on a
      // supported Open Code the bridge adds pre-write's behind it.
      assert.equal(order.filter((name) => name === 'tool.hook execute.before').length, app === OLD ? 1 : 2);
      await assert.rejects(gate(shell('git add -A')), /List the paths explicitly/);
    });
  }
});

describe('on a supported Open Code', () => {
  test('hooks, agents, commands and skills are registered after the gate', async (t) => {
    const log = logOf(t);
    const { ctx, order } = host();

    await plugin.setup(ctx);

    assert.deepEqual(order, FULL);
    assert.deepEqual(log(), []);
  });

  // The agents' own rules are test/opencode-agents.test.js's; this is that
  // the transform the entry point registered adds one agent per file and
  // touches nothing else.
  test('the agents are the files under agents/', async (t) => {
    logOf(t);
    const { ctx, callbacks } = host();

    await plugin.setup(ctx);

    const files = (await readdir(join(ROOT, 'agents'))).filter((name) => name.endsWith('.md')).sort();
    assert.equal(files.length, 11);
    assert.deepEqual(
      edits(callbacks('agent.transform')).map(({ method, args }) => `${String(method)} ${args[0]}`),
      files.map((name) => `update ${name.slice(0, -'.md'.length)}`),
    );
  });

  // The commands' and skills' own rules are test/opencode-commands.test.js's;
  // this is that the transforms the entry point registered add one command
  // per skill under skills/, and the three the model may load as skills, and
  // touch nothing else.
  test('the commands are the skills under skills/, and three of them are skills too', async (t) => {
    logOf(t);
    const { ctx, callbacks } = host();

    await plugin.setup(ctx);

    const skills = (await readdir(join(ROOT, 'skills'), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    assert.equal(skills.length, 25);
    assert.deepEqual(
      edits(callbacks('command.transform')).map(({ method, args }) => `${String(method)} ${args[0].name}`),
      skills.map((name) => `add pd:${name}`),
    );
    assert.deepEqual(
      edits(callbacks('skill.transform')).map(({ method, args }) => `${String(method)} ${args[0].id}`),
      ['add pd:package-map', 'add pd:upstream-rules', 'add pd:worktree-kit'],
    );
  });

  // Loading the plugin must not change what a session does beyond what it
  // registers — and the hooks have nothing to say about this command, this
  // read, this prompt or this compaction.
  test('and the hooks leave alone what they have nothing to say about', async (t) => {
    logOf(t);
    const { ctx, callbacks } = host();

    await plugin.setup(ctx);

    // The events as Open Code 2.4.1 delivers them (test/helpers/opencode-events.js).
    const ran = () => ranCall(shell(), results.shell('ok {\n', 0));
    const event = ran();
    for (const after of callbacks('tool.hook execute.after')) await after(event);
    assert.deepEqual(event, ran());
    // A page to the end of a file, which closes what it opens: post-read runs, and has nothing to say.
    const paged = () =>
      ranCall(toolCall('read', { path: 'a.ts', offset: 5 }), { output: readPage('a {\n}', 5), content: [{ type: 'text', text: 'Read file a.ts, lines 5-6' }], metadata: { truncated: false } });
    const read = paged();
    for (const after of callbacks('tool.hook execute.after')) await after(read);
    assert.deepEqual(read, paged());
    // session-start puts its summary beside the prompt, never in it: Open Code
    // takes the prompt from the event after the hook (F75). prompt-submit
    // looks at a prompt a pdkit command labeled as its own (D6), and a `/pd:`
    // line that arrives as text is not one: no command ran (F78).
    const asked = () => promptEvent('ses_1', { text: '/pd:plan 18248' });
    const prompt = asked();
    for (const before of callbacks('session.hook prompt')) await before(prompt);
    assert.deepEqual(prompt, asked());
    // pre-compact writes in the journal, never in the compaction: a `result`
    // on the event would be taken for the summary (F72).
    const compacting = () => compactionEvent('ses_1', { system: [{ type: 'text', text: 's' }] });
    const compaction = compacting();
    for (const before of callbacks('session.hook compaction')) assert.equal(await before(compaction), undefined);
    assert.deepEqual(compaction, compacting());
  });

  // The gate's rules are test/opencode-gate.test.js's; this is that the
  // callback the entry point registered reaches them.
  test('the gate decides through the bridge', async (t) => {
    logOf(t);
    const { ctx, gate } = host();

    await plugin.setup(ctx);

    await gate(shell('git status'));
    await gate(write());
    await assert.rejects(gate(shell('git add -A')), /List the paths explicitly/);
    // And on the command an automation would run later (lib/hooks/deferred.js).
    await gate(automationCreate(shellAutomation('git status')));
    await assert.rejects(gate(automationCreate(shellAutomation('git add -A'))), /would run this later[\s\S]*List the paths explicitly/);
  });

  // pre-write's rules are test/opencode-owns.test.js's; this is that the
  // callback the bridge registered reaches them, and leaves the gate's calls
  // to the gate. The stand-in's directory is no working tree, so no task
  // runs there and every write is allowed (HK-11).
  test('pre-write decides through the bridge, on write tools only', async (t) => {
    const log = logOf(t);
    const { ctx, callbacks } = host();

    await plugin.setup(ctx);

    const [, preWrite] = callbacks('tool.hook execute.before');
    await preWrite(write());
    await preWrite(toolCall('patch', { patchText: '*** Begin Patch\n*** Delete File: a.txt\n*** End Patch' }));
    await preWrite(shell('git add -A'));
    assert.deepEqual(log(), []);
  });

  // post-write's rules are test/opencode-post-write.test.js's; this is that
  // the callback the bridge registered on execute.after runs it, for a write
  // and not for a command. The session's directory is made one that is not
  // there, so a run that is attempted says so in the log, and nothing else
  // does.
  test('post-write runs through the bridge, after write tools only', async (t) => {
    const log = logOf(t);
    const { ctx, callbacks } = host();

    await plugin.setup(ctx);

    const [afterTool] = callbacks('tool.hook execute.after');
    ctx.location = { ...ctx.location, directory: join(DIRECTORY, 'pdkit-no-such-directory') };
    /**
     * A call that ran, with what its tool reports, as Open Code 2.4.1 delivers
     * it (ran, results): a command that exited 1, which post-bash does not look
     * at either, or a write.
     */
    const done = (event) => ranCall(event, event.tool === 'shell' ? results.shell('ok\n', 1) : results.write(event.input.path));

    await afterTool(done(shell('git status')));
    assert.deepEqual(log(), []);

    const event = done(write());
    await afterTool(event);
    assert.deepEqual(event.result, results.write('a.txt'));
    assert.equal(log().length, 1, log().join('\n'));
    assert.match(log()[0], /^opencode-pdkit: pdkit: hook "post-write" cannot run: its working directory does not exist: .*; allowing$/);
  });

  // post-claim's rules are test/opencode-post-claim.test.js's; this is that
  // the same callback runs it, after a write of markdown and not of anything
  // else. As above, a run that is attempted says so in the log.
  test('post-claim runs through the bridge, after writes of markdown only', async (t) => {
    const log = logOf(t);
    const { ctx, callbacks } = host();

    await plugin.setup(ctx);

    const [afterTool] = callbacks('tool.hook execute.after');
    ctx.location = { ...ctx.location, directory: join(DIRECTORY, 'pdkit-no-such-directory') };
    const event = ranCall(toolCall('write', { path: 'notes.md', content: 'There is no `env.uriScheme`.' }), results.write('notes.md'));
    await afterTool(event);
    assert.deepEqual(event.result, results.write('notes.md'));
    // Each hook writes its line when its run ends: in no set order.
    assert.deepEqual(
      log()
        .map((line) => line.replace(/ does not exist: .*; allowing$/, ' does not exist; allowing'))
        .sort(),
      ['post-claim', 'post-write'].map((hook) => `opencode-pdkit: pdkit: hook "${hook}" cannot run: its working directory does not exist; allowing`),
    );
  });

  // post-bash's rules are test/opencode-post-bash.test.js's; this is that the
  // same callback runs it, after a command that exited 0 and not after a
  // write. As above, a run that is attempted says so in the log.
  test('post-bash runs through the bridge, after a shell command only', async (t) => {
    const log = logOf(t);
    const { ctx, callbacks } = host();

    await plugin.setup(ctx);

    const [afterTool] = callbacks('tool.hook execute.after');
    ctx.location = { ...ctx.location, directory: join(DIRECTORY, 'pdkit-no-such-directory') };
    /** A call that ran, with what its tool reports, as Open Code 2.4.1 delivers it (ran, results). */
    const done = (event, exitCode = 0) => ranCall(event, event.tool === 'shell' ? results.shell('ok', exitCode) : results.write(event.input.path));

    await afterTool(done(shell('git status'), 1));
    assert.deepEqual(log(), []);

    const event = done(shell('head -5 a.ts'));
    await afterTool(event);
    assert.deepEqual(event.result, done(shell()).result);
    assert.equal(log().length, 1, log().join('\n'));
    assert.match(log()[0], /^opencode-pdkit: pdkit: hook "post-bash" cannot run: its working directory does not exist: .*; allowing$/);

    // A write is post-write's, and not a command: one line, and not post-bash's.
    await afterTool(done(write()));
    assert.equal(log().length, 2, log().join('\n'));
    assert.match(log()[1], /^opencode-pdkit: pdkit: hook "post-write" /);
  });

  // post-read's rules are test/opencode-post-read.test.js's; this is that the
  // same callback runs it, after a read or a search through a window and not
  // after any other call. As above, a run that is attempted says so in the log.
  test('post-read runs through the bridge, after a read or a grep through a window only', async (t) => {
    const log = logOf(t);
    const { ctx, callbacks } = host();

    await plugin.setup(ctx);

    const [afterTool] = callbacks('tool.hook execute.after');
    ctx.location = { ...ctx.location, directory: join(DIRECTORY, 'pdkit-no-such-directory') };
    // A read, a grep and a command, as Open Code 2.4.1 delivers them (test/helpers/opencode-events.js).
    const page = (offset) => readPage('a {', offset);
    const read = (input, output) => ranCall(toolCall('read', input), { output, content: [{ type: 'text', text: 'Read file a.ts' }], metadata: { truncated: output.next !== undefined } });
    const grep = (truncated) => ranCall(toolCall('grep', { pattern: 'a' }), results.grep(['a {\n'], truncated, 'a.ts'));

    // A whole file, every match, a command: nothing to look at.
    await afterTool(read({ path: 'a.ts' }, readWhole('a {\n')));
    await afterTool(read({ path: 'a.ts', offset: 1 }, page(1)));
    await afterTool(grep(false));
    await afterTool(ranCall(shell('cat a.ts'), results.shell('a {', 1)));
    assert.deepEqual(log(), []);

    // A page to the end of the file, and matches the limit cut: one run each.
    const event = read({ path: 'a.ts', offset: 7 }, page(7));
    await afterTool(event);
    assert.deepEqual(event.result.content, [{ type: 'text', text: 'Read file a.ts' }]);
    await afterTool(grep(true));
    assert.equal(log().length, 2, log().join('\n'));
    for (const line of log()) assert.match(line, /^opencode-pdkit: pdkit: hook "post-read" cannot run: its working directory does not exist: .*; allowing$/);
  });

  // What makes `pdkit` a bare command in a session, and tells doctor which
  // server runs the plugin (opencode/environment.js has the cases).
  test("every shell command gets the plugin's bin/ first on PATH and the server's version", async (t) => {
    logOf(t);
    const { ctx, callbacks } = host();

    await plugin.setup(ctx);

    const created = { command: 'pdkit --help', cwd: '/work/project', timeout: 120000, shell: '/bin/zsh', env: { PATH: '/usr/bin' } };
    for (const before of callbacks('shell.hook create.before')) await before(created);
    assert.equal(created.env.PATH, [join(ROOT, 'bin'), '/usr/bin'].join(delimiter));
    assert.equal(created.env.PDKIT_OPENCODE_VERSION, RELEASE.version);
  });

  test('nothing is written to the log', async (t) => {
    const log = logOf(t);

    await plugin.setup(host().ctx);

    assert.deepEqual(log(), []);
  });

  test('setup returns a cleanup that can run more than once', async (t) => {
    logOf(t);

    const cleanup = await plugin.setup(host().ctx);

    assert.equal(typeof cleanup, 'function');
    await cleanup();
    await cleanup();
  });
});

// ctx.options is whatever the user wrote in opencode.json. A setup() that
// threw on it would unload the plugin, gate included, over a typo.
describe('ctx.options', () => {
  for (const options of [undefined, null, {}, { models: { 'pd-scout': 'openai/gpt-5#high' } }, 'models', [1], { models: 7 }, { model: 'x' }]) {
    test(`${JSON.stringify(options)} loads the plugin in full`, async (t) => {
      const log = logOf(t);
      const { ctx, order } = host({ options });

      await plugin.setup(ctx);

      assert.deepEqual(order, FULL);
      assert.deepEqual(log(), []);
    });
  }
});

describe('below the minimum Open Code version', () => {
  test('only the gate and the commands are registered', async (t) => {
    logOf(t);
    const { ctx, order } = host({ app: OLD });

    await plugin.setup(ctx);

    assert.deepEqual(order, ['tool.hook execute.before', 'command.transform']);
  });

  // Decided with the minimum (D9): nothing but the gate and the refusals. So
  // `pdkit` is not on PATH there either, and no variable names the server's
  // version — doctor run by its full path falls back to the CLI's.
  test('so no shell command gets bin/ on PATH or the version', async (t) => {
    logOf(t);
    const { ctx, callbacks } = host({ app: OLD });

    await plugin.setup(ctx);

    assert.deepEqual(callbacks('shell.hook create.before'), []);
  });

  test('every skill is a /pd: command that refuses and names the version to install', async (t) => {
    logOf(t);
    const minimum = minimumVersion(JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')).engines.opencode);
    const { ctx, callbacks } = host({ app: OLD });

    await plugin.setup(ctx);

    const added = edits(callbacks('command.transform'));
    assert.ok(added.every((call) => call.method === 'add'));
    assert.deepEqual(
      added.map((call) => call.args[0].name),
      (await skills()).map((name) => `pd:${name}`),
    );
    for (const { args } of added) {
      assert.match(args[0].description, new RegExp(`Open Code >= ${minimum.replace(/\./g, '\\.')}`));
      // The one text pdkit doctor knows them by (commands).
      assert.equal(args[0].description, unavailableSummary('opencode-pdkit', minimum));
      await assert.rejects(args[0].execute({ sessionID: 'ses_test', prompt: {}, delivery: 'immediate' }), {
        message: `opencode-pdkit requires Open Code >= ${minimum}, running 2.2.7. Update it with: opencode upgrade`,
      });
    }
  });

  test('the gate still runs', async (t) => {
    logOf(t);
    const { ctx, gate } = host({ app: OLD });

    await plugin.setup(ctx);

    await gate(shell('git status'));
    await assert.rejects(gate(shell('git add -A')), /List the paths explicitly/);
  });

  test('one line goes to the log', async (t) => {
    const log = logOf(t);

    await plugin.setup(host({ app: OLD }).ctx);

    assert.equal(log().length, 1);
    assert.match(log()[0], /^opencode-pdkit: opencode-pdkit requires Open Code >= \d+\.\d+\.\d+, running 2\.2\.7/);
  });
});

// Whoever runs a nightly or a local build chose to; it cannot be placed on the
// release line, so it is neither refused nor reported.
describe('a build that is not a release loads in full', () => {
  for (const app of [
    { name: 'cli', version: '0.0.0-dev-1297', channel: 'dev' },
    { name: 'cli', version: 'local', channel: 'local' },
  ]) {
    test(`${app.version} on ${app.channel}`, async (t) => {
      const log = logOf(t);
      const { ctx, order } = host({ app });

      await plugin.setup(ctx);

      assert.deepEqual(order, FULL);
      assert.deepEqual(log(), []);
    });
  }
});

describe('a version it cannot read', () => {
  test('loads in full and says so in the log', async (t) => {
    const log = logOf(t);
    const { ctx, order } = host();
    ctx.app = undefined;

    await plugin.setup(ctx);

    assert.deepEqual(order, FULL);
    assert.equal(log().length, 1);
    assert.match(log()[0], /no version; loading in full/);
  });
});

describe('a plugin that cannot load refuses every command', () => {
  const BROKEN = {
    'a bridge that throws on import': { 'opencode/bridge/hooks.js': "throw new Error('the bridge is broken');\n" },
    'a bridge that is missing': { 'opencode/bridge/hooks.js': null },
    'a bridge that cannot be created': {
      'opencode/bridge/hooks.js': "export function createBridge() { throw new Error('no bridge today'); }\n",
    },
    'a registrar with a syntax error': { 'opencode/agents.js': 'export async function registerAgents( {\n' },
    'a lib/ module that is missing': { 'lib/opencode-version.js': null },
    // D7: the modules the bridge stands on — the translators between Open
    // Code's calls and the hooks' payloads and answers, and the runner that
    // starts a hook — fail as the bridge does.
    'a translator that throws on import': { 'opencode/bridge/payload.js': "throw new Error('the payloads are broken');\n" },
    "a translator's patch reader that is missing": { 'opencode/bridge/patch.js': null },
    'a translator of answers with a syntax error': { 'opencode/bridge/answer.js': 'export function answer( {\n' },
    'a runner that is missing': { 'lib/hooks/runner.js': null },
    'a table of events with a syntax error': { 'lib/hooks/events.js': 'export const HOOK_HANDLERS = {\n' },
  };

  for (const [label, files] of Object.entries(BROKEN)) {
    test(label, async (t) => {
      const log = logOf(t);
      const broken = await copy(t, files);
      const { ctx, order, gate } = host();

      const cleanup = await broken.setup(ctx);

      assert.deepEqual(order, ['tool.hook execute.before'], 'the other hooks fail open: none is registered');
      await assert.rejects(gate(shell()), (error) => {
        assert.match(error.message, /^pdkit: hook "pre-bash" cannot run: the opencode-pdkit plugin failed to load \(.+\)\./);
        assert.match(error.message, /refuses rather than allows/);
        return true;
      });
      await assert.rejects(gate(toolCall('terminal_run', { command: 'git status' })), /cannot run: the opencode-pdkit plugin failed to load/);
      // The command an automation would run later is refused the same way
      // (F363); a call that schedules none is not read.
      await assert.rejects(gate(automationCreate(shellAutomation('git status'))), /pdkit: hook "pre-bash" cannot run: the opencode-pdkit plugin failed to load \(.+\)\./);
      await gate(automationCreate(promptAutomation('Look at the build.')));
      await gate(write());
      assert.equal(log().length, 1);
      assert.match(log()[0], /failed to load .*every command is refused/);
      assert.equal(typeof cleanup, 'function');
      await cleanup();
    });
  }

  test('the refusal names the cause', async (t) => {
    logOf(t);
    const broken = await copy(t, BROKEN['a bridge that throws on import']);
    const { ctx, gate } = host();

    await broken.setup(ctx);

    await assert.rejects(gate(shell()), /the bridge is broken/);
  });

  // Open Code waits for setup() before it runs a tool, so this is not seen in
  // practice; if it ever were, a command must wait for the verdict rather than
  // slip through while the plugin is still loading.
  test('including one that arrives while setup is still loading', async (t) => {
    logOf(t);
    const broken = await copy(t, BROKEN['a bridge that throws on import']);
    const { ctx, gate } = host();

    const loading = broken.setup(ctx);
    const verdict = gate(shell());
    await loading;

    await assert.rejects(verdict, /pre-bash/);
  });
});

describe('a registration that fails', () => {
  // What each failing point takes down, by the line the log names it in: a
  // point two parts stand on is reported by each of them.
  for (const [failing, ...whats] of [
    ['permission.hook evaluate', 'access to its own files', 'allowed tools'],
    ['agent.transform', 'agents'],
    ['command.transform', 'commands and skills'],
    ['tool.hook execute.after', 'hooks'],
    ['session.hook experimental.idle', 'hooks'],
    ['session.hook prompt', 'hooks', 'allowed tools'],
    ['session.hook fork', 'hooks'],
    ['session.hook compaction', 'hooks', 'hiding of tools'],
    ['session.hook context', 'hiding of tools'],
    ['session.hook generate', 'hiding of tools'],
    ['shell.hook create.before', 'shell environment'],
  ]) {
    test(`leaves the gate and the rest in place: ${failing}`, async (t) => {
      const log = logOf(t);
      const { ctx, order, gate } = host({ fail: [failing] });

      await plugin.setup(ctx);

      assert.equal(order[0], 'tool.hook execute.before');
      for (const name of FULL.filter((name) => name !== failing && !(failing === 'command.transform' && name === 'skill.transform'))) {
        assert.ok(order.includes(name), `${name} is missing`);
      }
      await gate(shell());
      assert.equal(log().length, whats.length, log().join('\n'));
      whats.forEach((what, n) => assert.match(log()[n], new RegExp(`cannot register its ${what} \\(${failing} is unavailable\\)`)));
    });
  }
});

// What the doctor reads from a session about the hooks (lib/doctor.js `hooks`,
// D11): every event that stood, and none whose point the host refused. The
// one that matters most is subagent-stop: without it the receipt gate is off,
// and nothing else would say so.
describe('what every shell command is told about the hooks', () => {
  /** The labels a shell command gets after setup() with these registrations failing. */
  async function labels(t, fail = []) {
    logOf(t);
    const { ctx, callbacks } = host({ fail });
    await plugin.setup(ctx);
    const created = { command: 'pdkit doctor', cwd: '/work/project', timeout: 120000, shell: '/bin/zsh', env: { PATH: '/usr/bin' } };
    for (const before of callbacks('shell.hook create.before')) await before(created);
    return created.env;
  }

  test('a plugin that loaded in full lists every event of the table, in its order', async (t) => {
    const env = await labels(t);

    assert.equal(env.PDKIT_HOOKS, Object.keys(HOOK_HANDLERS).join(','));
  });

  test('and the node its hooks start, asked once of the PATH the server has', async (t) => {
    const env = await labels(t);

    assert.match(env.PDKIT_HOOK_NODE, /^v\d+\.\d+\.\d+$/);
  });

  for (const [failing, missing] of [
    ['session.hook experimental.idle', ['subagent-stop']],
    ['tool.hook execute.after', ['post-write', 'post-bash', 'post-read', 'post-claim']],
    ['session.hook prompt', ['session-start', 'prompt-submit']],
    ['session.hook fork', ['session-start']],
    ['session.hook compaction', ['pre-compact']],
  ]) {
    test(`a point the host refuses takes its events off the list: ${failing}`, async (t) => {
      const env = await labels(t, [failing]);

      assert.equal(env.PDKIT_HOOKS, Object.keys(HOOK_HANDLERS).filter((event) => !missing.includes(event)).join(','));
    });
  }

  // pre-write stands on the gate's point. The bridge registers its own
  // callback there; refused, it takes pre-write off, and the gate — the entry
  // point's, registered before the bridge was loaded — stays on the list.
  test("the gate stays on it as long as the entry point's registration stood", async (t) => {
    logOf(t);
    let calls = 0;
    const { ctx, callbacks } = host();
    const hook = ctx.tool.hook;
    ctx.tool.hook = async (name, callback) => {
      if (name === 'execute.before' && (calls += 1) > 1) throw new Error('execute.before is unavailable');
      return hook(name, callback);
    };
    await plugin.setup(ctx);
    const created = { command: 'pdkit doctor', cwd: '/work/project', timeout: 120000, shell: '/bin/zsh', env: {} };
    for (const before of callbacks('shell.hook create.before')) await before(created);

    assert.equal(created.env.PDKIT_HOOKS, Object.keys(HOOK_HANDLERS).filter((event) => event !== 'pre-write').join(','));
  });

  test('below the minimum, nothing is said: the plugin registers no shell environment there', async (t) => {
    logOf(t);
    const { ctx, callbacks } = host({ app: OLD });
    await plugin.setup(ctx);

    assert.deepEqual(callbacks('shell.hook create.before'), []);
  });
});

describe('cleanup', () => {
  const RECORDING = `
export function createBridge() {
  return {
    async preBash() {},
    async register() {},
    async cleanup() {
      globalThis.pdkitBridgeCleanups = (globalThis.pdkitBridgeCleanups ?? 0) + 1;
      if (globalThis.pdkitBridgeCleanupThrows) throw new Error('cleanup is broken');
    },
  };
}
`;

  // F250: when Open Code unloads the plugin it disposes every registration
  // itself, then calls cleanup. What is left to cleanup is what the plugin
  // opened on its own: the bridge's two watches on the host's events — the
  // runs of subagents that fail or are interrupted (what subagent-stop
  // remembers), and compactions that ended (session-start).
  test('closes every event stream the plugin opened, and leaves the registrations to the host', async (t) => {
    logOf(t);
    const { ctx, registrations } = host();
    const streams = [];
    ctx.event = { subscribe: (options) => stream(options, streams) };

    const cleanup = await plugin.setup(ctx);
    await settled();

    assert.deepEqual(streams.map(({ types }) => types.join(' ')).sort(), [
      'session.compaction.ended',
      'session.execution.failed session.execution.interrupted',
    ]);
    for (const { waiting, closed } of streams) assert.deepEqual({ waiting, closed }, { waiting: true, closed: false }, 'a stream is not read');

    await cleanup();
    await settled();

    for (const { types, signal, waiting, closed } of streams) {
      assert.deepEqual({ aborted: signal?.aborted, waiting, closed }, { aborted: true, waiting: false, closed: true }, `${types.join(' ')} is still open`);
    }
    assert.deepEqual(registrations.map(({ name }) => name), FULL);
    assert.deepEqual(
      registrations.filter(({ disposed }) => disposed).map(({ name }) => name),
      [],
      'the host disposes the registrations',
    );
  });

  // Nothing to close where no hook stands: below the minimum only the gate
  // and the refusing commands are registered, and a plugin that failed to
  // load registers the gate alone.
  for (const [label, load] of [
    ['below the minimum', async () => ({ setup: plugin.setup, stand: host({ app: OLD }) })],
    [
      'a plugin that failed to load',
      async (t) => ({ setup: (await copy(t, { 'opencode/bridge/hooks.js': null })).setup, stand: host() }),
    ],
  ]) {
    test(`opens no stream ${label}`, async (t) => {
      logOf(t);
      const { setup, stand } = await load(t);
      const streams = [];
      stand.ctx.event = { subscribe: (options) => stream(options, streams) };

      const cleanup = await setup(stand.ctx);
      await settled();
      await cleanup();

      assert.deepEqual(streams, []);
    });
  }

  test("releases the bridge's state, once", async (t) => {
    logOf(t);
    globalThis.pdkitBridgeCleanups = 0;
    t.after(() => delete globalThis.pdkitBridgeCleanups);
    const recording = await copy(t, { 'opencode/bridge/hooks.js': RECORDING });

    const cleanup = await recording.setup(host().ctx);
    await cleanup();
    await cleanup();

    assert.equal(globalThis.pdkitBridgeCleanups, 1);
  });

  test('does not throw when a part of it does', async (t) => {
    const log = logOf(t);
    globalThis.pdkitBridgeCleanupThrows = true;
    t.after(() => {
      delete globalThis.pdkitBridgeCleanups;
      delete globalThis.pdkitBridgeCleanupThrows;
    });
    const recording = await copy(t, { 'opencode/bridge/hooks.js': RECORDING });

    const cleanup = await recording.setup(host().ctx);
    await cleanup();

    assert.deepEqual(log(), ['opencode-pdkit: cleanup failed: cleanup is broken']);
  });
});
