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

// Tests for lib/hooks/pdkit-args.js: a command read as the pdkit it starts,
// and the command and action pdkit reads from its words.
//
// The gate reads a pdkit command for one purpose: pdkit's own writes, in a
// command an automation would run later, are refused (deferred.js). A reading
// that differs from pdkit's own is a write let through under the name of a
// command that writes nothing, so the words are read by lib/argv.js, the
// function lib/cli.js dispatches on, and these cases pin what pdkit does with
// a flag in front of its command or between it and its action. What the shell,
// or a program in front, decides when the command runs is not read as written:
// the reading stops there, and says why.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parseArgs } from '../lib/argv.js';
import { parseArgs as cliParseArgs } from '../lib/cli.js';
import { parse } from '../lib/hooks/command-parse.js';
import { NAMES, pdkitCall } from '../lib/hooks/pdkit-args.js';

/** What the gate reads of the first command of a line that starts pdkit; null when none does. */
const read = (line) => parse(line).map(pdkitCall).find(Boolean) ?? null;

/** The command and action, for the cases where nothing else matters. */
const named = (line) => {
  const call = read(line);
  return call && [call.name, call.action];
};

describe('which command starts pdkit', () => {
  test('by its name, by a path to bin/pdkit, in any case, and as the link and the batch file it is installed under', () => {
    for (const line of [
      'pdkit publish --issue 1',
      '/opt/plugins/opencode-pdkit/bin/pdkit publish --issue 1',
      './bin/pdkit publish --issue 1',
      '../opencode-pdkit/bin/pdkit publish --issue 1',
      // A file system that ignores case runs it under any spelling.
      'PDKIT publish --issue 1',
      'pdkit.cmd publish --issue 1',
      "'pdkit' publish --issue 1",
    ]) {
      assert.deepEqual(named(line), ['publish', undefined], line);
    }
    assert.deepEqual([...NAMES], ['pdkit', 'pdkit.cmd']);
  });

  test('as the script node runs, past the options node takes', () => {
    for (const line of [
      'node bin/pdkit gate open --issue 1',
      'node /opt/plugins/opencode-pdkit/bin/pdkit gate open --issue 1',
      'nodejs bin/pdkit gate open --issue 1',
      'NODE bin/PDKIT gate open --issue 1',
      'node --no-warnings bin/pdkit gate open --issue 1',
      'node --import ./register.js bin/pdkit gate open --issue 1',
      'node --import=./register.js bin/pdkit gate open --issue 1',
      'node -r ./register.cjs bin/pdkit gate open --issue 1',
      'node --env-file .env --title worker bin/pdkit gate open --issue 1',
      'node -- bin/pdkit gate open --issue 1',
    ]) {
      const call = read(line);
      assert.deepEqual(call && [call.name, call.action], ['gate', 'open'], line);
      assert.match(call.script, /bin\/pdkit$/i, line);
    }
    assert.equal(read('pdkit gate open').script, null, 'started by its name, there is no script');
  });

  test('behind what the parser takes off: env, sudo, a shell, npx, a chain, a subshell', () => {
    for (const line of [
      'env PDKIT_HOME=/tmp/home pdkit publish',
      'sudo -u someone pdkit publish',
      'nohup timeout 600 pdkit publish',
      'sh -c "pdkit publish"',
      "bash -lc 'pdkit publish'",
      "env -S 'pdkit publish'",
      'npx pdkit publish',
      'npm test && pdkit publish',
      '(cd /tmp && pdkit publish)',
    ]) {
      assert.deepEqual(named(line), ['publish', undefined], line);
    }
  });

  test('no other program, nor node running anything but a script that is pdkit', () => {
    for (const line of [
      'pdkitx publish',
      'opencode-pdkit publish',
      'git push origin main',
      'node build.js publish',
      'node bin/pdkit-helper.js publish',
      // Code given on the line, a check, the test runner, a package script, the REPL.
      'node -e "require(1)" bin/pdkit publish',
      'node --eval=1 bin/pdkit publish',
      'node -p 1 bin/pdkit publish',
      'node -c bin/pdkit publish',
      'node --test bin/pdkit',
      'node --run publish',
      'node -i',
      'node',
      'echo pdkit publish',
    ]) {
      assert.equal(read(line), null, line);
    }
  });
});

