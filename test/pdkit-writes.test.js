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

// Holds PDKIT_WRITES, the table in lib/hooks/deferred.js of pdkit's own
// writes, to the commands pdkit has.
//
// A command an automation would run later is refused when it starts one of
// pdkit's own writes: a command, or an action of one, that opens a consent
// token or writes to GitHub — a push, a pull request, a reply, a close — by
// itself, from inside the pdkit process, where no hook sees the write and no
// rule of the gate matches the line. A write missing from the table is one an
// automation would make with nobody there to consent, and nothing else would
// say so. Three checks keep it whole:
//
// 1. Every command in REGISTRY of lib/cli.js, and every action in a command
//    module's ACTIONS, is classified: a row of the table, refused when
//    scheduled, or an entry of REVIEWED below — read, and found to open no
//    token and write nothing upstream, with why. A command or an action added
//    to pdkit fails here until somebody classifies it, and an entry whose
//    command or action is gone fails too. A command with actions has an entry
//    of its own as well, for what it does with a word that is none of them.
// 2. The command modules are read for what they call, mechanically. Each
//    top-level function's own calls are matched against WRITES, below: a
//    token opened (gate.open), a pull request opened (openPullRequest, which
//    calls gh.createPullRequest), a reply or a close on GitHub
//    (gh.replyToThread, gh.closeSuperseded), an argument list starting with
//    push in a function that runs git, gh run with arguments that write. An
//    action reaches
//    what its entry in ACTIONS names — its function and the wrapper around
//    it — what `run` names, and every function of the module those name in
//    turn. An action that reaches a write must be a row, and a row must reach
//    one.
// 3. A command module is not the only place a write could be made from: every
//    function in lib/ whose own calls match WRITES is in CALLERS below, with
//    why when it is not a command's own, so a write made through a module of
//    its own fails here until it is looked at. Those calls are written
//    against the module's namespace, gate.open and gh.createPullRequest,
//    which the last check holds: a function imported by its bare name would
//    hide them.
//
// What none of this reads: a function handed around rather than named, a gh
// argument list built in a variable whose words name no write, and a module
// reached through an import, which check 3 covers only where the call is one
// of WRITES. gh.js's own WRITE_OPERATIONS are test/gh.test.js's.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REGISTRY } from '../lib/cli.js';
import { PDKIT_WRITES } from '../lib/hooks/deferred.js';
import { NAMES } from '../lib/hooks/pdkit-args.js';
import { lexed } from './helpers/lexed.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/**
 * Every command and action of pdkit that is none of its own writes, with why.
 * `<command>` is a command without actions, or what a command with actions
 * does with a word that is none of them; `<command> <action>` is an action.
 */
