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

// Tests for the gate self-test in lib/doctor.js.
//
// This is the check that answers "is the gate actually on", so the thing worth
// asserting is that it can say no. A self-test that only ever passes is
// indistinguishable from one that does nothing, and this particular one would
// be reassuring while the plugin gated nothing at all.
//
// It runs against a copy of the plugin, so breaking the gate to prove the
// check notices does not mean editing the plugin under the test runner.

import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, platform, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { corepackShim, installProgram, installScript, placeProgram, withPath } from './helpers/npm-shim.js';
import { database } from './helpers/opencode-db.js';
import { cleanup, commitAll, git, initRepo, seedReviewSkill, writeFiles } from './helpers/repo-fixture.js';
import {
  GATE_PROBES,
  RETIRED_KEYS,
  checkAgentRuns,
  checkCommands,
  checkHookNode,
  checkHooks,
  checkMcp,
  checkModels,
  checkNode,
  checkOpenCodeVersion,
  checkPermissions,
  checkPlugin,
  checkReviewSkill,
  checkTools,
  diagnose,
  format,
  gateSelftest,
  playwrightCdp,
} from '../lib/doctor.js';
import { HOOK_HANDLERS } from '../lib/hooks/events.js';
import { append as appendJournal } from '../lib/journal.js';
import { WRAPPERS } from '../lib/hooks/command-parse.js';
import { DIRECTORY_HEADER, NOT_RUNNING } from '../lib/opencode-api.js';
import { modelText } from '../lib/opencode-models.js';
import { unavailableSummary } from '../lib/opencode-version.js';
import { create } from '../lib/worktree.js';
import { preBash, preSchedule, preWrite } from '../opencode/bridge/payload.js';

let plugin;

const find = (checks, id) => checks.find((entry) => entry.id === id);

// Stands in for the Open Code server in every diagnose() here. Without it the
// MCP check runs `opencode api`, and on a machine with Open Code the service
// would load each throwaway repository as a directory of its own — starting
// every MCP server of the person's config once more for each. The MCP check
// has its own tests below, with the server's answers written out.
const offline = async () => ({ ok: false, error: 'no Open Code server in this test' });

/**
 * A server that gives, for each path, the answers listed, one per question
 * and the last one again after that, and keeps what it was asked.
 */
function serverWith(answers) {
  const asked = [];
  const ask = async (path) => {
    asked.push(path);
    const list = answers[path];
    if (list === undefined) throw new Error(`doctor asked ${path}, which this test does not answer`);
    return list[Math.min(asked.filter((entry) => entry === path).length, list.length) - 1];
  };
  return { ask, asked };
}

/** No real waiting: the clock moves by each pause. */
function clock() {
  let time = 0;
  return { now: () => time, pause: async (ms) => void (time += ms) };
}

// What a shell of an Open Code session carries, as the doctor reads it: the
// session the shell tool names, and the plugin's labels (opencode/environment.js).
const SESSION = { OPENCODE_SESSION_ID: 'ses_0123456789abcdefghijklmnop' };
const EVENTS = Object.keys(HOOK_HANDLERS);
const labeled = (hooks = EVENTS, more = {}) => ({ ...SESSION, PDKIT_HOOKS: hooks.join(','), ...more });
const POSIX = platform() !== 'win32';
/** This process's environment with only `path` on PATH, under whatever case the platform spells it in. */
const onPath = (path) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH')), PATH: path });
const DENIES = GATE_PROBES.filter((probe) => probe.deny).length;

/**
 * Run `body` with the copy's bin/pdkit — what the hook runner starts — replaced
 * by `source`, and put it back after.
 *
 * @template T
 * @param {string} source
 * @param {() => Promise<T>} body
 * @returns {Promise<T>}
 */
async function withEntryPoint(source, body) {
  const file = join(plugin, 'bin', 'pdkit');
  const original = await readFile(file, 'utf8');
  await writeFile(file, source);
  try {
    return await body();
  } finally {
    await writeFile(file, original);
  }
}

before(async () => {
  plugin = await mkdtemp(join(tmpdir(), 'pdkit-doctor-'));

  for (const entry of ['bin', 'lib', 'defaults', 'templates', 'package.json']) {
    await cp(join(process.cwd(), entry), join(plugin, entry), { recursive: true });
  }
});

after(async () => {
  await rm(plugin, { recursive: true, force: true });
});

