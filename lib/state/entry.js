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

// What a state asks for before it can be entered, as an ordered list. A move
// the machine allows can still be refused here, each rule after an incident of
// its own. Kept apart from lib/state.js so a new condition is a new entry
// rather than a branch between rules it has nothing to do with; the order of
// the list is the order the refusals are reported in. Nothing here writes.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { issueDir, resolveHome } from '../config.js';
import * as diagnosis from '../diagnosis.js';
import { emptySet, planProblems, refusal as planRefusal } from '../plan-approval.js';
import { entryFor, read as readReview, unresolved } from '../self-review.js';
import { isRecut, isRework, productWork, retriageDue, unallocated } from './machine.js';

/** @typedef {import('./machine.js').State} State */
/** @typedef {import('../state.js').Record_} Record_ */

/**
 * One condition for entering a state. `applies` says whether the move is one
 * the rule is about; `refuse` answers with the text to show, or null.
 *
 * `artefacts` loads lib/artefacts.js for a rule that reads the plan: the
 * facade hands it in, because this module cannot import it without closing a
 * cycle through gate.js. `validation` loads lib/validation.js for the rule
 * that reads the validation on record, for the reason hasCapture gives below:
 * lib/validation.js imports lib/state.js, which imports this module.
 *
 * @typedef {object} EntryRule
 * @property {(move: {from: State, to: State, record: Record_}) => boolean} applies
 * @property {(move: {issue: number, from: State, to: State, record: Record_, meta: object, artefacts: () => Promise<import('../plan-approval.js').PlanChecks>, validation: () => Promise<{latestFinish: (issue: number, options?: {home?: string}) => Promise<import('../validation.js').Finish|null>}>}) => Promise<string|null>} refuse
 */

/**
 * Whether a file is there. Private, and used for one question only: has the
 * previous attempt been looked up.
 *
 * @param {string} file
 * @returns {Promise<boolean>}
 */
