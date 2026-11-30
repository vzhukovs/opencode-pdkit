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

// Tests for lib/review-skill.js and `pdkit rules`: upstream's review skill,
// read from upstream's base branch and kept outside the repository.
//
// The skill is read where upstream keeps it, never from a copy the plugin
// ships, so every case here builds a repository whose `upstream/main` carries
// the skill's files as test/fixtures keeps them, or carries none. The rules in
// the fixture are upstream's as they were merged: the drift check against
// them is the check that the plugin's `§n` and grep anchors still name what
// upstream wrote.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { ANCHORS } from '../lib/preflight/checks/maintainer-rules.js';
import * as reviewSkill from '../lib/review-skill.js';
import { cleanup, commitAll, git, initRepo, seedReviewSkill, writeFiles } from './helpers/repo-fixture.js';

const exec = promisify(execFile);
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'pdkit');
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'review-podman-desktop');

let repo;
let home;
let upstream;

before(async () => {
  repo = await initRepo('pdkit-review-skill-');
  await writeFiles(repo, { 'README.md': 'x\n' });
  await commitAll(repo, 'chore: start');
  upstream = await seedReviewSkill(repo);
  home = await mkdtemp(join(tmpdir(), 'pdkit-review-skill-home-'));
});

after(async () => {
  await cleanup(home, repo);
});

/** @returns {Promise<{code: number, stdout: string, stderr: string}>} */
async function pdkit(...args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, PDKIT_HOME: home }, encoding: 'utf8' });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

