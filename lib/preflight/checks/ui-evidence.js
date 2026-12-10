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

// Preflight check: a pull request that changes a component shows it
//
// Upstream's template asks for a screenshot or a video when a pull request
// changes UI, and the maintainer's review blocks without one. /pd:validate
// takes the screenshots; nothing carried them into the body. A sandbox slice
// that changed two components had a body promising its images "in the
// description", where there were none, and its review raised exactly that.
//
// Nothing in the plugin can upload an image to GitHub — there is no API for an
// attachment — so the person does, by dragging a file into a comment box, and
// the body carries the link GitHub writes. On the first pass this lists the
// components the pull request changes and the screenshots the validation took,
// with their files, so the body is written with them in front of it. On the
// second it holds `Screenshot / video of UI` to showing one, or to saying
// `n/a` and why: a placeholder left in, or a screenshot promised for later, is
// one the reviewer does not have.
//
// Upstream's review rules ask a UI change for before and after, and the
// validation takes only the after. The issue's own images — a reporter's
// screenshot of the problem, in the body or a comment — are the before where
// they show the same screen, and links GitHub already serves; so the first
// pass lists them after the validation's, with where each one is.
//
// A component is a `.svelte` file this pull request changes. Whether a change
// to one is visible is not something a grep can say, so `n/a` beside a changed
// component is a warning, for the self-review to judge.

import { join } from 'node:path';

import { issueDir } from '../../config.js';
import { read } from '../../validation.js';
import { mediaIn, saysNotApplicable, sectionOf, skipForBody } from '../body.js';

/** @type {string} */
export const id = 'ui-evidence';

/** @type {boolean} */
export const blocking = true;

/** @type {boolean} */
export const needsBody = true;

/** A component: what renders. */
const COMPONENT = /\.svelte$/;

/** A validation artefact a body can show: an image or a video. */
const VISUAL = /\.(?:png|jpe?g|gif|webp|mp4|mov|webm)$/i;

/**
 * The images the issue itself carries, in its body and its comments, each with
 * where it is: the before of a change to what they show.
 *
 * Read through the reader the command hands over, and only from here, when a
 * component changed and the body is not drafted. A run with no reader — a
 * test, another caller — lists none; a read that fails says so, rather than
 * reading as an issue with no images.
 *
 * @param {import('../index.js').PreflightContext} context
 * @returns {Promise<{images: string[], unread: string|null}>}
 */
async function issueImages(context) {
  if (typeof context.readIssue !== 'function') return { images: [], unread: null };

  let issue;
  try {
    issue = await context.readIssue();
  } catch (error) {
    return { images: [], unread: String(error?.message ?? error).split('\n')[0] };
  }

  const images = mediaIn(issue?.body).map((media) => `issue body — ${media}`);
  for (const comment of issue?.comments ?? []) {
    const by = comment.author?.login ?? 'someone';
    const on = comment.createdAt ? ` on ${String(comment.createdAt).slice(0, 10)}` : '';
    for (const media of mediaIn(comment.body)) images.push(`comment by ${by}${on} — ${media}`);
  }
  return { images, unread: null };
}