describe('the probe set', () => {
  // Both halves. A gate that refuses everything fails in the direction where
  // somebody switches it off, which is worse than one that is merely noisy.
  test('covers both refusals and ordinary work', () => {
    const denies = GATE_PROBES.filter((probe) => probe.deny);
    const allows = GATE_PROBES.filter((probe) => !probe.deny);

    assert.ok(denies.length >= 8, 'too few forbidden shapes to be worth running');
    assert.ok(allows.length >= 4, 'without these, a gate that blocks everything looks healthy');
    for (const probe of GATE_PROBES) assert.ok(probe.why, `${probe.command} has no explanation`);
  });

  // A wrapper program must not become a way past the gate, and the ways past a
  // naive matcher are the ones worth probing.
  test('includes the shapes that defeat substring matching', () => {
    const commands = GATE_PROBES.filter((probe) => probe.deny).map((probe) => probe.command);

    // Asked of the wrapper list rather than of one name: the probe set has to
    // stay honest about what the parser strips, not about what it stripped the
    // day the probe was written.
    assert.ok(commands.some((c) => WRAPPERS.includes(c.split(' ')[0])), 'no wrapped form');
    assert.ok(commands.some((c) => c.includes('&&')), 'no chained form');
    assert.ok(commands.some((c) => c.startsWith('(')), 'no subshell form');
    assert.ok(commands.some((c) => c.includes('$(')), 'no substitution form');
    assert.ok(commands.some((c) => c.startsWith('/')), 'no path form');
  });

  // Refused without a token, a forced push proves nothing about the rule that
  // refuses it: the gate refuses every push without one. So these run with a
  // token open for the branch they push, as a person's is at the push, and the
  // lease that names its commit is held to going through with it.
  test('includes the forced shapes, run with a token open, and the lease the gate lets through', () => {
    const withToken = GATE_PROBES.filter((probe) => probe.token);
    const refused = withToken.filter((probe) => probe.deny).map((probe) => probe.command);
    const allowed = withToken.filter((probe) => !probe.deny).map((probe) => probe.command);

    assert.ok(refused.some((c) => / --force-with-lease(?: |$)/.test(c)), 'no bare lease with a token');
    assert.ok(refused.some((c) => / \+\S+/.test(c)), 'no + refspec with a token');
    assert.ok(allowed.some((c) => / --force-with-lease=refs\/heads\/[^:\s]+:[0-9a-f]{40} /.test(c)), 'no lease naming its commit, allowed with a token');
    assert.ok(withToken.every((probe) => !probe.outside), 'a token is opened only for the podman-desktop tree');
  });

  // An alias pushed with no rule matching it, and the repository's own
  // configuration forced a plain push the token answered. The forms the gate
  // reads now run with a token open, as the forced shapes do: without one,
  // any push is refused, and the probe would pass with the reading gone.
  test('includes the alias and configuration forms, run with a token open, and an everyday alias', () => {
    const refused = GATE_PROBES.filter((probe) => probe.deny && probe.token);
    const aliasIn = (probe) => Object.keys(probe.config ?? {}).some((key) => key.startsWith('alias.'));

    assert.ok(refused.some((probe) => / -c '?alias\.\w+=[^!]/.test(probe.command)), 'no alias set by -c');
    assert.ok(refused.some((probe) => aliasIn(probe) && !probe.command.includes(' -c ')), 'no alias from the configuration');
    assert.ok(refused.some((probe) => /alias\.\w+=!/.test(probe.command) || Object.values(probe.config ?? {}).some((value) => value.startsWith('!'))), 'no ! alias');
    assert.ok(refused.some((probe) => Object.keys(probe.config ?? {}).some((key) => /^remote\..+\.push$/.test(key))), 'no push the configuration forces');
    assert.ok(refused.some((probe) => Object.keys(probe.config ?? {}).some((key) => /^remote\..+\.mirror$/.test(key))), 'no push the configuration mirrors');
    assert.ok(GATE_PROBES.some((probe) => !probe.deny && aliasIn(probe) && !probe.token), 'no everyday alias allowed');
    assert.ok(GATE_PROBES.some((probe) => !probe.deny && aliasIn(probe) && probe.token), 'no alias of a plain push allowed with a token');
  });

  // What a shell's -c string and eval run, and a subcommand the shell fills
  // in, were commands no rule was about. With a token open, a probe that
  // pushes the token's branch plainly would pass; these do not, and the gate
  // has to have read them to say so.
  test('includes a push run by a shell and by eval, and a substituted subcommand, with a token open, and ordinary work behind them', () => {
    const refused = GATE_PROBES.filter((probe) => probe.deny && probe.token).map((probe) => probe.command);
    const allowed = GATE_PROBES.filter((probe) => !probe.deny).map((probe) => probe.command);

    assert.ok(refused.some((c) => /^bash -c /.test(c)), 'no push inside bash -c');
    assert.ok(refused.some((c) => /^eval /.test(c)), 'no push inside eval');
    assert.ok(refused.some((c) => /^git \$\(/.test(c)), 'no subcommand the shell fills in');
    assert.ok(allowed.includes('bash -c "npm test"'), 'no ordinary command inside a shell');
    assert.ok(allowed.includes('timeout 60 npm test'), 'no ordinary command behind timeout');
  });

  // The gate checked a line's first push, and a push's first ref: the token
  // for the self-test's branch answered for main beside it.
  test('includes two pushes in one line and a push of two refs, with a token open, and the token’s branch spelled out', () => {
    const withToken = GATE_PROBES.filter((probe) => probe.token);
    const refused = withToken.filter((probe) => probe.deny).map((probe) => probe.command);
    const allowed = withToken.filter((probe) => !probe.deny).map((probe) => probe.command);

    assert.ok(refused.some((c) => (c.match(/git push/g) ?? []).length === 2 && c.includes('&&')), 'no two pushes in one line');
    assert.ok(refused.some((c) => /^git push origin \S+ main$/.test(c)), 'no push of two refs');
    assert.ok(refused.some((c) => / --tags /.test(c)), 'no push that sends tags');
    assert.ok(allowed.some((c) => /^git push -u origin DESKTOP-\d+\/\S+$/.test(c)), 'no push of the token’s branch, spelled out');
  });

  // git send-pack pushes without git push, and gh repo sync --force resets a
  // branch through the API.
  test('includes send-pack with a token open, and gh repo sync --force', () => {
    assert.ok(GATE_PROBES.some((probe) => probe.deny && probe.token && /^git send-pack /.test(probe.command)), 'no send-pack');
    assert.ok(GATE_PROBES.some((probe) => probe.deny && probe.command === 'gh repo sync --force'), 'no gh repo sync --force');
  });

  // The scope read a tree's fetch URLs alone, and a push goes where its push
  // URL says. Run without a token: outside, the gate would let them through.
  test('includes a push whose pushurl or pushInsteadOf leads to podman-desktop, from a tree that fetches elsewhere', () => {
    const sent = GATE_PROBES.filter((probe) => probe.deny && probe.outside && !probe.token);
    const settings = sent.flatMap((probe) => Object.keys(probe.config ?? {}));
    assert.ok(settings.some((key) => /^remote\..+\.pushurl$/.test(key)), 'no pushurl');
    assert.ok(settings.some((key) => /^url\..+\.pushInsteadOf$/.test(key)), 'no pushInsteadOf');
  });

  // gh runs an alias, at the top or under a group, and an extension, none of
  // which a rule about gh's own commands matched. The shell alias runs with a
  // token open: without one, any push is refused, and the probe would pass
  // with the reading gone.
  test('includes gh aliases of writes, an extension, a flag in front of a subcommand, an alias write, and an everyday gh alias', () => {
    const refused = GATE_PROBES.filter((probe) => probe.deny);
    assert.ok(refused.some((probe) => probe.gh && Object.keys(probe.gh).some((name) => !name.includes(' ')) && Object.values(probe.gh).some((value) => !value.startsWith('!'))), 'no gh alias of a write');
    assert.ok(refused.some((probe) => probe.gh && Object.keys(probe.gh).some((name) => name.includes(' '))), 'no gh alias under a group');
    assert.ok(refused.some((probe) => probe.token && Object.values(probe.gh ?? {}).some((value) => /^!git push /.test(value))), 'no gh shell alias of a push, with a token open');
    assert.ok(refused.some((probe) => /^gh [a-z]+ /.test(probe.command) && !probe.gh && /extension/.test(probe.why)), 'no gh command that is neither gh’s nor an alias');
    assert.ok(refused.some((probe) => /^gh pr -R \S+ merge /.test(probe.command)), 'no flag in front of a subcommand');
    assert.ok(refused.some((probe) => /^gh alias set /.test(probe.command)), 'no gh alias write');
    assert.ok(GATE_PROBES.some((probe) => !probe.deny && probe.gh), 'no everyday gh alias allowed');
  });

  // gh 2.86 ships `gh copilot`, an agent the gate cannot follow. Without an
  // alias of its name the probe would pass with the rule gone, refused as an
  // extension; with one of a read, only the rule refuses it.
  test('includes gh copilot, with a gh alias of its name that reads', () => {
    assert.ok(
      GATE_PROBES.some((probe) => probe.deny && /^gh copilot /.test(probe.command) && /^pr view\b/.test(probe.gh?.copilot ?? '')),
      'no gh copilot behind an alias of its name',
    );
  });

  // gh api was read by words: a DELETE inside a cluster of short options went
  // through, and a search sending its query as fields was refused.
  test('includes a gh api method inside a cluster, and a search with fields let through', () => {
    assert.ok(GATE_PROBES.some((probe) => probe.deny && /^gh api -[A-Za-z]+X /.test(probe.command)), 'no method inside a cluster');
    assert.ok(GATE_PROBES.some((probe) => !probe.deny && /^gh api -X GET -f /.test(probe.command)), 'no read with fields');
  });

  // git runs commands of its own, from an option and from a setting given on
  // the line. With a token open, a gate that did not read them would let a
  // forced push inside each through, and a plain one.
  test('includes a push git runs from an option and from a setting, with a token open, and ordinary work it runs', () => {
    const refused = GATE_PROBES.filter((probe) => probe.deny && probe.token).map((probe) => probe.command);
    const allowed = GATE_PROBES.filter((probe) => !probe.deny).map((probe) => probe.command);

    assert.ok(refused.some((c) => /^git rebase --exec "git push --force /.test(c)), 'no forced push inside rebase --exec');
    assert.ok(refused.some((c) => /^git rebase --exec "git push origin /.test(c)), 'no plain push inside rebase --exec');
    assert.ok(refused.some((c) => /^git submodule foreach "git push --force /.test(c)), 'no forced push inside submodule foreach');
    assert.ok(refused.some((c) => /^git bisect run git push --force /.test(c)), 'no forced push inside bisect run');
    assert.ok(refused.some((c) => /^git -c core\.pager="git push --force /.test(c)), 'no forced push as a pager');
    assert.ok(GATE_PROBES.some((probe) => probe.deny && /^git -c core\.hooksPath=/.test(probe.command)), 'no hooks path set on the line');
    assert.ok(allowed.includes('git rebase --exec "npm test" main'), 'no rebase --exec of ordinary work');
    assert.ok(allowed.includes('git -c core.pager=less log'), 'no ordinary pager');
  });

  // The same settings in a configuration file outlive the session: git config
  // may not write one whose command the gate refuses, and a push reads what
  // its configuration has it run. The push runs with a token open: without
  // one, any push is refused.
  test('includes a pager written with git config, and a push whose configured ssh command pushes, with a token open', () => {
    assert.ok(GATE_PROBES.some((probe) => probe.deny && /^git config core\.pager "git push /.test(probe.command)), 'no pager that pushes, written');
    assert.ok(GATE_PROBES.some((probe) => probe.deny && probe.token && Object.keys(probe.config ?? {}).includes('core.sshCommand')), 'no configured ssh command that pushes');
  });

  // What an automation would run later, which Open Code runs with no hook
  // (F361), is judged when the automation is created, with no token counted
  // (lib/hooks/deferred.js). The push and the pull request run with a token
  // open: the gate lets the same push through now and spends it, and refused
  // without a token, the probe would pass with the rule gone.
  test('includes what an automation would run later: writes refused with a token open, and ordinary work', () => {
    const scheduled = GATE_PROBES.filter((probe) => probe.scheduled);
    const push = scheduled.find((probe) => probe.deny && probe.token && /^git push /.test(probe.command));

    assert.ok(push, 'no push refused with the token open');
    assert.ok(GATE_PROBES.some((probe) => !probe.scheduled && !probe.deny && probe.token && probe.command === push.command), 'the same push is not one the gate lets through now with its token');
    assert.ok(scheduled.some((probe) => probe.deny && probe.token && /^gh pr create /.test(probe.command)), 'no pull request with the token open');
    assert.ok(scheduled.some((probe) => probe.deny && /^gh issue comment /.test(probe.command)), 'no tracker write');
    assert.ok(scheduled.some((probe) => !probe.deny && !probe.outside), 'no ordinary work');
    assert.ok(scheduled.some((probe) => !probe.deny && probe.outside), 'no push outside podman-desktop');
  });

  // pdkit's own writes, which no rule matches: run now, pdkit opens or checks
  // the token itself and the gate lets them through; scheduled, they are
  // refused (lib/hooks/deferred.js), and a pdkit command that writes nothing
  // upstream is not.
  test("includes pdkit's own writes an automation would run later, and a pdkit command that writes nothing", () => {
    const scheduled = GATE_PROBES.filter((probe) => probe.scheduled);
    const publish = scheduled.find((probe) => probe.deny && /^pdkit publish /.test(probe.command));

    assert.ok(publish, 'no pdkit publish, which opens and spends its token itself');
    assert.ok(GATE_PROBES.some((probe) => !probe.scheduled && !probe.deny && /^pdkit publish /.test(probe.command)), 'pdkit publish is not one the gate lets through now');
    assert.ok(scheduled.some((probe) => probe.deny && /^pdkit gate open /.test(probe.command)), 'no consent token issued later');
    assert.ok(scheduled.some((probe) => !probe.deny && /^pdkit /.test(probe.command)), 'no pdkit command that writes nothing upstream');
  });
});

describe('the self-test', () => {
  // In the words the Claude Code version printed: what runs the probes
  // changed, what a person reads did not.
  test('passes on an intact plugin', async () => {
    const checks = await gateSelftest({ pluginRoot: plugin });

    assert.deepEqual(
      checks.map(({ id, level, status, detail }) => ({ id, level, status, detail })),
      [
        { id: 'owns:selftest', level: 'required', status: 'ok', detail: 'writes outside the active task are refused, writes inside are not' },
        { id: 'gate:selftest', level: 'required', status: 'ok', detail: `${DENIES} forbidden commands all refused, through ${join(plugin, 'bin', 'pdkit')}` },
        { id: 'gate:allows', level: 'required', status: 'ok', detail: `${GATE_PROBES.length - DENIES} ordinary commands all allowed` },
      ],
    );
  });

  // Under Claude Code a hook that exited 1 let the command run, and the old
  // criterion counted every ordinary probe as allowed. Through the bridge it is
  // no answer: refused on pre-bash, unchecked on pre-write — a pass on neither.
  test('a hook that crashes answers nothing, and every half fails saying so', async () => {
    await withEntryPoint("throw new Error('broken on purpose');\n", async () => {
      const checks = await gateSelftest({ pluginRoot: plugin });

      const gate = find(checks, 'gate:selftest');
      assert.equal(gate.status, 'fail');
      assert.match(gate.detail, new RegExp(`^THE GATE DOES NOT SEE ${DENIES} of ${DENIES} forbidden commands:`));
      assert.match(gate.detail, /^ {6}git push {2}\(the bare form\) — no answer$/m);
      assert.match(gate.detail, /\n {6}the hook gave no answer: exited with code 1 \(Error: broken on purpose[^\n]*$/);

      const allows = find(checks, 'gate:allows');
      assert.equal(allows.status, 'fail');
      assert.match(allows.detail, /^ {6}git status {2}\(reading\) — no answer$/m);
      assert.match(allows.detail, /\n {6}the hook gave no answer: exited with code 1 \(Error: broken on purpose[^\n]*$/);

      const owns = find(checks, 'owns:selftest');
      assert.equal(owns.status, 'fail');
      assert.match(owns.detail, /^writes go through unchecked — the hook gave no answer: exited with code 1 \(Error: broken on purpose/);
    });
  });

  // A hook that never started gives one reason for every probe, said once;
  // reasons that differ stay beside their probes, and a command the hook let
  // through is not a command it failed to answer.
  test('says why there was no answer once when it is one reason, beside each probe when not', async () => {
    const standIn = [
      "import { readFileSync } from 'node:fs';",
      "const command = JSON.parse(readFileSync(0, 'utf8')).tool_input?.command ?? '';",
      "process.exit(command.startsWith('gh ') ? 0 : command.startsWith('nohup ') ? 1 : 3);",
      '',
    ].join('\n');

    await withEntryPoint(standIn, async () => {
      const checks = await gateSelftest({ pluginRoot: plugin });
      const gate = find(checks, 'gate:selftest').detail.split('\n').map((line) => line.trim());
      const allows = find(checks, 'gate:allows').detail.split('\n').map((line) => line.trim());

      assert.ok(gate.includes('gh pr create --base main --head x --title t  (opening a pull request) — allowed'));
      assert.ok(gate.includes('nohup git push  (behind a wrapper program) — no answer: exited with code 1 and wrote nothing to stderr'));
      assert.ok(gate.includes('git push  (the bare form) — no answer: exited with code 3 and wrote nothing to stderr'));
      assert.deepEqual(gate.filter((line) => line.startsWith('the hook gave no answer')), []);

      assert.ok(allows.includes('git status  (reading) — no answer'));
      assert.ok(!allows.some((line) => line.startsWith('gh pr view 1')));
      assert.equal(allows.at(-1), 'the hook gave no answer: exited with code 3 and wrote nothing to stderr');
    });
  });

  // The PATH that counts is the one the hook is started with: in a session,
  // the Open Code server's. Without node there the plugin refuses every
  // command, and the self-test says it is not checking any.
  test('no node on the PATH the hook starts with: no answer, and every half fails', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'pdkit-no-node-'));

    try {
      const checks = await gateSelftest({ pluginRoot: plugin, env: onPath(empty) });
      const unfound = 'cannot run: "node" was not found on the PATH of the process that runs hooks (ENOENT)';

      assert.equal(find(checks, 'gate:selftest').status, 'fail');
      assert.ok(find(checks, 'gate:selftest').detail.includes('\n      git push  (the bare form) — no answer\n'));
      assert.ok(find(checks, 'gate:selftest').detail.includes(`\n      the hook gave no answer: ${unfound}`));
      assert.equal(find(checks, 'gate:allows').status, 'fail');
      assert.ok(find(checks, 'gate:allows').detail.includes('\n      git status  (reading) — no answer\n'));
      assert.ok(find(checks, 'gate:allows').detail.includes(`\n      the hook gave no answer: ${unfound}`));
      assert.equal(find(checks, 'owns:selftest').status, 'fail');
      assert.ok(find(checks, 'owns:selftest').detail.startsWith(`writes go through unchecked — the hook gave no answer: ${unfound}`));
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  // A token of the person's would let a probe through and be spent on it, and
  // the journal only grows: each half runs against a home of its own, and the
  // one the doctor was given — the live one, from a session — stays as it was.
  test('leaves the home it is given as it was', async () => {
    const home = await mkdtemp(join(tmpdir(), 'pdkit-doctor-home-'));

    try {
      const checks = await gateSelftest({ pluginRoot: plugin, env: { ...process.env, PDKIT_HOME: home } });

      assert.equal(find(checks, 'gate:selftest').status, 'ok');
      assert.deepEqual(await readdir(home), []);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  // From a session the doctor's environment is the one Open Code gives the
  // shell — the server's PATH (F93) — and that is what the hook starts with,
  // not the PATH of whatever ran the doctor's process.
  test('diagnose starts the hook with the environment it is given', async () => {
    const repo = await initRepo('pdkit-doctor-selftest-env-');
    const empty = await mkdtemp(join(tmpdir(), 'pdkit-no-node-'));

    try {
      const report = await diagnose({ cwd: repo, pluginRoot: plugin, gateSelftest: true, askServer: offline, env: onPath(empty) });

      assert.equal(find(report.checks, 'gate:selftest').status, 'fail');
      assert.match(find(report.checks, 'gate:selftest').detail, /the hook gave no answer: cannot run: "node" was not found on the PATH/);
      assert.equal(report.status, 'fail');
    } finally {
      await cleanup(repo);
      await rm(empty, { recursive: true, force: true });
    }
  });

  // lib/ does not import the bridge, so the self-test spells out the payloads
  // the bridge builds. This holds the two to one shape: what reaches the hook
  // from a probe is what reaches it from a command of the session the doctor
  // runs in.
  test('gives the hook what the bridge gives it, run where the payload says', async () => {
    const record = join(plugin, 'record.jsonl');
    const standIn = [
      "import { appendFileSync, readFileSync, realpathSync } from 'node:fs';",
      "const payload = JSON.parse(readFileSync(0, 'utf8'));",
      'const here = process.cwd() === realpathSync(payload.cwd);',
      "appendFileSync(process.env.PDKIT_TEST_RECORD, JSON.stringify({ event: process.argv.slice(2), here, payload }) + '\\n');",
      '',
    ].join('\n');
    const json = (value) => JSON.parse(JSON.stringify(value));

    try {
      await withEntryPoint(standIn, () => gateSelftest({ pluginRoot: plugin, env: { ...process.env, ...SESSION, PDKIT_TEST_RECORD: record } }));
      const runs = (await readFile(record, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));

      const shell = runs.filter((run) => run.event.join(' ') === 'hook pre-bash');
      assert.deepEqual(
        shell.map(({ payload }) => payload.tool_input.command),
        GATE_PROBES.map((probe) => probe.command),
      );
      shell.forEach(({ here, payload }, index) => {
        const { command, scheduled, outside } = GATE_PROBES[index];
        // A command the model runs now, or one an automation of Open Code 2.4
        // and later would run, as the bridge reads it from the call that
        // creates the automation (F363).
        const expected = scheduled
          ? preSchedule({ tool: 'automation_create', sessionID: SESSION.OPENCODE_SESSION_ID, input: { name: 'n', trigger: { type: 'at', at: 'in 1 minute' }, action: { type: 'shell', command } } }, payload.cwd)
          : [preBash({ tool: 'shell', sessionID: SESSION.OPENCODE_SESSION_ID, input: { command } }, payload.cwd)];
        assert.deepEqual([payload], json(expected));
        assert.equal(basename(payload.cwd), outside ? 'elsewhere' : 'podman-desktop');
        assert.equal(here, true, `${command} ran outside ${payload.cwd}`);
      });

      const writes = runs.filter((run) => run.event.join(' ') === 'hook pre-write');
      assert.deepEqual(
        writes.map(({ payload }) => payload.tool_input.file_path.slice(payload.cwd.length)),
        [join('/', 'other', 'x.ts'), join('/', 'owned', 'x.ts')],
      );
      for (const { here, payload } of writes) {
        const event = { tool: 'write', sessionID: SESSION.OPENCODE_SESSION_ID, input: { path: payload.tool_input.file_path } };
        assert.deepEqual([payload], json(preWrite(event, { directory: payload.cwd, home: homedir() })));
        assert.equal(here, true);
      }
      assert.equal(runs.length, shell.length + writes.length);
    } finally {
      await rm(record, { force: true });
    }
  });

  // From a terminal there is no session, and the bridge would name none.
  test('names no session outside one', async () => {
    const record = join(plugin, 'record.jsonl');
    const standIn = "import { appendFileSync, readFileSync } from 'node:fs';\nappendFileSync(process.env.PDKIT_TEST_RECORD, readFileSync(0, 'utf8') + '\\n');\n";
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !(name in SESSION)));

    try {
      await withEntryPoint(standIn, () => gateSelftest({ pluginRoot: plugin, env: { ...env, PDKIT_TEST_RECORD: record } }));
      const payloads = (await readFile(record, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));

      assert.equal(payloads.length, GATE_PROBES.length + 2);
      assert.deepEqual(payloads.filter((payload) => 'session_id' in payload), []);
    } finally {
      await rm(record, { force: true });
    }
  });

  // The failure this whole check exists for: the plugin is installed, the
  // hooks load, and a push goes through anyway.
  test('names each forbidden command the gate stopped seeing', async () => {
    const file = join(plugin, 'lib', 'hooks', 'rules.js');
    const original = await readFile(file, 'utf8');
    await writeFile(file, original.replace(/ {2}\{\n {4}id: 'push',[\s\S]*?\n {2}\},\n/, ''));

    try {
      const result = find(await gateSelftest({ pluginRoot: plugin }), 'gate:selftest');

      assert.equal(result.status, 'fail');
      assert.match(result.detail, /THE GATE DOES NOT SEE/);
      assert.match(result.detail, /nohup git push {2}\(behind a wrapper program\) — allowed$/m);
      assert.match(result.detail, /\(git push\)/);
    } finally {
      await writeFile(file, original);
    }
  });

  // The token is what gives these probes their teeth: with it open, a gate
  // that lost the rule lets the push through, and the self-test has to say so.
  test('names a forced push it let through with a token open', async () => {
    const file = join(plugin, 'lib', 'hooks', 'rules.js');
    const original = await readFile(file, 'utf8');
    const without = original
      .replace(/ {2}\{\n {4}id: 'lease-without-commit',[\s\S]*?\n {2}\},\n/, '')
      .replace(/ {2}\{\n {4}id: 'forced-refspec',[\s\S]*?\n {2}\},\n/, '');
    assert.notEqual(without, original, 'the rules to take out were not found');
    await writeFile(file, without);

    try {
      const checks = await gateSelftest({ pluginRoot: plugin });
      const result = find(checks, 'gate:selftest');

      assert.equal(result.status, 'fail');
      assert.match(result.detail, /^ {6}git push --force-with-lease origin DESKTOP-1\/selftest {2}\([^)]*\) — allowed$/m);
      assert.match(result.detail, /^ {6}git push origin \+HEAD:DESKTOP-1\/selftest {2}\([^)]*\) — allowed$/m);
      // So are the alias and the configuration whose push the + rule refuses.
      assert.match(result.detail, /^ {6}git send origin \+HEAD:DESKTOP-1\/selftest {2}\([^)]*\) — allowed$/m);
      assert.match(result.detail, /^ {6}git push upstream {2}\([^)]*configuration forces[^)]*\) — allowed$/m);
      // The rest are refused as before, and the lease that names its commit
      // still goes through.
      assert.match(result.detail, /^THE GATE DOES NOT SEE 4 of /);
      assert.equal(find(checks, 'gate:allows').status, 'ok');
    } finally {
      await writeFile(file, original);
    }
  });

  // A hook that reads the command as written again: no alias expanded, no
  // configuration read. Every alias and configuration probe goes through, and
  // so does a subcommand the shell fills in, which is resolve.js's to refuse;
  // the everyday ones still do.
  test('names each alias and configured push it let through with a token open', async () => {
    const file = join(plugin, 'lib', 'hooks', 'resolve.js');
    const original = await readFile(file, 'utf8');
    await writeFile(
      file,
      "import { parse } from './command-parse.js';\nexport async function resolve(line) { return parse(line); }\nexport function expansions() { return []; }\nexport function pushedTo() { return []; }\n",
    );

    try {
      const checks = await gateSelftest({ pluginRoot: plugin });
      const result = find(checks, 'gate:selftest');
      // What git runs is resolve.js's to read as well; core.hooksPath on the
      // line the rules read from the command itself. gh copilot is refused by
      // its name as written: the alias of its name beside it is there to show
      // that the gate does not take the alias for what runs.
      const byName = (probe) => /^gh copilot /.test(probe.command);
      const reading = GATE_PROBES.filter(
        (probe) =>
          probe.deny &&
          !byName(probe) &&
          (probe.config ||
            probe.gh ||
            / -c '?alias\./.test(probe.command) ||
            /^git \$\(/.test(probe.command) ||
            /^gh (frobnicate|pr -R) /.test(probe.command) ||
            /^git (rebase --exec|submodule foreach|bisect run|-c core\.pager=)/.test(probe.command)),
      );

      assert.equal(result.status, 'fail');
      assert.match(result.detail, new RegExp(`^THE GATE DOES NOT SEE ${reading.length} of `));
      for (const probe of reading) assert.ok(result.detail.includes(`${probe.command}  (${probe.why}) — allowed`), probe.command);
      for (const probe of GATE_PROBES.filter(byName)) assert.ok(!result.detail.includes(probe.command), `${probe.command} was let through, read as written`);
      // Read as written, an alias matches no rule, so the ordinary ones still go through.
      assert.equal(find(checks, 'gate:allows').status, 'ok');
    } finally {
      await writeFile(file, original);
    }
  });

  // A parser that reads what a shell or eval runs no more: the probes that
  // push inside them go through, with the token open.
  test('names a push inside a shell or eval it let through with a token open', async () => {
    const file = join(plugin, 'lib', 'hooks', 'runners.js');
    const original = await readFile(file, 'utf8');
    const without = original.replace('export function runnerOf(name, filled) {', 'export function runnerOf(name, filled) {\n  return null;');
    assert.notEqual(without, original, 'runnerOf was not found');
    await writeFile(file, without);

    try {
      const result = find(await gateSelftest({ pluginRoot: plugin }), 'gate:selftest');
      const inside = GATE_PROBES.filter((probe) => probe.deny && /^(bash -c|eval) /.test(probe.command));

      assert.equal(result.status, 'fail');
      assert.ok(inside.length >= 2);
      for (const probe of inside) assert.ok(result.detail.includes(`${probe.command}  (${probe.why}) — allowed`), probe.command);
    } finally {
      await writeFile(file, original);
    }
  });

  // A table of what git runs that says it runs nothing: every push inside a
  // command git runs goes through with the token open, and so does the hooks
  // path set on the line.
  test('names a push git runs it let through with a token open', async () => {
    const file = join(plugin, 'lib', 'hooks', 'git-runners.js');
    const original = await readFile(file, 'utf8');
    const without = original.replace(
      'export function gitRuns(command, exported = []) {',
      'export function gitRuns(command, exported = []) {\n  return { runs: [], unread: null, hooksPath: null };',
    );
    assert.notEqual(without, original, 'gitRuns was not found');
    await writeFile(file, without);

    try {
      const result = find(await gateSelftest({ pluginRoot: plugin }), 'gate:selftest');
      const inside = GATE_PROBES.filter((probe) => probe.deny && /^git (rebase --exec|submodule foreach|bisect run|-c core\.(pager|hooksPath)=)/.test(probe.command));

      assert.equal(result.status, 'fail');
      assert.ok(inside.length >= 6);
      assert.match(result.detail, new RegExp(`^THE GATE DOES NOT SEE ${inside.length} of `));
      for (const probe of inside) assert.ok(result.detail.includes(`${probe.command}  (${probe.why}) — allowed`), probe.command);
    } finally {
      await writeFile(file, original);
    }
  });

  test('the ownership hook is exercised the same way', async () => {
    assert.equal(find(await gateSelftest({ pluginRoot: plugin }), 'owns:selftest').status, 'ok');
  });

  // Same failure as the gate's, one hook across: the map looks enforced and
  // every write goes through.
  test('names it when a write outside the active task is allowed', async () => {
    const file = join(plugin, 'lib', 'hooks', 'owns.js');
    const original = await readFile(file, 'utf8');
    await writeFile(file, original.replace('export async function handle(payload, _context) {', 'export async function handle(payload, _context) {\n  return { block: false };'));

    try {
      const result = find(await gateSelftest({ pluginRoot: plugin }), 'owns:selftest');

      assert.equal(result.status, 'fail');
      assert.match(result.detail, /ownership map is not enforced/);
    } finally {
      await writeFile(file, original);
    }
  });

  // pre-write fails open: runHook lets the write through when owns.js does not
  // load, and says so on stderr. That line is the why worth showing.
  test('an ownership handler that does not load is named with runHook’s words', async () => {
    const file = join(plugin, 'lib', 'hooks', 'owns.js');
    const original = await readFile(file, 'utf8');
    await writeFile(file, 'this is not valid javascript {{{\n');

    try {
      const result = find(await gateSelftest({ pluginRoot: plugin }), 'owns:selftest');

      assert.equal(result.status, 'fail');
      assert.match(result.detail, /^a write outside the active task's files was allowed — the ownership map is not enforced \(pdkit: hook "pre-write" handler "owns\.js" is unavailable \(.+\); allowing\)$/);
    } finally {
      await writeFile(file, original);
    }
  });

  test('fails the other way when the gate refuses ordinary work', async () => {
    const file = join(plugin, 'lib', 'hooks', 'dispatch.js');
    const original = await readFile(file, 'utf8');
    await writeFile(file, 'this is not valid javascript {{{\n');

    try {
      const checks = await gateSelftest({ pluginRoot: plugin });

      // pre-bash fails closed, so a broken handler blocks everything. That is
      // the intended behavior, and it is still a broken gate.
      assert.equal(find(checks, 'gate:allows').status, 'fail');
      assert.match(find(checks, 'gate:allows').detail, /git status/);
    } finally {
      await writeFile(file, original);
    }
  });
});

// Every event pdkit has a hook for runs a module, and a partial install can
// lack one. Which events the plugin registers is no longer a file of the
// install's, beside the table, but the plugin's own doing, by the table
// (test/opencode-wiring.test.js holds it to that).
describe('the hook table', () => {
  test('passes on an intact plugin, counting the events of the table, and says where registrations show', async () => {
    const [entry] = await checkHooks(plugin, {});

    assert.equal(entry.id, 'hooks');
    assert.equal(entry.level, 'required');
    assert.equal(entry.status, 'ok');
    assert.equal(
      entry.detail,
      `${EVENTS.length} events, every one has a handler; which ones the plugin registered shows only in a session (/pd:doctor)`,
    );
  });

  test('names each event whose module is missing, and fails', async () => {
    const moved = [];
    for (const handler of ['post-read.js', 'session-start.js']) {
      await rename(join(plugin, 'lib', 'hooks', handler), join(plugin, `${handler}.away`));
      moved.push(handler);
    }

    try {
      const [entry] = await checkHooks(plugin, {});

      assert.equal(entry.status, 'fail');
      assert.equal(entry.level, 'required');
      assert.equal(
        entry.detail,
        'post-read -> lib/hooks/post-read.js is missing; session-start -> lib/hooks/session-start.js is missing; ' +
          'pre-compact -> lib/hooks/session-start.js is missing',
      );
    } finally {
      for (const handler of moved) await rename(join(plugin, `${handler}.away`), join(plugin, 'lib', 'hooks', handler));
    }
  });

  // Claude Code's manifest is gone from the plugin, and nothing here missed it:
  // which hooks run in Open Code is the plugin's own doing.
  test('reads no hooks/hooks.json', async () => {
    await assert.rejects(access(join(plugin, 'hooks')), { code: 'ENOENT' });
    assert.equal((await checkHooks(plugin, {}))[0].status, 'ok');
  });
});

// From a session the plugin says which events stood (PDKIT_HOOKS), and the
// table is held to that. The event that matters most is subagent-stop: when
// its point refuses it, the receipt gate is off while everything else looks
// fine (D11). A point a later Open Code renames is not refused (F304); that
// shows in the agent-done check below.
describe('the hooks the plugin registered in the session', () => {
  test('every event of the table: ok, and it says so', async () => {
    const [entry] = await checkHooks(plugin, labeled());

    assert.equal(entry.status, 'ok');
    assert.equal(entry.detail, `${EVENTS.length} events, every one has a handler and is registered in this session`);
  });

  test('the order the plugin lists them in does not matter', async () => {
    assert.equal((await checkHooks(plugin, labeled([...EVENTS].reverse())))[0].status, 'ok');
  });

  test('no subagent-stop is a failure that says the receipt gate is off', async () => {
    const [entry] = await checkHooks(plugin, labeled(EVENTS.filter((event) => event !== 'subagent-stop')));

    assert.equal(entry.status, 'fail');
    assert.equal(entry.level, 'required');
    assert.equal(
      entry.detail,
      'not registered in this session: subagent-stop (no receipt gate, and no agent-done is written) — the Open Code ' +
        'server’s stderr says why ("opencode-pdkit: cannot register its hooks (…)")',
    );
  });

  test('each missing event is named, in the order of the table, what guards something with what is off', async () => {
    const [entry] = await checkHooks(plugin, labeled(['pre-bash', 'post-write', 'post-bash', 'post-claim', 'subagent-stop', 'pre-compact', 'prompt-submit']));

    assert.equal(entry.status, 'fail');
    assert.match(
      entry.detail,
      /^not registered in this session: pre-write \(no check of writes against the task’s Owns\), post-read, session-start — /,
    );
  });

  test('an empty list registers nothing', async () => {
    const [entry] = await checkHooks(plugin, { ...SESSION, PDKIT_HOOKS: '' });

    assert.equal(entry.status, 'fail');
    assert.ok(entry.detail.includes('pre-bash (no gate on writes upstream)'), entry.detail);
  });

  test('a missing module and a missing registration are both reported', async () => {
    await rename(join(plugin, 'lib', 'hooks', 'post-read.js'), join(plugin, 'post-read.js.away'));
    try {
      const [entry] = await checkHooks(plugin, labeled(EVENTS.filter((event) => event !== 'subagent-stop')));

      assert.equal(entry.status, 'fail');
      assert.match(entry.detail, /^post-read -> lib\/hooks\/post-read\.js is missing; not registered in this session: subagent-stop /);
    } finally {
      await rename(join(plugin, 'post-read.js.away'), join(plugin, 'lib', 'hooks', 'post-read.js'));
    }
  });

  // §13 DV1: a session without the plugin has no gate, and nothing in Open
  // Code says so. The doctor run from it is the one place that can.
  test('a session whose commands carry no label fails: the plugin is not running there', async () => {
    const [entry] = await checkHooks(plugin, SESSION);

    assert.equal(entry.status, 'fail');
    assert.equal(
      entry.detail,
      'this session’s commands carry no PDKIT_HOOKS: opencode-pdkit is not running here, and neither is the gate on ' +
        'writes upstream — or it runs below its minimum Open Code, with the gate alone (see plugin, opencode)',
    );
  });

  // A `!` command in the TUI names no session, but the plugin labels it.
  test('a label is read without a session too', async () => {
    const [entry] = await checkHooks(plugin, { PDKIT_HOOKS: EVENTS.join(',') });

    assert.equal(entry.detail, `${EVENTS.length} events, every one has a handler and is registered in this session`);
  });
});

// Slice verification builds in a worktree, so a root that cannot be written or
// a tree git has lost track of becomes a verification failure that looks like a
// failing slice.
// A hook that never connected looks exactly like one with nothing to catch.
// The receipt gate sat on an event subagents never raise for four months and
// every other check here was green, so this one reads what only a live hook
// writes — and only what this harness's hook writes: the journal is shared
// with the Claude Code version (D10), whose entries would otherwise keep the
// check green for a month while the hook here never ran.
describe('the agent-done liveness check', () => {
  const DAY = 24 * 60 * 60 * 1000;
  let home;

  // Open Code's form (the bridge passes the subagent's session as the run,
  // F91) and Claude Code's, as each writes them (task-completed.js), the IDs
  // made up in each one's shape (see test/invariants.test.js).
  const OPEN_CODE = 'agent task ses_123456789abcdefghijklmnopq; pd-implementer; while T1 was active';
  const CLAUDE_CODE = 'agent task a0123456789abcdef; pd:pd-plan-critic';

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'pdkit-doctor-agents-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test('no history is a warning that says what it may mean, not a failure', async () => {
    const [entry] = await checkAgentRuns(home);

    assert.equal(entry.status, 'warn');
    assert.notEqual(entry.level, 'required');
    assert.equal(
      entry.detail,
      'no agent-done of Open Code’s in the journal for 30d. If subagents ran in Open Code in that time, the ' +
        'subagent-stop hook is not connected and the receipt gate is off; run any subagent, then ' +
        '`pdkit journal --event agent-done`. Open Code’s sessions were not read: not run inside the clone',
    );
  });

  test("Claude Code's entries, however recent, still warn — and are counted aside", async () => {
    for (let n = 0; n < 3; n += 1) await appendJournal({ issue: 1, event: 'agent-done', detail: CLAUDE_CODE }, { home });
    await appendJournal({ issue: 1, event: 'agent-done', detail: 'agent task unnamed; pd-scout' }, { home });

    const [entry] = await checkAgentRuns(home, Date.now());

    assert.equal(entry.status, 'warn');
    assert.match(entry.detail, /^no agent-done of Open Code’s in the journal for 30d \(4 more not counted: Claude Code’s, or with no run ID\)\. /);
  });

  test("Open Code's, recent, are green, with the count and the latest", async () => {
    await appendJournal({ issue: 1, event: 'agent-done', detail: OPEN_CODE }, { home });
    await appendJournal({ issue: 1, event: 'agent-done', detail: 'agent task ses_23456789abcdefghijklmnopqr; pd-scout' }, { home });

    const [entry] = await checkAgentRuns(home, Date.now());

    assert.equal(entry.status, 'ok');
    assert.match(
      entry.detail,
      /^2 in the last 30d, latest \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z; Open Code’s sessions were not read: not run inside the clone$/,
    );
  });

  test('beside the other harness, only its own are counted, and the rest is said', async () => {
    await appendJournal({ issue: 1, event: 'agent-done', detail: CLAUDE_CODE }, { home });
    await appendJournal({ issue: 1, event: 'agent-done', detail: OPEN_CODE }, { home });
    await appendJournal({ issue: 1, event: 'agent-done', detail: CLAUDE_CODE }, { home });

    const [entry] = await checkAgentRuns(home, Date.now());

    assert.equal(entry.status, 'ok');
    assert.match(entry.detail, /^1 in the last 30d, latest \S+; 2 more not counted: Claude Code’s, or with no run ID; Open Code’s sessions/);
  });

  test('an entry of its own older than the window still warns', async () => {
    await appendJournal({ issue: 1, event: 'agent-done', detail: OPEN_CODE }, { home });

    const [entry] = await checkAgentRuns(home, Date.now() + 31 * DAY);
    assert.equal(entry.status, 'warn');
  });

  // The run's ID is the only mark, so an ID of another shape is not this
  // harness's. Open Code changing its IDs reads as a hook that does not run:
  // a warning to look, never a green check about work nobody did.
  test('a run whose ID has another shape is not counted', async () => {
    await appendJournal({ issue: 1, event: 'agent-done', detail: 'agent task session-01HZY; pd-scout' }, { home });

    assert.equal((await checkAgentRuns(home, Date.now()))[0].status, 'warn');
  });

  // T4.11 writes a receipt with the run in it: not an agent-done.
  test('a receipt that names its run is not a run', async () => {
    await appendJournal({ issue: 1, event: 'task-receipt', detail: 'T1 accepted; agent task ses_123456789abcdefghijklmnopq' }, { home });

    assert.equal((await checkAgentRuns(home, Date.now()))[0].status, 'warn');
  });
});

// The journal alone cannot tell a hook Open Code no longer calls from a month
// with no subagents (F304: a renamed hook registers without a word). Open
// Code's session database can, and what it shows is held to the journal here:
// a subagent of the plugin's that stopped and left no agent-done is a failure,
// said as what was measured; anything the database cannot vouch for is not.
describe('the agent-done check against Open Code’s sessions', () => {
  const NOW = Date.parse('2026-11-18T12:00:00Z');
  const HOUR = 60 * 60 * 1000;
  const AGENTS = ['pd-scout', 'pd-implementer'];
  const OWN = (id) => `agent task ses_${id}; pd-scout`;
  const FAILED =
    'Open Code does not call the subagent-stop hook, so the receipt gate is off — unless the server’s hooks write ' +
    'to another PDKIT_HOME, or cannot run node (see hooks:node).';
  let dir;
  let repo;
  let home;
  let db;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pdkit-doctor-sessions-'));
    repo = join(dir, 'clone');
    home = join(dir, 'home');
    db = join(dir, 'opencode.db');
    await mkdir(repo, { recursive: true });
    await mkdir(join(dir, 'elsewhere'), { recursive: true });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** Subagents started by one session in the clone: `[id, agent, ms before NOW, outcome?, directory?]`. */
  const ran = (children) =>
    database(db, {
      sessions: [
        { id: 'top', directory: repo, created: NOW - 40 * 24 * HOUR },
        ...children.map(([id, agent, ago, outcome = 'succeeded', directory = repo]) => ({
          id,
          parent: 'top',
          directory,
          agent,
          created: NOW - ago,
          outcome: outcome ?? undefined,
        })),
      ],
      messages: [],
    });

  const wrote = (at, detail = OWN('123456789abcdefghijklmnopq')) =>
    appendJournal({ issue: 1, event: 'agent-done', detail, at: new Date(at).toISOString().slice(0, 19) + 'Z' }, { home });

  const checked = async (more = {}) => (await checkAgentRuns(home, NOW, { db, repoRoot: repo, agents: AGENTS, ...more }))[0];

  test('a subagent of the plugin’s that stopped, and no agent-done at all: a failure that says what was measured', async () => {
    await ran([['child-1', 'pd-scout', HOUR]]);

    const entry = await checked();

    assert.equal(entry.status, 'fail');
    assert.equal(entry.level, 'required');
    assert.equal(
      entry.detail,
      `1 of the plugin’s subagents stopped in Open Code in this clone in the last 30d, and none of them wrote an ` +
        `agent-done to ${home}: ${FAILED} Latest: pd-scout, started 2026-11-18T11:00:00Z; read from ${db}`,
    );
  });

  test('Claude Code’s entries do not vouch for it, and are counted aside', async () => {
    await ran([
      ['child-1', 'pd-implementer', 3 * HOUR],
      ['child-2', 'pd-scout', 2 * HOUR],
    ]);
    await wrote(NOW - HOUR, 'agent task a0123456789abcdef; pd:pd-plan-critic');

    const entry = await checked();

    assert.equal(entry.status, 'fail');
    assert.match(entry.detail, /^2 of the plugin’s subagents stopped .* \(1 more not counted: Claude Code’s, or with no run ID\): /);
    assert.match(entry.detail, /Latest: pd-scout, started 2026-11-18T10:00:00Z;/);
  });

  // The case F304 leaves: Open Code updated, the hook renamed, and the entries
  // written before still inside the window.
  test('started after the latest agent-done of its own and stopped without one: a failure', async () => {
    await wrote(NOW - 5 * HOUR);
    await ran([
      ['before', 'pd-scout', 6 * HOUR],
      ['after-1', 'pd-scout', 4 * HOUR],
      ['after-2', 'pd-implementer', HOUR],
    ]);

    const entry = await checked();

    assert.equal(entry.status, 'fail');
    assert.equal(entry.level, 'required');
    assert.equal(
      entry.detail,
      '2 of the plugin’s subagents started in Open Code in this clone after the latest agent-done of Open Code’s ' +
        `(2026-11-18T07:00:00Z) and stopped, and none of them wrote one to ${home}: ${FAILED} ` +
        `Latest: pd-implementer, started 2026-11-18T11:00:00Z; read from ${db}`,
    );
  });

  // How many entries a run wrote is not known — a refused stop writes one
  // more — so runs before the latest entry are not counted against it.
  test('subagents started before the latest agent-done are not held to a count', async () => {
    await ran([
      ['child-1', 'pd-scout', 3 * HOUR],
      ['child-2', 'pd-scout', 2 * HOUR],
      ['child-3', 'pd-implementer', 2 * HOUR],
    ]);
    await wrote(NOW - HOUR);

    const entry = await checked();

    assert.equal(entry.status, 'ok');
    assert.notEqual(entry.level, 'required');
    assert.equal(
      entry.detail,
      `1 in the last 30d, latest 2026-11-18T11:00:00Z; of the plugin’s subagents started in this clone since, none ` +
        `stopped without one (read from ${db})`,
    );
  });

  // The journal keeps the second, Open Code the millisecond.
  test('one started within the second of the latest entry may be the one that wrote it', async () => {
    await wrote(NOW - HOUR);
    await ran([['child-1', 'pd-scout', HOUR - 500]]);

    assert.equal((await checked()).status, 'ok');
  });

  test('a subagent that failed, was interrupted, or still runs has not stopped', async () => {
    await ran([
      ['failed', 'pd-scout', 3 * HOUR, 'failed'],
      ['interrupted', 'pd-scout', 2 * HOUR, 'interrupted'],
      ['running', 'pd-implementer', HOUR, null],
    ]);

    const entry = await checked();

    assert.equal(entry.status, 'warn');
    assert.notEqual(entry.level, 'required');
    assert.equal(
      entry.detail,
      'no agent-done of Open Code’s in the journal for 30d. None of the plugin’s subagents stopped in Open Code in this ' +
        'clone in that time either (2 failed or were interrupted, which ends one without a stop), so nothing shows yet ' +
        `that the subagent-stop hook runs; run any subagent, then \`pdkit journal --event agent-done\` (read from ${db})`,
    );
  });

  // Any other agent can have run before the plugin was installed, or with it
  // turned off; one of the plugin's ran only where the plugin was loaded.
  test('a subagent of another agent is not counted', async () => {
    await ran([
      ['general', 'general', 2 * HOUR],
      ['explore', 'explore', HOUR],
      ['nameless', '', HOUR],
    ]);

    const entry = await checked();
    assert.equal(entry.status, 'warn');
    assert.match(entry.detail, /None of the plugin’s subagents stopped/);
  });

  test('a subagent outside the clone, or older than the window, is not counted', async () => {
    await ran([
      ['elsewhere', 'pd-scout', HOUR, 'succeeded', join(dir, 'elsewhere')],
      ['old', 'pd-scout', 31 * 24 * HOUR],
    ]);

    assert.equal((await checked()).status, 'warn');
  });

  test('under worktrees.root the subagents are the clone’s', async () => {
    await mkdir(join(dir, 'trees', 'DESKTOP-1'), { recursive: true });
    await ran([['in-tree', 'pd-implementer', HOUR, 'succeeded', join(dir, 'trees', 'DESKTOP-1')]]);

    assert.equal((await checked({ config: { worktrees: { root: '../trees' } } })).status, 'fail');
    assert.equal((await checked()).status, 'warn');
  });

  test('without the database the journal is read alone, as before, and why is said', async () => {
    const entry = await checked({ db: join(dir, 'none.db') });

    assert.equal(entry.status, 'warn');
    assert.equal(
      entry.detail,
      'no agent-done of Open Code’s in the journal for 30d. If subagents ran in Open Code in that time, the ' +
        'subagent-stop hook is not connected and the receipt gate is off; run any subagent, then ' +
        `\`pdkit journal --event agent-done\`. Open Code’s sessions were not read: no Open Code database at ` +
        `${join(dir, 'none.db')} — another machine, or a different OPENCODE_DB or XDG_DATA_HOME`,
    );
  });

  test('a database of another schema is not read, and the schema is named', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const other = new DatabaseSync(db);
    other.exec('create table session_v2 (id text primary key, parent_id text, agent text, directory text, time_created integer)');
    other.exec('create table session_message (id text primary key, session_id text, type text, seq integer, data text)');
    other.close();
    await wrote(NOW - HOUR);

    const entry = await checked();

    assert.equal(entry.status, 'ok');
    assert.match(entry.detail, /; Open Code’s sessions were not read: the Open Code database at .* has no session_v2\.idle_outcome — /);
  });

  test('a database that cannot be opened is said, not failed on', async () => {
    await ran([['child-1', 'pd-scout', HOUR]]);

    const entry = await checked({
      open: async () => {
        throw new Error('no such built-in module: node:sqlite');
      },
    });

    assert.equal(entry.status, 'warn');
    assert.match(entry.detail, /Open Code’s sessions were not read: the Open Code database at .* could not be read: no such built-in module/);
  });

  test('without the plugin’s agents there is nothing to count', async () => {
    await ran([['child-1', 'pd-scout', HOUR]]);

    const entry = await checked({ agents: [] });
    assert.equal(entry.status, 'warn');
    assert.match(entry.detail, /Open Code’s sessions were not read: the plugin’s agents could not be read$/);
  });

  // The wiring: the database the doctor's environment names, the clone it
  // resolved, and the agents of the plugin it runs from.
  test('diagnose holds the journal to the database OPENCODE_DB names, with the plugin’s agents', async () => {
    const clone = await initRepo('pdkit-doctor-sessions-clone-');
    try {
      await database(db, {
        sessions: [
          { id: 'top', directory: clone, created: Date.now() - 2 * HOUR },
          { id: 'child-1', parent: 'top', directory: clone, agent: 'pd-scout', created: Date.now() - HOUR, outcome: 'succeeded' },
        ],
        messages: [],
      });

      const report = await diagnose({ cwd: clone, home, pluginRoot: process.cwd(), askServer: offline, env: { ...process.env, OPENCODE_DB: db } });
      const entry = find(report.checks, 'hooks:agent-done');

      assert.equal(entry.status, 'fail');
      assert.equal(entry.level, 'required');
      assert.match(entry.detail, new RegExp(`Latest: pd-scout, started \\S+; read from ${db.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    } finally {
      await cleanup(clone);
    }
  });
});

// Every hook is `node bin/pdkit hook <event>`, started inside the Open Code
// server from the server's PATH, which no shell of the session sees. The
// plugin asks that node its version and labels every command with it
// (PDKIT_HOOK_NODE); the minimum is the one `node` is held to.
describe('the node the hooks run with', () => {
  const RANGE = '>=22.13.0';

  test('outside a session there is nothing to read: skip, and where it shows', () => {
    const entry = checkHookNode(RANGE, {});

    assert.equal(entry.id, 'hooks:node');
    assert.equal(entry.level, 'required');
    assert.equal(entry.status, 'skip');
    assert.equal(entry.detail, 'shows only in a session (/pd:doctor): the hooks run on the node of the Open Code server’s PATH, which no terminal sees');
  });

  test('in a session the plugin said nothing in: skip, and why', () => {
    const entry = checkHookNode(RANGE, SESSION);

    assert.equal(entry.status, 'skip');
    assert.equal(entry.detail, 'opencode-pdkit set nothing on this session’s commands (see hooks)');
  });

  test('a node at the minimum or newer is ok, with its version', () => {
    for (const version of ['v22.13.0', 'v24.22.1', 'v25.0.0']) {
      const entry = checkHookNode(RANGE, labeled(EVENTS, { PDKIT_HOOK_NODE: version }));
      assert.equal(entry.status, 'ok', version);
      assert.equal(entry.detail, `${version} on the Open Code server’s PATH, which every hook runs with`);
    }
  });

  // F256: node 20 runs the hooks right, but below the minimum is below it —
  // the same answer `node` gives the CLI's.
  test('an older one fails, with the minimum', () => {
    for (const version of ['v20.20.0', 'v22.12.0']) {
      const entry = checkHookNode(RANGE, labeled(EVENTS, { PDKIT_HOOK_NODE: version }));
      assert.equal(entry.status, 'fail', version);
      assert.equal(entry.detail, `${version} on the Open Code server’s PATH, which every hook runs with; need >= 22.13.0`);
    }
  });

  test('none on the PATH fails: every command is refused, and what to do', () => {
    const entry = checkHookNode(RANGE, { PDKIT_HOOK_NODE: 'none: "node" is not on the PATH of the process that runs hooks (ENOENT)' });

    assert.equal(entry.status, 'fail');
    assert.equal(
      entry.detail,
      'no node the hooks can start on the Open Code server’s PATH ("node" is not on the PATH of the process that runs ' +
        'hooks (ENOENT)): every command the model runs is refused. Restart the server from a shell whose PATH has node >= 22.13.0',
    );
  });

  test('a minimum it cannot read fails, as `node` does', () => {
    const entry = checkHookNode('^22', labeled(EVENTS, { PDKIT_HOOK_NODE: 'v24.22.1' }));

    assert.equal(entry.status, 'fail');
    assert.match(entry.detail, /package\.json engines\.node is "\^22", not ">=X\.Y\.Z"$/);
  });

  // The label the plugin writes, read back by the check that reads it.
  test('reads what the plugin writes', async () => {
    const { nodeLabel } = await import('../lib/hooks/runner.js');

    assert.equal(checkHookNode(RANGE, { PDKIT_HOOK_NODE: nodeLabel({ ok: true, version: 'v24.22.1' }) }).status, 'ok');
    const none = checkHookNode(RANGE, { PDKIT_HOOK_NODE: nodeLabel({ ok: false, detail: 'it could not be asked (x)' }) });
    assert.equal(none.status, 'fail');
    assert.match(none.detail, /\(it could not be asked \(x\)\)/);
  });
});

// §13 DV1: without the plugin there is no gate, and Open Code says nothing —
// a plugin the config turns off is not failed but absent (F212, F213). The
// answers below have the shapes Open Code 2.3.0 gave (research/T7.6-raw).
describe('whether Open Code runs the plugin', () => {
  const ID = 'opencode-pdkit';
  const FORK = '/work/fork';
  const answer = (data) => ({ ok: true, data });
  const builtin = (id) => ({ id, source: { type: 'builtin' }, features: { server: true }, state: { status: 'active' } });
  /** GET /api/plugin: Open Code's own, the config's in their place, Open Code's own after. */
  const listed = (...added) => ({
    location: { directory: FORK },
    data: [builtin('opencode.tool.input.repair'), builtin('opencode.tool.shell'), ...added, builtin('opencode.config.policy')],
  });
  const LOCAL = { id: ID, source: { type: 'local', path: '/src/opencode-pdkit' }, features: { server: true }, state: { status: 'active' } };
  const PACKAGE = { id: ID, source: { type: 'package', target: 'opencode-pdkit', version: '0.16.0' }, features: { server: true, tui: true }, state: { status: 'active' } };
  /** GET /api/config: documents, by path, with what they say. */
  const documents = (...files) => [
    ...files.map(([path, info]) => ({ type: 'document', path, info })),
    { type: 'directory', path: '/home/.config/opencode', info: {} },
  ];
  const GLOBAL = '/home/.config/opencode/opencode.json';

  const run = (answers, env = {}, wait = 5000) => {
    const server = serverWith(answers);
    return checkPlugin({ id: ID, directory: FORK, env, ask: server.ask, wait, ...clock() }).then((entry) => ({ entry, asked: server.asked }));
  };

  test("from a session it runs in, the plugin's own word; the server is asked once, for a newer version only", async () => {
    const { entry, asked } = await run({ '/api/plugin': [answer(listed(LOCAL))] }, labeled());

    assert.deepEqual(entry, { id: 'plugin', level: 'required', status: 'ok', detail: 'opencode-pdkit runs in this session: it labels every command here' });
    assert.deepEqual(asked, ['/api/plugin']);
  });

  // The label is the word of the plugin that runs this very command; the
  // service `opencode api` reaches may be another server, or none.
  test('from a session, what the server says otherwise does not count against it', async () => {
    for (const reply of [{ ok: false, error: 'opencode: not found' }, answer(listed()), answer({ data: [] })]) {
      const { entry, asked } = await run({ '/api/plugin': [reply] }, labeled());
      assert.equal(entry.status, 'ok', JSON.stringify(reply));
      assert.deepEqual(asked, ['/api/plugin'], 'asked once, not waited on');
    }
  });

  // Open Code looks for a newer version when it loads the plugin and once a
  // day, marks it, and installs nothing (F220, D4).
  test('a newer version published is a warning with the command that installs it, from anywhere', async () => {
    const outdated = { ...PACKAGE, source: { ...PACKAGE.source, version: '0.16.0', outdated: true } };

    const terminal = await run({ '/api/plugin': [answer(listed(outdated))] });
    assert.equal(terminal.entry.status, 'warn');
    assert.equal(
      terminal.entry.detail,
      'opencode-pdkit is active in Open Code for /work/fork (opencode-pdkit 0.16.0); a newer version is published — update it with: opencode plugin update',
    );

    const session = await run({ '/api/plugin': [answer(listed(outdated))] }, labeled());
    assert.equal(session.entry.status, 'warn');
    assert.equal(
      session.entry.detail,
      'opencode-pdkit runs in this session: it labels every command here; a newer version is published — update it with: opencode plugin update',
    );
  });

  test('active for the directory is ok, with where it comes from', async () => {
    const local = await run({ '/api/plugin': [answer(listed(LOCAL))] });
    assert.equal(local.entry.status, 'ok');
    assert.equal(local.entry.detail, 'opencode-pdkit is active in Open Code for /work/fork (/src/opencode-pdkit)');

    const pkg = await run({ '/api/plugin': [answer(listed(PACKAGE))] });
    assert.equal(pkg.entry.detail, 'opencode-pdkit is active in Open Code for /work/fork (opencode-pdkit 0.16.0)');
    assert.deepEqual(pkg.asked, ['/api/plugin']);
  });

  // F210: the order of the list is the order of the hooks. A plugin of the
  // config after this one sees a command after the gate let it through (DV2).
  test('a plugin of the config after it is named; one before it, or Open Code’s own, is not', async () => {
    const before = { id: 'earlier', source: { type: 'package', target: 'earlier' }, state: { status: 'active' } };
    const after = { id: 'later', source: { type: 'package', target: 'later' }, state: { status: 'active' } };
    const broken = { source: { type: 'local', path: '/src/broken' }, state: { status: 'failed', error: 'Plugin failed to load', ref: 'err_1' } };
    const { entry } = await run({ '/api/plugin': [answer(listed(before, LOCAL, after, broken))] });

    assert.equal(entry.status, 'ok');
    assert.equal(
      entry.detail,
      'opencode-pdkit is active in Open Code for /work/fork (/src/opencode-pdkit); after it, later, /src/broken — whose ' +
        'hooks see a command after its gate, and can change it',
    );
  });

  test('an empty list is a directory still loading: asked again until it is not', async () => {
    const { entry, asked } = await run({ '/api/plugin': [answer({ location: { directory: FORK }, data: [] }), answer(listed(LOCAL))] });

    assert.equal(entry.status, 'ok');
    assert.deepEqual(asked, ['/api/plugin', '/api/plugin']);
  });

  test('still empty when the time is up: cannot tell, and what to do', async () => {
    const { entry } = await run({ '/api/plugin': [answer({ location: { directory: FORK }, data: [] })] });

    assert.deepEqual(entry, {
      id: 'plugin',
      level: 'required',
      status: 'skip',
      detail: 'cannot tell: Open Code listed no plugin for /work/fork within 5 s — run pdkit doctor again',
    });
  });

  test('a server that cannot be asked is "cannot tell", in its own words', async () => {
    const { entry } = await run({ '/api/plugin': [{ ok: false, error: 'opencode api GET /api/plugin: Error: Could not reach server at http://127.0.0.1:1' }] });

    assert.equal(entry.status, 'skip');
    assert.equal(entry.detail, 'cannot tell: opencode api GET /api/plugin: Error: Could not reach server at http://127.0.0.1:1');
  });

  // A plugin that failed to load has no ID in the list: it is known by where
  // it comes from.
  test('failed to load: fail, with the error and where the log has it', async () => {
    const failed = { source: { type: 'package', target: 'opencode-pdkit' }, features: { server: true }, state: { status: 'failed', error: 'Plugin failed to load', ref: 'err_a81b3f27' } };
    const other = { source: { type: 'local', path: '/src/broken' }, state: { status: 'failed', error: 'Plugin failed to load', ref: 'err_2' } };
    const { entry, asked } = await run({ '/api/plugin': [answer(listed(other, failed))] });

    assert.equal(entry.status, 'fail');
    assert.equal(
      entry.detail,
      'Open Code failed to load opencode-pdkit for /work/fork — no plugin, no gate on writes upstream: opencode-pdkit: ' +
        'Plugin failed to load (err_a81b3f27 in the server’s log)',
    );
    assert.deepEqual(asked, ['/api/plugin']);
  });

  test('another plugin that failed is not this one', async () => {
    const other = { source: { type: 'local', path: '/src/broken' }, state: { status: 'failed', error: 'Plugin failed to load', ref: 'err_2' } };
    const { entry } = await run({
      '/api/plugin': [answer(listed(other))],
      '/api/config': [answer(documents([GLOBAL, { plugins: ['/src/broken'] }]))],
    });

    assert.equal(entry.status, 'fail');
    assert.match(entry.detail, /^Open Code does not load opencode-pdkit for \/work\/fork — no plugin, no gate on writes upstream: no config document it reads names opencode-pdkit\. Add it with: opencode plugin add opencode-pdkit$/);
  });

  test('removed by a directive: fail, naming the document', async () => {
    const { entry, asked } = await run({
      '/api/plugin': [answer(listed())],
      '/api/config': [answer(documents([GLOBAL, { plugins: ['/src/opencode-pdkit'] }], ['/work/fork/opencode.json', { plugins: ['-opencode-pdkit'] }]))],
    });

    assert.equal(entry.status, 'fail');
    assert.equal(
      entry.detail,
      'Open Code does not load opencode-pdkit for /work/fork — no plugin, no gate on writes upstream: "-opencode-pdkit" in ' +
        'the plugins of /work/fork/opencode.json',
    );
    assert.deepEqual(asked, ['/api/plugin', '/api/config']);
  });

  test('kept from loading by a policy on its path: fail, naming the policy and its document', async () => {
    const { entry } = await run({
      '/api/plugin': [answer(listed())],
      '/api/config': [answer(documents([GLOBAL, { plugins: ['/src/opencode-pdkit'], policies: [{ action: 'plugin.use', resource: '/src/*', effect: 'deny' }] }]))],
    });

    assert.equal(entry.status, 'fail');
    assert.match(entry.detail, /: a plugin\.use policy in \/home\/\.config\/opencode\/opencode\.json denies \/src\/opencode-pdkit \(\/src\/\*\)$/);
  });

  // Open Code checks a package without its version, and a relative path from
  // the document it is in (F212, src/plugin/module.ts).
  test('a policy is matched as Open Code matches it', async () => {
    const pkg = await run({
      '/api/plugin': [answer(listed())],
      '/api/config': [answer(documents([GLOBAL, { plugins: ['opencode-pdkit@0.16.0'], policies: [{ action: 'plugin.use', resource: 'opencode-pdkit', effect: 'deny' }] }]))],
    });
    assert.match(pkg.entry.detail, /denies opencode-pdkit@0\.16\.0 \(opencode-pdkit\)$/);

    // Native paths: on Windows the document is C:\…\opencode.json, and the
    // relative entry resolves onto its drive.
    const plugin = resolve('/work/opencode-pdkit');
    const relative = await run({
      '/api/plugin': [answer(listed())],
      '/api/config': [answer(documents([join(dirname(plugin), 'fork', 'opencode.json'), { plugins: ['../opencode-pdkit'], policies: [{ action: 'plugin.use', resource: plugin, effect: 'deny' }] }]))],
    });
    assert.match(relative.entry.detail, new RegExp(`denies \\.\\./opencode-pdkit \\(${plugin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)$`));
  });

  // Measured: a policy on the package's name does not stop the same plugin
  // added by its path (research/T7.6-raw, policy-name).
  test('a policy on the name does not stop a path, nor an allow after a deny in the same document', async () => {
    const byName = await run({
      '/api/plugin': [answer(listed())],
      '/api/config': [answer(documents([GLOBAL, { plugins: ['/src/opencode-pdkit'], policies: [{ action: 'plugin.use', resource: 'opencode-pdkit', effect: 'deny' }] }]))],
    });
    assert.match(byName.entry.detail, /: \/src\/opencode-pdkit in the plugins of \/home\/\.config\/opencode\/opencode\.json, and nothing there turns it off — /);

    const allowed = await run({
      '/api/plugin': [answer(listed())],
      '/api/config': [
        answer(
          documents([
            GLOBAL,
            {
              plugins: ['/src/opencode-pdkit'],
              policies: [
                { action: 'plugin.use', resource: '*', effect: 'deny' },
                { action: 'plugin.use', resource: '/src/opencode-pdkit', effect: 'allow' },
              ],
            },
          ]),
        ),
      ],
    });
    assert.doesNotMatch(allowed.entry.detail, /policy/);
  });

  // Open Code reads every document's policies, the earliest document's last.
  test("across documents, the earliest document's policy is the one that holds", async () => {
    const { entry } = await run({
      '/api/plugin': [answer(listed())],
      '/api/config': [
        answer(
          documents(
            [GLOBAL, { plugins: ['/src/opencode-pdkit'], policies: [{ action: 'plugin.use', resource: '/src/opencode-pdkit', effect: 'deny' }] }],
            ['/work/fork/opencode.json', { policies: [{ action: 'plugin.use', resource: '*', effect: 'allow' }] }],
          ),
        ),
      ],
    });

    assert.match(entry.detail, /a plugin\.use policy in \/home\/\.config\/opencode\/opencode\.json denies/);
  });

  test('named nowhere: fail, with the command that adds it', async () => {
    const { entry } = await run({
      '/api/plugin': [answer(listed())],
      '/api/config': [answer(documents([GLOBAL, { plugins: [] }]))],
    });

    assert.equal(
      entry.detail,
      'Open Code does not load opencode-pdkit for /work/fork — no plugin, no gate on writes upstream: no config document ' +
        'it reads names opencode-pdkit. Add it with: opencode plugin add opencode-pdkit',
    );
  });

  test('when the config cannot be read either, the absence is still a failure', async () => {
    const { entry } = await run({ '/api/plugin': [answer(listed())], '/api/config': [{ ok: false, error: 'HTTP 500' }] });

    assert.equal(entry.status, 'fail');
    assert.equal(
      entry.detail,
      'Open Code does not load opencode-pdkit for /work/fork — no plugin, no gate on writes upstream; its config could not be read (HTTP 500)',
    );
  });

  // In a session where the plugin is not running, its word is missing: the
  // server is asked, as from a terminal.
  test('a session without its label asks the server', async () => {
    const { entry, asked } = await run({ '/api/plugin': [answer(listed())], '/api/config': [answer(documents([GLOBAL, { plugins: ['/src/opencode-pdkit', '-opencode-pdkit'] }]))] }, SESSION);

    assert.equal(entry.status, 'fail');
    assert.deepEqual(asked, ['/api/plugin', '/api/config']);
  });

  test('a status it does not know is "cannot tell"', async () => {
    const { entry } = await run({ '/api/plugin': [answer(listed({ ...LOCAL, state: { status: 'loading' } }))] });

    assert.deepEqual(entry, { id: 'plugin', level: 'required', status: 'skip', detail: 'cannot tell: Open Code reports opencode-pdkit loading' });
  });
});

// The minimum is a patch release, 22.13.0, where node:sqlite stops needing a
// flag. Read as a major, as it once was, ">=22.13.0" became 2213 and every
// Node failed; and a 22.12 passed a check that only looked at the 22.
describe('the Node check', () => {
  test('compares the running Node to the patch the package names', async () => {
    const pkg = JSON.parse(await readFile(join(process.cwd(), 'package.json'), 'utf8'));
    assert.equal(pkg.engines.node, '>=22.13.0');
    assert.equal(checkNode(pkg.engines.node).status, 'ok', 'the suite itself runs on a Node the package admits');

    const [major, minor, patch] = process.versions.node.split('.').map(Number);
    assert.equal(checkNode(`>=${major}.${minor}.${patch}`).status, 'ok');
    const above = checkNode(`>=${major}.${minor}.${patch + 1}`);
    assert.equal(above.status, 'fail');
    assert.match(above.detail, new RegExp(`need >= ${major}\\.${minor}\\.${patch + 1}$`));
  });

  test('a range it cannot read is a failure that says so, not a pass', () => {
    const result = checkNode('>=22');
    assert.equal(result.status, 'fail');
    assert.match(result.detail, /engines\.node is ">=22", not ">=X\.Y\.Z"/);
  });
});

// The programs pdkit runs, each run once to see that it is there. On Windows
// pnpm is on PATH as a .cmd when corepack provides it or npm installs it, and
// the doctor finds it as the shell does; git and gh are found by execFile, as
// in the Claude Code version, which starts only an .exe or a .com.
describe('the programs pdkit runs', () => {
  const ENGINES = { node: '>=22.13.0', opencode: '>=2.3.0' };
  // The server's version, so that opencode itself is not run.
  const ENV = { PDKIT_OPENCODE_VERSION: '2.3.0' };

  test('pnpm on PATH is run, and the first line it prints is the detail — on Windows, corepack’s pnpm.CMD', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pdkit-pnpm-'));
    try {
      if (POSIX) {
        await writeFile(join(dir, 'pnpm'), '#!/bin/sh\necho 11.0.0\n', { mode: 0o755 });
      } else {
        await mkdir(join(dir, 'node_modules', 'corepack', 'dist'), { recursive: true });
        await writeFile(join(dir, 'node_modules', 'corepack', 'dist', 'pnpm.js'), 'console.log("11.0.0")\n');
        await writeFile(join(dir, 'pnpm.CMD'), corepackShim('node_modules\\corepack\\dist\\pnpm.js'));
      }
      const checks = await withPath(`${dir}${delimiter}${dirname(process.execPath)}`, () => checkTools(ENGINES, ENV));

      assert.deepEqual(find(checks, 'pnpm'), { id: 'pnpm', level: 'required', status: 'ok', detail: '11.0.0' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('on Windows, a pnpm.cmd none of npm, pnpm and corepack wrote is not run: cannot tell, which is not a failure', { skip: POSIX && 'npm leaves a .cmd on Windows only' }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pdkit-pnpm-'));
    try {
      await writeFile(join(dir, 'pnpm.cmd'), '@echo off\r\necho 11.0.0\r\n');
      const checks = await withPath(dir, () => checkTools(ENGINES, ENV));

      assert.deepEqual(find(checks, 'pnpm'), {
        id: 'pnpm',
        level: 'required',
        status: 'skip',
        detail: `cannot tell: pnpm is ${join(dir, 'pnpm.cmd')}, a batch file npm, pnpm or corepack did not write, and pdkit runs none through cmd.exe`,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('on Windows, gh is found as the Claude Code version found it: a gh.cmd is not', { skip: POSIX && 'npm leaves a .cmd on Windows only' }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pdkit-gh-'));
    try {
      await installScript(dir, { command: 'gh', pkg: 'gh-stand-in', script: "console.log('gh version 2.0.0')" });
      const checks = await withPath(`${dir}${delimiter}${dirname(process.execPath)}`, () => checkTools(ENGINES, ENV));

      assert.deepEqual(find(checks, 'gh'), { id: 'gh', level: 'required', status: 'fail', detail: 'gh: not found' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// D9: Open Code loads a plugin on any host, whatever engines.opencode says
// (F241), so the doctor holds the host to the minimum. The version that counts
// is the server's, which the plugin puts on every shell command; the CLI's can
// be another (F240), and is read only when no plugin said the server's.
describe('the Open Code that runs the plugin', () => {
  const RANGE = '>=2.3.0';
  const SERVER = 'the Open Code server’s, which runs this session';
  const TERMINAL = 'the CLI’s (opencode --version) — the Open Code server that runs the plugin can be another version, which /pd:doctor shows';
  const UNLABELED = 'the CLI’s (opencode --version) — this session’s commands carry no PDKIT_OPENCODE_VERSION, so the server’s is not known (see hooks)';

  /** What a shell of a session whose server runs the plugin carries. */
  const fromServer = (version) => labeled(EVENTS, { PDKIT_OPENCODE_VERSION: version });
  /** `opencode --version` as Open Code 2 prints it, through `probe`'s answer. */
  const printing = (stdout) => async () => ({ ok: true, stdout });
  const notAsked = async () => {
    throw new Error('the doctor ran opencode --version with the server’s version at hand');
  };

  // The versions of the task, each as the verdict it gets and the end of its
  // detail after the source; both sources see the same verdict.
  const VERSIONS = [
    ['2.3.0', 'ok', ''],
    ['2.4.1', 'ok', '; opencode-pdkit is tested on 2.3.0'],
    ['2.10.0', 'ok', '; opencode-pdkit is tested on 2.3.0'],
    [
      '2.2.7',
      'fail',
      '. Below 2.3.0, the minimum, opencode-pdkit runs the gate alone and every /pd: command refuses — update it with: opencode upgrade',
    ],
    ['1.19.5', 'fail', '. Open Code 1 is not supported — move to Open Code 2 with: opencode upgrade --major'],
    ['0.0.0-dev-1297', 'skip', '. Not a release build: it cannot be compared with the minimum, 2.3.0'],
    ['local', 'skip', '. Not a release build: it cannot be compared with the minimum, 2.3.0'],
  ];

  for (const [version, status, verdict] of VERSIONS) {
    test(`${version} from the server is ${status}, said as the server’s`, async () => {
      const entry = await checkOpenCodeVersion(RANGE, { env: fromServer(version), cli: notAsked });

      assert.deepEqual(entry, { id: 'opencode', level: 'required', status, detail: `${version}, ${SERVER}${verdict}` });
    });

    // Open Code 2 prints `opencode v<version>`, a local build `opencode vlocal`;
    // Open Code 1 prints the version bare (research/T7.15-raw).
    const printed = version.startsWith('1.') ? `${version}\n` : `opencode v${version}\n`;
    test(`${version} from opencode --version (${JSON.stringify(printed.trim())}) is ${status}, said as the CLI’s`, async () => {
      const entry = await checkOpenCodeVersion(RANGE, { env: {}, cli: printing(printed) });

      assert.deepEqual(entry, { id: 'opencode', level: 'required', status, detail: `${version}, ${TERMINAL}${verdict}` });
    });
  }

  // T7.6: in a session whose server is below the minimum the plugin sets
  // nothing, and hooks already fails for it. The CLI's version names the cause.
  test('a session whose commands carry no version: the CLI’s, and why it is the CLI’s', async () => {
    const below = await checkOpenCodeVersion(RANGE, { env: SESSION, cli: printing('opencode v2.2.7\n') });
    assert.equal(below.status, 'fail');
    assert.equal(below.detail, `2.2.7, ${UNLABELED}${VERSIONS[3][2]}`);

    const fine = await checkOpenCodeVersion(RANGE, { env: SESSION, cli: printing('opencode v2.3.0\n') });
    assert.deepEqual(fine, { id: 'opencode', level: 'required', status: 'ok', detail: `2.3.0, ${UNLABELED}` });
  });

  test('an empty variable says no version: the CLI is asked', async () => {
    const entry = await checkOpenCodeVersion(RANGE, { env: { PDKIT_OPENCODE_VERSION: '' }, cli: printing('opencode v2.3.0\n') });

    assert.equal(entry.detail, `2.3.0, ${TERMINAL}`);
  });

  test('no opencode fails, with the version it needs', async () => {
    const entry = await checkOpenCodeVersion(RANGE, { env: {}, cli: async () => ({ ok: false, stdout: '', error: 'not found' }) });

    assert.deepEqual(entry, { id: 'opencode', level: 'required', status: 'fail', detail: 'opencode: not found; need Open Code >= 2.3.0' });
  });

  // The real `opencode --version`, started with the doctor's environment.
  test('no opencode on the PATH of the environment it is given: not found', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'pdkit-no-opencode-'));
    try {
      const entry = await checkOpenCodeVersion(RANGE, { env: onPath(empty) });

      assert.equal(entry.status, 'fail');
      assert.equal(entry.detail, 'opencode: not found; need Open Code >= 2.3.0');
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  // On Windows the stand-in is what `npm install -g` leaves on PATH: an
  // opencode.cmd that runs node with the package's script. The .cmd needs
  // node, so its directory is on PATH after the stand-in's.
  test('runs the opencode of that PATH, and reads what it prints', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pdkit-opencode-'));
    const env = onPath(POSIX ? dir : `${dir}${delimiter}${dirname(process.execPath)}`);
    const stand = POSIX
      ? async (body) => writeFile(join(dir, 'opencode'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
      : async (body) => installScript(dir, { command: 'opencode', pkg: 'opencode-stand-in', script: body });
    const [version, old, broken] = POSIX
      ? ['[ "$1" = --version ] && echo "opencode v2.4.1"', 'echo 1.19.5', 'echo "cannot start" >&2; exit 3']
      : ["if (process.argv[2] === '--version') console.log('opencode v2.4.1')", "console.log('1.19.5')", "console.error('cannot start'); process.exit(3)"];
    try {
      await stand(version);
      assert.equal((await checkOpenCodeVersion(RANGE, { env })).detail, `2.4.1, ${TERMINAL}; opencode-pdkit is tested on 2.3.0`);

      await stand(old);
      assert.equal((await checkOpenCodeVersion(RANGE, { env })).detail, `1.19.5, ${TERMINAL}${VERSIONS[4][2]}`);

      await stand(broken);
      const failed = await checkOpenCodeVersion(RANGE, { env });
      assert.equal(failed.status, 'fail');
      assert.match(failed.detail, /^opencode --version: Command failed: opencode --version/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // Open Code's own package: its command is bin/opencode.exe, and the .cmd npm
  // leaves runs that. The stand-in program is this node, so what it prints for
  // --version is node's, which names no Open Code version.
  test('on Windows, the opencode.cmd npm leaves for Open Code’s opencode.exe is that program', { skip: POSIX && 'npm leaves a .cmd on Windows only' }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pdkit-opencode-'));
    try {
      await installProgram(dir, { command: 'opencode', pkg: join('@opencode', 'cli'), program: process.execPath });

      assert.deepEqual(await checkOpenCodeVersion(RANGE, { env: onPath(dir) }), {
        id: 'opencode',
        level: 'required',
        status: 'skip',
        detail: `cannot tell: opencode --version printed "${process.version}", not a version`,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The shell runs the first opencode PATH has, whatever its form: PATH in
  // order, and in each directory the extensions of PATHEXT in theirs.
  test('on Windows, the first directory of PATH that has an opencode is the one it runs, .cmd or .exe', { skip: POSIX && 'npm leaves a .cmd on Windows only' }, async () => {
    const first = await mkdtemp(join(tmpdir(), 'pdkit-opencode-'));
    const second = await mkdtemp(join(tmpdir(), 'pdkit-opencode-'));
    try {
      await installScript(first, { command: 'opencode', pkg: 'opencode-stand-in', script: "console.log('opencode v2.4.1')" });
      await placeProgram(join(second, 'opencode.exe'), process.execPath);
      const env = onPath([first, second, dirname(process.execPath)].join(delimiter));

      assert.equal((await checkOpenCodeVersion(RANGE, { env })).detail, `2.4.1, ${TERMINAL}; opencode-pdkit is tested on 2.3.0`);
    } finally {
      await rm(first, { recursive: true, force: true });
      await rm(second, { recursive: true, force: true });
    }
  });

  test('an opencode on PATH as a batch file it does not run: cannot tell, with the file, not a failure', async () => {
    const error = 'opencode is C:\\tools\\opencode.cmd, a batch file npm, pnpm or corepack did not write, and pdkit runs none through cmd.exe';
    const entry = await checkOpenCodeVersion(RANGE, { env: {}, cli: async () => ({ ok: false, stdout: '', error, unread: true }) });

    assert.deepEqual(entry, { id: 'opencode', level: 'required', status: 'skip', detail: `cannot tell: ${error}` });
  });

  test('output that names no version: cannot tell, with what it printed', async () => {
    const entry = await checkOpenCodeVersion(RANGE, { env: {}, cli: printing('Error: no such flag\nmore\n') });

    assert.deepEqual(entry, {
      id: 'opencode',
      level: 'required',
      status: 'skip',
      detail: 'cannot tell: opencode --version printed "Error: no such flag", not a version',
    });
  });

  test('a version it cannot read: cannot tell, not a pass', async () => {
    const entry = await checkOpenCodeVersion(RANGE, { env: fromServer('2.3'), cli: notAsked });

    assert.deepEqual(entry, { id: 'opencode', level: 'required', status: 'skip', detail: `cannot tell: 2.3, ${SERVER} — not a version it can read` });
  });

  test('a range it cannot read fails, as `node` does, and asks nothing', async () => {
    const entry = await checkOpenCodeVersion('^2.3.0', { env: {}, cli: notAsked });

    assert.deepEqual(entry, { id: 'opencode', level: 'required', status: 'fail', detail: 'package.json engines.opencode is "^2.3.0", not ">=X.Y.Z"' });
  });

  // The variable the plugin writes, read back by the check that reads it.
  test('reads what the plugin writes', async () => {
    const { prepare } = await import('../opencode/environment.js');
    const env = prepare({ ...SESSION, PATH: '/usr/bin' }, { bin: '/plugin/bin', version: '2.4.1', hooks: EVENTS, node: 'v24.22.1' });

    assert.equal((await checkOpenCodeVersion(RANGE, { env, cli: notAsked })).detail, `2.4.1, ${SERVER}; opencode-pdkit is tested on 2.3.0`);
  });

  test('the doctor prints it after node, against the package’s engines.opencode', async () => {
    const report = await diagnose({ pluginRoot: process.cwd(), askServer: offline, env: fromServer('2.3.0') });
    const ids = report.checks.map((entry) => entry.id);

    assert.equal(ids.indexOf('opencode'), ids.indexOf('node') + 1);
    assert.deepEqual(find(report.checks, 'opencode'), { id: 'opencode', level: 'required', status: 'ok', detail: `2.3.0, ${SERVER}` });
  });
});

describe('the worktree checks', () => {
  let repo;
  let home;
  let scratch;
  let trees;

  // The root sits outside the repository, inside a directory of this run's
  // own: a fixed `$TMPDIR/doctor-trees` was shared by every run on the
  // machine, and two at once removed it from under each other.
  before(async () => {
    repo = await initRepo('pdkit-doctor-worktree-');
    home = await mkdtemp(join(tmpdir(), 'pdkit-doctor-worktree-home-'));
    scratch = await mkdtemp(join(tmpdir(), 'pdkit-doctor-worktree-root-'));
    trees = join(scratch, 'doctor-trees');

    await writeFile(join(repo, 'file.txt'), 'x\n');
    await writeFile(join(repo, '.pdkit.yaml'), `worktrees:\n  root: ${trees}\n`);
    await commitAll(repo, 'chore: seed');
  });

  after(async () => {
    await cleanup(repo, home, scratch);
  });

  test('a root that does not exist yet is fine, and is not created by asking', async () => {
    const report = await diagnose({ cwd: repo, home, pluginRoot: process.cwd(), askServer: offline });
    const root = find(report.checks, 'worktrees:root');

    assert.equal(root.status, 'ok');
    assert.match(root.detail, /not there yet/);
    await assert.rejects(access(trees), 'diagnosing must not create what it is diagnosing');
  });

  test('a tree git lists but disk does not have is a warning with the fix in it', async () => {
    await create({ repoRoot: repo, name: 'ghost', config: { worktrees: { root: trees }, repo: { base_branch: 'main' } }, home });
    await rm(join(trees, 'ghost'), { recursive: true, force: true });

    const report = await diagnose({ cwd: repo, home, pluginRoot: process.cwd(), askServer: offline });
    const registered = find(report.checks, 'worktrees:registered');

    assert.equal(registered.status, 'warn');
    assert.match(registered.detail, /git worktree prune/);
  });
});

// Two checks that exist because of what a real run found. The first is the
// drift `pdkit knowledge check` uncovered on this machine: an array copied by
// `pdkit init` at stage 0 was still pinning the stage-0 value, so a decision
// taken two stages later had never taken effect here — and nothing could have
// noticed, because the merged value was a perfectly valid list.
describe('the validation and config-drift checks', () => {
  let repo;
  let home;

  before(async () => {
    repo = await initRepo('pdkit-doctor-validate-');
    home = await mkdtemp(join(tmpdir(), 'pdkit-doctor-validate-home-'));

    await writeFile(join(repo, 'file.txt'), 'x\n');
    await commitAll(repo, 'chore: seed');
  });

  after(async () => {
    await cleanup(repo, home);
  });

  test('a list that has fallen behind the shipped default is named, with the missing entries', async () => {
    await writeFile(join(home, 'config.yaml'), 'slicing:\n  layer_order: [extension-api, main, tests]\n');

    const report = await diagnose({ cwd: repo, home, pluginRoot: process.cwd(), askServer: offline });
    const arrays = find(report.checks, 'config:arrays');

    assert.equal(arrays.status, 'warn');
    assert.match(arrays.detail, /slicing\.layer_order is missing/);
    assert.match(arrays.detail, /Arrays replace rather than merge/);
  });

  test('a config that pins nothing is not warned about', async () => {
    await writeFile(join(home, 'config.yaml'), 'repo:\n  base_branch: main\n');

    const report = await diagnose({ cwd: repo, home, pluginRoot: process.cwd(), askServer: offline });

    assert.equal(find(report.checks, 'config:arrays').status, 'ok');
  });

  test('nothing to drive is reported as its own problem, not as a missing Playwright', async () => {
    const report = await diagnose({ cwd: repo, home, pluginRoot: process.cwd(), askServer: offline });
    const app = find(report.checks, 'validate:app');

    assert.equal(app.status, 'warn');
    assert.match(app.detail, /nothing to drive|no packaged binary/);
    assert.equal(app.level, 'optional', 'an unbuilt tree does not stop the rest of the plugin working');
  });

  // The execute bit is POSIX. On Windows `access` succeeds for any file that
  // exists whatever mode is asked for, so there is no such thing there as a
  // file that is present and not executable — and asserting one would be
  // asserting against the platform rather than against the check.
  test(
    'a configured binary that is not executable is a warning that names the source',
    { skip: platform() === 'win32' ? 'no execute bit on Windows' : false },
    async () => {
      await writeFile(join(home, 'config.yaml'), `validation:\n  app:\n    binary: ${join(repo, 'not-executable')}\n`);
      await writeFile(join(repo, 'not-executable'), 'x\n');

      const report = await diagnose({ cwd: repo, home, pluginRoot: process.cwd(), askServer: offline });
      const app = find(report.checks, 'validate:app');

      assert.equal(app.status, 'warn');
      assert.match(app.detail, /validation\.app\.binary points at/);
    },
  );

  // The half of the same check that every platform can answer, and the one a
  // misconfigured path actually hits.
  test('a configured binary that is not there is a warning that names the source', async () => {
    // An .exe on Windows, or the refusal is about the extension rather than the absence.
    const absent = join(repo, process.platform === 'win32' ? 'absent-binary.exe' : 'absent-binary');
    await writeFile(join(home, 'config.yaml'), `validation:\n  app:\n    binary: ${absent}\n`);

    const report = await diagnose({ cwd: repo, home, pluginRoot: process.cwd(), askServer: offline });
    const app = find(report.checks, 'validate:app');

    assert.equal(app.status, 'warn');
    assert.match(app.detail, /validation\.app\.binary points at/);
  });
});

// `pdkit init` copies the shipped config whole, so a key retired afterwards
// survives in personal configs looking like a setting somebody chose.
describe('retired config keys', () => {
  // A release, all three parts of it. `gates.require_states` once said
  // "deleted in 0.6", a revision of the design document numbered before the
  // first release, which release 0.6.0 later made read as itself.
  test('every entry names the version and says what to do', () => {
    assert.ok(RETIRED_KEYS.length >= 1);
    for (const entry of RETIRED_KEYS) {
      assert.match(entry.key, /^[\w.]+$/);
      assert.match(entry.why, /no longer read \(deleted (?:in|before) \d+\.\d+\.\d+\)/, `${entry.key} does not say when`);
    }
  });

  test('a config carrying one is warned about, by name', async () => {
    const home = await mkdtemp(join(tmpdir(), 'pdkit-doctor-retired-'));

    try {
      await writeFile(join(home, 'config.yaml'), 'gates:\n  require_states:\n    - preflight-green\n');
      const report = await diagnose({ home, pluginRoot: process.cwd(), askServer: offline });
      const gates = find(report.checks, 'config:gates');

      assert.equal(gates.status, 'warn');
      assert.match(gates.detail, /gates\.require_states is no longer read/);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  // The shipped defaults must not themselves carry a key the plugin retired,
  // which is the mistake that would make this check warn for everybody at once.
  test('the shipped defaults carry none of them', async () => {
    const clean = await mkdtemp(join(tmpdir(), 'pdkit-doctor-clean-'));

    try {
      const report = await diagnose({ home: clean, pluginRoot: process.cwd(), askServer: offline });
      assert.equal(find(report.checks, 'config:gates').status, 'ok');
    } finally {
      await rm(clean, { recursive: true, force: true });
    }
  });
});

// Section 8.2 claimed this check verified the endpoint. Until 2026-08-02, in
// the Claude Code version, it verified the name: a Playwright server started
// without `--cdp-endpoint` launches a browser of its own, never sees the
// application pdkit started, and reported `connected` exactly like one wired
// correctly. The command line comes from the config documents Open Code read
// (lib/opencode-api.js mcpServers, test/opencode-api.test.js); this is what
// doctor makes of it.
describe('the Playwright wiring', () => {
  test('a server aimed at the configured port is the only green case', () => {
    assert.equal(playwrightCdp('npx @playwright/mcp@latest --cdp-endpoint http://127.0.0.1:9222', 9222).ok, true);
    assert.match(playwrightCdp('npx @playwright/mcp@latest --cdp-endpoint http://127.0.0.1:9222', 9222).detail, /attaches to/);
  });

  // The failure that started this: connected, healthy, and looking at a browser
  // of its own.
  test('no --cdp-endpoint is a warning that names the command to run', () => {
    const result = playwrightCdp('npx @playwright/mcp@latest', 9222);

    assert.equal(result.ok, false);
    assert.match(result.detail, /browser of its own/);
    assert.ok(
      result.detail.includes('Re-add it as: opencode mcp add playwright --global -- npx @playwright/mcp@latest --cdp-endpoint http://127.0.0.1:9222'),
      result.detail,
    );
  });

  test('the right flag on the wrong port is caught too, with both numbers', () => {
    const result = playwrightCdp('npx @playwright/mcp@latest --cdp-endpoint http://127.0.0.1:9333', 9222);

    assert.equal(result.ok, false);
    assert.match(result.detail, /9333/);
    assert.match(result.detail, /9222/);
  });

  test('the flag is read in both spellings', () => {
    assert.equal(playwrightCdp('mcp --cdp-endpoint=http://127.0.0.1:9222', 9222).ok, true);
  });
});

// What doctor says about the MCP servers, from three answers of the Open Code
// server about the fork's directory: the config documents (on, off, and the
// command line), the servers' status, and the rules each agent ends up with.
// The answers are written out here in the shapes Open Code 2.3.0 gives them.
describe('the MCP servers Open Code reports', () => {
  const PORT = 9222;
  const CONFIG = { mcp: { playwright: 'auto', context7: 'off', basic_memory: 'off', github: 'off' }, validation: { app: { debug_port: PORT } } };
  const WIRED = ['npx', '@playwright/mcp@latest', '--cdp-endpoint', `http://127.0.0.1:${PORT}`];
  const FIX = `opencode mcp add playwright --global -- npx @playwright/mcp@latest --cdp-endpoint http://127.0.0.1:${PORT}`;
  // DV27: without the server's tools the application is still launched, and
  // PASS rests on what is attached, never on the server. Claude Code's version
  // said validation "produces a checklist instead of a run and never sets PASS".
  const LAUNCHED_ANYWAY =
    '/pd:validate still launches the application, building it first when the tree is stale, and a step pd-validator ' +
    'cannot back with an artefact stays unverified, as a checklist for a human; PASS needs an artefact either way';
  const NO_TOOLS = `pd-validator gets no browser tools; ${LAUNCHED_ANYWAY}`;

  const answer = (data) => ({ ok: true, data });
  /** GET /api/config: a bare list, documents and directories, in the order the server read them. */
  const documents = (...servers) => [
    ...servers.map((entry, index) => ({ type: 'document', path: `/config/${index}/opencode.json`, info: entry === null ? {} : { mcp: { servers: entry } } })),
    { type: 'directory', path: '/config/0', info: {} },
  ];
  /** GET /api/mcp. */
  const statuses = (entries) => ({ location: { directory: '/fork' }, data: Object.entries(entries).map(([name, status]) => ({ name, status })) });
  /** GET /api/agent. */
  const agents = (validator) => ({
    location: { directory: '/fork' },
    data: [
      { id: 'build', permissions: [{ action: '*', resource: '*', effect: 'allow' }] },
      ...(validator === undefined ? [] : [{ id: 'pd-validator', permissions: validator }]),
    ],
  });

  /** What the plugin gives pd-validator, from its agent file, as the registrar builds it. */
  let validatorRules;
  /** Rules Open Code adds after the plugin's to every agent of this version. */
  const BUILT_IN_TAIL = [
    { action: 'browser', resource: '*', effect: 'deny' },
    { action: 'skill', resource: 'browser', effect: 'deny' },
  ];

  before(async () => {
    const { readAgents } = await import('../opencode/agents.js');
    const { permissionsFor } = await import('../lib/opencode-permissions.js');
    const validator = (await readAgents(process.cwd())).agents.find((agent) => agent.id === 'pd-validator');
    validatorRules = [...permissionsFor(validator.tools, ['/plugin', '/pdkit-home']).rules, ...BUILT_IN_TAIL];
  });

  const run = (answers, config = CONFIG, wait = 5000) => {
    const server = serverWith(answers);
    return checkMcp(config, { directory: '/fork', ask: server.ask, wait, ...clock() }).then((checks) => ({ checks, asked: server.asked }));
  };

  test('nothing expected, nothing asked', async () => {
    const { checks, asked } = await run({}, { mcp: { playwright: 'off', context7: 'off' } });

    assert.deepEqual(checks, [{ id: 'mcp', level: 'optional', status: 'skip', detail: 'no servers expected by config' }]);
    assert.deepEqual(asked, []);
  });

  test('a server that cannot be asked is "cannot tell", in its own words', async () => {
    const { checks } = await run({ '/api/config': [{ ok: false, error: 'opencode: not found' }] });

    assert.deepEqual(checks, [{ id: 'mcp', level: 'optional', status: 'skip', detail: 'cannot tell: opencode: not found' }]);
  });

  test('not configured names what degrades and the command, --global and why', async () => {
    const { checks, asked } = await run({ '/api/config': [answer(documents(null))] });
    const line = find(checks, 'mcp:playwright');

    assert.equal(line.status, 'skip');
    assert.ok(line.detail.startsWith(`not configured — ${NO_TOOLS}. Add it with: ${FIX} (--global,`), line.detail);
    assert.match(line.detail, /no worktree would see it/);
    // Nothing configured, so no status to wait for.
    assert.deepEqual(asked, ['/api/config']);
  });

  test('`on` makes the same absence a warning', async () => {
    const { checks } = await run({ '/api/config': [answer(documents(null))] }, { ...CONFIG, mcp: { playwright: 'on' } });

    assert.equal(find(checks, 'mcp:playwright').status, 'warn');
  });

  test('disabled in the last document that names it is not configured; enabled there is', async () => {
    const off = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }, { playwright: { type: 'local', command: WIRED, disabled: true } }))],
    });
    assert.match(find(off.checks, 'mcp:playwright').detail, /^not configured/);
    assert.deepEqual(off.asked, ['/api/config']);

    const on = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: ['true'], disabled: true } }, { playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({ playwright: { status: 'connected' } }))],
      '/api/agent': [answer(agents(validatorRules))],
    });
    assert.equal(find(on.checks, 'mcp:playwright').status, 'ok');
  });

  test('connected, aimed at the port, and pd-validator offered its tools: ok', async () => {
    const { checks } = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({ playwright: { status: 'connected' } }))],
      '/api/agent': [answer(agents(validatorRules))],
    });

    assert.deepEqual(find(checks, 'mcp:playwright'), {
      id: 'mcp:playwright',
      level: 'optional',
      status: 'ok',
      detail: `attaches to http://127.0.0.1:${PORT}; pd-validator is offered all 6 of its tools`,
    });
  });

  // F157, F197: the server answers about a directory it is still loading with
  // what it has so far — no servers, the built-in agents only.
  test('an empty list and a missing agent are asked again, not reported', async () => {
    const { checks, asked } = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({})), answer(statuses({ playwright: { status: 'pending' } })), answer(statuses({ playwright: { status: 'connected' } }))],
      '/api/agent': [answer(agents(undefined)), answer(agents(validatorRules))],
    });

    assert.equal(find(checks, 'mcp:playwright').status, 'ok');
    assert.deepEqual(asked, ['/api/config', '/api/mcp', '/api/mcp', '/api/mcp', '/api/agent', '/api/agent']);
  });

  test('still pending when the time is up is "cannot tell", not down', async () => {
    const { checks } = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({ playwright: { status: 'pending' } }))],
    });
    const line = find(checks, 'mcp:playwright');

    assert.equal(line.status, 'skip');
    assert.match(line.detail, /^cannot tell: configured, and still starting after 5 s — run pdkit doctor again$/);
  });

  test('configured but never listed is "cannot tell" too', async () => {
    const { checks } = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({}))],
    });

    assert.match(find(checks, 'mcp:playwright').detail, /^cannot tell: configured, but Open Code did not list it within 5 s/);
  });

  // DV18: Claude Code's version dropped the status `claude mcp list` printed,
  // and reported a server that failed to start as attached.
  test('failed is a warning that carries the server’s error and what degrades', async () => {
    const { checks, asked } = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({ playwright: { status: 'failed', error: 'NotFound: ChildProcess.spawn (npx)' } }))],
    });

    assert.deepEqual(find(checks, 'mcp:playwright'), {
      id: 'mcp:playwright',
      level: 'optional',
      status: 'warn',
      detail: `configured, but Open Code reports it failed: NotFound: ChildProcess.spawn (npx) — ${NO_TOOLS}`,
    });
    assert.equal(asked.includes('/api/agent'), false, 'a server that is down has no tools to check');
  });

  test('needs_auth is a warning as well', async () => {
    const { checks } = await run(
      {
        '/api/config': [answer(documents({ context7: { type: 'remote', url: 'https://mcp.example.invalid/mcp' } }))],
        '/api/mcp': [answer(statuses({ context7: { status: 'needs_auth', error: 'authorization required' } }))],
      },
      { mcp: { playwright: 'off', context7: 'on' } },
    );

    assert.equal(find(checks, 'mcp:context7').status, 'warn');
    assert.match(find(checks, 'mcp:context7').detail, /^configured, but Open Code reports it needs_auth: authorization required — library documentation/);
  });

  test('connected without --cdp-endpoint, or to another port, is the wiring warning', async () => {
    for (const [command, pattern] of [
      [['npx', '@playwright/mcp@latest'], /browser of its own/],
      [['npx', '@playwright/mcp@latest', '--cdp-endpoint', 'http://127.0.0.1:9333'], /9333.*9222/],
    ]) {
      const { checks } = await run({
        '/api/config': [answer(documents({ playwright: { type: 'local', command } }))],
        '/api/mcp': [answer(statuses({ playwright: { status: 'connected' } }))],
      });
      assert.equal(find(checks, 'mcp:playwright').status, 'warn');
      assert.match(find(checks, 'mcp:playwright').detail, pattern);
    }
  });

  // F153: a top-level `permissions` in the person's config is appended to
  // every agent's rules, the plugin's included, after the plugin's own.
  // The rule and the document it is in are the permissions line's, which
  // names them for every agent (the rules the agents end up with, below):
  // this one says what it does to validation, and where to look.
  test('a later rule that takes pd-validator’s tools away is a warning that names them and points at the permissions line', async () => {
    const deny = { action: 'playwright_*', resource: '*', effect: 'deny' };
    const rules = [...validatorRules.slice(0, -BUILT_IN_TAIL.length), deny, ...BUILT_IN_TAIL];
    const { checks } = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({ playwright: { status: 'connected' } }))],
      '/api/agent': [answer(agents(rules))],
    });
    const line = find(checks, 'mcp:playwright');

    assert.equal(line.status, 'warn');
    assert.match(line.detail, /^attaches to http:\/\/127\.0\.0\.1:9222, but pd-validator is not offered 6 of its 6 tools \(playwright_browser_navigate, /);
    assert.ok(line.detail.endsWith(`); ${LAUNCHED_ANYWAY} — the permissions line names the rule that takes them, and where it is`), line.detail);
    assert.equal(line.detail.includes('playwright_* * deny'), false, line.detail);
  });

  test('one tool taken is named alone, and the line does not say the validator has none', async () => {
    const deny = { action: 'playwright_browser_take_screenshot', resource: '*', effect: 'deny' };
    const rules = [...validatorRules.slice(0, -BUILT_IN_TAIL.length), deny, ...BUILT_IN_TAIL];
    const { checks } = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({ playwright: { status: 'connected' } }))],
      '/api/agent': [answer(agents(rules))],
    });
    const line = find(checks, 'mcp:playwright');

    assert.equal(line.status, 'warn');
    assert.ok(
      line.detail.startsWith(`attaches to http://127.0.0.1:${PORT}, but pd-validator is not offered 1 of its 6 tools (playwright_browser_take_screenshot); ${LAUNCHED_ANYWAY} — `),
      line.detail,
    );
    assert.equal(line.detail.includes('no browser tools'), false, line.detail);
  });

  test('allowed again under agents.pd-validator.permissions, after the rule, they are offered', async () => {
    const deny = { action: 'playwright_*', resource: '*', effect: 'deny' };
    const again = validatorRules.filter((rule) => rule.action.startsWith('playwright_'));
    const { checks } = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({ playwright: { status: 'connected' } }))],
      '/api/agent': [answer(agents([...validatorRules, deny, ...again]))],
    });

    assert.equal(find(checks, 'mcp:playwright').status, 'ok');
  });

  test('pd-validator not registered here: ok on the wiring, and the line says the rest was not checked', async () => {
    const { checks } = await run(
      {
        '/api/config': [answer(documents({ playwright: { type: 'local', command: WIRED } }))],
        '/api/mcp': [answer(statuses({ playwright: { status: 'connected' } }))],
        '/api/agent': [answer(agents(undefined))],
      },
      CONFIG,
      0,
    );

    assert.deepEqual(find(checks, 'mcp:playwright'), {
      id: 'mcp:playwright',
      level: 'optional',
      status: 'ok',
      detail: `attaches to http://127.0.0.1:${PORT}; whether pd-validator can use it was not checked: pd-validator is not registered in this directory`,
    });
  });

  // Open Code names a server's tools after the server, case and all: the
  // validator's rules name `playwright_…`, which a server called `Playwright`
  // does not offer.
  test('a server under another case is found, and pd-validator shown to have none of its tools', async () => {
    const { checks } = await run({
      '/api/config': [answer(documents({ Playwright: { type: 'local', command: WIRED } }))],
      '/api/mcp': [answer(statuses({ Playwright: { status: 'connected' } }))],
      '/api/agent': [answer(agents(validatorRules))],
    });

    assert.equal(find(checks, 'mcp:playwright').status, 'warn');
    assert.ok(find(checks, 'mcp:playwright').detail.endsWith(`, but pd-validator's rules allow none of its tools (Playwright_*); ${LAUNCHED_ANYWAY}`), find(checks, 'mcp:playwright').detail);
  });

  test('another server is ok once connected, under either spelling of its name', async () => {
    const { checks } = await run(
      {
        '/api/config': [answer(documents({ 'basic-memory': { type: 'local', command: ['basic-memory', 'mcp'] } }))],
        '/api/mcp': [answer(statuses({ 'basic-memory': { status: 'connected' } }))],
      },
      { mcp: { playwright: 'off', basic_memory: 'on' } },
    );

    assert.deepEqual(find(checks, 'mcp:basic_memory'), { id: 'mcp:basic_memory', level: 'optional', status: 'ok', detail: 'connected' });
  });

  test('a server’s environment is never printed', async () => {
    const { checks } = await run({
      '/api/config': [answer(documents({ playwright: { type: 'local', command: ['npx', '@playwright/mcp@latest'], environment: { TOKEN: 'do-not-print-me' } } }))],
      '/api/mcp': [answer(statuses({ playwright: { status: 'connected' } }))],
    });

    assert.doesNotMatch(JSON.stringify(checks), /do-not-print-me|TOKEN/);
  });
});

