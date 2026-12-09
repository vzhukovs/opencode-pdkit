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

// `pdkit self-review`: what upstream's review skill is to read, and the record
// of what it said — of a pull request before it is published, or with
// `--whole` of the issue's whole branch before it is cut.
//
// The handler only. Argument parsing and dispatch stay in lib/cli.js, which
// registers this module in REGISTRY; what more than one handler needs is in
// ./support.js.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parseOwn } from '../agent-review.js';
import { issueDir, resolveHome } from '../config.js';
import { keysMatching } from '../globs.js';
import * as preflight from '../preflight/index.js';
import { measuredOnTree } from '../preflight/record.js';
import { addedRanges, inRanges } from '../repo.js';
import * as reviewSkill from '../review-skill.js';
import * as selfReview from '../self-review.js';
import * as state from '../state.js';
import { EXIT, issueFlag, printJson, repoContext, requireIssueTree } from './support.js';

export const flags = ['issue', 'slice', 'whole', 'report', 'body', 'title', 'reason'];

export const ACTIONS = {
  target,
  record,
  show,
  continue: continueRounds,
};

/**
 * The actions that read the branch, and so are held to where the review of
 * the whole branch may run: from its states, on the issue's own tree, before
 * the branch is cut. `show` and `continue` read and write only the record.
 */
const READS_THE_BRANCH = ['target', 'record'];

/** What the local scripts say of a tree, in the order CI runs them. */
const LOCAL_CHECKS = ['tests', 'lint', 'typecheck'];

/**
 * @param {string[]} args
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
export async function run(args, flags) {
  const action = args[0] ?? '';

  if (!Object.hasOwn(ACTIONS, action)) {
    process.stderr.write(`pdkit self-review: unknown action "${action}" (${Object.keys(ACTIONS).join(', ')})\n`);
    return EXIT.ERROR;
  }

  const issue = issueFlag(flags);
  if (!Number.isInteger(issue)) {
    process.stderr.write(`pdkit self-review ${action}: --issue <n> is required\n`);
    return EXIT.ERROR;
  }

  const slice = flags.slice === undefined ? undefined : Number.parseInt(String(flags.slice), 10);
  if (slice !== undefined && !Number.isInteger(slice)) {
    process.stderr.write(`pdkit self-review ${action}: --slice takes a number\n`);
    return EXIT.ERROR;
  }

  if (flags.whole !== undefined && flags.whole !== true) {
    process.stderr.write(`pdkit self-review ${action}: --whole takes no value — it names the issue's whole branch, which the issue number already says\n`);
    return EXIT.ERROR;
  }
  const whole = flags.whole === true;
  if (whole && slice !== undefined) {
    process.stderr.write(`pdkit self-review ${action}: --whole is the branch before it is cut, --slice one pull request after; one or the other\n`);
    return EXIT.ERROR;
  }

  const context = { action, issue, slice, whole };
  if (whole && READS_THE_BRANCH.includes(action) && !(await wholeMayRead(context, flags))) return EXIT.ERROR;

  return ACTIONS[/** @type {keyof typeof ACTIONS} */ (action)](context, flags);
}

/**
 * Whether the review of the whole branch may read it here: an issue in one of
 * its states, from the issue's own tree. Says why not.
 *
 * @param {{action: string, issue: number}} context
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<boolean>}
 */
async function wholeMayRead(context, flags) {
  const record = await state.read(context.issue);
  const refused = (reason) => {
    process.stderr.write(`pdkit self-review ${context.action}: ${reason}\n`);
    return false;
  };

  if (!state.WHOLE_REVIEW_ELIGIBLE.includes(record.state)) {
    return refused(
      `issue ${context.issue} is ${record.state}; the whole branch is reviewed before it is cut, from ${state.WHOLE_REVIEW_ELIGIBLE.join(', ')}` +
        (['sliced', 'slices-approved', 'preflight-green', 'pr-open', 'review-in-progress'].includes(record.state)
          ? ` — after the cut each pull request is reviewed on its own: pdkit self-review target --issue ${context.issue} [--slice <i>]`
          : ''),
    );
  }

  const repo = await repoContext(flags);
  if (!repo.root) return refused(repo.problems.join('; '));
  const held = await requireIssueTree({
    issue: context.issue,
    repo,
    command: `pdkit self-review ${context.action}`,
    words: ['self-review', context.action],
    flags,
  });
  return held.ok;
}

