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

// Turning a raw shell command string into the list of commands that will
// actually run.
//
// This is the load-bearing module of the whole safety story, because nothing
// before the gate reads the command: the plugin hands it every call that
// carries one (opencode/server.js), as Claude Code's PreToolUse matcher only
// ever saw the tool name "Bash". Every deny decision is made from what this
// function returns.
//
// What it must survive:
//
//   FOO=bar git push                leading assignments
//   npm test && git push            operators: && || ; | & newline
//   echo $(git push)                substitutions: $() and backticks
//   sudo git push / env git push    wrapper programs
//   git   push                      whitespace
//   'git' push / "git" push         quoted argv[0]
//   (git push)                      subshells
//   /usr/bin/git push               a program named by path
//   bash -c 'git push' / eval …     a command line another program runs
//   if git push; then …             the shell's keywords
//   git push origin "$B"            a word the shell fills in
//
// A miss here is not a cosmetic bug: it is a push to someone else's repository
// with no gate and no confirmation, and no error message anywhere. Hence
// test/command-parse.test.js, and hence the wrapper handling lives here rather
// than in a list of patterns that has to be guessed ahead of time. What each
// program does with its arguments — which of them is a command — is
// lib/hooks/runners.js's; reading the shell's grammar is this module's.
//
// The parser errs towards seeing MORE commands than bash would run. Reporting a
// command inside a substitution that never executes costs one refusal the user
// can work around; missing one costs an unreviewed push. Only one of those two
// errors is recoverable. What it cannot read at all — a program the shell fills
// in, a shell reading its commands from a pipe — it says so on the command, as
// `unread`, for the rules to refuse.

import { options, runnerOf, shellRuns, WRAPPERS as RUNNING } from './runners.js';

/**
 * Programs that wrap and re-exec another command, the words after their
 * options being that command: `sudo git push` has to reach the gate as a push.
 *
 * The list is deliberately of *programs*, not of intentions. A wrapper does not
 * have to be typed by anyone: a hook installed for an unrelated project can
 * rewrite commands in this one. A plugin in Open Code's global config runs in
 * every project, and a plugin's execute.before can change a call's input
 * before the gate reads it, as Open Code's own input repair does; Claude
 * Code's hooks on the Bash tool were global too. So the question this module
 * answers is never "did somebody mean to wrap it" but "what is going to run".
 * The rows, and the other ways a program runs a command, are in runners.js.
 */
export const WRAPPERS = RUNNING;

/** How deep to follow a command line inside another before refusing to read on. */
const MAX_DEPTH = 8;

/**
 * A here-document whose delimiter is quoted: `<<'EOF'`, `<<"EOF"`, `<<\EOF`,
 * and the `<<-` variant of each.
 *
 * Only the quoted spellings, and the distinction is bash's rather than a guess.
 * With a quoted delimiter the body is passed through with no expansion of any
 * kind — no `$(...)`, no backticks, no parameters — so nothing written in it
 * can become a command. With an unquoted delimiter the body IS expanded, and it
 * therefore stays in the scan.
 */
const QUOTED_HEREDOC = /^-?\s*(?:'([^']*)'|"([^"]*)"|\\(\S+))/;

/** `FOO=bar` in the leading position is an assignment, not a program. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** A variable's name, as the shell takes one. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Builtins that set, export or remove a variable for the commands after them. */
const DECLARATIONS = ['export', 'declare', 'typeset', 'readonly', 'local', 'unset'];

/**
 * Characters that end a command outside quotes.
 *
 * Parentheses are in the list because `(git push)` is a subshell: without them
 * the program would parse as "(git" and match no rule at all.
 */
const SEPARATORS = '\n;&|()';

/** The one-character escapes of ANSI-C quoting, `$'…'`. */
const ANSI_C = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };

/**
 * Which words of a command the shell fills in when it runs: a parameter, a
 * substitution, arithmetic, a pattern it expands. `supplied` names the program
 * in front — xargs, parallel, find -exec — that adds arguments of its own.
 *
 * @typedef {object} Filled
 * @property {boolean} program
 * @property {boolean[]} globals       one per global
 * @property {boolean[]} args          one per argument
 * @property {boolean[]} assignments   one per assignment
 * @property {string|null} supplied
 */

/**
 * One command that will actually run, after the shell's disguises are removed.
 *
 * `program` is the basename with wrappers and quoting stripped, so
 * `/usr/bin/git`, `'git'`, `git.exe` and `sudo git` all arrive as `git` —
 * matching the raw text would let each of those past — and a dashed
 * `git-push` arrives as `git` with `push` its first argument, as git runs it.
 * `wrappers` is kept rather than discarded
 * because a refusal that names `sudo git push` is easier to act on than one
 * naming `git push`; a command a string runs carries the program and the
 * option it came through, `bash -c`.
 *
 * `assignments` are the variables the command is given in front of it, a
 * wrapper's and a shell's that runs it among them: what git reads its
 * configuration from can be set there (lib/hooks/resolve.js).
 *
 * A word the shell fills in is kept as written — `$B`, `$(git branch
 * --show-current)` — and marked in `filled`. `unread` says why the parser
 * could not read what the command runs, when it could not. `chdir`, present
 * only when a wrapper in front runs the command in another directory, is that
 * directory as written, or null when the shell fills it in.
 *
 * @typedef {object} ParsedCommand
 * @property {string} program        argv[0] after unquoting and unwrapping
 * @property {string[]} args
 * @property {string} raw            the segment as written
 * @property {string[]} wrappers     wrappers stripped, outermost first
 * @property {string[]} globals      options written before the subcommand, as written
 * @property {string[]} assignments  `NAME=value` written in front of the program, quotes removed
 * @property {Filled} [filled]
 * @property {string} [unread]
 * @property {string|null} [chdir]
 */

