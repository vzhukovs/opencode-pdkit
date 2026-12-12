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

// Tests for opencode/bridge/answer.js: a hook's decision, as the action Open
// Code takes, and the list of what reaches no one. The list is the point of
// the second half: what the host has no way for is reported, never lost
// without a word.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { ATTACHMENT_NAME, answer, combine, withAttachment, withText } from '../opencode/bridge/answer.js';
import { decide } from '../lib/hooks/runner.js';
import { results } from './helpers/opencode-events.js';

describe('pre-bash', () => {
  test('a refusal refuses, with the reason as its text', () => {
    assert.deepEqual(answer('pre-bash', { block: true, reason: 'pdkit: no consent token\n  command: git push' }), {
      action: { kind: 'refuse', text: 'pdkit: no consent token\n  command: git push' },
      dropped: [],
    });
  });

  test('anything else lets the call through', () => {
    assert.deepEqual(answer('pre-bash', { block: false }), { action: { kind: 'pass' }, dropped: [] });
  });

  // The policy is runner.decide's; this only carries out what it decided.
  test('a run that gave no answer arrives as a refusal already, and is one', () => {
    const decision = decide('pre-bash', { code: null, stdout: '', stderr: '', failure: { kind: 'deadline', detail: 'gave no answer within 10s and was stopped' } });
    assert.deepEqual(answer('pre-bash', decision).action, { kind: 'refuse', text: decision.reason });
  });

  // Before a tool runs there is no text to the model beside a call that goes
  // ahead, and no line to the person. Claude Code wrote a PreToolUse message
  // to its debug log; here it is listed for the bridge to write to its own.
  test('a message, which only a refusal could carry here, is listed as dropped', () => {
    assert.deepEqual(answer('pre-bash', { block: false, message: 'pdkit: consent token for DESKTOP-1/x spent' }), {
      action: { kind: 'pass' },
      dropped: [{ field: 'message', text: 'pdkit: consent token for DESKTOP-1/x spent' }],
    });
  });

  test('so is a notice', () => {
    assert.deepEqual(answer('pre-bash', { block: false, notice: 'for the person', message: 'for the model' }).dropped, [
      { field: 'message', text: 'for the model' },
      { field: 'notice', text: 'for the person' },
    ]);
  });

  test('an empty one is nothing to report', () => {
    assert.deepEqual(answer('pre-bash', { block: false, message: '' }).dropped, []);
  });
});

describe('pre-write', () => {
  test('a refusal refuses, with the reason as its text', () => {
    assert.deepEqual(answer('pre-write', { block: true, reason: 'pdkit: a.ts is not owned by T1 (issue 1).' }), {
      action: { kind: 'refuse', text: 'pdkit: a.ts is not owned by T1 (issue 1).' },
      dropped: [],
    });
  });

  test('anything else lets the call through', () => {
    assert.deepEqual(answer('pre-write', { block: false }), { action: { kind: 'pass' }, dropped: [] });
  });

  // pre-write fails open: runner.decide has made no answer into a pass that
  // says why, and that is what goes ahead.
  test('a run that gave no answer arrives as a pass, and is one', () => {
    const decision = decide('pre-write', { code: null, stdout: '', stderr: '', failure: { kind: 'deadline', detail: 'gave no answer within 10s and was stopped' } });
    assert.equal(decision.block, false);
    assert.deepEqual(answer('pre-write', decision), { action: { kind: 'pass' }, dropped: [] });
  });

  // HK-10: a task with no Owns recorded. Under Claude Code the message was a
  // PreToolUse hook's stdout on exit 0, which went to its debug log.
  test('the message for a task with no Owns recorded is listed as dropped', () => {
    const message = 'pdkit: T9 of issue 4242 has no recorded Owns set, so writes are not constrained.';
    assert.deepEqual(answer('pre-write', { block: false, message }), { action: { kind: 'pass' }, dropped: [{ field: 'message', text: message }] });
  });
});