/**
 * The base, ref and commit preflight will check, resolved the way preflight
 * resolves them. The review and the check have to agree on what was under
 * review, and the only way to be sure they do is to ask the same function.
 *
 * @param {{action: string, issue: number, slice?: number, whole?: boolean}} context
 * @param {Record<string, string|boolean>} flags
 */
async function resolveTarget(context, flags) {
  const repo = await repoContext(flags);
  if (!repo.root) return { ok: false, error: repo.problems.join('; ') };

  const prepared = await preflight.prepare({ issue: context.issue, slice: context.slice, repoRoot: repo.root });
  // Checked before the problem prepare names for a branch that is none of the
  // graph's slices: under a graph, the answer is not "pass --slice".
  if (context.whole && prepared.sliceGraph) {
    return {
      ok: false,
      error:
        `issue ${context.issue} is cut into slices already, and each pull request is reviewed on its own: ` +
        `pdkit self-review target --issue ${context.issue} --slice <i> (/pd:pr step 5)`,
    };
  }
  if (prepared.problem) return { ok: false, error: prepared.problem };
  if (prepared.headSha === null) return { ok: false, error: `${prepared.ref} does not resolve to a commit` };

  return {
    ok: true,
    root: repo.root,
    base: prepared.base,
    ref: prepared.ref,
    sha: prepared.headSha,
    slice: prepared.slice,
    files: prepared.changedFiles,
    config: repo.config,
    prepared,
  };
}

/**
 * What the grep says of the commit the review is about to read: the check a
 * round waits for, run on the very context `target` resolved, so it reads the
 * same base, ref and commit the review does.
 *
 * @param {import('../preflight/index.js').PreflightContext} prepared
 * @returns {Promise<import('../preflight/index.js').CheckResult>}
 */
async function grepOf(prepared) {
  const report = await preflight.run(prepared, await preflight.loadChecks([selfReview.GREP]));
  return report.results[0];
}

/**
 * A grep's lines under the rule each breaks, and the task whose `Owns` cover
 * each file where the issue has a map — the task a fix starts under, as
 * `record` names it for a finding. A rule the plugin made strict names the
 * file that did, since its section alone asks for less.
 *
 * @param {Array<{label: string, section: number, source?: string, path: string, line: string}>} hits
 * @param {(finding: {path: string|null}) => string} owner
 * @returns {string}
 */
function grepLines(hits, owner) {
  /** @type {Map<string, {section: number, source?: string, lines: string[]}>} */
  const byRule = new Map();
  for (const hit of hits) {
    if (!byRule.has(hit.label)) byRule.set(hit.label, { section: hit.section, source: hit.source, lines: [] });
    byRule.get(hit.label).lines.push(`    ${hit.path}: ${hit.line}${owner({ path: hit.path })}`);
  }
  return [...byRule]
    .map(([label, rule]) => `  ${label} — §${rule.section}${rule.source ? `, made strict by ${rule.source}` : ''}\n${rule.lines.join('\n')}`)
    .join('\n');
}

/**
 * What `target` says of the grep: one line when nothing hit, and the lines a
 * rule with a condition of its own leaves to the review.
 *
 * @param {import('../preflight/index.js').CheckResult} grep
 * @param {(finding: {path: string|null}) => string} owner
 * @returns {string}
 */
function grepText(grep, owner) {
  if (grep.status !== 'warn') return `grep:    ${grep.summary}\n`;
  return `grep:    ${grep.summary} — rules with a condition of their own, which the review rules on line by line:\n${grepLines(grep.hits ?? [], owner)}\n`;
}

/**
 * What ran locally on the tree under review, in place of the CI a pull
 * request that is not open yet does not have: the latest preflight result of
 * each script on this tree. Facts as recorded; nothing is run here.
 *
 * @param {number} issue
 * @param {string|null} tree
 * @returns {Promise<Array<{id: string, status: string|null, at: string|null}>>}
 */
