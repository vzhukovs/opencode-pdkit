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

// Structural invariants from section 2.2 of the specification.
//
// These are not behavior tests. They are the guards on two properties that
// nothing else can check, because both are about what the code is *allowed to
// contain* rather than what it does when run. A second writer of state.json or
// a second copy of the hook table would not fail any behavior test — it would
// pass every one of them, right up until the two copies disagreed.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, posix, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const LIB = fileURLToPath(new URL('../lib/', import.meta.url));
const ROOT = fileURLToPath(new URL('../', import.meta.url));

/**
 * Drop comments, so an invariant stated in prose is not mistaken for a
 * violation of itself. Several modules explain why they must not touch
 * state.json, and saying so is the opposite of the problem.
 *
 * @param {string} source
 * @returns {string}
 */
function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

/**
 * Every .js file under lib/, with its path relative to lib/.
 *
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {Promise<Array<{name: string, source: string, code: string}>>}
 */
async function modules(dir = LIB, prefix = '') {
  const found = [];

  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...(await modules(join(dir, entry.name), relative)));
      continue;
    }
    if (!entry.name.endsWith('.js')) continue;

    const source = await readFile(join(dir, entry.name), 'utf8');
    found.push({ name: relative, source, code: code(source) });
  }

  return found;
}

/**
 * The files beside a skill's SKILL.md, by their path under skills/<name>/.
 * Only SKILL.md is registered, as the command (opencode/commands.js); a file
 * beside it holds a branch of the skill that only some runs take — a route, a
 * mode, a failure path — which the body points to. Dotfiles are left out: a
 * `.DS_Store` is the file browser's, and npm does not pack it.
 *
 * @param {string} name   the skill's directory under skills/
 * @param {string} [prefix]
 * @returns {Promise<string[]>} sorted, `/`-separated
 */
async function besideSkill(name, prefix = '') {
  const found = [];
  for (const entry of await readdir(join(ROOT, 'skills', name, prefix), { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...(await besideSkill(name, relative)));
    else if (relative !== 'SKILL.md') found.push(relative);
  }
  return found.sort();
}

describe('section 2.2, invariant 1: lib/state.js is the only writer of state.json', () => {
  test('no other module names the file in code', async () => {
    const offenders = (await modules())
      .filter((module) => module.name !== 'state.js')
      .filter((module) => module.code.includes('state.json'))
      .map((module) => module.name);

    assert.deepEqual(
      offenders,
      [],
      `these modules name state.json: ${offenders.join(', ')}. The transition table is what makes ` +
        '"the gate only opens from preflight-green" a property of the system rather than a promise; ' +
        'a second writer makes it a promise again.',
    );
  });

  test('and it does not export a general-purpose mutator', async () => {
    const state = await import('../lib/state.js');
    for (const name of ['save', 'write', 'update', 'set', 'patch']) {
      assert.equal(typeof state[name], 'undefined', `lib/state.js exports "${name}"`);
    }
  });
});

describe('section 2.2, invariant 3: a verification is produced, never supplied', () => {
  test('only lib/slice.js names slices.json in code', async () => {
    const offenders = (await modules())
      .filter((module) => module.name !== 'slice.js')
      .filter((module) => module.code.includes('slices.json'))
      .map((module) => module.name);

    assert.deepEqual(
      offenders,
      [],
      `these modules name slices.json: ${offenders.join(', ')}. The Standalone column is rendered from that ` +
        'file, so a second writer is a way to type a green tick for a build that never ran.',
    );
  });

  test('and it exports no way to write one in', async () => {
    const slice = await import('../lib/slice.js');

    for (const name of ['save', 'write', 'store', 'setVerification', 'update']) {
      assert.equal(typeof slice[name], 'undefined', `lib/slice.js exports "${name}"`);
    }
  });
});

describe('section 2.2, invariant 2: the journal is append-only', () => {
  test('lib/journal.js opens files only for appending', async () => {
    const source = (await modules()).find((module) => module.name === 'journal.js').code;

    assert.equal(source.includes('writeFile'), false, 'journal.js uses writeFile, which truncates');
    assert.equal(source.includes('unlink'), false, 'journal.js deletes files');
    assert.match(source, /appendFile/);
  });
});

describe('the hook table has one owner', () => {
  test('only lib/hooks/events.js declares the event map', async () => {
    const offenders = (await modules())
      .filter((module) => module.name !== 'hooks/events.js')
      .filter((module) => /HOOK_HANDLERS\s*=/.test(module.code))
      .map((module) => module.name);

    assert.deepEqual(offenders, [], `these modules redeclare HOOK_HANDLERS: ${offenders.join(', ')}`);
  });

  test('every registered event resolves to a module that exists', async () => {
    const { HOOK_HANDLERS } = await import('../lib/hooks/events.js');
    const present = new Set((await modules()).map((module) => module.name));

    for (const [event, handler] of Object.entries(HOOK_HANDLERS)) {
      assert.ok(present.has(`hooks/${handler}`), `${event} -> lib/hooks/${handler} does not exist`);
    }
  });

  // The gate must not be switchable off by a module that fails to load. Every
  // other event may fail open; this one may not, and the difference is one
  // entry in a list that is easy to edit without noticing what it decides.
  test('pre-bash fails closed', async () => {
    const { FAIL_CLOSED, HOOK_HANDLERS } = await import('../lib/hooks/events.js');

    assert.ok(FAIL_CLOSED.includes('pre-bash'), 'pre-bash guards upstream writes and must fail closed');
    for (const event of FAIL_CLOSED) {
      assert.ok(event in HOOK_HANDLERS, `FAIL_CLOSED names "${event}", which is not a registered event`);
    }
  });

  // The plugin registers the events of the table: its own table says only
  // where in Open Code each one stands. An event there and not in the table
  // is never run; one in the table and not there is never registered.
  // test/opencode-wiring.test.js runs each from its points to its module.
  test('the plugin stands every event of the table somewhere in Open Code, and no other', async () => {
    const { HOOK_HANDLERS } = await import('../lib/hooks/events.js');
    const { WIRING } = await import('../opencode/bridge/hooks.js');

    assert.deepEqual(Object.keys(WIRING).sort(), Object.keys(HOOK_HANDLERS).sort());
    for (const [event, rows] of Object.entries(WIRING)) assert.ok(rows.length > 0, `${event} stands nowhere`);
  });

  // A second map from an event to a module is how Claude Code's hooks.json
  // and the table had to be held to each other by a check: the plugin keeps
  // none, and runs every event by the table's.
  test('and keeps no map of its own from an event to a module', async () => {
    const { HOOK_HANDLERS } = await import('../lib/hooks/events.js');
    const offenders = [];
    for (const module of await modules(join(ROOT, 'opencode'), 'opencode')) {
      for (const handler of new Set(Object.values(HOOK_HANDLERS))) {
        if (module.code.includes(handler)) offenders.push(`${module.name} names ${handler}`);
      }
    }

    assert.deepEqual(offenders, [], `the server part names handler modules:\n  ${offenders.join('\n  ')}`);
  });
});

// The other half of the same failure, and the half that actually happened.
//
// Once a session finished a plan review and told the user to run
// `/pd:implement <n>`. There is no such skill. It was not invented from
// nothing: every skill in the chain ended on a `pdkit state --to` call and named
// nothing after it, while what the machine printed was `next: implemented` — a
// STATE. Seven of the eight states in the chain are spelled like the command
// that reaches them, so the eighth gets guessed, and the guess is wrong at
// exactly the one place the two vocabularies diverge.
//
// Two properties are pinned here, because neither is visible in any behavior
// test: that every `/pd:x` written down is a command the plugin registers, and
// that every state a person can be standing in says what to run from it.
describe('the handoff between skills', () => {
  /**
   * The skills a person can run, as the plugin registers them: `/pd:<name>`
   * for each skills/<name>/SKILL.md (opencode/commands.js). A directory with
   * no SKILL.md registers nothing, so a `/pd:` that names it names nothing.
   */
  async function skillNames() {
    const { skillNames: registered } = await import('../opencode/commands.js');
    return registered(ROOT);
  }

  /**
   * A path under one of the plugin's directories a session reads from — the
   * knowledge base, the templates it fills, and the skill and agent files that
   * hand off to each other — either right after a placeholder and a slash or
   * where nothing before it continues a path. Any placeholder is taken, not
   * only ROOT_TOKEN: one the registrars do not spell out reaches the model as
   * written, and the path after it is then no reference to anything.
   */
  const PLUGIN_PATH = /(?:(\$\{[^}\s]*\}|\$\w+)\/|(?<![\w./-]))((?:knowledge|templates|skills|agents)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*(?:\.md)?)/g;

  test('every /pd:<skill> named anywhere is a command the plugin registers', async () => {
    // The pattern below is what a person types: `/`, the prefix the plugin
    // gives every command, the skill's name. It is decision D6 of the
    // migration, and a registrar that named the commands otherwise would leave
    // every `/pd:` below pointing at nothing while this test still passed.
    const { PREFIX } = await import('../opencode/commands.js');
    assert.equal(PREFIX, 'pd:', `the plugin registers its commands as /${PREFIX}<skill>, and the pattern below looks for /pd:<skill>`);

    const known = new Set(await skillNames());
    // Prose is included rather than only code spans, unlike the `pdkit` test
    // below, and the difference is the point: `/pd:x` is never English, so any
    // occurrence is a reference. The cost is that a document cannot quote a
    // wrong name while explaining it — which this test enforced on section 1
    // the day it was written, and the section was reworded rather than
    // exempted. CHANGELOG.md is deliberately absent: its job is to record
    // mistakes verbatim, including the names of commands that never existed.
    // A file beside a SKILL.md is the same skill's text, read by the run that
    // follows the pointer to it, and is held the same way.
    const files = [
      ...(await skillNames()).map((name) => join(ROOT, 'skills', name, 'SKILL.md')),
      ...(
        await Promise.all(
          (await skillNames()).map(async (name) =>
            (await besideSkill(name)).filter((file) => file.endsWith('.md')).map((file) => join(ROOT, 'skills', name, file)),
          ),
        )
      ).flat(),
      ...(
        await Promise.all(
          ['architecture', 'configuration', 'specification', 'workflows'].map(async (dir) =>
            (await readdir(join(ROOT, 'docs', dir), { recursive: true }))
              .filter((name) => name.endsWith('.md'))
              .map((name) => join(ROOT, 'docs', dir, name)),
          ),
        )
      ).flat(),
      join(ROOT, 'README.md'),
    ];

    const problems = [];
    for (const file of files) {
      const text = await readFile(file, 'utf8');
      for (const [, name] of text.matchAll(/\/pd:([a-z][a-z0-9-]*)/g)) {
        if (!known.has(name)) problems.push(`${file.slice(ROOT.length)}: /pd:${name}`);
      }
    }

    assert.deepEqual(problems, [], `these name commands the plugin does not register:\n  ${problems.join('\n  ')}`);
  });

  test('every plugin file an agent or skill names is reached from the plugin root', async () => {
    // Agents and skills run in the podman-desktop checkout, not in this one, so
    // a bare `knowledge/maintainer-rules.md` resolves against the wrong tree.
    // Once the implementer looked for it there, found nothing, and wrote
    // two tasks without the maintainer's rules. Open Code has no
    // variable for the plugin's directory. A prompt names it the way Claude
    // Code expanded it, ${CLAUDE_PLUGIN_ROOT}, which is now the plugin's own
    // placeholder (ROOT_TOKEN), and the registrars put the absolute root in
    // its place in the body of every agent, command and skill they register
    // (opencode/agents.js, opencode/commands.js). That prefix is the only
    // spelling that reaches the file wherever the plugin is installed, and
    // only in the body: the frontmatter goes to Open Code as written, as does
    // a plugin file the model reads for itself — a file beside a SKILL.md
    // among them, which the test after this one holds to naming none. The
    // directories are those of PLUGIN_PATH. Paths inside podman-desktop
    // (`packages/…`, `tests/…`) have none of these roots, so they are not
    // caught here.
    const { ROOT_TOKEN, readPrompt, spellRoot } = await import('../opencode/prompts.js');
    const root = resolve(ROOT); // as the registrars take it
    const agents = (await readdir(join(ROOT, 'agents'))).filter((name) => name.endsWith('.md')).map((name) => join(ROOT, 'agents', name));
    const skills = (await skillNames()).map((name) => join(ROOT, 'skills', name, 'SKILL.md'));

    const problems = [];
    for (const file of [...agents, ...skills]) {
      const name = file.slice(ROOT.length);
      const text = await readFile(file, 'utf8');
      const { data, body } = readPrompt(text) ?? { data: {}, body: text };

      for (const [whole] of JSON.stringify(data).matchAll(PLUGIN_PATH)) {
        problems.push(`${name}: ${whole} is in the frontmatter, which no registrar spells out`);
      }
      for (const [whole, placeholder] of body.matchAll(PLUGIN_PATH)) {
        if (placeholder === undefined) {
          problems.push(`${name}: ${whole} has no ${ROOT_TOKEN}/ prefix`);
          continue;
        }
        if (placeholder !== ROOT_TOKEN) {
          problems.push(`${name}: ${whole} starts with ${placeholder}; the registrars spell out ${ROOT_TOKEN} and leave this as written`);
          continue;
        }
        try {
          await stat(spellRoot(whole, root));
        } catch {
          problems.push(`${name}: ${whole} does not exist`);
        }
      }
    }

    assert.deepEqual(problems, [], `these references do not resolve from a podman-desktop checkout:\n  ${problems.join('\n  ')}`);
  });

  // A skill keeps inline what every run of it takes, and a section only some
  // runs reach — a route, a mode such as an amendment or a delta round, a
  // failure path — in a file beside its SKILL.md. The heading stays in the
  // body, and under it the condition, then `read
  // ${CLAUDE_PLUGIN_ROOT}/skills/<name>/<file>.md and follow it`: the wording
  // of that line is what decides whether a run reads the file. Only SKILL.md
  // becomes a command (opencode/commands.js), so a file no pointer names is a
  // branch no run reaches, and a pointer to a file that is not there sends the
  // run that meets its condition nowhere.
  test('every file beside a SKILL.md is one its body points to, and every pointer finds its file', async () => {
    const { ROOT_TOKEN, readPrompt } = await import('../opencode/prompts.js');

    const problems = [];
    for (const name of await skillNames()) {
      const { body } = readPrompt(await readFile(join(ROOT, 'skills', name, 'SKILL.md'), 'utf8')) ?? { body: '' };
      const prefix = `${ROOT_TOKEN}/skills/${name}/`;
      const named = new Set(
        body
          .split(prefix)
          .slice(1)
          .map((rest) => /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?/.exec(rest)?.[0] ?? rest.slice(0, 20))
          .filter((file) => file !== 'SKILL.md'),
      );
      const beside = await besideSkill(name);
      for (const file of beside) {
        if (!named.has(file)) problems.push(`skills/${name}/${file}: the body of its SKILL.md names it nowhere as ${prefix}${file}`);
      }
      for (const file of named) {
        if (!beside.includes(file)) problems.push(`skills/${name}/SKILL.md: points to ${prefix}${file}, which is not there`);
      }
    }

    assert.deepEqual(problems, [], `the files beside each SKILL.md and the pointers in its body disagree:\n  ${problems.join('\n  ')}`);
  });

  // A file beside a SKILL.md reaches the model as written: the registrars
  // spell out the plugin's root, and put in what was typed, in the bodies they
  // register and nowhere else (opencode/prompts.js, opencode/commands.js).
  // There a ${CLAUDE_PLUGIN_ROOT}/ arrives unresolved and a $ARGUMENTS
  // unfilled, and a bare `templates/…` resolves against the podman-desktop
  // checkout, the wrong tree. So a section that names a plugin file keeps that
  // line in the body, where the root is spelled out, and the file beside it
  // names none. A shell's own `$PDKIT_HOME` is the shell's to fill, and stays.
  test('a file beside a SKILL.md names no plugin file and carries no placeholder', async () => {
    const problems = [];
    for (const name of await skillNames()) {
      for (const file of (await besideSkill(name)).filter((each) => each.endsWith('.md'))) {
        const text = await readFile(join(ROOT, 'skills', name, file), 'utf8');
        for (const [whole] of text.matchAll(PLUGIN_PATH)) {
          problems.push(`skills/${name}/${file}: ${whole} names a plugin file; the line belongs in the body of its SKILL.md`);
        }
        for (const [whole] of text.matchAll(/\$\{CLAUDE_[A-Z_]+\}|\$ARGUMENTS\b/g)) {
          problems.push(`skills/${name}/${file}: ${whole} reaches the model as written, unfilled`);
        }
      }
    }

    assert.deepEqual(problems, [], `these reach the model as written, read from a podman-desktop checkout:\n  ${problems.join('\n  ')}`);
  });

  test('every state names what to run from it, and it is a real skill', async () => {
    const { ADVANCES, TRANSITIONS, nextStep } = await import('../lib/state.js');
    const known = new Set(await skillNames());

    for (const state of Object.keys(TRANSITIONS)) {
      assert.ok(state in ADVANCES, `ADVANCES says nothing about "${state}" — a state with no next step is where a command gets guessed`);

      const skill = ADVANCES[state];
      if (skill !== null) assert.ok(known.has(skill), `ADVANCES sends "${state}" to /pd:${skill}, which is not a skill`);

      // Terminal states are the only ones allowed to answer nothing, plus the
      // two whose next move is a person's decision rather than a command.
      const terminal = (TRANSITIONS[state] ?? []).length === 0;
      const step = nextStep({ issue: 1, state, route: null });
      if (!terminal) assert.ok(step, `nothing to run from "${state}"`);
      else assert.equal(step, null, `"${state}" is terminal and should offer nothing`);
    }
  });

  test('the quickfix route is not sent into planning', async () => {
    const { nextStep } = await import('../lib/state.js');

    // The one answer that depends on the route. Sending a quickfix to /pd:plan
    // is what `pdkit issue escalate` exists to undo, and it would be handed out
    // by the machine rather than chosen by anybody.
    assert.equal(nextStep({ issue: 42, state: 'triaged', route: 'quickfix' }), '/pd:quickfix 42');
    assert.equal(nextStep({ issue: 42, state: 'triaged', route: 'standard' }), '/pd:plan 42');
  });

  test('plan-approved names exec, which is the state name that is not the command name', async () => {
    const { nextStep } = await import('../lib/state.js');

    // The regression this whole describe block exists for.
    assert.equal(nextStep({ issue: 18832, state: 'plan-approved', route: 'standard' }), '/pd:exec 18832');
  });
});

