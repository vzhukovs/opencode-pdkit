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

// Source read as code, for the suites that read the plugin's own modules:
// test/invariants.test.js for their imports, test/pdkit-writes.test.js for
// the calls that write upstream.
//
// Outside `test/*.test.js`, so the runner does not collect it as a suite.

/**
 * Source with comments, template text and regex bodies blanked, and quoted
 * strings kept — the strings are where the specifiers are.
 *
 * A pair of regular expressions is enough for finding a file name in code but
 * not for finding imports: `templates/*.md` in a line comment opens a block
 * comment for it, and the imports below that line vanish. This walks the
 * source once and knows which of the four it is in. Newlines are kept, so `^`
 * still means the start of a line.
 *
 * @param {string} source
 * @returns {string}
 */
export function lexed(source) {
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  // After one of these, `/` starts a regular expression rather than dividing.
  const beforeRegex = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await))\s*$/;
  // One entry per open `${`: how many `{` inside it are still open.
  const templates = [];
  let out = '';
  let i = 0;

  const template = () => {
    // From just after a backtick or a closing `}`, to the end of the text or
    // the next `${`.
    let text = '';
    while (i < source.length && source[i] !== '`' && !(source[i] === '$' && source[i + 1] === '{')) {
      if (source[i] === '\\') text += source[i++];
      text += source[i++] ?? '';
    }
    out += blank(text);
    if (source[i] === '`') out += source[i++];
    else if (i < source.length) {
      out += '${';
      i += 2;
      templates.push(0);
    }
  };

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];

    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (char === "'" || char === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== char && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
      out += source.slice(i, j + 1);
      i = j + 1;
    } else if (char === '`') {
      out += char;
      i += 1;
      template();
    } else if (char === '/' && beforeRegex.test(out)) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length && source[j] !== '\n' && (inClass || source[j] !== '/')) {
        if (source[j] === '\\') j += 1;
        else if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        j += 1;
      }
      out += `/${blank(source.slice(i + 1, j))}/`;
      i = j + 1;
    } else if (templates.length > 0 && char === '{') {
      templates[templates.length - 1] += 1;
      out += char;
      i += 1;
    } else if (templates.length > 0 && char === '}') {
      out += char;
      i += 1;
      if (templates[templates.length - 1] === 0) {
        templates.pop();
        template();
      } else templates[templates.length - 1] -= 1;
    } else {
      out += char;
      i += 1;
    }
  }

  return out;
}
