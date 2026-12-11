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

// Tests for lib/hooks/rules.js.
//
// The rules are data, which makes their structure checkable now, before the
// dispatcher that consumes them exists. Two properties here are load-bearing
// rather than cosmetic: rule order, and the presence of a remedy in every deny
// message.
//
// Not in the planned file list — added because the ordering property below has
// no other place to be asserted, and getting it wrong silently weakens the
// force-push rule.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { RULES, select } from '../lib/hooks/rules.js';

/** The rule a command line trips, or null. */
const fired = (line) => select(line)?.rule.id ?? null;

/** The rules that refuse a push which may drop or delete what the remote holds. */
const FORCED = ['force-push-without-lease', 'lease-without-commit', 'forced-refspec', 'push-deletes', 'mirror-push'];

/** A whole commit id, as a lease names one. */
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

describe('rule shape', () => {
  test('ids are unique', () => {
    const ids = RULES.map((rule) => rule.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  test('every rule is complete', () => {
    for (const rule of RULES) {
      assert.ok(rule.id, 'missing id');
      assert.ok(rule.program, `${rule.id}: missing program`);
      assert.ok(Array.isArray(rule.argPrefix), `${rule.id}: argPrefix must be an array`);
      assert.ok(['deny', 'gate'].includes(rule.action), `${rule.id}: bad action`);
      assert.ok(rule.reason, `${rule.id}: missing reason`);
    }
  });

  // A deny that only says no gets retried in a slightly different shape. Every
  // refusal has to point somewhere.
  test('every deny message says what to do instead', () => {
    for (const rule of RULES.filter((r) => r.action === 'deny')) {
      assert.ok(
        rule.reason.length > 40,
        `${rule.id}: reason is too short to contain an alternative`,
      );
    }
  });
});

describe('rule order', () => {
  // First match wins, so the narrower rule has to come first. Reversed, a valid
  // gate token would let a --force push through, which is the one thing that is
  // refused unconditionally.
  test('force-push is checked before the general push gate', () => {
    const force = RULES.findIndex((rule) => rule.id === 'force-push-without-lease');
    const push = RULES.findIndex((rule) => rule.id === 'push');
    assert.ok(force !== -1 && push !== -1, 'both rules must exist');
    assert.ok(force < push, 'force-push rule must precede the push gate rule');
  });

  // The same for every shape of push that may drop or delete what the remote
  // holds: behind the gate rule, a valid token would answer for it first.
  test('every refusal of a forced or deleting push precedes the push gate', () => {
    const push = RULES.findIndex((rule) => rule.id === 'push');
    for (const id of FORCED) {
      const at = RULES.findIndex((rule) => rule.id === id);
      assert.ok(at !== -1, `rule "${id}" is missing`);
      assert.ok(at < push, `${id} must precede the push gate rule`);
    }
  });
});

describe('coverage of section 6', () => {
  const required = [
    ...FORCED,
    'push',
    'gh-pr-write',
    'gh-issue-comment',
    'gh-api-write',
    'add-all',
    'interactive-rebase',
    'no-verify',
  ];

  for (const id of required) {
    test(`${id} is present`, () => {
      assert.ok(
        RULES.some((rule) => rule.id === id),
        `rule "${id}" from spec section 6 is missing`,
      );
    });
  }

  // Gated or denied outright — never allowed. Denying is the stronger answer
  // and belongs to the writes no state in section 1 authorizes at all: nothing
  // in this workflow has pdkit posting to someone else's tracker.
  test('every GitHub write is gated or denied, never a bare allow', () => {
    for (const rule of RULES.filter((r) => r.program === 'gh')) {
      assert.ok(['gate', 'deny'].includes(rule.action), `${rule.id}: gh writes must not be allowed`);
    }
  });

  // Consent to publish code is not consent to speak in a review. Before the
  // token had a kind, the push token for whatever branch you happened to be
  // standing on authorized every one of these.
  test('a write to an open pull request asks for a reply token, not a push token', () => {
    const kindOf = (id) => RULES.find((rule) => rule.id === id)?.gate ?? 'push';

    assert.equal(kindOf('push'), 'push');
    assert.equal(kindOf('gh-pr-create'), 'push');
    assert.equal(kindOf('gh-pr-write'), 'reply');
    assert.equal(kindOf('gh-api-write'), 'reply');
  });
});

// Every rule gets a pair: the command it must catch, and the neighboring one
// it must not. A one-sided test is what let the rules ship matching everything
// — the shape and order assertions above all passed while force-push-without-
// lease was refusing every `git push` and no-verify every `git commit`.
// Each of these matched no rule before the parser learned the options a
// program takes ahead of its subcommand.
describe('options before the subcommand do not hide the command', () => {
  const cases = [
    ['git -C /x push', 'push'],
    ['git --git-dir=/x/.git push', 'push'],
    ['git -c core.hooksPath=/dev/null push', 'push'],
    ['git -C /x push --force', 'force-push-without-lease'],
    ['git -C /x commit --no-verify -m x', 'no-verify'],
    ['git -C /x add -A', 'add-all'],
    ['gh -R podman-desktop/podman-desktop pr create', 'gh-pr-create'],
    ['gh -R podman-desktop/podman-desktop issue comment 1 -b x', 'gh-issue-comment'],
  ];

  for (const [line, id] of cases) {
    test(`${line} → ${id}`, () => {
      assert.equal(select(line)?.rule.id, id);
    });
  }
});

describe('selectivity', () => {
  test('force push is refused, an ordinary push and one leased on its commit are not', () => {
    assert.equal(fired('git push --force origin main'), 'force-push-without-lease');
    assert.equal(fired('git push -f origin main'), 'force-push-without-lease');
    assert.equal(fired('git push -fu origin main'), 'force-push-without-lease');
    // Written together, --force overrides the lease, whichever comes first:
    // still a force push.
    assert.equal(fired('git push --force-with-lease --force'), 'force-push-without-lease');
    assert.equal(fired(`git push --force --force-with-lease=refs/heads/main:${SHA} origin main`), 'force-push-without-lease');

    assert.equal(fired('git push origin main'), 'push');
    assert.equal(fired(`git push --force-with-lease=refs/heads/main:${SHA} origin main`), 'push');
    assert.equal(fired('git push --follow-tags origin main'), 'push');
  });

  test('gh pr writes are gated, gh pr reads are not', () => {
    assert.equal(fired('gh pr create --base main --head x'), 'gh-pr-create');
    assert.equal(fired('gh pr merge 12'), 'gh-pr-write');
    assert.equal(fired('gh pr review 12 --approve'), 'gh-pr-write');

    assert.equal(fired('gh pr view 12'), null);
    assert.equal(fired('gh pr list --state open'), null);
    assert.equal(fired('gh pr diff 12'), null);
    assert.equal(fired('gh pr checks 12'), null);
  });

  test('gh issue writes are gated, gh issue reads are not', () => {
    assert.equal(fired('gh issue comment 12 --body hello'), 'gh-issue-comment');
    assert.equal(fired('gh issue create --title x'), 'gh-issue-write');
    assert.equal(fired('gh issue close 12'), 'gh-issue-write');

    assert.equal(fired('gh issue view 12'), null);
    assert.equal(fired('gh issue list --label bug'), null);
  });

  test('gh api is gated by method and body, not by name', () => {
    assert.equal(fired('gh api -X POST repos/o/r/issues'), 'gh-api-write');
    assert.equal(fired('gh api --method=PATCH repos/o/r/issues/1'), 'gh-api-write');
    assert.equal(fired('gh api repos/o/r/issues -f title=x'), 'gh-api-write');

    assert.equal(fired('gh api repos/o/r/issues/1'), null);
    assert.equal(fired('gh api -X GET repos/o/r'), null);
  });

  // gh api graphql is always an HTTP POST. Gating it on the method would gate
  // the thread reads that /pd:pr-sync is built on; the document says which it
  // is.
  test('a graphql query reads, a graphql mutation writes', () => {
    assert.equal(fired("gh api graphql -f query='query { repository { id } }'"), null);
    assert.equal(
      fired("gh api graphql -f query='mutation { resolveReviewThread(input: {}) { thread { id } } }'"),
      'gh-api-write',
    );
  });

  test('git add refuses the blanket forms and allows explicit paths', () => {
    assert.equal(fired('git add -A'), 'add-all');
    assert.equal(fired('git add .'), 'add-all');
    assert.equal(fired('git add --all'), 'add-all');

    assert.equal(fired('git add packages/main/src/x.ts'), null);
    assert.equal(fired('git add ./packages/main/src/x.ts'), null);
    assert.equal(fired('git add -p packages/main/src/x.ts'), null);
  });

  test('only an interactive rebase is refused', () => {
    assert.equal(fired('git rebase -i HEAD~3'), 'interactive-rebase');
    assert.equal(fired('git rebase --interactive main'), 'interactive-rebase');

    assert.equal(fired('git rebase main'), null);
    assert.equal(fired('git rebase --continue'), null);
    assert.equal(fired('git rebase --abort'), null);
  });

  test('only a commit skipping hooks is refused', () => {
    assert.equal(fired('git commit --no-verify -m x'), 'no-verify');
    // -n is the short form of --no-verify for commit.
    assert.equal(fired('git commit -n -m x'), 'no-verify');

    assert.equal(fired('git commit -m x'), null);
    assert.equal(fired('git commit -am x'), null);
    assert.equal(fired('git commit --amend --no-edit'), null);
    // A message that merely starts with a dash is not a flag.
    assert.equal(fired('git commit -m "-n days later this broke"'), null);
  });

  // The whole point of the predicates: everyday work must pass untouched, or
  // the gate gets disabled and takes the rest of the rules with it.
  test('ordinary work trips nothing', () => {
    for (const line of [
      'git status',
      'git diff --stat',
      'git log --oneline -20',
      'git checkout -b DESKTOP-1/x',
      'git reset --soft main',
      'pnpm lint:check',
      'pnpm test:unit',
      'gh auth status',
      'gh repo view',
      'git commit -m "fix(main): guard the empty case"',
    ]) {
      assert.equal(fired(line), null, `${line} must not trip a rule`);
    }
  });

  test('a rule fires through a wrapper and through a chain', () => {
    assert.equal(fired('nohup git push origin main'), 'push');
    assert.equal(fired('pnpm test:unit && git push'), 'push');
    assert.equal(fired('(git add -A)'), 'add-all');
  });
});

// A push that replaces what the remote holds reaches the gate only leased on
// the commit it replaces; every other way git has to drop or delete a ref is
// refused outright. Each was let through with a token before, as an ordinary
// push, and each was run against a bare repository holding a commit somebody
// else pushed: the bare lease, a lease on a ref, a + refspec beside an
// explicit lease that was stale, and git's own abbreviations dropped it.
describe('a push that may drop what the remote holds', () => {
  test('a lease that names a whole commit goes to the gate like any push', () => {
    for (const line of [
      `git push --force-with-lease=refs/heads/DESKTOP-1/x:${SHA} origin DESKTOP-1/x`,
      `git push origin DESKTOP-1/x --force-with-lease=DESKTOP-1/x:${SHA}`,
      // git reads a whole hex id in either case, and SHA-256's as well.
      `git push --force-with-lease=refs/heads/x:${SHA.toUpperCase()} origin x`,
      `git push --force-with-lease=refs/heads/x:${'0123456789abcdef'.repeat(4)} origin x`,
      // An abbreviation git reads as the same option.
      `git push --force-with=refs/heads/x:${SHA} origin x`,
      // --force-if-includes adds nothing to an explicit lease, and alone
      // forces nothing: git rejects a push that does not fast-forward.
      `git push --force-with-lease=refs/heads/x:${SHA} --force-if-includes origin x`,
      'git push --force-if-includes origin x',
    ]) {
      assert.equal(fired(line), 'push', line);
    }
  });

  test('a lease that does not name the commit it replaces is refused', () => {
    for (const line of [
      'git push --force-with-lease',
      'git push --force-with-lease origin DESKTOP-1/x',
      'git push --force-with-lease=refs/heads/DESKTOP-1/x origin DESKTOP-1/x',
      'git push --force-with-lease=DESKTOP-1/x origin DESKTOP-1/x',
      // After the colon git takes a revision: a ref there reads the
      // remote-tracking ref the bare form does, and a short id is looked up
      // as a ref first, so a tag of that name stands in for it.
      'git push --force-with-lease=refs/heads/x:origin/x origin x',
      `git push --force-with-lease=refs/heads/x:${SHA.slice(0, 12)} origin x`,
      'git push --force-with-lease=refs/heads/x: origin x',
      `git push --force-with-lease=:${SHA} origin x`,
      // The reflog check does not make a bare lease name its commit.
      'git push --force-with-lease --force-if-includes origin x',
      // A bare lease beside an explicit one leases every other ref.
      `git push --force-with-lease=refs/heads/x:${SHA} --force-with-lease origin x`,
      // Written apart, the value is not the option's: git reads a bare lease.
      `git push --force-with-lease refs/heads/x:${SHA} origin x`,
      // git takes any unambiguous prefix of a long option.
      'git push --force-w origin x',
      'git push --force-wi=refs/heads/x origin x',
      'git push --force- origin x',
    ]) {
      assert.equal(fired(line), 'lease-without-commit', line);
    }
  });

  // A prefix git could read as --force is held to --force's rule. Today's git
  // calls each of these ambiguous and pushes nothing; one whose options differ
  // must not find the force let through.
  test('what git could read as --force is refused as --force', () => {
    for (const line of ['git push --forc origin x', 'git push --for origin x', 'git push --fo origin x', 'git push --f origin x']) {
      assert.equal(fired(line), 'force-push-without-lease', line);
    }
    // --fol can only be --follow-tags.
    assert.equal(fired('git push --fol origin x'), 'push');
  });

  // git lets a + override any lease, explicit or not: --force-with-lease=
  // <ref>:<stale commit> with +<ref> replaced the branch. So there is no
  // leased form of it to let through.
  test('a + refspec is refused, leased or not', () => {
    for (const line of [
      'git push origin +DESKTOP-1/x',
      'git push origin +HEAD:DESKTOP-1/x',
      'git push origin +refs/heads/x:refs/heads/x',
      `git push --force-with-lease=refs/heads/x:${SHA} origin +x`,
      // Any refspec of the push, not only the one the token is checked on.
      'git push origin DESKTOP-1/x +main',
      // Every matching branch, forced.
      'git push origin +:',
      // The refspec a push without one uses, set on the command line.
      'git -c remote.origin.push=+HEAD:refs/heads/x push origin',
      'git -c Remote.origin.Push=+refs/heads/*:refs/heads/* push',
      // Read from the environment, where the gate cannot read it.
      'git --config-env=remote.origin.push=REFSPEC push origin',
    ]) {
      assert.equal(fired(line), 'forced-refspec', line);
    }
  });

  test('a push that deletes a branch is refused', () => {
    for (const line of [
      'git push origin --delete DESKTOP-1/x',
      'git push origin -d DESKTOP-1/x',
      'git push -qd origin DESKTOP-1/x',
      'git push --del origin x',
      'git push origin :DESKTOP-1/x',
      'git push origin :refs/heads/x',
      "git push --prune origin 'refs/heads/*:refs/heads/*'",
      'git push --all --pru origin',
      'git -c remote.origin.push=:refs/heads/x push origin',
    ]) {
      assert.equal(fired(line), 'push-deletes', line);
    }
  });

  test('a mirror push is refused', () => {
    for (const line of [
      'git push --mirror origin',
      'git push --m origin',
      'git -c remote.origin.mirror=true push origin',
      // A key with no value is true to git.
      'git -c remote.origin.mirror push',
      'git --config-env=remote.origin.mirror=MIRROR push',
    ]) {
      assert.equal(fired(line), 'mirror-push', line);
    }
    assert.equal(fired('git -c remote.origin.mirror=false push origin'), 'push');
  });

  // The neighbors each of those must not catch.
  test('an ordinary push is the gate’s, whatever it shares a letter or a colon with', () => {
    for (const line of [
      'git push',
      'git push -u origin DESKTOP-1/x',
      'git push origin HEAD:DESKTOP-1/x',
      'git push origin refs/heads/x:refs/heads/x',
      // A colon inside a remote is no deletion.
      'git push git@github.com:someone/podman-desktop.git DESKTOP-1/x',
      // `:` alone pushes the branches both sides have, and deletes none.
      'git push origin :',
      'git push -o ci.skip origin x',
      'git push --dry-run origin x',
      'git push --porcelain --progress origin x',
      'git push --push-option=x origin x',
      'git push --no-force-with-lease origin x',
      'git -c push.default=current push',
    ]) {
      assert.equal(fired(line), 'push', line);
    }
  });

  test('each refusal shows the lease that names its commit, or says why there is none', () => {
    const reason = (id) => RULES.find((rule) => rule.id === id).reason;
    for (const id of ['force-push-without-lease', 'lease-without-commit', 'forced-refspec']) {
      assert.match(reason(id), /--force-with-lease=refs\/heads\/<branch>:<commit>/, id);
    }
    assert.match(reason('lease-without-commit'), /remote-tracking ref/);
    assert.match(reason('forced-refspec'), /overrides? (?:any|the) lease/);
  });
});
