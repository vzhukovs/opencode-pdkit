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

// A `gh api` call's arguments, read the way gh reads them: the method it is
// sent with, the fields and the body that go with it, and the endpoint. The
// rule in rules.js that gates a write through the API stands on these
// readings; deciding is its.
//
// gh parses its options with pflag, and each reading here is one pflag makes
// that the text alone does not show:
//
//   - a short option may stand in a cluster with others: `-iX DELETE` is
//     `-i -X DELETE`, and `-if title=x` a field, where a rule that looked for
//     a word starting with `-X` or `-f` saw neither;
//   - a short option's value may follow it in the same word, `-XDELETE`,
//     `-X=DELETE`, `-ftitle=x`;
//   - an option given twice keeps its last value: `-X GET -X DELETE` deletes;
//   - an option that takes a value takes the next word whatever it starts
//     with: in `--jq -XDELETE`, -XDELETE is a jq filter.
//
// And what gh makes of them: with no method named, a field or a body sends
// the call as a POST; with GET named, the fields are its query string.
//
// An option this table does not know is read as one that takes no value,
// standing alone or in a cluster, so the words after it are still read: a
// later gh's flag can make the reading see more options than there are, never
// fewer.

/** The short options of gh api that take a value, and the long name each stands for. */
const SHORT_VALUED = { X: 'method', f: 'raw-field', F: 'field', H: 'header', p: 'preview', q: 'jq', t: 'template' };

/** The long options of gh api that take a value. */
const LONG_VALUED = ['method', 'raw-field', 'field', 'header', 'preview', 'jq', 'template', 'input', 'cache', 'hostname'];

/**
 * A gh api call as gh reads it.
 *
 * `method` is the last one named, as written, or null when none is: gh then
 * sends a GET, or a POST when a field or a body goes with it. `fields` are
 * the values of -f, -F, --raw-field and --field; `input` is the file
 * --input names, the request's body. `endpoint` is the first word that is
 * not an option or an option's value.
 *
 * @typedef {object} ApiCall
 * @property {string|null} method
 * @property {string[]} fields
 * @property {string|null} input
 * @property {string|null} endpoint
 */

/**
 * @param {import('./command-parse.js').ParsedCommand} command  `gh api …`
 * @returns {ApiCall}
 */
export function apiCall(command) {
  const words = command.args.slice(1);
  /** @type {ApiCall} */
  const call = { method: null, fields: [], input: null, endpoint: null };
  const set = (name, value) => {
    if (value === null) return;
    if (name === 'method') call.method = value;
    else if (name === 'raw-field' || name === 'field') call.fields.push(value);
    else if (name === 'input') call.input = value;
  };

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];

    if (word === '--') {
      call.endpoint ??= words[index + 1] ?? null;
      break;
    }

    if (word.startsWith('--')) {
      const at = word.indexOf('=');
      const name = word.slice(2, at === -1 ? undefined : at);
      if (!LONG_VALUED.includes(name)) continue;
      if (at !== -1) set(name, word.slice(at + 1));
      else {
        set(name, words[index + 1] ?? null);
        index += 1;
      }
      continue;
    }

    if (word.startsWith('-') && word.length > 1) {
      // A cluster: each letter an option, until one that takes a value, which
      // takes the rest of the word, `=` dropped, or the next word.
      for (let at = 1; at < word.length; at += 1) {
        const name = SHORT_VALUED[word[at]];
        if (name === undefined) continue;
        const rest = word.slice(at + 1).replace(/^=/, '');
        if (rest !== '') set(name, rest);
        else {
          set(name, words[index + 1] ?? null);
          index += 1;
        }
        break;
      }
      continue;
    }

    call.endpoint ??= word;
  }

  return call;
}