// After a tool the call has happened: exit 2 cannot undo it, under Claude Code
// or here. What the handler had for the model goes into the call's result.
describe('post-write', () => {
  const HEADER = 'pdkit: src/a.ts has no license header. … Insert this at the top of the file:\n\n/****…';

  test('exit 2 adds its reason to the result, and refuses nothing (HK-12)', () => {
    assert.deepEqual(answer('post-write', { block: true, rule: 'spdx', reason: HEADER }), {
      action: { kind: 'append', text: HEADER },
      dropped: [],
    });
  });

  test('a message adds itself to the result (HK-13)', () => {
    const message = 'pdkit: /x/schemas/a.ts affects the generated schemas — run `pnpm generate:schemas` and commit the result';
    assert.deepEqual(answer('post-write', { block: false, message }), { action: { kind: 'append', text: message }, dropped: [] });
  });

  test('nothing to say changes nothing', () => {
    assert.deepEqual(answer('post-write', { block: false }), { action: { kind: 'pass' }, dropped: [] });
    assert.deepEqual(answer('post-write', { block: false, message: '' }), { action: { kind: 'pass' }, dropped: [] });
  });

  test('a run that gave no answer arrives as a pass, and is one', () => {
    const decision = decide('post-write', { code: 1, stdout: '', stderr: 'SyntaxError: x\n', failure: null });
    assert.equal(decision.block, false);
    assert.deepEqual(answer('post-write', decision), { action: { kind: 'pass' }, dropped: [] });
  });

  test('a notice has no way to the person, and is listed as dropped', () => {
    assert.deepEqual(answer('post-write', { block: false, notice: 'for the person', message: 'for the model' }), {
      action: { kind: 'append', text: 'for the model' },
      dropped: [{ field: 'notice', text: 'for the person' }],
    });
  });
});

describe('post-claim', () => {
  const REMINDER = 'pdkit: this text proposes or calls missing `env.uriScheme`, and that name matches nothing in podman-desktop outside this file. …';

  test('the reminder adds itself to the result (HK-16)', () => {
    assert.deepEqual(answer('post-claim', { block: false, rule: 'name-claim', message: REMINDER }), {
      action: { kind: 'append', text: REMINDER },
      dropped: [],
    });
  });

  test('nothing to say changes nothing', () => {
    assert.deepEqual(answer('post-claim', { block: false }), { action: { kind: 'pass' }, dropped: [] });
  });

  test('a run that gave no answer arrives as a pass, and is one', () => {
    const decision = decide('post-claim', { code: null, stdout: '', stderr: '', failure: { kind: 'deadline', detail: 'gave no answer within 10s and was stopped' } });
    assert.equal(decision.block, false);
    assert.match(decision.diagnostic, /^pdkit: hook "post-claim" gave no answer within 10s and was stopped; allowing$/);
    assert.deepEqual(answer('post-claim', decision), { action: { kind: 'pass' }, dropped: [] });
  });

  test('a notice has no way to the person, and is listed as dropped', () => {
    assert.deepEqual(answer('post-claim', { block: false, notice: 'for the person', message: REMINDER }), {
      action: { kind: 'append', text: REMINDER },
      dropped: [{ field: 'notice', text: 'for the person' }],
    });
  });
});

describe('post-bash', () => {
  const RULE = 'pdkit: this output went through a window (`grep -A60`) and ends inside an open block: 1 `{` opened, 0 closed. …';

  test('the rule adds itself to the result (HK-14)', () => {
    assert.deepEqual(answer('post-bash', { block: false, rule: 'cut-read', message: RULE }), {
      action: { kind: 'append', text: RULE },
      dropped: [],
    });
  });

  test('nothing to say changes nothing', () => {
    assert.deepEqual(answer('post-bash', { block: false }), { action: { kind: 'pass' }, dropped: [] });
  });

  test('a run that gave no answer arrives as a pass, and is one', () => {
    const decision = decide('post-bash', { code: null, stdout: '', stderr: '', failure: { kind: 'spawn', detail: 'cannot run: "node" was not found on the PATH of the process that runs hooks (ENOENT)' } });
    assert.equal(decision.block, false);
    assert.match(decision.diagnostic, /^pdkit: hook "post-bash" cannot run: .*; allowing$/);
    assert.deepEqual(answer('post-bash', decision), { action: { kind: 'pass' }, dropped: [] });
  });

  test('a notice has no way to the person, and is listed as dropped', () => {
    assert.deepEqual(answer('post-bash', { block: false, notice: 'for the person', message: RULE }), {
      action: { kind: 'append', text: RULE },
      dropped: [{ field: 'notice', text: 'for the person' }],
    });
  });
});