async function hasFile(file) {
  try {
    await readFile(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether anything was actually captured for this issue.
 *
 * Counted as files rather than by reading validation.json, and not out of
 * laziness: lib/validation.js imports this module, so importing it back would
 * be a cycle, and re-deriving the record's shape here would give that file a
 * second reader who could disagree with its owner. What is asked instead is the
 * same question archaeology.json answers for the redo route — is there
 * something on disk that only a real run could have put there. `validation/*`
 * holds receipts written by `pdkit validate attach --run`, and evidence.js has
 * no parameter through which output could be handed in, so the file cannot be
 * talked into existing.
 *
 * @param {string} dir
 * @returns {Promise<boolean>}
 */
async function hasCapture(dir) {
  try {
    return (await readdir(dir)).some((name) => name.endsWith('.md'));
  } catch {
    return false;
  }
}

/**
 * What a triaged issue waits for before it is planned, as its route and its
 * requirement set stand: each a condition on the record, answering with the
 * refusal or null, asked in order. A condition of the same kind is one more
 * entry.
 *
 * @type {Array<(issue: number, record: Record_) => string|null>}
 */
const PLANNING_WAITS = [
  // The quickfix route allocates no R-IDs — tracing goes by issue number —
  // and `ids requirement` and `ids freeze` refuse it, so a plan begun on it
  // has no requirement set to freeze and can never be approved. /pd:plan did
  // not ask the route, nor did a move typed by hand: the issue went into
  // planning on `quickfix`, and nothing brought it out. Planning it is
  // choosing the route again, which is triage's: it clears the route on the
  // person's yes, and allocates the R-IDs on the one chosen.
  (issue, record) =>
    record.route === 'quickfix'
      ? `issue ${issue} is on the quickfix route, which allocates no R-IDs: a plan here has no requirement set to freeze, and could never be approved.\n` +
        `  Run: /pd:quickfix ${issue} — the route triage chose.\n` +
        `  To plan it instead, the route is chosen again: /pd:triage ${issue}, which clears it on your yes and allocates the R-IDs on the new one.`
      : null,

  // A move back cleared the route — a rework, an escalation, a quickfix route
  // cleared — and triage has not recorded one since. `pdkit next` named
  // /pd:triage there, and the move went through all the same, recording
  // `standard`, a route nobody chose, with none of what triage writes on the
  // way back: the objection as a requirement, the R-IDs.
  (issue, record) => {
    const back = retriageDue(record);
    return back
      ? `issue ${issue} waits for triage to run again — ${back.line}.\n` +
          `  Run: /pd:triage ${issue}. Planning follows its record step, which records the route chosen again.`
      : null;
  },

  // A route that plans, and no R-ID allocated: a plan here would trace each
  // task to nothing. Triage's record step allocates them; a move to `triaged`
  // typed with a route, an adoption, or a move back from a plan that had none
  // left a record without them, and its plan was approved over an empty set.
  // After the move back's own line, which names the R-IDs among what triage
  // does after it. /pd:plan stops before any work where `pdkit next` names
  // /pd:triage, and this is the move that holds it.
  (issue, record) =>
    unallocated(record)
      ? `issue ${issue} has no requirement allocated, and a plan traces each task to one: approved on an empty set, it would trace nothing.\n` +
        `  Run: /pd:triage ${issue}. Its record step allocates the R-IDs — pdkit ids requirement ${issue}, once for each requirement agreed with you — and planning follows.`
      : null,
];

/** @type {EntryRule[]} */
export const ENTRY_RULES = [
  // The redo route names an ordering, and section 10 puts it in bold: the
  // archaeology comes BEFORE any implementation. Held here rather than asked
  // for in the skill, because a sentence in a prompt is what it was until now.
  //
  // What the check can honestly demand is that the previous attempt was looked
  // up — the facts file is written only from a real lookup, so prose cannot
  // produce it. Whether its lesson was learned is not checkable, and pretending
  // otherwise would be a gate reporting on what it did not do.
  {
    applies: ({ to, record }) => record.route === 'redo' && (to === 'planned' || to === 'quickfix'),
    async refuse({ issue, meta }) {
      const facts = join(issueDir(meta.home ?? resolveHome(), issue), 'archaeology.json');
      if (!(await hasFile(facts))) {
        return (
          `issue ${issue} is on the redo route: the previous attempt has not been looked up.\n` +
          `  Run: pdkit issue history ${issue}\n` +
          `  What was tried, what broke it and what the reviewers objected to comes first — re-implementing ` +
          `to rediscover it is the expensive path, and it is the one this route exists to close.`
        );
      }
      return null;
    },
  },

  // The route a plan is made on: a route that plans, chosen by triage, and the
  // R-IDs it traces, allocated there (PLANNING_WAITS, above). Before the
  // diagnosis's rule, as nextSkill names triage before the diagnosis: a bug
  // is diagnosed on a route that plans, and lib/diagnosis.js reads a cleared
  // route as standard, so a bug on its way back to triage was sent to the
  // diagnosis instead.
  {
    applies: ({ from, to }) => from === 'triaged' && to === 'planned',
    async refuse({ issue, record }) {
      return PLANNING_WAITS.map((waits) => waits(issue, record)).find(Boolean) ?? null;
    },
  },

  // The product work an answer implies is planned straight from `answered`
  // only over R-IDs on record — an answer given after a triage allocated
  // them. A triage that found the answer itself recorded no route and
  // allocated nothing, and the move took that issue into a plan that traced
  // to nothing; on the quickfix route, an answer typed by hand took it into a
  // plan nothing could approve. That work is new scope, and triage settles
  // it: productWork names the way, and the line `pdkit next` prints for
  // `answered` reads the same answer.
  {
    applies: ({ from, to }) => from === 'answered' && to === 'planned',
    async refuse({ issue, record }) {
      if (productWork(record) === 'plan') return null;
      return (
        `issue ${issue} was answered with no requirement allocated${record.route === 'quickfix' ? ', on the quickfix route, which allocates none' : ''}, ` +
        'and the product work the answer implies is new scope: a plan here would trace to nothing.\n' +
        `  Run: /pd:triage ${issue}. It settles that work's requirements and route with you, allocates the R-IDs, and moves the issue from answered to triaged; planning follows.`
      );
    },
  },

  // A bug is reproduced before it is planned. Three of the four bugs that went
  // through a plan had it rebuilt once the cause was finally measured: a first
  // task that reproduced the bug and blamed the other hypothesis, one that
  // attributed a freeze and rewrote the plan, a cause retracted twice because
  // the measurement could not tell the symptom from a look-alike. The plan had
  // been designed from the scouts' map, with nothing that had seen the bug.
  //
  // What the rule can demand is that a diagnosis was recorded, whatever it
  // found — reproduced, not reproduced, a cause outside this repository, or
  // the person's waiver with its reason — not that it found the right cause.
  // For new work only: lib/diagnosis.js says which issues, and an issue
  // planned before the rule existed moves as it did.
  {
    applies: ({ from, to }) => from === 'triaged' && to === 'planned',
    async refuse({ issue, record, meta }) {
      const home = meta.home ?? resolveHome();
      const facts = await diagnosis.facts(record, { home });
      if (!facts.due || facts.outcome !== null) return null;
      return (
        `issue ${issue} is a bug, and nothing has reproduced it yet: a plan designed from the map alone is the plan rebuilt ` +
        `once the cause is measured.\n` +
        `  Run: /pd:diagnose ${issue}\n` +
        `  Planning it without one is the person's call, and takes their reason:\n` +
        `    pdkit diagnosis waive --issue ${issue} --reason "<why it is planned without a diagnosis>"`
      );
    },
  },

  // The approval is what everything after it reads as settled: exec runs the
  // tasks, and the pull requests trace the requirement set. It could be typed
  // all the same. The move checked neither that the plan passes the checks
  // `pdkit plan check` makes nor that the set was frozen, and the freeze was
  // held only by the `&&` in the approval line. Nor that the set held
  // anything: frozen empty, it was approved, and traced nothing. The set
  // comes first in the refusal, then the plan: `pdkit ids freeze` asks both,
  // in that order, so the order the line runs in is the order the fixes are
  // asked for.
  {
    applies: ({ to }) => to === 'plan-approved',
    async refuse({ issue, record, meta, artefacts }) {
      if (unallocated(record)) return emptySet(issue, 'it cannot be approved');

      const plan = await planProblems(issue, { record, checks: await artefacts(), home: meta.home ?? resolveHome() });
      if (!plan.ok) return planRefusal(issue, 'it cannot be approved', plan);

      if (!record.requirements?.frozen) {
        return (
          `issue ${issue}: the requirement set is not frozen, and an approved plan traces a set that cannot move.\n` +
          `  Run: pdkit ids freeze ${issue}, then this move again.`
        );
      }
      return null;
    },
  },

  // The review of the whole branch, before it is cut: upstream's own review
  // skill, the one a maintainer runs on the pull request, run on the commit.
  // /pd:exec runs it once every task has its receipt and fixes what it
  // rejects, because every change is made there; /pd:audit runs it again and
  // only reports. So neither state is entered while the review of the commit
  // the branch stands on is open — and a review of another commit, earlier or
  // later, says nothing about this one, since nothing reviewed the change in
  // between. The verdict is the review's; what is asked here is only that it
  // was recorded, on this commit, by upstream's skill, with nothing open.
  //
  // The commit is the one `pdkit state` stands on, which it resolves itself
  // and refuses to move without; a caller that passes none — a fixture walking
  // the machine — is held to the review on record, as preflight-green is held
  // to the runs on record.
  {
    applies: ({ to }) => to === 'implemented' || to === 'audited',
    async refuse({ issue, to, meta }) {
      const entry = entryFor(await readReview(issue, { home: meta.home ?? resolveHome() }), null, true);
      const how =
        `  pdkit self-review target --issue ${issue} --whole, pd-upstream-review on what it prints, then\n` +
        `  pdkit self-review record --issue ${issue} --whole --report <f>`;
      const phase = to === 'implemented' ? '/pd:exec, once every task has its receipt' : '/pd:audit';

      if (!entry) return `issue ${issue}: the whole branch has not been reviewed by upstream's skill (${phase}):\n${how}`;
      if (!entry.verdict) return `issue ${issue}: the review of the branch on record predates upstream's skill, so it is not the review a maintainer runs (${phase}):\n${how}`;
      if (meta.head && meta.head !== entry.sha) {
        return (
          `issue ${issue}: the review read ${entry.sha.slice(0, 8)}, and HEAD here is ${meta.head.slice(0, 8)}. ` +
          `Run this from the issue's tree; if the branch moved since the review, review the commit it stands on (${phase}):\n${how}`
        );
      }

      const open = unresolved(entry);
      if (open.length === 0) return null;
      return (
        `issue ${issue}: ${entry.verdictText} on ${entry.sha.slice(0, 8)}, ${open.length} finding(s) open — pdkit self-review show --issue ${issue} --whole.\n` +
        `  Every change is made in /pd:exec ${issue}: each finding under the task that owns its file, then the branch is reviewed again.`
      );
    },
  },

  // The validation stands for the tree it ran on. A round of fixes after it —
  // an amendment's tasks, an audit finding fixed in /pd:exec — runs with the
  // issue still `validated`, and on one issue more than a dozen amendments and
  // dozens of tasks ran that way: the code that shipped was never validated,
  // and the evidence described code that no longer existed. So the audit is
  // entered only while the latest finish of the validation ran on the tree the
  // branch stands on, and did not fail. A record that names no tree — one
  // finished before finishes kept their tree — stands for none.
  //
  // Trees, not commits, as preflight compares them: a squash or a reworded
  // message makes a new commit of the same code. The tree is the one
  // `pdkit state` stands on, resolved by the command; a caller that passes
  // none — a fixture walking the machine — is held to the validation on
  // record, as the review's rule above is held to the review on record. After
  // the review's rule, deliberately: an open finding is fixed in /pd:exec,
  // which moves the tree again, and a validation run before the fix would be
  // run twice.
  {
    applies: ({ to }) => to === 'audited',
    async refuse({ issue, meta, validation }) {
      const { latestFinish } = await validation();
      const latest = await latestFinish(issue, { home: meta.home ?? resolveHome() });
      const ran = latest?.tree ? `tree ${latest.tree.slice(0, 8)}${latest.head ? ` at ${latest.head.slice(0, 8)}` : ''}` : null;

      if (!latest || !ran) {
        return (
          `issue ${issue}: no validation on record names the tree it ran on, so none stands for the code the audit reads.\n` +
          `  Run: /pd:validate ${issue}, which ends in pdkit validate finish from the issue's tree.`
        );
      }
      if (meta.tree && meta.tree !== latest.tree) {
        return (
          `issue ${issue}: the validation ran on ${ran}, and the tree here is ${meta.tree.slice(0, 8)}${meta.head ? ` at ${meta.head.slice(0, 8)}` : ''}. ` +
          `Run this from the issue's tree; if the branch moved since the validation, it runs again on the code the branch holds:\n` +
          `  /pd:validate ${issue}`
        );
      }
      if (latest.outcome === 'fail') {
        return (
          `issue ${issue}: the validation of ${ran} failed ${latest.failed.join(', ') || 'a step'}. A failure is a finding about the change:\n` +
          `  it is fixed in /pd:exec ${issue}, then /pd:validate ${issue} runs again on the fixed tree.`
        );
      }
      return null;
    },
  },

  // The state the whole design rests on, and until now the only one that could
  // simply be asserted. Section 1 states it as the hard rule — a push token is
  // issued from `preflight-green` and nowhere else — and the gate does check it.
  // Nothing checked that it was true. `slices-approved -> preflight-green` is a
  // legal move, so the entire chain of gates could be replaced by typing the
  // name of its outcome. Walked into on a live run: a session set it by hand
  // after a slice graph landed, opened a token, and pushed.
  //
  // Now it is earned from the file preflight writes. Same device as `answered`
  // above and the redo route below: a state is reachable when something on disk
  // exists that only a real run could have put there. The difference is that
  // preflight used to write nothing at all — it printed a report and forgot it —
  // which is why this was the one rule with no evidence behind it.
  {
    applies: ({ to }) => to === 'preflight-green',
    async refuse({ issue, meta }) {
      const { evidence } = await import('../preflight/record.js');
      const found = await evidence(issue, { home: meta.home ?? resolveHome(), head: meta.head ?? null, branch: meta.branch ?? null });

      if (!found.ok) {
        return (
          `issue ${issue} has not been shown to be ready to publish:\n` +
          found.problems.map((problem) => `    ${problem}\n`).join('') +
          `  Run: pdkit preflight ${issue}${meta.slice ? ` --slice ${meta.slice}` : ''}, then again with --body-only --body <file>\n` +
          `  This state is what the push gate opens from, so asserting it is asserting every check under it.`
        );
      }
      return null;
    },
  },

  // An answer published instead of a diff is still subject to the rule that
  // decides everything else here: the outcome follows what is attached. A
  // workaround nobody ran is a suggestion, and a suggestion posted on someone
  // else's tracker in the voice of a finding is worse than silence — the
  // reporter spends their evening on it.
  //
  // Deliberately narrow, and the wording says so: this proves something was
  // captured, not that the workaround works. Nothing here can check the second,
  // and claiming it would be a gate reporting on what it did not do — the same
  // boundary invariant 5 draws around PASS.
  {
    applies: ({ to }) => to === 'answered',
    async refuse({ issue, meta }) {
      const dir = issueDir(meta.home ?? resolveHome(), issue);
      if (!(await hasCapture(join(dir, 'validation')))) {
        return (
          `issue ${issue} has nothing captured, so there is no answer to publish yet.\n` +
          `  Run the reproduction and the workaround, and attach them:\n` +
          `    pdkit validate attach --issue ${issue} --title "<what this step shows>" --run "<command>"\n` +
          `  Steps that were reasoned about rather than run are how a workaround costs a reporter an evening.`
        );
      }

      if (!meta.reason?.trim()) {
        return `issue ${issue}: --reason is required — what the answer is, in one line, for the reader who finds this state in six months`;
      }
      return null;
    },
  },

  // Going back to triage from a published pull request is a rework, and it is
  // the one transition whose reason cannot be reconstructed from anything else
  // on disk: the diff still exists, the pull request is still open, and only
  // this line says why the work is being done again.
  // A re-cut from an approved or published graph is the same kind of event:
  // the graph that was approved is not the one that will ship, and only this
  // line says why.
  {
    applies: ({ from, to }) => isRecut(from, to),
    async refuse({ issue, meta }) {
      if (!meta.reason?.trim()) {
        return `issue ${issue}: a re-cut needs --reason "<why the approved graph is not the one to ship>"`;
      }
      return null;
    },
  },

  {
    applies: ({ from, to }) => isRework(from, to),
    async refuse({ issue, meta }) {
      if (!meta.reason?.trim()) {
        return (
          `issue ${issue}: a rework needs --reason "<what the review rejected>".\n` +
          `  The pull request stays open and the branch stays as it is; what changes is that triage runs again.`
        );
      }
      return null;
    },
  },

  // Dropping the work ends the issue: `abandoned` is terminal, and the line
  // its move carries is all the history and the journal keep of why, which
  // /pd:retro reads there. The skills pass one with the move, and a move typed
  // without it was accepted all the same. The rule holds the move, not the
  // record: an issue abandoned before it keeps its move as it was, and
  // /pd:retro says no reason was recorded.
  {
    applies: ({ to }) => to === 'abandoned',
    async refuse({ issue, meta }) {
      if (!meta.reason?.trim()) {
        return (
          `issue ${issue}: --reason is required — why the work is dropped, in one line: ` +
          'nothing follows abandoned, and the line is all its history and the journal keep of why'
        );
      }
      return null;
    },
  },

  // Triage over an issue that is already triaged, in two cases. An issue a
  // move back brought back with its route cleared, where triage runs again —
  // the objection read, or the requirements an escalated quickfix never had
  // derived from the issue — and chooses the route again, and this move
  // records it. And an issue on the quickfix route that the person wants
  // planned, before /pd:quickfix has moved it: this move, naming no route,
  // clears it, and triage runs again as in the first case. Cleared first and
  // recorded after, because the R-IDs come in between: `ids requirement`
  // refuses the quickfix route, and a route recorded over it in one move
  // would leave a plan with none. On a record with any other route there is
  // nothing to choose again, and a second triage over a live one is what
  // /pd:reset or a rework is for.
  {
    applies: ({ from, to }) => from === 'triaged' && to === 'triaged',
    async refuse({ issue, record, meta }) {
      if (record.route === 'quickfix') {
        if (meta.route) {
          return (
            `issue ${issue} is on the quickfix route, and triage records a route only once it is cleared: the R-IDs a route that plans ` +
            `needs are allocated in between, and the quickfix route allocates none.\n` +
            `  /pd:triage ${issue} clears it on your yes: pdkit state ${issue} --to triaged --reason "<why the route is chosen again>", with no --route.`
          );
        }
        if (!meta.reason?.trim()) {
          return `issue ${issue}: --reason is required — why the quickfix route is cleared, in one line, as any triage records what the person decided`;
        }
        return null;
      }
      // Worded as the edge refusal it is for this record, so whoever prints it
      // names the way back as for any other move that does not exist.
      if (record.route) {
        return (
          `triaged -> triaged is not an allowed transition for issue ${issue} while it has its route (${record.route}): ` +
          `it records a route chosen again once a move back has cleared it, and clears the quickfix route before any code`
        );
      }
      if (!meta.route) return `issue ${issue}: --route <route> is required — triaging it again is choosing its route again`;
      if (!meta.reason?.trim()) return `issue ${issue}: --reason is required — what the person decided, in one line, as in any triage`;
      return null;
    },
  },

  // Back from an answer, for the product work it implied: triage's record
  // step, which settles that work's requirements and route and records the
  // route in this move, after the R-IDs. So it asks for the route and the
  // reason, as the move from `triaged` to itself does where a move back
  // cleared the route. Without a route the issue would stand on `triaged`
  // with none, and no move back on record to send it to triage again.
  {
    applies: ({ from, to }) => from === 'answered' && to === 'triaged',
    async refuse({ issue, meta }) {
      if (!meta.route) return `issue ${issue}: --route <route> is required — triage records the route of the product work the answer implied`;
      if (!meta.reason?.trim()) return `issue ${issue}: --reason is required — what the person decided, in one line, as in any triage`;
      return null;
    },
  },

  // A part of the issue landed. Only `pdkit close --part` makes the move: it
  // has read every pull request of the cycle merged, and archives the cycle's
  // record beside the move. Typed by hand, the move would leave the last
  // part's plan, tasks and slices on disk for the next part to plan over.
  {
    applies: ({ to }) => to === 'part-merged',
    async refuse({ issue, meta }) {
      if (!meta.landed) {
        return (
          `issue ${issue}: pdkit close ${issue} --part makes this move — it reads every pull request of this part merged, ` +
          'and archives the part\'s record so the next one starts from triage'
        );
      }
      return null;
    },
  },

  // The next part of the issue, from its triage's record step, as for the
  // product work an answer implied: the route is the next part's, and the
  // reason says what the person decided about it.
  {
    applies: ({ from, to }) => from === 'part-merged' && to === 'triaged',
    async refuse({ issue, meta }) {
      if (!meta.route) return `issue ${issue}: --route <route> is required — triage records the route of the next part`;
      if (!meta.reason?.trim()) return `issue ${issue}: --reason is required — what the person decided, in one line, as in any triage`;
      return null;
    },
  },
];
