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

// The gate on a command an automation will run later, in Open Code, end to
// end short of the host: the entry point's execute.before callback, as a
// stand-in for the context Open Code passes to setup() registers it, on the
// calls that create an automation as Open Code 2.4.1 and 2.5.1 deliver them —
// called directly, and from Code Mode — and the call that creates a schedule
// as 2.3.0 delivers it. Behind it everything is real: the bridge, the runner,
// a node process running bin/pdkit, dispatch.js, deferred.js and the rules,
// in a clone of podman-desktop, against a throwaway $PDKIT_HOME.
//
// Open Code runs an automation's shell command by itself when it falls due,
// with no tool call and no hook (F361), so a refusal has to come when the
// automation is created: a throw from the callback, whose message is what the
// model gets as the call's error. And every way of getting no answer refuses,
// as it does for a command run now.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import plugin from '../opencode/server.js';
import { refusal } from '../lib/hooks/runner.js';
import * as gate from '../lib/gate.js';
import * as journal from '../lib/journal.js';
import { BRANCH, otherRepository, podmanDesktopClone, readyIssue } from './helpers/gate-fixture.js';
import {
  automationCreate,
  automationCreateInCodeMode,
  codeAutomation,
  promptAutomation,
  scheduleCreate230,
  shellAutomation,
  shellSchedule230,
  toolCall,
} from './helpers/opencode-events.js';
import { logOf } from './helpers/server-log.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** The advice a refusal for want of an answer ends with. */
const ADVICE = refusal('pre-bash', 'x').slice('pdkit: hook "pre-bash" x. '.length);

let home;
let repo;
let other;
let previousHome;

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'pdkit-schedule-home-'));
  // The child process takes $PDKIT_HOME from the server's environment, as it
  // would in a session; here the server is this process.
  previousHome = process.env.PDKIT_HOME;
  process.env.PDKIT_HOME = home;
  repo = await podmanDesktopClone('pdkit-schedule-repo-');
  other = await otherRepository('pdkit-schedule-other-');
  await readyIssue(2001, { home });
});

beforeEach(async () => {
  await gate.revokeAll({ home });
});

after(async () => {
  if (previousHome === undefined) delete process.env.PDKIT_HOME;
  else process.env.PDKIT_HOME = previousHome;
  for (const dir of [home, repo, other]) await rm(dir, { recursive: true, force: true });
});

/**
 * A stand-in for setup()'s context, in a directory: just enough for the
 * entry point to load in full, keeping the gate's callback.
 */
function host(directory = repo) {
  let callback;
  const registered = { dispose: async () => {} };
  const hooks = { hook: async (name, cb) => ((callback ??= name === 'execute.before' ? cb : undefined), registered) };
  const transforms = { transform: async () => registered };
  const ctx = {
    app: { name: 'cli', version: '2.4.1', channel: 'latest' },
    location: { directory, project: { id: 'global', directory, canonical: directory } },
    tool: hooks,
    session: { hook: async () => registered },
    event: { subscribe: async function* () {} },
    shell: { hook: async () => registered },
    permission: { hook: async () => registered },
    agent: transforms,
    command: transforms,
    skill: transforms,
  };
  return { ctx, gate: (event) => callback(event) };
}

/** The gate of the plugin in this checkout, loaded in `directory`. */
async function loaded(t, directory) {
  const log = logOf(t);
  const { ctx, gate: check } = host(directory);
  await plugin.setup(ctx);
  return { check, log };
}

/** A refusal, by the words it must contain. */
const refuses = (pattern) => (error) => {
  assert.match(error.message, pattern);
  return true;
};

/** What every refusal of a command run later says first. */
const LATER = /would run this later, with nobody there to consent to it[\s\S]*a deferred write needs consent at the time it happens/;

describe('an automation that would write to upstream is refused when it is created', () => {
  // Open Code 2.4.1 and 2.5.1 (F363): a call the model makes directly when
  // Code Mode is denied it, and the one Code Mode makes for
  // `tools.automation.create(...)`.
  for (const [how, call] of [
    ['called directly', automationCreate],
    ['from Code Mode', automationCreateInCodeMode],
  ]) {
    test(`a comment on an issue, ${how}`, async (t) => {
      const { check } = await loaded(t);

      await assert.rejects(check(call(shellAutomation('gh issue comment 17221 --body x'))), refuses(LATER));
      await assert.rejects(check(call(shellAutomation('gh issue comment 17221 --body x'))), refuses(/human action[\s\S]*\n {2}command: gh issue comment 17221 --body x$/));
    });
  }

  test('a push, with a token open for its branch, which is left as it was', async (t) => {
    const { check } = await loaded(t);
    await gate.open({ issue: 2001, branch: BRANCH, home });

    await assert.rejects(check(automationCreate(shellAutomation(`git push origin ${BRANCH}`))), refuses(LATER));
    assert.equal((await gate.verify({ branch: BRANCH, use: 'push', home })).valid, true, 'the token was spent on a refusal');
  });

  // Open Code 2.3.0, behind its `schedules` flag (F363): a schedule's check
  // runs `run` in a shell, with no hook.
  for (const field of ['until', 'if']) {
    test(`a schedule of Open Code 2.3.0 whose \`${field}\` check would comment`, async (t) => {
      const { check } = await loaded(t);

      await assert.rejects(check(scheduleCreate230(shellSchedule230(field, 'gh issue comment 1 --body x'))), refuses(new RegExp(`^pdkit: the schedule's \`${field}\` check would run this later`)));
    });
  }

  test('a refusal is written to the journal, under scheduled', async (t) => {
    const { check } = await loaded(t);
    const before = (await journal.read({ event: 'denied' }, { home })).length;

    await assert.rejects(check(automationCreate(shellAutomation('gh issue comment 17221 --body x'))));

    const entries = await journal.read({ event: 'denied' }, { home });
    assert.equal(entries.length, before + 1);
    assert.equal(entries.at(-1).detail, 'scheduled: gh-issue-comment: gh issue comment 17221 --body x');
  });
});