describe('post-read', () => {
  const RULE = 'pdkit: this output went through a window (`Read lines 1-2000 of 4700`) and ends inside an open block: 1 `{` opened, 0 closed. …';

  test('the rule adds itself to the result (HK-15)', () => {
    assert.deepEqual(answer('post-read', { block: false, rule: 'cut-read', message: RULE }), {
      action: { kind: 'append', text: RULE },
      dropped: [],
    });
  });

  test('nothing to say changes nothing', () => {
    assert.deepEqual(answer('post-read', { block: false }), { action: { kind: 'pass' }, dropped: [] });
  });

  test('a run that gave no answer arrives as a pass, and is one', () => {
    const decision = decide('post-read', { code: null, stdout: '', stderr: '', failure: { kind: 'deadline', detail: 'gave no answer within 10s and was stopped' } });
    assert.equal(decision.block, false);
    assert.match(decision.diagnostic, /^pdkit: hook "post-read" gave no answer .*; allowing$/);
    assert.deepEqual(answer('post-read', decision), { action: { kind: 'pass' }, dropped: [] });
  });

  test('a notice has no way to the person, and is listed as dropped', () => {
    assert.deepEqual(answer('post-read', { block: false, notice: 'for the person', message: RULE }), {
      action: { kind: 'append', text: RULE },
      dropped: [{ field: 'notice', text: 'for the person' }],
    });
  });
});

// exit 2 when a subagent stops kept it running under Claude Code, with the
// reason as its next instruction: a hold, not a refusal of anything.
describe('subagent-stop', () => {
  const REASON = 'pdkit: T1 of issue 18248 cannot be completed — there is no receipt.\n  Run: pdkit receipt write --issue 18248 --task T1';

  test('a refusal holds the subagent, with the reason as what it does next (HK-18)', () => {
    assert.deepEqual(answer('subagent-stop', { block: true, rule: 'receipt', reason: REASON }), {
      action: { kind: 'hold', text: REASON },
      dropped: [],
    });
  });

  test('anything else lets it go', () => {
    assert.deepEqual(answer('subagent-stop', { block: false }), { action: { kind: 'pass' }, dropped: [] });
  });

  // subagent-stop fails open: a handler that cannot run must not keep a
  // subagent running, nor stop the work.
  test('a run that gave no answer arrives as a pass, and is one', () => {
    const decision = decide('subagent-stop', { code: null, stdout: '', stderr: '', failure: { kind: 'deadline', detail: 'gave no answer within 10s and was stopped' } });
    assert.equal(decision.block, false);
    assert.match(decision.diagnostic, /^pdkit: hook "subagent-stop" gave no answer .*; allowing$/);
    assert.deepEqual(answer('subagent-stop', decision), { action: { kind: 'pass' }, dropped: [] });
  });

  // A receipt accepted (HK-35), a run let go stalled (HK-20) or blocked
  // (HK-21): Claude Code wrote these to its debug log, as an exit 0's stdout.
  test('what it says while it lets the subagent go is listed as dropped', () => {
    assert.deepEqual(answer('subagent-stop', { block: false, message: 'pdkit: T1 has a receipt for `pnpm test`' }), {
      action: { kind: 'pass' },
      dropped: [{ field: 'message', text: 'pdkit: T1 has a receipt for `pnpm test`' }],
    });
  });

  test('so is a notice', () => {
    assert.deepEqual(answer('subagent-stop', { block: true, reason: REASON, notice: 'for the person' }), {
      action: { kind: 'hold', text: REASON },
      dropped: [{ field: 'notice', text: 'for the person' }],
    });
  });
});