async function localChecks(issue, tree) {
  const home = resolveHome();
  const found = [];
  for (const id of LOCAL_CHECKS) {
    const measured = await measuredOnTree(issue, { home, tree, id });
    found.push({ id, status: measured?.status ?? null, at: measured?.at ?? null });
  }
  return found;
}

/**
 * The line that tells the review what CI it has: none, and what ran locally.
 *
 * @param {Array<{id: string, status: string|null, at: string|null}>} checks
 * @returns {string}
 */
function ciText(checks) {
  const ran = checks.filter((entry) => entry.status !== null);
  const local =
    ran.length === 0
      ? 'nothing has run on this tree yet; each task ran the typecheck, lint and tests of its own files, as its receipt shows'
      : `run locally on this tree: ${checks.map((entry) => `${entry.id} ${entry.status ?? 'not run'}`).join(', ')} (preflight)`;
  return `ci:      none — there is no pull request yet, so no check has run upstream. CI is pending, not red; ${local}\n`;
}

/**
 * What the review reads: upstream's skill and the target it reviews.
 *
 * This is where a round starts, and the journal says so: a session that runs
 * the review and fixes without recording still runs rounds. Past the limit it
 * is refused before the review runs, where the refusal is cheapest, and so is
 * a commit the grep fails: `maintainer-rules` runs here first, and a rule with
 * no exception broken on the commit is fixed before the review reads it. So is
 * a base branch that does not carry the skill: there is nothing to review
 * against.
 *
 * What it prints is what a maintainer's run of the skill will read, and
 * nothing more: the diff and its commits, and for a pull request the title and
 * the body. Not the plan and not the triage record — the maintainer's run has
 * neither, and a review handed them predicts a review that will not happen.
 * What the plan decided reaches the review through the body, as it reaches
 * the maintainer.
 *
 * @param {{action: string, issue: number, slice?: number, whole?: boolean}} context
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function target(context, flags) {
  const pullRequest = !context.whole;
  if (pullRequest && (typeof flags.body !== 'string' || typeof flags.title !== 'string' || flags.title.trim() === '')) {
    process.stderr.write(
      'pdkit self-review target: a pull request is reviewed title and body first, as upstream reads it: --title <t> --body <file>\n' +
        `  Before its pull request exists, the whole branch is reviewed with --whole.\n`,
    );
    return EXIT.ERROR;
  }

  const resolved = await resolveTarget(context, flags);
  if (!resolved.ok) {
    process.stderr.write(`pdkit self-review target: ${resolved.error}\n`);
    return EXIT.ERROR;
  }

  const home = resolveHome();
  const kept = await reviewSkill.snapshot({ repoRoot: resolved.root, config: resolved.config, home });
  if (!kept.ok) {
    process.stderr.write(`pdkit self-review target: ${kept.problem}\n`);
    return EXIT.ERROR;
  }

  const grep = await grepOf(resolved.prepared);
  const owner = await ownerOf(context.issue);
  const started = await selfReview.startRound({
    issue: context.issue,
    slice: resolved.slice,
    whole: context.whole,
    sha: resolved.sha,
    grep,
    config: resolved.config,
    home,
  });
  if (!started.ok) {
    process.stderr.write(`pdkit self-review target: ${started.error}\n`);
    const broken = started.refused === 'grep' ? (grep.hits ?? []).filter((hit) => hit.strict) : [];
    if (broken.length > 0) {
      const own = broken.some((hit) => hit.source) ? "; the plugin's own where a file made it strict" : '';
      process.stderr.write(
        `${grepLines(broken, owner)}\n` +
          `  Each is a rule with no exception (upstream's rules.md, the section named${own}): ` +
          'fix the code, commit it, and run pdkit self-review target again.\n',
      );
    }
    return EXIT.ERROR;
  }

  const checks = await localChecks(context.issue, resolved.prepared.tree);
  const round = started.rounds.max > 0 ? `${started.rounds.rounds} of ${started.rounds.max}` : `${started.rounds.rounds}, no limit`;
  const log = `git log --format='%h %s%n%n%b' ${resolved.base}..${resolved.ref}`;
  const body = typeof flags.body === 'string' ? flags.body : null;
  const title = typeof flags.title === 'string' ? flags.title.trim() : null;
  // Where the session keeps the review for `record`: beside the issue's other
  // artefacts, outside the repository, so it can never reach a diff.
  const save = join(issueDir(home, context.issue), `upstream-review-${context.whole ? 'whole' : selfReview.keyOf(resolved.slice)}.md`);

  if (flags.json) {
    printJson({
      skill: { version: kept.version, files: kept.files },
      subject: context.whole ? 'whole' : 'pull-request',
      base: resolved.base,
      ref: resolved.ref,
      sha: resolved.sha,
      slice: resolved.slice,
      files: resolved.files,
      log,
      title,
      body,
      ci: { upstream: null, local: checks },
      grep: { status: grep.status, summary: grep.summary, hits: grep.hits ?? [] },
      rounds: started.rounds,
      save,
    });
    return EXIT.OK;
  }

  const which = Number.isInteger(resolved.slice) ? `, slice ${resolved.slice}` : '';
  const lines = [
    `review:  ${reviewSkill.versionText(kept.version)}`,
    ...['skill', 'procedure', 'rules', 'comment'].map((key) => `  ${key.padEnd(10)} ${kept.files[/** @type {keyof typeof reviewSkill.FILES} */ (key)]}`),
    context.whole
      ? `target:  issue ${context.issue}'s whole branch, before it is cut into pull requests — no title or body yet`
      : `target:  the pull request of issue ${context.issue}${which}, before it is published — title and body below`,
    `diff:    git diff ${resolved.base}...${resolved.ref}`,
    `log:     ${log}`,
    `commit:  ${resolved.sha}`,
    `files:   ${resolved.files.length}`,
    ...resolved.files.map((file) => `  ${file}`),
    ...(context.whole ? [] : [`title:   ${title}`, `body:    ${body}`]),
  ];
  process.stdout.write(
    `${lines.join('\n')}\n${ciText(checks)}${grepText(grep, owner)}round:   ${round} since the last clean review\n` +
      `save:    ${save} — the review as pd-upstream-review returns it, whole, for pdkit self-review record --report\n`,
  );
  return EXIT.OK;
}