describe('the command and the action, read as pdkit reads them', () => {
  test('flags before the command and between it and the action', () => {
    assert.deepEqual(named('pdkit --repo /tmp/clone gate open --issue 1'), ['gate', 'open']);
    assert.deepEqual(named('pdkit gate --issue 1 open --branch DESKTOP-1/x'), ['gate', 'open']);
    assert.deepEqual(named('pdkit pr --issue 1 reply 12 --thread T --body b.md'), ['pr', 'reply']);
    assert.deepEqual(named('pdkit --json=1 publish --issue 1'), ['publish', undefined]);
  });

  // pdkit gives a flag the word after it, whatever that word is: `--json
  // gate open` runs `pdkit open`, with `gate` for --json, and `gate --kind
  // open` runs `pdkit gate` with no action. Neither writes; the gate reads
  // them as pdkit will run them.
  test('a flag takes the word after it as its value, a command word included', () => {
    assert.deepEqual(named('pdkit --json gate open --issue 1 --branch DESKTOP-1/x'), ['open', undefined]);
    assert.deepEqual(named('pdkit gate --kind open --issue 1'), ['gate', undefined]);
    assert.deepEqual(named('pdkit --version publish'), [undefined, undefined]);
    assert.deepEqual(named('pdkit'), [undefined, undefined]);
  });

  test('every word as written: nothing is unread', () => {
    assert.equal(read('pdkit pr reply 12 --thread T --body b.md').unread, null);
    assert.equal(read('node bin/pdkit pr reply 12').unread, null);
  });

  // The function lib/cli.js dispatches on, not a copy of it.
  test('lib/cli.js reads its arguments with the same function', () => {
    assert.equal(cliParseArgs, parseArgs);
  });
});

describe('what the shell, or a program in front, decides when the command runs', () => {
  test('a word the shell fills in stops the reading there, and says so', () => {
    const action = read('pdkit pr "$ACTION" 12 --thread T --body b.md');
    assert.deepEqual([action.name, action.action], ['pr', undefined]);
    assert.match(action.unread, /^the shell fills in \$ACTION when the command runs/);

    for (const line of ['pdkit "$COMMAND" --issue 1', 'pdkit $(echo publish) --issue 1', 'pdkit --repo "$CLONE" publish', 'pdkit pr* reply 12']) {
      const call = read(line);
      assert.deepEqual([call.name, call.action], [undefined, undefined], line);
      assert.match(call.unread, /^the shell fills in /, line);
    }
  });

  // What is read before the first such word stands: `next "$N"` is `next`,
  // and `pr list --issue "$N"` is `pr list`.
  test('what comes before it is read', () => {
    const next = read('pdkit next "$ISSUE"');
    assert.deepEqual([next.name, next.action], ['next', undefined]);
    assert.notEqual(next.unread, null);

    const list = read('pdkit pr list --issue "$ISSUE"');
    assert.deepEqual([list.name, list.action], ['pr', 'list']);
  });

  test('which script node runs, filled in, or a word in front of it', () => {
    for (const line of ['node "$PDKIT" publish', 'node --require "$HOOK" bin/pdkit publish', 'node $NODE_OPTIONS bin/pdkit publish']) {
      const call = read(line);
      assert.ok(call, line);
      assert.deepEqual([call.name, call.action], [undefined, undefined], line);
      assert.match(call.unread, /^the shell fills in .* when the command runs, so the gate cannot tell which script node runs/, line);
    }
  });

  // xargs adds arguments, or puts them in place of a word with -I; find
  // -exec and parallel the same. Under one of them, inside a shell it starts
  // as much as directly, no word of pdkit's is certain.
  test('arguments a program in front adds or substitutes', () => {
    for (const [line, program] of [
      ['echo reply | xargs pdkit pr', 'xargs'],
      ['xargs -I{} pdkit pr {} 12', 'xargs'],
      ['find . -name "*.md" -exec pdkit pr reply 12 --body {} \\;', 'find'],
      ["xargs -I{} sh -c 'pdkit pr {} 12'", 'xargs'],
      ['parallel pdkit pr ::: reply', 'parallel'],
    ]) {
      const call = read(line);
      assert.ok(call, line);
      assert.deepEqual([call.name, call.action], [undefined, undefined], line);
      assert.match(call.unread, new RegExp(`^${program} adds arguments of its own`), line);
    }
  });
});