/** The visible placeholder /pd:pr writes for a screenshot whose link has not come yet. */
const PLACEHOLDER = /\*\*\[SCREENSHOT\b/i;

/** The summaries `run` writes once it has the body, read back. */
const NONE_CHANGED = /^nothing to show: no component changed$/;
const SHOWN = /^(\d+) component\(s\) changed; Screenshot \/ video of UI shows (\d+) image\(s\) or video\(s\)$/;
const NOT_SHOWN = /^(\d+) component\(s\) changed, and Screenshot \/ video of UI (says n\/a|shows nothing)\b/;
const LEFT_IN = /^a screenshot placeholder is left in\b/;

/**
 * What a summary this check wrote with the body in hand says: how many
 * components changed and how many images or videos the section showed. For
 * preflight.json, which keeps the summary and not the body, and for `pdkit
 * retro facts`, which reads it there. Parsed here, beside the text it parses.
 *
 * Which of the images is the before is not in the summary, and not in the
 * body either: the section shows links, and a link does not say what it is.
 *
 * @param {string} summary
 * @returns {{components: number|null, media: number|null, notApplicable: boolean, placeholder: boolean}|null}
 *   null for a summary of a run without the body
 */
export function shownIn(summary) {
  const text = String(summary ?? '').trim();
  if (NONE_CHANGED.test(text)) return { components: 0, media: null, notApplicable: false, placeholder: false };
  const shown = SHOWN.exec(text);
  if (shown) return { components: Number(shown[1]), media: Number(shown[2]), notApplicable: false, placeholder: false };
  const missing = NOT_SHOWN.exec(text);
  if (missing) return { components: Number(missing[1]), media: 0, notApplicable: missing[2] === 'says n/a', placeholder: false };
  if (LEFT_IN.test(text)) return { components: null, media: null, notApplicable: false, placeholder: true };
  return null;
}

/**
 * The screenshots the validation took: an image or a video attached to a step
 * that was not set aside, with the file it was kept as.
 *
 * @param {import('../index.js').PreflightContext} context
 * @returns {Promise<string[]>}
 */
async function screenshots(context) {
  if (context.route === 'quickfix') return [];
  const record = await read(context.issue, { home: context.home });
  return (record?.steps ?? [])
    .filter((step) => !step.superseded && step.evidence?.kind === 'artefact' && VISUAL.test(step.evidence.path))
    .map((step) => {
      const covers = step.requirements.length > 0 ? ` (${step.requirements.join(', ')})` : '';
      return `${step.id} ${step.title}${covers} — ${join(issueDir(context.home, context.issue), step.evidence.path)}`;
    });
}

/**
 * @param {import('../index.js').PreflightContext} context
 * @returns {Promise<import('../index.js').CheckResult>}
 */
export async function run(context) {
  const components = context.changedFiles.filter((file) => COMPONENT.test(file));
  if (components.length === 0) return { id, status: 'pass', blocking, summary: 'nothing to show: no component changed' };

  const changed = `${components.length} component(s) changed`;
  if (context.prBody === null) {
    const shots = await screenshots(context);
    const before = await issueImages(context);
    const counted = [
      shots.length > 0 ? `${shots.length} screenshot(s) in validation` : null,
      before.images.length > 0 ? `${before.images.length} image(s) on the issue` : null,
    ].filter(Boolean);
    return skipForBody({
      id,
      blocking,
      lead: `${[changed, ...counted].join(', ')} — `,
      remedy:
        'show the change in Screenshot / video of UI, before and after. The validation\'s screenshots are the after: ' +
        'the person drags each screenshot into a comment box on GitHub and gives you the link it writes. The ' +
        'issue\'s own images, listed after them, are the before where they show the same screen, and are links ' +
        'already; with none, ask the person for one. If nothing visible changed, n/a and why. Then run preflight again',
      output: [
        ...components,
        ...shots,
        ...before.images,
        ...(before.unread ? [`the issue's own images could not be read: ${before.unread}`] : []),
      ].join('\n'),
    });
  }

  const shown = sectionOf(context.prBody, 'UI evidence') ?? '';
  if (PLACEHOLDER.test(shown)) {
    return {
      id,
      status: 'fail',
      blocking,
      summary: 'a screenshot placeholder is left in Screenshot / video of UI, and would be published as written',
      remedy: 'replace it with the link GitHub writes for the file, or delete it',
    };
  }

  const media = mediaIn(shown);
  if (media.length > 0) {
    return { id, status: 'pass', blocking, summary: `${changed}; Screenshot / video of UI shows ${media.length} image(s) or video(s)` };
  }

  if (saysNotApplicable(shown)) {
    return {
      id,
      status: 'warn',
      blocking,
      summary: `${changed}, and Screenshot / video of UI says n/a — the self-review judges whether nothing visible changed`,
      output: components.join('\n'),
    };
  }

  return {
    id,
    status: 'fail',
    blocking,
    summary: `${changed}, and Screenshot / video of UI shows nothing and says no n/a`,
    output: components.join('\n'),
    remedy:
      "a screenshot promised for later is one the reviewer does not have: link the validation's screenshots now " +
      '(the first pass lists them), or say n/a and why nothing visible changed',
  };
}
