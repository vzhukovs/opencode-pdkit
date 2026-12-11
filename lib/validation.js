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

// Validation as an entity (spec section 2.2, invariant 5).
//
// INVARIANT: this module is the only writer of
// $PDKIT_HOME/issues/<n>/validation.json, and validation.md is rendered from
// it. The status of a step is DERIVED from what is attached to it — there is no
// `status` parameter anywhere below, which is the same shape that made receipts
// and slice verification worth reading.
//
// The boundary is narrower than the one slice verification gets, and saying so
// is the point. A slice's verdict is machine-readable all the way down: it is
// an exit code. "The contrast is now 4.6:1" is an observation, and no code here
// can confirm it was read correctly. So PASS promises an attached artefact and
// nothing more. Promising that the application behaves would buy a check that
// reports on work it did not do — the same failure as a `pass` where a `skip`
// belonged.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';

import { issueDir, resolveHome } from './config.js';
import { digest, writeReceipt } from './evidence.js';
import { append as appendJournal } from './journal.js';
import { differingPaths, relativeToRepo, treeHolds } from './repo.js';
import { REVALIDATE_ELIGIBLE, allocateCounter, read as readState, transition } from './state.js';
import * as running from './validation/app.js';
import * as e2e from './validation/e2e.js';
import { ranNothing } from './validation/e2e.js';
import * as formatting from './validation/format.js';
import * as measured from './validation/measured.js';
import { outcomeOf, statusOf, streak } from './validation/verdict.js';

/**
 * What a validation step has to show for itself: a captured run, or a file
 * produced while driving the application.
 *
 * The digest is what makes it evidence rather than a reference. An artefact
 * edited after it was attached stops matching, and the step goes back to
 * proving nothing — which is the whole reason a path alone is not enough.
 *
 * @typedef {object} Evidence
 * @property {'run'|'artefact'} kind    a captured command, or a file produced while driving the app
 * @property {string} path              relative to the issue directory, or to the repository for artefacts
 * @property {string} digest            sha256 over the transcript, or over the file's bytes
 * @property {number|null} bytes
 */

/**
 * One thing that was checked against the running application.
 *
 * There is no status field, and that absence is the invariant: the outcome is
 * derived from `evidence` and `exitCode` by `statusOf`, so there is no input
 * through which "it worked" can be asserted rather than shown.
 *
 * `superseded` is the one way a step stops counting towards the outcome, and it
 * is a record rather than a deletion: the step, its run and its reason all stay.
 *
 * `head` and `tree` are the commit the issue's tree stood on when the step was
 * attached, and that commit's tree, read by the command where the issue's work
 * is, as a finish reads its own; null where none was read — outside a
 * repository, or a step attached before steps kept theirs. A finish reads them
 * against its own tree: what was measured on it, and what is carried over
 * from another. What they cannot say is which build an artefact shows, or
 * whether the working tree held changes nobody committed.
 *
 * @typedef {object} Step
 * @property {string} id                V1, V2, …
 * @property {string[]} requirements    the R-IDs this step demonstrates; often two or three
 * @property {string} title
 * @property {string|null} expected
 * @property {string|null} observed
 * @property {Evidence|null} evidence
 * @property {number|null} exitCode     only for kind: 'run'
 * @property {string} at
 * @property {string|null} [head]
 * @property {string|null} [tree]
 * @property {{by: string, reason: string, at: string}|null} [superseded]
 */

/**
 * The R-IDs of a step, however they were written.
 *
 * A step usually demonstrates more than one requirement — one screenshot of a
 * list showing the column, the sort order and the empty state at once — and the
 * record used to hold exactly one, so the rest were described in prose and
 * traced by nobody. Accepts a list, a comma or space separated string, or
 * nothing.
 *
 * @param {string|string[]|null|undefined} given
 * @returns {string[]}
 */
export function requirementsOf(given) {
  const entries = Array.isArray(given) ? given : [given];

  return [
    ...new Set(
      entries
        .filter((entry) => typeof entry === 'string')
        .flatMap((entry) => entry.split(/[,\s]+/))
        .map((entry) => entry.trim().toUpperCase())
        .filter((entry) => entry !== ''),
    ),
  ];
}

/**
 * The stability record of a codified e2e test: the same spec, run again and
 * again.
 *
 * `digest` is what keeps it honest. Three green runs against a spec that has
 * since been edited describe a test nobody is shipping, so the digest is
 * compared before the count is trusted, and `consecutive` is counted from the
 * end rather than totaled.
 *
 * Each run keeps the commit and the tree it ran on, as a step does, so a
 * finish counts the runs on its own tree; `consecutive` stays the whole
 * series', which preflight reads.
 *
 * @typedef {object} Series
 * @property {string|null} spec         path to the codified test, relative to the repository
 * @property {string|null} digest       sha256 of the spec's contents when the runs happened
 * @property {Array<{at: string, exitCode: number|null, evidence: string, executed?: boolean, head?: string|null, tree?: string|null}>} runs
 * @property {number} consecutive       green runs in a row, counted from the end
 */

