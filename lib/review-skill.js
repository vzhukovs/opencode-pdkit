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

// Upstream's own review skill, read where upstream keeps it.
//
// podman-desktop ships a review skill, review-podman-desktop, under
// .agents/skills/ in its own repository: the rules a maintainer's review
// holds a pull request to, the procedure that applies them, and the shape of
// the comment it writes. The plugin used to carry a copy of the rules, and a
// copy is only as current as the last time somebody re-copied it, while
// upstream says the team adds a rule whenever a pull request is blocked for a
// new reason. So the skill is read from the repository, at the base the work
// is cut from — `upstream/main` — never from a file the plugin ships.
//
// What is read is kept in a snapshot outside the repository, in
// $PDKIT_HOME/review-skill/<tree>/, named after the git tree the files came
// from. A subagent with no shell can then be handed absolute paths, two
// readers of the same tree read the same bytes, and a record of a review can
// say which version of the rules it was held to.
//
// When the skill cannot be read the answer is a refusal that says how to get
// it, never a fallback: a stale copy read silently is the failure this module
// exists to remove.
//
// The one way in to upstream's skill: nothing else in lib/ reads those files.
// Facts only — which files, which version, which sections, and where the
// rules the plugin cites no longer say what it assumes. What a review makes
// of them is the review's.

import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { get, paths, resolveHome } from './config.js';
import * as git from './git.js';

/** The skill's name, as upstream registers it. */
export const SKILL_NAME = 'review-podman-desktop';

/** Where upstream keeps it, from the repository root. */
export const SKILL_DIR = `.agents/skills/${SKILL_NAME}`;

/**
 * The skill's files, by what each is for. Every one but `interactive` is
 * required: the entry point, the procedure with the verdict table and the
 * calibration, the rules, and the comment format a review is recorded from.
 * The interactive format is the one a maintainer usually posts, read when a
 * review on a pull request is parsed.
 */
export const FILES = {
  skill: 'SKILL.md',
  procedure: 'references/procedure.md',
  rules: 'references/rules.md',
  comment: 'references/output-comment.md',
  interactive: 'references/output-interactive.md',
};

/** The files a review cannot run without. */
const REQUIRED = ['skill', 'procedure', 'rules', 'comment'];

/** More than any of these files will be; git's own default is 1 MB. */
const MAX_FILE_BYTES = 8 * 1024 * 1024;

/**
 * The ref the skill is read at: the upstream remote's base branch, which is
 * what every issue branch is cut from and what a maintainer's checkout runs.
 *
 * @param {object} [config]
 * @returns {string}
 */
export function baseRef(config) {
  const remote = String(get(config ?? {}, 'repo.upstream_remote') ?? 'upstream');
  const base = String(get(config ?? {}, 'repo.base_branch') ?? 'main');
  return `${remote}/${base}`;
}

/**
 * Which version of the skill a ref carries.
 *
 * `tree` is the git tree of the skill's directory: it changes exactly when a
 * file in it does, so it names the content. `commit` is the last commit that
 * changed the directory, the version a person can look up.
 *
 * @typedef {object} Version
 * @property {string} ref
 * @property {string} tree
 * @property {string|null} commit
 * @property {string|null} at
 */

/**
 * A version, in the words every report that names one uses.
 *
 * @param {Version} version
 * @returns {string}
 */
export function versionText(version) {
  const changed = version.commit ? `, changed last in ${version.commit.slice(0, 12)}${version.at ? ` (${version.at.slice(0, 10)})` : ''}` : '';
  return `${SKILL_NAME} at ${version.ref}${changed}, tree ${version.tree.slice(0, 12)}`;
}

/**
 * Find the skill at a ref.
 *
 * @param {{repoRoot: string, config?: object, ref?: string, exec?: Function}} input
 * @returns {Promise<({ok: true} & Version) | {ok: false, ref: string, problem: string}>}
 */
export async function locate(input) {
  const ref = input.ref ?? baseRef(input.config);
  const options = { cwd: input.repoRoot, exec: input.exec };
  const remote = String(get(input.config ?? {}, 'repo.upstream_remote') ?? 'upstream');

  const resolved = await git.trimmedOrNull(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], options);
  if (!resolved) {
    return {
      ok: false,
      ref,
      problem: `${ref} does not resolve in ${input.repoRoot}, so upstream's review skill cannot be read: run \`git fetch ${remote}\``,
    };
  }

  const tree = await git.trimmedOrNull(['rev-parse', '--verify', '--quiet', `${ref}:${SKILL_DIR}`], options);
  if (!tree) {
    return {
      ok: false,
      ref,
      problem:
        `${ref} has no ${SKILL_DIR}, so there are no rules to review against. ` +
        `Upstream merged the skill into its base branch; a ${ref} without it is an old fetch: run \`git fetch ${remote}\``,
    };
  }

  const last = await git.trimmedOrNull(['log', '-1', '--format=%H %cI', ref, '--', SKILL_DIR], options);
  const [commit, at] = (last ?? '').split(' ');
  return { ok: true, ref, tree, commit: commit || null, at: at || null };
}

