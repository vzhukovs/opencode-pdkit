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

// Reading back what render.js wrote.
//
// One module for both plan.md and tasks/T*.md because it is one concern: the
// templates define a shape, and something has to hold the other half of that
// contract. Splitting it would put half the shape in one file and half in
// another, which is how a template gains a field nothing reads.
//
// checkPlan lives here for the same reason. The mechanical failures of a plan —
// tasks sharing files, `Done when` written as prose, a requirement with no task
// — are properties of the parsed shape, and section 4 puts them in code
// deliberately: an Opus asked to intersect two lists of paths is an Opus that
// can fail to. What is left for pd-plan-critic is the question no grep answers,
// which is whether the task should exist at all. So are the rules a plan that
// answers the review in writing is held to: a task that owns code lists its
// tests, and its Done when typechecks and lints its files.

import { unsearched } from './absence.js';
import { matches } from './globs.js';
import { warningsFor as probeWarnings } from './probe.js';
import { validateSections } from './render.js';
import { rulesFor } from './review-skill.js';

/**
 * `### T1: title` inside a plan, or `### T5 (replaces T2 and T3): title`.
 *
 * The parenthesis is how an amendment says which tasks a new one takes over
 * from, and it is how A1 on 18915 wrote both of its tasks. The heading without
 * it was the only shape read, so T5 and T6 were not tasks to anything: plan.md
 * carried them and `plan check` still said R7 had no task.
 */
const PLAN_TASK = /^###[ \t]+(T\d+)(?:[ \t]*\(([^)]*)\))?[ \t]*:[ \t]*(.*)$/;

/** Something that starts like a task heading, to name one PLAN_TASK did not read. */
const TASK_LIKE = /^###[ \t]+T\d+\b/;

/** A top-level `- Field:` line, which is what ends a multi-line field. */
const TOP_FIELD = /^-[ \t]*[A-Za-z][\w ()-]*?[ \t]*:/;

/**
 * The fields of a task block that run over several lines, each read into the
 * property of its name. A plan carries none of them now: a task's Context,
 * Tests, Steps and Notes live in its task file. They are still read here, for
 * two writers. A plan written before that split carries them in plan.md, and
 * an amendment's `## Slices affected` carries them, because its block is what
 * the new task file is rendered from.
 */
const BODY_FIELDS = ['steps', 'context', 'notes', 'tests'];

/**
 * The sections of plan.md that answer, before the review, what the review
 * asks: what already exists, the modes the code runs in, the gates of each
 * task, what a pull request body has to say. A plan rendered from the template
 * has all four. One with none of them was written before they were asked, and
 * `checkPlan` reads it as it was written: neither the sections nor the tests
 * and the gates of its tasks are asked of it.
 */
export const ANSWER_SECTIONS = ['Reuse', 'Modes', 'Gates', 'Body must disclose'];

/** Source code, by its extension: what a typecheck, a lint and a test are about. */
const SOURCE = /\.(?:[cm]?[jt]sx?|svelte|vue)$/;

/** What a typecheck reads: TypeScript, and the components that carry it. */
const TYPED = /\.(?:[cm]?tsx?|svelte|vue)$/;

/** Code that tests rather than is tested: a spec, or anything under a tests directory. */
const TEST_CODE = /(?:^|\/)(?:tests?|__tests__|e2e)\/|\.(?:spec|test)\.[cm]?[jt]sx?$/;

/** A declaration: read by the typecheck, with no behavior of its own to test. */
const DECLARATION_FILE = /\.d\.[cm]?ts$/;

/** The rule under a table's heading: dashes, pipes, colons. */
const TABLE_RULE = /^[\s|:-]*-{3}[\s|:-]*$/;

/** Where one program in a `Done when` ends and the next begins. */
const COMMAND_SEPARATOR = /&&|\|\||[;|]/;

/** A typecheck: the package scripts' name for one, or a program they run. */
const TYPECHECK = /\btypecheck\b|\btsc\b|\bsvelte-check\b|\bvue-tsc\b/;

/** A lint: eslint itself, or a package script named for it. */
const LINT = /\beslint\b|\b(?:pnpm|npm|yarn)(?:\s+run)?\s+lint(?::[\w-]+)?\b/;

/** A lint over the whole project rather than over the files it names. */
const WHOLE_PROJECT_LINT = [/\beslint(?:\.js)?\b.*\s\.\/?(?=\s|$)/, /\b(?:pnpm|npm|yarn)(?:\s+run)?\s+lint(?::[\w-]+)?\s*$/];