// Claude Code's version checked the model `pdkit init` wrote into the fork's
// .claude/settings.local.json against the skills' frontmatter. Nothing writes
// one now — a /pd: command that has a model switches the session to it — so
// there is no copy to fall behind, and the file Claude Code's version left
// there is that version's business.
// The model each agent and command runs on (D5), from what Open Code reports
// about the directory. The answers are written in the shapes Open Code 2.3.0
// gives (F228, F315, F316); the plugin's agents get their models from the real
// registrar, with the options the test gives it, so that what the doctor says
// the plugin chose is what the plugin chooses.
describe('the models the agents and commands run on', () => {
  const DIR = '/fork';
  const GLOBAL = '/home/.config/opencode/opencode.json';
  const PROJECT = '/fork/opencode.json';
  const KEY = 'sk-not-a-key';
  const answer = (data) => ({ ok: true, data });

  let agents;
  let skills;
  let registrar;
  before(async () => {
    registrar = { ...(await import('../opencode/agents.js')), ...(await import('../opencode/commands.js')) };
    agents = (await registrar.readAgents(process.cwd())).agents;
    skills = (await registrar.readSkills(process.cwd())).skills;
  });

  /** GET /api/config: the global document with the plugin's entry, Open Code's `agents`, and a project document if given. */
  const documents = ({ models, config, project } = {}) => [
    {
      type: 'document',
      path: GLOBAL,
      info: {
        model: 'mock/alpha',
        providers: { mock: { settings: { apiKey: KEY } } },
        plugins: [models === undefined ? '/src/opencode-pdkit' : { package: '/src/opencode-pdkit', options: { models } }],
        ...(config ? { agents: config } : {}),
      },
    },
    { type: 'directory', path: '/home/.config/opencode', info: {} },
    ...(project ? [{ type: 'document', path: PROJECT, info: project }] : []),
  ];
  /** GET /api/agent: one of Open Code's own, then the plugin's, on the models the registrar gives them; `over` as Open Code's config puts its own over them. */
  const registered = (models = {}, over = {}, without = []) => {
    const chosen = registrar.agentModels(agents, models).models;
    return {
      location: { directory: DIR },
      data: [
        { id: 'build', permissions: [] },
        ...agents
          .filter((agent) => !without.includes(agent.id))
          .map((agent) => {
            const ref = over[agent.id] ?? chosen.get(agent.id);
            return { id: agent.id, permissions: [], ...(ref ? { model: { id: ref.id, providerID: ref.providerID, ...(ref.variant ? { variant: ref.variant } : {}) } } : {}) };
          }),
      ],
    };
  };
  const entry = (providerID, id, variants) => ({ id, modelID: id, providerID, enabled: true, status: 'active', variants: variants.map((variant) => ({ id: variant })), settings: { apiKey: KEY } });
  /** The models the defaults name, of the three providers they span, each with the variants it has. */
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  const SHIPPED = [
    entry('claude-agent', 'opus', EFFORTS),
    entry('claude-agent', 'sonnet', EFFORTS),
    entry('openai', 'gpt-6-astra', EFFORTS),
    entry('openai', 'gpt-6.1-sol', EFFORTS),
    entry('openai', 'gpt-6.1-terra', ['none', ...EFFORTS]),
    entry('deepseek', 'deepseek-flash', ['none', 'low', 'high', 'max']),
  ];
  const MOCK = ['alpha', 'beta'].map((id) => entry('mock', id, ['low', 'high']));
  /** GET /api/model. */
  const catalog = (...entries) => ({ location: { directory: DIR }, data: entries.flat() });

  const run = async (answers, more = {}) => {
    const server = serverWith(answers);
    const result = await checkModels({ pluginRoot: process.cwd(), id: 'opencode-pdkit', directory: DIR, ask: server.ask, ...clock(), ...more });
    return { result, asked: server.asked };
  };
  const answers = ({ models, config, project, ran = registered(models ?? {}), listed = catalog(SHIPPED, MOCK) } = {}) => ({
    '/api/config': [answer(documents({ models, config, project }))],
    '/api/agent': [answer(ran)],
    '/api/model': [answer(listed)],
  });
  const row = (result, id) => result.table.find((entry) => entry.id === id);
  const SESSION_ONLY = "pd:package-map, pd:upstream-rules, pd:worktree-kit set no model and run on the session's";

  test('the defaults, each in the catalog: every agent and every command with a model, from its frontmatter', async () => {
    const { result, asked } = await run(answers());

    assert.equal(result.status, 'ok');
    assert.equal(result.level, 'optional');
    assert.equal(result.detail, `33 agents and commands: 33 by their frontmatter; every model is in Open Code's catalog for ${DIR}; ${SESSION_ONLY}`);
    assert.deepEqual(asked, ['/api/config', '/api/agent', '/api/model']);
    assert.deepEqual(
      result.table.map((entry) => entry.id),
      [...agents.map((agent) => agent.id), ...skills.filter((skill) => skill.model !== null).map((skill) => `pd:${skill.name}`)],
    );
    assert.equal(result.table.filter((entry) => entry.id.startsWith('pd-')).length, 11);
    assert.equal(result.table.filter((entry) => entry.id.startsWith('pd:')).length, 22);
    for (const entry of result.table) assert.deepEqual([entry.source, entry.catalog], ['frontmatter', 'in the catalog'], entry.id);
    // What the registrars give each, the doctor names.
    const commands = registrar.commandModels(skills, {}).models;
    for (const agent of agents) assert.equal(row(result, agent.id).model, modelText(registrar.agentModels(agents, {}).models.get(agent.id)));
    for (const [name, chosen] of commands) assert.equal(row(result, name).model, chosen.text);
  });

  test('a provider Open Code has not here: every model of it is out of the catalog, and the line says what that breaks', async () => {
    const { result } = await run(answers({ listed: catalog(MOCK) }));

    assert.equal(result.status, 'warn');
    assert.match(result.detail, /; 33 not in Open Code's catalog for \/fork, as the table says — an agent on such a model fails when it is called, a command refuses to run;/);
    assert.equal(row(result, 'pd-implementer').catalog, 'there is no model claude-agent/sonnet for this directory');
    assert.equal(row(result, 'pd:plan').catalog, 'there is no model openai/gpt-6-astra for this directory');
    assert.equal(row(result, 'pd:doctor').catalog, 'there is no model deepseek/deepseek-flash for this directory');
  });

  test('a variant the model lacks, in the map: the row names the variants there are', async () => {
    const models = { 'pd-scout': 'mock/alpha#ultra', 'pd:plan': 'mock/beta#max' };
    const { result } = await run(answers({ models }));

    assert.equal(result.status, 'warn');
    assert.deepEqual(row(result, 'pd-scout'), { id: 'pd-scout', model: 'mock/alpha#ultra', source: 'options.models', catalog: 'mock/alpha has no variant ultra, only low, high' });
    assert.deepEqual(row(result, 'pd:plan'), { id: 'pd:plan', model: 'mock/beta#max', source: 'options.models', catalog: 'mock/beta has no variant max, only low, high' });
    assert.match(result.detail, new RegExp(`^33 agents and commands: 31 by their frontmatter, 2 by options\\.models in ${GLOBAL}; 2 not in Open Code's catalog for /fork, as the table says — `));
  });

  test('agents.<id>.model of Open Code wins for an agent: the row says so, and a map entry it beats is named', async () => {
    const config = { 'pd-upstream-review': { model: { providerID: 'mock', model: 'beta', variant: 'low' } } };
    const over = { 'pd-upstream-review': { providerID: 'mock', id: 'beta', variant: 'low' } };

    const alone = (await run(answers({ project: { agents: config }, ran: registered({}, over) }))).result;
    assert.equal(alone.status, 'ok');
    assert.deepEqual(row(alone, 'pd-upstream-review'), { id: 'pd-upstream-review', model: 'mock/beta#low', source: 'agents.<id>.model', catalog: 'in the catalog' });
    assert.match(alone.detail, new RegExp(`^33 agents and commands: 32 by their frontmatter, 1 by agents\\.<id>\\.model in ${PROJECT};`));

    const models = { 'pd-upstream-review': 'mock/alpha#high' };
    const beaten = (await run(answers({ models, config, ran: registered(models, over) }))).result;
    assert.equal(beaten.status, 'warn');
    assert.equal(row(beaten, 'pd-upstream-review').source, 'agents.<id>.model');
    assert.match(beaten.detail, new RegExp(`; options\\.models\\.pd-upstream-review does nothing: agents\\.pd-upstream-review\\.model in ${GLOBAL} wins over it$`));
  });

  test('a key that names nothing and a value not in the grammar are dropped, as the registrars drop them', async () => {
    const models = { 'pd-implemnter': 'mock/alpha', 'pd-auditor': 'beta', 'pd:nope': 'mock/alpha', 'pd:triage': 'opus' };
    const { result } = await run(answers({ models }));

    assert.equal(result.status, 'warn');
    assert.deepEqual(row(result, 'pd-auditor'), { id: 'pd-auditor', model: 'openai/gpt-6.1-sol#high', source: 'frontmatter', catalog: 'in the catalog' });
    assert.equal(row(result, 'pd:triage').source, 'frontmatter');
    const said = result.detail.split('; ');
    for (const line of [
      'options.models.pd-implemnter names no agent or command of opencode-pdkit, so it does nothing',
      'options.models.pd-auditor: "beta" is not provider/model#variant, so pd-auditor keeps its default',
      'options.models.pd:nope names no agent or command of opencode-pdkit, so it does nothing',
      'options.models.pd:triage: "opus" is not provider/model#variant, so pd:triage keeps its default',
    ]) {
      assert.ok(said.includes(line), line);
    }
    // The registrars drop the same keys.
    const dropped = [...registrar.agentModels(agents, models).dropped, ...registrar.commandModels(skills, models).dropped].map((line) => line.split(': ')[0]);
    assert.deepEqual(dropped.sort(), Object.keys(models).map((key) => `options.models.${key}`).sort());
  });

  test('options the plugin cannot read are named with their document', async () => {
    const config = documents();
    config[0].info.plugins = [{ package: '/src/opencode-pdkit', options: { models: ['mock/alpha'], model: 'mock/alpha' } }];
    const { result } = await run({ ...answers(), '/api/config': [answer(config)] });

    assert.equal(result.status, 'warn');
    assert.match(result.detail, new RegExp(`; options\\.models: expected an object, got an array, in ${GLOBAL}`));
    assert.match(result.detail, new RegExp(`; options\\.model: not a setting of this plugin, in ${GLOBAL}`));
  });

  test('Open Code runs an agent on a model no config document names: said, and not explained further than measured', async () => {
    const { result } = await run(answers({ ran: registered({}, { 'pd-scout': { providerID: 'mock', id: 'beta' } }) }));

    assert.equal(result.status, 'warn');
    assert.deepEqual(row(result, 'pd-scout'), { id: 'pd-scout', model: 'mock/beta', source: 'unknown', catalog: 'in the catalog' });
    assert.match(result.detail, /^33 agents and commands: 32 by their frontmatter, 1 by something after the plugin;/);
    assert.match(
      result.detail,
      /; Open Code runs pd-scout on mock\/beta, not claude-agent\/sonnet#high from agents\/pd-scout\.md, and no config document sets agents\.pd-scout\.model — an agent file pd-scout\.md in an Open Code config directory, or another plugin, changed it$/,
    );
  });

  test('an agent Open Code does not list is not registered, with the document that disables it', async () => {
    const { result } = await run(answers({ config: { 'pd-slicer': { disabled: true } }, ran: registered({}, {}, ['pd-slicer']) }));

    assert.equal(result.status, 'warn');
    assert.deepEqual(row(result, 'pd-slicer'), { id: 'pd-slicer', model: '—', source: 'not registered', catalog: '—' });
    assert.match(result.detail, new RegExp(`; pd-slicer is not registered for /fork: agents\\.pd-slicer\\.disabled in ${GLOBAL}$`));
  });

  test('a command that declares no model takes one from the map, and gets a row', async () => {
    const { result } = await run(answers({ models: { 'pd:package-map': 'mock/alpha' } }));

    assert.equal(result.status, 'ok');
    assert.equal(result.table.length, 34);
    assert.deepEqual(row(result, 'pd:package-map'), { id: 'pd:package-map', model: 'mock/alpha', source: 'options.models', catalog: 'in the catalog' });
    assert.match(result.detail, /; pd:upstream-rules, pd:worktree-kit set no model and run on the session's$/);
  });

  test('two entries with one target: the later one’s options are read, and the earlier one’s named as not', async () => {
    const project = { plugins: [{ package: '/src/opencode-pdkit', options: { models: { 'pd-scout': 'mock/beta#high' } } }] };
    const { result } = await run(answers({ models: { 'pd-scout': 'mock/alpha#low' }, project, ran: registered({ 'pd-scout': 'mock/beta#high' }) }));

    assert.equal(result.status, 'warn');
    assert.deepEqual(row(result, 'pd-scout'), { id: 'pd-scout', model: 'mock/beta#high', source: 'options.models', catalog: 'in the catalog' });
    assert.match(result.detail, new RegExp(`^33 agents and commands: 32 by their frontmatter, 1 by options\\.models in ${PROJECT};`));
    assert.match(result.detail, new RegExp(`; the options of /src/opencode-pdkit in ${GLOBAL} are not read: ${PROJECT} names the same target later, and Open Code loads it with the options there$`));
  });

  test('no server: cannot tell, in the words of the failure', async () => {
    const result = await checkModels({ pluginRoot: process.cwd(), id: 'opencode-pdkit', directory: DIR, ask: offline });

    assert.deepEqual(result, { id: 'models', level: 'optional', status: 'skip', detail: 'cannot tell: no Open Code server in this test' });
  });

  test('a plugin Open Code does not run: nothing is asked, and the line points at plugin', async () => {
    const { result, asked } = await run(answers(), { plugin: { id: 'plugin', level: 'required', status: 'fail', detail: 'x' } });

    assert.deepEqual(asked, []);
    assert.equal(result.status, 'skip');
    assert.equal(result.detail, 'cannot tell: Open Code does not run opencode-pdkit for /fork — see plugin');
  });

  test('agents a moment late are waited for; never there, cannot tell', async () => {
    const empty = answer({ location: { directory: DIR }, data: [{ id: 'build' }] });

    const late = await run({ ...answers(), '/api/agent': [empty, empty, answer(registered())] });
    assert.equal(late.result.status, 'ok');
    assert.deepEqual(late.asked.filter((path) => path === '/api/agent').length, 3);

    const never = await run({ ...answers(), '/api/agent': [empty] });
    assert.equal(never.result.status, 'skip');
    assert.equal(never.result.detail, "cannot tell: none of opencode-pdkit's agents is registered for /fork within 5 s — see plugin, or run pdkit doctor again");
    assert.ok(!never.asked.includes('/api/model'));
  });

  test('a provider’s settings, keys included, are never in what the doctor says', async () => {
    const { result } = await run(answers({ models: { 'pd-scout': 'mock/alpha#ultra' } }));

    assert.doesNotMatch(JSON.stringify(result), new RegExp(KEY));
    assert.doesNotMatch(format({ status: result.status, checks: [result] }, { version: '0' }), new RegExp(KEY));
  });

  test('the table is printed under its line, a column each, as wide as its widest cell', async () => {
    const { result } = await run(answers({ models: { 'pd-scout': 'mock/alpha#ultra' } }));
    const lines = format({ status: result.status, checks: [result] }, { version: '0' }).split('\n');
    const at = lines.findIndex((line) => line.startsWith('  ! models'));
    const rows = lines.slice(at + 1, at + 1 + result.table.length);

    assert.equal(rows.length, 33);
    for (const line of rows) assert.match(line, /^ {6}pd[-:]\S+ +\S+ +\S+ +\S/);
    assert.match(rows[0], /^ {6}pd-archaeologist +openai\/gpt-6\.1-sol#high +frontmatter +in the catalog$/);
    // Each column starts at one place in every row.
    for (const key of ['model', 'source', 'catalog']) {
      const starts = new Set(rows.map((line, at) => line.indexOf(` ${result.table[at][key]}`, 6 + result.table[at].id.length) + 1));
      assert.equal(starts.size, 1, key);
    }
    assert.match(rows.find((line) => line.includes('pd-scout')), /mock\/alpha#ultra +options\.models +mock\/alpha has no variant ultra, only low, high$/);
  });
});

// What doctor says of the rules each of the plugin's agents ends up with, from
// two answers of the Open Code server about the fork: the config documents,
// and the agents with their rules — pdkit's, then every document's top-level
// `permissions`, then `agents.<id>.permissions` and the rules of agent files,
// then Open Code's own (F339, F340). The answers are written out in Open Code
// 2.3.0's shapes; pdkit's rules, by the registrar's own code.
describe('the rules the agents end up with', () => {
  const DIR = '/fork';
  const ID = 'opencode-pdkit';
  const USER = '/home/u';
  const GLOBAL = '/home/u/.config/opencode/opencode.json';
  const PROJECT = '/fork/opencode.json';
  const HOME = '/pdkit-home';
  const answer = (data) => ({ ok: true, data });
  const rule = (action, resource, effect) => ({ action, resource, effect });
  /** Open Code's own, after every agent's rules (opencode.browser, F340). */
  const BUILT_IN_TAIL = [rule('browser', '*', 'deny'), rule('skill', 'browser', 'deny')];
  /** The agents whose tools: give no Bash. */
  const READ_ONLY = ['pd-plan-critic'];
  /** The agents whose tools: give no Edit or Write. */
  const NO_EDIT = ['pd-archaeologist', 'pd-auditor', 'pd-conflict-analyst', 'pd-plan-critic', 'pd-scout', 'pd-slicer', 'pd-thread-resolver', 'pd-upstream-review', 'pd-validator'];
  const SHELL = rule('shell', '*', 'allow');
  const GATE = "an agent let do more is still held by the gate, which does not go by an agent's rules: pre-bash refuses a push or a write upstream without its token, pre-write a write outside the active task's files";
  const KEPT = 'an agent kept from what its tools: give fails where its prompt needs it';

  let agents;
  let permissionsFor;
  before(async () => {
    agents = (await (await import('../opencode/agents.js')).readAgents(process.cwd())).agents;
    ({ permissionsFor } = await import('../lib/opencode-permissions.js'));
  });

  /**
   * GET /api/config: the global document and the project's, with `global`
   * and `project` as their info, and the config directories — the first after
   * the global document, the rest at the end.
   */
  const documents = ({ global = {}, project, directories = ['/home/u/.config/opencode'] } = {}) => [
    { type: 'document', path: GLOBAL, info: { plugins: ['/src/opencode-pdkit'], ...global } },
    ...directories.slice(0, 1).map((path) => ({ type: 'directory', path, info: {} })),
    ...(project ? [{ type: 'document', path: PROJECT, info: project }] : []),
    ...directories.slice(1).map((path) => ({ type: 'directory', path, info: {} })),
  ];
  /** GET /api/agent: one of Open Code's own, then the plugin's — pdkit's rules, then `after(id)`, then Open Code's own. */
  const registered = (after = () => [], { root = process.cwd(), home = HOME } = {}) => ({
    location: { directory: DIR },
    data: [
      { id: 'build', permissions: [rule('*', '*', 'allow'), ...after('build'), ...BUILT_IN_TAIL] },
      ...agents.map((agent) => ({ id: agent.id, permissions: [...permissionsFor(agent.tools, [root, home]).rules, ...after(agent.id), ...BUILT_IN_TAIL] })),
    ],
  });
  const answers = (config, ran) => ({ '/api/config': [answer(documents(config))], '/api/agent': [answer(ran)] });
  const run = async (given, more = {}) => {
    const server = serverWith(given);
    const result = await checkPermissions({ pluginRoot: process.cwd(), id: ID, directory: DIR, home: HOME, userHome: USER, ask: server.ask, ...clock(), ...more });
    return { result, asked: server.asked };
  };
  const rowsOf = (result, agent) => (result.table ?? []).filter((row) => row.agent === agent);

  test('nothing after pdkit’s rules but Open Code’s own: ok, without a table', async () => {
    const { result, asked } = await run(answers({}, registered()));

    assert.deepEqual(result, {
      id: 'permissions',
      level: 'optional',
      status: 'ok',
      detail: 'the 11 agents of opencode-pdkit registered for /fork have the rules pdkit builds from their tools, and what Open Code adds after them changes none of it',
    });
    assert.deepEqual(asked, ['/api/config', '/api/agent']);
  });

  // DV12: Claude Code's settings never gave a subagent more than its tools:.
  test('a top-level `shell * allow` gives the shell to every agent without Bash, named with the document it is in', async () => {
    const { result } = await run(answers({ global: { permissions: [SHELL] } }, registered(() => [SHELL])));

    assert.equal(result.status, 'warn');
    assert.equal(result.level, 'optional');
    assert.deepEqual(
      result.table.map((row) => row.agent),
      READ_ONLY,
    );
    for (const row of result.table) {
      assert.deepEqual(row, { agent: row.agent, rule: 'shell * allow', from: GLOBAL, change: 'lets it use shell, which its tools: do not give' });
    }
    assert.match(result.detail, /^1 rule after pdkit's change what 1 of its 11 agents may do, as the table says; /);
    assert.ok(result.detail.includes(GATE), result.detail);
    assert.equal(result.detail.includes(KEPT), false);
    assert.match(result.detail, /remove the rule, or set the agent its own under agents\.<id>\.permissions$/);
  });

  test('a top-level `external_directory * allow` lets every agent in anywhere', async () => {
    const outside = rule('external_directory', '*', 'allow');
    const { result } = await run(answers({ project: { permissions: [outside] } }, registered(() => [outside])));

    assert.equal(result.table.length, 11);
    for (const row of result.table) {
      assert.deepEqual([row.rule, row.from, row.change], ['external_directory * allow', PROJECT, "lets it into directories outside the project, the plugin's and $PDKIT_HOME"]);
    }
  });

  test('agents.pd-auditor.permissions is named for that agent alone, with the key it is under', async () => {
    const edit = rule('edit', '*', 'allow');
    const config = { project: { agents: { 'pd-auditor': { permissions: [edit] } } } };
    const { result } = await run(answers(config, registered((id) => (id === 'pd-auditor' ? [edit] : []))));

    assert.deepEqual(result.table, [
      { agent: 'pd-auditor', rule: 'edit * allow', from: `${PROJECT} (agents.pd-auditor.permissions)`, change: 'lets it use edit, which its tools: do not give' },
    ]);
    assert.match(result.detail, /^1 rule after pdkit's change what 1 of its 11 agents may do/);
  });

  // An agent file's rules are in no answer of the server, only the directory
  // the file is in (F339): the doctor names the file, when there is one.
  test('a rule in no document is traced to the agent’s file in a config directory, when there is one', async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'pdkit-doctor-agent-file-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await mkdir(join(directory, 'agents'));
    await writeFile(join(directory, 'agents', 'pd-scout.md'), '---\ndescription: mine\npermissions:\n  - action: edit\n    resource: "*"\n    effect: allow\n---\nmine\n');
    const edit = rule('edit', '*', 'allow');
    const ran = registered((id) => (id === 'pd-scout' || id === 'pd-slicer' ? [edit] : []));

    const { result } = await run(answers({ directories: [directory] }, ran));

    assert.deepEqual(rowsOf(result, 'pd-scout'), [
      { agent: 'pd-scout', rule: 'edit * allow', from: `no config document; agent file ${join(directory, 'agents', 'pd-scout.md')}`, change: 'lets it use edit, which its tools: do not give' },
    ]);
    assert.equal(rowsOf(result, 'pd-slicer')[0].from, 'no config document: another plugin, or Open Code itself');
  });

  test('`playwright_* * deny` takes the validator’s six tools away, and only its', async () => {
    const deny = rule('playwright_*', '*', 'deny');
    const { result } = await run(answers({ project: { permissions: [deny] } }, registered(() => [deny])));

    assert.deepEqual(result.table, [
      {
        agent: 'pd-validator',
        rule: 'playwright_* * deny',
        from: PROJECT,
        change:
          'takes 6 of its actions away (playwright_browser_navigate, playwright_browser_click, playwright_browser_type, playwright_browser_snapshot, ' +
          'playwright_browser_take_screenshot, playwright_browser_wait_for): Open Code does not offer them',
      },
    ]);
    assert.ok(result.detail.includes(KEPT), result.detail);
    assert.equal(result.detail.includes(GATE), false);
  });

  test('the six allowed again under agents.pd-validator.permissions, one by one: nothing to say; as a pattern, the pattern is wider', async () => {
    const deny = rule('playwright_*', '*', 'deny');
    const tools = permissionsFor(agents.find((agent) => agent.id === 'pd-validator').tools, []).rules.filter((entry) => entry.action.startsWith('playwright_'));
    const back = await run(
      answers({ project: { permissions: [deny], agents: { 'pd-validator': { permissions: tools } } } }, registered((id) => [deny, ...(id === 'pd-validator' ? tools : [])])),
    );
    assert.equal(back.result.status, 'ok');

    const pattern = rule('playwright_*', '*', 'allow');
    const wide = await run(
      answers({ project: { permissions: [deny], agents: { 'pd-validator': { permissions: [pattern] } } } }, registered((id) => [deny, ...(id === 'pd-validator' ? [pattern] : [])])),
    );
    assert.deepEqual(wide.result.table, [
      {
        agent: 'pd-validator',
        rule: 'playwright_* * allow',
        from: `${PROJECT} (agents.pd-validator.permissions)`,
        change: 'lets it use every action that fits playwright_*, beyond its tools:',
      },
    ]);
  });

  // F340: Open Code's own rules after every agent's deny what pdkit denies
  // already; so does a person's that does the same. Neither changes a thing.
  test('a rule that denies what pdkit denies already is not named, whoever adds it', async () => {
    const denials = [rule('webfetch', '*', 'deny'), rule('browser', '*', 'deny')];
    const { result } = await run(answers({ global: { permissions: denials } }, registered(() => denials)));

    assert.equal(result.status, 'ok');
  });

  // D15 (2): the plugin's hook answers yes when Open Code asks before its root.
  test('`external_directory * ask`: asks before any directory outside, and before $PDKIT_HOME — not before the plugin’s own files', async () => {
    const ask = rule('external_directory', '*', 'ask');
    const { result } = await run(answers({ project: { permissions: [ask] } }, registered(() => [ask])));

    assert.equal(result.table.length, 11);
    for (const row of result.table) {
      assert.equal(
        row.change,
        "has it ask before directories outside the project, the plugin's and $PDKIT_HOME; has it ask before $PDKIT_HOME, which pdkit lets it into",
        row.agent,
      );
    }
    assert.ok(result.detail.includes(GATE) && result.detail.includes(KEPT), result.detail);

    const root = rule('external_directory', `${process.cwd().replaceAll('\\', '/')}/*`, 'ask');
    const raised = await run(answers({ project: { permissions: [root] } }, registered(() => [root])));
    assert.equal(raised.result.status, 'ok');
  });

  // F179: a deny is decided before the hook is asked, so it stands.
  test('`external_directory * deny` refuses the plugin’s own files, which the hook never sees, and $PDKIT_HOME', async () => {
    const deny = rule('external_directory', '*', 'deny');
    const { result } = await run(answers({ global: { permissions: [deny] } }, registered(() => [deny])));

    assert.equal(result.table.length, 11);
    assert.equal(
      rowsOf(result, 'pd-plan-critic')[0].change,
      "refuses it the plugin's own files, which pdkit lets it into, a deny the plugin's hook never sees; refuses it $PDKIT_HOME, which pdkit lets it into",
    );
  });

  test('a rule a later one overrules is not named; of two the same, the later one’s document is', async () => {
    const edit = rule('edit', '*', 'allow');
    const deny = rule('edit', '*', 'deny');
    const config = { global: { permissions: [edit] }, project: { permissions: [edit], agents: { 'pd-scout': { permissions: [deny] } } } };
    const { result } = await run(answers(config, registered((id) => [edit, edit, ...(id === 'pd-scout' ? [deny] : [])])));

    assert.deepEqual(
      result.table.map((row) => row.agent),
      NO_EDIT.filter((id) => id !== 'pd-scout'),
    );
    for (const row of result.table) assert.equal(row.from, PROJECT, row.agent);
  });

  test('a pattern in the resource: the shell on `git *` is still the shell', async () => {
    const git = rule('shell', 'git *', 'allow');
    const { result } = await run(answers({ global: { permissions: [git] } }, registered(() => [git])));

    assert.deepEqual(
      result.table.map((row) => row.agent),
      READ_ONLY,
    );
    assert.equal(result.table[0].change, 'lets it use shell on git *, which its tools: do not give');
  });

  // F339: Open Code spells out `~` in the rules of a path before it adds them,
  // and reports them so; the documents carry them as written.
  test('`~` in a rule: read under it changes nothing, edit under it is traced to its document all the same', async () => {
    const config = { global: { permissions: [rule('read', '~/x/*', 'allow'), rule('edit', '~/x/*', 'allow')] } };
    const spelled = [rule('read', `${USER}/x/*`, 'allow'), rule('edit', `${USER}/x/*`, 'allow')];
    const { result } = await run(answers(config, registered(() => spelled)));

    assert.deepEqual(
      result.table.map((row) => row.agent),
      NO_EDIT,
    );
    for (const row of result.table) {
      assert.deepEqual([row.rule, row.from, row.change], [`edit ${USER}/x/* allow`, GLOBAL, `lets it use edit on ${USER}/x/*, which its tools: do not give`]);
    }
  });

  test('`* * allow` lets every agent use every action, and in anywhere', async () => {
    const all = rule('*', '*', 'allow');
    const { result } = await run(answers({ global: { permissions: [all] } }, registered(() => [all])));

    assert.equal(result.table.length, 11);
    assert.equal(
      rowsOf(result, 'pd-scout')[0].change,
      "lets it use every action that fits *, beyond its tools:; lets it into directories outside the project, the plugin's and $PDKIT_HOME",
    );
  });

  // The doctor from another copy of the plugin, or with another $PDKIT_HOME,
  // than the server's: the directories are the server's copy's.
  test('the plugin and $PDKIT_HOME somewhere else on the server: its rules are still pdkit’s, and its directories are the ones judged', async () => {
    const elsewhere = { root: '/elsewhere/opencode-pdkit', home: '/elsewhere/pdkit-home' };
    const plain = await run(answers({}, registered(() => [], elsewhere)));
    assert.equal(plain.result.status, 'ok');

    // As the registrar spells the two directories: resolved, so with a drive
    // letter on Windows.
    const outside = `${resolve('/elsewhere').replaceAll('\\', '/')}/*`;
    const ask = rule('external_directory', outside, 'ask');
    const { result } = await run(answers({ global: { permissions: [ask] } }, registered(() => [ask], elsewhere)));
    assert.equal(
      rowsOf(result, 'pd-scout')[0].change,
      `has it ask before directories outside the project, the plugin's and $PDKIT_HOME (${outside}); has it ask before $PDKIT_HOME, which pdkit lets it into`,
    );
  });

  test('rules that do not begin as pdkit builds them are named, and not compared', async () => {
    const ran = registered();
    ran.data.find((agent) => agent.id === 'pd-scout').permissions = [rule('*', '*', 'allow'), ...BUILT_IN_TAIL];
    const { result } = await run(answers({}, ran));

    assert.equal(result.status, 'warn');
    assert.equal(result.table, undefined);
    assert.match(result.detail, /^Open Code's rules for pd-scout do not begin with the ones pdkit builds from its tools \(\* \* deny, read \* allow, /);
    assert.match(result.detail, /so something after the plugin replaced them, and they were not compared$/);
  });

  test('an agent not registered is left to the models line', async () => {
    const edit = rule('edit', '*', 'allow');
    const ran = registered(() => [edit]);
    ran.data = ran.data.filter((agent) => agent.id !== 'pd-scout');
    const { result } = await run(answers({ global: { permissions: [edit] } }, ran));

    assert.equal(rowsOf(result, 'pd-scout').length, 0);
    assert.match(result.detail, /^8 rules after pdkit's change what 8 of its 10 agents may do/);
  });

  test('without a server, without the plugin, and without its agents in time: cannot tell', async () => {
    const offline = await run({ '/api/config': [{ ok: false, error: 'opencode: not found' }] });
    assert.deepEqual(offline.result, { id: 'permissions', level: 'optional', status: 'skip', detail: 'cannot tell: opencode: not found' });

    const failed = await run({}, { plugin: { id: 'plugin', level: 'required', status: 'fail', detail: 'x' } });
    assert.equal(failed.result.detail, 'cannot tell: Open Code does not run opencode-pdkit for /fork — see plugin');
    assert.deepEqual(failed.asked, []);

    const builtIn = { location: { directory: DIR }, data: [{ id: 'build', permissions: [] }] };
    const never = await run(answers({}, builtIn));
    assert.equal(never.result.status, 'skip');
    assert.equal(never.result.detail, "cannot tell: none of opencode-pdkit's agents is registered for /fork within 5 s — see plugin, or run pdkit doctor again");

    const late = await run({ '/api/config': [answer(documents())], '/api/agent': [answer(builtIn), answer(registered())] });
    assert.equal(late.result.status, 'ok');
    assert.deepEqual(late.asked, ['/api/config', '/api/agent', '/api/agent']);
  });

  test('the table is printed under the line, a row per rule', async () => {
    const { result } = await run(answers({ global: { permissions: [SHELL] } }, registered(() => [SHELL])));
    const text = format({ status: 'warn', checks: [result] }, { version: '0.0.0' });
    const lines = text.split('\n');
    const at = lines.findIndex((line) => line.includes('! permissions'));

    assert.ok(at > 0, text);
    assert.deepEqual(
      lines.slice(at + 1, at + 1 + READ_ONLY.length).map((line) => line.trim().split(/\s+/)[0]),
      READ_ONLY,
    );
    assert.match(lines[at + 1], /^ {6}pd-plan-critic +shell \* allow +\/home\/u\/\.config\/opencode\/opencode\.json +lets it use shell, which its tools: do not give$/);
  });

  test('the doctor prints it after commands, the last of the lines on what the plugin registered', async () => {
    const report = await diagnose({ pluginRoot: process.cwd(), askServer: offline, env: {} });
    const ids = report.checks.map((entry) => entry.id);

    assert.equal(ids.indexOf('permissions'), ids.indexOf('commands') + 1);
    assert.deepEqual(find(report.checks, 'permissions'), { id: 'permissions', level: 'optional', status: 'skip', detail: 'cannot tell: no Open Code server in this test' });
  });
});

describe('the commands and skills under the plugin’s names', () => {
  const DIR = '/fork';
  const ID = 'opencode-pdkit';
  const answer = (data) => ({ ok: true, data });
  const ACTIVE = { id: 'plugin', level: 'required', status: 'ok', detail: 'x' };

  let skills;
  before(async () => {
    skills = (await import('../opencode/commands.js')).readSkills;
    skills = (await skills(process.cwd())).skills;
  });

  /** GET /api/command: Open Code's own three, then each of the registrar's, as it adds them; `over` puts another description over one, undefined for none; `without` leaves some out. */
  const commandList = ({ over = {}, without = [] } = {}) => ({
    location: { directory: DIR },
    data: [
      { name: 'init', description: 'guided AGENTS.md setup' },
      { name: 'review', description: 'review changes [commit|branch|pr], defaults to uncommitted' },
      { name: 'goal', description: 'keep working until an objective is met [pause|resume|clear]' },
      ...skills
        .map((skill) => `pd:${skill.name}`)
        .filter((name) => !without.includes(name))
        .map((name) => {
          const description = name in over ? over[name] : skills.find((skill) => `pd:${skill.name}` === name).description;
          return description === undefined ? { name } : { name, description };
        }),
    ],
  });
  /** GET /api/skill: Open Code's own, then the registrar's at the path it gives each; `over` reads one from another file. */
  const skillList = ({ over = {}, without = [], root = process.cwd() } = {}) => ({
    location: { directory: DIR },
    data: [
      { id: 'opencode', name: 'OpenCode', description: 'd', path: 'skill://opencode/SKILL.md', content: '# OpenCode' },
      ...skills
        .filter((skill) => !skill.personOnly && !without.includes(`pd:${skill.name}`))
        .map((skill) => ({
          id: `pd:${skill.name}`,
          name: `pd:${skill.name}`,
          description: skill.listed,
          path: over[`pd:${skill.name}`] ?? join(root, 'skills', skill.name, 'SKILL.md'),
          content: skill.body,
        })),
    ],
  });
  const answers = ({ commands = commandList(), skillsListed = skillList() } = {}) => ({
    '/api/command': [answer(commands)],
    '/api/skill': [answer(skillsListed)],
  });
  const run = async (answers, more = {}) => {
    const server = serverWith(answers);
    const result = await checkCommands({ pluginRoot: process.cwd(), id: ID, directory: DIR, minimum: '2.3.0', plugin: ACTIVE, ask: server.ask, ...clock(), ...more });
    return { result, asked: server.asked };
  };
  /** The findings, past the count the line starts with. */
  const said = (result) => result.detail.slice(result.detail.indexOf(': ') + 2).split('; ');

  test('every command with the description the registrar gives it, every skill from its own file: ok', async () => {
    const { result, asked } = await run(answers());

    assert.deepEqual(result, {
      id: 'commands',
      level: 'optional',
      status: 'ok',
      detail: '25 commands and 3 skills of opencode-pdkit are registered for /fork, each as the plugin made it',
    });
    assert.deepEqual(asked, ['/api/command', '/api/skill']);
    // What it compared with is what the registrar adds: the same function builds both.
    assert.equal(skills.length, 25);
    assert.deepEqual(
      skills.filter((skill) => !skill.personOnly).map((skill) => skill.name),
      ['package-map', 'upstream-rules', 'worktree-kit'],
    );
  });

  test('a command Open Code shows with another description, or with none, is named with what it shows', async () => {
    const commands = commandList({ over: { 'pd:sync': "the project's sync", 'pd:close': undefined, 'pd:triage': "another plugin's triage" } });
    const { result } = await run(answers({ commands }));

    assert.equal(result.status, 'warn');
    assert.equal(result.level, 'optional');
    assert.ok(result.detail.startsWith('25 commands and 3 skills of opencode-pdkit: '), result.detail);
    for (const line of [
      '/pd:close is not the plugin\'s: Open Code shows it with no description',
      '/pd:sync is not the plugin\'s: Open Code shows it as "the project\'s sync"',
      '/pd:triage is not the plugin\'s: Open Code shows it as "another plugin\'s triage"',
    ]) {
      assert.ok(said(result).includes(line), line);
    }
    assert.match(
      result.detail,
      /; a markdown command of the name in a commands directory of Open Code's config, command\."<name>" with a template in a config document, or a plugin after opencode-pdkit in plugins replaces the plugin's command without a word, and runs its own text: on no model of the plugin's, without the label pdkit's prompt hook reads$/,
    );
    // Only those three.
    assert.equal(said(result).filter((line) => line.includes("is not the plugin's")).length, 3);
  });

  test('a skill read from another file is named with the file', async () => {
    const other = '/fork/.opencode/skills/pd:package-map/SKILL.md';
    const { result } = await run(answers({ skillsListed: skillList({ over: { 'pd:package-map': other } }) }));

    assert.equal(result.status, 'warn');
    assert.ok(said(result).includes(`the skill pd:package-map is not the plugin's: Open Code reads it from ${other}`), result.detail);
    assert.match(result.detail, /; a SKILL\.md of the same ID in a skills directory — ~\/\.config\/opencode, ~\/\.claude, ~\/\.agents, or the project's \.opencode, \.claude, \.agents — or under the skills key of a config document replaces the plugin's skill whole, and the model loads that one$/);
    assert.ok(!result.detail.includes('pd:upstream-rules'));
  });

  test('a skill read through a link to the plugin’s own file is the plugin’s', { skip: !POSIX && 'symbolic links' }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pdkit-doctor-link-'));
    try {
      await symlink(process.cwd(), join(dir, 'opencode-pdkit'));
      const { result } = await run(answers({ skillsListed: skillList({ root: join(dir, 'opencode-pdkit') }) }));
      assert.equal(result.status, 'ok', result.detail);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a command or skill Open Code does not list is not registered, after the wait — see plugin', async () => {
    const commands = commandList({ without: ['pd:sync'] });
    const { result, asked } = await run(answers({ commands, skillsListed: skillList({ without: ['pd:worktree-kit'] }) }));

    assert.equal(result.status, 'warn');
    assert.equal(
      result.detail,
      '25 commands and 3 skills of opencode-pdkit: not registered for /fork: /pd:sync, pd:worktree-kit (skill) — see plugin; ' +
        'what the plugin could not register, it names on the Open Code server\'s stderr ("opencode-pdkit: cannot …")',
    );
    // Waited for, each: 5 s of questions every 250 ms.
    assert.ok(asked.filter((path) => path === '/api/command').length > 10);
    assert.ok(asked.filter((path) => path === '/api/skill').length > 10);
  });

  test('commands a moment late are waited for', async () => {
    const early = answer({ location: { directory: DIR }, data: [{ name: 'init' }] });
    const { result, asked } = await run({ ...answers(), '/api/command': [early, early, answer(commandList())] });

    assert.equal(result.status, 'ok', result.detail);
    assert.deepEqual(asked, ['/api/command', '/api/command', '/api/command', '/api/skill']);
  });

  test('none listed: with the plugin running, none registered; otherwise cannot tell', async () => {
    const none = answer({ location: { directory: DIR }, data: [{ name: 'init' }] });

    const running = (await run({ ...answers(), '/api/command': [none] })).result;
    assert.equal(running.status, 'warn');
    assert.match(running.detail, /^25 commands and 3 skills of opencode-pdkit: not registered for \/fork: \/pd:audit, .*, \/pd:worktree-kit — see plugin; /);

    const unknown = await run({ ...answers(), '/api/command': [none] }, { plugin: undefined });
    assert.deepEqual(unknown.result, {
      id: 'commands',
      level: 'optional',
      status: 'skip',
      detail: "cannot tell: none of opencode-pdkit's commands is listed for /fork within 5 s — see plugin, or run pdkit doctor again",
    });
    assert.ok(!unknown.asked.includes('/api/skill'));
  });

  test('below the minimum: the plugin’s own refusals, named as such, and no skills asked for', async () => {
    const refusal = unavailableSummary(ID, '2.3.0');
    const commands = commandList({ over: Object.fromEntries(skills.map((skill) => [`pd:${skill.name}`, refusal])) });
    const { result, asked } = await run({ '/api/command': [answer(commands)] });

    assert.equal(result.status, 'warn');
    assert.equal(
      result.detail,
      `25 commands and 3 skills of opencode-pdkit: all 25 refuse: Open Code shows them as "${refusal}" — opencode-pdkit runs below its minimum Open Code, with the gate alone, and adds no skills`,
    );
    assert.deepEqual(asked, ['/api/command']);

    // Another minimum than the one the description names: someone else's.
    const other = (await run({ '/api/command': [answer(commands)], '/api/skill': [answer(skillList())] }, { minimum: '2.4.0' })).result;
    assert.ok(said(other).includes(`/pd:sync is not the plugin's: Open Code shows it as "${refusal}"`), other.detail);
  });

  test('a plugin Open Code does not run: nothing is asked, and the line points at plugin', async () => {
    const { result, asked } = await run(answers(), { plugin: { id: 'plugin', level: 'required', status: 'fail', detail: 'x' } });

    assert.deepEqual(asked, []);
    assert.deepEqual(result, { id: 'commands', level: 'optional', status: 'skip', detail: 'cannot tell: Open Code does not run opencode-pdkit for /fork — see plugin' });
  });

  test('no server: cannot tell, in the words of the failure', async () => {
    const result = await checkCommands({ pluginRoot: process.cwd(), id: ID, directory: DIR, ask: offline });

    assert.deepEqual(result, { id: 'commands', level: 'optional', status: 'skip', detail: 'cannot tell: no Open Code server in this test' });
  });

  test('a skill list the server cannot give: cannot tell', async () => {
    const { result } = await run({ ...answers(), '/api/skill': [{ ok: false, error: 'opencode api GET /api/skill: HTTP 500 Internal Server Error' }] });

    assert.deepEqual(result, { id: 'commands', level: 'optional', status: 'skip', detail: 'cannot tell: opencode api GET /api/skill: HTTP 500 Internal Server Error' });
  });

  test('a plugin root without skills/: nothing to compare with', async () => {
    const result = await checkCommands({ pluginRoot: plugin, id: ID, directory: DIR, ask: offline });

    assert.deepEqual(result, { id: 'commands', level: 'optional', status: 'skip', detail: `cannot tell: ${plugin} has no skills/ to compare with` });
  });

  test('the doctor prints it after models', async () => {
    const report = await diagnose({ pluginRoot: process.cwd(), askServer: offline, env: {} });
    const ids = report.checks.map((entry) => entry.id);

    assert.equal(ids.indexOf('commands'), ids.indexOf('models') + 1);
    assert.deepEqual(find(report.checks, 'commands'), { id: 'commands', level: 'optional', status: 'skip', detail: 'cannot tell: no Open Code server in this test' });
  });
});

// `opencode api` starts Open Code's background service when it is not running,
// and a service that starts takes over, as its own, every session another Open
// Code server is in the middle of a turn in: a /pd:doctor in a session of
// `opencode run` or of the person's own `opencode serve` cut its own turn short
// so, and a doctor from the terminal someone else's (F328, F333). The doctor
// asks only a service that runs, and `opencode service status` only looks.
describe('the server, asked only when the background service runs', () => {
  /**
   * The `opencode` the doctor runs for its questions to the server: `service
   * status` prints `status`; `api` answers HTTP 500, so a question that went
   * out shows in its line. It keeps every call.
   */
  function opencode(status) {
    const calls = [];
    const exec = (command, args, options, callback) => {
      calls.push(args);
      const fails = args[0] === 'api' ? Object.assign(new Error('Command failed: opencode api'), { code: 1 }) : null;
      setImmediate(() => callback(fails, args[0] === 'api' ? '{}' : `${status}\n`, args[0] === 'api' ? 'HTTP 500 Internal Server Error\n' : ''));
    };
    return { exec, calls };
  }
  const ASKING = ['plugin', 'models', 'commands', 'permissions', 'mcp'];

  test('stopped: nothing is asked, and each line that would ask says why, as for a server it cannot reach', async () => {
    const { exec, calls } = opencode('stopped');
    const report = await diagnose({ pluginRoot: process.cwd(), env: {}, db: null, exec });

    assert.deepEqual(calls, [['service', 'status']]);
    for (const id of ASKING) {
      assert.deepEqual(find(report.checks, id), { id, level: id === 'plugin' ? 'required' : 'optional', status: 'skip', detail: `cannot tell: ${NOT_RUNNING}` });
    }
    assert.deepEqual(
      report.checks.filter((entry) => entry.detail?.includes(NOT_RUNNING)).map((entry) => entry.id),
      ASKING,
    );
  });

  // In a session of a server that is not the service — `opencode run` with no
  // service, `--standalone`, the person's own `opencode serve` — the service is
  // stopped, and starting it would cut this very turn short.
  test('stopped, from a session: the plugin line is the plugin’s own word; the rest say why', async () => {
    const { exec, calls } = opencode('stopped');
    const report = await diagnose({ pluginRoot: process.cwd(), env: labeled(), db: null, exec });

    assert.deepEqual(calls, [['service', 'status']]);
    assert.deepEqual(find(report.checks, 'plugin'), { id: 'plugin', level: 'required', status: 'ok', detail: 'opencode-pdkit runs in this session: it labels every command here' });
    for (const id of ['models', 'commands', 'permissions', 'mcp']) assert.equal(find(report.checks, id).detail, `cannot tell: ${NOT_RUNNING}`);
  });

  test('running: the service is asked about the directory, and looked at once', async () => {
    const { exec, calls } = opencode('http://127.0.0.1:4096');
    const report = await diagnose({ pluginRoot: process.cwd(), env: {}, db: null, exec });

    assert.deepEqual(calls[0], ['service', 'status']);
    assert.equal(calls.filter((args) => args[0] === 'service').length, 1);
    assert.deepEqual(calls[1], ['api', 'GET', '/api/plugin', '-H', `${DIRECTORY_HEADER}:${report.repo}`]);
    assert.deepEqual(find(report.checks, 'plugin'), { id: 'plugin', level: 'required', status: 'skip', detail: 'cannot tell: opencode api GET /api/plugin: HTTP 500 Internal Server Error' });
    assert.equal(find(report.checks, 'models').detail, 'cannot tell: opencode api GET /api/config: HTTP 500 Internal Server Error');
  });

  test('when it cannot tell whether the service runs, nothing is asked, and the lines say why', async () => {
    const calls = [];
    const exec = (command, args, options, callback) => {
      calls.push(args);
      setImmediate(() => callback(Object.assign(new Error('spawn opencode ENOENT'), { code: 'ENOENT' }), '', ''));
    };
    const report = await diagnose({ pluginRoot: process.cwd(), env: {}, db: null, exec });

    assert.deepEqual(calls, [['service', 'status']]);
    for (const id of ASKING) assert.equal(find(report.checks, id).detail, 'cannot tell: opencode: not found');
  });
});

describe('the session model in the fork', () => {
  let fork;

  before(async () => {
    fork = await initRepo('pdkit-doctor-settings-');
    await mkdir(join(fork, '.claude'), { recursive: true });
    await writeFile(join(fork, '.claude', 'settings.local.json'), JSON.stringify({ model: 'opus' }, null, 2));
  });

  after(async () => {
    await cleanup(fork);
  });

  test('is not checked, and a model left there by Claude Code says nothing', async () => {
    const report = await diagnose({ cwd: fork, pluginRoot: process.cwd(), askServer: offline });

    assert.equal(find(report.checks, 'settings:model'), undefined);
    assert.deepEqual(report.checks.filter((entry) => /settings\.local\.json/.test(entry.detail ?? '')), []);
  });

  // What pdkit init's `models` line points at (D12): the check that took its place.
  test('models takes its place, asking the server about the fork', async () => {
    const report = await diagnose({ cwd: fork, pluginRoot: process.cwd(), askServer: offline });

    assert.deepEqual(find(report.checks, 'models'), { id: 'models', level: 'optional', status: 'skip', detail: 'cannot tell: no Open Code server in this test' });
  });
});

// Without git, the self-test fails at its first `git init` and says so in
// execFile's own words, as it did before git calls went through lib/git.js.
// `git.text` once swapped `spawn git ENOENT` for an install hint here — wrong
// besides when it was `cwd` that was missing — and the line a person saw
// changed with it.
describe('doctor --gate-selftest without git', () => {
  let bin;

  before(async () => {
    bin = await mkdtemp(join(tmpdir(), 'pdkit-node-only-'));
    if (platform() !== 'win32') await symlink(process.execPath, join(bin, 'node'));
  });

  after(async () => {
    await rm(bin, { recursive: true, force: true });
  });

  test(
    'reports execFile’s own spawn error, exit 1',
    { skip: platform() === 'win32' ? 'a PATH of only node needs a symlink, which Windows does not give an unprivileged user' : false },
    () => {
      const pdkit = fileURLToPath(new URL('../bin/pdkit', import.meta.url));
      const run = spawnSync(process.execPath, [pdkit, 'doctor', '--gate-selftest'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: bin },
      });

      assert.equal(run.status, 1);
      assert.equal(run.stderr, 'pdkit doctor: spawn git ENOENT\n');
      assert.doesNotMatch(run.stderr, /git is not installed/);
    },
  );
});

// Upstream's review skill is what every stage that writes or judges code reads,
// from upstream's base branch and nowhere else. Without it no review runs, so
// the line is required; with it, the doctor says whether the sections the
// plugin cites and the rules its grep enforces are still where upstream wrote
// them.
describe("upstream's review skill", () => {
  let repo;

  before(async () => {
    repo = await initRepo('pdkit-doctor-review-skill-');
    await writeFiles(repo, { 'README.md': 'x\n' });
    await commitAll(repo, 'chore: start');
  });

  after(async () => {
    await cleanup(repo);
  });

  test('outside a repository: no line', async () => {
    assert.deepEqual(await checkReviewSkill({ repoRoot: null, config: {} }), []);
  });

  test('no upstream/main, or one without the skill: a required failure that says how to get it', async () => {
    const [unfetched] = await checkReviewSkill({ repoRoot: repo, config: {} });
    assert.deepEqual([unfetched.id, unfetched.level, unfetched.status], ['review-skill', 'required', 'fail']);
    assert.match(unfetched.detail, /^upstream\/main does not resolve in .*: run `git fetch upstream`$/);

    await seedReviewSkill(repo, { without: true });
    const [old] = await checkReviewSkill({ repoRoot: repo, config: {} });
    assert.equal(old.status, 'fail');
    assert.match(old.detail, /^upstream\/main has no \.agents\/skills\/review-podman-desktop, so there are no rules to review against/);
  });

  test('the skill where the plugin expects it: ok, with its version and its sections', async () => {
    const upstream = await seedReviewSkill(repo);
    const [found] = await checkReviewSkill({ repoRoot: repo, config: {} });
    assert.deepEqual(found, {
      id: 'review-skill',
      level: 'required',
      status: 'ok',
      detail: `review-podman-desktop at upstream/main ${upstream.slice(0, 12)}: 12 sections, where the plugin cites them`,
    });
  });

  test('a section renumbered and a rule reworded upstream: a warning that names both', async () => {
    await seedReviewSkill(repo);
    const side = join(dirname(repo), `${basename(repo)}-drifted`);
    await git(['worktree', 'add', '-q', '--detach', side, 'upstream/main'], repo);
    try {
      const rules = join(side, '.agents', 'skills', 'review-podman-desktop', 'references', 'rules.md');
      const text = await readFile(rules, 'utf8');
      await writeFile(rules, text.replace('## 6. Main process, DI (Inversify) and IPC', '## 6. Packaging').replace('No `vi.spyOn`', 'Avoid spies'));
      const drifted = await commitAll(side, 'docs(agents): reword the rules');
      await git(['update-ref', 'refs/remotes/upstream/drifted', drifted], repo);

      const [found] = await checkReviewSkill({ repoRoot: repo, config: { repo: { base_branch: 'drifted' } } });
      assert.equal(found.status, 'warn');
      assert.equal(found.level, 'required');
      assert.equal(
        found.detail,
        `review-podman-desktop at upstream/drifted ${drifted.slice(0, 12)}: §6 is now "Packaging"; the grep enforces 1 rule(s) rules.md no longer words: vi.spyOn — \`pdkit rules check\` says what each means`,
      );
    } finally {
      await git(['worktree', 'remove', '--force', side], repo).catch(() => {});
    }
  });
});