/**
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where the snapshot of a tree lives.
 *
 * @param {string} home
 * @param {string} tree
 * @returns {string}
 */
export const snapshotDir = (home, tree) => join(paths(home).reviewSkill, tree.slice(0, 12));

/**
 * What a review reads: the version, where each file is, and the sections of
 * the rules.
 *
 * @typedef {object} Snapshot
 * @property {Version} version
 * @property {string} dir
 * @property {Record<keyof typeof FILES, string|null>} files   absolute paths; null for a file this version does not have
 * @property {Array<{number: number, title: string}>} sections
 */

/**
 * Read the skill's files at a ref, without keeping them anywhere: what the
 * doctor asks, which writes nothing while it diagnoses.
 *
 * @param {{repoRoot: string, config?: object, ref?: string, exec?: Function}} input
 * @returns {Promise<{ok: true, version: Version, texts: Record<keyof typeof FILES, string|null>} | {ok: false, ref: string, problem: string}>}
 */
export async function read(input) {
  const found = await locate(input);
  if (!found.ok) return found;

  const options = { cwd: input.repoRoot, exec: input.exec, maxBuffer: MAX_FILE_BYTES };
  /** @type {Record<string, string|null>} */
  const texts = {};
  for (const [key, relative] of Object.entries(FILES)) {
    const shown = await git.result(['show', `${found.tree}:${relative}`], options);
    if (shown.ok) {
      texts[key] = shown.stdout;
      continue;
    }
    if (REQUIRED.includes(key)) {
      return { ok: false, ref: found.ref, problem: `${found.ref}:${SKILL_DIR} has no ${relative}, which a review cannot run without` };
    }
    texts[key] = null;
  }

  return {
    ok: true,
    version: { ref: found.ref, tree: found.tree, commit: found.commit, at: found.at },
    texts: /** @type {Record<keyof typeof FILES, string|null>} */ (texts),
  };
}

/**
 * Read the skill at a ref and keep it outside the repository.
 *
 * A tree already kept is not written again: its name is its content. Each
 * file is written whole and then renamed into place, so a reader that comes
 * while another process writes reads either nothing or the file, never half
 * of it.
 *
 * @param {{repoRoot: string, config?: object, ref?: string, home?: string, exec?: Function}} input
 * @returns {Promise<({ok: true} & Snapshot) | {ok: false, ref: string, problem: string}>}
 */
export async function snapshot(input) {
  const found = await read(input);
  if (!found.ok) return found;

  const home = input.home ?? resolveHome({ repoRoot: input.repoRoot });
  const dir = snapshotDir(home, found.version.tree);

  /** @type {Record<string, string|null>} */
  const files = {};
  for (const [key, relative] of Object.entries(FILES)) {
    const text = found.texts[/** @type {keyof typeof FILES} */ (key)];
    if (text === null) {
      files[key] = null;
      continue;
    }

    const target = join(dir, relative);
    files[key] = target;
    if (await exists(target)) continue;

    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, text);
    await rename(temporary, target);
  }

  return {
    ok: true,
    version: found.version,
    dir,
    files: /** @type {Snapshot['files']} */ (files),
    sections: sections(/** @type {string} */ (found.texts.rules)),
  };
}

/**
 * The text of one file of a snapshot.
 *
 * @param {Snapshot} kept
 * @param {keyof typeof FILES} key
 * @returns {Promise<string|null>}
 */
export async function textOf(kept, key) {
  const path = kept.files[key];
  return path ? readFile(path, 'utf8') : null;
}

/**
 * The numbered sections of the rules, as upstream heads them: `## 2. Unit
 * tests (Vitest)`. The sections that follow without a number ("When unsure")
 * are not rules a finding cites.
 *
 * @param {string} rules
 * @returns {Array<{number: number, title: string}>}
 */
