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
//
// A miss here is not a cosmetic bug: it is a push to someone else's repository
// with no gate and no confirmation, and no error message anywhere. Hence
// test/command-parse.test.js, and hence the wrapper handling lives here rather
// than in a list of patterns that has to be guessed ahead of time.
//
// The parser errs towards seeing MORE commands than bash would run. Reporting a
// command inside a substitution that never executes costs one refusal the user
// can work around; missing one costs an unreviewed push. Only one of those two
// errors is recoverable.

/**
 * Programs that wrap and re-exec another command; strip them and re-examine.
 *
 * The list is deliberately of *programs*, not of intentions. A wrapper does not
 * have to be typed by anyone: a hook installed for an unrelated project can
 * rewrite commands in this one. A plugin in Open Code's global config runs in
 * every project, and a plugin's execute.before can change a call's input
 * before the gate reads it, as Open Code's own input repair does; Claude
 * Code's hooks on the Bash tool were global too. So the question this module
 * answers is never "did somebody mean to wrap it" but "what is going to run",
 * and `sudo git push` has to reach the gate as a push.
 */
export const WRAPPERS = ['command', 'env', 'nice', 'time', 'sudo', 'nohup', 'xargs'];

/** How deep to follow nested substitutions before giving up. */
const MAX_SUBSTITUTION_DEPTH = 8;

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

/**
 * One command that will actually run, after the shell's disguises are removed.
 *
 * `program` is the basename with wrappers and quoting stripped, so
 * `/usr/bin/git`, `'git'` and `sudo git` all arrive as `git` — matching the raw
 * text would let each of those past. `wrappers` is kept rather than discarded
 * because a refusal that names `sudo git push` is easier to act on than one
 * naming `git push`.
 *
 * `assignments` are the variables the command is given in front of it, a
 * wrapper's among them: what git reads its configuration from can be set
 * there (lib/hooks/resolve.js).
 *
 * @typedef {object} ParsedCommand
 * @property {string} program        argv[0] after unquoting and unwrapping
 * @property {string[]} args
 * @property {string} raw            the segment as written
 * @property {string[]} wrappers     wrappers stripped, outermost first
 * @property {string[]} globals      options written before the subcommand, as written
 * @property {string[]} assignments  `NAME=value` written in front of the program, quotes removed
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
 * reads `NAME="a b"` as an assignment and `"NAME=a b"` as a word.
 *
 * @typedef {object} Token
 * @property {string} text
 * @property {boolean} quoted       any part of it came from inside quotes
 * @property {number} firstQuoted   index in `text` of the first character from inside quotes; -1 for none
 */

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
 * Skip past a `$(...)` substitution, recording what is inside it.
 *
 * @param {string} line
 * @param {number} at     index of the `$`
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
 * The quoted here-document delimiters one line opens, in the order it opens
 * them.
 *
 * Quote tracking mirrors `scan`: a `<<` inside quotes is text, so writing the
 * sequence inside a string cannot talk this module out of looking at the lines
 * that follow. `<<<` is a here-string, takes no body, and is deliberately not
 * matched.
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
 * Drop the body of every here-document that has a quoted delimiter.
 *
 * Found three times on the first multi-slice live run, each time on a file
 * being written with `cat > f <<'EOF'`: the text on its way into the file
 * quoted this repository's own rules, backticks and all, and the backticks were
 * read as command substitution. The plan was refused for containing the rule
 * that says not to do the thing.
 *
 * Only the BODY goes. The line that opens the heredoc is still scanned, so
 * `cat <<'EOF' && git push` still reaches the gate as a push, and an unquoted
 * `<<EOF` — whose body bash really does expand — is untouched.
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

    // Several on one line (`cat <<'A' <<'B'`) consume their bodies in order.
    for (const delimiter of heredocDelimiters(lines[index])) {
      index += 1;
      while (index < lines.length && lines[index].trim() !== delimiter) index += 1;
      // The terminator goes with the body: alone on its line it would parse as
      // a program named after the delimiter.
    }
  }

  return kept.join('\n');
}

/**
 * Split a line into segments of tokens, collecting substitutions to be parsed
 * separately.
 *
 * Quoting is tracked rather than stripped by regex, because the difference
 * between `git push` and `git commit -m "git push"` is exactly the difference
 * between a command and a string that mentions one.
 *
 * @param {string} line
 * @returns {{segments: Array<{raw: string, tokens: Token[]}>, nested: string[]}}
 */
function scan(line) {
  /** @type {Array<{raw: string, tokens: Token[]}>} */
  const segments = [];
  /** @type {string[]} */
  const nested = [];
  /** @type {Token[]} */
  let tokens = [];
  /** @type {Token|null} */
  let current = null;
  let start = 0;
  let i = 0;

  const put = (text, quoted) => {
    if (current === null) current = { text: '', quoted: false, firstQuoted: -1 };
    if (quoted && current.firstQuoted === -1) current.firstQuoted = current.text.length;
    current.text += text;
    if (quoted) current.quoted = true;
  };

  const endToken = () => {
    if (current !== null) {
      tokens.push(current);
      current = null;
    }
  };

  const endSegment = (end) => {
    endToken();
    // `{` and `}` are grouping, not programs. Quoted braces are arguments and
    // stay.
    const kept = tokens.filter((token) => token.quoted || (token.text !== '{' && token.text !== '}'));
    if (kept.length > 0) segments.push({ raw: line.slice(start, end).trim(), tokens: kept });
    tokens = [];
  };

  while (i < line.length) {
    const ch = line[i];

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

    if (ch === '"') {
      i += 1;
      put('', true);
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          put(line[i + 1], true);
          i += 2;
        } else if (line[i] === '$' && line[i + 1] === '(') {
          // Substitution runs inside double quotes too.
          i = captureParenthesis(line, i, nested);
        } else if (line[i] === '`') {
          i = captureBacktick(line, i, nested);
        } else {
          put(line[i], true);
          i += 1;
        }
      }
      i += 1;
      continue;
    }

    if (ch === '$' && line[i + 1] === '(') {
      i = captureParenthesis(line, i, nested);
      continue;
    }

    if (ch === '`') {
      i = captureBacktick(line, i, nested);
      continue;
    }

    if (ch === ' ' || ch === '\t') {
      endToken();
      i += 1;
      continue;
    }

    if (SEPARATORS.includes(ch)) {
      endSegment(i);
      while (i < line.length && (SEPARATORS.includes(line[i]) || line[i] === ' ' || line[i] === '\t')) {
        i += 1;
      }
      start = i;
      continue;
    }

    put(ch, false);
    i += 1;
  }

  endSegment(line.length);

  return { segments, nested };
}