/** A program that searches text, where one begins: grep and its kin. */
const SEARCH = /(?:^|[\s(!$"'`])(?:grep|egrep|fgrep|rg)(?=\s)/;

/** A count of tests, as a run prints one: `79 passed`, `passed (79)`, `Tests  79`. */
const TEST_COUNT = /\b\d+\s+(?:passed|failed|tests?)\b|\bpassed\s*\(\d+\)|\bTests\s+\d+\b/i;

/** A count of lines, words or bytes. */
const WORD_COUNT = /(?:^|[\s(!$"'`])wc(?=\s)/;

/** The size of a diff rather than what it does. */
const DIFF_SIZE = /\bgit\s+diff\b[^|;&]*--(?:numstat|shortstat|stat)\b/;

/** A word of a command: a quoted string whole, or a run of non-space. */
const COMMAND_WORD = /'[^']*'|"[^"]*"|\S+/g;

/**
 * `- Field: value` at the top level of a list.
 *
 * The whitespace after the colon is spaces and tabs, never `\s`: `\s` matches a
 * newline, so an empty field would capture the line below it and a plan with
 * `- Owns:` left blank would report the next field as its ownership.
 */
const FIELD = /^[ \t]*-[ \t]*([A-Za-z][\w ()-]*?)[ \t]*:[ \t]*(.*)$/;

/** A `Done when` that is an actual command: something inside backticks. */
const BACKTICKED = /`([^`]+)`/;

/** What section 4 refuses to let past approval. */
export const NEEDS_DECISION = '[NEEDS DECISION]';

/**
 * Split a markdown document into sections keyed by heading text.
 *
 * @param {string} text
 * @returns {Map<string, string>} heading (without #) -> body
 */
function sections(text) {
  const found = new Map();
  let heading = '';
  let body = [];

  for (const line of String(text ?? '').split('\n')) {
    const match = /^(#{1,3})\s+(.*)$/.exec(line);
    if (match) {
      if (heading || body.length) found.set(heading, body.join('\n'));
      heading = match[2].trim();
      body = [];
      continue;
    }
    body.push(line);
  }
  found.set(heading, body.join('\n'));

  return found;
}

/**
 * Strip HTML comments. The guidance in a template is written for whoever fills
 * it in, and a parser that read it back would find every rule the comment
 * describes stated as though it had been followed.
 *
 * @param {string} text
 * @returns {string}
 */
function withoutComments(text) {
  return String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * Whether a field says "nothing" rather than listing anything.
 *
 * `(none — verification only, writes no files)` is how a plan writes the
 * ownership of a task that checks rather than writes, and it is a sentence.
 * listOf split it on its comma into `(none — verification only` and
 * `writes no files)`, and `pdkit task sync` stored those two phrases as the
 * files T8 owns — after which nothing downstream could tell them from paths.
 * The empty-ownership rule in checkPlan saw a list of two and passed; `slice
 * set` counted the requirements of the tasks owning each changed file, matched
 * neither phrase against anything, and refused the whole graph because R7, R8
 * and R15 reached no slice — requirements nobody had forgotten (18835).
 *
 * So: prose is not a path, and half a sentence is worse than no answer. An
 * empty list is a claim the rest of the plugin can act on, and it does.
 *
 * @param {string} value
 * @returns {boolean}
 */
function saysNothing(value) {
  const text = String(value ?? '').trim();

  // `(none`, whatever follows it, and the bare word alone. Deliberately not a
  // leading bare `none` with anything after it: `none.spec.ts` is a filename.
  return text === '' || /^[-*\s]*\(\s*none\b/i.test(text) || /^[-*\s]*none\s*\.?\s*$/i.test(text);
}

/**
 * Split a comma or newline separated list, dropping empties and the em dash
 * that templates use for "none".
 *
 * @param {string} value
 * @returns {string[]}
 */
function listOf(value) {
  if (saysNothing(value)) return [];

  return String(value ?? '')
    .split(/[,\n]/)
    .map((entry) => entry.replace(/^\s*[-*]\s*/, '').trim())
    // A code span is markdown decoration exactly like the bullet stripped above,
    // and stripping one while keeping the other is the whole defect. Measured on
    // 18832: a plan wrote its `Owns` section as ``- `path` `` bullets, `task sync`
    // stored the backticks verbatim, and the pre-write hook then refused a write
    // to a file it listed as owned two lines further down its own refusal — for
    // every task and every file, so the plan could not be executed at all.
    //
    // An entry carrying a decoration matches nothing, and nothing ever reports
    // that: the ownership hook has no way to tell a path it should not match from
    // a path it cannot match. That is why this is normalized at the parser rather
    // than asked of whoever writes the task file.
    .map((entry) => entry.replace(/^`(.*)`$/, '$1').trim())
    .filter((entry) => entry !== '' && entry !== '—' && entry !== '-');
}

/**
 * The cases a task's tests list: one per line of a task file's `## Tests`, or
 * of a block's `- Tests:`, the table's heading and its rule left out.
 *
 * A line rather than a parsed row, and any line: a case written as a bullet is
 * still a case, and a cell holding a pipe of its own would cut a row in two.
 * The heading is the line above the rule. A line of dashes and pipes alone, or
 * one that says none, is no case.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function casesIn(text) {
  const lines = withoutComments(text).split('\n').map((line) => line.trim());
  return lines.filter(
    (line, at) => !TABLE_RULE.test(line) && !TABLE_RULE.test(lines[at + 1] ?? '') && line.replace(/[|\s—–-]/g, '') !== '' && !saysNothing(line),
  );
}

/**
 * The lines of a section that lists one item per line, each without its
 * bullet: `- S2: …`, `* S2: …` and `S2: …` are the same line. A blank line is
 * none, and so is a section that says none.
 *
 * @param {string} text
 * @returns {string[]}
 */
function linesOf(text) {
  if (saysNothing(text)) return [];
  return String(text)
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+\.)[ \t]+/, '').trim())
    .filter((line) => line !== '');
}

/** A slice a line names, `S2`, by its number. `S12` is not `S1`. */
const SLICE_NAMED = /\bS(\d+)\b/g;

/**
 * The lines of `Body must disclose` a pull request has to say. The template
 * asks each line to name its slice: a slice's pull request owes the lines that
 * name it and the lines that name none; a single pull request, all of them.
 * `others` counts the lines left to other slices, so a reader is told they
 * exist rather than left to think there were none.
 *
 * A slice is named by the plan's own count, its slice hypothesis. The graph
 * `/pd:slice` cuts can number them otherwise, and the caller that knows the
 * graph departs from the hypothesis says so.
 *
 * @param {string[]} lines
 * @param {number|null|undefined} slice  the slice's index; anything else is a single pull request
 * @returns {{lines: string[], others: number}}
 */
export function disclosuresFor(lines, slice) {
  if (!Number.isInteger(slice)) return { lines: [...lines], others: 0 };

  const mine = [];
  let others = 0;
  for (const line of lines) {
    const named = [...line.matchAll(SLICE_NAMED)].map((found) => Number.parseInt(found[1], 10));
    if (named.length === 0 || named.includes(slice)) mine.push(line);
    else others += 1;
  }
  return { lines: mine, others };
}

/**
 * The tests a document lists under `## Tests`, a case per row: what the
 * quickfix route writes at the end of issue.md before the fix, since it has no
 * task file to write them in. `listed` says whether the section is there at
 * all, which a table with no row is not the same as.
 *
 * @param {string} text
 * @returns {{listed: boolean, cases: string[]}}
 */
export function testsIn(text) {
  const bySection = sections(withoutComments(text));
  return { listed: bySection.has('Tests'), cases: casesIn(bySection.get('Tests') ?? '') };
}

/**
 * The code among a task's owned files, by what is asked of it.
 *
 * `source` is every file of code, specs included: a lint reads them all.
 * `typed` is what a typecheck reads. `behavior` is the code a test is written
 * for — not a spec, not a file under a tests directory, not a declaration —
 * and a task that owns any of it lists its tests. An entry is classed by its
 * extension, a pattern as much as a path; one with none, such as a directory,
 * is not code to this, and nothing here is asked of it.
 *
 * @param {string[]} owns
 * @returns {{source: string[], typed: string[], behavior: string[]}}
 */
export function codeIn(owns) {
  const source = owns.filter((entry) => SOURCE.test(entry));
  return {
    source,
    typed: source.filter((entry) => TYPED.test(entry)),
    behavior: source.filter((entry) => !TEST_CODE.test(entry) && !DECLARATION_FILE.test(entry)),
  };
}

/**
 * What a task's `Done when` leaves out of the gate its code needs: a typecheck
 * when it owns typed code, and a lint over every file of code it owns — the
 * file named, a directory above it named, or the whole project linted.
 *
 * Read off the command, program by program, so a spec named to the test runner
 * is not taken for one the lint reads.
 *
 * @param {PlanTask} task
 * @returns {string[]} one phrase per gap, empty when there is none
 */
function gateGaps(task) {
  const code = codeIn(task.owns);
  if (code.source.length === 0 || !task.command) return [];

  const programs = task.command.split(COMMAND_SEPARATOR).map((program) => program.trim());
  const gaps = [];
  if (code.typed.length > 0 && !programs.some((program) => TYPECHECK.test(program))) gaps.push('runs no typecheck');

  const lints = programs.filter((program) => LINT.test(program));
  if (lints.length === 0) {
    gaps.push('runs no lint');
  } else if (!lints.some((program) => WHOLE_PROJECT_LINT.some((pattern) => pattern.test(program)))) {
    const named = lints.flatMap((program) => program.split(/\s+/)).map((token) => token.replace(/^['"]|['"]$/g, '').replace(/\/$/, ''));
    const unlinted = code.source.filter((entry) => !named.some((path) => path !== '' && path !== '.' && (path === entry || entry.startsWith(`${path}/`))));
    if (unlinted.length > 0) gaps.push(`does not lint ${unlinted.join(', ')}`);
  }
  return gaps;
}

/**
 * What a `Done when` checks besides what the code does: the text of a file,
 * or a count — of tests, of lines, of a diff. One phrase per check, naming
 * the program it is in.
 *
 * Such a check holds the code to its present wording rather than to its
 * behavior. The first review that asks for the same behavior written another
 * way, or for one more test, fails a command that was green, and the fix
 * waits on an amendment of the plan. A requirement is held by a test at a
 * seam; a grep holds a spelling. Reported, never refused: a check of a
 * generated file, or of what a verification task writes, can be what the
 * task is for, and that is the critic's and the person's to say.
 *
 * @param {string|null|undefined} command
 * @returns {string[]}
 */
export function textChecks(command) {
  if (!command) return [];

  /** @type {string[]} */
  const found = [];
  for (const program of programsOf(command)) {
    const shown = `\`${program.length > 60 ? `${program.slice(0, 57)}...` : program}\``;
    const count = TEST_COUNT.exec(program)?.[0] ?? null;
    if (DIFF_SIZE.test(program)) found.push(`measures the size of a diff (${shown})`);
    else if (SEARCH.test(program) && readsFiles(program)) found.push(`searches the text of a file (${shown})`);
    else if (SEARCH.test(program) && count === null) found.push(`searches what a run printed (${shown})`);
    else if (WORD_COUNT.test(program)) found.push(`counts lines (${shown})`);
    if (count !== null) found.push(`expects a number of tests (\`${count}\`)`);
  }
  return [...new Set(found)];
}

/**
 * The programs of a command: split where one ends and the next begins — `&&`,
 * `||`, `;` and a pipe — outside quotes only, so a pattern `'a|b'` or a
 * `"$(… | …)"` stays one program.
 *
 * @param {string} command
 * @returns {string[]}
 */
function programsOf(command) {
  const programs = [];
  let current = '';
  let quote = null;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote !== null) {
      if (char === quote) quote = null;
      current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    const pair = command.slice(index, index + 2);
    if (pair === '&&' || pair === '||') {
      programs.push(current);
      current = '';
      index += 1;
      continue;
    }
    if (char === ';' || char === '|') {
      programs.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  programs.push(current);
  return programs.map((program) => program.trim()).filter(Boolean);
}

/**
 * Whether a search reads files rather than what was piped into it: past its
 * pattern, an operand that is not quoted — a path.
 *
 * The pattern is the first operand, unless an option carries it (`-e`, `-f`,
 * `--regexp`, `--file`), and then every operand is a path. A quoted operand is
 * a pattern or text, never taken for a path.
 *
 * @param {string} program
 * @returns {boolean}
 */
function readsFiles(program) {
  const start = SEARCH.exec(program);
  if (!start) return false;
  const words = (program.slice(start.index).match(COMMAND_WORD) ?? []).slice(1);

  /** @type {string[]} */
  const operands = [];
  let patternInOption = false;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (/^(?:-[a-zA-Z]*[ef]|--regexp|--file)$/.test(word)) {
      patternInOption = true;
      index += 1;
    } else if (/^(?:--regexp=|--file=|-[a-zA-Z]*[ef]\S)/.test(word)) {
      patternInOption = true;
    } else if (!word.startsWith('-')) {
      operands.push(word);
    }
  }

  const paths = patternInOption ? operands : operands.slice(1);
  return paths.some((word) => !/^['"]/.test(word) && word.replace(/[)"'`]+$/, '') !== '');
}

/**
 * One task as the plan states it, parsed back out of plan.md.
 *
 * `owns` is the field with teeth: the pre-write hook reads it, and two tasks
 * claiming one file is refused, so the plan decides who may write what before
 * any worker starts. `doneWhen` keeps the original wording alongside the
 * extracted `command` because a refusal that quotes the plan is arguable with;
 * one that paraphrases it is not.
 *
 * `replaces` is read from the heading's `(replaces T2 and T3)` or from a
 * `- Replaces:` field, and `replacedBy` is its other end, filled in by
 * parsePlan when a later task in the same plan takes this one over. A replaced
 * task stays in the plan and keeps its ID — the reason R-IDs are never
 * renumbered holds for T-IDs as well — but it is not checked as live work.
 *
 * @typedef {object} PlanTask
 * @property {string} id
 * @property {string} title
 * @property {string[]} satisfies
 * @property {string[]} owns
 * @property {string|null} command   null when `Done when` is not a command
 * @property {string} doneWhen       as written, so a refusal can quote it
 * @property {string} intent         the `- Intent:` line, '' when there is none
 * @property {string} steps          the `- Steps:` field with its indented lines, dedented; '' in a plan, which leaves it to the task file
 * @property {string} context        the `- Context:` field, read the same way
 * @property {string} notes          the `- Notes:` field, read the same way
 * @property {string} tests          the `- Tests:` field, read the same way: an amendment's block carries the cases of its task there
 * @property {string[]} after        the tasks that must be done before this one starts, from `- After:`
 * @property {string|null} slice     the `- Slice:` field as written, null when there is none
 * @property {string[]} replaces     the tasks this one takes over from
 * @property {string|null} [replacedBy]
 * @property {string} block          the task as written, heading included
 */

/**
 * A plan read back from disk, in the shape `plan check` and the auditor need.
 *
 * Parsed rather than kept as a structure, because plan.md is the artefact a
 * human reads and edits — a JSON twin would drift from it and one of the two
 * would be wrong without saying so. `needsDecision` is surfaced separately
 * because an unanswered `[NEEDS DECISION]` blocks approval: an unasked question
 * does not disappear, it becomes an assumption nobody agreed to.
 *
 * @typedef {object} Plan
 * @property {number|null} issue
 * @property {string[]} requirements
 * @property {string} e2eCoverage
 * @property {PlanTask[]} tasks
 * @property {string} sliceHypothesis
 * @property {number|null} sliceCount   the header's `Slice hypothesis: N slices`, null when it names no number
 * @property {string} context  the body of `## Context`
 * @property {string[]} answers  the ANSWER_SECTIONS the plan has, in that order; none in a plan written before them
 * @property {string[]} bodyMustDisclose  the lines of `## Body must disclose`, each without its bullet; none when it says none, or has no such section
 * @property {string} openDecisions  the body of `## Open decisions`; '' when it says none
 * @property {boolean} needsDecision
 */

/**
 * Parse a rendered plan.
 *
 * @param {string} text
 * @returns {Plan}
 */
export function parsePlan(text) {
  const clean = withoutComments(text);
  const bySection = sections(clean);

  // Read from the whole document rather than from a "header" section: the
  // first line of a plan is itself a heading, so the fields under it belong to
  // that heading's body and there is no unnamed section to look in. These
  // field names appear nowhere else in the shape.
  const issue = /PLAN:\s*DESKTOP-(\d+)/.exec(clean);
  const requirements = /^-[ \t]*Requirements:[ \t]*(.*)$/m.exec(clean);
  const e2e = /^-[ \t]*e2e coverage:[ \t]*(.*)$/im.exec(clean);
  const sliceCount = /^-[ \t]*Slice hypothesis:[ \t]*(\d+)/im.exec(clean);

  const tasks = tasksIn(bySection);
  for (const task of tasks) {
    task.replacedBy = tasks.find((other) => other !== task && other.replaces.includes(task.id))?.id ?? null;
  }

  return {
    tasks,
    issue: issue ? Number.parseInt(issue[1], 10) : null,
    requirements: requirements ? listOf(requirements[1].replace(/\(.*\)/, '')) : [],
    e2eCoverage: e2e ? e2e[1].trim() : '',
    context: (bySection.get('Context') ?? '').trim(),
    answers: ANSWER_SECTIONS.filter((name) => new RegExp(`^##[ \\t]+${name}[ \\t]*$`, 'im').test(clean)),
    bodyMustDisclose: linesOf(bySection.get('Body must disclose') ?? ''),
    sliceHypothesis: (bySection.get('Slice hypothesis') ?? '').trim(),
    sliceCount: sliceCount ? Number.parseInt(sliceCount[1], 10) : null,
    openDecisions: saysNothing(bySection.get('Open decisions')) ? '' : (bySection.get('Open decisions') ?? '').trim(),
    needsDecision: clean.includes(NEEDS_DECISION),
  };
}

/**
 * Collect the tasks out of a split plan.
 *
 * Each `### T<n>:` is its own section by the time the document has been split,
 * which is why tasks are read from the section map rather than by scanning the
 * body of `## Tasks` — that body ends at the first task heading.
 *
 * Both shapes of a block read the same header: the one the template writes
 * now, which ends at `- Intent:`, and the one written before it, which goes on
 * with `- Steps:` and `- Context:`. A plan already approved in the older shape
 * keeps its tasks, its order and its ownership.
 *
 * @param {Map<string, string>} bySection
 * @returns {PlanTask[]}
 */
function tasksIn(bySection) {
  const tasks = [];

  for (const [heading, body] of bySection) {
    const match = PLAN_TASK.exec(`### ${heading}`);
    if (!match) continue;

    const task = {
      id: match[1],
      title: match[3].trim(),
      satisfies: [],
      owns: [],
      command: null,
      doneWhen: '',
      intent: '',
      steps: '',
      context: '',
      notes: '',
      tests: '',
      rules: /** @type {number[]|null} */ (null),
      after: [],
      slice: null,
      replaces: replacedIn(match[2] ?? ''),
      block: `### ${heading}\n${body}`.replace(/\s+$/, ''),
    };

    // A multi-line field runs to the next top-level `- Field:`, so an indented
    // `- Owns: …` inside a step is part of the step, not the task's ownership.
    /** @type {{name: 'steps'|'context'|'notes'|'tests', lines: string[]}|null} */
    let open = null;
    for (const line of body.split('\n')) {
      if (open !== null && !TOP_FIELD.test(line)) {
        open.lines.push(line);
        continue;
      }
      if (open !== null) {
        task[open.name] = dedent(open.lines);
        open = null;
      }

      const field = FIELD.exec(line);
      if (!field) continue;

      const name = field[1].toLowerCase();
      if (BODY_FIELDS.includes(name)) open = { name: /** @type {'steps'|'context'|'notes'|'tests'} */ (name), lines: field[2].trim() ? [field[2].trim()] : [] };
      else if (name === 'intent') task.intent = field[2].trim();
      else if (name === 'satisfies') task.satisfies = listOf(field[2]);
      else if (name === 'owns') task.owns = listOf(field[2]);
      else if (name === 'replaces') task.replaces = [...new Set([...task.replaces, ...replacedIn(`replaces ${field[2]}`)])];
      // Every T-ID on the line and nothing else, so `T20, T7`, `T20 and T7` and
      // `T20 (its typing)` all say the same. `—` and `(none)` name no task.
      else if (name === 'after') task.after = [...new Set(field[2].match(/\bT\d+\b/g) ?? [])];
      else if (name === 'slice') task.slice = field[2].trim() || null;
      else if (name === 'rules') task.rules = sectionsCited(field[2]);
      else if (name === 'done when') {
        task.doneWhen = field[2].trim();
        const command = BACKTICKED.exec(field[2]);
        task.command = command ? command[1].trim() : null;
      }
    }
    if (open !== null) task[open.name] = dedent(open.lines);
    tasks.push(task);
  }

  return tasks;
}

/**
 * The task IDs a `(replaces …)` parenthesis names.
 *
 * Every T-ID in it, so `replaces T2 and T3`, `replaces T2, T3` and A1's
 * `replaces T4's gate` all say what they mean. A parenthesis that does not start
 * with `replaces` is a remark, and a T-ID in a remark withdraws nothing.
 *
 * @param {string} text
 * @returns {string[]}
 */
function replacedIn(text) {
  if (!/^\s*replaces\b/i.test(text)) return [];
  return [...new Set(text.match(/\bT\d+\b/g) ?? [])];
}

/**
 * Lines with their common indentation taken off, trailing blank lines dropped.
 *
 * @param {string[]} lines
 * @returns {string}
 */
function dedent(lines) {
  const kept = [...lines];
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
  const indent = Math.min(...kept.filter((line) => line.trim()).map((line) => /^[ \t]*/.exec(line)[0].length));
  return kept.map((line) => line.slice(Number.isFinite(indent) ? indent : 0)).join('\n');
}

/**
 * One task file, parsed — what the implementer is handed and what it owes back.
 *
 * The same task the plan declares, read from tasks/T<k>.md rather than from the
 * plan, because that file is what `task sync` writes the ownership map from and
 * what a worker re-reads before starting.
 *
 * @typedef {object} Task
 * @property {string} id
 * @property {string} title
 * @property {number|null} issue
 * @property {string[]} satisfies
 * @property {string[]} owns
 * @property {string|null} command
 * @property {string} expected
 * @property {string} status
 * @property {Withdrawal|null} withdrawn  null for a live task
 * @property {string[]} tests  the cases under `## Tests`, one per row as written; none in a task file written before the section
 * @property {number[]|null} rules  the sections of upstream's rules its `## Rules` cites; null in a task file with no such section
 */

/**
 * Why a task is no longer part of the plan.
 *
 * Withdrawn, never deleted and never renumbered: a receipt, a journal line or a
 * PR body that names T2 has to keep finding T2, and finding it marked is how a
 * reader learns the plan moved. `amendment` is null only for a status written
 * by hand without one, which is still a withdrawal and still refused work.
 *
 * @typedef {object} Withdrawal
 * @property {string|null} amendment
 * @property {string[]} replacedBy
 */

/**
 * Parse a task file (templates/task.md).
 *
 * The `Owns` set read here is the one `pdkit task sync` puts into state.json
 * for the pre-write hook, which makes this the authority on what a task may
 * write. That is deliberate: the task file comes from the plan, so the hook
 * guards what was agreed rather than what somebody typed into a command.
 *
 * @param {string} text
 * @returns {Task}
 */
export function parseTask(text) {
  const clean = withoutComments(text);
  const bySection = sections(clean);

  const title = /^#[ \t]+(T\d+)[ \t]*:[ \t]*(.*)$/m.exec(clean);
  const issue = /^-[ \t]*Issue:[ \t]*(\d+)/m.exec(clean);
  const satisfies = /^-[ \t]*Satisfies:[ \t]*(.*)$/m.exec(clean);
  const status = /^-[ \t]*Status:[ \t]*(.*)$/m.exec(clean);

  const doneWhen = bySection.get('Done when') ?? '';
  const command = /```(?:bash|sh)?\n([\s\S]*?)\n```/.exec(doneWhen);
  const expected = /^Expected:[ \t]*(.*)$/m.exec(doneWhen);

  return {
    id: title ? title[1] : '',
    title: title ? title[2].trim() : '',
    issue: issue ? Number.parseInt(issue[1], 10) : null,
    satisfies: satisfies ? listOf(satisfies[1]) : [],
    owns: listOf(bySection.get('Owns') ?? ''),
    command: command ? command[1].trim() : null,
    expected: expected ? expected[1].trim() : '',
    status: status ? status[1].trim() : '',
    withdrawn: withdrawalOf(status ? status[1] : ''),
    tests: casesIn(bySection.get('Tests') ?? ''),
    rules: bySection.has('Rules') ? sectionsCited(bySection.get('Rules') ?? '') : null,
  };
}

/**
 * The sections of upstream's rules a line or a section cites, as `§n`, each
 * once, in order.
 *
 * @param {string} text
 * @returns {number[]}
 */
export function sectionsCited(text) {
  return [...new Set([...String(text ?? '').matchAll(/§\s*(\d+)/g)].map((match) => Number(match[1])))];
}

/**
 * The parts of a task a review round compares, in the order they are reported.
 *
 * `Other` is every line of the task in none of the named parts — the Status
 * line of a task file, a `- Replaces:` field — so a change there is reported
 * as a change rather than lost between the names.
 */
export const TASK_PARTS = ['Title', 'Satisfies', 'Owns', 'Done when', 'After', 'Slice', 'Intent', 'Rules', 'Context', 'Tests', 'Steps', 'Notes', 'Other'];

/** The TASK_PARTS name a field or a section heading stands for: `Other` when it names none. */
function partNamed(name) {
  const lower = String(name).trim().toLowerCase();
  return TASK_PARTS.find((part) => part !== 'Title' && part !== 'Other' && part.toLowerCase() === lower) ?? 'Other';
}

/** A part as compared: trailing whitespace off each line, blank lines off both ends. */
function partText(lines) {
  const kept = lines.map((line) => line.replace(/[ \t]+$/, ''));
  while (kept.length > 0 && kept[0] === '') kept.shift();
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop();
  return kept.join('\n');
}

/** A map of line lists, each turned into its compared text. */
function partsOf(lines) {
  return new Map([...lines].map(([name, list]) => [name, partText(list)]));
}

/**
 * plan.md cut into the parts a review round compares.
 *
 * `sections` holds the lines before the first `## ` heading under `''` — the
 * title and the header fields — then each `## ` section by its heading;
 * `Tasks` holds only what precedes its first task. `tasks` holds each
 * `### T<k>` block by ID, cut into TASK_PARTS: the heading is `Title`, a
 * top-level `- Field:` line starts the part it names, and the lines under it
 * continue it — the same field lines parsePlan reads. A `###` heading that is
 * not a task ends the block, as it does for parsePlan.
 *
 * Comments are left out: they are the template's guidance, not the plan.
 *
 * @param {string} text
 * @returns {{sections: Map<string, string>, tasks: Map<string, Map<string, string>>}}
 */
export function planParts(text) {
  /** @type {Map<string, string[]>} */
  const sections = new Map([['', []]]);
  /** @type {Map<string, Map<string, string[]>>} */
  const tasks = new Map();
  let section = '';
  /** @type {Map<string, string[]>|null} */
  let task = null;
  let part = 'Other';

  const add = (map, name, line) => map.set(name, [...(map.get(name) ?? []), line]);

  for (const line of withoutComments(text).split('\n')) {
    const heading = /^##[ \t]+(.*)$/.exec(line);
    if (heading) {
      section = heading[1].trim();
      sections.set(section, sections.get(section) ?? []);
      task = null;
      continue;
    }
    const taskHeading = PLAN_TASK.exec(line);
    if (taskHeading) {
      task = new Map([['Title', [line.replace(/^###[ \t]+/, '')]]]);
      tasks.set(taskHeading[1], task);
      part = 'Other';
      continue;
    }
    if (/^###[ \t]/.test(line)) task = null;
    if (task === null) {
      add(sections, section, line);
      continue;
    }

    const field = TOP_FIELD.test(line) ? FIELD.exec(line) : null;
    if (field) {
      part = partNamed(field[1]);
      add(task, part, part === 'Other' ? line : field[2]);
      continue;
    }
    add(task, part, line);
  }

  return {
    sections: partsOf(sections),
    tasks: new Map([...tasks].map(([id, parts]) => [id, partsOf(parts)])),
  };
}

/**
 * A task file cut into the parts a review round compares.
 *
 * The `# T<k>:` heading is `Title`; above the first `## ` heading, `- Satisfies:`
 * is `Satisfies` and every other line `Other`; below it, each `## ` section is
 * the part its heading names, or `Other` with its heading when it names none.
 *
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function taskParts(text) {
  /** @type {Map<string, string[]>} */
  const parts = new Map();
  const add = (name, line) => parts.set(name, [...(parts.get(name) ?? []), line]);
  /** @type {string|null} null above the first `## ` heading */
  let part = null;

  for (const line of withoutComments(text).split('\n')) {
    const title = /^#[ \t]+(T\d+\b.*)$/.exec(line);
    if (title && part === null && !parts.has('Title')) {
      add('Title', title[1]);
      continue;
    }
    const heading = /^##[ \t]+(.*)$/.exec(line);
    if (heading) {
      part = partNamed(heading[1]);
      if (part === 'Other') add('Other', line);
      continue;
    }
    if (part === null) {
      const satisfies = /^-[ \t]*Satisfies:[ \t]*(.*)$/.exec(line);
      add(satisfies ? 'Satisfies' : 'Other', satisfies ? satisfies[1] : line);
      continue;
    }
    add(part, line);
  }

  return partsOf(parts);
}

/**
 * A declaration in a frozen interface: `export class X`, `interface X`,
 * `function x`, `type X`, `enum X`. Not `namespace`: its name is often a word
 * plain prose uses too (`window`), and the functions declared in it are read.
 */
const DECLARATION = /^[ \t]*(?:export[ \t]+)?(?:declare[ \t]+)?(?:default[ \t]+)?(?:abstract[ \t]+)?(?:interface|class|type|enum|function)[ \t]+([A-Za-z_$][\w$]*)/;

/**
 * The entries of a plan's `## Frozen interfaces`.
 *
 * The section is cut at blank lines, the way a plan writes it: one boundary —
 * a file's signatures, a contract between two tasks — per paragraph, with the
 * task that defines it named in a comment. Each entry carries the task IDs it
 * names, anywhere in it, and the names it declares, on code lines only, since
 * a comment is prose. Fence lines are not part of any entry. `line` is 1-based
 * in plan.md as written, comments included; `text` is the entry's lines, which
 * is what says whether an entry changed between two versions of a plan, since
 * its line moves with any edit above it.
 *
 * @param {string} text
 * @returns {Array<{line: number, head: string, text: string, tasks: string[], declares: string[]}>}
 */
export function frozenInterfaces(text) {
  // Comments blanked rather than cut, so the line numbers stay those of the file.
  const lines = String(text ?? '')
    .replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ''))
    .split('\n');
  const start = lines.findIndex((line) => /^##[ \t]+Frozen interfaces[ \t]*$/i.test(line));
  if (start === -1) return [];

  /** @type {Array<{line: number, lines: string[]}>} */
  const paragraphs = [];
  let open = false;
  for (let at = start + 1; at < lines.length && !/^##?[ \t]/.test(lines[at]); at++) {
    const line = lines[at];
    if (/^[ \t]*(```|~~~)/.test(line) || line.trim() === '') {
      open = false;
      continue;
    }
    if (!open) paragraphs.push({ line: at + 1, lines: [] });
    open = true;
    paragraphs[paragraphs.length - 1].lines.push(line);
  }

  return paragraphs.map((paragraph) => ({
    line: paragraph.line,
    head: paragraph.lines[0].trim(),
    text: paragraph.lines.join('\n'),
    tasks: [...new Set(paragraph.lines.join('\n').match(/\bT\d+\b/g) ?? [])],
    declares: [
      ...new Set(
        paragraph.lines
          .filter((line) => !/^[ \t]*(\/\/|\/\*|\*)/.test(line))
          .map((line) => DECLARATION.exec(line)?.[1])
          .filter((name) => name !== undefined),
      ),
    ],
  }));
}

/** `withdrawn by A1 (replaced by T5)`, as a task file's Status says it. */
const WITHDRAWN = /^\s*withdrawn\b/i;

/**
 * Read a task's Status line as a withdrawal, or null when it is not one.
 *
 * @param {string} status
 * @returns {Withdrawal|null}
 */
export function withdrawalOf(status) {
  const text = String(status ?? '');
  if (!WITHDRAWN.test(text)) return null;

  const amendment = /\bby[ \t]+(A\d+)\b/i.exec(text);
  const replaced = /replaced[ \t]+by[ \t]+([^)]*)/i.exec(text);
  return {
    amendment: amendment ? amendment[1].toUpperCase() : null,
    replacedBy: replaced ? [...new Set(replaced[1].match(/\bT\d+\b/g) ?? [])] : [],
  };
}

/**
 * The Status a withdrawn task file carries. The other half of withdrawalOf.
 *
 * @param {Withdrawal} withdrawal
 * @returns {string}
 */
export function withdrawnStatus(withdrawal) {
  const by = withdrawal.amendment ? ` by ${withdrawal.amendment}` : '';
  const replaced = withdrawal.replacedBy.length > 0 ? ` (replaced by ${withdrawal.replacedBy.join(', ')})` : '';
  return `withdrawn${by}${replaced}`;
}

/** `- Status: pending` in a task file. */
const TASK_STATUS = /^([ \t]*-[ \t]*Status:[ \t]*)(.*)$/m;

/**
 * Rewrite the Status line of a task file, keeping everything else byte for byte.
 *
 * The same targeted replacement as setAmendmentStatus, for the same reason: what
 * was written into the task after it was rendered is the record. Null when there
 * is no Status line, so the caller says so rather than reporting it written.
 *
 * @param {string} text
 * @param {string} status
 * @returns {string|null}
 */
export function setTaskStatus(text, status) {
  if (!TASK_STATUS.test(text)) return null;
  return text.replace(TASK_STATUS, (_match, prefix) => `${prefix}${status}`);
}

/**
 * One reason an artefact was refused, named by the check that refused it.
 *
 * `check` rather than a severity, because these are not ranked: every problem
 * here is disqualifying, and the caller prints them together so one round trip
 * shows all of them instead of revealing them one at a time.
 *
 * @typedef {object} Problem
 * @property {string} check
 * @property {string} detail
 */

/**
 * The mechanical review of a plan.
 *
 * Everything here is a property of the parsed shape, and everything here is
 * blocking except where noted: these are the failures section 4 says get a plan
 * redone rather than patched.
 *
 * A task another task replaces, or one the record holds as withdrawn, is left
 * out of every check: it keeps its ID and its place in the plan, and it is not
 * work anybody is going to do. Checking it would report the requirements an
 * amendment withdrew as cited by the tasks it withdrew with them.
 *
 * `probe` is the record of `pdkit plan probe`. Given, each live task whose
 * `Done when` was never run, ran as another command, or did not exit 0 gets a
 * warning saying what was measured. Not given — the audit's call — and nothing
 * is said about it either way.
 *
 * A plan with any of ANSWER_SECTIONS is held to what the review would ask of
 * it: every task that owns code lists its tests — in its task file, from
 * `tasks`, or in its block while it has none, as an amendment's task does —
 * and typechecks and lints its files in its `Done when`; and one whose `Done
 * when` already passed on the base is warned about. A plan with none of those
 * sections was written before they were asked: none of that is asked of it,
 * the sections included, and a warning says so, so that its pass is not read
 * as theirs.
 *
 * @param {{plan: Plan, content?: string, record?: {requirements?: {ids: string[], frozen: boolean}, withdrawn?: Record<string, unknown>}, probe?: Record<string, import('./probe.js').ProbeRun>, tasks?: Record<string, Task>}} input
 * @returns {Promise<{ok: boolean, problems: Problem[], warnings: Problem[]}>}
 */
export async function checkPlan(input) {
  const plan = input.plan;
  /** @type {Problem[]} */
  const problems = [];
  /** @type {Problem[]} */
  const warnings = [];
  const answered = (plan.answers ?? []).length > 0;

  if (input.content !== undefined) {
    const structure = await validateSections('plan', input.content);
    for (const missing of structure.missing) {
      if (!answered && ANSWER_SECTIONS.includes(missing)) continue;
      problems.push({ check: 'sections', detail: `the plan has no "${missing}" section` });
    }
  }
  if (!answered) {
    warnings.push({
      check: 'format',
      detail:
        `the plan has none of the sections ${ANSWER_SECTIONS.slice(0, -1).join(', ')} and ${ANSWER_SECTIONS.at(-1)}: written before they were asked, ` +
        'it is not held to them, and its tasks are not held to "## Tests" or to a typecheck and a lint in "Done when"',
    });
  }

  // The requirement set the plan declares, cross-checked against the one the
  // issue has **allocated** — not against the frozen set, and the difference is
  // the point. Freezing happens at plan approval, so a check that waited for it
  // would be inert during the only phase that writes a plan. Reading the
  // allocated ids instead means a plan that invents an R-ID is caught before
  // anybody approves it: on 18832 a replan introduced R9 for work moved into
  // scope, and this is what would have refused it had the id never been
  // allocated through `pdkit ids requirement`.
  //
  // An empty set is a set, and the check read one as no record at all: a plan
  // over R1 and R2 passed on an issue that had allocated nothing, its set was
  // frozen empty, and the approved plan traced to nothing. Only a record not
  // given, or one that carries no set, has none to check against; and the
  // quickfix route allocates none by design, tracing by issue number. On any
  // other route an empty set is one line, not a line per R-ID the plan cites:
  // what is missing is the allocation.
  const declared = plan.requirements;
  const allocated = input.record?.route === 'quickfix' ? null : (input.record?.requirements?.ids ?? null);

  if (allocated && allocated.length === 0) {
    const cited =
      declared.length > 0 ? `the plan's ${declared.join(', ')} ${declared.length === 1 ? 'traces' : 'trace'} to nothing on record` : 'the plan traces to nothing on record';
    problems.push({ check: 'requirements', detail: `the issue has no R-ID allocated, so ${cited}: R-IDs are allocated by \`pdkit ids requirement\`, in triage's record step` });
  } else if (allocated) {
    for (const id of declared) {
      if (!allocated.includes(id)) problems.push({ check: 'requirements', detail: `the plan cites ${id}, which the issue does not have` });
    }
    for (const id of allocated) {
      if (!declared.includes(id)) problems.push({ check: 'requirements', detail: `${id} is allocated on the issue but the plan does not list it` });
    }
  }

  const withdrawn = input.record?.withdrawn ?? {};
  const live = plan.tasks.filter((task) => !task.replacedBy && !(task.id in withdrawn));

  if (live.length === 0) {
    problems.push({ check: 'tasks', detail: plan.tasks.length === 0 ? 'the plan has no tasks' : 'every task in the plan is withdrawn' });
  }

  const known = new Set(declared.length ? declared : (allocated ?? []));
  const covered = new Set();

  for (const task of live) {
    // A task that owns no files is a verification: a whole-suite gate, a
    // measurement, a run over a tree no other task touches. That is a shape a
    // plan is entitled to, and refusing it is what pushed two runs into writing
    // `(none — verification only, writes no files)` where paths go, which is
    // where the 18835 failure started. What makes it legitimate is `Done when`:
    // a task that writes nothing and runs nothing does nothing, and a task with
    // no ownership is not unconstrained — the pre-write hook refuses every file
    // for an empty Owns set, which is the whole of what a verification may do.
    if (task.owns.length === 0 && !task.command) {
      problems.push({
        check: 'owns',
        detail: `${task.id} owns no files and has no executable "Done when" — it writes nothing and checks nothing`,
      });
    }
    // Section 4, rule 4. A warning rather than a refusal: the threshold is
    // judgment, and a task touching four files is a conversation, not a defect.
    if (task.owns.length > 3) {
      warnings.push({ check: 'owns', detail: `${task.id} owns ${task.owns.length} files; the plan rule is one to three` });
    }

    if (!task.command) {
      problems.push({
        check: 'done-when',
        detail: `${task.id} has no executable "Done when"${task.doneWhen ? `: "${task.doneWhen}"` : ''} — prose cannot be checked by anyone except its author`,
      });
    }
    // A warning, whatever the plan's age: a plan approved with such checks is
    // not wrong to have them, and its exit stays what it was. What the
    // warning buys is the critic's and the person's look before approval.
    const shape = textChecks(task.command);
    if (shape.length > 0) {
      warnings.push({
        check: 'done-when-text',
        detail:
          `${task.id}'s Done when ${shape.join('; ')}: it holds the code to its wording, and fails when a review asks for the same behavior ` +
          'written otherwise, or for one more test — a test at the agreed seam holds the behavior',
      });
    }

    if (task.satisfies.length === 0) {
      problems.push({ check: 'satisfies', detail: `${task.id} satisfies no requirement` });
    }
    for (const id of task.satisfies) {
      covered.add(id);
      if (known.size > 0 && !known.has(id)) {
        problems.push({ check: 'satisfies', detail: `${task.id} satisfies ${id}, which the plan does not list` });
      }
    }

    if (!answered) continue;

    // The list the implementer writes and the review checks. A test-only task,
    // a declaration or a verification has none to list: its tests are its work,
    // or there is no behavior of its own.
    const behavior = codeIn(task.owns).behavior;
    const file = input.tasks?.[task.id];
    if (behavior.length > 0 && (file ? file.tests : casesIn(task.tests)).length === 0) {
      problems.push({
        check: 'tests',
        detail: `${task.id} owns code (${behavior.join(', ')}) and lists no test case under "## Tests" — that list is what the implementer writes and the review checks`,
      });
    }
    const gaps = gateGaps(task);
    if (gaps.length > 0) {
      problems.push({
        check: 'gates',
        detail: `${task.id}'s Done when ${gaps.join(' and ')}: an error its own command does not show surfaces in a later task, which may not write the file`,
      });
    }

    // The sections of upstream's rules whose area the task's files lie in:
    // the least its `Rules` names, since the implementer reads those twice and
    // reports on each. Left out is a warning — a plan written before the
    // section, or a task that writes nothing — and a list that omits one of
    // them is a statement about the task that is not true.
    const owns = file?.owns ?? task.owns;
    const named = file ? file.rules : task.rules;
    const required = owns.length === 0 ? [] : rulesFor(owns, []).map((area) => area.number);
    if (required.length > 0 && (named === null || named === undefined)) {
      warnings.push({
        check: 'rules',
        detail: `${task.id} names no Rules: the sections whose area its files lie in are ${required.map((number) => `§${number}`).join(', ')} (pdkit rules for <its files>)`,
      });
    } else if (required.length > 0 && named) {
      const missing = required.filter((number) => !named.includes(number));
      if (missing.length > 0) {
        problems.push({
          check: 'rules',
          detail: `${task.id}'s Rules leaves out ${missing.map((number) => `§${number}`).join(', ')}, whose area its files lie in: the implementer reads the sections its task names, and the review reads them all`,
        });
      }
    }
  }

  for (const id of known) {
    if (!covered.has(id)) problems.push({ check: 'coverage', detail: `${id} has no task` });
  }

  problems.push(...overlaps(live));
  problems.push(...taskOrder(plan.tasks, withdrawn).problems.map(({ check, detail }) => ({ check, detail })));

  // Context lines cite `file:line`, and a line saying something is absent from
  // the codebase or an API has no line to cite, so until this check it passed
  // with nothing behind it. A cut read and a name borrowed from another project
  // both arrive as exactly such a line. It cites the search instead. An absence
  // scoped to a place cites that place and is read like any other line.
  for (const claim of unsearched(plan.context ?? '')) {
    problems.push({
      check: 'absence',
      detail:
        `Context says something is absent, citing neither a place nor a search: "${claim.text.slice(0, 120)}" — ` +
        'add `searched: <query> in <where> -> 0` (case-insensitive, no window, the concept as well as the name), ' +
        'or the `file:line` range it was read in',
    });
  }

  if (plan.needsDecision) {
    problems.push({
      check: 'decisions',
      detail: `the plan still contains ${NEEDS_DECISION} — an unasked question does not disappear, it becomes an assumption nobody agreed to`,
    });
  }
  if (plan.e2eCoverage === '' || /^<.*>$/.test(plan.e2eCoverage)) {
    problems.push({ check: 'e2e', detail: 'e2e coverage is not decided; deciding afterwards produces a test for what was built rather than for what was required' });
  }
  if (plan.sliceHypothesis === '') {
    problems.push({ check: 'slice-hypothesis', detail: 'there is no slice hypothesis; planning without one produces a diff that cannot be cut without redoing the work' });
  }
  if (input.probe !== undefined) {
    // What has to fail before its change: the Done when of a task that changes
    // code, in a plan held to the review's questions.
    const proving = new Set(answered ? live.filter((task) => codeIn(task.owns).behavior.length > 0).map((task) => task.id) : []);
    warnings.push(...probeWarnings(live, input.probe, proving));
  }

  return { ok: problems.length === 0, problems, warnings };
}

/**
 * Tasks whose ownership overlaps.
 *
 * Two patterns can overlap in ways nothing can decide in general, so this
 * checks what is decidable and says nothing about the rest: the same entry in
 * two tasks, and one task's literal path claimed by another task's pattern.
 * Those are the shapes real plans produce.
 *
 * @param {PlanTask[]} tasks
 * @returns {Problem[]}
 */
function overlaps(tasks) {
  /** @type {Problem[]} */
  const found = [];

  for (const [index, task] of tasks.entries()) {
    for (const other of tasks.slice(index + 1)) {
      for (const entry of task.owns) {
        for (const candidate of other.owns) {
          const collides =
            entry === candidate ||
            (!hasWildcard(entry) && safeMatch(entry, candidate)) ||
            (!hasWildcard(candidate) && safeMatch(candidate, entry));

          if (collides) {
            found.push({
              check: 'exclusive-owns',
              detail: `${task.id} and ${other.id} both claim ${entry === candidate ? entry : `${entry} / ${candidate}`} — exclusive ownership is what lets them run in parallel`,
            });
          }
        }
      }
    }
  }

  return found;
}

/**
 * The order the live tasks of a plan run in, and what each one waits for.
 *
 * Written because the order had no home. A plan put it in the sequence of its
 * task blocks, in the slice table, and in steps like "run only after T20" — all
 * prose — and the exec skill said nothing about order at all. On a multi-slice
 * issue the first exec session started at T1 although the plan listed the
 * safety-net e2e task ahead of it, ran that task later on a tree whose DI
 * container could not start, and spent an amendment round finding out why. The
 * order the reviewer worked out after the second amendment lived only in chat,
 * and the next session ran a different one.
 *
 * Two inputs, and they mean different things. `- After:` is a constraint: a
 * task does not start until every task it names is done. The position of the
 * block in the plan is a preference: among the tasks free to start, the one
 * written first goes first. A task an amendment adds lands at the end of
 * `## Tasks`, so it takes the position of the first task it replaces — otherwise
 * a replacement for T1 would queue behind the whole-suite gate.
 *
 * An `After` naming a withdrawn task is read as naming what replaced it. An
 * amendment adds blocks and never rewrites the others, so `After: T10` in a task
 * untouched by the amendment that replaced T10 with T20 means T20, and refusing
 * the plan for it would ask for a rewrite the amendment flow forbids. A task
 * withdrawn with no replacement leaves nothing to wait for.
 *
 * @param {PlanTask[]} tasks
 * @param {Record<string, {replacedBy?: string[]}>} [withdrawn]   the record's withdrawals
 * @returns {{order: string[], dependsOn: Map<string, string[]>, problems: Array<Problem & {tasks: string[]}>}}
 *   `order` holds every live task, `dependsOn` the live tasks each one waits for
 */
export function taskOrder(tasks, withdrawn = {}) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const isLive = (task) => !task.replacedBy && !(task.id in withdrawn);
  const live = tasks.filter(isLive);

  const successors = (id) => [...new Set([...(withdrawn[id]?.replacedBy ?? []), ...(byId.get(id)?.replacedBy ? [byId.get(id).replacedBy] : [])])];

  /** The live tasks an ID stands for now, or null when nothing ever had it. */
  const resolve = (id, seen = new Set()) => {
    if (seen.has(id)) return [];
    seen.add(id);
    const task = byId.get(id);
    if (task && isLive(task)) return [id];
    if (!task && !(id in withdrawn)) return null;
    return successors(id).flatMap((next) => resolve(next, seen) ?? []);
  };

  /** @type {Array<Problem & {tasks: string[]}>} */
  const problems = [];
  /** @type {Map<string, string[]>} */
  const dependsOn = new Map();

  for (const task of live) {
    const needs = new Set();
    for (const ref of task.after) {
      const resolved = resolve(ref);
      if (resolved === null) {
        problems.push({ check: 'after', detail: `${task.id} waits on ${ref}, which the plan does not have`, tasks: [task.id] });
        continue;
      }
      for (const id of resolved) {
        if (id === task.id) {
          problems.push({
            check: 'after',
            detail: ref === task.id ? `${task.id} waits on itself` : `${task.id} waits on ${ref}, which ${task.id} replaces — it would wait on itself`,
            tasks: [task.id],
          });
        } else needs.add(id);
      }
    }
    dependsOn.set(task.id, [...needs]);
  }

  // The earliest block a task stands for: its own, or that of the first task it
  // took over from, followed back through replacements of replacements.
  const index = new Map(tasks.map((task, at) => [task.id, at]));
  const position = (task, seen = new Set()) => {
    if (seen.has(task.id)) return index.get(task.id);
    seen.add(task.id);
    const earlier = task.replaces.filter((id) => byId.has(id)).map((id) => position(byId.get(id), seen));
    return Math.min(index.get(task.id), ...earlier);
  };
  const rank = new Map(live.map((task) => [task.id, [position(task), index.get(task.id)]]));
  const before = (a, b) => rank.get(a)[0] - rank.get(b)[0] || rank.get(a)[1] - rank.get(b)[1];

  // Kahn's algorithm, taking the earliest-written free task each time, so a
  // plan with no `After` at all runs in exactly the order it was written.
  const order = [];
  const pending = new Set(live.map((task) => task.id));
  while (pending.size > 0) {
    const free = [...pending].filter((id) => dependsOn.get(id).every((need) => !pending.has(need))).sort(before);
    if (free.length === 0) {
      const stuck = [...pending].sort(before);
      problems.push({
        check: 'after',
        detail: `${stuck.join(', ')} wait on each other through "After" — no order runs them`,
        tasks: stuck,
      });
      order.push(...stuck);
      break;
    }
    order.push(free[0]);
    pending.delete(free[0]);
  }

  return { order, dependsOn, problems };
}

/**
 * Whether an Owns entry is a pattern rather than a single file.
 *
 * A trailing slash counts: `packages/main/src/` names a directory and everything
 * under it, which is a claim over many files even though it carries no `*`.
 *
 * @param {string} pattern
 * @returns {boolean}
 */
function hasWildcard(pattern) {
  return /[*?]/.test(pattern) || pattern.endsWith('/');
}

/**
 * Match, treating a pattern this repository cannot express as "no overlap".
 * A malformed pattern is reported by the Owns check on its own task; making it
 * fail the whole review here would report one mistake twice.
 *
 * @param {string} path
 * @param {string} pattern
 * @returns {boolean}
 */
function safeMatch(path, pattern) {
  try {
    return matches(path, pattern);
  } catch {
    return false;
  }
}

/** The three things an amendment can be, and no fourth. */
export const AMENDMENT_STATUSES = ['proposed', 'approved', 'rejected'];

/** `- Status: proposed`, with whatever comment the template put after it. */
const AMENDMENT_STATUS = /^([ \t]*-[ \t]*Status:[ \t]*)([A-Za-z]+)([ \t]*.*)$/m;

/**
 * A change to an approved plan, and where it stands.
 *
 * Approval is the whole point of the record. A plan that quietly changed under
 * running work is a plan the audit cannot measure the diff against, so an
 * amendment is `proposed` until somebody says otherwise and the work continues
 * against the old plan until they do.
 *
 * @typedef {object} Amendment
 * @property {string} id
 * @property {number|null} issue
 * @property {string} source   what raised it, in the words of its `Raised by:` line; templates/plan-amendment.md names the kinds
 * @property {string} date
 * @property {'proposed'|'approved'|'rejected'|string} status
 * @property {RequirementChange[]} requirements   the rows of `## Requirements affected`, in file order
 * @property {PlanTask[]} tasks   the `### T<k>:` blocks of `## Slices affected`, read as a plan's are
 * @property {string[]} unreadTasks   headings there that start like a task and are not in the shape
 */

/**
 * One row of an amendment's `## Requirements affected` table.
 *
 * `change` is the canonical word, or null when the cell says something outside
 * the vocabulary — and null is reported rather than guessed at. The table is
 * what `amendment approve` applies to a frozen requirement set, which is the one
 * write the freeze lets through, so a row read as "withdrawn" because the cell
 * said "dropped (mostly)" would remove a requirement nobody agreed to remove.
 * `wrote` and `line` are there so the refusal can quote the row and say where it
 * is.
 *
 * @typedef {object} RequirementChange
 * @property {string[]} ids
 * @property {'added'|'withdrawn'|'unchanged'|'superseded'|'replaced'|null} change
 * @property {string|null} by       the R-ID a superseded or replaced requirement gives way to
 * @property {string} detail
 * @property {string} wrote         the Change cell as written
 * @property {number} line          1-based, in the amendment file
 * @property {string|null} problem  why the row was not understood; null when it was
 */

/** The Change words an amendment may use, and no others. */
export const REQUIREMENT_CHANGES = ['added', 'withdrawn', 'unchanged', 'superseded by R<k>', 'replaced by R<k>'];

/** An R-ID on its own, with the code span a person might put around it. */
const R_ID = /^`?(R\d+)`?$/;

/**
 * Split a markdown table row into its cells.
 *
 * A `\|` inside a cell is a literal pipe, which is how requirementRows writes
 * one, and splitting on it would push the end of a detail into a fourth column.
 *
 * @param {string} line
 * @returns {string[]}
 */
function cellsOf(line) {
  const cells = line
    .trim()
    .replace(/^\|/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, '|').trim());

  // The closing pipe leaves one empty cell behind it. Only that one: an empty
  // cell in the middle is a cell somebody left empty.
  if (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

/**
 * Read a Change cell into its canonical word.
 *
 * @param {string} cell
 * @returns {{change: RequirementChange['change'], by: string|null}}
 */
function changeOf(cell) {
  const text = cell.replace(/`/g, '').replace(/\.$/, '').trim().toLowerCase();

  if (text === 'added' || text === 'withdrawn' || text === 'unchanged') return { change: text, by: null };

  const giving = /^(superseded|replaced)[ \t]+by[ \t]+(r\d+)$/.exec(text);
  if (giving) return { change: giving[1], by: giving[2].toUpperCase() };

  return { change: null, by: null };
}

/**
 * The rows of `## Requirements affected`.
 *
 * Read line by line rather than through sections(), because the refusal for a
 * row it cannot read names the line, and sections() has already thrown the line
 * numbers away. Comments are blanked rather than removed for the same reason —
 * removing one would move every row under it.
 *
 * @param {string} text
 * @returns {RequirementChange[]}
 */
function requirementChanges(text) {
  const lines = String(text ?? '')
    .replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ''))
    .split('\n');

  const rows = [];
  let inside = false;

  for (const [index, line] of lines.entries()) {
    const heading = /^#{1,3}\s+(.*)$/.exec(line);
    if (heading) {
      inside = heading[1].trim().toLowerCase() === 'requirements affected';
      continue;
    }
    if (!inside || !line.trim().startsWith('|')) continue;

    const cells = cellsOf(line);
    // The header and the rule under it: neither is a change.
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    if (/^r-?id$/i.test(cells[0] ?? '')) continue;

    const row = {
      ids: [],
      change: null,
      by: null,
      // Whatever is past the third column belongs to the detail. A detail with
      // an unescaped pipe in it is still the detail, and dropping the end of it
      // would lose the half of the sentence after the pipe.
      detail: cells.slice(2).filter(Boolean).join(' | '),
      wrote: cells[1] ?? '',
      line: index + 1,
      problem: null,
    };

    const named = (cells[0] ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
    const unreadable = named.filter((entry) => !R_ID.test(entry));
    row.ids = named.filter((entry) => R_ID.test(entry)).map((entry) => R_ID.exec(entry)[1]);

    Object.assign(row, changeOf(row.wrote));

    if (named.length === 0) row.problem = 'the R-ID cell is empty';
    else if (unreadable.length > 0) row.problem = `${unreadable.map((entry) => `"${entry}"`).join(', ')} is not an R-ID`;
    else if (row.change === null) {
      row.problem = `"${row.wrote}" is not a change this table can say (${REQUIREMENT_CHANGES.join(' | ')})`;
    }

    rows.push(row);
  }

  return rows;
}

/**
 * Write the rows of `## Requirements affected`, for the template.
 *
 * The other half of requirementChanges, and here for the reason the header of
 * this module gives: a template that renders one row while the parser reads
 * many is how the table came to be completed by hand on 18915, after which the
 * parser was reading somebody's markup rather than the template's.
 *
 * Accepts `rid` as an array or a comma-separated string. A pipe in a cell is
 * escaped and a newline flattened: either would end the row early.
 *
 * @param {Array<{rid: string|string[], change: string, detail?: string}>} rows
 * @returns {string}
 */
export function requirementRows(rows) {
  const cell = (value) => String(value ?? '').replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').trim();

  return rows
    .map((row) => {
      const ids = Array.isArray(row.rid) ? row.rid.join(', ') : row.rid;
      return `| ${cell(ids)} | ${cell(row.change)} | ${cell(row.detail)} |`;
    })
    .join('\n');
}

/**
 * Parse an amendment file (templates/plan-amendment.md).
 *
 * The status is read from the file rather than from the journal because the
 * file is the artefact a person opens. An amendment still saying `proposed`
 * after somebody approved it is not a stale cache — it is the record of the
 * decision, contradicting the decision.
 *
 * @param {string} text
 * @returns {Amendment}
 */
export function parseAmendment(text) {
  const clean = withoutComments(text);

  const title = /^#[ \t]+AMENDMENT[ \t]+(A\d+)[ \t]*:[ \t]*DESKTOP-(\d+)/m.exec(clean);
  const source = /^-[ \t]*Raised by:[ \t]*(.*)$/m.exec(clean);
  const date = /^-[ \t]*Date:[ \t]*(.*)$/m.exec(clean);
  const status = AMENDMENT_STATUS.exec(clean);

  return {
    id: title ? title[1] : '',
    issue: title ? Number.parseInt(title[2], 10) : null,
    source: source ? source[1].trim() : '',
    date: date ? date[1].trim() : '',
    status: status ? status[2].trim().toLowerCase() : '',
    requirements: requirementChanges(text),
    ...amendmentTasks(clean),
  };
}

/**
 * The tasks an amendment writes, out of `## Slices affected`.
 *
 * Read by tasksIn, the reader plan.md goes through, and from nowhere but that
 * section. A1 on 18915 wrote T5 and T6 in exactly a plan's shape, and they
 * stayed text: the task files were typed by hand in the execution session and
 * the ownership map never heard of them. A second reader here would be a second
 * opinion on what a task is; the one the plan is held to is the one that counts.
 *
 * A heading that starts like a task and does not parse is returned, not
 * skipped. Skipping it would approve an amendment whose task nobody will
 * materialize, which is the defect this exists to close.
 *
 * @param {string} clean   the amendment with comments removed
 * @returns {{tasks: PlanTask[], unreadTasks: string[]}}
 */
function amendmentTasks(clean) {
  const lines = clean.split('\n');
  const start = lines.findIndex((line) => /^##[ \t]+slices affected[ \t]*$/i.test(line));
  if (start === -1) return { tasks: [], unreadTasks: [] };

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2}[ \t]/.test(line));
  const section = (end === -1 ? rest : rest.slice(0, end)).join('\n');

  return {
    tasks: tasksIn(sections(section)),
    unreadTasks: section
      .split('\n')
      .filter((line) => TASK_LIKE.test(line) && !PLAN_TASK.test(line))
      .map((line) => line.trim()),
  };
}

/**
 * Why the tasks of an amendment cannot be made into task files, if anything.
 *
 * The plan's own per-task rules — a `Done when` that runs, a requirement
 * satisfied, files or a command — and the ones only an amendment can break:
 * withdrawing a task the plan does not have, reusing the ID of a task that is
 * something else, and claiming a file a task still live after the amendment
 * already owns. Asked before approval, like the requirement table, so an
 * amendment whose tasks cannot be written stays proposed.
 *
 * @param {{amendment: Amendment, plan?: Plan|null, requirements?: string[]}} input
 *   `requirements` is the live set as it will be once the amendment applies
 * @returns {string[]}
 */
export function amendmentTaskProblems(input) {
  const { amendment } = input;
  const planned = input.plan?.tasks ?? [];
  const live = new Set(input.requirements ?? []);
  // A plan whose tasks list their tests takes none that does not: a task an
  // amendment adds is held to what `plan check` holds the plan's tasks to.
  const answered = (input.plan?.answers ?? []).length > 0;
  const problems = amendment.unreadTasks.map(
    (heading) => `"${heading}" in "Slices affected" is not a task heading the plan parser reads (### T<k>: title, or ### T<k> (replaces T<j>): title)`,
  );

  const titled = (text) => text.trim().toLowerCase().replace(/\s+/g, ' ');
  const replaced = new Set(amendment.tasks.flatMap((task) => task.replaces));

  for (const task of amendment.tasks) {
    if (!task.command) problems.push(`${task.id} has no executable "Done when"${task.doneWhen ? `: "${task.doneWhen}"` : ''}`);
    if (task.satisfies.length === 0) problems.push(`${task.id} satisfies no requirement`);
    for (const id of task.satisfies) {
      if (live.size > 0 && !live.has(id)) problems.push(`${task.id} satisfies ${id}, which is not in the requirement set once ${amendment.id} applies`);
    }
    if (task.replaces.includes(task.id)) problems.push(`${task.id} says it replaces itself`);
    if (answered) {
      const behavior = codeIn(task.owns).behavior;
      if (behavior.length > 0 && casesIn(task.tests).length === 0) {
        problems.push(`${task.id} owns code (${behavior.join(', ')}) and lists no test case under "- Tests:" — in a plan whose tasks list their tests, a task an amendment adds lists its own`);
      }
      const gaps = gateGaps(task);
      if (gaps.length > 0) problems.push(`${task.id}'s Done when ${gaps.join(' and ')} — in a plan whose tasks gate their code, a task an amendment adds gates its own`);
    }

    const same = planned.find((other) => other.id === task.id);
    if (same && titled(same.title) !== titled(task.title)) {
      problems.push(`${task.id} is already a task in the plan ("${same.title}") — a new task takes the next free ID, an existing one is never reused`);
    }
  }

  if (input.plan) {
    for (const id of replaced) {
      if (!planned.some((task) => task.id === id)) problems.push(`${id} is withdrawn by ${amendment.id}, and the plan has no ${id}`);
    }
  }

  const ours = new Set(amendment.tasks.map((task) => task.id));
  const stays = planned.filter((task) => !ours.has(task.id) && !replaced.has(task.id) && !task.replacedBy);
  problems.push(...overlaps([...stays, ...amendment.tasks]).map((problem) => problem.detail));

  // The order, as the plan will have it once this applies: an `After` naming a
  // task nobody has, or a loop through the new tasks. Only problems that involve
  // a task this amendment writes — one the plan already had is the plan's.
  const after = [
    ...planned.filter((task) => !ours.has(task.id)).map((task) => (replaced.has(task.id) && !task.replacedBy ? { ...task, replacedBy: amendment.tasks.find((next) => next.replaces.includes(task.id))?.id ?? null } : task)),
    ...amendment.tasks,
  ];
  for (const problem of taskOrder(after).problems) {
    if (problem.tasks.some((id) => ours.has(id))) problems.push(problem.detail);
  }

  return problems;
}

/**
 * The requirements an amendment would leave with no live task to satisfy them.
 *
 * `/pd:plan` refuses a requirement with no task. Amendments used to skip that
 * rule. On one issue, A3 added R18 and R19, then lost its task headings to
 * get past the ownership refusal, and was approved anyway. The gap surfaced
 * hours later, when `slice set` refused a graph in which R18 and R19 reached no
 * slice.
 *
 * Only what this amendment changes is counted. That means the requirements it
 * adds, and the ones it leaves orphaned by withdrawing the task that satisfied
 * them. A requirement that was already uncovered before the amendment is
 * somebody else's finding, and reporting it here would be a message wider than
 * the measurement.
 *
 * @param {{amendment: Amendment, plan: Plan, before: string[], after: string[]}} input
 * @returns {string[]}  requirement IDs, in the order of `after`
 */
export function amendmentCoverageProblems(input) {
  const replaced = new Set(input.amendment.tasks.flatMap((task) => task.replaces));
  const ours = new Set(input.amendment.tasks.map((task) => task.id));
  const liveBefore = input.plan.tasks.filter((task) => !task.replacedBy);
  const liveAfter = [...liveBefore.filter((task) => !replaced.has(task.id) && !ours.has(task.id)), ...input.amendment.tasks];

  const satisfied = (tasks) => new Set(tasks.flatMap((task) => task.satisfies));
  const coveredBefore = satisfied(liveBefore);
  const coveredAfter = satisfied(liveAfter);

  return input.after.filter((id) => !coveredAfter.has(id) && (coveredBefore.has(id) || !input.before.includes(id)));
}

/**
 * The values templates/task.md is rendered from, for a task an amendment wrote.
 *
 * Nothing invented: every field is the amendment's, and the parts it does not
 * state — the attempt count — are what `/pd:plan` would start a task with.
 * `Expected` is whatever `Done when` says after its command, because that is
 * where both A1 and the plan template put it. The block's Context and Notes
 * come here and not into plan.md, which `addPlanTasks` gives the header only:
 * the task file is the one place a task's body is written. So do its Tests:
 * empty when the block lists none, as in a plan written before tasks did.
 *
 * @param {PlanTask} task
 * @param {{issue: number, amendment: string}} context
 * @returns {Record<string, string|string[]>}
 */
export function amendmentTaskValues(task, context) {
  const after = task.doneWhen.slice(task.doneWhen.indexOf('`', task.doneWhen.indexOf('`') + 1) + 1);
  const expected = after.replace(/^[\s\->→—:]+/, '').trim();
  const replaces = task.replaces.length > 0 ? `; replaces ${task.replaces.join(', ')}` : '';

  return {
    taskId: task.id,
    title: task.title,
    issue: String(context.issue),
    satisfies: task.satisfies.join(', '),
    status: 'pending',
    attempts: '0',
    ownedFiles: task.owns.length > 0 ? task.owns.map((entry) => `- ${entry}`) : ['- (none — verification only, writes no files)'],
    rules: rulesValue(task),
    command: task.command ?? '',
    expected: expected || 'exit 0',
    context: [`From ${context.amendment} (amendments/${context.amendment}.md${replaces}). See plan.md Context; frozen interfaces in plan.md are binding.`, task.context].filter(Boolean).join('\n'),
    tests: task.tests,
    steps: task.steps || '—',
    notes: [task.notes, `Rendered from ${context.amendment}'s "Slices affected" when it was approved.`].filter(Boolean).join('\n'),
  };
}

/**
 * The `## Rules` of a task an amendment adds: the sections its block names,
 * and at least those whose area its files lie in, each on a line.
 *
 * @param {{rules?: number[]|null, owns: string[]}} task
 * @returns {string[]}
 */
function rulesValue(task) {
  const required = task.owns.length === 0 ? [] : rulesFor(task.owns, []).map((area) => area.number);
  const numbers = [...new Set([...(task.rules ?? []), ...required])].sort((left, right) => left - right);
  return numbers.length > 0 ? numbers.map((number) => `- §${number}`) : ['- (none — the task owns no files)'];
}

/**
 * A task block without its Context, Steps and Notes: the heading, the header
 * fields and the intent, which is all a task carries in plan.md.
 *
 * @param {string} block
 * @returns {string}
 */
function headerOf(block) {
  const kept = [];
  let body = false;
  for (const line of block.split('\n')) {
    if (TOP_FIELD.test(line)) body = BODY_FIELDS.includes(FIELD.exec(line)?.[1].toLowerCase() ?? '');
    if (!body) kept.push(line);
  }
  return kept.join('\n').replace(/\s+$/, '');
}

/**
 * Add the tasks an amendment wrote to plan.md's `## Tasks`, those it lacks.
 *
 * Each block goes in with the heading and `(replaces …)` as the amendment wrote
 * them, which is what lets parsePlan mark the tasks it replaces, and with its
 * header fields; its Steps, Context and Notes went to the task file, and a
 * second copy here is one more place a revision has to keep in step. A task the
 * plan already has is left as it is: on 18915 T5 and T6 were copied in by hand,
 * and a second copy would be two tasks with one ID.
 *
 * Returns null when the plan has no `## Tasks` section to add to.
 *
 * @param {string} text
 * @param {PlanTask[]} tasks
 * @returns {{text: string, added: string[]}|null}
 */
export function addPlanTasks(text, tasks) {
  const have = new Set(parsePlan(text).tasks.map((task) => task.id));
  const missing = tasks.filter((task) => !have.has(task.id));
  if (missing.length === 0) return { text, added: [] };

  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^##[ \t]+Tasks[ \t]*$/.test(line));
  if (start === -1) return null;

  let end = lines.findIndex((line, index) => index > start && /^#{1,2}[ \t]/.test(line));
  if (end === -1) end = lines.length;
  // Before the blank lines that close the section, so the next heading keeps its gap.
  while (end > start + 1 && lines[end - 1].trim() === '') end -= 1;

  const blocks = missing.map((task) => `\n${headerOf(task.block)}`);
  lines.splice(end, 0, ...blocks);
  return { text: lines.join('\n'), added: missing.map((task) => task.id) };
}

/**
 * Rewrite the status line of an amendment, keeping everything else byte for byte.
 *
 * A targeted replacement rather than a re-render, and the difference matters:
 * re-rendering from the template would need every value the file was written
 * with, and the parts a person wrote by hand afterwards — the reasoning, the
 * quoted reviewer, the correction A1 carries at its top — are exactly the parts
 * that are not in any values file. Those are the record. The status is one word.
 *
 * Returns null when there is no status line to rewrite, so the caller can say
 * that rather than silently appending one and reporting success.
 *
 * @param {string} text
 * @param {'proposed'|'approved'|'rejected'} status
 * @returns {string|null}
 */
export function setAmendmentStatus(text, status) {
  if (!AMENDMENT_STATUSES.includes(status)) return null;
  if (!AMENDMENT_STATUS.test(text)) return null;

  return text.replace(AMENDMENT_STATUS, (_match, prefix, _was, rest) => `${prefix}${status}${rest}`);
}

/** `- Requirements: R1, R2 (frozen on approval)` in a plan. */
const PLAN_REQUIREMENTS = /^([ \t]*-[ \t]*Requirements:[ \t]*)(.*)$/m;

/**
 * Rewrite the requirement line of a plan to the set the issue now has.
 *
 * The same targeted replacement as setAmendmentStatus, for the same reason: the
 * plan is edited by hand after it is rendered, and the rest of it is the record.
 * The amendments are named on the line itself so that a plan read on its own
 * says why its set is not the one it was approved with — parsePlan drops the
 * parenthesis, so naming them there costs the parse nothing.
 *
 * Returns null when there is no such line, so the caller can say the plan was
 * left behind rather than report it updated.
 *
 * @param {string} text
 * @param {string[]} ids
 * @param {string[]} amendments
 * @returns {string|null}
 */
export function setPlanRequirements(text, ids, amendments) {
  if (!PLAN_REQUIREMENTS.test(text)) return null;

  // `(frozen on approval)` stays as the template wrote it: validateSections
  // holds every plan to that text, and folding the amendments into the same
  // parenthesis reported the plan as missing a section.
  const note = amendments.length > 0 ? ` (amended by ${amendments.join(', ')})` : '';
  return text.replace(PLAN_REQUIREMENTS, (_match, prefix) => `${prefix}${ids.join(', ') || '—'} (frozen on approval)${note}`);
}