const REVIEWED = {
  init: 'creates $PDKIT_HOME, its config and the package map, from the clone',
  doctor:
    'checks the environment and reads; its gate self-test opens tokens in a throwaway home it removes after, for an issue adopted there, and hands the hook commands it never runs',
  state: "moves an issue in its record, locally; a move to preflight-green is earned, and issues no token",
  next: 'reads the record and names the next step',
  ids: 'allocates IDs in the record',
  journal: 'reads the journal, or appends a conflict to it',
  packages: 'reads the package map',
  issue: 'refuses a word that is none of its actions',
  'issue list': 'reads open issues on GitHub',
  'issue fetch': 'reads an issue on GitHub',
  'issue history': 'reads earlier attempts on GitHub and in git',
  'issue adopt': 'records work that predates the plugin in the issue’s record; issues no token',
  'issue rework': 'moves the issue back to triage; the pull request is left open',
  'issue block': 'records a blocker in the record',
  'issue unblock': 'records that a blocker is lifted',
  'issue draft-blocker': 'drafts an upstream issue into blockers/; opening it is a person’s',
  'issue blocks': 'reads the blockers, and with --check their state on GitHub',
  'issue escalate': 'moves a quickfix back to triage',
  diagnosis: 'refuses a word that is none of its actions',
  'diagnosis start': 'makes the repro tree, locally',
  'diagnosis run': 'runs the loop it is given in the repro tree and records the runs; the loop is a line the gate does not read, scheduled or not',
  'diagnosis record': 'records the outcome',
  'diagnosis waive': 'records the waiver',
  'diagnosis show': 'reads the record',
  branch: 'creates a local branch',
  render: 'fills a template, into a file or onto stdout',
  task: 'refuses a word that is none of its actions',
  'task show': 'reads what runs where',
  'task list': 'reads the plan’s tasks',
  'task start': 'marks the task this tree runs',
  'task stop': 'clears it, or writes a stop report',
  'task clear': 'sets a stop report aside',
  'task sync': 'reads the Owns sets into the record',
  'task attempts': 'counts failed captures from the journal',
  'task unblock': 'records the reason for another attempt',
  'task red': 'keeps or reads what a task’s tests showed red',
  receipt: 'runs a task’s Done when, a line of the task file the gate does not read, and records what it printed',
  plan: 'refuses a word that is none of its actions',
  'plan check': 'reads the plan',
  'plan probe': 'runs each task’s Done when, lines of the task files the gate does not read, on the base branch, and records them',
  'plan areas': 'reads the plan',
  'plan snapshot': 'copies the plan into reviews/',
  'plan diff': 'reads the plan against the snapshot',
  'plan brief': 'prints the critic’s brief',
  'plan reviewed': 'records a review round in the journal',
  'plan revised': 'reads the round’s decisions',
  'plan lessons': 'reads the archive of earlier attempts',
  audit: '`audit <issue>` reads the facts the audit works from; a word that is neither an action nor a number is refused',
  'audit record': 'keeps the auditor’s answer',
  'audit show': 'reads it',
  validate: 'refuses a word that is none of its actions',
  'validate steps': 'reads the steps',
  'validate launch': 'builds with the repository’s script and starts the application locally',
  'validate stop': 'stops it',
  'validate attach': 'records a step; with --run, runs the line it is given, which the gate does not read, and keeps its output',
  'validate supersede': 'sets a step aside in the record',
  'validate codify': 'registers the test',
  'validate run': 'runs the codified test and records the run',
  'validate finish': 'records the outcome',
  e2e: 'runs the codified test and records the runs',
  review: 'reads somebody else’s pull request, and writes the review into reviews/; publishing it stays a person’s',
  'self-review': 'refuses a word that is none of its actions',
  'self-review target': 'reads what upstream’s review skill reads, and runs maintainer-rules locally',
  'self-review record': 'records what the review wrote',
  'self-review show': 'reads it',
  'self-review continue': 'records a person’s reason for another round',
  rules: 'refuses a word that is none of its actions',
  'rules path': 'reads upstream’s review skill from git into $PDKIT_HOME',
  'rules for': 'reads the same',
  'rules check': 'reads the same',
  knowledge: 'checks the knowledge base, or prints it',
  preflight: 'runs the checks and records them; with --body-from-pr, reads a pull request’s body',
  slice: 'refuses a word that is none of its actions',
  'slice suggest': 'reads the diff',
  'slice set': 'stores the graph',
  'slice join': 'joins slices in the graph, and records the pull requests the joined one replaces; closing them is pr supersede',
  'slice show': 'reads the graph',
  'slice verify': 'builds a slice and records the run',
  'slice render': 'writes slices.md',
  'slice re-cut': 'cuts the graph again from the slice branches',
  'slice materialize': 'makes a slice’s branch, locally',
  'slice cascade': 'rebases what is stacked on a slice, locally',
  worktree: 'refuses a word that is none of its actions',
  'worktree list': 'reads the trees',
  'worktree create': 'makes a tree, locally',
  'worktree remove': 'removes one',
  editor: 'opens a tree in the IDE',
  open: 'opens a directory in the file manager',
  gate: 'refuses a word that is none of its actions',
  'gate revoke': 'drops every token: run later, it only takes consent away',
  'gate verify': 'reads a token',
  'gate close': 'spends a token: run later, it only takes consent away — the write the token was for is refused after it, and none is made by it',
  pr: 'refuses a word that is none of its actions',
  'pr register': 'records a pull request',
  'pr list': 'reads the record',
  'pr show': 'reads the record',
  'pr refresh': 'reads GitHub into prs.json',
  'pr ci': 'reads CI and its logs on GitHub',
  'pr threads': 'reads the review threads on GitHub',
  'pr diff': 'reads the head on GitHub and fetches it',
  'pr decisions': 'records a round’s decisions, and moves the issue to review-in-progress',
  'pr render': 'writes prs/<k>.md',
  'pr merged': 'records a fact about the pull request; nothing upstream moves',
  'pr closed': 'records a fact about the pull request; nothing upstream moves',
  drift: 'reads what landed upstream',
  amendment: 'refuses a word that is none of its actions',
  'amendment approve': 'records the decision and applies it to the plan',
  'amendment reject': 'records the decision',
  'amendment sync': 'finishes applying an approved one',
  'amendment list': 'reads them',
  'amendment new': 'renders one',
  'amendment draft': 'drafts its values',
  defer: 'with no action, list; refuses a word that is none of its actions',
  'defer new': 'records a deferral and drafts the issue that would settle it; opening it is a person’s',
  'defer list': 'reads them',
  'defer resolve': 'records a follow-up',
  'defer drop': 'records the reason',
  findings: 'renders the findings and the draft of a comment; posting it is a person’s',
  close: 're-reads the pull requests, moves the issue to merged or resolved, and removes its trees; closes nothing upstream',
  retro: 'refuses a word that is none of its actions',
  'retro facts': 'reads the record',
  'retro record': 'writes retro.md',
  reset: 'archives an issue’s artefacts and drops its tokens and its record; an open pull request is forgotten, not closed',
  checkpoint: 'copies an issue’s artefacts and records its branch heads',
  rollback: 'resets local branches and restores artefacts; what was published stays',
  stats: 'reads merged pull requests on GitHub',
  cost: 'reads Open Code’s session database',
  hook: 'runs a hook handler on the payload given on stdin: one spends or revokes a token at most, and none writes upstream',
  version: 'prints the version',
};