describe('where the skill is read', () => {
  test("at the upstream remote's base branch, as the config names them", () => {
    assert.equal(reviewSkill.baseRef(), 'upstream/main');
    assert.equal(reviewSkill.baseRef({ repo: { upstream_remote: 'origin', base_branch: 'trunk' } }), 'origin/trunk');
  });

  test('locate names the tree, and the commit that changed it last', async () => {
    const found = await reviewSkill.locate({ repoRoot: repo });
    assert.equal(found.ok, true, found.problem);
    assert.equal(found.ref, 'upstream/main');
    assert.equal(found.tree, (await git(['rev-parse', `upstream/main:${reviewSkill.SKILL_DIR}`], repo)).trim());
    assert.equal(found.commit, upstream);
    assert.match(found.at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(
      reviewSkill.versionText(found),
      `review-podman-desktop at upstream/main, changed last in ${upstream.slice(0, 12)} (${found.at.slice(0, 10)}), tree ${found.tree.slice(0, 12)}`,
    );
  });

  test('a ref that does not resolve: refused, with the fetch that gets it', async () => {
    const found = await reviewSkill.locate({ repoRoot: repo, ref: 'upstream/nope' });
    assert.equal(found.ok, false);
    assert.match(found.problem, /^upstream\/nope does not resolve in .*, so upstream's review skill cannot be read: run `git fetch upstream`$/);
  });

  test('a ref without the skill: refused rather than read from anywhere else', async () => {
    const found = await reviewSkill.locate({ repoRoot: repo, ref: 'main' });
    assert.equal(found.ok, false);
    assert.match(found.problem, /^main has no \.agents\/skills\/review-podman-desktop, so there are no rules to review against\. /);
  });

  test('a skill missing a file a review needs is refused; the interactive format may be missing', async () => {
    const side = await mkdtemp(join(tmpdir(), 'pdkit-review-skill-side-'));
    try {
      await git(['worktree', 'add', '--detach', join(side, 'tree'), 'upstream/main'], repo);
      const tree = join(side, 'tree');
      await git(['rm', '-q', `${reviewSkill.SKILL_DIR}/references/output-interactive.md`], tree);
      const lean = await commitAll(tree, 'chore(agents): no interactive format');
      const read = await reviewSkill.read({ repoRoot: repo, ref: lean });
      assert.equal(read.ok, true, read.problem);
      assert.equal(read.texts.interactive, null);
      assert.equal(read.texts.rules, await readFile(join(FIXTURE, 'references', 'rules.md'), 'utf8'));

      await git(['rm', '-q', `${reviewSkill.SKILL_DIR}/references/procedure.md`], tree);
      const broken = await commitAll(tree, 'chore(agents): no procedure');
      const refused = await reviewSkill.read({ repoRoot: repo, ref: broken });
      assert.equal(refused.ok, false);
      assert.equal(refused.problem, `${broken}:.agents/skills/review-podman-desktop has no references/procedure.md, which a review cannot run without`);
    } finally {
      await git(['worktree', 'remove', '--force', join(side, 'tree')], repo).catch(() => {});
      await cleanup(side);
    }
  });
});

describe('the snapshot', () => {
  test('keeps every file under $PDKIT_HOME/review-skill/<tree>, as upstream wrote it, and the sections of the rules', async () => {
    const kept = await reviewSkill.snapshot({ repoRoot: repo, home });
    assert.equal(kept.ok, true, kept.problem);
    assert.equal(kept.dir, join(home, 'review-skill', kept.version.tree.slice(0, 12)));
    for (const [key, relative] of Object.entries(reviewSkill.FILES)) {
      assert.equal(kept.files[key], join(kept.dir, relative), key);
      assert.equal(await readFile(kept.files[key], 'utf8'), await readFile(join(FIXTURE, relative), 'utf8'), key);
    }
    assert.equal(await reviewSkill.textOf(kept, 'skill'), await readFile(join(FIXTURE, 'SKILL.md'), 'utf8'));
    assert.deepEqual(
      kept.sections.map((entry) => entry.number),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    );
  });

  test('a tree already kept is not written again', async () => {
    const first = await reviewSkill.snapshot({ repoRoot: repo, home });
    const before = (await stat(first.files.rules)).mtimeMs;
    const again = await reviewSkill.snapshot({ repoRoot: repo, home });
    assert.equal(again.dir, first.dir);
    assert.equal((await stat(again.files.rules)).mtimeMs, before);
  });
});

describe('the rules, as the plugin cites them', () => {
  let rules;
  before(async () => {
    rules = await readFile(join(FIXTURE, 'references', 'rules.md'), 'utf8');
  });

  test('the numbered sections, and not the ones after them', () => {
    const found = reviewSkill.sections(rules);
    assert.equal(found.length, 12);
    assert.deepEqual(found[0], { number: 1, title: 'PR hygiene (most frequent feedback by far)' });
    assert.deepEqual(found[5], { number: 6, title: 'Main process, DI (Inversify) and IPC' });
    assert.equal(found.some((entry) => /unsure/i.test(entry.title)), false);
  });

  // The check that holds the plugin to upstream: every section it cites heads
  // what it cites it for, and every phrase a grep pattern stands for is still
  // in the rules. A failure here after the fixture is refreshed is upstream
  // having changed a rule the plugin enforces.
  test("upstream's rules say what the plugin cites them for, and every rule the grep enforces is still written", () => {
    assert.deepEqual(reviewSkill.drift({ rules, anchors: ANCHORS }), { sections: [], anchors: [] });
  });

  test('a section renumbered or gone, and a rule reworded, are named', () => {
    const moved = rules.replace('## 6. Main process, DI (Inversify) and IPC', '## 6. Packaging').replace(/^## 12\..*$/m, '').replace('No `vi.spyOn`', 'Avoid spies');
    const found = reviewSkill.drift({ rules: moved, anchors: ANCHORS });
    assert.deepEqual(found.sections, [
      { number: 6, found: 'Packaging' },
      { number: 12, found: null },
    ]);
    assert.deepEqual(found.anchors, ['vi.spyOn']);
  });

  test("the procedure's own list of what blocks in practice", async () => {
    const procedure = await readFile(join(FIXTURE, 'references', 'procedure.md'), 'utf8');
    assert.match(reviewSkill.blockingInPractice(procedure), /^unrelated changes mixed in, red CI, missing tests for new behaviour, /);
    assert.equal(reviewSkill.blockingInPractice('no such sentence'), null);
  });

  test('the sections whose area each file lies in', () => {
    const found = reviewSkill.sections(rules);
    const numbers = (files) => reviewSkill.rulesFor(files, found).map((area) => area.number);

    assert.deepEqual(numbers(['packages/main/src/plugin/thing.ts']), [1, 2, 4, 5, 6, 10]);
    assert.deepEqual(numbers(['packages/main/src/plugin/thing.spec.ts']), [1, 2, 4, 5, 10]);
    assert.deepEqual(numbers(['packages/renderer/src/lib/Card.svelte']), [1, 2, 3, 4, 5, 8, 10]);
    assert.deepEqual(numbers(['packages/extension-api/src/extension-api.d.ts']), [1, 4, 5, 7, 10], 'a declaration has no behavior to test');
    assert.deepEqual(numbers(['package.json', 'pnpm-lock.yaml']), [1, 4, 9, 10]);
    assert.deepEqual(numbers(['website/blog/post.md']), [1, 4, 10, 11]);
    assert.deepEqual(numbers(['.github/workflows/ci.yaml']), [1, 4, 10, 12]);

    const mixed = reviewSkill.rulesFor(['packages/main/src/a.ts', 'packages/renderer/src/B.svelte'], found);
    assert.deepEqual(mixed.find((area) => area.number === 6), { number: 6, title: 'Main process, DI (Inversify) and IPC', files: ['packages/main/src/a.ts'] });
    assert.equal(mixed.find((area) => area.number === 1).files.length, 2);
  });

  test('a section the rules do not have is listed with no title', () => {
    assert.deepEqual(reviewSkill.rulesFor(['scripts/x.sh'], [{ number: 1, title: 'PR hygiene' }]).map((area) => [area.number, area.title]), [
      [1, 'PR hygiene'],
      [4, null],
      [10, null],
      [12, null],
    ]);
  });
});

describe('pdkit rules', () => {
  test('path: the version, each file kept, the sections and what blocks in practice', async () => {
    const result = await pdkit('rules', 'path');
    assert.equal(result.code, 0, result.stderr);
    const lines = result.stdout.split('\n');
    assert.match(lines[0], /^review-podman-desktop at upstream\/main, changed last in [0-9a-f]{12} \(\d{4}-\d{2}-\d{2}\), tree [0-9a-f]{12}$/);
    assert.match(result.stdout, new RegExp(`^ {2}rules +${join(home, 'review-skill').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*references[\\\\/]rules\\.md$`, 'm'));
    assert.match(result.stdout, /^sections: §1 PR hygiene \(most frequent feedback by far\) · §2 Unit tests \(Vitest\) · /m);
    assert.match(result.stdout, /^blocking in practice: unrelated changes mixed in, /m);

    const json = JSON.parse((await pdkit('rules', 'path', '--json')).stdout);
    assert.equal(json.version.ref, 'upstream/main');
    assert.equal(json.sections.length, 12);
    assert.equal(json.files.comment, join(json.dir, 'references', 'output-comment.md'));
  });

  test('for: the sections, and which of the files each holds for', async () => {
    const result = await pdkit('rules', 'for', 'packages/main/src/a.ts', 'packages/renderer/src/B.svelte');
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /: the sections whose area these files lie in$/m);
    assert.match(result.stdout, /^ {2}§1 {2}PR hygiene \(most frequent feedback by far\) — every file$/m);
    assert.match(result.stdout, /^ {2}§6 {2}Main process, DI \(Inversify\) and IPC — packages\/main\/src\/a\.ts$/m);
    assert.match(result.stdout, /^ {2}§3 {2}Svelte 5 \/ renderer — packages\/renderer\/src\/B\.svelte$/m);

    const none = await pdkit('rules', 'for');
    assert.equal(none.code, 1);
    assert.match(none.stderr, /pdkit rules for: name the files, repository-relative/);
  });

  test('check: says when nothing drifted, and exits zero', async () => {
    const result = await pdkit('rules', 'check');
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /the sections the plugin cites are where it expects them, and every rule the grep enforces is still written/);

    const json = JSON.parse((await pdkit('rules', 'check', '--json')).stdout);
    assert.deepEqual([json.sections, json.anchors], [[], []]);
  });

  test('a ref without the skill is refused, with the fetch that gets it', async () => {
    const result = await pdkit('rules', 'path', '--ref', 'main');
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^pdkit rules path: main has no \.agents\/skills\/review-podman-desktop/);
    assert.match(result.stderr, /run `git fetch upstream`/);
  });
});
