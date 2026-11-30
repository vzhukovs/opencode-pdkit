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

// A review written by upstream's review skill, read: the verdict it reached,
// the counts it gave, and each finding with its label and its place.
//
// Two shapes reach the plugin. The comment format (the skill's
// output-comment.md) is what `pd-upstream-review` returns for our own work: a
// fixed header `## Review: <verdict> — …`, a line of counts, one bullet per
// finding. The interactive format (output-interactive.md) is what a
// maintainer usually posts on a pull request: `agent review:`, then the review
// as a blockquote with `**Verdict:** Request changes`. Both are read here,
// into one shape, so the local record and a maintainer's review on the pull
// request can be put side by side.
//
// Nothing is judged. The verdict is the one the review wrote; whether the
// review agrees with itself — as many `issue:` bullets as it counts blockers,
// a verdict that follows from them — is a fact this module measures, and a
// record of our own work is refused when it does not hold: an `issue:` that
// vanished between the bullets and the count is a review somebody edited.

/**
 * The verdicts of upstream's procedure, worst first, as its table orders
 * them. The comment format writes them `❌ Rejected`, `⚠️ Needs human
 * check`, `✅ Accepted with nits` and `✅ Accepted`; the interactive one
 * `Request changes`, `Approve with nits` and `Approve`.
 */
export const VERDICTS = ['rejected', 'needs-human-check', 'accepted-with-nits', 'accepted'];

/**
 * One finding, as the review wrote it.
 *
 * @typedef {object} Finding
 * @property {'issue'|'nit'|'question'} label
 * @property {string} text
 * @property {string|null} path
 * @property {number|null} line
 * @property {boolean} preExisting     marked pre-existing: there before this change
 * @property {boolean} outside         marked outside the rule set
 * @property {boolean} alreadyRaised   marked as raised by another reviewer
 */

/**
 * @typedef {object} Counts
 * @property {number} blockers
 * @property {number} nits
 * @property {number} questions
 * @property {number|null} filesReviewed
 * @property {number|null} filesTotal
 */

/**
 * @typedef {object} Report
 * @property {'comment'|'interactive'} format
 * @property {string|null} verdict      one of VERDICTS; null when none was written
 * @property {string} verdictText       the verdict line as written
 * @property {string|null} qualifier    what the verdict line adds in brackets: "pending CI"
 * @property {string|null} commit       the commit the review says it read, as written
 * @property {Counts|null} counts
 * @property {Finding[]} findings
 * @property {string|null} scope        the scope check, as written
 * @property {string[]} notVerified     what it says a human has to check
 * @property {string} text              the review, as read
 * @property {boolean} derived          the verdict was not written; it is the first row of upstream's table the findings match
 */

/** A fenced block, three backticks or more, that holds a review. */
const FENCE = /^(`{3,})[^\n]*\n([\s\S]*?)\n\1[ \t]*$/gm;

/** The comment format's header. */
const COMMENT_HEADER = /^##\s+Review:\s*(.+)$/m;

/** The interactive format's verdict line, bold or not. */
const INTERACTIVE_VERDICT = /^\s*(?:\*\*)?Verdict:(?:\*\*)?\s*(.+)$/im;

/** The counts upstream's procedure asks for, wherever the review wrote them. */
const COUNTS = /Blockers\s+(\d+)\s*·\s*Nits\s+(\d+)\s*·\s*Questions\s+(\d+)(?:\s*·\s*Files reviewed\s+(\d+)\s*\/\s*(\d+))?/i;

/** The commit a review says it read. */
const COMMIT = /Reviewed commit\s+`?([0-9a-f]{7,40})`?/i;

/** A list item: `- `, `* ` or `1. `. */
const BULLET = /^\s*(?:[-*]|\d+\.)\s+(.+)$/;

/**
 * A finding inside a list item: an optional place, a dash, the label with
 * an optional bracket, a colon, the text. The place is whatever precedes the
 * dash — `path:line` in backticks as the formats write it, or bare.
 */
const FINDING = /^(?:(.+?)\s+[—–-]\s+)?(issue|nit|question)\b\s*(?:\(([^)]*)\))?\s*:\s*(.+)$/i;

/** A place: a path, then an optional line or range. */
const PLACE = /([\w@./-]+\.[\w]+)(?::(\d+)(?:\s*[-–]\s*\d+)?)?/;

/**
 * The review inside what was handed over: the fenced block that holds one
 * when the review came back fenced, as both formats ask, and otherwise the
 * text itself.
 *
 * @param {string} text
 * @returns {string}
 */
function unfenced(text) {
  for (const match of text.matchAll(FENCE)) {
    if (COMMENT_HEADER.test(match[2]) || /agent review:/i.test(match[2]) || INTERACTIVE_VERDICT.test(match[2])) return match[2];
  }
  return text;
}

/**
 * The review without its blockquote markers: the interactive format quotes
 * every line, and a maintainer's paste may indent them.
 *
 * @param {string} text
 * @returns {string}
 */
function unquoted(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/^\s*>\s?/, ''))
    .join('\n');
}

/**
 * Which verdict a verdict line names. "with nits" before the plain words,
 * since "Approve with nits" also says "Approve".
 *
 * @param {string} words
 * @returns {string|null}
 */
export function verdictOf(words) {
  if (/rejected|request(?:s|ed)? changes/i.test(words)) return 'rejected';
  if (/needs human check/i.test(words)) return 'needs-human-check';
  if (/(?:accepted|approve[sd]?)\s+with\s+nits/i.test(words)) return 'accepted-with-nits';
  if (/accepted|approve/i.test(words)) return 'accepted';
  return null;
}

/**
 * Where a finding is, from the text before its label.
 *
 * @param {string|undefined} place
 * @returns {{path: string|null, line: number|null}}
 */
function placeOf(place) {
  const found = PLACE.exec(String(place ?? '').replace(/`/g, ''));
  return found ? { path: found[1], line: found[2] ? Number(found[2]) : null } : { path: null, line: null };
}