/**
 * Options a program accepts before its subcommand, and which of them take a
 * value as the next word.
 *
 * Every rule matches on an argument prefix — `git push`, `gh pr create` — and
 * `git -C /elsewhere push` has `-C` where the prefix expects `push`. Until this
 * table existed that line matched no rule at all: a push with no gate, the
 * failure this module exists to prevent, spelled with one option in front.
 * `git -c key=value push` and `gh -R owner/repo pr create` were the same hole.
 *
 * Stripped into `globals` rather than dropped, because they say WHERE the
 * command acts, and the gate needs that: `-C`, `--git-dir` and `-R` move a
 * command into a repository the working directory says nothing about.
 *
 * An option not listed here is still skipped, as a bare flag. The error that
 * leaves is an unknown option followed by a value, read as the subcommand — so
 * every value-taking option git documents is listed.
 */
const GLOBAL_OPTIONS = {
  git: ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix'],
  gh: ['-R', '--repo'],
};

/**
 * A word of a command, and whether any of it came from inside quotes.
 *
 * `quoted` is what separates a command from a string that mentions one:
 * `git commit -m "git push"` contains those two words and runs no push. The
 * flag travels with the token because by the time the segment is assembled the
 * quotes are gone.
 *
 * `firstQuoted` is where in `text` the quoted part begins, because the shell
 * reads `NAME="a b"` as an assignment and `"NAME=a b"` as a word. `filled` is
 * whether the shell fills in or expands any of it; `redirect`, an operator
 * such as `>` or `2>&`, whose target is the next token; `procsub`, a process
 * substitution, `<(…)`.
 *
 * @typedef {object} Token
 * @property {string} text
 * @property {boolean} quoted       any part of it came from inside quotes
 * @property {number} firstQuoted   index in `text` of the first character from inside quotes; -1 for none
 * @property {boolean} filled
 * @property {boolean} [redirect]
 * @property {boolean} [procsub]
 */

/**
 * What the commands of a line take from the command that runs it — a shell
 * whose -c string it is, eval — and from the wrappers in front: the variables,
 * the directory, the program that adds arguments.
 *
 * @typedef {object} Outer
 * @property {string[]} wrappers
 * @property {string[]} assignments
 * @property {boolean[]} filledAssignments
 * @property {string|null|undefined} chdir
 * @property {string|null} supplier
 */

/** @type {Outer} */
const ROOT = { wrappers: [], assignments: [], filledAssignments: [], chdir: undefined, supplier: null };

/**
 * Whether a word is an assignment as the shell reads one: a name and `=`
 * written unquoted, the value after them quoted or not.
 *
 * Asking only whether any of the word was quoted read `FOO="a b"` as a
 * program, with the command behind it as its arguments: `FOO="a b" git push`
 * matched no rule.
 *
 * @param {Token} token
 * @returns {boolean}
 */
function isAssignment(token) {
  if (!ASSIGNMENT.test(token.text)) return false;
  return token.firstQuoted === -1 || token.firstQuoted > token.text.indexOf('=');
}

/**
 * Last path component. `/usr/bin/git push` has to match the same rules as
 * `git push`; comparing the token as written would let a full path through.
 *
 * @param {string} value
 * @returns {string}
 */
function basename(value) {
  const cut = value.lastIndexOf('/');
  return cut === -1 ? value : value.slice(cut + 1);
}

/**
 * The program a word names: its last path component, without the `.exe` a
 * Windows shell finds it by — `git.exe push` runs git.
 *
 * @param {string} value
 * @returns {string}
 */
function programName(value) {
  return basename(value).replace(/\.exe$/i, '');
}

/**
 * Skip past a `$(...)` substitution — or `<(…)`, `>(…)`, which run a command
 * the same way — recording what is inside it.
 *
 * @param {string} line
 * @param {number} at     index of the `$`, `<` or `>`
 * @param {string[]} nested
 * @returns {number} index just past the closing parenthesis
 */
function captureParenthesis(line, at, nested) {
  let depth = 0;
  let i = at + 1;

  for (; i < line.length; i += 1) {
    if (line[i] === '(') depth += 1;
    else if (line[i] === ')') {
      depth -= 1;
      if (depth === 0) break;
    }
  }

  // `$(( ... ))` is arithmetic, not a command. Descending into it would produce
  // noise like a program named "1+2".
  if (line[at + 2] !== '(') nested.push(line.slice(at + 2, i));

  return i + 1;
}

/**
 * Skip past a backtick substitution, recording what is inside it.
 *
 * @param {string} line
 * @param {number} at     index of the opening backtick
 * @param {string[]} nested
 * @returns {number} index just past the closing backtick
 */
function captureBacktick(line, at, nested) {
  const close = line.indexOf('`', at + 1);
  const end = close === -1 ? line.length : close;
  nested.push(line.slice(at + 1, end));
  return end + 1;
}

/**
 * The substitutions inside text that is not itself scanned: what `${…}` holds.
 *
 * @param {string} text
 * @param {string[]} nested
 */
function substitutionsIn(text, nested) {
  for (let i = 0; i < text.length; ) {
    if (text[i] === '$' && text[i + 1] === '(') i = captureParenthesis(text, i, nested);
    else if (text[i] === '`') i = captureBacktick(text, i, nested);
    else i += 1;
  }
}

/**
 * Where a `$` expansion that starts at `at` ends, or null when the `$` is a
 * character of the word: a substitution `$(…)`, arithmetic `$((…))` and
 * `$[…]`, a parameter `${…}`, `$NAME`, `$1`, `$@` and the other special ones.
 *
 * @param {string} line
 * @param {number} at
 * @param {string[]} nested
 * @returns {number|null}
 */