/** The key of a row of the table, as REVIEWED keys a command or an action. */
const keyOf = (row) => (row.action === undefined ? row.command : `${row.command} ${row.action}`);

/** Every command and action of pdkit, keyed as REVIEWED keys them. */
function everything() {
  const keys = [];
  for (const [command, module] of Object.entries(REGISTRY)) {
    keys.push(command);
    for (const action of Object.keys(module.ACTIONS ?? {})) keys.push(`${command} ${action}`);
  }
  return keys;
}

describe('every command and action of pdkit is classified', () => {
  test('a row of the table, or reviewed as opening no token and writing nothing upstream', () => {
    const rows = new Set(PDKIT_WRITES.map(keyOf));
    const unclassified = everything().filter((key) => !rows.has(key) && !Object.hasOwn(REVIEWED, key));

    assert.deepEqual(
      unclassified,
      [],
      `these are neither one of pdkit's own writes in PDKIT_WRITES (lib/hooks/deferred.js) nor reviewed in REVIEWED here:\n  ${unclassified.join('\n  ')}\n` +
        'Read what each does: one that opens a consent token, or writes to GitHub — a push, a pull request, a reply, a close — is a row; ' +
        'any other goes into REVIEWED, with why it opens no token and writes nothing upstream.',
    );
  });

  test('and nothing is classified that pdkit does not have, or twice', () => {
    const all = new Set(everything());
    assert.deepEqual(Object.keys(REVIEWED).filter((key) => !all.has(key)), [], 'REVIEWED names what pdkit does not have');
    assert.deepEqual(PDKIT_WRITES.map(keyOf).filter((key) => !all.has(key)), [], 'PDKIT_WRITES names what pdkit does not have');
    assert.deepEqual(PDKIT_WRITES.map(keyOf).filter((key) => Object.hasOwn(REVIEWED, key)), [], 'a row is reviewed as writing nothing');
  });

  // A command with actions is refused action by action, and one without as a
  // whole: a whole-command row beside actions would leave them to the row.
  test('a row names an action where its command has them, and only there', () => {
    for (const row of PDKIT_WRITES) {
      const actions = REGISTRY[row.command]?.ACTIONS;
      assert.equal(row.action !== undefined, actions !== undefined, keyOf(row));
    }
  });

  test('each row has an id, a reason, and no twin', () => {
    assert.equal(new Set(PDKIT_WRITES.map((row) => row.id)).size, PDKIT_WRITES.length);
    assert.equal(new Set(PDKIT_WRITES.map(keyOf)).size, PDKIT_WRITES.length);
    for (const row of PDKIT_WRITES) {
      assert.match(row.id, /^pdkit-[a-z-]+$/, keyOf(row));
      assert.ok(row.reason.startsWith(`pdkit ${keyOf(row)} `), `${row.id}: ${row.reason}`);
    }
  });
});