/**
 * Record what the review returned, against the commit preflight will check
 * and the body about to be published.
 *
 * The commit is resolved here, never passed in: a review recorded against a
 * sha somebody typed would prove whatever they typed. The review is read from
 * the file the session saved it to, as `pd-upstream-review` returned it, and
 * one whose counts disagree with its own bullets is refused.
 *
 * With `--whole` there is no body: the record is of the whole branch, and the
 * moves to `implemented` and `audited` read it.
 *
 * @param {{action: string, issue: number, slice?: number, whole?: boolean}} context
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function record(context, flags) {
  if (typeof flags.report !== 'string' || (!context.whole && typeof flags.body !== 'string')) {
    process.stderr.write(`pdkit self-review record: --report <file.md>${context.whole ? ' is' : ' and --body <file> are'} required\n`);
    return EXIT.ERROR;
  }

  let text;
  let body;
  try {
    text = await readFile(flags.report, 'utf8');
    body = typeof flags.body === 'string' ? await readFile(flags.body, 'utf8') : undefined;
  } catch (error) {
    process.stderr.write(`pdkit self-review record: ${error.message}\n`);
    return EXIT.ERROR;
  }

  const parsed = parseOwn(text);
  if (!parsed.ok) {
    process.stderr.write(`pdkit self-review record: ${parsed.error}\n  Record the review as pd-upstream-review returned it: the comment, whole.\n`);
    return EXIT.ERROR;
  }

  const resolved = await resolveTarget(context, flags);
  if (!resolved.ok) {
    process.stderr.write(`pdkit self-review record: ${resolved.error}\n`);
    return EXIT.ERROR;
  }

  const skill = await reviewSkill.locate({ repoRoot: resolved.root, config: resolved.config });
  // Whether each nit's line is one the change wrote, kept on the record: the
  // round of fixes may run later, from another phase, and reads it there.
  const written = await Promise.all(
    parsed.report.findings.map((finding) => (finding.label === 'nit' ? lineWritten(finding, `${resolved.base}...${resolved.sha}`, resolved) : null)),
  );
  const result = await selfReview.record({
    issue: context.issue,
    slice: resolved.slice,
    whole: context.whole,
    sha: resolved.sha,
    body,
    title: typeof flags.title === 'string' ? flags.title : null,
    report: parsed.report,
    written,
    skill: skill.ok ? skill : null,
    config: resolved.config,
    home: resolveHome(),
  });

  if (!result.ok) {
    process.stderr.write(`pdkit self-review record: ${result.error}\n`);
    return EXIT.ERROR;
  }

  const nits = result.entry.findings.filter((finding) => finding.label === 'nit');
  const questions = result.entry.findings.filter((finding) => finding.label === 'question');
  const code = result.unresolved.filter((finding) => inChange(finding, resolved.files));

  // Two facts for the round of fixes an open review starts. Whether each open
  // finding's line changed since the review this one replaced: one on a line
  // no fix touched is the same code, read again by a review that weighed it
  // otherwise. And the nits that round takes with it (selfReview.ownRuleNit).
  // With nothing open there is no round, and no nit starts one.
  const since = result.previous !== null && result.previous !== resolved.sha ? result.previous : null;
  const changed = await Promise.all(result.unresolved.map((finding) => (since === null ? null : lineWritten(finding, `${since}..${resolved.sha}`, resolved))));
  const taken = result.unresolved.length === 0 ? [] : nits.filter(selfReview.ownRuleNit);

  if (flags.json) {
    printJson({
      sha: resolved.sha,
      verdict: result.entry.verdict,
      findings: result.entry.findings.length,
      unresolved: result.unresolved.map((finding, index) => ({ ...finding, changedSince: changed[index] })),
      code: code.length,
      text: result.unresolved.length - code.length,
      nits: nits.length,
      questions: questions.length,
      rounds: result.rounds,
      previous: since,
      nitsOnWrittenLines: taken,
    });
    return EXIT.OK;
  }

  const owner = await ownerOf(context.issue);
  process.stdout.write(
    `recorded for ${resolved.sha.slice(0, 8)}: ${result.entry.verdictText} — ${result.entry.findings.length} finding(s), ${result.unresolved.length} open\n`,
  );
  result.unresolved.forEach((finding, index) => {
    process.stdout.write(`  ${where(finding)}${finding.label}: ${finding.text}${owner(finding)}${sinceText(changed[index], since)}\n`);
  });
  if (taken.length > 0) {
    process.stdout.write(`  ${taken.length} nit(s) under a rule, on lines the change wrote — fixed with the open findings, under the task that owns each file:\n`);
    for (const finding of taken) process.stdout.write(`    ${where(finding)}nit: ${finding.text}${owner(finding)}\n`);
  }
  const left = nits.length - taken.length;
  if (left + questions.length > 0) {
    const held = context.whole ? 'the branch' : 'the push';
    process.stdout.write(
      `  ${left} nit(s) and ${questions.length} question(s) left, which do not hold ${held} — \`pdkit self-review show${context.whole ? ' --whole' : ''}\` lists them\n`,
    );
  }
  if (result.unresolved.length > 0) {
    process.stdout.write(`\n${openText(context, code.length, result.unresolved.length - code.length)}\n`);
    process.stdout.write(roundLine({ issue: context.issue, slice: resolved.slice, whole: context.whole }, result.rounds));
  }

  // Recording is a success whatever was found: the record is true either way,
  // and the gates are where open findings stop the work.
  return EXIT.OK;
}

/**
 * The file of the change a finding names: its path as written, or the changed
 * file that path is the end of — a review may name a file from inside its
 * package. Null for a finding about the title, the body or the commits, which
 * names none of them.
 *
 * @param {import('../self-review.js').Finding} finding
 * @param {string[]} files
 * @returns {string|null}
 */
