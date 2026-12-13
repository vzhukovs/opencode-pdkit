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

// How pdkit reads its arguments: a command, the positional arguments after
// it, and flags.
//
// One reading, for the two that need it: lib/cli.js, which dispatches on it,
// and the gate, which reads a pdkit command an automation would run later as
// pdkit will run it (lib/hooks/pdkit-args.js). Two readings of one line would
// differ somewhere, and there a write would pass for a command that writes
// nothing.
//
// Pure: no I/O.

/**
 * Split argv into a command, positional arguments, and flags.
 *
 * @param {string[]} argv
 * @returns {{command: string|undefined, args: string[], flags: Record<string, string|boolean|Array<string|boolean>>}}
 */
export function parseArgs(argv) {
  const args = [];
  const flags = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('-')) {
      args.push(token);
      continue;
    }
    const [name, inlineValue] = token.replace(/^--?/, '').split('=');

    // A flag typed twice used to keep the second one silently. For a flag that
    // takes one value that is a typo either way; for one that takes several —
    // `--requirement R1 --requirement R2` — it dropped half of what was asked
    // for and reported success. Repeats collect into a list, and a command that
    // wants one value sees something that is not a string and says so.
    const add = (value) => {
      if (!(name in flags)) flags[name] = value;
      else if (Array.isArray(flags[name])) flags[name].push(value);
      else flags[name] = [flags[name], value];
    };

    if (inlineValue !== undefined) {
      add(inlineValue);
    } else if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
      add(argv[i + 1]);
      i += 1;
    } else {
      add(true);
    }
  }

  return { command: args.shift(), args, flags };
}