// Section 1 draws the machine for a person reading it in a terminal, and
// nothing held the drawing to the code: it came to draw an edge the machine
// did not have, to leave out edges it had, and to show a phase that moves no
// state as if it led to one. So the edges are also a table under the drawing,
// a row per edge with what takes it, and the table is what is held: a row for
// every edge of TRANSITIONS and for no other, so an edge added to the machine
// without its row fails here by name, and so does a row left behind by an
// edge removed. The drawing is held only to naming every state, which is cheap
// and catches a state left out of it.
describe('section 1 names every edge of the machine', () => {
  const SECTION = join(ROOT, 'docs', 'specification', '01-domain-model.md');
  const DRAWING = '## The state machine';
  const TABLE = '### Every edge, and what takes it';

  /**
   * The lines under a heading, up to the next heading of any level; null when
   * the heading is not there. Fenced blocks are read through, so a line in one
   * that starts with `#` does not end the section.
   *
   * @param {string} text
   * @param {string} heading
   * @returns {string[]|null}
   */
  function under(text, heading) {
    const lines = text.split('\n');
    const start = lines.indexOf(heading);
    if (start === -1) return null;
    const found = [];
    let fenced = false;
    for (const line of lines.slice(start + 1)) {
      if (line.startsWith('```')) fenced = !fenced;
      if (!fenced && /^#{1,6} /.test(line)) break;
      found.push(line);
    }
    return found;
  }

  test('the table has a row for every edge of TRANSITIONS, and none for an edge it does not have', async () => {
    const { TRANSITIONS } = await import('../lib/state.js');
    const lines = under(await readFile(SECTION, 'utf8'), TABLE);
    assert.ok(lines, `docs/specification/01-domain-model.md has no heading "${TABLE}", which the table of edges stands under`);

    // The header row, the row of dashes under it, then a row per edge, its
    // first two cells the state it leaves and the state it enters. A `\|`
    // inside a cell is the cell's own text.
    const rows = lines.filter((line) => line.startsWith('|'));
    assert.match(rows[1] ?? '', /^\|(?:\s*:?-+:?\s*\|)+\s*$/, `no table under "${TABLE}"`);
    const listed = rows.slice(2).map((row) => {
      const [from, to] = row
        .split(/(?<!\\)\|/)
        .slice(1, 3)
        .map((cell) => cell.replace(/`/g, '').trim());
      return `${from} -> ${to}`;
    });

    const edges = Object.entries(TRANSITIONS).flatMap(([from, targets]) => targets.map((to) => `${from} -> ${to}`));
    const found = {
      missing: edges.filter((edge) => !listed.includes(edge)),
      extra: listed.filter((edge) => !edges.includes(edge)),
      twice: listed.filter((edge, index) => listed.indexOf(edge) !== index),
    };

    assert.deepEqual(
      found,
      { missing: [], extra: [], twice: [] },
      `the table of edges in section 1 and TRANSITIONS in lib/state/machine.js disagree:\n` +
        `  missing from the table: ${found.missing.join(', ') || 'none'}\n` +
        `  in the table, not in the machine: ${found.extra.join(', ') || 'none'}\n` +
        `  listed twice: ${found.twice.join(', ') || 'none'}`,
    );
  });

  // The last column says whether lib/state/entry.js holds the move beyond the
  // edge, and nothing held it there: the move to `abandoned` came to take a
  // reason while its rows still said "—". Held both ways against what each
  // rule says it applies to, asked of a record on every route and on none,
  // since the redo route's rule reads the route: a rule for an edge whose row
  // says "—" fails here by name, and so does a row naming a rule for an edge
  // no rule is about. What the column says of the rule stays prose.
  test('the column of entry rules says "—" exactly where no rule of lib/state/entry.js applies', async () => {
    const { ROUTES } = await import('../lib/state.js');
    const { ENTRY_RULES } = await import('../lib/state/entry.js');
    const lines = under(await readFile(SECTION, 'utf8'), TABLE);
    assert.ok(lines, `docs/specification/01-domain-model.md has no heading "${TABLE}", which the table of edges stands under`);

    const rows = lines
      .filter((line) => line.startsWith('|'))
      .slice(2)
      .map((row) => {
        const [from, to, , rule] = row
          .split(/(?<!\\)\|/)
          .slice(1, 5)
          .map((cell) => cell.trim());
        return { from: from.replace(/`/g, ''), to: to.replace(/`/g, ''), says: rule !== '—' };
      });
    assert.ok(rows.length > 0, `no rows under "${TABLE}"`);

    const wrong = rows
      .filter(({ from, to, says }) => {
        const held = [null, ...ROUTES].some((route) =>
          ENTRY_RULES.some((rule) => rule.applies({ from, to, record: /** @type {any} */ ({ issue: 1, state: from, route, history: [] }) })),
        );
        return held !== says;
      })
      .map(({ from, to, says }) => `${from} -> ${to}: ${says ? 'names a rule, and none applies' : 'says "—", and a rule applies'}`);

    assert.deepEqual(wrong, [], `the column of entry rules in section 1 and ENTRY_RULES in lib/state/entry.js disagree:\n  ${wrong.join('\n  ')}`);
  });

  test('the drawing names every state', async () => {
    const { TRANSITIONS } = await import('../lib/state.js');
    const lines = under(await readFile(SECTION, 'utf8'), DRAWING);
    assert.ok(lines, `docs/specification/01-domain-model.md has no heading "${DRAWING}"`);

    // The first fenced block under the heading. A state counts where the
    // drawing places it, as a node: first on a line, or where an arrow points
    // at it. Anywhere else it is a word of a label or of the legend, and `new`
    // is an ordinary one. It is read whole, so `sliced` is not found in
    // `slices-approved`.
    const open = lines.findIndex((line) => line.startsWith('```'));
    const close = lines.findIndex((line, index) => index > open && line.startsWith('```'));
    assert.ok(open !== -1 && close !== -1, `no drawing under "${DRAWING}"`);
    const drawing = lines.slice(open + 1, close).join('\n');

    const absent = Object.keys(TRANSITIONS).filter((state) => !new RegExp(`(?:^[ \\t]*|► )${state}(?![\\w-])`, 'm').test(drawing));
    assert.deepEqual(absent, [], `the drawing of the machine in section 1 leaves out: ${absent.join(', ')}`);
  });
});

// Section 13 and the README each say which commands have not run in Open Code
// on a real model, as a count and a list, and the README mirrors the section.
// Each is moved by a journal entry, by hand, in two files, and the counts
// around it had drifted before: so the two lists name the same commands,
// each count is the number its list names, and "of the twenty-two" is the
// number of skills that are commands, the ones a person types rather than
// those the model loads by meaning. Which command has run is the journal's to
// say, and stays prose.
describe('section 13 and the README count the same commands not run on a real model', () => {
  const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'twenty-one', 'twenty-two', 'twenty-three', 'twenty-four', 'twenty-five', 'twenty-six', 'twenty-seven', 'twenty-eight', 'twenty-nine', 'thirty'];

  /**
   * The bullet `- **<n> of the <m> commands** — <list> — …` of a file: its
   * two counts as numbers, -1 for a word not in WORDS, and the commands its
   * list names, in order.
   *
   * @param {string} file relative to the repository root
   */
  async function notRun(file) {
    const text = await readFile(join(ROOT, file), 'utf8');
    const found = /^- \*\*([A-Za-z-]+) of the ([a-z-]+) commands\*\* — ([\s\S]*?) — /m.exec(text);
    assert.ok(found, `${file} has no bullet "- **<n> of the <m> commands** — <the commands> — …"`);
    return {
      count: WORDS.indexOf(found[1].toLowerCase()),
      of: WORDS.indexOf(found[2]),
      named: [...found[3].matchAll(/`\/pd:([a-z][a-z0-9-]*)`/g)].map((match) => match[1]),
    };
  }

  test('both name the same commands, as many as each says, of as many as there are', async () => {
    const commands = [];
    for (const name of await readdir(join(ROOT, 'skills'))) {
      const skill = await readFile(join(ROOT, 'skills', name, 'SKILL.md'), 'utf8').catch(() => null);
      if (skill && /^disable-model-invocation: true$/m.test(skill.split(/^---$/m)[1] ?? '')) commands.push(name);
    }
    assert.ok(commands.length > 0, 'no skill under skills/ is a command');

    const status = await notRun('docs/specification/13-status.md');
    const readme = await notRun('README.md');
    assert.deepEqual(readme.named, status.named, 'the README and section 13 name different commands as not run on a real model');

    for (const [file, found] of /** @type {const} */ ([
      ['docs/specification/13-status.md', status],
      ['README.md', readme],
    ])) {
      assert.equal(found.count, found.named.length, `${file} counts ${found.count} commands and names ${found.named.length}`);
      assert.equal(found.of, commands.length, `${file} counts the commands out of ${found.of}, and ${commands.length} skills are commands`);
      assert.deepEqual(found.named.filter((name) => !commands.includes(name)), [], `${file} names a command that is not one`);
    }
  });
});

// The cheat sheet, the bug-fix workflow and the two lists of models each draw
// the standard cycle, and three of them came to draw /pd:preflight between
// /pd:slice and /pd:pr, a step the machine never names there: after the
// graph's approval `pdkit next` names /pd:pr, whose own step is preflight,
// and /pd:preflight is a step of the quickfix route alone. So in each drawing
// what follows /pd:slice is what nextSkill names from `slices-approved`, and
// /pd:preflight is not drawn. A drawing is the first fenced block after the
// line its marker is in.
describe('every drawing of the standard cycle goes on from /pd:slice where pdkit next does', () => {
  const DRAWINGS = [
    ['CHEAT_SHEET.md', '## The cycle'],
    ['docs/workflows/01-bug-fix.md', '# 1. A bug fix'],
    ['docs/workflows/01-bug-fix.md', 'What you type, session by session'],
    ['docs/workflows/reference/sessions.md', 'one cycle runs like this:'],
    ['docs/workflows/README.md', 'and in one cycle the model changes here'],
  ];

  /**
   * The commands a drawing names, in order: each line that starts with one or
   * more `/pd:<name>`, comma-separated.
   *
   * @param {string} file
   * @param {string} marker
   * @returns {Promise<string[]>}
   */
  async function drawn(file, marker) {
    const lines = (await readFile(join(ROOT, file), 'utf8')).split('\n');
    const at = lines.findIndex((line) => line.includes(marker));
    assert.ok(at !== -1, `${file} has no line with "${marker}"`);
    const open = lines.findIndex((line, index) => index > at && line.startsWith('```'));
    const close = lines.findIndex((line, index) => index > open && line.startsWith('```'));
    assert.ok(open !== -1 && close !== -1, `${file} has no drawing after "${marker}"`);
    return lines.slice(open + 1, close).flatMap((line) => {
      const head = /^\s*(\/pd:[a-z][a-z0-9-]*(?:,\s*\/pd:[a-z][a-z0-9-]*)*)/.exec(line);
      return head ? head[1].split(/,\s*/).map((command) => command.slice('/pd:'.length)) : [];
    });
  }

  test('what follows /pd:slice is the skill named after the approval, and /pd:preflight is not drawn', async () => {
    const { nextSkill } = await import('../lib/state.js');
    const after = nextSkill(/** @type {any} */ ({ issue: 1, state: 'slices-approved', route: 'standard', history: [] }));

    const problems = [];
    for (const [file, marker] of DRAWINGS) {
      const commands = await drawn(file, marker);
      const slice = commands.indexOf('slice');
      if (slice === -1) problems.push(`${file} (${marker}): /pd:slice is not drawn`);
      else if (commands[slice + 1] !== after) problems.push(`${file} (${marker}): /pd:slice is followed by /pd:${commands[slice + 1]}, and pdkit next names /pd:${after}`);
      if (commands.includes('preflight')) problems.push(`${file} (${marker}): /pd:preflight is drawn in the standard cycle`);
    }
    assert.deepEqual(problems, []);
  });
});

// Three places say in prose which states a reply token is issued from, and all
// three named two of the three: `merged` went onto the list when a reviewer
// asked a question a week after a merge, and none of them followed. Each
// sentence is held to GATE_ELIGIBLE, and so is the push list where one stands
// beside it: the states it names are the machine's, no more and no fewer.
describe('the prose that names where a token is issued from names the states GATE_ELIGIBLE has', () => {
  const PLACES = [
    { file: 'docs/specification/06-hooks.md', kind: 'push', pattern: /`--kind push` \(per branch, only from ([^)]*)\)/ },
    { file: 'docs/specification/06-hooks.md', kind: 'reply', pattern: /`--kind reply` \(per PR, from ([^)]*)\)/ },
    { file: 'docs/specification/04-contracts/pr-sync.md', kind: 'reply', pattern: /--kind reply`, eligible from ([^:.]*)[:.]/ },
    { file: 'defaults/config.yaml', kind: 'push', pattern: /push only from ([^,]*),/ },
    { file: 'defaults/config.yaml', kind: 'reply', pattern: /reply from ([^.]*)\./ },
  ];

  test('each sentence names the states its kind of token is issued from', async () => {
    const { GATE_ELIGIBLE, TRANSITIONS } = await import('../lib/state.js');
    const states = Object.keys(TRANSITIONS);

    const problems = [];
    for (const { file, kind, pattern } of PLACES) {
      // Read as running text: a comment's lines without their markers, every
      // line break a space.
      const text = (await readFile(join(ROOT, file), 'utf8')).replace(/\n\s*#\s*/g, ' ').replace(/\s+/g, ' ');
      const found = pattern.exec(text);
      if (!found) {
        problems.push(`${file}: no sentence naming where a ${kind} token is issued from (${pattern})`);
        continue;
      }
      const named = (found[1].match(/[a-z]+(?:-[a-z]+)*/g) ?? []).filter((word) => states.includes(word));
      const eligible = GATE_ELIGIBLE[/** @type {keyof typeof GATE_ELIGIBLE} */ (kind)];
      if ([...named].sort().join() !== [...eligible].sort().join()) {
        problems.push(`${file}: names ${named.join(', ') || 'no state'} for a ${kind} token, and GATE_ELIGIBLE has ${eligible.join(', ')}`);
      }
    }
    assert.deepEqual(problems, []);
  });
});

// The phases page says, for each phase, which subagents it dispatches: a
// heading `/pd:<name>` and under it a bullet that opens with **Dispatches**.
// Held one way: every agent that bullet names is one of the plugin's agents,
// and the phase's skill — its SKILL.md or a file beside it — names it too.
// A name in a skill does not prove a dispatch, since a skill can name an agent
// to say that it does not run; but a page naming an agent its skill never
// names is wrong whatever the skill does, and that is the drift when a skill
// stops dispatching one and the page goes on saying it does.
describe('the phases page names no agent its phase does not', () => {
  const PAGE = join(ROOT, 'docs', 'workflows', 'reference', 'phases.md');

  test('every agent a phase dispatches there is an agent, and its skill names it', async () => {
    const agents = new Set((await readdir(join(ROOT, 'agents'))).filter((name) => name.endsWith('.md')).map((name) => name.slice(0, -'.md'.length)));

    const phases = [];
    let current = null;
    for (const line of (await readFile(PAGE, 'utf8')).split('\n')) {
      if (/^#{1,3} /.test(line)) {
        const phase = /^### `\/pd:([a-z][a-z0-9-]*)`$/.exec(line);
        current = phase ? { skill: phase[1], lines: [] } : null;
        if (current) phases.push(current);
      } else current?.lines.push(line);
    }
    // Nothing read would pass as nothing named.
    assert.ok(phases.length > 0, 'docs/workflows/reference/phases.md has no heading `/pd:<name>`');

    const problems = [];
    let named = 0;
    for (const { skill, lines } of phases) {
      const start = lines.findIndex((line) => line.startsWith('- **Dispatches**'));
      if (start === -1) {
        problems.push(`/pd:${skill}: no "- **Dispatches**" bullet`);
        continue;
      }
      // The bullet and the lines it wraps onto, indented under it.
      const rest = lines.slice(start + 1);
      const end = rest.findIndex((line) => !line.startsWith('  '));
      const bullet = [lines[start], ...rest.slice(0, end === -1 ? rest.length : end)].join(' ');

      let texts;
      try {
        texts = [await readFile(join(ROOT, 'skills', skill, 'SKILL.md'), 'utf8')];
      } catch {
        problems.push(`/pd:${skill}: no skills/${skill}/SKILL.md`);
        continue;
      }
      for (const file of (await besideSkill(skill)).filter((each) => each.endsWith('.md'))) {
        texts.push(await readFile(join(ROOT, 'skills', skill, file), 'utf8'));
      }

      for (const [agent] of bullet.matchAll(/\bpd-[a-z]+(?:-[a-z]+)*/g)) {
        named += 1;
        if (!agents.has(agent)) problems.push(`/pd:${skill}: ${agent} is not an agent of the plugin`);
        else if (!texts.some((text) => text.includes(agent))) problems.push(`/pd:${skill}: ${agent}, which skills/${skill}/ names nowhere`);
      }
    }
    assert.ok(named > 0, 'no agent was read under any **Dispatches** bullet of docs/workflows/reference/phases.md');

    assert.deepEqual(problems, [], `docs/workflows/reference/phases.md says a phase dispatches what its skill does not name:\n  ${problems.join('\n  ')}`);
  });
});

// Other files cite a skill's step by its number: `/pd:pr step 9` in --help,
// `step 7 of /pd:pr` where the gate's consent is explained, `/pd:pr-sync —
// step 7` atop the file a branch of the skill moved to. A number stays right
// only while the skill keeps its numbering, and the numbering moves: /pd:pr
// gained a step 5, the review of our own pull request, and --help, three
// comments and a skill went on naming its push step 8 and its read-back step
// 6. Nothing failed; every citation of a later step just pointed one short. A number says
// nothing of what its step is, so each step cited is pinned here by the start
// of its title, and every citation found must name a pinned step: renumber a
// skill and its pins fail, naming the files that cite the step that moved. A
// citation that names the wrong step to begin with is not caught, any more
// than a wrong word is.
//
// Read: a skill named `/pd:<skill>`, then `step <k>` or `section <k>`, one
// number or several (`steps 7 and 8`, `steps 1–4`), or the same before it,
// `step <k> of /pd:<skill>`; and the first line of a file beside a SKILL.md,
// `# /pd:<skill> — <k>. <title>`, held to the title it carries. Not read: a
// citation that names the skill otherwise — "triage's section 6", "its step
// 7", "step 3 of the skill" — and a document's own numbered list, as a
// contract in docs/ has. A skill's steps are its numbered headings, or, in a
// skill with none, the numbered items at the start of a line: the first of
// each number, which is the `## Steps` list where a skill has two.
describe('a step cited by its number is the step meant', () => {
  /** Each cited step, by the start of its title in the skill. */
  const CITED = {
    pr: {
      2: 'Squash',
      5: "Upstream's review of the pull request",
      7: 'Show the user, and stop',
      8: 'Wait for explicit confirmation',
      9: 'Then, and only then',
    },
    'pr-sync': {
      '1a': 'Adopted issue, first round',
      3: 'Classify each open item',
      '4b': 'A `block` row',
      5: 'Amendments',
      6: 'Fix: the code is written by `pd-implementer`',
      7: 'Cascade',
      8: 'Preflight',
      9: 'Publish, in this order',
    },
    resume: { 3: 'Rebase, slice by slice, in merge order' },
    slice: { 3: 'The criterion' },
  };

  /**
   * A skill's numbered steps, number to title.
   *
   * @param {string} name
   * @returns {Promise<Map<string, string>>}
   */
  async function stepsOf(name) {
    const text = await readFile(join(ROOT, 'skills', name, 'SKILL.md'), 'utf8');
    const headings = [...text.matchAll(/^#{2,4} (\d+[a-z]?)\. (.+)$/gm)];
    const items = [...text.matchAll(/^(\d+[a-z]?)\. (?:\*\*)?(.+?)(?:\*\*|$)/gm)];
    const steps = new Map();
    for (const [, number, title] of headings.length > 0 ? headings : items) if (!steps.has(number)) steps.set(number, title.trim());
    return steps;
  }

  /** `7 and 8` → 7, 8; `1–4` → 1, 2, 3, 4. */
  function numbersIn(list) {
    const numbers = [];
    for (const part of list.split(/,\s*|\s+(?:and|or)\s+/)) {
      const range = /^(\d+)\s*(?:–|-|\s+to\s+)\s*(\d+)$/.exec(part.trim());
      if (!range) numbers.push(part.trim());
      else for (let k = Number(range[1]); k <= Number(range[2]); k += 1) numbers.push(String(k));
    }
    return numbers;
  }

  const SKILL = '`?/pd:([a-z][a-z0-9-]*)`?';
  const NUMBERS = String.raw`(\d+[a-z]?(?:(?:,\s*|\s+(?:and|or|to)\s+|\s*[–-]\s*)\d+[a-z]?)*)`;
  const AFTER = new RegExp(String.raw`${SKILL}(?:'s)?,?\s+(?:—\s+)?(?:steps?|sections?)\s+${NUMBERS}\b`, 'gi');
  const BEFORE = new RegExp(String.raw`\b(?:steps?|sections?)\s+${NUMBERS}\s+of\s+(?:the\s+)?${SKILL}`, 'gi');

  /**
   * Every citation of a step by number in what the plugin ships and
   * documents, as `{file, skill, step, as}`; and the titled first lines of
   * the files beside a SKILL.md, as `{file, skill, step, title}`.
   */
  async function citations() {
    const files = [];
    for (const [dir, suffix] of [['lib', '.js'], ['opencode', '.js'], ['skills', '.md'], ['agents', '.md'], ['docs', '.md'], ['templates', '.md'], ['knowledge', '.md'], ['defaults', '.yaml']]) {
      for (const name of await readdir(join(ROOT, dir), { recursive: true })) if (name.endsWith(suffix)) files.push(`${dir}/${name.split(sep).join('/')}`);
    }
    files.push('README.md', 'CHEAT_SHEET.md', 'CONTRIBUTING.md');

    const found = [];
    for (const file of files) {
      const raw = await readFile(join(ROOT, file), 'utf8');
      // One line, so a citation wrapped across two is read whole: a comment's
      // `//`, ` * ` or `#` at the start of the next line goes with the break.
      const text = raw.replace(/\n[ \t]*(?:\/\/|\*(?!\*)|#+(?= ))?[ \t]*/g, ' ');
      for (const [as, skill, list] of text.matchAll(AFTER)) for (const step of numbersIn(list)) found.push({ file, skill, step, as });
      for (const [as, list, skill] of text.matchAll(BEFORE)) for (const step of numbersIn(list)) found.push({ file, skill, step, as });
      const titled = /^# `?\/pd:([a-z][a-z0-9-]*)`? — (\d+[a-z]?)\. (.+)$/.exec(raw.split('\n')[0]);
      if (titled) found.push({ file, skill: titled[1], step: titled[2], title: titled[3] });
    }
    return found;
  }

  test('every step cited by number is pinned, and a titled one carries its title', async () => {
    const found = await citations();
    assert.ok(found.some((each) => each.file === 'lib/cli.js'), 'the --help line that names /pd:pr step 9 is read');

    const problems = [];
    for (const each of found) {
      const steps = await stepsOf(each.skill).catch(() => null);
      if (!steps) problems.push(`${each.file}: cites /pd:${each.skill}, which is not a skill`);
      else if (!steps.has(each.step)) problems.push(`${each.file}: cites /pd:${each.skill} step ${each.step}, which the skill does not have`);
      else if (each.title !== undefined) {
        if (!each.title.startsWith(steps.get(each.step))) problems.push(`${each.file}: is headed ${each.step}. "${each.title}", and /pd:${each.skill} step ${each.step} is "${steps.get(each.step)}"`);
      } else if (CITED[each.skill]?.[each.step] === undefined) {
        problems.push(`${each.file}: cites "${each.as}" — pin /pd:${each.skill} step ${each.step} in CITED by the start of its title, "${steps.get(each.step)}"`);
      }
    }
    for (const [skill, pinned] of Object.entries(CITED)) {
      for (const step of Object.keys(pinned)) {
        if (!found.some((each) => each.skill === skill && each.step === step && each.title === undefined)) problems.push(`CITED pins /pd:${skill} step ${step}, which nothing cites: drop the pin`);
      }
    }

    assert.deepEqual(problems, [], `citations of a step by number that nothing holds:\n  ${problems.join('\n  ')}`);
  });

  test('each pinned step still has its title: a skill renumbered names the citations to move', async () => {
    const found = await citations();

    const problems = [];
    for (const [skill, pinned] of Object.entries(CITED)) {
      const steps = await stepsOf(skill);
      for (const [step, title] of Object.entries(pinned)) {
        if (steps.get(step)?.startsWith(title)) continue;
        const citing = [...new Set(found.filter((each) => each.skill === skill && each.step === step).map((each) => each.file))];
        const now = [...steps].find(([, each]) => each.startsWith(title))?.[0];
        problems.push(
          `/pd:${skill} step ${step} is "${steps.get(step) ?? 'gone'}", not "${title}"${now ? ` — that is step ${now} now` : ''}; ` +
            `move the citations first, then the pin: ${citing.join(', ') || 'none left'}`,
        );
      }
    }

    assert.deepEqual(problems, [], `steps that moved under their citations:\n  ${problems.join('\n  ')}`);
  });
});

// A skill is instructions the model follows. One naming a command that does
// not exist fails mid-flow, with the model improvising a substitute — which is
// exactly the moment improvisation is least wanted.
describe('skills only name commands that exist', () => {
  /**
   * Code spans and fenced blocks only.
   *
   * Prose mentions pdkit too — "check the pdkit environment" is a sentence,
   * not an invocation — and matching it would make this test fail on English
   * rather than on a wrong command.
   *
   * @param {string} markdown
   * @returns {string}
   */
  function codeOnly(markdown) {
    const fenced = [...markdown.matchAll(/```[\s\S]*?```/g)].map((match) => match[0]);
    const inline = [...markdown.matchAll(/`[^`\n]+`/g)].map((match) => match[0]);
    return [...fenced, ...inline].join('\n');
  }

  test('every `pdkit <command>` in a written skill is a real command', async () => {
    const { COMMANDS } = await import('../lib/cli.js');
    const skillsDir = join(ROOT, 'skills');

    const problems = [];
    for (const entry of await readdir(skillsDir)) {
      const text = await readFile(join(skillsDir, entry, 'SKILL.md'), 'utf8');

      // A stub is not instructions anybody follows, and it may name a command
      // from the stage it is waiting for.
      if (text.includes('> Stub.')) continue;

      // The files beside a SKILL.md are instructions of the same skill, for
      // the runs that follow a pointer to them.
      const texts = [['SKILL.md', text]];
      for (const file of (await besideSkill(entry)).filter((each) => each.endsWith('.md'))) {
        texts.push([file, await readFile(join(skillsDir, entry, file), 'utf8')]);
      }

      // Digits belong in the name: `e2e` is a command, and a pattern that
      // stopped at the first digit reported it as the non-existent `pdkit e`.
      for (const [file, each] of texts) {
        for (const [, command] of codeOnly(each).matchAll(/\bpdkit ([a-z][a-z0-9-]*)/g)) {
          if (!COMMANDS.includes(command)) problems.push(`${entry}${file === 'SKILL.md' ? '' : `/${file}`}: pdkit ${command}`);
        }
      }
    }

    assert.deepEqual(problems, [], `these skills name commands pdkit does not have:\n  ${problems.join('\n  ')}`);
  });

  test('the dispatcher and the exported list agree', async () => {
    const { COMMANDS, REGISTRY } = await import('../lib/cli.js');

    // `version` is answered before the dispatcher, since --version has to work
    // without a command at all — but through its own row, so it needs a run too.
    for (const command of COMMANDS) {
      assert.equal(typeof REGISTRY[command]?.run, 'function', `COMMANDS lists "${command}" but nothing in the dispatcher handles it`);
    }
  });

  test('every dispatched command is in the exported list', async () => {
    const { COMMANDS, REGISTRY } = await import('../lib/cli.js');
    const source = await readFile(join(ROOT, 'lib', 'cli.js'), 'utf8');

    for (const command of Object.keys(REGISTRY)) {
      assert.ok(COMMANDS.includes(command), `the dispatcher handles "${command}", which COMMANDS does not list`);
    }

    // The dispatcher is a lookup in REGISTRY and nothing else. A `case` arm in
    // main would be a command handled outside the registry, and so outside the
    // list. The sub-commands of gate and issue are dispatched in lib/commands/,
    // not in main.
    const main = code(source.slice(source.indexOf('export async function main(')));
    assert.ok(!/^\s*case '/m.test(main), 'main dispatches a command outside the registry');
  });
});

// The prompts and the knowledge base go to everybody who installs the plugin,
// and AGENTS.md keeps out of them issue and pull request numbers and the
// incident behind a rule: a rule states the situation and what it led to.
// Three had stayed: one carried from a skill into the file beside it when the
// skill was split, two in the comments of templates.
//
// The pattern is the one `pdkit retro record` refuses a draft by
// (lib/retro-record.js), so a skill and a draft for it are held alike: `#`
// and three digits or more, a repository's name before the `#` or not,
// `DESKTOP-` and digits, a `/pull/` or `/issues/` link. What it does not
// catch: a bare number, "as on 7001", which no pattern tells from a budget
// or a count ("5000 points", "900 characters"); an incident told without its
// number; and a person's name, which is no pattern's to find at all.
describe('the prompts and the knowledge base name no issue or pull request', () => {
  /**
   * The one number the plugin's text gives any issue, as `DESKTOP-<n>` is the
   * name it gives any branch: `issues/12345/` in section 2.2, `Closes #12345`
   * in the body template. A placeholder, not a reference.
   */
  const PLACEHOLDER = /\b12345\b/g;

  test('agents/, skills/, knowledge/ and templates/ hold none by number', async () => {
    const { NUMBERED } = await import('../lib/retro-record.js');

    const problems = [];
    for (const dir of ['agents', 'skills', 'knowledge', 'templates']) {
      for (const name of (await readdir(join(ROOT, dir), { recursive: true })).filter((each) => each.endsWith('.md')).sort()) {
        const lines = (await readFile(join(ROOT, dir, name), 'utf8')).split('\n');
        lines.forEach((line, index) => {
          const read = line.replace(PLACEHOLDER, '<n>');
          const found = NUMBERED.exec(read);
          // The word it is in, `podman-desktop#…` whole rather than from the
          // character before the `#`.
          const word = found ? read.slice(read.lastIndexOf(' ', found.index) + 1).split(/\s/)[0] : '';
          if (found) problems.push(`${dir}/${name.split(sep).join('/')}:${index + 1}: ${word}`);
        });
      }
    }

    assert.deepEqual(problems, [], `these name an issue or a pull request; state the situation and the rule it led to instead:\n  ${problems.join('\n  ')}`);
  });

  // Each form the pattern holds, so a change to it that drops one fails here
  // rather than letting a number back into a skill; and the placeholder and a
  // slice's number, which it must leave alone.
  test('the pattern takes each form of a number, and leaves the placeholder and a slice alone', async () => {
    const { NUMBERED } = await import('../lib/retro-record.js');

    for (const line of ['as on #7001', 'said on podman-desktop#7002', 'planning DESKTOP-7003', 'see https://github.com/o/r/pull/7004', '(#123)']) {
      assert.ok(NUMBERED.test(line), line);
    }
    for (const line of ['Closes #12345', '$PDKIT_HOME/issues/12345/plan.md', 'DESKTOP-<n>/<slug>', 'slice #2 waits for slice #1', '&#8212;', 'a budget of 5000']) {
      assert.ok(!NUMBERED.test(line.replace(PLACEHOLDER, '<n>')), line);
    }
  });
});

// What documents the plugin goes to everybody as well: docs/ and the root *.md
// files. AGENTS.md keeps out of them anything copied from one machine or one
// session, such as a real branch or a real tree. The plugin names an issue's
// branch and its trees after the issue — `DESKTOP-<n>/<slug>`,
// `pd-worktrees/DESKTOP-<n>`, `repro-DESKTOP-<n>` — so `DESKTOP-` and a real
// number is a name copied from a live run, in an example's output or in prose
// telling what happened on an issue. An example takes a placeholder, and prose
// states the situation and the rule it led to. Twenty-three had stayed, in
// thirteen files of docs/.
//
// Narrower than the check above: a document may still name an issue or a pull
// request by its bare number, as the argument of an example or as the evidence
// of section 13. Only the name of a branch or a tree is held here.
//
// CHANGELOG.md is left out, by the maintainer's decision: the entries of
// released versions are kept as they were written.
describe('the documents name no real branch or tree', () => {
  /**
   * The only numbers a document gives a branch or a tree. `DESKTOP-12345` is
   * the placeholder the rest of the text gives any issue. `DESKTOP-123456` is
   * a second issue beside it, in the example of a match that is exact rather
   * than by prefix (docs/workflows/16-starting-over.md), where one name has
   * to begin with the other.
   */
  const PLACEHOLDERS = new Set(['DESKTOP-12345', 'DESKTOP-123456']);

  /**
   * Each `DESKTOP-<digits>` in a line that is not a placeholder. The number is
   * read whole: one that begins with a placeholder's is another issue.
   *
   * @param {string} line
   * @returns {string[]}
   */
  function realNames(line) {
    return [...line.matchAll(/DESKTOP-\d+/g)].map(([name]) => name).filter((name) => !PLACEHOLDERS.has(name));
  }

  test('docs/ and the root *.md files, but CHANGELOG.md, name a branch or a tree only by a placeholder', async () => {
    const files = [
      ...(await readdir(ROOT, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'CHANGELOG.md')
        .map((entry) => entry.name),
      ...(await readdir(join(ROOT, 'docs'), { recursive: true }))
        .filter((name) => name.endsWith('.md'))
        .map((name) => `docs/${name.split(sep).join('/')}`),
    ].sort();
    // Nothing read would pass as nothing found.
    assert.ok(files.includes('README.md') && files.some((file) => file.startsWith('docs/')), `no documents read: ${files.join(', ')}`);

    const problems = [];
    for (const file of files) {
      (await readFile(join(ROOT, file), 'utf8')).split('\n').forEach((line, index) => {
        for (const name of realNames(line)) problems.push(`${file}:${index + 1}: ${name}`);
      });
    }

    assert.deepEqual(
      problems,
      [],
      `these name a real issue's branch or tree; an example takes ${[...PLACEHOLDERS].join(' or ')}, ` +
        `and prose states the situation without it:\n  ${problems.join('\n  ')}`,
    );
  });

  // The forms the name takes in a document, so a check that stops reading one
  // fails here; and the number read whole, so that neither a longer number nor
  // a shorter one passes for a placeholder.
  test('a name is read whole, in each form it takes', () => {
    for (const line of ['in …/pd-worktrees/DESKTOP-7001', 'on DESKTOP-7002/1-slug', 'in repro-DESKTOP-7003', "is not DESKTOP-7004's", 'DESKTOP-1234567', 'DESKTOP-1234']) {
      assert.equal(realNames(line).length, 1, line);
    }
    for (const line of ['…/pd-worktrees/DESKTOP-12345 on DESKTOP-12345/1-short-description', 'repro-DESKTOP-12345', 'DESKTOP-123456', 'DESKTOP-<n>/<slug>', 'verify-DESKTOP-<n>']) {
      assert.deepEqual(realNames(line), [], line);
    }
  });
});

// The code and what tests it go to everybody as well: lib/, opencode/, bin/
// and defaults/ are the package, and scripts/ and test/ are in every clone —
// AGENTS.md counts test fixtures as published. Comments had told the incident
// behind a fix by the issue's tree or branch, "on DESKTOP-<n>", and fixtures
// had kept real branches whole, slug and all: 165 names in 65 files, and
// twelve test files that made them from a constant holding the issue's number.
// A comment states the situation and the rule it led to; a fixture takes a
// number that is made up.
//
// Not the documents' two placeholders: a test needs issues of its own, often
// several in one home, and the suite gives them some eighty made-up numbers. A
// list of them would want a line for each new test, and a line added to make a
// test pass is how a real number gets in. What tells the two apart is the
// length. Every issue a live run has touched had five digits; a made-up number
// has fewer — `4242`, `7101` — or counts up from 1: `12345`, and `123456` for a
// second issue whose name begins with the first's, as in the documents. So a
// number of five digits or more is taken for a real issue's unless it counts up
// from 1.
//
// Read: `DESKTOP-` and digits anywhere in a line, the number whole; and
// `DESKTOP-${NAME}` where the same file declares `const NAME = <digits>`, the
// constant held to the same rule. Not caught: a name made from a number
// declared any other way — a function's argument, a record's field; a real
// slug or login, which no pattern tells from a made-up one; and the tree of an
// issue numbered below 10000, which no live run has touched — one picked up
// would pass.
describe('the code and its tests name no real branch or tree', () => {
  /** The directories read: the package's code and defaults, and what tests and checks it. */
  const DIRS = ['bin', 'defaults', 'lib', 'opencode', 'scripts', 'test'];

  /**
   * Whether the number in a branch's or a tree's name is made up: fewer than
   * five digits, or digits counting up from 1, as `12345` and `123456` do.
   *
   * @param {string} digits
   * @returns {boolean}
   */
  function madeUp(digits) {
    return digits.length < 5 || '1234567890'.startsWith(digits);
  }

  /**
   * Each `DESKTOP-<digits>` in a line whose number is not made up. The number
   * is read whole, so one that begins with a placeholder's is another.
   *
   * @param {string} line
   * @returns {string[]}
   */
  function realNames(line) {
    return [...line.matchAll(/DESKTOP-(\d+)/g)].filter(([, digits]) => !madeUp(digits)).map(([name]) => name);
  }

  /**
   * Each constant a file makes a name from, `DESKTOP-${NAME}`, whose number
   * is not made up: `const NAME = <digits>` anywhere in the same file.
   *
   * @param {string} text   the whole file
   * @returns {Array<{line: number, constant: string}>}
   */
  function realConstants(text) {
    const named = new Set([...text.matchAll(/DESKTOP-\$\{\s*([A-Za-z_$][\w$]*)/g)].map(([, name]) => name));
    const found = [];
    text.split('\n').forEach((line, index) => {
      for (const [, name, digits] of line.matchAll(/(?:\b(?:const|let|var)\s+|,\s*)([A-Za-z_$][\w$]*)\s*=\s*(\d+)(?=\s*(?:[;,)]|$))/g)) {
        if (named.has(name) && !madeUp(digits)) found.push({ line: index + 1, constant: `${name} = ${digits}` });
      }
    });
    return found;
  }

  test('lib/, opencode/, bin/, defaults/, scripts/ and test/ give a branch or a tree a made-up number', async () => {
    const files = [];
    for (const dir of DIRS) {
      for (const entry of await readdir(join(ROOT, dir), { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && !entry.name.startsWith('.')) files.push(join(entry.parentPath, entry.name).slice(ROOT.length).split(sep).join('/'));
      }
    }
    files.sort();
    // Nothing read would pass as nothing found.
    for (const dir of DIRS) assert.ok(files.some((file) => file.startsWith(`${dir}/`)), `nothing read under ${dir}/`);

    const problems = [];
    for (const file of files) {
      const text = await readFile(join(ROOT, file), 'utf8');
      text.split('\n').forEach((line, index) => {
        for (const name of realNames(line)) problems.push(`${file}:${index + 1}: ${name}`);
      });
      for (const { line, constant } of realConstants(text)) problems.push(`${file}:${line}: ${constant}, which a DESKTOP- name is made from`);
    }

    assert.deepEqual(
      problems,
      [],
      'these give a branch or a tree the number of a real issue; a test takes a number of four digits or fewer, ' +
        `or one counting up from 1, and a comment states the situation without it:\n  ${problems.join('\n  ')}`,
    );
  });

  // The forms a name takes, so a check that stops reading one fails here, and
  // the number read whole. The lines are put together from their numbers
  // rather than written out: this file is one of those the check reads.
  test('a name is read whole, and its number decides', () => {
    for (const line of [`in …/pd-worktrees/DESKTOP-${17001}`, `on DESKTOP-${17002}/1-slug`, `in repro-DESKTOP-${17003}`, `is not DESKTOP-${17004}'s`, `DESKTOP-${1234568}`, `DESKTOP-${23456}`]) {
      assert.equal(realNames(line).length, 1, line);
    }
    for (const line of ['…/pd-worktrees/DESKTOP-12345 on DESKTOP-12345/1-short-description', 'DESKTOP-123456', 'DESKTOP-1234567', 'repro-DESKTOP-4242', 'DESKTOP-1/x', 'DESKTOP-<n>/<slug>']) {
      assert.deepEqual(realNames(line), [], line);
    }
  });

  test('a constant a name is made from is held to the same rule', () => {
    const file = (value, use = `\`DESKTOP-\${ISSUE}/1-slug\``) => [`const ISSUE = ${value};`, `await git(['branch', ${use}]);`].join('\n');

    assert.deepEqual(realConstants(file(17001)), [{ line: 1, constant: 'ISSUE = 17001' }]);
    assert.deepEqual(realConstants(file(17001, `\`DESKTOP-\${ISSUE + 1}\``)), [{ line: 1, constant: 'ISSUE = 17001' }]);
    // A number of four digits or fewer, a placeholder, or a constant no name is
    // made from.
    assert.deepEqual(realConstants(file(4242)), []);
    assert.deepEqual(realConstants(file(12345)), []);
    assert.deepEqual(realConstants(file(17001, `\`pr-\${ISSUE}\``)), []);
  });
});

// A harness names each session and each subagent's run by an ID, and the
// journal, Open Code's session database and the hooks' payloads carry them:
// Open Code's, `ses_` or `msg_` before twelve hex digits of time and fourteen
// random characters of base 62, and Claude Code's for a run, `a` and sixteen
// hex digits, which the journal shared with that version still holds. One
// copied into a test or an example leads back to a session on one machine, and
// AGENTS.md keeps what ships clear of anything copied from one session. Seven
// had stayed in three test files, four of Open Code's and three of Claude
// Code's, taken from the journal and the database to give a test a run of the
// real shape.
//
// Most tests need no real shape and name a session `ses_child` or
// `ses_person`, which this leaves alone. Where the shape is the point, the ID
// is made up the way an issue's number is above: its characters count up
// through 0-9, a-z and A-Z from wherever it starts —
// `ses_0123456789abcdefghijklmnop`, `ses_123456789abcdefghijklmnopq` beside
// it, and `a0123456789abcdef` for Claude Code. Random characters are taken for
// a live ID.
//
// Read: every file that ships or tests, and the root *.md files, CHANGELOG.md
// among them, since it holds none; the shape anywhere in a line, its prefix or
// not, since a test may build the ID from its tail, `ses_${id}`. Twenty-six
// characters with none past `f` are a slice of a digest, not an ID. Not
// caught: an ID cut short, changed by hand or put together from pieces; a
// Claude Code session's UUID, which no pattern tells from another UUID; and an
// ID of another shape, should a later Open Code give one.
describe('nothing that ships names a live session or run', () => {
  /** The directories read: all that ships, and what tests and checks it. */
  const DIRS = ['agents', 'bin', 'defaults', 'docs', 'knowledge', 'lib', 'opencode', 'scripts', 'skills', 'templates', 'test'];

  /** What the characters of a made-up ID count up through, from wherever it starts. */
  const COUNTING = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

  /**
   * The shape of each harness's IDs, read with no prefix, and the part of an
   * ID that counts up when it is made up. Open Code's random part has a
   * character past `f` somewhere in it, or it is hex, as a digest is.
   */
  const SHAPES = [
    { pattern: /(?<![0-9A-Za-z])[0-9a-f]{12}(?=[0-9A-Za-z]{0,13}[g-zA-Z])[0-9A-Za-z]{14}(?![0-9A-Za-z])/g, counted: (id) => id },
    { pattern: /(?<![0-9A-Za-z])a[0-9a-f]{16}(?![0-9A-Za-z])/g, counted: (id) => id.slice(1) },
  ];

  /**
   * Each ID of a harness's shape in a line that is not made up.
   *
   * @param {string} line
   * @returns {string[]}
   */
  function liveIds(line) {
    return SHAPES.flatMap(({ pattern, counted }) => [...line.matchAll(pattern)].map(([id]) => id).filter((id) => !COUNTING.includes(counted(id))));
  }

  test('what ships, and what tests it, names a session or a run only by a made-up ID', async () => {
    const files = (await readdir(ROOT, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name);
    for (const dir of DIRS) {
      for (const entry of await readdir(join(ROOT, dir), { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && !entry.name.startsWith('.')) files.push(join(entry.parentPath, entry.name).slice(ROOT.length).split(sep).join('/'));
      }
    }
    files.sort();
    // Nothing read would pass as nothing found.
    assert.ok(files.includes('README.md') && files.includes('CHANGELOG.md'), `the root *.md files were not read: ${files.filter((file) => !file.includes('/')).join(', ')}`);
    for (const dir of DIRS) assert.ok(files.some((file) => file.startsWith(`${dir}/`)), `nothing read under ${dir}/`);

    const problems = [];
    for (const file of files) {
      (await readFile(join(ROOT, file), 'utf8')).split('\n').forEach((line, index) => {
        for (const id of liveIds(line)) problems.push(`${file}:${index + 1}: ${id}`);
      });
    }

    assert.deepEqual(
      problems,
      [],
      'these have the shape of a live session or run; a test names one `ses_child`, or, where the shape is the point, ' +
        `takes characters counting up, ses_0123456789abcdefghijklmnop or a0123456789abcdef:\n  ${problems.join('\n  ')}`,
    );
  });

  // Each form an ID takes, so a check that stops reading one fails here. The
  // IDs it must report are put together as the test runs rather than written
  // out: this file is one of those the check reads.
  test('an ID is read in each form it takes, and only one counting up passes', () => {
    const open = `${'f'.repeat(12)}${'Z'.repeat(14)}`;
    const claude = `a${'f'.repeat(16)}`;
    for (const line of [`'ses_${open}'`, `agent task ses_${open}; pd-scout`, `messageID: 'msg_${open}'`, `OWN('${open}')`, `agent task ${claude}; pd:pd-plan-critic`, `[${claude}, 'pd:pd-plan-critic']`]) {
      assert.equal(liveIds(line).length, 1, line);
    }
    for (const line of [
      "'ses_0123456789abcdefghijklmnop'",
      'agent task ses_456789abcdefghijklmnopqrst; pd-scout',
      "OWN('123456789abcdefghijklmnopq')",
      'agent task a0123456789abcdef; pd:pd-plan-critic',
      "'ses_child_held', 'ses_t6b', 'ses_named-bare'",
      '0123456789abcdef'.repeat(3),
      'f'.repeat(26),
      '00000000-0000-4000-8000-000000000001',
    ]) {
      assert.deepEqual(liveIds(line), [], line);
    }
  });
});

// The unknown-flag check is only as good as its table, and a table kept by hand
// beside the code it describes is a table that falls behind. Both halves of the
// drift are checked here rather than in a behavior test, because neither is
// about what a command does: one is about a command having a row at all, the
// other about a handler reading a flag nobody declared.
//
// The second is the one that matters. A handler that gains a flag while the
// table does not is a flag the dispatcher refuses before the handler ever sees
// it — a working feature made unreachable, and by the check that exists to stop
// exactly that kind of silence.
describe('the flag table describes the commands', () => {
  /** The names in `flags.x` and `flags['x']`, from source with comments cut. */
  function flagsRead(source) {
    const stripped = code(source);
    return new Set([
      ...[...stripped.matchAll(/flags\.([A-Za-z_][\w]*)/g)].map((match) => match[1]),
      ...[...stripped.matchAll(/flags\['([^']+)'\]/g)].map((match) => match[1]),
    ]);
  }

  /** Where handlers live: the dispatcher, and the command modules it imports. */
  async function handlerSource() {
    const commands = (await modules(join(LIB, 'commands'))).map((entry) => entry.source);
    return [await readFile(join(LIB, 'cli.js'), 'utf8'), ...commands].join('\n');
  }

  test('every command the dispatcher accepts has a row', async () => {
    const { COMMANDS, COMMAND_FLAGS } = await import('../lib/cli.js');

    // `hook` is exempt from the check and therefore from the table: it is
    // invoked by the host, and refusing an argument a future host adds would
    // take the gate down to report a typo nobody made.
    const missing = COMMANDS.filter((command) => command !== 'hook' && !(command in COMMAND_FLAGS));

    assert.deepEqual(missing, []);
  });

  test('and names no command the dispatcher does not', async () => {
    const { COMMANDS, COMMAND_FLAGS } = await import('../lib/cli.js');
    const stale = Object.keys(COMMAND_FLAGS).filter((command) => !COMMANDS.includes(command));

    assert.deepEqual(stale, []);
  });

  test('every flag any handler reads is declared somewhere', async () => {
    const { COMMAND_FLAGS, GLOBAL_FLAGS } = await import('../lib/cli.js');
    const source = await handlerSource();

    const declared = new Set([...Object.values(COMMAND_FLAGS).flat(), ...GLOBAL_FLAGS, 'version']);
    const undeclared = [...flagsRead(source)].filter((name) => !declared.has(name)).sort();

    assert.deepEqual(undeclared, [], 'a handler reads a flag the dispatcher will refuse before it arrives');
  });

  test('and no row declares a flag nothing reads', async () => {
    const { COMMAND_FLAGS } = await import('../lib/cli.js');
    const read = flagsRead(await handlerSource());

    const unread = [...new Set(Object.values(COMMAND_FLAGS).flat())].filter((name) => !read.has(name)).sort();

    assert.deepEqual(unread, [], 'a declared flag nothing reads is accepted and then ignored, which is where this started');
  });

  // Somewhere is not enough once a command has a file of its own: a flag read
  // in one module and declared on another command's row passes the check above
  // and is refused on the command that reads it.
  test('a command module reads only the flags it declares', async () => {
    const { GLOBAL_FLAGS } = await import('../lib/cli.js');
    const undeclared = [];

    for (const entry of await modules(join(LIB, 'commands'))) {
      if (entry.name === 'support.js') continue;
      const { flags } = await import(`../lib/commands/${entry.name}`);
      for (const name of flagsRead(entry.source)) {
        if (!flags.includes(name) && !GLOBAL_FLAGS.includes(name)) undeclared.push(`${entry.name}: --${name}`);
      }
    }

    assert.deepEqual(undeclared.sort(), [], 'a command module reads a flag its own row does not declare');
  });
});

// The suite has to actually run on every platform CI claims to cover, and one
// character decided whether it did.
//
// `node --test 'test/*.test.js'` expands the pattern in node, not in the shell —
// single quotes stop a POSIX shell globbing it, which is what made the form look
// correct. cmd.exe does not treat `'` as a quote at all, so the Windows runner
// passed node the pattern with the quotes still attached, node matched no files,
// and the job reported success having run **zero** tests. Green for as long as
// the repository had CI.
//
// That is the failure this codebase keeps meeting from different directions: a
// run that executed nothing is not a green run. It is why `e2e-stability` counts
// tests rather than trusting an exit code, and why section 13 requires an
// artefact to remove a row rather than an absence of complaints.
describe('the suite runs where CI says it runs', () => {
  test('the test script uses no single quotes, which cmd.exe does not strip', async () => {
    const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));

    assert.doesNotMatch(
      pkg.scripts.test,
      /'/,
      'single quotes reach node as part of the pattern on Windows, so it matches nothing and exits 0',
    );
  });

  test('and names a pattern that matches the suite', async () => {
    const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
    const pattern = /--test\s+"?([^"\s]+)"?/.exec(pkg.scripts.test)?.[1];

    assert.ok(pattern, `no test pattern in "${pkg.scripts.test}"`);

    // Resolved the way node resolves it, so a pattern that has drifted from the
    // directory layout fails here rather than by running nothing.
    const [dir, file] = [dirname(pattern), basename(pattern)];
    const found = (await readdir(join(ROOT, dir))).filter((name) =>
      new RegExp(`^${file.replace(/\./g, '\\.').replace(/\*/g, '.*')}$`).test(name),
    );

    assert.ok(found.length > 0, `${pattern} matches no files`);
  });
});

// A dynamic import of a path this code built must go through pathToFileURL.
//
// The bug this replaces had been in `bin/pdkit` since the first commit and was
// invisible for a month, because a POSIX absolute path works as an import
// specifier by accident: it starts with `/`, which is a valid URL path. A
// Windows path starts with `D:`, which ESM reads as an unsupported scheme and
// refuses — so every `pdkit` invocation on Windows died at the entry point,
// uncaught, exit 1. The gate did not refuse there; it never ran.
//
// Three sites had it: the entry point, the hook handler loader, and the
// preflight check loader. Nothing caught it because the only platform that can
// see it was the platform whose CI job was silently running zero tests.
describe('dynamic imports are URLs, not paths', () => {
  test('every await import() of a built path goes through pathToFileURL', async () => {
    const sources = [...(await modules()), { name: 'bin/pdkit', code: code(await readFile(join(ROOT, 'bin', 'pdkit'), 'utf8')) }];

    const offenders = [];
    for (const module of sources) {
      for (const [call] of module.code.matchAll(/await import\([^)]*\)/g)) {
        // A relative specifier is fine and is the common case; what cannot be
        // handed to import() raw is something join/resolve produced.
        const built = /\b(join|resolve)\s*\(/.test(call);
        if (built && !call.includes('pathToFileURL')) offenders.push(`${module.name}: ${call}`);
      }
    }

    assert.deepEqual(offenders, [], 'these refuse to load on Windows, where a path is not a URL');
  });
});

// `--help` is the one description of the commands a person reads, and it is
// text: USAGE in lib/cli.js is laid out by hand, so nothing derives it from
// REGISTRY or from a command's ACTIONS. A command or an action added without a
// line there passes every behavior test and is invisible to everybody who
// asks pdkit what it can do. Adding an action is three edits — the function,
// its row in ACTIONS, its line in USAGE — and this holds the third.
describe('--help names every command and every action', () => {
  /** What `pdkit --help` prints, from the entry point a person runs. */
  async function help() {
    const { stdout } = await promisify(execFile)(process.execPath, [join(ROOT, 'bin', 'pdkit'), '--help']);
    return stdout;
  }

  // Descriptions start in this column; what is left of it is the synopsis.
  const DESCRIPTION = 32;

  /**
   * The synopses of one command in USAGE: every entry that starts with
   * `  <command> `, and the indented lines that continue it, up to the next
   * entry — without the description column.
   *
   * Prose is left out because it names actions in passing: `task sync` says
   * "start, receipt write and the hook refuse it", and with prose counted,
   * nine actions were still found after their own lines were deleted.
   *
   * @param {string} usage
   * @param {string} command
   * @returns {string}
   */
  function synopsesOf(usage, command) {
    const found = [];
    let inside = false;
    for (const line of usage.split('\n')) {
      if (/^ {2}\S/.test(line)) inside = line.startsWith(`  ${command} `) || line === `  ${command}`;
      else if (!/^ {3}/.test(line)) inside = false;
      if (!inside || line.startsWith(' '.repeat(DESCRIPTION))) continue;
      // A synopsis too long for its column takes the whole line, and its
      // description starts on the next one.
      const described = line.length > DESCRIPTION && line.slice(DESCRIPTION - 2, DESCRIPTION) === '  ';
      found.push(described ? line.slice(0, DESCRIPTION) : line);
    }
    return found.join('\n');
  }

  test('every command in COMMANDS has an entry', async () => {
    const { COMMANDS } = await import('../lib/cli.js');
    const usage = await help();

    const missing = COMMANDS.filter((command) => !new RegExp(`^  ${command}\\b`, 'm').test(usage));

    assert.deepEqual(missing, [], `pdkit --help says nothing about: ${missing.join(', ')}. Add a line for each to USAGE in lib/cli.js`);
  });

  test("every action in a command's ACTIONS is named in that command's synopsis", async () => {
    const { REGISTRY } = await import('../lib/cli.js');
    const usage = await help();

    const tables = Object.entries(REGISTRY).filter(([, module]) => module.ACTIONS);
    // The table is what dispatches, so a command that has one and does not
    // export it is a command this test silently stops covering.
    assert.ok(tables.length >= 9, `only ${tables.length} command modules export ACTIONS; a table that is not exported is not checked here`);

    const missing = [];
    for (const [command, { ACTIONS }] of tables) {
      const synopses = synopsesOf(usage, command);
      for (const action of Object.keys(ACTIONS)) {
        // Neither a word character nor a hyphen on either side: `block` is not
        // found inside `draft-blocker`, and `slice` is not found in `--slice`.
        const named = new RegExp(`(^|[^\\w-])${action.replace(/[-]/g, '\\-')}($|[^\\w-])`).test(synopses);
        if (!named) missing.push(`pdkit ${command} ${action}`);
      }
    }

    assert.deepEqual(
      missing,
      [],
      `ACTIONS dispatches these, and pdkit --help does not name them:\n  ${missing.join('\n  ')}\n` +
        'Add a line for each under its command in USAGE in lib/cli.js.',
    );
  });
});

/**
 * Source with comments, template text and regex bodies blanked, and quoted
 * strings kept — the strings are where the specifiers are.
 *
 * `code` above is a pair of regular expressions, which is enough for finding a
 * file name in code but not for finding imports: `templates/*.md` in a line
 * comment opens a block comment for it, and the imports below that line
 * vanish. This walks the source once and knows which of the four it is in.
 * Newlines are kept, so `^` still means the start of a line.
 *
 * @param {string} source
 * @returns {string}
 */
function lexed(source) {
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  // After one of these, `/` starts a regular expression rather than dividing.
  const beforeRegex = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await))\s*$/;
  // One entry per open `${`: how many `{` inside it are still open.
  const templates = [];
  let out = '';
  let i = 0;

  const template = () => {
    // From just after a backtick or a closing `}`, to the end of the text or
    // the next `${`.
    let text = '';
    while (i < source.length && source[i] !== '`' && !(source[i] === '$' && source[i + 1] === '{')) {
      if (source[i] === '\\') text += source[i++];
      text += source[i++] ?? '';
    }
    out += blank(text);
    if (source[i] === '`') out += source[i++];
    else if (i < source.length) {
      out += '${';
      i += 2;
      templates.push(0);
    }
  };

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];

    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (char === "'" || char === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== char && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
      out += source.slice(i, j + 1);
      i = j + 1;
    } else if (char === '`') {
      out += char;
      i += 1;
      template();
    } else if (char === '/' && beforeRegex.test(out)) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length && source[j] !== '\n' && (inClass || source[j] !== '/')) {
        if (source[j] === '\\') j += 1;
        else if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        j += 1;
      }
      out += `/${blank(source.slice(i + 1, j))}/`;
      i = j + 1;
    } else if (templates.length > 0 && char === '{') {
      templates[templates.length - 1] += 1;
      out += char;
      i += 1;
    } else if (templates.length > 0 && char === '}') {
      out += char;
      i += 1;
      if (templates[templates.length - 1] === 0) {
        templates.pop();
        template();
      } else templates[templates.length - 1] -= 1;
    } else {
      out += char;
      i += 1;
    }
  }

  return out;
}

/**
 * The relative specifiers a module loads: static `import … from`, bare
 * `import '…'`, `export … from`, and `await import('…')` with a literal.
 *
 * Read from lexed source, so a JSDoc type such as
 * `{import('../slice.js').Graph}` is not an import: it loads nothing. A
 * dynamic import of a built path is not here either — what it loads is decided
 * at run time, and the URL test above already holds those to a known shape.
 *
 * @param {{name: string, source: string}} module path relative to the repository, with `/`
 * @returns {{static: string[], dynamic: string[]}} paths relative to the repository
 */
function importsOf(module) {
  const resolve = (specifier) => posix.normalize(posix.join(posix.dirname(module.name), specifier));
  const relative = (specifier) => specifier.startsWith('.');
  const text = lexed(module.source);

  const statics = [
    ...text.matchAll(/^[ \t]*(?:import|export)\b[^;'"`]*?\bfrom\s*(['"])([^'"]+)\1/gm),
    ...text.matchAll(/^[ \t]*import\s*(['"])([^'"]+)\1/gm),
  ].map((match) => match[2]);
  const dynamics = [...text.matchAll(/await\s+import\(\s*(['"])([^'"]+)\1\s*\)/g)].map((match) => match[2]);

  return {
    static: statics.filter(relative).map(resolve),
    dynamic: dynamics.filter(relative).map(resolve),
  };
}

/** Every .js file under lib/, named from the repository root. */
const libModules = () => modules(LIB, 'lib');

// A facade with `deps` is the permanent API of its package, not a step on the
// way to importing the submodules directly: the wrappers that hand a submodule
// access to the owned file exist only in the facade, so importing the submodule
// instead gets the function without what makes it safe to call. And a
// submodule that imports its facade is a cycle in the making, since the facade
// imports it. The preflight checks are the same shape one level down: a check
// that imports the runner is loaded by the module it depends on.
//
// The rule is for the code that ships. A test may import a submodule to test
// it where it lives — test/state.test.js holds the shape of ENTRY_RULES that
// way — since a test calls nothing through it on anybody's behalf.
describe("a package's submodules are private to it", () => {
  const PACKAGES = ['slice', 'validation', 'state'];

  test('lib/slice/*, lib/validation/*, lib/state/* are imported only by their facade and their siblings', async () => {
    const offenders = [];
    for (const module of await libModules()) {
      const { static: statics, dynamic } = importsOf(module);
      for (const target of [...statics, ...dynamic]) {
        const owner = PACKAGES.find((name) => posix.dirname(target) === `lib/${name}`);
        if (!owner) continue;
        const inside = module.name === `lib/${owner}.js` || posix.dirname(module.name) === `lib/${owner}`;
        if (!inside) offenders.push(`${module.name} imports ${target}`);
      }
    }

    assert.deepEqual(
      offenders,
      [],
      `these reach past a facade into its package:\n  ${offenders.join('\n  ')}\n` +
        'Import from lib/slice.js, lib/validation.js or lib/state.js instead; if the facade does not export it, ' +
        'export it there — the facade decides what the package offers.',
    );
  });

  test('no submodule imports its own facade', async () => {
    const offenders = [];
    for (const module of await libModules()) {
      const owner = PACKAGES.find((name) => posix.dirname(module.name) === `lib/${name}`);
      if (!owner) continue;
      const { static: statics, dynamic } = importsOf(module);
      if ([...statics, ...dynamic].includes(`lib/${owner}.js`)) offenders.push(`${module.name} imports lib/${owner}.js`);
    }

    assert.deepEqual(
      offenders,
      [],
      `these import the facade that imports them:\n  ${offenders.join('\n  ')}\n` +
        'Import the function from the leaf sibling it lives in (lib/slice/graph.js, lib/validation/verdict.js, ' +
        'lib/state/machine.js, …), or have the facade pass it in through deps if it touches the owned file.',
    );
  });

  test('no preflight check imports the runner', async () => {
    const offenders = (await modules(join(LIB, 'preflight', 'checks'), 'lib/preflight/checks'))
      .filter((module) => {
        const { static: statics, dynamic } = importsOf(module);
        return [...statics, ...dynamic].includes('lib/preflight/index.js');
      })
      .map((module) => module.name);

    assert.deepEqual(
      offenders,
      [],
      `these checks import lib/preflight/index.js, which loads them:\n  ${offenders.join('\n  ')}\n` +
        'What a check needs from the runner lives in a leaf module beside it (lib/preflight/body.js); import it from there.',
    );
  });
});

// A static cycle is visible to anyone who draws the graph. One closed through
// `await import()` is not: the import runs after both modules have loaded, so
// it works, and nothing that reads only the static graph sees it. lib/state.js
// has three, each documented where it is: highestOnDisk reads the slice graph
// and the validation record so a fresh ID cannot collide with a live one, and
// the amendment parser lives in artefacts.js. A fourth should be a decision
// made on purpose, so it has to be written down here.
describe('no new cycle hides behind a dynamic import', () => {
  const HIDDEN = ['lib/state.js -> lib/artefacts.js', 'lib/state.js -> lib/slice.js', 'lib/state.js -> lib/validation.js'];

  /** The static import graph of lib/: module -> the modules it imports. */
  async function graph() {
    const lib = await modules(LIB, 'lib');
    return {
      lib,
      edges: new Map(lib.map((module) => [module.name, importsOf(module).static.filter((target) => target.startsWith('lib/'))])),
    };
  }

  /** Whether `to` is reached from `from` along static imports. */
  function reaches(edges, from, to) {
    const seen = new Set();
    const queue = [from];
    while (queue.length > 0) {
      const next = queue.shift();
      if (next === to) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(...(edges.get(next) ?? []));
    }
    return false;
  }

  test('lib/ has no static import cycle', async () => {
    const { edges } = await graph();

    const cycles = [];
    for (const [module, targets] of edges) {
      for (const target of targets) {
        if (reaches(edges, target, module)) cycles.push(`${module} -> ${target}`);
      }
    }

    assert.deepEqual(
      cycles,
      [],
      `each of these imports a module that imports it back:\n  ${cycles.join('\n  ')}\n` +
        'Move what both need into a leaf module that imports neither.',
    );
  });

  test('the only dynamic imports that close a cycle are the three in lib/state.js', async () => {
    const { lib, edges } = await graph();

    const hidden = [];
    for (const module of lib) {
      for (const target of importsOf(module).dynamic) {
        if (reaches(edges, target, module.name)) hidden.push(`${module.name} -> ${target}`);
      }
    }

    assert.deepEqual(
      [...new Set(hidden)].sort(),
      HIDDEN,
      'a dynamic import closes a cycle the static graph cannot see. Break it with a leaf module; if it cannot be broken, ' +
        'say why in a comment at the import and add the pair to HIDDEN in test/invariants.test.js.',
    );
  });
});

// The server part runs inside the Open Code server; lib/ runs in the node
// process the hook bridge starts for each event — except the few modules of
// lib/ the server part imports itself. Those have to be leaves. One that
// imported the rest of lib/ would load it into the server, where none of it
// was meant to run, and a failure to load anything there means the plugin
// refuses every shell command. The dependency runs one way: lib/ knows nothing
// of the server part, which is the layer that knows Open Code.
describe('the server part and lib/', () => {
  /** The modules of lib/ the server part may load, each with the modules of lib/ it may import. */
  const LEAVES = new Map([
    ['lib/opencode-version.js', []],
    ['lib/hooks/events.js', []],
    ['lib/hooks/runner.js', ['lib/hooks/events.js']],
    // The agents' registrar: $PDKIT_HOME as the hooks resolve it, and the
    // reader for the agents' frontmatter.
    ['lib/config.js', ['lib/yaml.js']],
    ['lib/yaml.js', []],
    // The commands' registrar: a skill's model, argument hint and description,
    // read where the prompt hook and the doctor read them.
    ['lib/session-model.js', ['lib/config.js', 'lib/yaml.js']],
    // The plugin's options, a model's grammar, and the check against the
    // models Open Code can use: read where the doctor reads them.
    ['lib/opencode-models.js', []],
    // The rules each agent is registered with, from its tools: built where
    // the doctor builds them, to compare with the ones Open Code reports.
    ['lib/opencode-permissions.js', []],
  ]);

  const serverModules = () => modules(join(ROOT, 'opencode'), 'opencode');

  test('lib/ imports nothing from opencode/', async () => {
    const offenders = [];
    for (const module of await libModules()) {
      const { static: statics, dynamic } = importsOf(module);
      for (const target of [...statics, ...dynamic]) {
        if (target.startsWith('opencode/')) offenders.push(`${module.name} imports ${target}`);
      }
    }

    assert.deepEqual(offenders, [], `lib/ reaches into the Open Code layer:\n  ${offenders.join('\n  ')}`);
  });

  test('opencode/ loads nothing from lib/ but the leaves listed here', async () => {
    const offenders = [];
    for (const module of await serverModules()) {
      const { static: statics, dynamic } = importsOf(module);
      for (const target of [...statics, ...dynamic]) {
        if (target.startsWith('lib/') && !LEAVES.has(target)) offenders.push(`${module.name} imports ${target}`);
      }
    }

    assert.deepEqual(
      offenders,
      [],
      `these would load more of lib/ into the Open Code server:\n  ${offenders.join('\n  ')}\n` +
        'Reach it through the hook bridge, which runs lib/ in a child process; or, if the server part truly needs ' +
        'it, make it a leaf and add it to LEAVES in test/invariants.test.js.',
    );
  });

  test('and each of those leaves stays one', async () => {
    const offenders = [];
    const found = new Set();
    for (const module of await libModules()) {
      if (!LEAVES.has(module.name)) continue;
      found.add(module.name);
      const { static: statics, dynamic } = importsOf(module);
      for (const target of [...statics, ...dynamic]) {
        if (!LEAVES.get(module.name).includes(target)) offenders.push(`${module.name} imports ${target}`);
      }
    }

    assert.deepEqual(offenders, [], `a module the server part loads imports more of lib/:\n  ${offenders.join('\n  ')}`);
    // A leaf that is not there is checked by nothing above.
    assert.deepEqual([...LEAVES.keys()].filter((name) => !found.has(name)), [], 'LEAVES names a module that does not exist');
  });

  // Open Code reloads a plugin when a module it imports changes, and it finds
  // those modules by their specifiers. A computed one it cannot see: an edit
  // there is not picked up until the server restarts.
  test('every import in opencode/ names its module literally', async () => {
    const offenders = [];
    for (const module of await serverModules()) {
      for (const [call] of lexed(module.source).matchAll(/\bimport\s*\(\s*(?!['"])[^)]*\)/g)) {
        offenders.push(`${module.name}: ${call}`);
      }
    }

    assert.deepEqual(offenders, [], `Open Code does not reload on a change to what these load:\n  ${offenders.join('\n  ')}`);
  });
});

// Open Code names no plugin directory: no variable holds it, and nothing a hook
// or the CLI prints is expanded on the way to the model. The code finds its own
// directory from import.meta.url (PLUGIN_ROOT in lib/config.js) and names a
// plugin file by that absolute path. Comments count too: one that says the path
// comes from the variable is how the variable comes back.
describe('the plugin directory comes from import.meta.url', () => {
  test('lib/ and bin/ do not name CLAUDE_PLUGIN_ROOT', async () => {
    const files = (await libModules()).map(({ name, source }) => ({ name, source }));
    for (const entry of await readdir(join(ROOT, 'bin'))) {
      files.push({ name: `bin/${entry}`, source: await readFile(join(ROOT, 'bin', entry), 'utf8') });
    }

    const named = files.filter(({ source }) => source.includes('CLAUDE_PLUGIN_ROOT')).map(({ name }) => name);

    assert.deepEqual(
      named,
      [],
      `CLAUDE_PLUGIN_ROOT named in: ${named.join(', ')}.\n` +
        'Open Code sets no such variable and expands it nowhere; take the directory from PLUGIN_ROOT in lib/config.js.',
    );
  });
});

// The names and formats of the identifiers a harness gives — the variable that
// names a session, the shape of a run's ID — belong to the harness, and they
// changed when the harness did. lib/harness.js holds them and the rest of lib/
// reads them from there, so that the next change is one file and not a search.
// The call the hooks and commands tell the model to make to move its session
// is the harness's too, and changed with it. Comments count, as above: a
// comment that names the variable is where a second reading of it starts.
describe('harness identifiers have one owner', () => {
  const OWNER = 'lib/harness.js';

  /** Names and formats of harness identifiers, the ones Claude Code gave included. */
  const IDENTIFIERS = [
    ['OPENCODE_SESSION_ID', /\bOPENCODE_SESSION_ID\b/g],
    ['CLAUDE_CODE_SESSION_ID', /\bCLAUDE_CODE_SESSION_ID\b/g],
    ['CLAUDE_PID', /\bCLAUDE_PID\b/g],
    ['ses_ (an Open Code session ID)', /\bses_/g],
    ['tools.opencode.session_move (the call that moves a session)', /\btools\.opencode\.session_move\b/g],
    ["EnterWorktree, ExitWorktree (Claude Code's tools for it)", /\b(?:Enter|Exit)Worktree\b/g],
  ];

  test(`no module of lib/ but ${OWNER} names one`, async () => {
    const named = new Map();
    for (const { name, source } of await libModules()) {
      if (name === OWNER) continue;
      for (const [label, pattern] of IDENTIFIERS) {
        const count = source.match(pattern)?.length ?? 0;
        if (count > 0) named.set(`${name}: ${label}`, count);
      }
    }

    assert.deepEqual(
      named,
      new Map(),
      `harness identifiers named outside ${OWNER}: ${JSON.stringify([...named])}.\n` +
        `Export the name or the format from ${OWNER} and read it from there.`,
    );
  });

  test('and the owner is a leaf, so any module can read from it', async () => {
    const owner = (await libModules()).find((module) => module.name === OWNER);
    assert.ok(owner, `${OWNER} is missing`);

    const { static: statics, dynamic } = importsOf(owner);
    assert.deepEqual([...statics, ...dynamic], []);
  });
});

describe('licensing', () => {
  // The house format, stated here in full rather than sampled from a file that
  // happens to carry it. knowledge/upstream-rules.md tells contributors that a
  // bare `// SPDX-License-Identifier: Apache-2.0` is *not* the format podman-
  // desktop accepts, and preflight fails a pull request that ships one. A
  // repository that says that while carrying the short form itself is the kind
  // of detail a reviewer notices first and trusts least afterwards.
  const HEADER = `/**********************************************************************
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
`;

  test('every module carries the header in full', async () => {
    const missing = (await modules())
      .filter((module) => !module.source.startsWith(HEADER))
      .map((module) => module.name);

    assert.deepEqual(missing, []);
  });

  test('and so does every module of the Open Code server part', async () => {
    const missing = (await modules(join(ROOT, 'opencode'), 'opencode'))
      .filter((module) => !module.source.startsWith(HEADER))
      .map((module) => module.name);

    assert.deepEqual(missing, []);
  });

  test('the entry point carries it under the shebang', async () => {
    const source = await readFile(join(ROOT, 'bin', 'pdkit'), 'utf8');

    // Order matters and only one way round works: a header above `#!` leaves a
    // file the kernel will not execute, and the plugin puts bin/ on PATH.
    assert.ok(source.startsWith('#!/usr/bin/env node\n'), 'the shebang is not first');
    assert.ok(source.startsWith(`#!/usr/bin/env node\n${HEADER}`), 'the header does not follow the shebang');
  });
});
