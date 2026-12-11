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

// The configuration a gh command runs with: the aliases gh reads, read by gh
// itself through lib/gh.js, with what the command gives it — the variables in
// front of it that decide which configuration gh reads. gh looks for it in
// GH_CONFIG_DIR, then under XDG_CONFIG_HOME, then, on Windows, under AppData,
// then in the home directory; gh does the looking, so the order is gh's.
//
// gh reads its configuration from no repository, so where the command runs
// does not change it, and a line that changes directory changes nothing
// here. What the shell fills in, in front of the command, is out of sight:
// the parser's mark, as for git (git-config.js).

import * as gh from '../gh.js';

/** Variables that decide which configuration gh reads. */
const CONFIG_ENVIRONMENT = /^(GH_CONFIG_DIR|XDG_CONFIG_HOME|APPDATA|HOME|USERPROFILE)$/;

/**
 * Whether a variable decides which configuration gh reads.
 *
 * @param {string} name
 * @returns {boolean}
 */
export function decidesConfiguration(name) {
  return CONFIG_ENVIRONMENT.test(name);
}

/**
 * What of a command decides the configuration gh reads for it: the variables
 * in front of it, and why their value is not the one gh will get — the shell
 * fills it in — when one is not.
 *
 * @param {import('./command-parse.js').ParsedCommand} command
 * @returns {{env: Record<string, string>, unseen: string|null}}
 */
export function runsWith(command) {
  /** @type {Record<string, string>} */
  const env = {};
  /** @type {string|null} */
  let unseen = null;

  for (const [index, assignment] of (command.assignments ?? []).entries()) {
    const at = assignment.indexOf('=');
    const name = assignment.slice(0, at);
    const value = assignment.slice(at + 1);
    if (!decidesConfiguration(name)) continue;
    // A leading ~ is the shell's to expand as well.
    if (command.filled?.assignments?.[index] || value.startsWith('~')) {
      unseen ??= `${name} is given a value the shell fills in when the command runs, so the gate cannot read the aliases gh will read`;
      continue;
    }
    env[name] = value;
  }

  return { env, unseen };
}

/**
 * The aliases gh reads with `env` over `base`, the environment the read
 * starts from — the hook's own, which is the shell's.
 *
 * @param {Record<string, string>} env
 * @param {{base?: Record<string, string|undefined>, exec?: Function}} [options]
 * @returns {Promise<{ok: true, aliases: Map<string, string>} | {ok: false, error: string}>}
 */
export async function readAliases(env, options = {}) {
  const read = await gh.aliases({ env: { ...(options.base ?? process.env), ...env }, exec: options.exec });
  return read.ok ? read : { ok: false, error: `gh's aliases could not be read: ${read.error}` };
}
