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

// A model that does what it is told: an OpenAI-compatible chat completions
// endpoint that answers from a script, for scripts/check-hooks.js.
//
// The hooks the bridge stands on are called by Open Code around a model's
// work — a tool call, a step, a stop — so a check of them needs a model, and
// one whose calls are known in advance: a real model may call another tool,
// or none, and a check then measures the model. This one makes the calls the
// script names, in order, and records every request it was sent, which is
// where the check reads what reached the model.
//
// The script is a file the check writes, read again on every request:
//
//   { "sessions": [{ "when": "<text>", "steps": [{ "call": { "tool", "args" } } | { "text" }], "final": "<text>" }] }
//
// A conversation is the first session whose `when` occurs in its first user
// message — a subagent's is the task its parent gave it, so it can have a
// script of its own — and gets step n, n being the assistant messages it
// already holds: a step is one turn, whatever came between. Past the last
// step, `final`. A request that offers no tools, a title, gets a plain text,
// and so does a conversation no script names. A request that asks for a
// summary in a template, a compaction, gets the template's headings, which
// Open Code 2.4 checks the summary for before it accepts the compaction.
//
// Usage: node scripts/scripted-model.js <port> <directory>
//   reads <directory>/script.json, appends each request to
//   <directory>/requests.jsonl, and exits when its standard input closes, so
//   it does not outlive the check that started it.

import { appendFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The models this endpoint answers as. A model whose ID has `gpt-` gets Open Code's patch tool instead of write and edit (F39). */
export const MODELS = Object.freeze(['tool-caller', 'gpt-scripted']);

/**
 * A message's content as text: a string, or the text of its parts.
 *
 * @param {unknown} content
 * @returns {string}
 */
export function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part?.text === 'string' ? part.text : JSON.stringify(part))).join('\n');
  return content === undefined || content === null ? '' : JSON.stringify(content);
}

/**
 * The summary a compaction asks for, when a request asks for one: the
 * headings of the template in its last user message that has one, each with
 * nothing to report. Undefined for any other request.
 *
 * @param {ReadonlyArray<{role?: string, content?: unknown}>} messages
 * @returns {string|undefined}
 */
export function summaryOf(messages) {
  const asked = [...messages]
    .reverse()
    .filter((message) => message?.role === 'user')
    .map((message) => textOf(message.content))
    .find((content) => content.includes('<template>'));
  if (asked === undefined) return undefined;
  const end = asked.indexOf('</template>');
  const template = asked.slice(asked.indexOf('<template>'), end === -1 ? undefined : end);
  const headings = template.split('\n').filter((line) => line.startsWith('#'));
  return headings.length > 0 ? headings.map((heading) => `${heading}\n- (none)`).join('\n\n') : '(none)';
}

/**
 * What to answer a chat completions request with.
 *
 * @param {{messages?: Array<{role?: string, content?: unknown}>, tools?: Array<{function?: {name?: string}, name?: string}>}} body
 * @param {{sessions?: Array<{when: string, steps?: Array<{call?: {tool: string, args?: object}, text?: string}>, final?: string}>}} script
 * @returns {{kind: 'call', script: string, turn: number, call: {name: string, arguments: string}} | {kind: 'text', script: string|null, turn?: number, text: string}}
 */
export function decide(body, script) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const summary = summaryOf(messages);
  if (summary !== undefined) return { kind: 'text', script: 'summary', text: summary };
  if (!Array.isArray(body?.tools) || body.tools.length === 0) return { kind: 'text', script: null, text: 'A plain answer.' };
  const first = textOf(messages.find((message) => message?.role === 'user')?.content);
  const plan = (script?.sessions ?? []).find((session) => typeof session?.when === 'string' && first.includes(session.when));
  if (!plan) return { kind: 'text', script: null, text: 'No script names this conversation.' };
  const turn = messages.filter((message) => message?.role === 'assistant').length;
  const step = plan.steps?.[turn];
  if (step?.call) return { kind: 'call', script: plan.when, turn, call: { name: step.call.tool, arguments: JSON.stringify(step.call.args ?? {}) } };
  return { kind: 'text', script: plan.when, turn, text: step?.text ?? plan.final ?? 'Done.' };
}

/**
 * The answer, as a chat completion or as its stream of chunks.
 *
 * @param {ReturnType<typeof decide>} decision
 * @param {{model?: string, stream?: boolean}} body
 * @param {string} id  the completion's, and its tool call's
 * @returns {{type: string, body: string}}
 */
export function completion(decision, body, id) {
  const model = typeof body?.model === 'string' ? body.model : MODELS[0];
  const created = Math.floor(Date.now() / 1000);
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  const call = decision.kind === 'call' ? { id: `call_${id}`, type: 'function', function: decision.call } : undefined;
  const finish = call ? 'tool_calls' : 'stop';
  if (body?.stream === true) {
    const chunk = (delta, reason) => ({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: reason }] });
    const delta = call ? { role: 'assistant', content: null, tool_calls: [{ index: 0, ...call }] } : { role: 'assistant', content: decision.text };
    const events = [chunk(delta, null), { ...chunk({}, finish), usage }].map((value) => `data: ${JSON.stringify(value)}\n\n`);
    return { type: 'text/event-stream', body: `${events.join('')}data: [DONE]\n\n` };
  }
  const message = call ? { role: 'assistant', content: null, tool_calls: [call] } : { role: 'assistant', content: decision.text };
  return { type: 'application/json', body: JSON.stringify({ id, object: 'chat.completion', created, model, choices: [{ index: 0, message, finish_reason: finish }], usage }) };
}

/**
 * Serve the script in `directory` on a loopback port.
 *
 * @param {number} port
 * @param {string} directory
 */
export function serve(port, directory) {
  let requests = 0;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (data) => (raw += data));
    req.on('end', () => {
      if (req.method === 'GET' && req.url?.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: MODELS.map((id) => ({ id, object: 'model' })) }));
        return;
      }
      let body = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        // An empty request: no messages, no tools.
      }
      let script = {};
      try {
        script = JSON.parse(readFileSync(join(directory, 'script.json'), 'utf8'));
      } catch {
        // No script yet: every conversation gets a plain text.
      }
      const decision = decide(body, script);
      requests += 1;
      appendFileSync(join(directory, 'requests.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), model: body.model, tools: (body.tools ?? []).length, decision, messages: body.messages ?? [] })}\n`);
      const answer = completion(decision, body, `scripted${requests}`);
      res.writeHead(200, { 'content-type': answer.type });
      res.end(answer.body);
    });
  });
  server.listen(port, '127.0.0.1');
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [port, directory] = process.argv.slice(2);
  serve(Number(port), resolve(directory));
  // The check holds the other end of standard input: when it goes, so does this.
  process.stdin.on('end', () => process.exit(0));
  process.stdin.resume();
}