const changedFileOf = (finding, files) =>
  finding.path === null ? null : (files.find((file) => file === finding.path || file.endsWith(`/${finding.path}`)) ?? null);

/**
 * Whether a finding is about the code of the change: it names a file the
 * change touches.
 *
 * @param {import('../self-review.js').Finding} finding
 * @param {string[]} files
 * @returns {boolean}
 */
const inChange = (finding, files) => changedFileOf(finding, files) !== null;

/**
 * Whether the line a finding names is one `range` wrote, or null when that
 * cannot be told: no line, a file outside the change, a comparison git refused.
 *
 * @param {import('../self-review.js').Finding} finding
 * @param {string} range   as `git diff` takes it
 * @param {{root: string, files: string[]}} resolved
 * @returns {Promise<boolean|null>}
 */
async function lineWritten(finding, range, resolved) {
  const file = changedFileOf(finding, resolved.files);
  if (file === null || !Number.isInteger(finding.line)) return null;
  const ranges = await addedRanges(range, file, { cwd: resolved.root });
  return ranges === null ? null : inRanges(/** @type {number} */ (finding.line), ranges);
}

/**
 * Whether an open finding's line changed since the review of `since`, in a
 * few words; nothing when there was no earlier review of another commit, or
 * the line cannot be told.
 *
 * @param {boolean|null} changed
 * @param {string|null} since
 * @returns {string}
 */