describe('session-start', () => {
  const SUMMARY = 'pdkit: issue 18248 — triaged\n  task    : T1 (join the command arguments)';

  test('a summary is the session\'s entry (HK-22)', () => {
    assert.deepEqual(answer('session-start', { block: false, message: SUMMARY }), { action: { kind: 'instruct', text: SUMMARY }, dropped: [] });
  });

  // HK-37: nothing to say is a summary of nothing, which takes back one said before.
  test('no summary withdraws the entry', () => {
    for (const message of [undefined, '', '  \n']) {
      assert.deepEqual(answer('session-start', { block: false, ...(message === undefined ? {} : { message }) }), { action: { kind: 'withdraw' }, dropped: [] }, JSON.stringify(message));
    }
  });

  // session-start fails open, and no answer is not an empty summary: the
  // entry stays as it was.
  test('a run that gave no answer arrives as a pass, and is one', () => {
    const decision = decide('session-start', { code: 1, stdout: '', stderr: 'SyntaxError: x\n', failure: null });
    assert.equal(decision.block, false);
    assert.match(decision.diagnostic, /^pdkit: hook "session-start" exited with code 1 .*; allowing$/);
    assert.deepEqual(answer('session-start', decision), { action: { kind: 'pass' }, dropped: [] });
  });

  // Claude Code showed a SessionStart's exit-2 stderr to the person and put
  // nothing in the context.
  test('a refusal changes nothing, and its reason is listed as dropped', () => {
    assert.deepEqual(answer('session-start', { block: true, reason: 'pdkit: no' }), { action: { kind: 'pass' }, dropped: [{ field: 'reason', text: 'pdkit: no' }] });
  });

  test('a notice is listed as dropped, and the summary beside it kept', () => {
    assert.deepEqual(answer('session-start', { block: false, message: SUMMARY, notice: 'for the person' }), {
      action: { kind: 'instruct', text: SUMMARY },
      dropped: [{ field: 'notice', text: 'for the person' }],
    });
  });
});

describe('pre-compact', () => {
  // HK-23: the work is the journal entry; the compaction goes on.
  test('what the handler gives — nothing to say — lets the compaction go on', () => {
    assert.deepEqual(answer('pre-compact', { block: false }), { action: { kind: 'pass' }, dropped: [] });
  });

  // pre-compact fails open: a run that gave no answer must not fail the
  // compaction, nor an automatic one's turn (F73).
  test('a run that gave no answer arrives as a pass, and is one', () => {
    const decision = decide('pre-compact', { code: 1, stdout: '', stderr: 'SyntaxError: x\n', failure: null });
    assert.equal(decision.block, false);
    assert.match(decision.diagnostic, /^pdkit: hook "pre-compact" exited with code 1 .*; allowing$/);
    assert.deepEqual(answer('pre-compact', decision), { action: { kind: 'pass' }, dropped: [] });
  });

  // The handler never refuses; a run that does stops nothing — only a throw
  // could, and it would fail the compaction rather than skip it.
  test('a refusal stops nothing, and its reason is listed as dropped', () => {
    assert.deepEqual(answer('pre-compact', { block: true, reason: 'pdkit: not now' }), { action: { kind: 'pass' }, dropped: [{ field: 'reason', text: 'pdkit: not now' }] });
  });

  // The hook takes no text: a `result` would replace the summary.
  test('a message and a notice are listed as dropped', () => {
    assert.deepEqual(answer('pre-compact', { block: false, message: 'for the model', notice: 'for the person' }), {
      action: { kind: 'pass' },
      dropped: [
        { field: 'message', text: 'for the model' },
        { field: 'notice', text: 'for the person' },
      ],
    });
  });
});