export function sections(rules) {
  return [...String(rules ?? '').matchAll(/^## (\d+)\.\s+(.+?)\s*$/gm)].map((match) => ({ number: Number(match[1]), title: match[2] }));
}

/**
 * The procedure's own list of what blocks in practice, as written: the
 * sentence a stage that writes code is held to before anything else.
 *
 * @param {string} procedure
 * @returns {string|null}
 */
export function blockingInPractice(procedure) {
  const match = /truly blocking in practice:\s*(.+)$/im.exec(String(procedure ?? ''));
  return match ? match[1].trim() : null;
}

/**
 * The sections the plugin's own code cites by number — the greppable rules of
 * the `maintainer-rules` preflight check and the areas below — with what each
 * is about. Held against the sections upstream's rules actually have: a
 * renumbered or renamed section makes every `§n` the plugin prints point at
 * the wrong rule, and nothing else would say so.
 */
export const CITED = [
  { number: 1, about: /pr hygiene/i },
  { number: 2, about: /unit tests/i },
  { number: 3, about: /svelte/i },
  { number: 4, about: /typescript/i },
  { number: 5, about: /imports/i },
  { number: 6, about: /main process|inversify/i },
  { number: 7, about: /extension api/i },
  { number: 8, about: /ui\/ux|theming/i },
  { number: 9, about: /dependencies/i },
  { number: 10, about: /naming/i },
  { number: 11, about: /docs|website/i },
  { number: 12, about: /workflows|security/i },
];

/**
 * Where upstream's rules no longer say what the plugin assumes they say.
 *
 * Two facts. A section the plugin cites whose number now heads something else,
 * or is gone. And a rule the greppable check enforces whose wording is no
 * longer in the rules: each such pattern carries a phrase of the rule it
 * stands for, and a phrase that disappeared is a rule upstream changed or
 * dropped — a check enforcing it is now stricter than the reviewer it
 * imitates, or enforcing nothing anyone asked for.
 *
 * @param {{rules: string, anchors?: Array<{label: string, anchor: string}>}} input
 * @returns {{sections: Array<{number: number, found: string|null}>, anchors: string[]}}
 */
export function drift(input) {
  const found = sections(input.rules);
  const moved = CITED.filter((cited) => !cited.about.test(found.find((entry) => entry.number === cited.number)?.title ?? '')).map((cited) => ({
    number: cited.number,
    found: found.find((entry) => entry.number === cited.number)?.title ?? null,
  }));

  const text = String(input.rules ?? '');
  const gone = (input.anchors ?? []).filter((entry) => !text.includes(entry.anchor)).map((entry) => entry.label);

  return { sections: moved, anchors: [...new Set(gone)] };
}

/** A code file, of the kinds podman-desktop's review reads as code. */
const CODE = /\.(?:ts|tsx|js|mjs|cjs|svelte)$/;

/** A unit or component spec. */
const SPEC = /\.(?:spec|test)\.ts$/;

/** A declaration file: types only, no behavior a test could exercise. */
const DECLARATION = /\.d\.ts$/;

/**
 * Which areas of the rules a path lies in. The numbers are the plugin's
 * citations (CITED above); `rulesFor` resolves them against the sections the
 * rules really have.
 *
 * Not a judgment of what a change must answer to: the sections whose area a
 * file sits in, the least a plan names for the task that owns it. Sections 1,
 * 4 and 10 — scope, typing, naming — hold for every change; section 2 for any
 * code with behavior, because every changed behavior ships with its tests.
 */
const AREAS = [
  { number: 1, applies: () => true },
  { number: 2, applies: (path) => CODE.test(path) && !DECLARATION.test(path) },
  { number: 3, applies: (path) => path.endsWith('.svelte') || /^packages\/(?:renderer|ui)\//.test(path) },
  { number: 4, applies: () => true },
  { number: 5, applies: (path) => CODE.test(path) && /^(?:packages|extensions)\//.test(path) },
  { number: 6, applies: (path) => /^packages\/(?:main|preload[^/]*|api)\//.test(path) && !SPEC.test(path) },
  { number: 7, applies: (path) => /^packages\/extension-api\//.test(path) || (/^extensions\//.test(path) && !SPEC.test(path)) },
  { number: 8, applies: (path) => /^packages\/(?:renderer|ui)\//.test(path) && !SPEC.test(path) },
  { number: 9, applies: (path) => /(?:^|\/)package\.json$|(?:^|\/)pnpm-(?:lock|workspace)\.yaml$/.test(path) },
  { number: 10, applies: () => true },
  { number: 11, applies: (path) => /^website\//.test(path) || (/\.mdx?$/.test(path) && !/^\.agents\//.test(path)) },
  { number: 12, applies: (path) => /^\.github\//.test(path) || /^scripts\//.test(path) },
];

/**
 * The sections of upstream's rules whose area the given paths lie in.
 *
 * @param {string[]} files   repository-relative paths
 * @param {Array<{number: number, title: string}>} found   the sections the rules have
 * @returns {Array<{number: number, title: string|null, files: string[]}>}
 */
export function rulesFor(files, found) {
  return AREAS.map((area) => ({
    number: area.number,
    title: found.find((entry) => entry.number === area.number)?.title ?? null,
    files: files.filter((path) => area.applies(path)),
  })).filter((area) => area.files.length > 0);
}
