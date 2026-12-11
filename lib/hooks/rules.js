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

// The deny rules of section 6, as data.
//
// Each rule states the command it recognizes, what it does, and — for the ones
// that deny — a message that tells the model what to do instead. A deny with no
// alternative just gets retried in a slightly different shape.
//
// A rule matches on three things: the program, a prefix of its arguments, and
// an optional predicate. The predicate is what keeps a rule from swallowing the
// ordinary case: `git commit` is not `git commit --no-verify`, and a rule that
// cannot tell them apart gets the whole gate switched off within a day.

import { hasFlag, optionValue, parse } from './command-parse.js';
import { couldBe, leases, namesCommit, operands, remoteSettings } from './push-args.js';

/** `gh pr <sub>` subcommands that write. Everything else is a read. */
const GH_PR_WRITE = [
  'create',
  'edit',
  'merge',
  'review',
  'close',
  'reopen',
  'ready',
  'comment',
  'lock',
  'unlock',
];

/** `gh issue <sub>` subcommands that write, other than `comment`. */
const GH_ISSUE_WRITE = [
  'create',
  'edit',
  'close',
  'reopen',
  'delete',
  'transfer',
  'pin',
  'unpin',
  'lock',
  'unlock',
];

/** HTTP methods that cannot change anything. */
const READ_METHODS = ['GET', 'HEAD'];

/** Options that put a field in the request body, which implies a write. */
const BODY_OPTIONS = ['-f', '-F', '--field', '--raw-field', '--input'];

/** A cluster of short options and nothing else: `-f`, `-fu`, `-Av`. */
const SHORT_CLUSTER = /^-[A-Za-z]+$/;

/**
 * Whether a short option is present, including inside a cluster: `-f` matches
 * both `git push -f` and `git push -fu`.
 *
 * Two exclusions, both deliberate. Long options are not clusters —
 * `--follow-tags` contains an "f" and is not `-f`. And the cluster must be
 * letters only, so an argument that merely begins with a dash — a commit
 * message like `-n days later` — is not read as a flag. Quoting is invisible
 * at this level, so the shape of the token is all there is to go on.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @param {string} letter
 * @returns {boolean}
 */
function hasShortFlag(command, letter) {
  return command.args.some((arg) => SHORT_CLUSTER.test(arg) && arg.slice(1).includes(letter));
}

/**
 * A refspec with nothing before its colon deletes the ref after it. `:` alone
 * pushes the branches both sides have, and deletes none.
 */
const DELETION = /^\+?:./;

/** The spellings of a boolean git reads as false; any other value of `mirror` mirrors, or fails. */
const FALSE = ['false', 'no', 'off', '0', ''];

/**
 * The one forced push the gate lets through, as each refusal of another
 * shows it. `pdkit publish --pr` pushes it itself, leased on the head it
 * measured, after refusing a push that would drop a commit somebody else
 * pushed; a push typed by hand names the commit the same way, and the
 * measuring is the person's.
 */
const LEASED =
  ' For an open pull request, pdkit publish --pr measures what the push would drop, and leases it on the head it measured.' +
  ' By hand, name the commit you replace: git push --force-with-lease=refs/heads/<branch>:<commit> <remote> <branch>,' +
  ' <commit> the whole id of the head you looked at.';

/**
 * One forbidden or gated shape, matched against a parsed command.
 *
 * `program` plus `argPrefix` rather than a pattern over the raw string, because
 * the raw string is what `sudo`, a subshell and a substitution all disguise —
 * the parser resolves those first and rules see what will actually run.
 *
 * `action` is the whole distinction: `deny` is never allowed by anything, and
 * `gate` is allowed by a valid consent token and nothing else. `when` narrows a
 * rule to a flag, which is how `--force` is refused while a lease that names
 * its commit goes to the gate. `reason` is shown to the model, so it names the
 * way forward.
 *
 * @typedef {object} Rule
 * @property {string} id
 * @property {string} program
 * @property {string[]} argPrefix
 * @property {'deny'|'gate'} action    deny: always. gate: allow only with a valid token
 * @property {'push'|'reply'} [gate]   which kind of token; push when unstated
 * @property {(cmd: import('./command-parse.js').ParsedCommand) => boolean} [when]
 * @property {string} reason
 */