describe('prompt-submit', () => {
  const MESSAGE = "pdkit: /pd:preflight is about issue 18915 — triaged, and this tree is not its.";

  // HK-24, HK-39, HK-40: the context goes with the prompt.
  test('a message is attached to the prompt for the model', () => {
    assert.deepEqual(answer('prompt-submit', { block: false, message: MESSAGE }), { action: { kind: 'attach', text: MESSAGE }, dropped: [] });
  });

  test('nothing to say attaches nothing', () => {
    for (const decision of [{ block: false }, { block: false, message: '' }, { block: false, message: ' \n' }]) {
      assert.deepEqual(answer('prompt-submit', decision), { action: { kind: 'pass' }, dropped: [] }, JSON.stringify(decision));
    }
  });

  // prompt-submit fails open: a run that gave no answer must not lose what
  // the person typed (F81).
  test('a run that gave no answer arrives as a pass, and is one', () => {
    const decision = decide('prompt-submit', { code: null, stdout: '', stderr: '', failure: { kind: 'deadline', detail: 'gave no answer within 10s and was stopped' } });
    assert.equal(decision.block, false);
    assert.match(decision.diagnostic, /^pdkit: hook "prompt-submit" gave no answer within 10s and was stopped; allowing$/);
    assert.deepEqual(answer('prompt-submit', decision), { action: { kind: 'pass' }, dropped: [] });
  });

  // The handler never refuses. A refusal here discarded the prompt under
  // Claude Code; only a throw could here, and it would lose it.
  test('a refusal lets the prompt through, and its reason is listed as dropped', () => {
    assert.deepEqual(answer('prompt-submit', { block: true, reason: 'pdkit: not now' }), { action: { kind: 'pass' }, dropped: [{ field: 'reason', text: 'pdkit: not now' }] });
  });

  // The plugin has no line for the person (D12); the model's text beside it
  // is attached as ever.
  test('a notice is listed as dropped, and the message beside it attached', () => {
    assert.deepEqual(answer('prompt-submit', { block: false, message: MESSAGE, notice: 'pdkit: for the person' }), {
      action: { kind: 'attach', text: MESSAGE },
      dropped: [{ field: 'notice', text: 'pdkit: for the person' }],
    });
  });
});

describe('withAttachment', () => {
  const decoded = (file) => Buffer.from(file.uri.slice('data:text/plain;base64,'.length), 'base64').toString('utf8');

  // The shape Open Code reads into a text file the model gets in the same
  // message (F79): a data URI, a name, a description.
  test('attaches the text as an inline plain-text file, after the files the prompt has', () => {
    const own = { uri: 'file:///tmp/notes.md', name: 'notes.md' };
    const files = withAttachment([own], 'pdkit: here\n  there — ünïcode');

    assert.equal(files.length, 2);
    assert.equal(files[0], own);
    assert.match(files[1].uri, /^data:text\/plain;base64,[A-Za-z0-9+/]+=*$/);
    assert.equal(decoded(files[1]), 'pdkit: here\n  there — ünïcode');
    assert.equal(files[1].name, ATTACHMENT_NAME);
    assert.equal(ATTACHMENT_NAME, 'pdkit-context');
    assert.match(files[1].description, /^Added by pdkit, not by the person/);
    assert.deepEqual(Object.keys(files[1]).sort(), ['description', 'name', 'uri']);
  });

  test('does not change the list it is given', () => {
    const files = [];
    assert.notEqual(withAttachment(files, 'x'), files);
    assert.deepEqual(files, []);
  });

  // `files` is optional on a prompt (F75).
  test('a prompt with no files gets a list of one', () => {
    for (const files of [undefined, null, 'x', {}]) {
      const attached = withAttachment(files, 'pdkit: here');
      assert.equal(attached.length, 1, String(files));
      assert.equal(decoded(attached[0]), 'pdkit: here');
    }
  });
});

