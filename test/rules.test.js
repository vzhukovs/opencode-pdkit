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

import { parse } from '../lib/hooks/command-parse.js';
import { RULES, judge, select, selectAll } from '../lib/hooks/rules.js';

/** The rule a command line trips, or null. */
const fired = (line) => select(line)?.rule.id ?? null;

/** The rule a command read with what resolve.js adds to it trips, or null. */
const firedOn = (line, added) => judge([{ ...parse(line)[0], ...added }])[0]?.rule.id ?? null;

/** The rules that refuse a push which may drop or delete what the remote holds, or send what no token covers. */
const FORCED = ['force-push-without-lease', 'lease-without-commit', 'forced-refspec', 'push-deletes', 'mirror-push', 'push-tags'];

/** The rules that refuse a push whose configuration, alias or arguments the gate could not read whole, or that git runs. */
const UNREAD = ['push-filled', 'config-unread', 'shell-alias-push', 'git-runs-push', 'hooks-path'];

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
    for (const id of [...FORCED, ...UNREAD]) {
      const at = RULES.findIndex((rule) => rule.id === id);
      assert.ok(at !== -1, `rule "${id}" is missing`);
      assert.ok(at < push, `${id} must precede the push gate rule`);
    }
  });
});

describe('coverage of section 6', () => {
  const required = [
    ...FORCED,
    ...UNREAD,
    'push-plumbing',
    'command-unread',
    'gh-write-filled',
    'gh-repo-sync',
    'gh-pr-branch',
    'gh-repo-delete',
    'gh-release-write',
    'gh-copilot',
    'gh-newer-command',
    'shell-alias-gh-write',
    'git-runs-gh-write',
    'config-write',
    'clone-config-write',
    'remote-add-mirror',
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
    ['git -c core.quotePath=off push', 'push'],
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
  });

  test('gh pr writes are gated, gh pr reads are not', () => {
    assert.equal(fired('gh pr create --base main --head x'), 'gh-pr-create');
    assert.equal(fired('gh pr edit 12 --add-label x'), 'gh-pr-write');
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

  // The word in front was read as the program, and the push behind it as its
  // arguments: no rule matched.
  test('a rule fires behind an assignment whose value is quoted', () => {
    assert.equal(fired('FOO="a b" git push'), 'push');
    assert.equal(fired("GIT_TRACE='1' git push --force origin main"), 'force-push-without-lease');
    assert.equal(fired('MESSAGE="x y" git commit --no-verify -m x'), 'no-verify');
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
    // --fol can only be --follow-tags: refused for the tags it sends, not as --force.
    assert.equal(fired('git push --fol origin x'), 'push-tags');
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

// What lib/hooks/resolve.js adds to a command before the rules see it: the
// alias it came from, the configuration a push is sent with, and what could
// not be read. The rules are the same; these are the readings they stand on.
describe('a command read with its aliases and its configuration', () => {
  const ALIAS = (alias, value, more = {}) => ({ via: [{ alias, value, shell: value.startsWith('!'), readsArguments: false, ...more }] });
  const PUSH = (settings, more = {}) => ({ push: { branch: 'DESKTOP-1/x', settings, targets: ['DESKTOP-1/x'], every: null, followTags: false, legacy: [], ...more } });

  // An alias's expansion is a command like any other: a plain push is the
  // gate's, a forced one is refused, an everyday one is nobody's.
  test('an alias is judged by what it expands to', () => {
    assert.equal(firedOn('git push origin DESKTOP-1/x', ALIAS('p', 'push')), 'push');
    assert.equal(firedOn('git push --force origin DESKTOP-1/x', ALIAS('pf', 'push --force')), 'force-push-without-lease');
    assert.equal(firedOn('git status', ALIAS('st', 'status')), null);
  });

  // In a body that reads its arguments every one stands at every reference,
  // which is wide enough for a refusal and too wide for a token: which branch
  // or pull request the write lands on is the shell's to say.
  test('a ! alias that reads its arguments: a write a token would answer is refused', () => {
    const reads = (value) => ALIAS('ship', value, { shell: true, readsArguments: true });
    assert.equal(firedOn('git push origin x', reads('!f() { git push origin "$1"; }; f')), 'shell-alias-push');
    assert.equal(firedOn('gh pr create --head x', reads('!gh pr create --head "$1"')), 'shell-alias-gh-write');
    assert.equal(firedOn('gh pr comment 12 --body x', reads('!gh pr comment "$@"')), 'shell-alias-gh-write');
    assert.equal(firedOn('gh pr view 12', reads('!gh pr view "$@"')), null);
    // A refusal stands as it is, and a command no rule is about is left alone.
    assert.equal(firedOn('git push --force origin x', reads('!git push "$@"')), 'force-push-without-lease');
    assert.equal(firedOn('git log --oneline', reads('!git log "$@"')), null);
    // One that does not read them is exact, and goes to the gate.
    assert.equal(firedOn('git push origin x', ALIAS('ship', '!git push', { shell: true })), 'push');
  });

  test('what could not be read refuses a command that needed it', () => {
    assert.equal(firedOn('git p origin x', { unread: 'the git configuration could not be read' }), 'config-unread');
    assert.equal(firedOn('git push origin x', { unread: 'the git configuration could not be read' }), 'config-unread');
    // A forced push is refused as one, whatever else could not be read.
    assert.equal(firedOn('git push --force origin x', { unread: 'x' }), 'force-push-without-lease');
  });

  // Set earlier with git config, each of these turned a plain push answered
  // by a token into one that replaces, deletes or mirrors.
  test('a push the configuration forces, deletes with or mirrors is refused', () => {
    assert.equal(firedOn('git push', PUSH([{ remote: 'origin', key: 'push', value: '+HEAD:refs/heads/x' }])), 'forced-refspec');
    assert.equal(firedOn('git push', PUSH([{ remote: 'origin', key: 'push', value: ':refs/heads/x' }])), 'push-deletes');
    assert.equal(firedOn('git push', PUSH([{ remote: 'origin', key: 'mirror', value: 'true' }])), 'mirror-push');
    assert.equal(firedOn('git push', PUSH([{ remote: 'origin', key: 'mirror', value: null }])), 'mirror-push');
  });

  test('a push with ordinary configuration is the gate’s', () => {
    assert.equal(firedOn('git push', PUSH([])), 'push');
    assert.equal(firedOn('git push', PUSH([{ remote: 'origin', key: 'push', value: 'HEAD:refs/heads/x' }, { remote: 'origin', key: 'mirror', value: 'false' }])), 'push');
  });

  // push.followTags sends tags with the branch, with nothing on the line.
  test('a push the configuration sends tags with, unless the line says not to', () => {
    assert.equal(firedOn('git push origin x', PUSH([], { followTags: true })), 'push-tags');
    assert.equal(firedOn('git push --no-follow-tags origin x', PUSH([], { followTags: true })), 'push');
    assert.equal(firedOn('git push --follow-tags --no-follow-tags origin x', PUSH([])), 'push');
  });

  test('each refusal says which setting it read, and where to change it', () => {
    const detail = (line, added) => {
      const [hit] = judge([{ ...parse(line)[0], ...added }]);
      return hit.rule.detail?.(hit.command) ?? '';
    };
    assert.match(detail('git push', PUSH([{ remote: 'origin', key: 'push', value: '+HEAD:refs/heads/x' }])), /remote\.origin\.push is \+HEAD:refs\/heads\/x/);
    assert.match(detail('git push', PUSH([{ remote: 'fork', key: 'mirror', value: 'true' }])), /remote\.fork\.mirror is true/);
    assert.match(detail('git p', { unread: 'the git configuration could not be read: bad config line 1' }), /bad config line 1/);
    // What -c sets comes back from the read as configuration too; the line is
    // what forces it, and no git config --unset-all removes it.
    assert.equal(detail('git -c remote.origin.push=+x push', PUSH([{ remote: 'origin', key: 'push', value: '+x' }])), '');
    assert.equal(detail('git -c remote.origin.mirror push', PUSH([{ remote: 'origin', key: 'mirror', value: null }])), '');
  });
});

// The gate reads the configuration when a command runs, wherever it was
// written. It also refuses to write a setting that would turn a later
// command into one it refuses or holds to a token: the configuration
// outlives the session, and a person's own `git push` in their terminal,
// where no gate stands, would push as the setting says.
describe('git config writes what would turn a later command into another', () => {
  test('an alias that runs a command the gate refuses or holds to a token', () => {
    for (const line of [
      'git config alias.p push',
      "git config --global alias.pf 'push --force'",
      "git config alias.x '!git push origin HEAD'",
      "git config alias.y '!f() { git push \"$@\"; }; f'",
      'git config set alias.p push',
      "git config -f .git/config alias.ci 'commit --no-verify'",
      "git config --add alias.pr '!gh pr create --fill'",
      "git config alias.aa 'add -A'",
    ]) {
      assert.equal(fired(line), 'config-write', line);
    }
  });

  test('a forced or deleting remote.<r>.push, and remote.<r>.mirror set true', () => {
    for (const line of [
      'git config remote.origin.push +HEAD:refs/heads/x',
      'git config --add remote.origin.push +refs/heads/*:refs/heads/*',
      'git config remote.origin.push :refs/heads/x',
      'git config remote.origin.mirror true',
      'git config --bool Remote.fork.Mirror yes',
      'git config --local remote.my.fork.mirror 1',
    ]) {
      assert.equal(fired(line), 'config-write', line);
    }
  });

  // git clone writes what -c and --config give it into the new repository's
  // configuration, where it stays as git config would leave it.
  test('git clone writing such a setting into the repository it makes', () => {
    for (const line of [
      'git clone -c alias.p=push https://example.com/x.git',
      'git clone --config remote.origin.mirror=true https://example.com/x.git',
      "git clone --config='remote.origin.push=+refs/heads/*:refs/heads/*' https://example.com/x.git y",
    ]) {
      assert.equal(fired(line), 'clone-config-write', line);
    }
    assert.equal(fired('git clone -c core.autocrlf=false https://example.com/x.git'), null);
    assert.equal(fired('git clone --depth 1 https://example.com/x.git'), null);
  });

  test('git remote add --mirror, which sets remote.<r>.mirror', () => {
    assert.equal(fired('git remote add --mirror=push backup https://example.com/x.git'), 'remote-add-mirror');
    assert.equal(fired('git remote add --mirror backup https://example.com/x.git'), 'remote-add-mirror');
    // --mirror=fetch sets a fetch refspec, and no mirror for a push.
    assert.equal(fired('git remote add --mirror=fetch backup https://example.com/x.git'), null);
    assert.equal(fired('git remote add origin https://example.com/x.git'), null);
  });

  // A command git runs from a setting outlives the session as an alias does,
  // and runs where no gate stands, or where the gate does not read the
  // configuration: a builtin reads none.
  test('a setting git runs as a command, when that command is one the gate refuses or holds to a token', () => {
    for (const line of [
      "git config core.pager 'git push origin main'",
      "git config --global core.editor 'git push --force origin main'",
      "git config core.sshCommand 'git push origin main; ssh'",
      "git config credential.helper '!git push origin main'",
      "git config 'credential.https://github.com.helper' '!git push origin main'",
      "git config diff.external 'gh pr comment 1 --body x'",
      "git config core.fsmonitor 'git add -A'",
      "git config sequence.editor 'git push origin main'",
      "git config remote.origin.receivepack 'git push origin main; git-receive-pack'",
      "git config remote.x.url 'ext::sh -c git% push% origin% main'",
      'git config set core.pager "git push origin main"',
      'git config core.pager "$P"',
    ]) {
      assert.equal(fired(line), 'config-write', line);
    }
  });

  // The hooks git runs, and a file of settings: neither is a command line the
  // gate could judge when it is written, and both change what later commands
  // run.
  test('core.hooksPath and an include, whatever the value', () => {
    for (const line of [
      'git config core.hooksPath /dev/null',
      'git config core.hooksPath .husky/_',
      'git config include.path /tmp/x.gitconfig',
      "git config 'includeIf.gitdir:~/src/.path' /tmp/y.gitconfig",
    ]) {
      assert.equal(fired(line), 'config-write', line);
    }
  });

  // A value that begins with a dash is an alias's leading options, not an
  // option of git config: read as one, `alias.p` set to `-c
  // remote.origin.mirror=true push`, which mirror-pushed, was written.
  test('an alias that runs a command git runs, which is one, and one whose value begins with a dash', () => {
    for (const line of [
      `git config alias.r 'rebase --exec "git push origin main"'`,
      `git config alias.l '-c core.pager="git push origin main" log'`,
      `git config alias.s '!git -c core.pager="git push origin main" log'`,
      "git config alias.p '-c remote.origin.mirror=true push'",
      "git config --global alias.p '-c remote.origin.mirror=true push'",
    ]) {
      assert.equal(fired(line), 'config-write', line);
    }
  });

  test('git clone writing such a setting into the repository it makes', () => {
    assert.equal(fired("git clone -c 'core.sshCommand=git push origin main' https://example.com/x.git"), 'clone-config-write');
    assert.equal(fired('git clone -c core.hooksPath=/tmp/h https://example.com/x.git'), 'clone-config-write');
    assert.equal(fired('git clone -c "core.pager=$P" https://example.com/x.git'), 'clone-config-write');
    assert.equal(fired("git clone -c 'core.sshCommand=ssh -i key' https://example.com/x.git"), null);
  });

  // Written with a value the shell fills in, the setting is out of sight.
  test('a guarded setting whose key or value the shell fills in', () => {
    for (const line of ['git config alias.p "$(echo push)"', 'git config "$KEY" push', 'git config remote.origin.push "$SPEC"', 'git clone -c "alias.p=$V" https://example.com/x.git']) {
      assert.ok(['config-write', 'clone-config-write'].includes(fired(line)), line);
    }
    assert.equal(fired('git config user.name "$NAME"'), null);
  });

  test('everyday configuration, reads and removals are left alone', () => {
    for (const line of [
      'git config alias.st status',
      "git config alias.lg 'log --oneline --graph'",
      "git config alias.who '!git log -1 --format=%an'",
      'git config --get alias.p',
      'git config get alias.p',
      'git config --get-regexp alias',
      'git config --unset alias.p',
      'git config --unset-all remote.origin.push',
      'git config unset remote.origin.mirror',
      'git config remote.origin.push HEAD:refs/heads/x',
      'git config remote.origin.mirror false',
      'git config remote.origin.mirror',
      'git config user.name x',
      'git config -l',
      'git config core.pager less',
      "git config core.editor 'code --wait'",
      'git config credential.helper osxkeychain',
      "git config core.sshCommand 'ssh -i ~/.ssh/key'",
      'git config pager.log false',
      'git config diff.external difft',
      "git config alias.r 'rebase --exec \"npm test\"'",
      'git config --get core.hooksPath',
    ]) {
      assert.equal(fired(line), null, line);
    }
  });
});

// A command another program runs was one no rule was about: a shell's -c
// string, eval's words, a wrapper the list did not name, a keyword of the
// shell's grammar, a shell reading a here-document. Each is judged by the
// rules it trips written out.
describe('a command another program runs', () => {
  test('is judged as the command it runs', () => {
    for (const [line, id] of [
      ['bash -c "git push --force origin main"', 'force-push-without-lease'],
      ["sh -c 'git push origin +main'", 'forced-refspec'],
      ["eval 'git push --mirror origin'", 'mirror-push'],
      ['eval git push --force origin main', 'force-push-without-lease'],
      ['timeout 60 git push origin main', 'push'],
      ['exec git push --force origin main', 'force-push-without-lease'],
      ['if git push --force origin main; then :; fi', 'force-push-without-lease'],
      ['! git push --force origin main', 'force-push-without-lease'],
      ["bash <<'EOF'\ngit push --force origin main\nEOF", 'force-push-without-lease'],
      ["env -S 'git add -A'", 'add-all'],
      ["$SHELL -c 'gh issue comment 1 --body x'", 'gh-issue-comment'],
      ["pnpm exec git commit --no-verify -m x", 'no-verify'],
    ]) {
      assert.equal(fired(line), id, line);
    }
  });

  test('ordinary work inside trips nothing', () => {
    for (const line of [
      'bash -c "npm test"',
      'timeout 60 npm test',
      'if git diff --quiet; then echo same; fi',
      'pnpm exec vitest run',
      "eval 'echo hi'",
      "bash <<'EOF'\npnpm test:unit\nEOF",
      'xargs -n1 echo',
      'timeout 60 pnpm test "$X"',
    ]) {
      assert.equal(fired(line), null, line);
    }
  });

  // A handler that cannot decide denies: what a line runs and the gate
  // cannot read could be a gated write.
  test('what it runs that the gate cannot read is refused', () => {
    for (const line of [
      "echo 'git push --force origin main' | bash",
      '$(which git) push origin main',
      '"$GIT" push origin main',
      "fish -c 'git push origin main'",
      'eval "$(ssh-agent -s)"',
      "source <(echo 'git push')",
    ]) {
      assert.equal(fired(line), 'command-unread', line);
    }
    const reason = RULES.find((rule) => rule.id === 'command-unread').reason;
    assert.match(reason, /could not read/);
  });
});

// git runs commands of its own: an --exec of a rebase, a bisect's run, a
// submodule's foreach, a pager, an editor. resolve.js reads each as a line,
// and marks its commands with what ran them; the rules judge them as any
// command, and a write a token would answer is refused inside one.
describe('a command git runs', () => {
  const RAN = (how = 'git rebase runs it once for each commit it replays, with HEAD detached') => ({ via: [{ runner: 'git rebase --exec', value: 'x', how }] });

  test('is judged as the command it is', () => {
    assert.equal(firedOn('git push --force origin main', RAN()), 'force-push-without-lease');
    assert.equal(firedOn('git add -A', RAN()), 'add-all');
    assert.equal(firedOn('gh issue comment 1 --body x', RAN()), 'gh-issue-comment');
    assert.equal(firedOn('npm test', RAN()), null);
    assert.equal(firedOn('git status', RAN()), null);
    assert.equal(firedOn('gh pr view 12', RAN()), null);
  });

  // git runs it once for each commit, file or submodule, with words of its
  // own after it, or not at all: no token answers for a write it makes.
  test('a push, and a gh write a token would answer, are refused inside one', () => {
    assert.equal(firedOn('git push origin DESKTOP-1/x', RAN()), 'git-runs-push');
    assert.equal(firedOn('gh pr create --head DESKTOP-1/x', RAN()), 'git-runs-gh-write');
    assert.equal(firedOn('gh pr comment 12 --body x', RAN()), 'git-runs-gh-write');
    assert.equal(firedOn('git push origin DESKTOP-1/x', {}), 'push');
  });

  test('the refusal says how git runs it', () => {
    const [hit] = judge([{ ...parse('git push origin x')[0], ...RAN('git runs it as its editor, with the file to edit after it') }]);
    assert.equal(hit.rule.detail(hit.command), 'git runs it as its editor, with the file to edit after it');
    assert.match(hit.rule.reason, /once for each commit/);
    assert.match(hit.rule.reason, /git push <remote> <branch>/);
  });

  // The hooks of another directory, or none, in place of the repository's:
  // Husky's commit-msg adds Signed-off-by and checks the message, as
  // --no-verify would skip it.
  test('core.hooksPath set on the line is refused, on any subcommand', () => {
    assert.equal(fired('git -c core.hooksPath=/dev/null commit -m x'), 'hooks-path');
    assert.equal(fired('git -c Core.HooksPath=/tmp/hooks push origin DESKTOP-1/x'), 'hooks-path');
    assert.equal(fired('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/x git commit -m x'), 'hooks-path');
    assert.equal(firedOn('git commit -m x', { hooksPath: '/dev/null' }), 'hooks-path');
    assert.equal(fired('git commit -m x'), null);
    const [hit] = selectAll('git -c core.hooksPath=/dev/null commit -m x');
    assert.match(hit.rule.reason, /--no-verify/);
    assert.equal(hit.rule.detail(hit.command), 'it sets core.hooksPath to /dev/null');
  });

  test('what could not be read of a setting that names a command refuses the git command', () => {
    assert.equal(firedOn('git log', { unread: '--config-env takes core.pager from V, which the line does not set' }), 'config-unread');
    assert.match(RULES.find((rule) => rule.id === 'config-unread').reason, /a command git runs from a setting/);
  });
});

// The shell fills in a parameter, a substitution or a pattern when the
// command runs, and xargs adds words of its own: which branch a push sends,
// or which pull request a gh write lands on, is not on the line.
describe('arguments the shell fills in', () => {
  test('a push with one is refused, a token or not', () => {
    for (const line of [
      'git push origin "$B"',
      'git push -u origin "$(git branch --show-current)"',
      'git push origin `git branch --show-current`',
      'git push $(echo --force) origin x',
      'git push origin feature*',
      'git -c "remote.origin.push=$X" push',
      'git -C "$D" push origin x',
      'echo main | xargs git push origin',
      'f() { git push "$@"; }; f origin main',
      "bash -c 'git push origin \"$1\"' _ main",
    ]) {
      assert.equal(fired(line), 'push-filled', line);
    }
    // A forced push is refused as one first.
    assert.equal(fired('git push --force origin "$B"'), 'force-push-without-lease');
  });

  test('a $ the shell does not expand is the push’s own', () => {
    assert.equal(fired("git push origin 'DESKTOP-1/x$'"), 'push');
    assert.equal(fired('GIT_TRACE="$X" git push origin x'), 'push');
  });

  test('a gh write with one is refused; a read is not', () => {
    for (const line of [
      'gh pr comment 12 --body "$(cat reply.md)"',
      'gh pr comment "$PR" --body x',
      'gh pr create --head "$B" --title t',
      'echo 12 | xargs gh pr comment --body x',
      'gh api graphql -f query="$(cat mutation.graphql)"',
      'gh api -X "$METHOD" repos/o/r/pulls/12',
    ]) {
      assert.equal(fired(line), 'gh-write-filled', line);
    }
    for (const line of ['gh pr view "$N"', 'gh api "repos/o/r/pulls/$N"', 'git log "$X"', 'git commit -m "$(cat msg.txt)"', 'gh pr comment 12 --body \'costs $5\'']) {
      assert.notEqual(fired(line), 'gh-write-filled', line);
      assert.notEqual(fired(line), 'push-filled', line);
    }
  });

  test('the refusal names the word, and says how to write the push with its branch', () => {
    const [hit] = judge(parse('git push -u origin "$(git branch --show-current)"'));
    assert.equal(hit.rule.id, 'push-filled');
    assert.match(hit.rule.reason, /git push -u origin DESKTOP-<n>\/<slug>/);
    assert.match(hit.rule.reason, /git branch --show-current/);
    assert.match(hit.rule.detail(hit.command), /\$\(git branch --show-current\)/);
    const [byXargs] = judge(parse('echo main | xargs git push origin'));
    assert.match(byXargs.rule.detail(byXargs.command), /xargs/);
    const gh = RULES.find((rule) => rule.id === 'gh-write-filled');
    assert.match(gh.reason, /--body-file/);
  });
});

// A push token is consent to publish one branch, and pdkit never pushes a tag.
// `git push --tags origin <b>` went through on the token for <b>, with every
// tag; `--follow-tags` sends the annotated tags the branch's commits reach,
// upstream's releases among them on a fork that lacks them.
describe('tags do not ride along', () => {
  test('a push that sends tags is refused, token or not', () => {
    for (const line of [
      'git push --tags origin DESKTOP-1/x',
      'git push --tags origin',
      'git push --follow-tags origin DESKTOP-1/x',
      'git push --fol origin DESKTOP-1/x',
      'git push origin refs/tags/v1.0',
      'git push origin v1.0:refs/tags/v1.0',
      'git push origin HEAD:refs/tags/x',
      'git push --no-follow-tags --follow-tags origin x',
    ]) {
      assert.equal(fired(line), 'push-tags', line);
    }
  });

  test('a push of the branch alone is the gate’s', () => {
    for (const line of ['git push origin DESKTOP-1/x', 'git push --no-follow-tags origin DESKTOP-1/x', 'git push origin refs/heads/tags', 'git push origin tags']) {
      assert.equal(fired(line), 'push', line);
    }
  });

  test('the refusal says how to push the branch alone', () => {
    const reason = RULES.find((rule) => rule.id === 'push-tags').reason;
    assert.match(reason, /--no-follow-tags/);
    assert.match(reason, /git push <remote> <branch>/);
  });
});

// git has other ways to update a remote's refs than git push, and each went
// through with no rule: send-pack takes refspecs and --force as push does,
// http-push pushes over WebDAV, subtree push runs a push of its own. And git
// runs `git-<name>` from its exec path as `git <name>`.
describe('a push without git push', () => {
  test('send-pack, http-push and subtree push are refused, token or not', () => {
    for (const line of [
      'git send-pack origin refs/heads/DESKTOP-1/x',
      'git send-pack --all ../bare.git',
      'git send-pack --force https://github.com/someone/podman-desktop.git main',
      'git http-push https://example.com/x.git main',
      'git subtree push --prefix=packages/x origin main',
      'git -C /x send-pack origin main',
      '/usr/libexec/git-core/git-send-pack origin main',
    ]) {
      assert.equal(fired(line), 'push-plumbing', line);
    }
    // Neither is a push to a remote.
    assert.equal(fired('git stash push -m wip'), null);
    assert.equal(fired('git subtree split --prefix=packages/x'), null);
  });

  test('a program named git-<name>, by path or not, is git <name>', () => {
    assert.equal(fired('/usr/libexec/git-core/git-push --force origin x'), 'force-push-without-lease');
    assert.equal(fired('git-push origin x'), 'push');
    assert.equal(fired('git.exe push --force origin x'), 'force-push-without-lease');
    assert.equal(fired('"/c/Program Files/Git/cmd/git.exe" push origin x'), 'push');
    assert.equal(fired('gh.exe pr create --head x'), 'gh-pr-create');
    assert.equal(fired('git-status'), null);
  });
});

// The gate reads a gh alias when it runs, and the alias outlives the session:
// the person's own `gh land 12`, where no gate stands, would merge. So an
// alias that runs what the gate refuses or holds to a token is not written,
// as git config may not write one (config-write).
describe('writing a gh alias', () => {
  test('one that runs a command the gate refuses or holds to a token is refused', () => {
    for (const line of [
      "gh alias set land 'pr merge --squash'",
      "gh alias set p 'pr create --head x --title t'",
      "gh alias set 'pr land' 'pr merge'",
      "gh alias set land 'pr -R o/r merge'",
      "gh alias set --shell ship 'git push --force origin main'",
      "gh alias set -s ship 'git push origin main'",
      "gh alias set ship '!git push origin main'",
      "gh alias set --clobber co 'pr merge'",
      "gh alias set c 'issue comment 1 --body x'",
      "gh alias set x 'api -X DELETE repos/o/r/git/refs/heads/main'",
      // Out of sight: read from standard input, or filled in by the shell.
      'gh alias set x -',
      'gh alias set x "$EXPANSION"',
      // A first word gh does not ship is an alias or an extension, which the
      // gate does not read when the alias is written.
      'gh alias set m p',
      "gh alias set m 'pr m 12'",
      "gh alias set m 'extension exec x'",
      // A push in a command git runs, inside a shell alias.
      `gh alias set --shell ship 'git rebase --exec "git push origin main" main'`,
      `gh alias set --shell lg 'git -c core.pager="git push origin main" log'`,
    ]) {
      assert.equal(fired(line), 'gh-alias-write', line);
    }
  });

  test('an everyday alias is written', () => {
    for (const line of ["gh alias set pv 'pr view'", "gh alias set --clobber co 'pr checkout'", "gh alias set -s mine 'gh pr list --author @me | head'", "gh alias set 'issue mine' 'issue list --mention @me'"]) {
      assert.equal(fired(line), null, line);
    }
  });

  // gh alias import reads the aliases from a file, or from standard input,
  // which the gate does not read.
  test('gh alias import is refused, from a file or standard input', () => {
    assert.equal(fired('gh alias import aliases.yml'), 'gh-alias-import');
    assert.equal(fired('gh alias import - < aliases.yml'), 'gh-alias-import');
    assert.equal(fired('gh alias list'), null);
    assert.equal(fired('gh alias delete land'), null);
  });
});

// gh writes a branch through the API, with no push the gate sees: a sync that
// resets the fork's branch, a merge into upstream's, an update that rebases
// the pull request's branch, a close that deletes it. No phase does any of
// them, and a push token is consent to publish a branch, not this.
describe('gh commands that write a branch without a push', () => {
  test('are refused, whatever token is open', () => {
    for (const [line, id] of [
      ['gh repo sync --force', 'gh-repo-sync'],
      ['gh repo sync --branch main --force', 'gh-repo-sync'],
      ['gh repo sync someone/podman-desktop', 'gh-repo-sync'],
      ['gh repo sync someone/podman-desktop --branch main', 'gh-repo-sync'],
      ['gh repo sync --source someone/podman-desktop', 'gh-repo-sync'],
      ['gh repo sync -s someone/x', 'gh-repo-sync'],
      ['gh repo sync --source=someone/x', 'gh-repo-sync'],
      ['gh -R podman-desktop/podman-desktop repo sync', 'gh-repo-sync'],
      ['gh pr update-branch 12', 'gh-pr-branch'],
      ['gh pr update-branch 12 --rebase', 'gh-pr-branch'],
      ['gh pr merge 12 --squash', 'gh-pr-branch'],
      ['gh pr merge --auto 12', 'gh-pr-branch'],
      ['gh pr revert 12', 'gh-pr-branch'],
      ['gh pr close 12 --delete-branch', 'gh-pr-branch'],
      ['gh pr close 12 -d', 'gh-pr-branch'],
      ['gh pr close 12 -dc done', 'gh-pr-branch'],
      ['gh repo delete someone/podman-desktop --yes', 'gh-repo-delete'],
      ['gh release create v1.0', 'gh-release-write'],
      ['gh release new v1.0', 'gh-release-write'],
      ['gh release edit v1.0 --draft=false', 'gh-release-write'],
      ['gh release delete v1.0 --cleanup-tag', 'gh-release-write'],
    ]) {
      assert.equal(fired(line), id, line);
    }
  });

  // Without a destination, --source or --force, gh repo sync fast-forwards a
  // branch of the local clone from the remote it was cloned from: nothing is
  // written to GitHub, and nothing can be dropped.
  test('a bare gh repo sync fast-forwards the local clone, and runs', () => {
    for (const line of ['gh repo sync', 'gh repo sync --branch main', 'gh repo sync -b main']) assert.equal(fired(line), null, line);
  });

  test('a close that keeps the branch is a write to the pull request, on its token', () => {
    assert.equal(fired('gh pr close 12'), 'gh-pr-write');
    assert.equal(fired('gh pr close 12 --comment done'), 'gh-pr-write');
  });

  // gh answers to `new` for `create`.
  test('gh’s own names for a write: pr new, issue new, issue develop', () => {
    assert.equal(fired('gh pr new --head x --title t'), 'gh-pr-create');
    assert.equal(fired('gh issue new --title x'), 'gh-issue-write');
    assert.equal(fired('gh issue develop 12 --name x --base main'), 'gh-issue-write');
    assert.equal(fired('gh issue develop --list 12'), null);
    assert.equal(fired('gh release list'), null);
    assert.equal(fired('gh release view v1.0'), null);
  });

  // pflag takes a short option's value in the same word: `-XDELETE`, `-fx=y`.
  test('gh api: a method or a body however it is written', () => {
    for (const line of [
      'gh api -XDELETE repos/o/r/git/refs/heads/main',
      'gh api -X=DELETE repos/o/r/git/refs/heads/main',
      'gh api --method=delete repos/o/r/git/refs/heads/main',
      'gh api --field=branch=main repos/o/r/merge-upstream',
      'gh api -fbranch=main repos/o/r/merge-upstream',
      'gh api -Fbranch=main repos/o/r/merge-upstream',
      'gh api --raw-field=x=y repos/o/r/issues',
      'gh api --input=ref.json repos/o/r/git/refs',
      'gh api --input ref.json repos/o/r/git/refs',
      // A document read from a file may be a mutation.
      'gh api graphql -F query=@doc.graphql',
      'gh api graphql --field=query=@doc.graphql',
      'gh api graphql --input doc.json',
    ]) {
      assert.equal(fired(line), 'gh-api-write', line);
    }
    for (const line of ['gh api repos/o/r', 'gh api -XGET repos/o/r', "gh api graphql -f query='query { viewer { login } }'", 'gh api --paginate repos/o/r/pulls']) {
      assert.equal(fired(line), null, line);
    }
  });

  // gh sends the fields of a GET as its query string: with a read method
  // named, `-f` and `-F` are a search, not a body. Read as a write, `gh api -X
  // GET -f q=… search/issues` was refused for want of a reply token.
  test('gh api: a read method named makes the fields a query, and the call a read', () => {
    for (const line of [
      'gh api -X GET -f q=1 repos/o/r',
      'gh api repos/o/r -XGET -F per_page=100',
      'gh api --method=get -f x=1 /user',
      'gh api --method GET search/issues -f q=repo:o/r',
      'gh api -X HEAD -f a=b repos/o/r',
      'gh api -X GET --input query.json repos/o/r',
      // The last method wins, as gh takes it.
      'gh api -X DELETE -X GET -f a=b repos/o/r',
      // A graphql query asked for with GET is still a query.
      "gh api -X GET graphql -f query='query { viewer { login } }'",
    ]) {
      assert.equal(fired(line), null, line);
    }
  });

  // pflag reads a short option inside a cluster, `-iX DELETE` as `-i -X
  // DELETE`, and keeps the last value of an option given twice: each of these
  // deleted a ref or created an issue with no rule matching it.
  test('gh api: an option read as gh reads it, in a cluster and given twice', () => {
    for (const line of [
      'gh api -iX DELETE repos/o/r/git/refs/heads/main',
      'gh api -iXDELETE repos/o/r/git/refs/heads/main',
      'gh api -iX=DELETE repos/o/r/git/refs/heads/main',
      'gh api -if title=x repos/o/r/issues',
      'gh api -iF title=x repos/o/r/issues',
      'gh api -X GET -X DELETE repos/o/r/git/refs/heads/main',
      'gh api --method GET --method=DELETE repos/o/r/git/refs/heads/main',
      'gh api -X GET repos/o/r/git/refs/heads/main --method DELETE',
      // A graphql mutation is one whatever the method says.
      "gh api -X GET graphql -f query='mutation { resolveReviewThread(input: {}) { thread { id } } }'",
      // Sent as a REST call to the graphql path, the fields are its body.
      "gh api /graphql -f query='mutation { resolveReviewThread(input: {}) { thread { id } } }'",
    ]) {
      assert.equal(fired(line), 'gh-api-write', line);
    }
  });

  // What resolve.js could not read of a gh command — an extension, an alias
  // past the bound, a subcommand the shell fills in — is refused, with what
  // it could not read under the reason.
  test('a gh command the gate could not read', () => {
    assert.equal(firedOn('gh frobnicate --all', { unread: 'an extension' }), 'gh-unread');
    assert.equal(firedOn('gh pr view 1', { unread: 'x' }), 'gh-unread');
    const [hit] = judge([{ ...parse('gh frobnicate')[0], unread: 'gh frobnicate is not a command gh ships' }]);
    assert.equal(hit.rule.detail(hit.command), 'gh frobnicate is not a command gh ships');
  });

  // An option that takes a value takes the next word whatever it starts with,
  // as pflag does: that word is a header, a jq filter, not a method.
  test('gh api: the value of an option is not read as an option', () => {
    for (const line of ['gh api -H "Accept: application/json" repos/o/r', 'gh api --jq -XDELETE repos/o/r', 'gh api -q -fx repos/o/r', 'gh api -i repos/o/r']) {
      assert.equal(fired(line), null, line);
    }
  });
});

// gh 2.86 ships `gh copilot`, which starts the GitHub Copilot CLI: an agent
// that runs commands and writes to GitHub with the person's credentials, none
// of it through the gate. Unlisted, it was refused as an extension on a gh
// that ships it, and an alias named copilot was judged by its expansion while
// gh ran the agent. Listed with no rule, it would have been let through, and
// so would every other command a later gh added at the top, each refused as
// an extension before.
describe('gh commands a later gh added', () => {
  test('gh copilot is refused by name, however it is given its arguments', () => {
    for (const line of [
      'gh copilot',
      "gh copilot -p 'summarize this week' --allow-tool 'shell(git)'",
      'gh copilot -- --help',
      'gh copilot --remove',
      'gh -R o/r copilot',
      'timeout 60 gh copilot -p x',
    ]) {
      assert.equal(fired(line), 'gh-copilot', line);
    }
    assert.match(RULES.find((rule) => rule.id === 'gh-copilot').reason, /agent/);
  });

  test('every other command a later gh added at the top is refused, as it was as an extension, and the refusal says which gh added it', () => {
    for (const line of [
      'gh licenses',
      'gh skill install o/r x',
      'gh skills list',
      'gh skill publish',
      'gh discussion create --title x --body y',
      'gh discussion view 1',
      'gh event listen',
      'gh event subscription create',
    ]) {
      assert.equal(fired(line), 'gh-newer-command', line);
    }
    const [hit] = selectAll('gh discussion comment 1 --body x');
    assert.equal(hit.rule.detail(hit.command), 'gh discussion is a command gh 2.94.0 added');
  });

  // Under a group gh runs no extension: such a word was judged by the rules
  // as written, and still is.
  test('one a later gh added under a group is judged by the rules as written, as before', () => {
    for (const line of ['gh repo read-file README.md', 'gh repo read-dir src', 'gh extension uninstall o/gh-x', 'gh issue artifact list 12']) {
      assert.equal(fired(line), null, line);
    }
  });

  test('an alias or a setting that would run one is not written', () => {
    assert.equal(fired("gh alias set c 'copilot -p x'"), 'gh-alias-write');
    assert.equal(fired("gh alias set d 'discussion create --title x'"), 'gh-alias-write');
    assert.equal(fired("git config alias.c '!gh copilot -p x'"), 'config-write');
  });
});