const sinceText = (changed, since) => (since === null || changed === null ? '' : ` (line ${changed ? 'changed' : 'unchanged'} since ${since.slice(0, 8)})`);

/**
 * What an open review means for the step that recorded it.
 *
 * @param {{issue: number, slice?: number, whole?: boolean}} context
 * @param {number} code      open findings about the code
 * @param {number} text      open findings about the title, the body or the commits
 * @returns {string}
 */
function openText(context, code, text) {
  if (context.whole) {
    return (
      'The moves to implemented and to audited are refused while the review of the branch is open: ' +
      'every change is made in /pd:exec, by an implementer under the task that owns the file, then the branch is reviewed again.'
    );
  }
  const parts = [];
  if (text > 0) parts.push(`${text} about the title, the body or the commits: fixed in /pd:pr, which writes them, and reviewed again`);
  if (code > 0) {
    parts.push(
      `${code} about the code: /pd:pr changes no code. The work goes back to /pd:exec ${context.issue}, which fixes it under the task that owns the file, ` +
        'then the slice is verified again and /pd:pr runs from its start',
    );
  }
  return `The self-review preflight check stays red until a review of the commit being published leaves nothing open. Open: ${parts.join('; ')}.`;
}

/**
 * @param {import('../self-review.js').Finding} finding
 * @returns {string}
 */
const where = (finding) => (finding.path ? `${finding.path}${finding.line ? `:${finding.line}` : ''} — ` : '');

/**
 * Which task owns a finding's file, as the record's ownership map says, for
 * an issue that has one: the task a fix starts under, or none — a finding
 * about the plan, since no task may write the file. An issue with no map, the
 * quickfix route's, names none.
 *
 * @param {number} issue
 * @returns {Promise<(finding: {path: string|null}) => string>}
 */
async function ownerOf(issue) {
  const owns = (await state.read(issue)).owns ?? {};
  if (Object.keys(owns).length === 0) return () => '';
  return (finding) => {
    if (!finding.path) return '';
    const owners = keysMatching(finding.path, owns);
    return owners.length > 0 ? ` → ${owners.join(', ')}` : ' → no live task owns it: a finding about the plan';
  };
}

/**
 * Where the count of rounds stands after a review that left something open.
 *
 * @param {{issue: number, slice?: number|null, whole?: boolean}} input
 * @param {import('../self-review.js').Rounds} counted
 * @returns {string}
 */
function roundLine(input, counted) {
  if (counted.max <= 0) return `This was round ${counted.rounds}; review.self_review_rounds sets no limit.\n`;
  if (!counted.blocked) return `This was round ${counted.rounds} of ${counted.max} on this ${input.whole ? 'branch' : 'pull request'}.\n`;
  return `\nThat was the last round before a person decides: ${selfReview.limitMessage(input, counted)}\n`;
}