describe('the rest is let through', () => {
  test('an automation whose command is ordinary work', async (t) => {
    const { check, log } = await loaded(t);

    await check(automationCreate(shellAutomation('printf done > nightly.txt')));
    await check(automationCreateInCodeMode(shellAutomation('npm test')));
    await check(scheduleCreate230(shellSchedule230('until', 'test -f done.txt')));
    assert.deepEqual(log(), []);
  });

  // Section 11 says what is not verified of these.
  test('an automation that runs no shell command: a prompt, or Code Mode', async (t) => {
    const { check, log } = await loaded(t);

    await check(automationCreate(promptAutomation('Comment on issue 17221 that the fix is merged.')));
    await check(automationCreate(codeAutomation('await tools.opencode.models({}); return;')));
    assert.deepEqual(log(), []);
  });

  test('the calls that only manage an automation', async (t) => {
    const { check } = await loaded(t);

    for (const tool of ['automation_list', 'automation_pause', 'automation_resume', 'automation_delete']) await check(toolCall(tool, { id: 'aut_0123' }));
  });

  test('outside podman-desktop, saying why where the bridge writes', async (t) => {
    const { check, log } = await loaded(t, other);

    await check(automationCreate(shellAutomation('git push origin main')));

    assert.equal(log().length, 1);
    assert.match(log()[0], /^opencode-pdkit: pre-bash message, which reaches no one here: pdkit: the gate guards podman-desktop, and this is not it — /);
  });
});

/**
 * A copy of the plugin with some files replaced, loaded in the clone.
 *
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string|((text: string) => string)|null>} files
 */
async function broken(t, files) {
  const dir = await mkdtemp(join(tmpdir(), 'pdkit-schedule-plugin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const entry of ['opencode', 'lib', 'bin', 'defaults', 'agents', 'skills', 'package.json']) {
    await cp(join(ROOT, entry), join(dir, entry), { recursive: true });
  }
  for (const [path, change] of Object.entries(files)) {
    const file = join(dir, path);
    if (change === null) await rm(file);
    else await writeFile(file, typeof change === 'function' ? change(await readFile(file, 'utf8')) : change);
  }
  const copy = (await import(pathToFileURL(join(dir, 'opencode', 'server.js')).href)).default;
  const log = logOf(t, { watch: false });
  const { ctx, gate: check } = host(repo);
  await copy.setup(ctx);
  return { check, log };
}

/** A refusal for want of an answer: the problem, then runHook's advice. */
const undecided = (problem) => (error) => {
  assert.match(error.message, new RegExp(`^pdkit: hook "pre-bash" ${problem}`));
  assert.ok(error.message.endsWith(ADVICE), `the advice is not runHook's:\n${error.message}`);
  return true;
};

describe('a handler that cannot decide denies', () => {
  test('a bin/pdkit that exits 1', async (t) => {
    const { check } = await broken(t, { 'bin/pdkit': "process.stderr.write('pdkit is broken\\n');\nprocess.exit(1);\n" });

    await assert.rejects(check(automationCreate(shellAutomation('npm test'))), undecided('exited with code 1 \\(pdkit is broken\\)'));
  });

  // The plugin that cannot load refuses every command at the entry point, the
  // one it schedules among them.
  test('a plugin that failed to load', async (t) => {
    const { check } = await broken(t, { 'lib/hooks/runner.js': null });

    await assert.rejects(check(automationCreate(shellAutomation('npm test'))), refuses(/^pdkit: hook "pre-bash" cannot run: the opencode-pdkit plugin failed to load \(.+\)\./));
    await assert.rejects(check(scheduleCreate230(shellSchedule230('if', 'npm test'))), refuses(/^pdkit: hook "pre-bash" cannot run/));
    // A call that schedules no command is not read at all.
    await check(automationCreate(promptAutomation('Look at the build.')));
  });

  // The host refuses such a call against its schema, after this hook (F38);
  // the bridge does not wait for that.
  test('a shell action whose command is not a command line', async (t) => {
    const { check } = await loaded(t);

    for (const command of [7, ['gh', 'issue', 'comment'], null]) {
      await assert.rejects(
        check(automationCreate({ ...shellAutomation('x'), action: { type: 'shell', command } })),
        refuses(/^pdkit: hook "pre-bash" failed in the hook bridge \(the automation's shell action holds no command line the gate can read: /),
        JSON.stringify(command),
      );
    }
  });
});