describe('combine: one answer for a call several runs decided', () => {
  const pass = { action: { kind: 'pass' }, dropped: [] };
  const refuse = (text) => ({ action: { kind: 'refuse', text }, dropped: [] });
  const append = (text) => ({ action: { kind: 'append', text }, dropped: [] });
  const dropping = (text) => ({ action: { kind: 'pass' }, dropped: [{ field: 'message', text }] });

  // A patch that left several files, post-write ran on each.
  test('adds every distinct text, in the order of the runs, as one', () => {
    assert.deepEqual(combine([append('a.ts has no header'), pass, append('schemas/b.ts'), append('a.ts has no header')]).action, {
      kind: 'append',
      text: 'a.ts has no header\n\nschemas/b.ts',
    });
  });

  test('a refusal outweighs text for the result', () => {
    assert.deepEqual(combine([append('context'), refuse('no')]).action, { kind: 'refuse', text: 'no' });
  });

  test('passes when every run passed, and when there was none', () => {
    assert.deepEqual(combine([pass, pass]), pass);
    assert.deepEqual(combine([]), pass);
  });

  // The host applies a patch whole or not at all.
  test('refuses when any run refused, whatever the others said', () => {
    assert.deepEqual(combine([pass, refuse('pdkit: b.ts is not owned'), pass]).action, { kind: 'refuse', text: 'pdkit: b.ts is not owned' });
  });

  test('says every distinct reason, in the order of the runs', () => {
    assert.deepEqual(combine([refuse('first'), pass, refuse('second'), refuse('first')]).action, { kind: 'refuse', text: 'first\n\nsecond' });
  });

  test('lists what reaches no one once', () => {
    assert.deepEqual(combine([dropping('no Owns'), dropping('no Owns'), dropping('other')]).dropped, [
      { field: 'message', text: 'no Owns' },
      { field: 'message', text: 'other' },
    ]);
    assert.deepEqual(combine([{ action: { kind: 'pass' }, dropped: [{ field: 'notice', text: 'no Owns' }] }, dropping('no Owns')]).dropped.length, 2);
  });
});

// The way to the model after a tool (F29): a text part at the end of the
// result's content, after what the tool said. The results are a tool's, as
// Open Code 2.3.0 and 2.4.1 report them (test/helpers/opencode-events.js),
// but for the shapes no tool reports, which a result another plugin replaced
// may take (below).
describe('withText', () => {
  test('adds a text part after the parts the result has, and keeps the rest of it', () => {
    const shell = results.shell('a.ts\n', 0);
    assert.deepEqual(withText(results.write('a.ts'), 'pdkit: a.ts has no license header.'), {
      output: 'Created file successfully: a.ts',
      content: [
        { type: 'text', text: 'Created file successfully: a.ts' },
        { type: 'text', text: '\npdkit: a.ts has no license header.' },
      ],
    });
    assert.deepEqual(withText(shell, 'pdkit: x'), { ...shell, content: [...shell.content, { type: 'text', text: '\npdkit: x' }] });
  });

  test('does not change the result it is given', () => {
    const result = results.edit('a.ts');
    withText(result, 'more');
    assert.deepEqual(result, results.edit('a.ts'));
  });

  // As Open Code reads a result (F28), for one another plugin replaced: none
  // of these is what a tool reports.
  test('reads content as the host does: a string is one part; none is the output, as text', () => {
    assert.deepEqual(withText({ content: 'ok' }, 'x').content, [
      { type: 'text', text: 'ok' },
      { type: 'text', text: '\nx' },
    ]);
    assert.deepEqual(withText({ content: [], output: 'done' }, 'x').content, [
      { type: 'text', text: 'done' },
      { type: 'text', text: '\nx' },
    ]);
    assert.deepEqual(withText({ output: {} }, 'x').content, [
      { type: 'text', text: '{}' },
      { type: 'text', text: '\nx' },
    ]);
    assert.deepEqual(withText(undefined, 'x'), { content: [{ type: 'text', text: 'x' }] });
  });

  test('keeps a part that is not text where it was', () => {
    const file = { type: 'file', mime: 'image/png', url: 'data:,' };
    assert.deepEqual(withText({ content: [file] }, 'x').content, [file, { type: 'text', text: '\nx' }]);
  });

  // A model on OpenAI's provider got the parts of a result run together, and
  // read the last file the tool named into the first word of the text (F263).
  test('starts the text on a line of its own after what the tool said, and only then', () => {
    assert.equal(withText({ content: [{ type: 'text', text: 'A a.ts' }] }, 'pdkit: x').content.at(-1).text, '\npdkit: x');
    assert.equal(withText({ content: [] }, 'pdkit: x').content.at(-1).text, 'pdkit: x');
  });
});

test('an event the bridge does not carry is a mistake, not a pass', () => {
  assert.throws(() => answer('no-such-event', { block: true, reason: 'x' }), /carries no "no-such-event"/);
  assert.throws(() => answer('toString', { block: false }), /carries no "toString"/);
});