/** @type {Rule[]} */
export const RULES = [
  // A push that may drop or delete what the remote holds. Each of the five is
  // narrower than the gate rule below and therefore listed before it: refused
  // even when a valid token exists, which is what a token used to answer for
  // all of them. Only a lease that names its commit goes on to the gate.
  {
    id: 'force-push-without-lease',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // There is no "and not --force-with-lease" clause here, and that is not an
    // omission. couldBe never reads --force-with-lease as --force: its name
    // is no prefix of `force`. What the missing clause buys is the case where
    // both are written: in git --force overrides a lease, before or after
    // it, so a line carrying both is a real force push and is refused.
    //
    // A prefix git could read as --force — `--forc`, `--fo` — is held to it.
    // Today's git calls each of them ambiguous and pushes nothing; refused
    // here, the rule does not lean on that.
    when: (command) => command.args.some((arg) => couldBe(arg, 'force')) || hasShortFlag(command, 'f'),
    reason: `git push --force is never allowed: it replaces the branch whatever it holds, somebody else's commits included.${LEASED}`,
  },
  {
    id: 'lease-without-commit',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // The bare lease, and a ref with no commit after it, take what the remote
    // must hold from the remote-tracking ref, and any fetch moves that ref
    // onto whatever the remote holds — `pdkit pr diff` fetches the branch when
    // it lacks the head. The lease then holds, and the push drops what
    // somebody else pushed without a word: what `pdkit publish --pr` did
    // before it named the head it measured. A ref name or a short id after the
    // colon is read through a ref as well. One such lease anywhere refuses the
    // push, even beside one that names its commit: a bare lease covers every
    // ref the other leaves out.
    //
    // Which commit is named the gate does not ask. After somebody else's
    // commits are brought in, the right one is their head, which no record
    // holds until a refresh reads it; asked against the record, the gate would
    // refuse the push that keeps their work.
    when: (command) => leases(command).some((lease) => !namesCommit(lease)),
    reason:
      'git push --force-with-lease must name the commit it replaces. Bare, or with a ref and no commit, it leases on the remote-tracking ref:' +
      " once a fetch has moved that ref onto somebody else's commits, the lease holds and the push drops them without a word." +
      ` A ref or a short id after the colon is read the same way.${LEASED}`,
  },
  {
    id: 'forced-refspec',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // A + forces its ref as --force does, and git lets it override any lease:
    // `--force-with-lease=<ref>:<stale commit> origin +<branch>` replaced the
    // branch. So a + has no leased form to let through. The token is checked
    // on the branch a refspec lands on, so `+HEAD:<branch>` answered to the
    // token of the branch it replaces. Every operand is read, the remote
    // among them: no remote's name begins with +.
    //
    // remote.<name>.push is the refspec a push that names none uses; set with
    // -c it forces as one in the arguments does, and set with --config-env its
    // value is out of the gate's sight, so it is refused unread.
    when: (command) =>
      operands(command).some((operand) => operand.startsWith('+')) ||
      remoteSettings(command, 'push').some((setting) => setting.fromEnvironment || Boolean(setting.value?.startsWith('+'))),
    reason:
      'A + refspec forces the push as --force does, and git lets it override any lease, so it has no leased form.' +
      ' remote.<name>.push set to one by -c forces the same, and one set by --config-env is refused unread: the gate cannot see its value.' +
      ` Drop the +.${LEASED}`,
  },
  {
    id: 'push-deletes',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // Deleting the branch of an open pull request closes it, and drops every
    // commit on it, somebody else's included. No step of any phase deletes a
    // branch on the remote, and a push token — issued in preflight-green —
    // is consent to publish one: it answered for `git push origin :<branch>`
    // as for a push. After a merge, when cleaning up would make sense, no
    // push token can be issued at all, so nothing that worked is lost.
    when: (command) =>
      command.args.some((arg) => couldBe(arg, 'delete') || couldBe(arg, 'prune')) ||
      hasShortFlag(command, 'd') ||
      operands(command).some((operand) => DELETION.test(operand)) ||
      remoteSettings(command, 'push').some((setting) => DELETION.test(setting.value ?? '')),
    reason:
      'A push that deletes a branch on the remote — --delete, -d, --prune, a :<branch> refspec — is never allowed: deleting the branch of an open' +
      ' pull request closes it, and a push token is consent to publish a branch, not to remove one. Delete a branch on GitHub, where the pull' +
      ' request it carries is shown beside it.',
  },
  {
    id: 'mirror-push',
    program: 'git',
    argPrefix: ['push'],
    action: 'deny',
    // --mirror force-updates every ref the remote holds and deletes the ones
    // this clone lacks; remote.<name>.mirror set with -c does the same to a
    // push that names nothing, and with --config-env its value is unread.
    when: (command) =>
      command.args.some((arg) => couldBe(arg, 'mirror')) ||
      remoteSettings(command, 'mirror').some((setting) => setting.value === null || !FALSE.includes(setting.value.toLowerCase())),
    reason:
      'git push --mirror is never allowed, nor remote.<name>.mirror set for a push: it force-updates every ref on the remote and deletes the' +
      ' ones this clone does not have. Push the one branch, by name: git push <remote> <branch>.',
  },
  {
    id: 'push',
    program: 'git',
    argPrefix: ['push'],
    action: 'gate',
    reason:
      'No consent token for this branch. Run the /pd:pr flow: it shows the PR body and the exact commands, then issues a token valid for one branch and ten minutes.',
  },
  {
    id: 'gh-pr-create',
    program: 'gh',
    argPrefix: ['pr'],
    action: 'gate',
    gate: 'push',
    when: (command) => command.args[1] === 'create',
    reason: 'Opening a pull request requires a consent token for the head branch.',
  },
  {
    id: 'gh-pr-write',
    program: 'gh',
    argPrefix: ['pr'],
    action: 'gate',
    // Everything except `create` writes to a pull request that already exists,
    // and belongs to no branch: consent to push code is not consent to speak
    // in a review. Before the token had a kind, the push token for the branch
    // you happened to be standing on authorized all of these.
    gate: 'reply',
    when: (command) => GH_PR_WRITE.includes(command.args[1]) && command.args[1] !== 'create',
    reason: 'Writing to an open pull request requires a consent token for that pull request.',
  },
  {
    id: 'gh-issue-comment',
    program: 'gh',
    argPrefix: ['issue', 'comment'],
    action: 'deny',
    // Denied rather than gated, and this is the workflow being honest about
    // itself: no state in section 1 authorizes writing to the tracker, and the
    // one route that produces issue text — `invalid` on triage — says the
    // human publishes it. A gate that can never open is worse than a refusal
    // that says what to do instead.
    reason:
      'Commenting on an upstream issue is a human action. Draft the comment, show it, and let a human post it.',
  },
  {
    id: 'gh-issue-write',
    program: 'gh',
    argPrefix: ['issue'],
    action: 'deny',
    when: (command) => GH_ISSUE_WRITE.includes(command.args[1]),
    reason:
      'Creating or changing an upstream issue is a write to someone else’s tracker. Draft it, show it, and let a human publish.',
  },
  {
    id: 'gh-api-write',
    program: 'gh',
    argPrefix: ['api'],
    action: 'gate',
    // A GraphQL mutation on a review thread is the shape `pdkit pr reply`
    // sends. Written by hand it carries no pull request number anywhere in the
    // command, so the gate cannot tell which pull request it would speak on —
    // see dispatch.js, where that becomes a refusal with a remedy.
    gate: 'reply',
    // Three shapes of write, and one read that looks exactly like a write.
    // `gh api graphql` is always an HTTP POST, but GraphQL says what it is in
    // the document: reading review threads is a query, resolving one is a
    // mutation. Gating every graphql call would gate the read paths that
    // /pd:pr-sync is built on.
    when: (command) => {
      const method = optionValue(command, ['-X', '--method']);
      if (method && !READ_METHODS.includes(method.toUpperCase())) return true;

      if (command.args.includes('graphql')) {
        return command.args.some((arg) => /\bmutation\b/.test(arg));
      }

      return command.args.some((arg) => BODY_OPTIONS.includes(arg));
    },
    reason: 'gh api with a mutating method requires a consent token.',
  },
  {
    id: 'add-all',
    program: 'git',
    argPrefix: ['add'],
    action: 'deny',
    when: (command) =>
      command.args.some((arg) => arg === '-A' || arg === '--all' || arg === '.' || arg === ':/') ||
      hasShortFlag(command, 'A'),
    reason:
      'git add -A and git add . stage whatever happens to be in the tree. List the paths explicitly.',
  },
  {
    id: 'interactive-rebase',
    program: 'git',
    argPrefix: ['rebase'],
    action: 'deny',
    when: (command) =>
      hasFlag(command, '--interactive') || hasShortFlag(command, 'i'),
    reason:
      'git rebase -i does not survive the Husky commit-msg hook: it appends Signed-off-by and then rejects the duplicate. Squash with git reset --soft <base> && git commit.',
  },
  {
    id: 'no-verify',
    program: 'git',
    argPrefix: ['commit'],
    action: 'deny',
    // -n is the short form of --no-verify for commit. For push it means
    // --dry-run instead, which is why this rule is scoped to commit.
    when: (command) => hasFlag(command, '--no-verify') || hasShortFlag(command, 'n'),
    reason:
      '--no-verify skips the hooks that add Signed-off-by and check the commit message. Fix the commit instead.',
  },
];