/**
 * The recorded review of this pull request, or with `--whole` of the branch:
 * its verdict, each finding and whether it is open, and the review as written.
 *
 * @param {{action: string, issue: number, slice?: number, whole?: boolean}} context
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function show(context, flags) {
  const entry = selfReview.entryFor(await selfReview.read(context.issue, { home: resolveHome() }), context.slice, context.whole);

  if (entry === null) {
    if (flags.json) printJson(null);
    else process.stdout.write(context.whole ? 'no review of the whole branch recorded for this issue\n' : 'no self-review recorded for this pull request\n');
    return EXIT.OK;
  }

  const open = selfReview.unresolved(entry);
  const counted = await selfReview.rounds({
    issue: context.issue,
    slice: context.slice,
    whole: context.whole,
    config: (await repoContext(flags)).config,
    home: resolveHome(),
  });

  if (flags.json) {
    printJson({ ...entry, unresolved: open, rounds: counted });
    return EXIT.OK;
  }

  const owner = await ownerOf(context.issue);
  const version = entry.skill ? ` by ${entry.reviewer ?? reviewSkill.SKILL_NAME}, tree ${entry.skill.tree.slice(0, 12)}` : '';
  process.stdout.write(
    `${entry.sha.slice(0, 8)}, ${entry.recordedAt}${version}: ${entry.verdictText ?? 'no verdict recorded'} — ${entry.findings.length} finding(s), ${open.length} open\n`,
  );
  for (const finding of entry.findings) {
    const named = finding.label === 'issue' ? owner(finding) : '';
    process.stdout.write(`  [${stateOf(finding)}] ${where(finding)}${finding.label}: ${finding.text}${named}\n`);
  }
  if (open.length > 0 && !entry.findings.some((finding) => finding.label === 'issue')) {
    for (const finding of open) process.stdout.write(`  [open] ${finding.text}\n`);
  }
  if (open.length > 0 && entry.findings.some(selfReview.ownRuleNit)) {
    process.stdout.write(`  the nits marked [${OWN_RULE_NIT}] are fixed with the open findings, under the task that owns each file\n`);
  }
  for (const item of entry.notVerified ?? []) process.stdout.write(`  [for a human] ${item}\n`);
  const limit = counted.max > 0 ? ` of ${counted.max}` : ', no limit';
  process.stdout.write(`rounds since the last clean review: ${counted.rounds}${limit}${counted.blocked ? ' — a review of another commit waits for a person' : ''}\n`);
  return EXIT.OK;
}

/**
 * What a finding is to the next step: an `issue:` holds it; the rest were
 * found and stay in the record.
 *
 * @param {import('../self-review.js').Finding} finding
 * @returns {string}
 */
function stateOf(finding) {
  if (finding.label === 'issue') return 'open';
  if (finding.preExisting) return 'pre-existing';
  if (selfReview.ownRuleNit(finding)) return OWN_RULE_NIT;
  return finding.label === 'question' ? 'question' : 'not blocking';
}

/** How `show` marks a nit a round of fixes takes with it. */
const OWN_RULE_NIT = 'ours, under a rule';

/**
 * Let the review of a pull request, or with `--whole` of the branch, go past
 * its round limit, with the person's reason. Written by whoever decided — the
 * skill stops and asks.
 *
 * @param {{action: string, issue: number, slice?: number, whole?: boolean}} context
 * @param {Record<string, string|boolean>} flags
 * @returns {Promise<number>}
 */
async function continueRounds(context, flags) {
  const result = await selfReview.continueRounds({
    issue: context.issue,
    slice: context.slice,
    whole: context.whole,
    reason: typeof flags.reason === 'string' ? flags.reason : '',
    home: resolveHome(),
  });

  if (!result.ok) {
    process.stderr.write(`pdkit self-review continue: ${result.error}\n`);
    return EXIT.ERROR;
  }

  if (context.whole) {
    process.stdout.write(`the review of issue ${context.issue}'s whole branch may run again; the count of rounds starts over\n`);
    return EXIT.OK;
  }
  const which = Number.isInteger(context.slice) ? `slice ${context.slice} of issue ${context.issue}` : `issue ${context.issue}`;
  process.stdout.write(`the self-review of ${which} may run again; the count of rounds starts over\n`);
  return EXIT.OK;
}