/**
 * One `pdkit validate finish`, kept: the outcome it computed, and what it was
 * computed on.
 *
 * `head` is the commit the issue's tree stood on when the validation was
 * finished, `tree` that commit's tree, and `branch` the branch it was on — all
 * three resolved by the command where the issue's work is, never typed. The
 * tree is what the validation stands for: a squash or a reworded message makes
 * a new commit of the same code, and a round of fixes makes another tree,
 * whose code the evidence does not describe. Null where nothing was resolved,
 * and then the finish stands for no tree.
 *
 * `failed` names the steps that failed, `attached` the steps attached since
 * the finish before it — what this run of the validation added, the rest
 * having been shown on the trees before — and `carried` the steps it counted
 * that were measured on another tree, each with the tree it was. Facts, all
 * three: which earlier steps still describe the new code is the validation's
 * judgment, not this record's. A finish kept before steps kept their tree has
 * no `carried`.
 *
 * @typedef {object} Finish
 * @property {string} at
 * @property {'pass'|'fail'|'unverified'} outcome
 * @property {string|null} head
 * @property {string|null} tree
 * @property {string|null} branch
 * @property {string[]} failed
 * @property {string[]} attached
 * @property {import('./validation/measured.js').Carried[]} [carried]
 */

/**
 * Everything validation knows about one issue, in validation.json.
 *
 * `app` is the running application this issue started, kept so `stop` can find
 * it and so a second launch does not fight the first for the debug port. It is
 * cleared on stop; the steps and the series are not.
 *
 * `finishes` grows by one on every finish that had something to judge, and
 * is never rewritten. A record written before finishes were kept has none.
 *
 * @typedef {object} Record_
 * @property {number} issue
 * @property {string|null} updatedAt
 * @property {Step[]} steps
 * @property {Series} e2e
 * @property {{pid: number, port: number, endpoint: string, binary: string, startedAt: string}|null} app
 * @property {Finish[]} finishes
 */

/**
 * @param {string} home
 * @param {number} issue
 * @returns {string}
 */
function recordPath(home, issue) {
  return join(issueDir(home, issue), 'validation.json');
}

/**
 * The record an issue has before anything has been validated.
 *
 * Returned rather than written, and spread over whatever is read from disk, so
 * a record saved by an older version gains new fields with their defaults
 * instead of arriving half-shaped.
 *
 * @param {number} issue
 * @returns {Record_}
 */
function blank(issue) {
  return {
    issue,
    updatedAt: null,
    steps: [],
    e2e: { spec: null, digest: null, runs: [], consecutive: 0 },
    app: null,
    // Survives `stop`, unlike `app`. Only used to know whether a Playwright
    // server could be holding the window of an earlier run — see launch().
    launches: 0,
    finishes: [],
  };
}

/**
 * One step as this version holds it, whichever version wrote it.
 *
 * @param {object} step
 * @returns {Step}
 */
function restore(step) {
  const { requirement, ...rest } = step ?? {};

  return {
    ...rest,
    requirements: requirementsOf(step?.requirements ?? requirement),
    superseded: step?.superseded ?? null,
  };
}

/**
 * Read what has been validated for an issue.
 *
 * @param {number} issue
 * @param {{home?: string}} [options]
 * @returns {Promise<Record_|null>} null when validation has not started
 */