function expansionEnd(line, at, nested) {
  const next = line[at + 1];
  if (next === undefined) return null;
  if (next === '(') return Math.min(captureParenthesis(line, at, nested), line.length);
  if (next === '{') {
    let depth = 0;
    let i = at + 1;
    for (; i < line.length; i += 1) {
      if (line[i] === '{') depth += 1;
      else if (line[i] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    substitutionsIn(line.slice(at + 2, i), nested);
    return Math.min(i + 1, line.length);
  }
  if (next === '[') {
    const close = line.indexOf(']', at + 2);
    return close === -1 ? line.length : close + 1;
  }
  if (/[A-Za-z_]/.test(next)) {
    let i = at + 2;
    while (i < line.length && /[A-Za-z0-9_]/.test(line[i])) i += 1;
    return i;
  }
  if (/[0-9@*#?$!-]/.test(next)) return at + 2;
  return null;
}

/**
 * The text of ANSI-C quoting, `$'…'`, decoded as bash decodes it: `$'\x67it'`
 * is `git`. Read as written, a program spelled in escapes matched no rule.
 *
 * @param {string} line
 * @param {number} from  just past the opening quote
 * @returns {{text: string, end: number}}  `end`: just past the closing quote
 */
function ansiC(line, from) {
  let text = '';
  let i = from;

  while (i < line.length && line[i] !== "'") {
    if (line[i] !== '\\' || i + 1 >= line.length) {
      text += line[i];
      i += 1;
      continue;
    }
    const c = line[i + 1];
    let match;
    if (Object.hasOwn(ANSI_C, c)) {
      text += ANSI_C[c];
      i += 2;
    } else if ((match = /^[0-7]{1,3}/.exec(line.slice(i + 1, i + 4)))) {
      text += String.fromCharCode(Number.parseInt(match[0], 8));
      i += 1 + match[0].length;
    } else if (c === 'x' && (match = /^[0-9a-fA-F]{1,2}/.exec(line.slice(i + 2, i + 4)))) {
      text += String.fromCharCode(Number.parseInt(match[0], 16));
      i += 2 + match[0].length;
    } else if ((c === 'u' || c === 'U') && (match = (c === 'u' ? /^[0-9a-fA-F]{1,4}/ : /^[0-9a-fA-F]{1,8}/).exec(line.slice(i + 2, i + 10)))) {
      const point = Number.parseInt(match[0], 16);
      text += point <= 0x10ffff ? String.fromCodePoint(point) : '';
      i += 2 + match[0].length;
    } else if (c === 'c' && i + 2 < line.length) {
      text += String.fromCharCode(line.charCodeAt(i + 2) & 0x1f);
      i += 3;
    } else {
      text += `\\${c}`;
      i += 2;
    }
  }

  return { text, end: i + 1 };
}

/**
 * The quoted here-document delimiters one line opens, in the order it opens
 * them.
 *
 * Quote tracking mirrors `scan`: a `<<` inside quotes is text, so writing the
 * sequence inside a string cannot talk this module out of looking at the lines
 * that follow. Nor can a comment: the shell opens no here-document there, and
 * runs the lines after it. `<<<` is a here-string, takes no body, and is
 * deliberately not matched.
 *
 * @param {string} line
 * @returns {string[]}
 */
function heredocDelimiters(line) {
  /** @type {string[]} */
  const found = [];
  let i = 0;

  while (i < line.length) {
    const ch = line[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const close = line.indexOf(ch, i + 1);
      i = close === -1 ? line.length : close + 1;
      continue;
    }

    if (ch === '#' && (i === 0 || /[\s;&|()]/.test(line[i - 1]))) break;

    // `<<<` is a here-string. Checked on both sides: seen from its second `<`
    // it reads as a `<<` whose delimiter is the here-string's own word.
    if (ch === '<' && line[i + 1] === '<' && line[i + 2] !== '<' && line[i - 1] !== '<') {
      const match = QUOTED_HEREDOC.exec(line.slice(i + 2));
      if (match) {
        found.push(match[1] ?? match[2] ?? match[3]);
        i += 2 + match[0].length;
        continue;
      }
    }

    i += 1;
  }

  return found;
}

/**
 * Whether a line runs a shell that reads its commands from its standard
 * input — no -c string, no script — so that a here-document it opens is the
 * shell's commands, not data.
 *
 * @param {string} line
 * @returns {boolean}
 */
function feedsShell(line) {
  return scan(line).segments.some(({ tokens }) => {
    const { words } = splitRedirections(tokens);
    return words.some((word, index) => runnerOf(programName(word.text), word.filled)?.kind === 'shell' && shellRuns(words.slice(index)).stdin);
  });
}

/**
 * Drop the body of every here-document that has a quoted delimiter, unless a
 * shell on the line reads it as its commands.
 *
 * Found three times on the first multi-slice live run, each time on a file
 * being written with `cat > f <<'EOF'`: the text on its way into the file
 * quoted this repository's own rules, backticks and all, and the backticks were
 * read as command substitution. The plan was refused for containing the rule
 * that says not to do the thing.
 *
 * Only the BODY goes. The line that opens the heredoc is still scanned, so
 * `cat <<'EOF' && git push` still reaches the gate as a push, and an unquoted
 * `<<EOF` — whose body bash really does expand — is untouched. So is the body a
 * shell reads, `bash <<'EOF'`: dropped, every command in it went through.
 *
 * The terminator is a line whose trimmed content is the delimiter; trimming
 * covers the tab-stripping `<<-` does. An unterminated heredoc runs to the end
 * of the input, which is what bash does with it too.
 *
 * @param {string} commandLine
 * @returns {string}
 */
function withoutQuotedHeredocBodies(commandLine) {
  if (!commandLine.includes('<<')) return commandLine;

  const lines = commandLine.split('\n');
  /** @type {string[]} */
  const kept = [];

  for (let index = 0; index < lines.length; index += 1) {
    kept.push(lines[index]);

    const delimiters = heredocDelimiters(lines[index]);
    if (delimiters.length === 0 || feedsShell(lines[index])) continue;

    // Several on one line (`cat <<'A' <<'B'`) consume their bodies in order.
    for (const delimiter of delimiters) {
      index += 1;
      while (index < lines.length && lines[index].trim() !== delimiter) index += 1;
      // The terminator goes with the body: alone on its line it would parse as
      // a program named after the delimiter.
    }
  }

  return kept.join('\n');
}

/**
 * A segment of a line: its text, its tokens, and whether its standard input
 * is the pipe from the command before it.
 *
 * @typedef {{raw: string, tokens: Token[], piped: boolean}} Segment
 */

/**
 * Split a line into segments of tokens, collecting substitutions to be parsed
 * separately.
 *
 * Quoting is tracked rather than stripped by regex, because the difference
 * between `git push` and `git commit -m "git push"` is exactly the difference
 * between a command and a string that mentions one. So is what the shell fills
 * in: kept in the word as written, and marked. `taint` is for a line that is
 * the text of a word another shell filled in — `bash -c "git push '$B'"` —
 * where whatever was filled in stays filled in, in quotes or not.
 *
 * @param {string} line
 * @param {boolean} [taint]
 * @returns {{segments: Segment[], nested: string[]}}
 */
function scan(line, taint = false) {
  /** @type {Segment[]} */
  const segments = [];
  /** @type {string[]} */
  const nested = [];
  /** @type {Token[]} */
  let tokens = [];
  /** @type {(Token & {lastBare: boolean, bracket: boolean, brace: boolean, list: boolean})|null} */
  let current = null;
  let start = 0;
  let piped = false;
  let i = 0;

  const open = () => {
    current ??= { text: '', quoted: false, firstQuoted: -1, filled: false, lastBare: false, bracket: false, brace: false, list: false };
    return current;
  };

  const put = (text, quoted, filled = false) => {
    const token = open();
    if (quoted && token.firstQuoted === -1) token.firstQuoted = token.text.length;
    token.text += text;
    if (quoted) token.quoted = true;
    if (filled) token.filled = true;
    token.lastBare = !quoted;
  };

  // An unquoted character, and what it makes of a pattern the shell expands:
  // a glob, a bracket expression, a brace expansion — `{a,b}`, `{1..3}`, not
  // gh's `{owner}`.
  const bare = (ch) => {
    const token = open();
    if (ch === '*' || ch === '?') token.filled = true;
    else if (ch === '[') token.bracket = true;
    else if (ch === ']' && token.bracket) token.filled = true;
    else if (ch === '{') token.brace = true;
    else if (token.brace && (ch === ',' || (ch === '.' && line[i + 1] === '.'))) token.list = true;
    else if (ch === '}' && token.brace && token.list) token.filled = true;
    put(ch, false);
  };

  const endToken = () => {
    if (current === null) return;
    const { text, quoted, firstQuoted, procsub } = current;
    const filled = current.filled || (taint && /[$`]/.test(text));
    tokens.push({ text, quoted, firstQuoted, filled, ...(procsub ? { procsub } : {}) });
    current = null;
  };

  const operator = (text) => tokens.push({ text, quoted: false, firstQuoted: -1, filled: false, redirect: true });

  const endSegment = (end) => {
    endToken();
    // `{` and `}` are grouping, not programs. Quoted braces are arguments and
    // stay.
    const kept = tokens.filter((token) => token.redirect || token.quoted || (token.text !== '{' && token.text !== '}'));
    if (kept.length > 0) segments.push({ raw: line.slice(start, end).trim(), tokens: kept, piped });
    tokens = [];
  };

  // Inside double quotes: a backslash escapes only what bash says it does, and
  // an expansion is still one.
  const doubleQuoted = (from) => {
    let j = from;
    put('', true);
    while (j < line.length && line[j] !== '"') {
      const c = line[j];
      if (c === '\\' && line[j + 1] === '\n') {
        j += 2;
      } else if (c === '\\' && j + 1 < line.length && '$`"\\'.includes(line[j + 1])) {
        put(line[j + 1], true);
        j += 2;
      } else if (c === '$' && expansionEnd(line, j, []) !== null) {
        const end = expansionEnd(line, j, nested);
        put(line.slice(j, end), true, true);
        j = end;
      } else if (c === '`') {
        const end = Math.min(captureBacktick(line, j, nested), line.length);
        put(line.slice(j, end), true, true);
        j = end;
      } else {
        put(c, true);
        j += 1;
      }
    }
    return j + 1;
  };

  while (i < line.length) {
    const ch = line[i];

    // A backslash and a newline join two lines into one.
    if (ch === '\\' && line[i + 1] === '\n') {
      i += 2;
      continue;
    }

    if (ch === '\\' && i + 1 < line.length) {
      put(line[i + 1], true);
      i += 2;
      continue;
    }

    if (ch === "'") {
      const close = line.indexOf("'", i + 1);
      const end = close === -1 ? line.length : close;
      put(line.slice(i + 1, end), true);
      i = end + 1;
      continue;
    }

    if (ch === '$' && line[i + 1] === "'") {
      const decoded = ansiC(line, i + 2);
      put(decoded.text, true);
      i = decoded.end;
      continue;
    }

    // `$"…"` is a string translated for the locale: a double-quoted one here.
    if (ch === '$' && line[i + 1] === '"') {
      i += 1;
      continue;
    }

    if (ch === '"') {
      i = doubleQuoted(i + 1);
      continue;
    }

    if (ch === '$' && expansionEnd(line, i, []) !== null) {
      const end = expansionEnd(line, i, nested);
      put(line.slice(i, end), false, true);
      i = end;
      continue;
    }

    if (ch === '`') {
      const end = Math.min(captureBacktick(line, i, nested), line.length);
      put(line.slice(i, end), false, true);
      i = end;
      continue;
    }

    // A process substitution runs a command, and its word is a file the shell
    // makes when the command runs.
    if ((ch === '<' || ch === '>') && line[i + 1] === '(') {
      const end = Math.min(captureParenthesis(line, i, nested), line.length);
      put(line.slice(i, end), false, true);
      open().procsub = true;
      i = end;
      continue;
    }

    // A redirection ends the word before it, as in the shell — `echo a>b`
    // writes `a` to b — unless that word is the descriptor it redirects,
    // `2>&1`. The operator is a token of its own, and its target the next.
    if (ch === '<' || ch === '>') {
      const fd = current !== null && current.firstQuoted === -1 && /^\d+$/.test(current.text) ? current.text : '';
      if (fd) current = null;
      else endToken();
      let op = ch;
      i += 1;
      if (ch === '<') {
        if (line[i] === '<') {
          op += '<';
          i += 1;
          if (line[i] === '<' || line[i] === '-') {
            op += line[i];
            i += 1;
          }
        } else if (line[i] === '>' || line[i] === '&') {
          op += line[i];
          i += 1;
        }
      } else {
        if (line[i] === '>') {
          op += '>';
          i += 1;
        }
        if (line[i] === '|' || line[i] === '&') {
          op += line[i];
          i += 1;
        }
      }
      operator(fd + op);
      continue;
    }

    if (ch === '&' && line[i + 1] === '>') {
      endToken();
      let op = '&>';
      i += 2;
      if (line[i] === '>') {
        op += '>';
        i += 1;
      }
      operator(op);
      continue;
    }

    // A comment runs to the end of its line. Read as words, what it says was
    // a command's arguments.
    if (ch === '#' && current === null) {
      while (i < line.length && line[i] !== '\n') i += 1;
      continue;
    }

    if (ch === ' ' || ch === '\t') {
      endToken();
      i += 1;
      continue;
    }

    if (SEPARATORS.includes(ch)) {
      endSegment(i);
      let run = '';
      while (i < line.length && (SEPARATORS.includes(line[i]) || line[i] === ' ' || line[i] === '\t')) {
        run += line[i];
        i += 1;
      }
      piped = run.replaceAll('||', '').includes('|');
      start = i;
      continue;
    }

    bare(ch);
    i += 1;
  }

  endSegment(line.length);

  return { segments, nested };
}

/**
 * A segment's words, and its redirections each with its target.
 *
 * @param {Token[]} tokens
 * @returns {{words: Token[], redirections: Array<{op: string, target: Token|null}>}}
 */
function splitRedirections(tokens) {
  /** @type {Token[]} */
  const words = [];
  /** @type {Array<{op: string, target: Token|null}>} */
  const redirections = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.redirect) {
      words.push(token);
      continue;
    }
    const next = tokens[index + 1];
    const target = next && !next.redirect ? next : null;
    if (target) index += 1;
    redirections.push({ op: token.text, target });
  }

  return { words, redirections };
}

/**
 * Where a command's standard input comes from: the pipe before it, or the
 * last redirection of descriptor 0 — a here-string, a here-document, a file, a
 * file the shell makes from a command.
 *
 * @param {Array<{op: string, target: Token|null}>} redirections
 * @param {boolean} piped
 * @returns {{from: 'pipe'|'string'|'document'|'file'|'substitution'|null, word?: Token|null}}
 */
function stdinOf(redirections, piped) {
  /** @type {{from: 'pipe'|'string'|'document'|'file'|'substitution'|null, word?: Token|null}} */
  let source = { from: piped ? 'pipe' : null };
  for (const { op, target } of redirections) {
    const fd = /^\d+/.exec(op)?.[0];
    if (fd !== undefined && fd !== '0') continue;
    const bareOp = op.slice(fd?.length ?? 0);
    if (bareOp === '<<<') source = { from: 'string', word: target };
    else if (bareOp === '<<' || bareOp === '<<-') source = { from: 'document' };
    else if (bareOp === '<' || bareOp === '<>') source = { from: target?.procsub ? 'substitution' : 'file' };
    else if (bareOp === '<&') source = { from: 'pipe' };
  }
  return source;
}

/**
 * Where a wrapper's command stands among its words, and what its options say:
 * a command line given as one of their values (`env -S`, `su -c`), the
 * directory the command runs in (`env -C`). Null when the program runs no
 * command this way: a subcommand that is not one of the row's (`pnpm test`).
 *
 * @param {import('./runners.js').Row} row
 * @param {Token[]} list
 * @param {number} i  the wrapper's word
 * @returns {{next: number, strings: Array<Token & {option: string}>, chdir: string|null|undefined}|null}
 */
function argvPlan(row, list, i) {
  /** @type {Array<Token & {option: string}>} */
  const strings = [];
  /** @type {string|null|undefined} */
  let chdir;

  const note = (seen, spec) => {
    for (const { name, value } of seen) {
      if (spec.strings?.includes(name) && value) strings.push({ ...value, option: name });
      if (spec.chdir?.includes(name)) chdir = value && !value.filled ? value.text : null;
    }
  };

  let { at, seen } = options(list, i + 1, row.values);
  note(seen, row);
  /** @type {{values?: string[], operands?: number, strings?: string[]}} */
  let spec = row;

  if (row.subcommands) {
    const sub = list[at]?.text;
    if (sub === undefined || !Object.hasOwn(row.subcommands, sub)) return null;
    spec = row.subcommands[sub];
    ({ at, seen } = options(list, at + 1, spec.values));
    note(seen, { strings: spec.strings, chdir: row.chdir });
  }

  // GNU getopt takes an option after an operand too: `su someone -c '…'`.
  for (let j = at; j < list.length; j += 1) {
    const { text } = list[j];
    for (const option of spec.strings ?? []) {
      if (text === option && j + 1 < list.length) strings.push({ ...list[j + 1], option });
      else if (option.startsWith('--') && text.startsWith(`${option}=`)) strings.push({ ...list[j], text: text.slice(option.length + 1), option });
    }
  }

  if (row.chdirOperand !== undefined) {
    const dir = list[at + row.chdirOperand];
    if (dir) chdir = dir.filled ? null : dir.text;
  }

  at += spec.operands ?? row.operands ?? 0;
  if (list[at]?.text === '--') at += 1;
  return { next: at, strings, chdir };
}

/**
 * The commands one segment runs, resolving assignments, keywords, wrappers
 * and the programs that run a command line of their own, and those command
 * lines, for parse() to read in turn.
 *
 * Several entries come back when a wrapper was stripped. The reason is that a
 * wrapper's options are its own grammar: `sudo -u someone git push` hides the
 * program two tokens further along than `nice -n10 git push` does. runners.js
 * knows the options of the wrappers it lists, which says where the program
 * stands; a table of every option of every wrapper goes stale silently, so
 * once a wrapper is in play every following bare token is treated as a
 * possible program as well. The cost is a few phantom commands nobody runs;
 * since the rules all require an argument prefix, phantoms match nothing in
 * practice. The alternative cost is missing the real one.
 *
 * A word the shell fills in, where the program stands, names no program the
 * gate can read: the command is marked `unread`. At a phantom's place it is
 * most likely an option's value, and is left alone.
 *
 * @param {Segment} segment
 * @param {Outer} outer
 * @returns {{commands: ParsedCommand[], lines: Array<{text: string, taint: boolean, outer: Outer}>}}
 */
function toCommands(segment, outer) {
  const { words, redirections } = splitRedirections(segment.tokens);
  /** @type {ParsedCommand[]} */
  const commands = [];
  /** @type {Array<{text: string, taint: boolean, outer: Outer}>} */
  const lines = [];
  /** @type {Set<Token>} */
  const visited = new Set();

  /** A command at list[i], with what is in front of it. */
  const make = (list, i, ctx) => {
    const word = list[i];
    let program = programName(word.text);
    let after = list.slice(i + 1);
    // git runs `git-<name>` from its exec path as `git <name>`:
    // /usr/libexec/git-core/git-push is a push no rule about git matched.
    const dashed = word.filled ? null : /^git-(.+)$/.exec(program);
    if (dashed) {
      program = 'git';
      after = [{ text: dashed[1], quoted: false, firstQuoted: -1, filled: false }, ...after];
    }
    const { globals, args } = leadingOptions(program, after.map((token) => token.text));
    const filled = after.map((token) => token.filled);
    /** @type {ParsedCommand} */
    const command = {
      program,
      args,
      raw: segment.raw,
      wrappers: ctx.wrappers,
      globals,
      assignments: ctx.assignments,
      filled: {
        program: word.filled,
        globals: filled.slice(0, globals.length),
        args: filled.slice(globals.length),
        assignments: ctx.filledAssignments,
        supplied: ctx.supplier,
      },
    };
    if (ctx.chdir !== undefined) command.chdir = ctx.chdir;
    return command;
  };

  /** What the commands of a line a command runs take from it. */
  const within = (ctx, label) => ({ ...ctx, wrappers: [...ctx.wrappers, label], supplier: null });

  /**
   * @param {Token[]} list
   * @param {number} at
   * @param {Outer} ctx
   * @param {boolean} guess  a phantom: the word may be no program at all
   */
  const walk = (list, at, ctx, guess) => {
    let i = at;
    const assignments = [...ctx.assignments];
    const filledAssignments = [...ctx.filledAssignments];
    while (i < list.length && isAssignment(list[i])) {
      assignments.push(list[i].text);
      filledAssignments.push(list[i].filled);
      i += 1;
    }
    if (i >= list.length || visited.has(list[i])) return;
    visited.add(list[i]);

    /** @type {Outer} */
    const here = { ...ctx, assignments, filledAssignments };
    const word = list[i];
    const name = programName(word.text);
    const row = runnerOf(name, word.filled);

    if (row?.kind === 'keyword') {
      walk(list, i + 1, here, guess);
      return;
    }

    if (row && (row.kind === 'argv' || row.kind === 'supplies')) {
      const plan = argvPlan(row, list, i);
      if (plan) {
        /** @type {Outer} */
        const inner = {
          ...here,
          wrappers: [...here.wrappers, name],
          supplier: row.kind === 'supplies' ? name : here.supplier,
          chdir: plan.chdir !== undefined ? plan.chdir : here.chdir,
        };
        // What it runs takes its directory and variables, and none of the
        // arguments a supplier adds: those go to the program the string names.
        for (const string of plan.strings) {
          lines.push({ text: string.text, taint: string.filled, outer: { ...inner, wrappers: [...here.wrappers, `${name} ${string.option}`], supplier: null } });
        }

        // A whole command line handed over as one word, which some of these
        // run through a shell: `pnpm exec -c 'git push'`, `watch '…'`. A word
        // the shell fills in stands where the program does, and is unread.
        let program = plan.next;
        while (program < list.length && isAssignment(list[program])) program += 1;
        if (program < list.length && !list[program].filled && /\s/.test(list[program].text)) {
          lines.push({ text: list[program].text, taint: list[program].filled, outer: { ...inner, supplier: null } });
        }

        walk(list, plan.next, inner, false);
        for (let j = i + 1; j < list.length; j += 1) {
          const candidate = list[j];
          if (!candidate.quoted && !candidate.filled && !candidate.text.startsWith('-')) walk(list, j, inner, true);
        }
        return;
      }
    }

    if (row?.kind === 'exec') {
      for (let j = i + 1; j < list.length; j += 1) {
        if (!row.strings?.includes(list[j].text)) continue;
        let end = j + 1;
        while (end < list.length && list[end].text !== ';' && list[end].text !== '+') end += 1;
        walk(list.slice(0, end), j + 1, { ...here, wrappers: [...here.wrappers, `${name} ${list[j].text}`], supplier: name }, false);
        j = end;
      }
    }

    const command = make(list, i, here);
    if (word.filled && !row) {
      if (guess) return;
      command.unread = `the shell fills in which program runs (${word.text}) when the command runs, so the gate cannot read what it does`;
    }

    if (row?.kind === 'shell') readShell(row, name, list.slice(i), command, here);
    else if (row?.kind === 'words') {
      const rest = list.slice(options(list, i + 1, row.values).at);
      if (rest.length > 0) lines.push({ text: rest.map((token) => token.text).join(' '), taint: rest.some((token) => token.filled), outer: within(here, name) });
    } else if (row?.kind === 'action') {
      const operands = list.slice(options(list, i + 1).at);
      const [action] = operands;
      if (operands.length >= 2 && action.text !== '-' && action.text !== '') lines.push({ text: action.text, taint: action.filled, outer: within(here, name) });
    } else if (row?.kind === 'source') {
      const script = list[options(list, i + 1).at];
      if (script?.procsub) command.unread = `${name} runs a script the shell makes when the command runs (${script.text}), which the gate cannot read`;
    }

    commands.push(command);
  };

  /**
   * What a shell runs: its -c string, the commands it reads from a
   * here-string; a pipe, a process substitution or a syntax the gate does not
   * read leaves the command unread. A here-document's body is in the line
   * already: withoutQuotedHeredocBodies keeps the one a shell reads.
   */
  const readShell = (row, name, own, command, here) => {
    const label = name.startsWith('$') ? '$SHELL' : name;
    const runs = shellRuns(own);
    const stdin = stdinOf(redirections, segment.piped);
    const fed = runs.stdin && stdin.from !== null && stdin.from !== 'file';

    if (!row.posix) {
      const commandWord = name === 'cmd' ? own.slice(1).some((token) => /^\/[ckr]$/i.test(token.text)) : own.slice(1).some((token) => token.text.startsWith('-'));
      if (commandWord || fed) command.unread = `${label} runs a command line in a syntax the gate does not read`;
      return;
    }
    if (runs.command !== null) {
      const string = own[runs.command];
      lines.push({ text: string.text, taint: string.filled, outer: within(here, `${label} -c`) });
      return;
    }
    if (runs.script !== null) {
      const script = own[runs.script];
      if (script.procsub) command.unread = `${label} runs a script the shell makes when the command runs (${script.text}), which the gate cannot read`;
      return;
    }
    if (stdin.from === 'string' && stdin.word) lines.push({ text: stdin.word.text, taint: stdin.word.filled, outer: within(here, `${label} <<<`) });
    else if (stdin.from === 'pipe') command.unread = `${label} reads the commands it runs from a pipe, which the gate cannot read`;
    else if (stdin.from === 'substitution') command.unread = `${label} reads the commands it runs from a process substitution, which the gate cannot read`;
  };

  walk(words, 0, outer, false);
  return { commands, lines };
}

/**
 * A program's words with the options it takes before its subcommand moved out
 * (GLOBAL_OPTIONS), each with its value. Also how a git alias is read: git
 * takes the options in front of an alias's subcommand as its own.
 *
 * @param {string} program
 * @param {string[]} words  what follows the program
 * @returns {{globals: string[], args: string[]}}
 */
export function leadingOptions(program, words) {
  const args = words.slice();
  /** @type {string[]} */
  const globals = [];

  const valued = GLOBAL_OPTIONS[program];
  if (valued) {
    while (args.length > 0 && args[0].startsWith('-')) {
      const option = /** @type {string} */ (args.shift());
      globals.push(option);
      if (valued.includes(option) && args.length > 0) globals.push(/** @type {string} */ (args.shift()));
    }
  }

  return { globals, args };
}

/**
 * The variables a line sets, exports or removes for the commands after it
 * rather than in front of one, each with the value the line writes for it:
 * an assignment standing alone, and the operands of `export`, `declare`,
 * `typeset`, `readonly`, `local` and `unset` — in the line, and in a command
 * line a shell or eval of it runs. A variable exported or removed with no
 * value written has none: what it holds is not on the line.
 *
 * A command's own assignments are on it (`assignments`); these are not, and
 * which of the commands after them they reach is the shell's to say. What a
 * substitution or a sourced file sets is not read here, as nothing a command
 * runs is.
 *
 * @param {string} commandLine
 * @param {number} [depth]  internal; bounds the command lines read inside others
 * @param {boolean} [taint]  internal; the line is the text of a word another shell filled in
 * @returns {Array<{name: string, value: string|null, filled: boolean}>}  in the order they are set
 */
export function environmentSettings(commandLine, depth = 0, taint = false) {
  if (typeof commandLine !== 'string' || commandLine.trim() === '') return [];

  const { segments } = scan(withoutQuotedHeredocBodies(commandLine), taint);
  /** @type {Array<{name: string, value: string|null, filled: boolean}>} */
  const settings = [];

  for (const segment of segments) {
    const { words } = splitRedirections(segment.tokens);
    let index = 0;
    while (index < words.length && isAssignment(words[index])) index += 1;

    if (index === words.length) {
      for (const token of words) {
        const at = token.text.indexOf('=');
        settings.push({ name: token.text.slice(0, at), value: token.text.slice(at + 1), filled: token.filled });
      }
    } else if (DECLARATIONS.includes(programName(words[index].text))) {
      const removes = programName(words[index].text) === 'unset';
      for (const token of words.slice(index + 1)) {
        if (token.text.startsWith('-')) continue;
        const at = token.text.indexOf('=');
        const name = at === -1 ? token.text : token.text.slice(0, at);
        if (!NAME.test(name)) continue;
        const written = at !== -1 && !removes;
        settings.push({ name, value: written ? token.text.slice(at + 1) : null, filled: written && token.filled });
      }
    }

    if (depth < MAX_DEPTH) {
      for (const line of toCommands(segment, ROOT).lines) settings.push(...environmentSettings(line.text, depth + 1, line.taint));
    }
  }

  return settings;
}

/**
 * The names environmentSettings finds, each once, in the order they are first
 * set: what decides the configuration a later git command reads can be among
 * them, and the gate reads a command's configuration with what is written in
 * front of it.
 *
 * @param {string} commandLine
 * @returns {string[]}
 */
export function environmentChanges(commandLine) {
  return [...new Set(environmentSettings(commandLine).map((setting) => setting.name))];
}

/**
 * Decompose a command line into every command it will execute.
 *
 * Returns a flat list: operators, substitutions, wrappers and the command
 * lines a shell, eval or another runner runs are resolved, so the caller
 * matches against `program` and `args` and nothing else. Past MAX_DEPTH of
 * lines inside lines the rest is not read, and a command marked `unread` says
 * so in its place.
 *
 * @param {string} commandLine
 * @param {number} [depth]  internal; bounds the recursion
 * @param {{taint?: boolean, outer?: Outer}} [context]  internal; what the line takes from the command that runs it
 * @returns {ParsedCommand[]}
 */
export function parse(commandLine, depth = 0, context = {}) {
  if (typeof commandLine !== 'string' || commandLine.trim() === '') return [];

  const outer = context.outer ?? ROOT;
  const { segments, nested } = scan(withoutQuotedHeredocBodies(commandLine), context.taint ?? false);
  /** @type {ParsedCommand[]} */
  const commands = [];
  /** @type {Array<{text: string, taint: boolean, outer: Outer}>} */
  const lines = [];

  for (const segment of segments) {
    const read = toCommands(segment, outer);
    commands.push(...read.commands);
    lines.push(...read.lines);
  }

  const deeper = [...nested.map((text) => ({ text, taint: false, outer })), ...lines];
  if (deeper.length > 0 && depth >= MAX_DEPTH) {
    commands.push({
      program: '',
      args: [],
      raw: commandLine.trim(),
      wrappers: outer.wrappers,
      globals: [],
      assignments: [],
      filled: { program: false, globals: [], args: [], assignments: [], supplied: null },
      unread: `the line nests command lines deeper than the gate reads (${MAX_DEPTH}), so it cannot read what the innermost ones run`,
    });
  } else {
    for (const line of deeper) commands.push(...parse(line.text, depth + 1, { taint: line.taint, outer: line.outer }));
  }

  return commands;
}

/**
 * What the shell fills in among a command's options and arguments when it
 * runs, each word as written, and the program in front that adds arguments of
 * its own, if one does.
 *
 * @param {ParsedCommand} command
 * @returns {{words: string[], by: string|null}}
 */
export function filledIn(command) {
  const filled = command?.filled;
  return {
    words: [
      ...(command?.globals ?? []).filter((_, index) => filled?.globals?.[index]),
      ...(command?.args ?? []).filter((_, index) => filled?.args?.[index]),
    ],
    by: filled?.supplied ?? null,
  };
}

/**
 * Whether any command in the line matches a program and argument prefix.
 *
 * @param {string} commandLine
 * @param {string} program            e.g. "git"
 * @param {string[]} [argPrefix]      e.g. ["push"]
 * @returns {boolean}
 */
export function matches(commandLine, program, argPrefix = []) {
  return parse(commandLine).some(
    (command) =>
      command.program === program && argPrefix.every((value, index) => command.args[index] === value),
  );
}

/**
 * Whether a flag is present on a parsed command, in either --flag or
 * --flag=value form.
 *
 * Exact, never by prefix: `--force-with-lease` starts with `--force`, and
 * reading a leased push as a forced one would invert the one rule that is
 * refused unconditionally.
 *
 * @param {ParsedCommand} command
 * @param {string} flag
 * @returns {boolean}
 */
export function hasFlag(command, flag) {
  return (command?.args ?? []).some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

/**
 * Value of an option written either `-X POST` or `--method=POST`.
 *
 * @param {ParsedCommand} command
 * @param {string[]} names     every spelling of the same option
 * @returns {string|null}
 */
export function optionValue(command, names) {
  const args = command?.args ?? [];

  for (let i = 0; i < args.length; i += 1) {
    if (names.includes(args[i])) return args[i + 1] ?? null;

    const separator = args[i].indexOf('=');
    if (separator !== -1 && names.includes(args[i].slice(0, separator))) {
      return args[i].slice(separator + 1);
    }
  }

  return null;
}