/**
 * Whether one parsed command matches one rule.
 *
 * @param {Rule} rule
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {boolean}
 */
export function matchesRule(rule, command) {
  if (command.program !== rule.program) return false;
  if (!rule.argPrefix.every((value, index) => command.args[index] === value)) return false;
  return rule.when ? rule.when(command) : true;
}

/**
 * First rule that any command in the line trips.
 *
 * Commands are examined in the order they would run, and the rules in the order
 * they are declared — so a --force push is caught by the unconditional refusal
 * before it reaches the gate, which is what the ordering in RULES is for.
 *
 * Rule evaluation lives here rather than in dispatch.js so it can be tested
 * without a gate, a state directory, or a hook payload. What dispatch adds is
 * the consent token, not the decision about which rule applies.
 *
 * @param {string} commandLine
 * @returns {{rule: Rule, command: import('./command-parse.js').ParsedCommand}|null}
 */
export function select(commandLine) {
  for (const command of parse(commandLine)) {
    for (const rule of RULES) {
      if (matchesRule(rule, command)) return { rule, command };
    }
  }
  return null;
}

/**
 * Every rule any command in the line trips, in the order `select` would find
 * them.
 *
 * `select` stops at the first hit, and that was enough while the first hit was
 * the whole answer. It is not once a gated hit can be allowed: in
 * `git push && gh issue comment 1 -b x` the push is found first, and a valid
 * token — or a push outside podman-desktop — let the comment run with it,
 * though the comment is denied in podman-desktop.
 *
 * @param {string} commandLine
 * @returns {Array<{rule: Rule, command: import('./command-parse.js').ParsedCommand}>}
 */
export function selectAll(commandLine) {
  const hits = [];
  for (const command of parse(commandLine)) {
    const rule = RULES.find((candidate) => matchesRule(candidate, command));
    if (rule) hits.push({ rule, command });
  }
  return hits;
}