export async function read(issue, options = {}) {
  const home = options.home ?? resolveHome();

  let raw;
  try {
    raw = await readFile(recordPath(home, issue), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  try {
    const parsed = JSON.parse(raw);
    return {
      ...blank(issue),
      ...parsed,
      // A record written before a step could carry more than one R-ID keeps its
      // `requirement`, and is read as the list it always meant. Rebuilt rather
      // than spread over, so the singular key does not survive the next save
      // and leave two fields answering the same question.
      steps: (parsed.steps ?? []).map((step) => restore(step)),
      e2e: { ...blank(issue).e2e, ...(parsed.e2e ?? {}) },
      finishes: Array.isArray(parsed.finishes) ? parsed.finishes : [],
    };
  } catch (error) {
    throw new Error(`${recordPath(home, issue)}: the validation record is not readable JSON`, { cause: error });
  }
}

/**
 * The latest finish of this issue's validation, or null when none is kept:
 * nothing finished, or a record written before finishes were kept.
 *
 * What `pdkit next` reads in `validated` against where the branch stands, and
 * what the move to `audited` reads against the tree the issue's tree is on.
 * The latest decides, a failed one included: a pass that a later finish
 * contradicted is not the issue's answer any more.
 *
 * @param {number} issue
 * @param {{home?: string}} [options]
 * @returns {Promise<Finish|null>}
 */
export async function latestFinish(issue, options = {}) {
  const record = await read(issue, options);
  return record?.finishes.at(-1) ?? null;
}

/**
 * Persist. Private, like state.js's and pr.js's: what can happen to this file
 * is the list of exports below and nothing else.
 *
 * @param {Record_} record
 * @param {{home?: string}} options
 * @returns {Promise<Record_>}
 */
async function save(record, options) {
  const home = options.home ?? resolveHome();
  const file = recordPath(home, record.issue);

  const next = { ...record, updatedAt: new Date().toISOString() };

  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`);
  await rename(temporary, file);

  return next;
}

// The verdicts live in lib/validation/verdict.js: the status of a step and the
// outcome of a record, derived from what is recorded and nothing else. Every
// module of the package imports them directly; the names callers know are kept
// here.
export { UNVERIFIED, statusOf, outcomeOf } from './validation/verdict.js';

/**
 * Set one step aside in favor of another that demonstrated the same thing.
 *
 * The case this exists for, from a live run: `validate launch` started the
 * application, the e2e spec then refused to start a second Electron instance —
 * `An instance of Podman Desktop is already running` — and not one test
 * executed. The same spec passed four times in a row once the window was
 * closed. The record held a red step about the environment, `finish` takes the
 * worst status in it, and there was nothing to do about it except edit
 * `validation.json` by hand, which is exactly what the design exists to
 * prevent. A step that cannot be removed and cannot be corrected leaves editing
 * the record as the only way forward, and then the record is worth less than
 * the file it is in.
 *
 * What keeps this from being a way of typing PASS:
 *
 *   - the replacement must have demonstrated something itself — a run that
 *     passed, or an artefact with an observation. A step cannot be set aside in
 *     favor of one that shows nothing;
 *   - a step that passed cannot be superseded, because there is nothing to set
 *     aside, and the only use for it would be hiding a pass;
 *   - the replacement comes after the step it sets aside: it is the re-run. A
 *     step already on record did not stop this one failing, and after a fix
 *     it shows the code before the fix — so a step that failed is measured
 *     again before the outcome stops counting it;
 *   - the reason is required, and it is a sentence a person writes: what made
 *     the step answer about the environment rather than about the change;
 *   - nothing is deleted. The step, its exit code and its evidence stay in
 *     validation.md, marked with what replaced it.
 *
 * @param {{issue: number, step: string, by: string, reason: string, home?: string}} input
 * @returns {Promise<{ok: boolean, step?: Step, by?: Step, note?: string, error?: string}>}
 */
export async function supersede(input) {
  const home = input.home ?? resolveHome();
  const record = await read(input.issue, { home });
  if (!record) return { ok: false, error: `issue ${input.issue} has nothing validated, so there is no step to set aside` };

  const reason = String(input.reason ?? '').trim();
  if (reason === '') {
    return { ok: false, error: 'a reason is required: what made this step answer about the environment rather than about the change' };
  }

  const target = record.steps.find((step) => step.id === input.step);
  if (!target) return { ok: false, error: `${input.step || '(no step)'} is not a step of issue ${input.issue}` };

  const replacement = record.steps.find((step) => step.id === input.by);
  if (!replacement) return { ok: false, error: `${input.by || '(no step)'} is not a step of issue ${input.issue}; --by names the step that replaces it` };
  if (replacement.id === target.id) return { ok: false, error: `${target.id} cannot supersede itself` };

  if (target.superseded) return { ok: false, error: `${target.id} is already superseded by ${target.superseded.by}` };
  if (replacement.superseded) return { ok: false, error: `${replacement.id} is itself superseded by ${replacement.superseded.by}` };

  if (statusOf(target) === 'pass') {
    return { ok: false, error: `${target.id} passed; there is nothing to set aside, and a superseded pass is a pass nobody can find` };
  }

  const status = statusOf(replacement);
  if (status !== 'pass' && status !== 'observed') {
    return {
      ok: false,
      error:
        `${replacement.id} is ${status}: a step is only set aside in favor of one that demonstrated something. ` +
        'Re-run the scenario and attach that run, then supersede with it',
    };
  }

  // The order of the record is the order of attaching: ids are allocated as
  // steps are appended, and a timestamp can repeat within a millisecond.
  if (record.steps.indexOf(replacement) < record.steps.indexOf(target)) {
    return {
      ok: false,
      error:
        `${replacement.id} was attached before ${target.id}: a step is set aside only for a later one that showed the same thing, its re-run. ` +
        'Re-run the scenario and attach that run, then supersede with it',
    };
  }

  const superseded = { by: replacement.id, reason, at: new Date().toISOString() };
  const steps = record.steps.map((step) => (step.id === target.id ? { ...step, superseded } : step));
  await save({ ...record, steps }, { home });

  await appendJournal(
    { issue: input.issue, event: 'validation-superseded', detail: `${target.id} superseded by ${replacement.id}: ${reason}` },
    { home },
  );

  // Said rather than refused: the R-IDs of a superseded step stop counting as
  // covered, and losing one silently is how a requirement demonstrated once
  // ends up demonstrated never.
  const dropped = target.requirements.filter((id) => !replacement.requirements.includes(id));

  return {
    ok: true,
    step: { ...target, superseded },
    by: replacement,
    note: dropped.length > 0 ? `${dropped.join(', ')} ${dropped.length === 1 ? 'was' : 'were'} on ${target.id} and ${dropped.length === 1 ? 'is' : 'are'} not on ${replacement.id}` : undefined,
  };
}

/**
 * sha256 of a file's bytes.
 *
 * Screenshots are binary, so the transcript digest of lib/evidence.js does not
 * apply; what carries over is why it is taken at all. An artefact that can be
 * swapped after the fact is an artefact that proves the swap, not the run.
 *
 * @param {string} file
 * @returns {Promise<{digest: string, bytes: number}>}
 */
export async function digestFile(file) {
  const bytes = await readFile(file);
  return { digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, bytes: bytes.length };
}

/**
 * Copy an artefact in beside the record, and hash the copy.
 *
 * The digest is taken over what was stored, not over what was handed in: those
 * are the same bytes now, and the stored one is what anybody will open later.
 *
 * @param {{issue: number, id: string, source: string, home: string}} input
 * @returns {Promise<{path: string, digest: string, bytes: number, from: string}>}
 */
async function keep(input) {
  const bytes = await readFile(input.source);

  const extension = extname(input.source) || '.bin';
  const path = `validation/artefacts/${input.id}${extension}`;
  const target = join(issueDir(input.home, input.issue), path);

  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);

  return {
    path,
    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    bytes: bytes.length,
    from: isAbsolute(input.source) ? input.source : resolve(input.source),
  };
}

/**
 * Attach evidence to a validation step, allocating the step if it is new.
 *
 * Note what is not a parameter: the status. `run` produces it through
 * lib/evidence.js, `evidence` produces it by hashing a file that exists. An
 * agent describing what it saw fills `observed`, which is a claim about a real
 * artefact rather than a substitute for one.
 *
 * `head` and `tree` are where the issue's tree stood, which the command reads
 * and hands in (Step); a caller that read none keeps none.
 *
 * @param {{issue: number, title: string, requirements?: string|string[]|null, expected?: string|null, observed?: string|null, evidence?: string|null, run?: import('./evidence.js').Capture|null, repoRoot?: string, home?: string, head?: string|null, tree?: string|null}} input
 * @returns {Promise<{ok: boolean, step?: Step, error?: string}>}
 */
export async function attach(input) {
  const home = input.home ?? resolveHome();
  const record = (await read(input.issue, { home })) ?? blank(input.issue);

  if (!input.title) return { ok: false, error: 'a validation step needs a title: what was checked' };

  const allocated = await allocateCounter(input.issue, 'validation', { home });
  if (!allocated.ok) return { ok: false, error: allocated.error };
  const id = `V${allocated.value}`;

  let evidence = null;
  let exitCode = null;

  if (input.run) {
    const written = await writeReceipt({
      issue: input.issue,
      taskId: `${id} ${input.title}`,
      path: `validation/${id}.md`,
      run: input.run,
      home,
    });
    evidence = { kind: 'run', path: `validation/${id}.md`, digest: written.digest, bytes: null };
    exitCode = input.run.exitCode;
  } else if (input.evidence) {
    // Copied in beside the record rather than referenced where it lies. A
    // screenshot taken into a temporary directory is gone by the next reboot,
    // and validation.md would then point confidently at nothing. Found on the
    // first live run, where an artefact outside the repository also produced a
    // path of five `..` segments — accurate, resolvable, and describing the
    // file as though it were part of the fork.
    let stored;
    try {
      stored = await keep({ issue: input.issue, id, source: input.evidence, home });
    } catch (error) {
      // Refusing here rather than recording a path is the whole point: a
      // validation record pointing at a file nobody can open is worse than one
      // that admits the step was never demonstrated.
      return { ok: false, error: `${input.evidence}: cannot be read, so it cannot be evidence (${error.code ?? error.message})` };
    }
    evidence = { kind: 'artefact', path: stored.path, digest: stored.digest, bytes: stored.bytes, from: stored.from };
  }

  const step = {
    id,
    requirements: requirementsOf(input.requirements),
    title: input.title,
    expected: input.expected ?? null,
    observed: input.observed ?? null,
    evidence,
    exitCode,
    at: new Date().toISOString(),
    head: input.head ?? null,
    tree: input.tree ?? null,
    superseded: null,
  };

  await save({ ...record, steps: [...record.steps, step] }, { home });
  await appendJournal(
    { issue: input.issue, event: 'validation-step', detail: `${id} ${statusOf(step)} — ${step.title}` },
    { home },
  );

  return { ok: true, step };
}

/**
 * Record the codified test a manual scenario became.
 *
 * The digest is taken here and re-taken by preflight. A series of green runs
 * against a spec that has since been edited is the same stale proof that the
 * slice diff digest exists to catch (spec decision 23).
 *
 * @param {{issue: number, spec: string, repoRoot: string, home?: string}} input
 * @returns {Promise<{ok: boolean, record?: Record_, error?: string, digest?: string}>}
 */
export async function codify(input) {
  const home = input.home ?? resolveHome();
  const record = (await read(input.issue, { home })) ?? blank(input.issue);

  const file = isAbsolute(input.spec) ? input.spec : join(input.repoRoot, input.spec);
  let contents;
  try {
    contents = await readFile(file, 'utf8');
  } catch (error) {
    return { ok: false, error: `${input.spec}: ${error.code === 'ENOENT' ? 'no such file in the repository' : error.message}` };
  }

  // Forward slashes, on every platform. `relative()` answers in the platform's
  // separators, and this value is stored and then compared against a path git
  // produced — `e2e-stability` asks whether the diff contains `record.e2e.spec`,
  // and git always says `tests/playwright/…`. On Windows the two could never
  // match, so a recorded series was reported as being for a different file than
  // the one being shipped, every time.
  const spec = relativeToRepo(input.repoRoot, file);
  const specDigest = digest(contents);

  // Changing the spec invalidates the series rather than keeping it: runs
  // recorded against different contents did not exercise this test.
  const same = record.e2e.spec === spec && record.e2e.digest === specDigest;
  const saved = await save(
    { ...record, e2e: same ? record.e2e : { spec, digest: specDigest, runs: [], consecutive: 0 } },
    { home },
  );

  return { ok: true, record: saved, digest: specDigest };
}

/**
 * Append one run of the codified test.
 *
 * `consecutive` counts from the end, so a red run in the middle of a series
 * resets it. That is what "three times in a row" means, and counting greens
 * anywhere in the history would let a flaky test qualify by being run enough
 * times.
 *
 * The run keeps the commit and the tree it ran on, handed in as a step's are.
 *
 * @param {{issue: number, run: import('./evidence.js').Capture, index: number, home?: string, head?: string|null, tree?: string|null}} input
 * @returns {Promise<{ok: boolean, record?: Record_, evidence?: string, written?: {path: string, digest: string}, error?: string}>}
 */
export async function recordRun(input) {
  const home = input.home ?? resolveHome();
  const record = await read(input.issue, { home });
  if (!record?.e2e.spec) return { ok: false, error: 'no e2e candidate is registered; run pdkit validate codify first' };

  const path = `validation/e2e-${input.index}.md`;
  const written = await writeReceipt({
    issue: input.issue,
    taskId: `e2e run ${input.index} (${basename(record.e2e.spec)})`,
    path,
    run: input.run,
    home,
  });

  const nothing = ranNothing(input.run, record.e2e.spec);
  const runs = [
    ...record.e2e.runs,
    // `executed` is written only when the run is known to have executed
    // nothing. Absent means the question was never asked, which is what every
    // entry recorded before this check says, and `streak` reads it that way.
    {
      at: input.run.at,
      exitCode: input.run.exitCode,
      evidence: path,
      ...(nothing ? { executed: false } : {}),
      head: input.head ?? null,
      tree: input.tree ?? null,
    },
  ];

  const saved = await save({ ...record, e2e: { ...record.e2e, runs, consecutive: streak(runs) } }, { home });
  return { ok: true, record: saved, evidence: path, written, ranNothing: nothing };
}

/**
 * The series of the codified e2e against what a ref holds: for each tree the
 * spec's runs were made on, the one run on last first, how many were green in
 * a row there and which of `paths` it holds otherwise than `ref` does — null
 * where git could not compare; how many runs name no tree; and the tree whose
 * series stands, `wanted` green in a row on a tree that holds every one of
 * `paths` as `ref` does, or null.
 *
 * What preflight's `e2e-stability` asks of a slice that ships the spec, with
 * `paths` its files and those of the slices it stands on, and what
 * `pdkit next` reads after the cut. After the cut a fix lands on the slice's
 * branch, and the working branch the slices were cut from stays at the cut,
 * so neither a branch nor a tree's name says whether a series ran on the code
 * being shipped: the content does. The tree a validation ran its series on
 * before the cut holds a slice cut cleanly from it as its branch does, and a
 * series run on the slice's branch after a fix holds it by construction; a
 * squash keeps both. The spec is one of the paths, so an edit to it is a
 * difference like any other. A run that names no tree stands for none.
 *
 * One `git diff` per tree on record, in `repoRoot`.
 *
 * @param {{issue: number, home?: string, record?: Record_|null, ref: string, paths: string[], repoRoot: string, wanted: number}} input
 * @returns {Promise<{spec: string|null, wanted: number, trees: Array<{tree: string, consecutive: number, differs: string[]|null}>, untreed: number, standing: {tree: string, consecutive: number}|null}>}
 */
export async function seriesHolding(input) {
  const record = input.record === undefined ? await read(input.issue, { home: input.home }) : input.record;
  const wanted = Math.max(1, input.wanted);
  const spec = record?.e2e.spec ?? null;
  if (!record || !spec) return { spec, wanted, trees: [], untreed: 0, standing: null };

  const { trees, untreed } = measured.seriesTrees(record);
  const compared = [];
  for (const entry of trees) {
    compared.push({ ...entry, differs: await differingPaths(entry.tree, input.ref, input.paths, { cwd: input.repoRoot }) });
  }
  const standing = compared.find((entry) => entry.consecutive >= wanted && entry.differs?.length === 0) ?? null;
  return { spec, wanted, trees: compared, untreed, standing: standing ? { tree: standing.tree, consecutive: standing.consecutive } : null };
}

/**
 * Whether the recorded series still describes the spec as it stands on disk.
 *
 * `pdkit e2e stability` asks it before a series, to refuse a spec the tree no
 * longer has. Preflight no longer does: a digest of the file on disk says
 * nothing of the code the spec drives, and `seriesHolding` compares the spec
 * with the rest of what a slice ships.
 *
 * @param {{issue: number, repoRoot: string, home?: string, record?: Record_|null}} input
 * @returns {Promise<{fresh: boolean, reason?: string, spec?: string, digest?: string, expected?: string}>}
 */
export async function seriesFreshness(input) {
  const record = input.record ?? (await read(input.issue, input));
  if (!record?.e2e.spec) return { fresh: false, reason: 'no e2e candidate is registered' };

  const file = join(input.repoRoot, record.e2e.spec);
  let contents;
  try {
    contents = await readFile(file, 'utf8');
  } catch {
    return { fresh: false, reason: `${record.e2e.spec} is no longer in the repository`, spec: record.e2e.spec };
  }

  const current = digest(contents);
  if (current !== record.e2e.digest) {
    return {
      fresh: false,
      reason: `${record.e2e.spec} changed after the runs were recorded`,
      spec: record.e2e.spec,
      digest: current,
      expected: record.e2e.digest ?? undefined,
    };
  }

  return { fresh: true, spec: record.e2e.spec, digest: current };
}

/**
 * Record — or clear — the application this issue has running under CDP.
 *
 * @param {{issue: number, app: Record_['app'], home?: string}} input
 * @returns {Promise<Record_>}
 */
export async function setApp(input) {
  const home = input.home ?? resolveHome();
  const record = (await read(input.issue, { home })) ?? blank(input.issue);
  return save({ ...record, app: input.app }, { home });
}

// Starting and stopping the application live in lib/validation/app.js. Both
// read and store the record and cannot import that from here without a cycle,
// so the names callers know are kept and hand it over — save() included, which
// is how validation.json keeps this file as its one writer.
const records = { read, blank, save };
export { trustedApp, resolveBinary, alive, displayProblem } from './validation/app.js';
export const launch = (input) => running.launch(input, records);
export const stop = (input) => running.stop(input, records);

// What is waiting to be validated and the e2e run series live in
// lib/validation/e2e.js. A run is attached and counted through the functions
// above and cannot import them from here without a cycle, so the names callers
// know are kept and hand them over — save() included, for the same reason as
// launch().
const accounting = { read, save, attach, codify, recordRun, seriesFreshness };
export { specCommand, outcomes } from './validation/e2e.js';
export const steps = (input) => e2e.steps(input, accounting);
export const runSpec = (input) => e2e.runSpec(input, accounting);
export const stability = (input) => e2e.stability(input, accounting);

// Rendering lives in lib/validation/format.js. The verdicts it prints come from
// lib/validation/verdict.js; reading the record for validation.md is handed
// over, so the names callers know are kept for render() and re-exported for the
// rest.
const verdicts = { read };
export { renderValues, format } from './validation/format.js';
export const render = (input) => formatting.render(input, verdicts);

/**
 * Close validation: compute the outcome, keep it with the tree it ran on,
 * write validation.md, move the issue.
 *
 * `unverified` moves the issue anyway, and that is a decision rather than an
 * oversight (section 4). Without Playwright there would otherwise be no way out
 * of `implemented`, and a gate that expensive gets routed around — the same
 * argument that gave slice verification its `inconclusive`. What stops the gap
 * from dissolving is the other end: `validation-evidence` in preflight refuses
 * a pull request whose body does not name it.
 *
 * `fail` does not move it. A red run is a finding about the change, not about
 * the process, and there is nothing to carry forward.
 *
 * Every finish with something to judge is kept, a failed one too, with the
 * commit, the tree and the branch the caller resolved where the issue's work
 * is (Finish). A validation stands for that tree. A round of fixes after it
 * runs with the issue still `validated` — an amendment's tasks, an audit
 * finding fixed in /pd:exec — and once the issue had gone through more than a
 * dozen amendments that way, the code that shipped had never been validated.
 * So `pdkit next` reads the latest finish against where the branch stands, and
 * the move to `audited` is refused on another tree, or on a failed one.
 *
 * From `validated` the validation runs again on the tree the branch moved to,
 * and its finish is recorded without a move: `validated -> validated` is no
 * edge, and the new finish is the whole of what changed. So it is from every
 * state after it up to review (REVALIDATE_ELIGIBLE): after the cut a fix lands
 * on a slice's branch, and the validation runs again there, with no edge back
 * to `validated` to take. `revalidated` says so, and `stays` names the state,
 * where `note` reported the refusal of a move nobody asked for.
 *
 * A finish that would stand — a pass, or unverified — stands on what ran on
 * its tree (lib/validation/measured.js): the codified e2e green there, a
 * `pdkit validate run` and its series; with no spec, from `validated` or a
 * state after it, a step with an artefact or a run. Run again with nothing
 * measured on the tree the branch moved to, it recorded that tree all the
 * same, and the move to `audited` read it as a validation of code nobody
 * drove. Refused before
 * anything is kept or written, naming what to run: a finish on record is what
 * `pdkit next` and that move read. The rest of what it counts is carried over
 * from the trees it was measured on, and kept with it. A failed finish is
 * kept as before — a finding about the change, which routes the issue to a
 * round of fixes — and one that names no tree asks for nothing: it stands for
 * none.
 *
 * `repoRoot` is where git is asked whether the tree holds the codified spec
 * (codifiedIn).
 *
 * @param {{issue: number, home?: string, stabilityRuns?: number, transition?: boolean, head?: string|null, tree?: string|null, branch?: string|null, repoRoot?: string}} input
 * @returns {Promise<{ok: boolean, outcome?: string, path?: string, gaps?: Step[], moved?: boolean, revalidated?: boolean, stays?: string, finish?: Finish|null, missing?: import('./validation/measured.js').Missing[], error?: string, note?: string}>}
 */
export async function finish(input) {
  const home = input.home ?? resolveHome();
  const record = await read(input.issue, { home });
  if (!record) return { ok: false, error: `issue ${input.issue} has nothing validated; nothing to finish` };

  const { outcome, gaps } = outcomeOf(record);
  const current = (await readState(input.issue, { home })).state;
  const again = REVALIDATE_ELIGIBLE.includes(current);

  if ((outcome === 'pass' || outcome === 'unverified') && input.tree) {
    const missing = measured.unmeasured({
      record,
      tree: input.tree,
      spec: await codifiedIn(record, input),
      wanted: input.stabilityRuns ?? 3,
      again,
    });
    if (missing.length > 0) {
      return {
        ok: false,
        outcome,
        gaps,
        moved: false,
        missing,
        error: measured.refusal({ issue: input.issue, head: input.head ?? null, tree: input.tree, missing, record }),
      };
    }
  }

  // Kept before rendering, so validation.md names the tree this finish ran on.
  // Nothing judged is nothing to stand for a tree, and keeps nothing.
  const kept = outcome === 'empty' ? null : await keepFinish(record, outcome, input, home);
  const rendered = await render({ issue: input.issue, home, stabilityRuns: input.stabilityRuns });

  if (outcome === 'fail') {
    return { ok: false, outcome, path: rendered.path, gaps, moved: false, finish: kept, error: 'a step failed; the change is not validated' };
  }
  if (outcome === 'empty') {
    return { ok: false, outcome, path: rendered.path, gaps, moved: false, error: 'no steps were recorded, so nothing was validated' };
  }

  if (input.transition === false) return { ok: true, outcome, path: rendered.path, gaps, moved: false, finish: kept };
  if (again) return { ok: true, outcome, path: rendered.path, gaps, moved: false, revalidated: true, stays: current, finish: kept };

  const moved = await transition(input.issue, 'validated', {
    home,
    reason: `${outcome}${gaps.length ? `, ${gaps.length} step(s) without an artefact` : ''}`,
  });

  return {
    ok: true,
    outcome,
    path: rendered.path,
    gaps,
    moved: moved.ok,
    finish: kept,
    note: moved.ok
      ? undefined
      : // Not an error: the record stands regardless of where the issue is in
        // the machine. Reached from a state that neither leads to `validated`
        // nor runs a validation again — a plan not implemented yet, a settled
        // issue — where the refusal is worth saying.
        moved.error,
  };
}

/**
 * The codified spec, when the tree a finish records holds it; null when none
 * is codified, or when that tree does not: a spec the branch no longer ships
 * asks for no run of it, as preflight asks for no series of a test the diff
 * does not add. The tree's, not the working tree's — a deletion nobody
 * committed leaves the spec in the code the finish stands for. Where git
 * cannot say, or no repository is named — a caller that walks the record, a
 * fixture — the spec is taken as held, and its run is asked for.
 *
 * @param {Record_} record
 * @param {{tree?: string|null, repoRoot?: string}} input
 * @returns {Promise<string|null>}
 */
async function codifiedIn(record, input) {
  const spec = record.e2e.spec;
  if (!spec || !input.repoRoot || !input.tree) return spec ?? null;
  return (await treeHolds(input.tree, spec, { cwd: input.repoRoot })) === false ? null : spec;
}

/**
 * Append one finish to the record, and journal it: the record says what the
 * latest validation stands for, and the journal keeps each run of it, a run
 * from `validated` included, which makes no transition to journal.
 *
 * @param {Record_} record
 * @param {'pass'|'fail'|'unverified'} outcome
 * @param {{head?: string|null, tree?: string|null, branch?: string|null}} standing
 * @param {string} home
 * @returns {Promise<Finish>}
 */
async function keepFinish(record, outcome, standing, home) {
  const previous = record.finishes.at(-1) ?? null;
  /** @type {Finish} */
  const entry = {
    at: new Date().toISOString(),
    outcome,
    head: standing.head ?? null,
    tree: standing.tree ?? null,
    branch: standing.branch ?? null,
    failed: record.steps.filter((step) => !step.superseded && statusOf(step) === 'fail').map((step) => step.id),
    attached: record.steps.filter((step) => previous === null || step.at > previous.at).map((step) => step.id),
    carried: measured.carriedOver(record, standing.tree ?? null),
  };

  await save({ ...record, finishes: [...record.finishes, entry] }, { home });
  await appendJournal({ issue: record.issue, event: 'validation-finished', detail: `${outcome} on ${ranOn(entry)}` }, { home });
  return entry;
}

/**
 * Where a finish ran, as the journal says it: the tree and the commit by
 * their first eight characters, and the branch.
 *
 * @param {Finish} entry
 * @returns {string}
 */
function ranOn(entry) {
  if (!entry.tree) return 'no recorded tree';
  return `tree ${entry.tree.slice(0, 8)}${entry.head ? ` at ${entry.head.slice(0, 8)}` : ''}${entry.branch ? ` (${entry.branch})` : ''}`;
}

/**
 * Whether an artefact file recorded earlier still hashes to what was recorded.
 *
 * Exported for preflight rather than used here: this module records, and the
 * gate checks.
 *
 * @param {{repoRoot: string, home: string, issue: number, step: Step}} input
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
export async function evidenceIntact(input) {
  const step = input.step;
  if (!step.evidence) return { ok: false, reason: 'no artefact' };

  // Both kinds live under the issue now: a run's transcript, and the copy of
  // whatever was attached. Nothing here depends on the repository or on the
  // temporary directory a screenshot was taken into.
  const file = join(issueDir(input.home, input.issue), step.evidence.path);

  try {
    await stat(file);
  } catch {
    return { ok: false, reason: `${step.evidence.path} is gone` };
  }

  if (step.evidence.kind === 'artefact') {
    const { digest: current } = await digestFile(file);
    if (current !== step.evidence.digest) return { ok: false, reason: `${step.evidence.path} changed after it was attached` };
  }

  return { ok: true };
}