/**
 * Each finding the review lists: a list item carrying an `issue:`, `nit:` or
 * `question:` label. A list item with none — the interactive format's
 * **Blocking:** list, which names the blockers again, or what a human has to
 * verify — is not a finding.
 *
 * @param {string} text
 * @returns {Finding[]}
 */
function findingsIn(text) {
  /** @type {Finding[]} */
  const findings = [];
  for (const raw of text.split('\n')) {
    const item = BULLET.exec(raw);
    if (!item) continue;
    const found = FINDING.exec(item[1].trim());
    if (!found) continue;

    const marks = `${found[3] ?? ''} ${found[4]}`;
    findings.push({
      label: /** @type {Finding['label']} */ (found[2].toLowerCase()),
      text: found[4].trim(),
      ...placeOf(found[1]),
      preExisting: /pre-existing/i.test(marks),
      outside: /outside the rule set/i.test(marks),
      alreadyRaised: /already raised/i.test(marks),
    });
  }
  return findings;
}

/**
 * What follows a heading or a bold label: the text after its colon, when the
 * label carries it on its own line, then each list item up to the next
 * heading, bold label or footer.
 *
 * @param {string} text
 * @param {RegExp} heading
 * @returns {string[]}
 */
function listUnder(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return [];

  const items = [];
  const inline = lines[start].split(/:\s*(?:\*\*)?\s*/).slice(1).join(': ').trim();
  if (inline !== '') items.push(inline);
  for (const line of lines.slice(start + 1)) {
    if (/^\s*#{1,6}\s/.test(line) || /^\s*\*\*[^*]+\*\*/.test(line) || /^\s*<sub>/.test(line) || /^\s*Blocking\b/i.test(line)) break;
    const item = BULLET.exec(line);
    if (item) items.push(item[1].trim());
  }
  return items;
}

/**
 * Read a review.
 *
 * With `lenient`, for what a maintainer posted: a review with no verdict line
 * at all — earlier runs of the skill wrote one only at the end, or a numbered
 * list of blockers instead — is still read when it carries findings, and its
 * verdict is the first row of upstream's own table that matches them: any
 * `issue:` rejects. Marked `derived`, so nobody mistakes it for words the
 * review wrote.
 *
 * @param {string} given
 * @param {{lenient?: boolean}} [options]
 * @returns {{ok: true, report: Report} | {ok: false, error: string}}
 */
export function parse(given, options = {}) {
  const text = unquoted(unfenced(String(given ?? '').replace(/\r\n/g, '\n'))).trim();
  if (text === '') return { ok: false, error: 'the review is empty' };

  const header = COMMENT_HEADER.exec(text);
  const line = header ? null : INTERACTIVE_VERDICT.exec(text);
  if (!header && !line) {
    const findings = findingsIn(text);
    if (options.lenient && findings.length > 0) {
      const blockers = findings.filter((finding) => finding.label === 'issue').length;
      return {
        ok: true,
        report: {
          ...readRest(text, findings),
          format: 'interactive',
          verdict: blockers > 0 ? 'rejected' : 'accepted-with-nits',
          verdictText: `(no verdict line; ${blockers} issue finding(s))`,
          qualifier: null,
          derived: true,
        },
      };
    }
    return { ok: false, error: 'no verdict: neither the comment format\'s "## Review: <verdict>" header nor an interactive "**Verdict:**" line' };
  }

  const verdictText = (header?.[1] ?? line?.[1] ?? '').trim();
  return {
    ok: true,
    report: {
      ...readRest(text, findingsIn(text)),
      format: header ? 'comment' : 'interactive',
      verdict: verdictOf(verdictText),
      verdictText,
      qualifier: /\(([^)]+)\)\s*$/.exec(verdictText.replace(/\s+[—–-]\s+.*$/, ''))?.[1] ?? null,
      derived: false,
    },
  };
}