/** Quoted strings blanked as well, for reading which names a function uses. */
const unquoted = (text) => text.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, (quoted) => `${quoted[0]}${' '.repeat(quoted.length - 2)}${quoted[0]}`);

/** gh's subcommands that write, and a graphql document that is a mutation, as they stand in an argument list. */
const MUTATING =
  /'pr',\s*'(?:create|new|edit|review|close|reopen|ready|comment|lock|unlock|merge|update-branch|revert)'|'issue',\s*'(?:create|new|comment|edit|close|reopen|delete|transfer|pin|unpin|lock|unlock|develop)'|'release',\s*'(?:create|new|edit|delete|upload)'|'repo',\s*'(?:create|delete|edit|fork|rename|archive|sync)'|_MUTATION\b|'(?:-X|--method)'/;

/** The calls that write upstream, or issue the consent a write stands on, each with what it does. */
const WRITES = [
  ['opens a consent token', (text) => /\bgate\.open\(/.test(text)],
  ['opens a pull request', (text) => /\bopenPullRequest\(/.test(text)],
  ['opens a pull request on GitHub', (text) => /\bgh\.createPullRequest\(/.test(text)],
  ['closes a pull request on GitHub', (text) => /\bgh\.closeSuperseded\(/.test(text)],
  ['replies on a review thread on GitHub', (text) => /\bgh\.replyToThread\(/.test(text)],
  // An argument list starting with push, in a function that runs git: a list
  // of words alone, ['push', 'pr'], is data.
  ['pushes', (text) => /\bgit\.\w+\(/.test(text) && /\[\s*'(?:push|send-pack|http-push)'\s*,/.test(text)],
  ['runs gh with arguments that write', (text) => /\bgh\(/.test(text) && MUTATING.test(text)],
];

/**
 * A module's top-level declarations, each with its text read as code
 * (lexed): its name, what it calls that WRITES matches, and the names it uses.
 * A declaration's own name in its header is not a call of itself.
 *
 * @param {string} source
 * @returns {Map<string, {writes: string[], names: Set<string>, text: string}>}
 */
function declarations(source) {
  /** @type {Array<{name: string, text: string}>} */
  const found = [];
  for (const line of lexed(source).split('\n')) {
    const head = /^(?:export\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)|^(?:export\s+)?(?:const|let|var)\s+([\w$]+)/.exec(line);
    if (head) found.push({ name: head[1] ?? head[2], text: '' });
    if (found.length > 0) found[found.length - 1].text += `${line}\n`;
  }

  const names = new Set(found.map((each) => each.name));
  return new Map(
    found.map(({ name, text }) => {
      const body = text.replace(/function\s*\*?\s*[\w$]+\s*\(/, 'function (');
      const used = new Set([...unquoted(body).matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\b/g)].map((match) => match[1]).filter((word) => word !== name && names.has(word)));
      return [name, { writes: WRITES.filter(([, matches]) => matches(body)).map(([what]) => what), names: used, text: body }];
    }),
  );
}

/**
 * What a command module's action reaches: the writes of every declaration
 * the names lead to, ACTIONS aside — `run` names it to dispatch, not to run
 * every action.
 *
 * @param {Map<string, {writes: string[], names: Set<string>}>} declared
 * @param {string[]} start
 * @returns {string[]}
 */
function reached(declared, start) {
  const seen = new Set();
  const queue = [...start];
  while (queue.length > 0) {
    const name = /** @type {string} */ (queue.shift());
    if (seen.has(name) || name === 'ACTIONS' || !declared.has(name)) continue;
    seen.add(name);
    queue.push(...declared.get(name).names);
  }
  return [...new Set([...seen].flatMap((name) => declared.get(name).writes))];
}

/**
 * The names each action's entry in ACTIONS gives: `create` for `create,`;
 * `onePullRequest` and `reply` for `reply: onePullRequest(reply),`.
 *
 * @param {string} text  the ACTIONS declaration, lexed
 * @returns {Map<string, string[]>}
 */
function actionEntries(text) {
  const entries = new Map();
  for (const line of text.split('\n').slice(1)) {
    const entry = /^\s*(?:'([^']+)'|([\w$]+))\s*(?::\s*([^,]+?))?\s*,?\s*$/.exec(line);
    if (!entry) continue;
    const key = entry[1] ?? entry[2];
    entries.set(key, entry[3] === undefined ? [key] : [...entry[3].matchAll(/[A-Za-z_$][\w$]*/g)].map((match) => match[0]));
  }
  return entries;
}

describe('what the command modules call', () => {
  test('an action that reaches a write is a row, and a row reaches one', async () => {
    const rows = new Set(PDKIT_WRITES.map(keyOf));
    const problems = [];

    for (const [command, module] of Object.entries(REGISTRY)) {
      const file = join(ROOT, 'lib', 'commands', `${command}.js`);
      // `hook` and `version` are rows of REGISTRY itself, in lib/cli.js.
      if (!existsSync(file)) continue;
      const declared = declarations(await readFile(file, 'utf8'));

      /** @type {Array<[string, string[]]>} */
      const units = [];
      if (module.ACTIONS) {
        const entries = actionEntries(declared.get('ACTIONS')?.text ?? '');
        assert.deepEqual([...entries.keys()], Object.keys(module.ACTIONS), `the entries of ${command}'s ACTIONS, as read here`);
        for (const [action, names] of entries) units.push([`${command} ${action}`, ['run', ...names]]);
      } else {
        units.push([command, ['run']]);
      }

      for (const [key, start] of units) {
        const writes = reached(declared, start);
        if (writes.length > 0 && !rows.has(key)) problems.push(`pdkit ${key} ${writes.join(', ')}, and is no row of PDKIT_WRITES`);
        if (writes.length === 0 && rows.has(key)) problems.push(`pdkit ${key} is a row of PDKIT_WRITES, and reaches none of the writes read here`);
      }
    }

    assert.deepEqual(problems, []);
  });

  // Every function in lib/ whose own calls write, by module. A command's are
  // the rows above; the rest, each with why it is no command of its own.
  const CALLERS = {
    'lib/commands/gate.js': { open: ['opens a consent token'] },
    'lib/commands/publish.js': { run: ['opens a consent token', 'opens a pull request', 'pushes'] },
    'lib/commands/pr.js': {
      create: ['opens a pull request'],
      supersede: ['closes a pull request on GitHub'],
      reply: ['replies on a review thread on GitHub'],
    },
    // Called by `pr create` and `publish`, and by nothing else.
    'lib/publishing.js': { openPullRequest: ['opens a pull request on GitHub'] },
    // The three that write, each checking its token itself.
    'lib/gh.js': {
      createPullRequest: ['runs gh with arguments that write'],
      closeSuperseded: ['runs gh with arguments that write'],
      replyToThread: ['runs gh with arguments that write'],
    },
    // The gate self-test: a token in the throwaway home it removes after, for
    // the probes it hands the hook and never runs.
    'lib/doctor.js': { selftestToken: ['opens a consent token'] },
  };

  test('every function in lib/ that writes is one looked at', async () => {
    /** @type {Record<string, Record<string, string[]>>} */
    const found = {};
    for (const file of await sources(join(ROOT, 'lib'))) {
      const name = relative(ROOT, file).split(sep).join('/');
      for (const [declaration, { writes }] of declarations(await readFile(file, 'utf8'))) {
        if (writes.length > 0) (found[name] ??= {})[declaration] = writes;
      }
    }

    assert.deepEqual(found, CALLERS);
  });

  test('openPullRequest is reached through pr create and publish alone', async () => {
    for (const file of await sources(join(ROOT, 'lib'))) {
      const name = relative(ROOT, file).split(sep).join('/');
      if (name === 'lib/commands/support.js') continue; // re-exports it, for the two
      for (const [declaration, { text }] of declarations(await readFile(file, 'utf8'))) {
        if (/\bopenPullRequest\b/.test(unquoted(text)) && declaration !== 'openPullRequest') {
          assert.ok(['lib/commands/pr.js create', 'lib/commands/publish.js run'].includes(`${name} ${declaration}`), `${name} ${declaration} names openPullRequest`);
        }
      }
    }
  });

  // gate.open and gh's three writes are read where they are called against
  // the module's namespace: imported by name, or under another namespace, a
  // call of them would read as a call of a local function.
  test('gate.js and gh.js are imported as gate and gh, and their writes never by name', async () => {
    const WATCHED = {
      [join(ROOT, 'lib', 'gate.js')]: { namespace: 'gate', writes: ['open'] },
      [join(ROOT, 'lib', 'gh.js')]: { namespace: 'gh', writes: ['createPullRequest', 'closeSuperseded', 'replyToThread'] },
    };
    const problems = [];
    for (const file of await sources(join(ROOT, 'lib'))) {
      const name = relative(ROOT, file).split(sep).join('/');
      const text = lexed(await readFile(file, 'utf8'));
      for (const [, imported, from] of text.matchAll(/^import\s+(.+?)\s+from\s+'([^']+)';/gms)) {
        const watched = WATCHED[join(dirname(file), from)];
        if (!watched) continue;
        const namespace = /^\*\s+as\s+([\w$]+)$/.exec(imported);
        if (namespace && namespace[1] !== watched.namespace) problems.push(`${name} imports ${from} as ${namespace[1]}`);
        const named = /\{([^}]*)\}/.exec(imported)?.[1].split(',').map((word) => word.trim().split(/\s+as\s+/)[0]) ?? [];
        for (const word of named.filter((each) => watched.writes.includes(each))) problems.push(`${name} imports ${word} from ${from} by name`);
      }
    }
    assert.deepEqual(problems, []);
  });
});

/** Every .js file under a directory. */
async function sources(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await sources(path)));
    else if (entry.name.endsWith('.js')) found.push(path);
  }
  return found.sort();
}

// The gate knows pdkit by the names it is started by. The package declares no
// bin, so `npx opencode-pdkit` starts no pdkit; one it declared later is a
// name the gate has to read.
describe('the names pdkit is installed under', () => {
  test('are the names the gate reads as pdkit', async () => {
    const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
    const bins = typeof pkg.bin === 'string' ? [pkg.name] : Object.keys(pkg.bin ?? {});
    const files = (await readdir(join(ROOT, 'bin'))).filter((entry) => !entry.startsWith('.'));

    for (const name of [...bins, ...files]) assert.ok(NAMES.includes(name.toLowerCase()), `${name} starts pdkit, and the gate does not read it as pdkit`);
  });
});