/**
 * Turn one segment's tokens into the commands it could execute, resolving
 * assignments and wrappers.
 *
 * Returns more than one entry only when a wrapper was stripped. The reason is
 * that a wrapper's options are its own grammar: `sudo -u someone git push`
 * hides the program two tokens further along than `nice -n10 git push` does,
 * and there is no way to know that without a table of every option of every
 * wrapper — a table that goes stale silently, and whose staleness shows up as
 * a push that was never gated.
 *
 * So once a wrapper is in play, every following bare token is treated as a
 * possible program. The cost is a few phantom commands nobody runs; since the
 * rules all require an argument prefix, phantoms match nothing in practice.
 * The alternative cost is missing the real one.
 *
 * @param {string} raw
 * @param {Token[]} tokens
 * @returns {ParsedCommand[]}
 */
function toCommands(raw, tokens) {
  const rest = tokens.slice();
  /** @type {string[]} */
  const wrappers = [];
  /** @type {string[]} */
  const assignments = [];

  const stripAssignments = () => {
    while (rest.length > 0 && isAssignment(rest[0])) assignments.push(/** @type {Token} */ (rest.shift()).text);
  };

  const at = (index) => {
    const program = basename(rest[index].text);
    const { globals, args } = leadingOptions(
      program,
      rest.slice(index + 1).map((token) => token.text),
    );
    return { program, args, raw, wrappers, globals, assignments };
  };

  stripAssignments();

  for (let guard = 0; guard < WRAPPERS.length + 1 && rest.length > 0; guard += 1) {
    const name = basename(rest[0].text);
    if (!WRAPPERS.includes(name)) break;

    wrappers.push(name);
    rest.shift();
    // `env FOO=1 nice sudo git push`: a wrapper may be followed by its own
    // assignments and its own options before the real program appears.
    stripAssignments();
    while (rest.length > 0 && !rest[0].quoted && rest[0].text.startsWith('-')) rest.shift();
  }

  if (rest.length === 0) return [];

  const commands = [at(0)];
  if (wrappers.length > 0) {
    for (let index = 1; index < rest.length; index += 1) {
      // A quoted token is data, and an option is not a program.
      if (rest[index].quoted || rest[index].text.startsWith('-')) continue;
      commands.push(at(index));
    }
  }

  return commands;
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
 * rather than in front of one: an assignment standing alone, and the operands
 * of `export`, `declare`, `typeset`, `readonly`, `local` and `unset`.
 *
 * A command's own assignments are on it (`assignments`); these are not, and
 * which of the commands after them they reach is the shell's to say. What a
 * substitution, a sourced file or `eval` sets is not read here, as nothing a
 * command runs is.
 *
 * @param {string} commandLine
 * @returns {string[]}  names, each once, in the order they are first set
 */
export function environmentChanges(commandLine) {
  if (typeof commandLine !== 'string' || commandLine.trim() === '') return [];

  const { segments } = scan(withoutQuotedHeredocBodies(commandLine));
  /** @type {Set<string>} */
  const names = new Set();

  for (const { tokens } of segments) {
    let index = 0;
    while (index < tokens.length && isAssignment(tokens[index])) index += 1;

    if (index === tokens.length) {
      for (const token of tokens) names.add(token.text.slice(0, token.text.indexOf('=')));
      continue;
    }
    if (!DECLARATIONS.includes(basename(tokens[index].text))) continue;

    for (const token of tokens.slice(index + 1)) {
      if (token.text.startsWith('-')) continue;
      const at = token.text.indexOf('=');
      const name = at === -1 ? token.text : token.text.slice(0, at);
      if (NAME.test(name)) names.add(name);
    }
  }

  return [...names];
}

/**
 * Decompose a command line into every command it will execute.
 *
 * Returns a flat list: operators, substitutions, and wrappers are resolved, so
 * the caller matches against `program` and `args` and nothing else.
 *
 * @param {string} commandLine
 * @param {number} [depth]  internal; bounds substitution recursion
 * @returns {ParsedCommand[]}
 */
export function parse(commandLine, depth = 0) {
  if (typeof commandLine !== 'string' || commandLine.trim() === '') return [];

  const { segments, nested } = scan(withoutQuotedHeredocBodies(commandLine));
  /** @type {ParsedCommand[]} */
  const commands = [];

  for (const segment of segments) {
    commands.push(...toCommands(segment.raw, segment.tokens));
  }

  if (depth < MAX_SUBSTITUTION_DEPTH) {
    for (const inner of nested) commands.push(...parse(inner, depth + 1));
  }

  return commands;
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