/**
 * Everything of a review but its verdict.
 *
 * @param {string} text
 * @param {Finding[]} findings
 * @returns {Pick<Report, 'commit'|'counts'|'findings'|'scope'|'notVerified'|'text'>}
 */
function readRest(text, findings) {
  const counted = COUNTS.exec(text);
  const scope = /^\s*Title\/body vs diff:\s*(.+)$/im.exec(text);
  return {
    commit: COMMIT.exec(text)?.[1] ?? null,
    counts: counted
      ? {
          blockers: Number(counted[1]),
          nits: Number(counted[2]),
          questions: Number(counted[3]),
          filesReviewed: counted[4] === undefined ? null : Number(counted[4]),
          filesTotal: counted[5] === undefined ? null : Number(counted[5]),
        }
      : null,
    findings,
    scope: scope ? scope[1].trim() : null,
    notVerified: listUnder(text, /^\s*(?:#{1,6}\s*)?(?:\*\*)?(?:Not verified|Things I couldn't check)/i),
    text,
  };
}

/**
 * How the review disagrees with itself, one sentence each; empty when it
 * does not. Its bullets against its counts, and its verdict against its
 * `issue:` bullets: a review with a blocker cannot accept.
 *
 * @param {Report} report
 * @returns {string[]}
 */
export function inconsistencies(report) {
  const problems = [];
  const count = (label) => report.findings.filter((finding) => finding.label === label).length;

  if (report.verdict === null) problems.push(`the verdict "${report.verdictText}" is none of upstream's: ${VERDICTS.join(', ')}`);
  if (report.counts === null) {
    problems.push('no counts line: "Blockers N · Nits N · Questions N · Files reviewed N/N"');
  } else {
    for (const [label, key] of [
      ['issue', 'blockers'],
      ['nit', 'nits'],
      ['question', 'questions'],
    ]) {
      const listed = count(label);
      const said = report.counts[/** @type {'blockers'|'nits'|'questions'} */ (key)];
      if (listed !== said) problems.push(`it counts ${said} ${key} and lists ${listed} \`${label}:\` finding(s)`);
    }
  }
  if (count('issue') > 0 && report.verdict !== null && report.verdict !== 'rejected') {
    problems.push(`it lists ${count('issue')} \`issue:\` finding(s) and its verdict is "${report.verdictText}", where a blocker rejects`);
  }
  return problems;
}

/**
 * Read a review of our own work, as `pd-upstream-review` returns it: the
 * comment format, a verdict upstream's procedure names, and counts that agree
 * with the bullets.
 *
 * @param {string} given
 * @returns {{ok: true, report: Report} | {ok: false, error: string}}
 */
export function parseOwn(given) {
  const parsed = parse(given);
  if (!parsed.ok) return parsed;
  if (parsed.report.format !== 'comment') {
    return { ok: false, error: 'not the comment format: a review of our own work is recorded from the "## Review:" comment (output-comment.md), which carries the counts' };
  }

  const problems = inconsistencies(parsed.report);
  if (problems.length > 0) return { ok: false, error: `the review disagrees with itself: ${problems.join('; ')}` };
  return parsed;
}

/** What marks a post as upstream's review skill rather than a person's words. */
const MARKS = [/^\s*>?\s*agent review:/im, /^\s*>?\s*##\s+Review:\s*(?:❌|⚠️|✅)/m, /Automated review based on the podman-desktop review rules/i];

/**
 * Whether a review or a comment on a pull request is one upstream's review
 * skill wrote.
 *
 * @param {string} body
 * @returns {boolean}
 */
export function isSkillReview(body) {
  return MARKS.some((mark) => mark.test(String(body ?? '')));
}
