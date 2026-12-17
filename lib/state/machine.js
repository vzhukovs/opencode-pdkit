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

// The issue state machine (spec section 1), as data: the states, the edges
// between them, who may act from where, and what runs next. Nothing here
// reads or writes a file; the record on disk, and every write to it, stay in
// lib/state.js (invariant 1), which re-exports this file under the names
// callers know.

/** @typedef {'new'|'triaged'|'quickfix'|'planned'|'plan-approved'|'implemented'|'validated'|'audited'|'sliced'|'slices-approved'|'preflight-green'|'pr-open'|'review-in-progress'|'answered'|'part-merged'|'merged'|'resolved'|'abandoned'} State */

/**
 * Allowed transitions. A transition absent from this table is not "unusual",
 * it is rejected — including transitions an agent is convinced are correct.
 *
 * @type {Record<State, State[]>}
 */
export const TRANSITIONS = {
  // Triage runs here, and two of the ways it ends are not a route. An issue
  // not to be worked on goes to `abandoned`: `invalid` is the finding that
  // there is no work, not a way of doing it (ROUTES, below). An answer instead
  // of a diff goes to `answered`, when the triage itself finds the cause
  // outside our tree. Each move is made from where the triage runs — here, or
  // `triaged` when it runs again after a move back cleared the route (RETRIAGE,
  // below) — since a move to `triaged` first would record a route nobody
  // chose. With `triaged` alone, both endings the triage skill names were
  // refused here.
  //
  // None of the three starts the work halfway, which is what `pdkit reset`
  // relies on when it removes a record and the issue reads `new` again: the
  // next cycle starts where a cycle starts. `answered` asks for a capture, and
  // the reset moves the earlier ones out with the rest of the record.
  'new': ['triaged', 'answered', 'abandoned'],
  // `answered` from each of the states where the finding actually arrives.
  // Sometimes the cause is outside our tree and the triage sees it, from `new`,
  // or from here when it runs again; more often the investigation is the work,
  // and by then the issue is here, after a bug's diagnosis, or `planned`.
  // Measured on #18284, where the report is a real, reproducible bug in
  // podman-desktop and the cause is a version skew between the podman client
  // and the machine it drives — nothing in this repository to change, and a
  // reproduction, a detector command and a workaround to publish.
  //
  // `triaged` to itself, for two moves of triage's own. Where a move back
  // cleared the route, triage runs again, and its move is what records the
  // route it chose and the decisions behind it, in the journal like any
  // triage. On the quickfix route, before /pd:quickfix has moved the issue,
  // the same edge naming no route clears it: the person wants the issue
  // planned, and triage chooses the route again. An entry rule holds the edge
  // to those two. Not a move to offer anywhere else, so movesFrom leaves it
  // out.
  'triaged': ['quickfix', 'planned', 'answered', 'abandoned', 'triaged'],
  'quickfix': ['preflight-green', 'triaged'],
  // Back to `triaged` from a plan is the person's own move, `pdkit state --to
  // triaged`: no phase makes it, and neither command that goes back takes it —
  // `issue rework` is for a published pull request and `issue escalate` for a
  // quickfix, and a plan is neither. The edge is as old as the table, and no
  // reason for it was ever written down.
  'planned': ['plan-approved', 'triaged', 'answered'],
  'plan-approved': ['implemented'],
  'implemented': ['validated'],
  'validated': ['audited'],
  'audited': ['sliced'],
  'sliced': ['slices-approved'],
  // Back to sliced from everywhere a graph can still be wrong after approval,
  // and that is everywhere up to and including an open pull request. Review
  // has asked for three published pull requests to become one with three
  // commits; the edge is what lets `pdkit slice join` put the new
  // graph in front of a human again rather than straight into branches.
  'slices-approved': ['preflight-green', 'sliced'],
  'preflight-green': ['pr-open', 'sliced'],
  // Back to preflight-green from pr-open, because an issue with three slices
  // passes through it three times. The gate is issued per branch and only from
  // preflight-green (section 1), so without this edge the second slice of a
  // sliced issue could never be pushed — and widening GATE_ELIGIBLE instead
  // would open a way around preflight itself, which is the one thing that set
  // is narrow to prevent.
  // Back to triage from an open pull request, because "the reviewer rejected
  // the approach" is a normal outcome of review in someone else's repository
  // and the machine had no way to say it. Without this edge the only moves from
  // here are to push again — which assumes the design survived — or to abandon,
  // which throws away an issue that is still worth doing. Found on #17577,
  // where a maintainer named the alternative design in the review body.
  //
  // Not a shortcut back into planning: it lands on `triaged`, so the route is
  // chosen again and planning runs from the issue rather than from the diff
  // that was refused. The same ordering escalate enforces, for the same reason.
  //
  // `pr-open` is the pull request waiting on its reviewer; `review-in-progress`
  // is a round of ours on the review, under way. `pdkit pr decisions` starts
  // it, once the person's decisions for the round are kept: those decisions
  // are what the round acts on. Before it did, nothing entered the state but
  // a move typed by hand, and the machine could not tell a pull request
  // waiting on its reviewer from one waiting on us.
  //
  // `part-merged` from either, for an issue upstream carries over several pull
  // requests that are not one change set: an epic's part, landed, while the
  // issue stays open for the next part, and the pull request that closes it
  // may not even be ours. `merged` claimed the issue was done and removed its
  // trees; a reset forgot the part had ever landed. See lib/part.js.
  'pr-open': ['preflight-green', 'review-in-progress', 'sliced', 'triaged', 'part-merged', 'merged', 'abandoned'],
  // A round that pushes ends at pr-open through preflight-green, which
  // `publish --pr` earns before the push and leaves after it. Back to pr-open
  // directly for a round that ends without a push: one that answered with
  // replies alone — an answer, a reasoned reject, a deferral — which
  // /pd:pr-sync's last step moves, and one rolled back, which `pdkit rollback`
  // moves itself (ROUND_START). Without this edge the issue stayed in a round
  // that was over, and `pdkit next` went on naming it while the pull request
  // waited on its reviewer.
  'review-in-progress': ['preflight-green', 'pr-open', 'sliced', 'triaged', 'part-merged', 'merged', 'abandoned'],
  // Answered is deliberately NOT terminal, and that is the correction the run
  // on #18284 made to its own design. The obvious move was a terminal state
  // meaning "settled without a diff" — but the moment the findings are posted,
  // the issue is not settled: it is waiting on the reporter to confirm, which
  // is exactly where #18284 sits, with one reporter asked to check and another
  // saying they cannot. The machine could already wait on a reviewer
  // (`pr-open`, `awaiting-review`) and could not wait on a reporter.
  //
  // Four exits, because all of them happen. They confirm and it closes; nobody
  // ever answers; or the answer turns out to imply product work — on #18284
  // the obvious candidate is that Podman Desktop shows a 6.0.1 client driving
  // a 5.8.2 machine and says nothing.
  //
  // That work is new scope, not the report the answer settled: its
  // requirements and its route are triage's to settle with the person, as in
  // any triage, and triage's record step takes the edge back to `triaged` and
  // records the route it chose. The move to `planned` stays for a record that
  // already holds R-IDs — an answer given after a triage allocated them — and
  // is refused on one that holds none: a triage that found the answer itself
  // recorded no route and allocated nothing, and a plan there would trace to
  // nothing (lib/state/entry.js).
  'answered': ['resolved', 'planned', 'triaged', 'abandoned'],
  // A part of the issue landed, and the issue goes on: not terminal, because
  // at the moment it is entered the rest of the issue is waiting on us. Three
  // exits. The next part starts at triage, which settles its requirements and
  // route like any triage; the issue ends, by a pull request of ours or of
  // somebody else's, and `pdkit close --finish` records it; or the rest is
  // dropped. `pdkit close --part` is the only way in: it archives the cycle's
  // record, so the next part does not plan over the last one's tasks.
  'part-merged': ['triaged', 'merged', 'abandoned'],
  'merged': [],
  // Settled, and not by a diff of ours. Distinct from `merged`, which claims a
  // change landed, and from `abandoned`, which says the work was dropped —
  // here the work is the entire deliverable and it was published. Reading one
  // of the other two would be false in a way nothing else on disk corrects.
  'resolved': [],
  'abandoned': [],
};

/**
 * The moves to offer from a state: its edges, less the one back to itself.
 * The edge from `triaged` to itself records a route chosen again after a move
 * back cleared it, or clears a quickfix route for triage to choose again;
 * offered on every triaged issue, it would read as something to do.
 *
 * @param {State} state
 * @returns {State[]}
 */
export function movesFrom(state) {
  return (TRANSITIONS[state] ?? []).filter((to) => to !== state);
}

/**
 * The move that starts a review round of ours: `pdkit pr decisions` makes it
 * once the round's decisions are kept. The one change of state a rollback
 * takes back: the phase that made it is undone, its decisions with it, and
 * the edge the other way ends the round — a move the history keeps, not the
 * record rewritten. Every other change of state refuses a rollback.
 */
export const ROUND_START = Object.freeze({ from: /** @type {State} */ ('pr-open'), to: /** @type {State} */ ('review-in-progress') });

/**
 * A re-cut: back to `sliced` from anywhere but `audited`.
 *
 * @param {State} from
 * @param {State} to
 * @returns {boolean}
 */
export const isRecut = (from, to) => to === 'sliced' && from !== 'audited';

/**
 * A rework: back to `triaged` from a published pull request. `pdkit issue
 * rework` takes it, and runs from these states only.
 *
 * @param {State} from
 * @param {State} to
 * @returns {boolean}
 */
export const isRework = (from, to) => to === 'triaged' && (from === 'pr-open' || from === 'review-in-progress');

/**
 * An escalation: back to `triaged` from a quickfix that outgrew the route's
 * thresholds. `pdkit issue escalate` takes it, and runs from `quickfix` only.
 *
 * @param {State} from
 * @param {State} to
 * @returns {boolean}
 */
export const isEscalation = (from, to) => to === 'triaged' && from === 'quickfix';

/**
 * The moves back to `triaged` that clear the route for triage to choose
 * again, each with what triage does after it — the line `pdkit next` names.
 * What each brings back is triage's, so that is where the issue goes, and the
 * move to `planned` waits for it (lib/state/entry.js).
 *
 * A rework brings back a reviewer's objection, usually a requirement nobody
 * wrote down. An escalation brings back a fix that outgrew the quickfix
 * route, which allocates no R-IDs: triage alone allocates them, from the
 * issue, and a plan begun without them has no requirement set to freeze. A
 * quickfix route cleared before any code — triage's own move, on the
 * person's yes, when the issue is to be planned instead — brings back the
 * same want of R-IDs, with no fix written.
 *
 * @type {Array<{is: (from: State, to: State) => boolean, line: string}>}
 */
const RETRIAGE = [
  {
    is: isRework,
    line: 'the review rejected the approach: what it objected to becomes a [review] requirement, and the route is chosen again',
  },
  {
    is: isEscalation,
    line:
      'the quickfix was escalated: the requirements are derived from the issue, with the code written as evidence ' +
      'rather than the answer, their R-IDs allocated, and the route chosen again',
  },
  {
    // Triage's other move from `triaged` to itself records a route, and its
    // entry rule asks for one: the move from `triaged` to itself that left
    // none on record is this one.
    is: (from, to) => from === 'triaged' && to === 'triaged',
    line: 'the quickfix route was cleared with no code written: the route is chosen again, and R-IDs are allocated on the new one',
  },
];

/**
 * The move back that triage is due to run again after, or undefined: the last
 * move on record is one of RETRIAGE, and the route it cleared is still unset.
 * Triage's own move, from `triaged` to itself, records the route, and with it
 * the issue goes on as any triaged issue does.
 *
 * Read by nextSkill, which names /pd:triage while it is due, and by the entry
 * rule that holds the move to `planned` until then: one answer for both, so
 * the step named and the move refused cannot disagree.
 *
 * @param {{state: string, route?: string|null, history?: Array<{from: string, to: string}>}} record
 * @returns {(typeof RETRIAGE)[number]|undefined}
 */
export function retriageDue(record) {
  const last = record.history?.at(-1);
  if (record.state !== 'triaged' || record.route || !last) return undefined;
  return RETRIAGE.find((back) => back.is(/** @type {State} */ (last.from), /** @type {State} */ (last.to)));
}

/**
 * Whether a record is on a route that plans and holds no R-ID: a plan made on
 * it would trace each task to nothing. A route that plans is any but
 * quickfix, which allocates none by design and is never planned; a record
 * with no route counts as standard, the route the move to `planned` records
 * for it.
 *
 * Only triage's record step allocates R-IDs, and a record could reach a plan
 * without one: a move to `triaged` typed with a route, a move back from a
 * plan that had none, an answer triage found itself, an adoption. Its plan
 * was approved over an empty set, and everything that reads the set after
 * the approval — the audit's trace, the pull request's table, validation's
 * `--requirement` — read nothing. Read by nextSkill and nextStep, which name
 * the allocation while this holds, and by the rules that refuse a plan and
 * its approval here (lib/state/entry.js) and the freeze (lib/state.js), so
 * the step named and the move refused cannot disagree.
 *
 * A record that carries no set says nothing about one, and is not read as
 * empty: every record lib/state.js reads carries one.
 *
 * @param {{route?: string|null, requirements?: {ids?: string[]}}} record
 * @returns {boolean}
 */
export function unallocated(record) {
  const ids = record.requirements?.ids;
  return record.route !== 'quickfix' && Array.isArray(ids) && ids.length === 0;
}

/**
 * Where the product work an answer implies is taken up: `plan`, straight from
 * `answered`, when the record holds the R-IDs a plan traces — an answer given
 * after a triage that allocated them — and otherwise `triage`, which settles
 * that work's requirements and route and takes the issue back to `triaged`.
 * The quickfix route goes to triage too: it allocates none, and a plan on it
 * could never be approved.
 *
 * Read by nextStep's line for `answered` and by the entry rule that holds
 * `answered -> planned`, so the line and the refusal cannot disagree.
 *
 * @param {{route?: string|null, requirements?: {ids?: string[]}}} record
 * @returns {'plan'|'triage'}
 */
export const productWork = (record) => (record.route === 'quickfix' || unallocated(record) ? 'triage' : 'plan');

/**
 * States a consent token may be issued from, by what is being written.
 *
 * Two kinds, because stage 4 introduced a write that has no branch. Pushing
 * publishes code and is allowed from exactly one state; replying to a review
 * thread publishes a sentence, belongs to no branch, and happens when the issue
 * is in review — where preflight has nothing to say about it.
 *
 * Here rather than in the config, and `gates.require_states` was deleted for
 * this reason: the only thing such a key can really do is WIDEN the list, and a
 * widened push list is a token issued before preflight. The whole plugin rests
 * on the unwanted input not existing (receipts, the verify verdict), and a knob
 * that opens the gate wider contradicts exactly that.
 *
 * `merged` is on the reply list, and it was added by walking into the refusal it
 * fixes. A reviewer asked a question on #18561 a week after it merged; answering
 * is an ordinary continuation of the same review conversation, and the gate said
 * the issue was merged and refused. That is the failure section 6 names for the
 * tracker rules — a gate that cannot open is worse than a refusal that says what
 * to do — except here there is no route saying a human posts it instead, because
 * replying on your own pull request is exactly what `pr reply` is for.
 *
 * It widens nothing about publishing code. `push` is still one state, and a
 * reply token cannot be found for a push: the keys are of different kinds, which
 * is the hole stage 4 closed. What it authorizes is a sentence on a pull request
 * that already exists.
 */
export const GATE_ELIGIBLE = {
  push: ['preflight-green'],
  reply: ['pr-open', 'review-in-progress', 'merged'],
};

/** The kinds of write a token can be issued for. */
export const GATE_KINDS = Object.keys(GATE_ELIGIBLE);

/** States a graph may be re-cut by joining slices from. */
export const JOIN_ELIGIBLE = ['sliced', 'slices-approved', 'preflight-green', 'pr-open', 'review-in-progress'];

/** States a slice branch may be cut from. */
export const MATERIALIZE_ELIGIBLE = ['slices-approved', 'preflight-green', 'pr-open', 'review-in-progress'];

/**
 * States the review of the whole branch may run from, until it is cut.
 *
 * `plan-approved`, where `/pd:exec` reviews the branch once every task has its
 * receipt, and fixes what the review rejects before `implemented`; the states
 * after it up to `audited`, where an exec round fixes what the audit reported
 * and `/pd:audit` reads the branch again; and `quickfix`, whose one session
 * writes the fix and reviews it the same way. After the cut each pull request
 * is reviewed on its own.
 *
 * @type {State[]}
 */
export const WHOLE_REVIEW_ELIGIBLE = ['quickfix', 'plan-approved', 'implemented', 'validated', 'audited'];

/**
 * States the validation runs again from, its finish kept with the tree it ran
 * on and no move made: `validated`, where a round of fixes before the cut
 * runs, and every state after it up to review, where a round of fixes lands
 * on a slice's branch. `pdkit validate finish` attempted the move to
 * `validated` from each of them and printed the refusal, as though the finish
 * had gone wrong: there is no edge back, and the finish is the whole of what
 * changed. With no spec codified, a finish from one of them asks for a step
 * measured on its tree, as from `validated` (lib/validation/measured.js).
 *
 * @type {State[]}
 */
export const REVALIDATE_ELIGIBLE = ['validated', 'audited', 'sliced', 'slices-approved', 'preflight-green', 'pr-open', 'review-in-progress'];

/**
 * States in which `pdkit next` holds the codified e2e to the slice that ships
 * it: after the cut, before a push that no round of /pd:pr-sync makes —
 * /pd:pr's, and in `pr-open` the next slice's, or nothing to push at all. A
 * round under way, and the push /pd:pr-sync makes of a rebase, run the e2e at
 * their own preflight step, and nextSkill names them first; in
 * `review-in-progress` the round is under way by definition.
 *
 * @type {State[]}
 */
export const SERIES_STATES = ['slices-approved', 'preflight-green', 'pr-open'];

/**
 * States in which `pdkit next` reads the slices of a graph as `pr create`
 * would answer for them (lib/next-context.js), and names the step the
 * refusal to open one names: /pd:pr opens a slice from each, and publish
 * refuses a slice on the end of one whose pull request merged or closed, or
 * stacked on a closed one, from each alike. In `slices-approved` a re-cut
 * brings the issue back with its pull requests kept, and a slice can stand
 * there on a settled slice's end; `preflight-green` is a publish that stopped
 * partway, and publish from it opens whichever branch is checked out.
 * `pr-open` also reads the next slice to open, which /pd:pr runs for from
 * there; the other two name /pd:pr as their own step. All three read a
 * publish that stopped after its push, which /pd:pr finishes, before anything
 * that moves its branch — on every issue, one with a graph of one slice or
 * none among them.
 *
 * @type {State[]}
 */
export const STACK_STATES = ['slices-approved', 'preflight-green', 'pr-open'];

/**
 * States a task may be started from.
 *
 * From the approval on, and not before it: until then the requirement set and
 * the tasks can still move under the code, and an exec that started on a
 * `planned` issue was held back by a sentence in the skill and nothing else.
 * Every state after it up to review stays open, because an amendment's tasks
 * run there — validation that found the plan wrong, a reviewer who asked for
 * more — and none of those states has a way back. Not from a settled issue.
 *
 * @type {State[]}
 */
export const EXEC_ELIGIBLE = [
  'plan-approved',
  'implemented',
  'validated',
  'audited',
  'sliced',
  'slices-approved',
  'preflight-green',
  'pr-open',
  'review-in-progress',
];

/**
 * States a task may be dropped from the plan in, its ownership forgotten and
 * its ID kept spent: before the approval, while the plan is a draft that
 * /pd:plan and its revisions rewrite. `triaged` as well as `planned`, because
 * the first plan is written and its tasks synced before `planned` is entered.
 *
 * After the approval a task leaves the plan only by withdrawal, which an
 * amendment records and which keeps the task's ID beside the reason.
 *
 * @type {State[]}
 */
export const DROP_ELIGIBLE = ['triaged', 'planned'];

/**
 * The routes triage can choose (section 4).
 *
 * `invalid` is deliberately not here: it is not a way of doing the work, it is
 * the finding that there is none, and the machine already expresses it as the
 * `abandoned` state. A route nothing can ever leave would be a second spelling
 * of a state that exists.
 *
 * Until 2026-08-01, in the Claude Code version, this vocabulary lived in three
 * places and disagreed in all of them: state.js knew two values,
 * lib/preflight/index.js declared four, and section 4 asked for five. Nothing
 * broke, because the only consumer asks about `quickfix` — but `multi-slice`
 * and `redo` could not be recorded at all, which is why the redo route had no
 * way to exist beyond a sentence in a skill.
 */
export const ROUTES = ['standard', 'quickfix', 'multi-slice', 'redo'];

/**
 * The skill that advances an issue out of each state.
 *
 * Written because its absence produced a real failure. Nothing in the plugin
 * ever named the next command: every skill ends on a `pdkit state --to` call and
 * stops, and what the machine prints is `next: implemented` — a STATE. Seven of
 * the eight states in the chain are spelled like the command that reaches them
 * (`triaged`/triage, `planned`/plan, `validated`/validate …), so a model handed
 * "next: implemented" applies the pattern and types `/pd:implement`, which does
 * not exist. Observed on a live run, at exactly the one state whose name and
 * command diverge.
 *
 * The table is here rather than in the skills for the reason the architecture
 * gives for hooks: a handoff that lives only in prose is a handoff that holds
 * most of the time. The skills say it too — but this is what is printed by the
 * command the model has just run, whether or not it read anything.
 *
 * `null` is not a gap. It means the next move is not a skill: a terminal state,
 * or an approval that is a person's to give.
 *
 * @type {Record<State, string|null>}
 */
export const ADVANCES = {
  'new': 'triage',
  // The quickfix route overrides this, and so does a move back that cleared
  // the route, which goes back to /pd:triage until triage has run after it, a
  // record with no R-ID allocated, which goes back to it for them, and a bug
  // not yet diagnosed, which goes to /pd:diagnose; see nextSkill.
  'triaged': 'plan',
  // Until a run of every preflight check found nothing that blocks on the tree
  // the branch stands on; then /pd:pr. /pd:preflight moves no state — the
  // issue is `quickfix` until /pd:pr's publish earns preflight-green — so the
  // run on record is what says it has been through; see nextSkill.
  'quickfix': 'preflight',
  // The plan's review is /pd:plan's own: the critic, the person's decisions on
  // its findings and the revision run there, and nextStep says where it
  // resumes. A review in a phase of its own sent the plan between sessions
  // and back once a round, and the approval is still the person's. A plan on
  // a record with no R-ID — an adopted one — has them allocated first, which
  // is a command, not a phase; see nextStep.
  'planned': 'plan',
  'plan-approved': 'exec',
  'implemented': 'validate',
  // While the latest finish of the validation stands for the tree the branch
  // is on. A round of fixes after it runs with the issue still here, so a tree
  // that moved goes back to /pd:validate, and a validation of this tree that
  // failed to /pd:exec; see nextSkill.
  'validated': 'audit',
  'audited': 'slice',
  // Approval is a human action, and branches are cut from it.
  'sliced': null,
  // Not /pd:preflight: under a graph there is nothing to check until /pd:pr
  // has materialized the slice's branch, and preflight is its step 3. Not
  // while the slice that ships the codified spec has files no series of it on
  // record ran on: /pd:validate first. Nor while a slice stands on the end of
  // one whose pull request merged or closed, or is stacked on a closed one:
  // the step the refusal to open it names, ABOVE_SETTLED's, first — unless a
  // publish stopped after its push, which /pd:pr finishes before either; see
  // nextSkill.
  'slices-approved': 'pr',
  'preflight-green': 'pr',
  // Waiting on the reviewer, so the dashboard — unless a publish stopped
  // after its push, which /pd:pr finishes first; a maintainer's posted run of
  // upstream's review requested changes on the head, or a local branch no
  // longer stands where its pull request does: /pd:resume rebases and pushes
  // nothing, and the push is /pd:pr-sync's. After those, a slice still on the
  // end of one whose pull request merged or closed, ABOVE_SETTLED's; the
  // validation, while the slice that ships the codified spec has files no
  // series of it on record ran on; and the next slice to open, /pd:pr's. See
  // nextSkill.
  'pr-open': 'pr-status',
  // A round of ours is under way, and /pd:pr-sync carries it on — on the pull
  // request its decisions were kept for, when lib/next-context.js can tell,
  // and otherwise on one whose branch moved.
  'review-in-progress': 'pr-sync',
  // Once the reporter confirms. The product work an answer implies is the
  // person's call, and goes on in /pd:triage or /pd:plan; see nextStep.
  'answered': 'close',
  // The next part starts at triage; the end of the issue is nextStep's second
  // line.
  'part-merged': 'triage',
  'merged': null,
  'resolved': null,
  'abandoned': null,
};

/**
 * The skill that moves a slice on from the end of a slice whose pull request
 * merged or closed, by what became of it.
 *
 * Merged, as upstream squashes it, the base branch does not have the commit
 * the slice above stands on, and a pull request against it would carry the
 * merged slice's commits again: /pd:resume moves the branch past the merge.
 * Closed without merging, the work below will not land: what the slice above
 * carries is a new cut, /pd:slice, approved again. One table, because three
 * places name it and must name the same: the refusal of `pr create` and
 * `publish` (lib/publishing.js), the line `pdkit next` writes (nextStep), and
 * the step `/pd:pr-status` names, which is that line.
 */
export const ABOVE_SETTLED = Object.freeze({ merged: 'resume', closed: 'slice' });

/**
 * Arguments each skill takes, where they are not the issue number.
 *
 * `<pr>` stays a placeholder on purpose: the number lives in `prs.json`, and
 * this module is not its reader. Where it can be told — a posted review that
 * requested changes, a review round under way, a branch that no longer stands
 * where its pull request does — lib/next-context.js reads it there and hands
 * it in, and nextStep names it. Otherwise a placeholder the caller has to
 * fill is honest; a number guessed here would be wrong on any issue with more
 * than one.
 */
const ARGUMENTS = {
  'pr-status': '',
  'pr-sync': ' <pr>',
};

/**
 * Facts from outside the record that change what runs next.
 *
 * Passed in, because this module touches no file; lib/next-context.js gathers
 * them. Three are about `planned`, each a point /pd:plan resumes at.
 * `undecided` is set when the latest round's report is written and nobody has
 * decided its findings: the next step is the person's decisions, not another
 * critic over a plan whose last report is still open. `revision` is set when
 * plan-review.md holds operator decisions `/pd:plan` has not applied yet: the
 * next step is then the revision, not another review of the plan the
 * decisions were about. `revised` is set once they are applied, and
 * afterRevision reads it to choose between another round and the approval.
 *
 * `amendment` is about the states an amendment's tasks run in: the first one
 * still proposed, and where its review stands. None of its tasks can start
 * before its approval, so it comes before the phase.
 *
 * `wholeReview` is about `validated` and `quickfix`: what upstream's review
 * of the whole branch on record left open. Every change is made in /pd:exec,
 * or in /pd:quickfix on that route, so an open review sends the issue back
 * there.
 *
 * `preflight` is about `quickfix`: the latest run of every preflight check.
 * /pd:preflight moves no state, so the issue is `quickfix` on both sides of
 * it, and this run is what says which side.
 *
 * `validation` is about `validated`: the latest finish of the validation and
 * where its branch stands. A round of fixes after the validation runs with the
 * issue still `validated`, so the tree is what says whether the validation
 * still describes the code.
 *
 * `e2e` is about the states after the cut that SERIES_STATES lists: whether a
 * series of the codified e2e on record ran on the files of the slice that
 * ships the spec as its branch has them. After the cut a fix lands on the
 * slice's branch, and the working branch the slices were cut from stays at
 * the cut, so neither the state nor that branch says the code moved.
 *
 * `stack` is about STACK_STATES: the slices of a graph as `pr create` would
 * answer for them, short of upstream. /pd:pr runs from `pr-open` for the
 * next slice, and moves no state until its publish; /pd:resume moves a slice
 * off the end of a merged one and moves no state either. So the state alone
 * named the dashboard while a slice waited to be opened, or to be moved past
 * a merge before it could be — and /pd:pr, from `slices-approved` after a
 * re-cut and from a publish stopped in `preflight-green`, for a slice publish
 * refused. And no state says a publish stopped between its push and its pull
 * request: the journal does, beside prs.json.
 *
 * @typedef {object} NextContext
 * @property {{round: number}|null} [undecided]
 * @property {{round: number}|null} [revision]
 * @property {Revised|null} [revised]
 * @property {AmendmentReview|null} [amendment]
 * @property {{open: number, verdictText: string|null, sha: string}|null} [wholeReview]
 * @property {{number: number, verdictText: string, blockers: number, commit: string|null, author: string|null}|null} [agentReview]
 *   about `pr-open` and `review-in-progress`: an open pull request whose
 *   latest posted run of upstream's review skill requested changes on the
 *   commit it stands on, which is a review round for /pd:pr-sync.
 * @property {{number: number, at: string}|null} [reviewRound]
 *   about `review-in-progress`: the pull request a round of ours is under way
 *   on — the one whose decisions were kept last since the round began — and
 *   when they were. Null when none was kept in it, as in a round begun by a
 *   move typed by hand.
 * @property {{due: boolean, outcome: string|null, answered?: boolean}|null} [diagnosis]
 *   about `triaged`: whether the issue is a bug diagnosed before it is
 *   planned (lib/diagnosis.js says which), the outcome on record, and whether
 *   it was answered. Due with none, the next step is /pd:diagnose; a cause
 *   outside this repository sends it there too, for the answer rather than a
 *   plan — until the answer is given: an issue back from `answered` is back
 *   for the product work it implied.
 * @property {PreflightRun|null} [preflight]
 *   about `quickfix`: null when no run of every check is on record.
 * @property {ValidationRun|null} [validation]
 *   about `validated`: null when no finish is on record.
 * @property {PullRequestBranch[]} [branches]
 *   about `pr-open` and `review-in-progress`: each open pull request of the
 *   issue beside its local branch, in merge order. /pd:resume rebases and
 *   pushes nothing, and the issue stays where it was, so a branch that no
 *   longer stands where its pull request does is what says a push, or the
 *   pull request's own new commits, wait for /pd:pr-sync.
 * @property {SeriesStanding|null} [e2e]
 *   about SERIES_STATES: null when no spec is codified, no slice ships it, or
 *   its pull request is no longer open.
 * @property {StackStanding|null} [stack]
 *   about STACK_STATES: for an issue with no graph or a graph of one slice,
 *   which has nothing to open once its pull request is, absent but for a
 *   publish under way, which it carries alone.
 */

/**
 * The slices of a graph in STACK_STATES, as lib/next-context.js reads them:
 * where each stands (lib/slice.js, standingOf) and what `pr create` would
 * answer for it (lib/publishing.js, plannedBase), every list in the graph's
 * merge order. `next`, and what could hide it — `fork` and `strays` — are
 * read in `pr-open` alone, where /pd:pr is named for it; elsewhere /pd:pr is
 * the state's own step.
 *
 * `ends`: the slices that still stand on the end of one whose pull request
 * merged or closed — opened or not — and those not opened yet stacked on a
 * closed one wherever they stand, cut or not, which ABOVE_SETTLED moves on,
 * as the refusal to open one names. `next`: the first slice with no pull
 * request yet that opens now, or null. `pushed`: the first slice whose
 * publish stopped after its push, or null. `unknown`: what could not be told
 * here, and so may hide one of the others.
 *
 * @typedef {object} StackStanding
 * @property {SettledEnd[]} ends
 * @property {Opening|null} next
 * @property {Publishing|null} [pushed]
 * @property {StackUnknown[]} unknown
 */

/**
 * A slice whose publish stopped after its push: no pull request on record
 * for it, and its branch's push token half spent, as the journal has it
 * (lib/gate.js, halfSpent) — `at`, when the gate let the push through —
 * with what its pull request opens against, as `pr create` would answer.
 * Whether the push reached the fork is not read: the spend comes before git
 * runs. A slice `pr create` refuses where it stands is a SettledEnd instead.
 * `index` is null on an issue with no graph, whose one branch is the issue's
 * own.
 *
 * @typedef {object} Publishing
 * @property {number|null} index
 * @property {string} branch
 * @property {string} at
 * @property {string} base
 */

/**
 * A slice on the end of one whose pull request merged or closed: its branch,
 * its own pull request when it has one, the slice below, the commit the
 * branch stands on — where the slice below ended — and the base branch,
 * resolved, which does not have that commit. Above a slice closed without
 * merging the slice needs a new cut wherever it stands, and is one of these
 * too: `onBase` when its branch stands on a commit the base branch has,
 * without that slice's work, and with `cut` false, `base` null, when it has
 * no branch here.
 *
 * @typedef {object} SettledEnd
 * @property {number} index
 * @property {string} branch
 * @property {number|null} pr
 * @property {{index: number, pr: number, state: 'merged'|'closed'}} below
 * @property {string|null} base
 * @property {string} baseBranch
 * @property {boolean} cut
 * @property {boolean} onBase
 */

/**
 * The next slice to open: what its pull request opens against, whether its
 * branch is cut in this clone — /pd:pr cuts it otherwise — and, above a slice
 * whose pull request merged, that slice and the base branch, resolved, the
 * branch stands on or a first cut is made on. Above one closed without
 * merging no slice opens: it is a SettledEnd.
 *
 * @typedef {object} Opening
 * @property {number} index
 * @property {string} branch
 * @property {string} base
 * @property {boolean} cut
 * @property {{index: number, pr: number, state: 'merged'}|null} below
 * @property {string|null} on
 */

/**
 * What could not be told here: where a slice stands, with standingOf's
 * reason (`standing`); whether upstream has the branch a slice would open
 * against, with repo.fork not set (`fork`); or which slice has no pull
 * request, with one open on no slice of the graph (`strays`).
 *
 * @typedef {{kind: 'standing', index: number, error: string} | {kind: 'fork', index: number, base: string} | {kind: 'strays', prs: number[]}} StackUnknown
 */

/**
 * The series of the codified e2e against the slice that ships the spec, as
 * lib/next-context.js reads it: the slice; its branch, null before it is cut,
 * when `ref` is the commit the slices are cut from; the spec; the green runs
 * in a row wanted; the tree whose series stands for the slice's files as
 * `ref` holds them, or null; each tree the series ran on, the one run on last
 * first, with its green runs in a row and the slice's files it holds
 * otherwise — null where git could not compare; how many runs name no tree;
 * and `read`, false when no comparison could be made at all.
 *
 * @typedef {object} SeriesStanding
 * @property {number} slice
 * @property {string|null} branch
 * @property {string} ref
 * @property {string} spec
 * @property {number} wanted
 * @property {{tree: string, consecutive: number}|null} standing
 * @property {Array<{tree: string, consecutive: number, differs: string[]|null}>} trees
 * @property {number} untreed
 * @property {boolean} read
 */

/**
 * An open pull request and its local branch, as lib/next-context.js reads
 * them: `head`, the commit the pull request stands on as last recorded —
 * `read` from GitHub by a refresh, or `pushed` by publish, whichever came
 * later, at `at` — and `tip`, the commit the branch resolves to in this
 * clone. `moved` when both are known and are not the same commit; `head` is
 * null when nothing is on record, `tip` when git did not answer.
 *
 * @typedef {object} PullRequestBranch
 * @property {number} number
 * @property {string} branch
 * @property {string|null} head
 * @property {string|null} at
 * @property {'read'|'pushed'|null} source
 * @property {string|null} tip
 * @property {boolean} moved
 */

/**
 * The latest run of every preflight check of a quickfix, as
 * lib/next-context.js reads it: the commit it ran on, the branch, the checks
 * that block and failed, and where that branch stands now — `tip`, null when
 * it was not read, and `moved` when `tip` holds another tree than the one the
 * run measured.
 *
 * @typedef {object} PreflightRun
 * @property {string|null} head
 * @property {string|null} branch
 * @property {string|null} at
 * @property {string[]} failed
 * @property {string|null} tip
 * @property {boolean} moved
 */

/**
 * The latest finish of a validation, as lib/next-context.js reads it: its
 * outcome, the commit, the tree and the branch it ran on — `tree` null for
 * one that recorded none — the steps that failed, and where that branch
 * stands now: `tip`, null when it was not read, `tipTree` its tree, and
 * `moved` when that tree is another than the one the validation ran on.
 *
 * @typedef {object} ValidationRun
 * @property {string} at
 * @property {string} outcome
 * @property {string|null} head
 * @property {string|null} tree
 * @property {string|null} branch
 * @property {string[]} failed
 * @property {string|null} tip
 * @property {string|null} tipTree
 * @property {boolean} moved
 */

/**
 * What the revision of review round `round` changed, as `plan diff` measured
 * it against the snapshot of the plan that round read.
 *
 * @typedef {object} Revised
 * @property {number} round
 * @property {{A: string[], B: string[]}} accepted   the A and B items the round's decisions accepted
 * @property {string[]} undecided   A items the round's decisions left with no decision
 * @property {string[]} unread      A items whose decision opens with no verdict that is read
 * @property {string|null} snapshot the snapshot compared with; null when the round has none, and then nothing below was measured
 * @property {string[]} structural  what made the change structural, one phrase each; empty when it is not
 * @property {Array<{id: string, parts: string[]}>} tasks   each changed task, with the parts of it that changed
 * @property {string[]} sections    the sections of plan.md outside its tasks that changed and are not structural
 */

/**
 * Where the review of a proposed amendment stands, as lib/next-context.js
 * reads it. `tasks` is false for one that adds and replaces no task: it is not
 * reviewed as a plan, and its approval is next. Otherwise at most one stage is
 * set — the latest round's findings undecided, its decisions not applied, or
 * applied with what the revision changed — and none when no round has
 * reviewed it yet.
 *
 * @typedef {object} AmendmentReview
 * @property {string} id
 * @property {boolean} tasks
 * @property {{round: number}} [undecided]
 * @property {{round: number}} [revision]
 * @property {Revised} [revised]
 */

/**
 * The parts of a task execution reads: what it may write, what it waits on,
 * what proves it done, which requirement it carries, which slice it lands in,
 * and the frozen interface entries it shares with other tasks — `plan diff`
 * names that last one on every task in an entry that changed. A revision that
 * changes one goes back to review. The rest of a task — its title, Context,
 * Steps and Notes — is text for the implementer, and goes to the person
 * approving with the revision's `plan check` behind it.
 */
export const EXECUTION_PARTS = ['Owns', 'After', 'Done when', 'Satisfies', 'Slice', 'Frozen interfaces'];

/**
 * One phrase per part, for the changed tasks it changed in, in `parts` order.
 *
 * @param {Revised['tasks']} tasks
 * @param {string[]} parts
 * @returns {string[]}
 */
function partsChanged(tasks, parts) {
  return parts.flatMap((part) => {
    const ids = tasks.filter((task) => task.parts.includes(part)).map((task) => task.id);
    return ids.length > 0 ? [`${part} changed in ${ids.join(', ')}`] : [];
  });
}

/**
 * Whether a revision goes to another review round before approval, and why,
 * in one line.
 *
 * Another round when an A item was accepted, left with no decision, or
 * decided in words that open with no verdict and so may have been accepted:
 * a finding that must change goes to approval only rejected. Also when the
 * round has no snapshot, so nothing says what the revision changed; when the
 * change is structural; or when a task's execution part changed. Otherwise
 * the next step is the approval, which stays a person's: this chooses the line
 * printed, and moves nothing.
 *
 * Before this rule every revision went back to review. On one issue a round
 * that found nothing that must change had three B items accepted, and two more
 * full rounds and two more sets of decisions followed. One of the three had
 * changed a task's Owns and Done when, so a round over the change was still
 * due — which is why the rule reads the diff and not only the verdict.
 *
 * @param {Revised} revised
 * @returns {{review: boolean, because: string}}
 */
export function afterRevision(revised) {
  const reasons = [
    ...(revised.accepted.A.length > 0 ? [`${revised.accepted.A.join(', ')} accepted`] : []),
    ...(revised.undecided.length > 0 ? [`${revised.undecided.join(', ')} left with no decision`] : []),
    ...(revised.unread.length > 0 ? [`${revised.unread.join(', ')} decided in words that open with no verdict, so may be accepted`] : []),
    ...(revised.snapshot === null
      ? [`no snapshot of the plan round ${revised.round} read, so what the revision changed is not known`]
      : [...revised.structural, ...partsChanged(revised.tasks, EXECUTION_PARTS)]),
  ];
  if (reasons.length > 0) return { review: true, because: reasons.join('; ') };

  const decided = revised.accepted.B.length > 0 ? `no A accepted, ${revised.accepted.B.join(', ')} accepted` : 'no A accepted';
  const text = [
    ...partsChanged(revised.tasks, [...new Set(revised.tasks.flatMap((task) => task.parts))]),
    ...revised.sections.map((name) => `${name} changed`),
  ];
  return {
    review: false,
    because: text.length > 0 ? `${decided}; text only — ${text.join('; ')}` : `${decided}; the plan is the one round ${revised.round} read`,
  };
}

/**
 * What a revision that goes to approval changed, for the approval line: not
 * wider than what was measured.
 *
 * @param {Revised} revised
 * @returns {string}
 */
function changedText(revised) {
  if (revised.sections.length > 0) return 'text only';
  return revised.tasks.length > 0 ? 'task text only' : 'nothing in the plan';
}

/**
 * What to run next, as one line, or null where nothing follows.
 *
 * Takes the whole record rather than the state, because one answer depends on
 * the route: an issue triaged onto the quickfix route does not go to `/pd:plan`,
 * whose move to `planned` refuses it there. Another depends on the last move:
 * a move back that cleared the route — a rework, an escalation, a quickfix
 * route cleared before any code — sends the issue back to `/pd:triage` until
 * triage has recorded one again. And some depend on the requirement set: a
 * triaged issue with no R-ID goes back to `/pd:triage` for them, a plan with
 * none has them allocated first, and an answer's product work goes to
 * `/pd:plan` or `/pd:triage` as productWork says.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} [context]
 * @returns {string|null}
 */
export function nextStep(record, context = {}) {
  const issue = record.issue;

  // An amendment still proposed comes before the phase: the plan it changes is
  // the one every step after it runs, and none of its tasks can start before
  // the approval.
  if (context.amendment && EXEC_ELIGIBLE.includes(record.state)) return amendmentStep(issue, context.amendment);

  // Two states whose next move is a decision rather than a command. Saying so
  // beats naming a skill that would run before the decision was taken.
  if (record.state === 'sliced') {
    return `pdkit state ${issue} --to slices-approved — approval is yours; branches are cut from it`;
  }
  // The product work an answer implies goes on where productWork says: a plan
  // over the R-IDs on record, or triage, which allocates them.
  if (record.state === 'answered') {
    return productWork(record) === 'plan'
      ? `/pd:close ${issue} — once the reporter confirms; back to /pd:plan ${issue} if the answer implied product work`
      : `/pd:close ${issue} — once the reporter confirms; /pd:triage ${issue} if the answer implied product work: ` +
          'no requirement is allocated for it, and triage settles its requirements and route';
  }
  // The next part, or the end of the issue: both are the person's to know,
  // and only one of them is a phase.
  if (record.state === 'part-merged') {
    return `/pd:triage ${issue} — the next part of the issue; /pd:close ${issue} once upstream closed the issue`;
  }
  if (record.state === 'planned') return plannedStep(record, context);

  const skill = nextSkill(record, context);
  if (!skill) return null;

  // What could not be told — an open pull request's branch, where a slice
  // stands, a fork not set, a pull request on no slice — is said on whichever
  // line /pd:pr gets in STACK_STATES, as on the dashboard's from `pr-open`: a
  // fact not read may be one a step before /pd:pr was for, and the bare line
  // would claim none is. One list, said by one function on each of those
  // lines, so that none of them drops it.
  const untold = skill === 'pr' && STACK_STATES.includes(record.state) ? notKnown(context) : [];
  // A publish that stopped after its push names its slice, or with no graph
  // the issue's own, whatever else waits: nextSkill puts it before all of it.
  const pushed = publishing(record, context);
  if (skill === 'pr' && pushed) return pushedStep(issue, pushed, untold);
  if (skill === 'pr-sync' && context.agentReview) {
    const agent = context.agentReview;
    return (
      `/pd:pr-sync ${agent.number} — upstream's review skill${agent.author ? `, run by ${agent.author},` : ''} requested changes on ` +
      `${agent.commit ? agent.commit.slice(0, 8) : 'the head'}: ${agent.blockers} blocker(s), ${agent.verdictText}`
    );
  }
  // A round of ours under way names its pull request. lib/next-context.js
  // reads one for `review-in-progress` alone; in `pr-open` the pull request
  // waits on its reviewer, and the skill named there is pr-status.
  if (skill === 'pr-sync' && context.reviewRound) {
    const round = context.reviewRound;
    return `/pd:pr-sync ${round.number} — the round on #${round.number} is under way: its decisions were last kept ${round.at.slice(0, 16).replace('T', ' ')}`;
  }
  // A branch that no longer stands where its pull request does: the push
  // /pd:resume leaves to /pd:pr-sync, or a push of somebody else's the clone
  // has not followed. After a maintainer's rejection and a round under way,
  // which are rounds already, and whose push carries the branch with it.
  if (skill === 'pr-sync' && movedBranch(record, context)) return movedStep(/** @type {PullRequestBranch[]} */ (context.branches));
  // A slice on the end of one whose pull request merged or closed, from
  // STACK_STATES: the step that moves it on, which the refusal to open it
  // names.
  const end = settledEnd(record, context);
  if (end && skill === ABOVE_SETTLED[end.below.state]) return endStep(issue, end);
  // After the cut, the slice that ships the codified spec against the series
  // on record: named when none stands for its files, said when none could be
  // compared, and silent when one stands.
  if (skill === 'validate' && seriesDue(record, context)) return seriesStep(issue, /** @type {SeriesStanding} */ (context.e2e));
  // From `pr-open` the series is said on /pd:pr when the slice that ships the
  // spec is the next one: of a slice already open it was not, and is not.
  const opening = nextOpening(record, context);
  if (skill === 'pr' && seriesUnread(record, context) && (!opening || context.e2e?.slice === opening.index)) {
    const e2e = /** @type {SeriesStanding} */ (context.e2e);
    return `/pd:pr ${issue} — whether a series of ${e2e.spec} on record ran on slice #${e2e.slice}'s files as ${seriesWhere(e2e)} has them was not read here${told(untold)}`;
  }
  if (skill === 'pr' && opening) return openStep(issue, opening, untold);
  // From `slices-approved` and `preflight-green` /pd:pr is the state's own
  // step, and what could not be told is all its line says.
  if (untold.length > 0) return `/pd:pr ${issue} — ${untold.join('; ')}`;
  if (skill === 'pr-status') return `/pd:pr-status${notKnown(context).map((phrase, at) => `${at === 0 ? ' — ' : '; '}${phrase}`).join('')}`;
  const back = skill === 'triage' ? retriageDue(record) : undefined;
  if (back) return `/pd:triage ${issue} — ${back.line}`;
  if (skill === 'triage' && record.state === 'triaged' && unallocated(record)) {
    return `/pd:triage ${issue} — no requirement is allocated, and a plan traces each task to one: triage allocates the R-IDs in its record step`;
  }
  if (skill === 'diagnose') {
    return context.diagnosis?.outcome === 'out-of-repo'
      ? `/pd:diagnose ${issue} — the cause is outside this repository (diagnosis.md): what follows is an answer, not a plan`
      : `/pd:diagnose ${issue} — a bug, and nothing has reproduced it yet: the diagnosis comes before the plan`;
  }
  if (reviewOpen(record, context)) {
    const review = /** @type {{open: number, verdictText: string|null, sha: string}} */ (context.wholeReview);
    // The fix moves the tree, and the validation of the tree before it stands
    // for code the branch no longer holds: it runs again before the audit.
    const then = record.state === 'validated' ? `, then /pd:validate ${issue} and /pd:audit ${issue} again` : '';
    return (
      `/pd:${skill} ${issue} — upstream's review of the branch left ${review.open} finding(s) open on ${review.sha.slice(0, 8)}` +
      `${review.verdictText ? ` (${review.verdictText})` : ''}: they are fixed there${then}`
    );
  }
  if (record.state === 'quickfix' && context.preflight) return preflightStep(issue, context.preflight);
  if (record.state === 'validated' && context.validation !== undefined) return validationStep(issue, context.validation);
  return `/pd:${skill}${ARGUMENTS[skill] ?? ` ${issue}`}`;
}

/**
 * Where the validation on record stands against the branch: `none` when no
 * finish names a tree, `moved` when the branch is on another tree than the
 * one it ran on, `failed` when it failed on the tree the branch is on — or
 * where the branch is was not read — and otherwise `stands`.
 *
 * Moved before failed: a failure on a tree the branch has left is the tree
 * before the fix, and the validation runs again on the fixed one.
 *
 * @param {ValidationRun|null} run
 * @returns {'none'|'moved'|'failed'|'stands'}
 */
function validationStanding(run) {
  if (!run?.tree) return 'none';
  if (run.moved) return 'moved';
  return run.outcome === 'fail' ? 'failed' : 'stands';
}

/**
 * The line for `validated` once the validation on record has been read:
 * /pd:audit while it stands, naming the tree it ran on and where the branch
 * is; /pd:validate when no finish names a tree or the branch moved off it,
 * with which tree was validated and which the branch is on; /pd:exec when the
 * validation of this tree failed — a finding about the change, fixed there —
 * and the validation again after the fix.
 *
 * @param {number} issue
 * @param {ValidationRun|null} run
 * @returns {string}
 */
function validationStep(issue, run) {
  const standing = validationStanding(run);
  const branch = run?.branch ?? 'the branch';
  if (standing === 'none') return `/pd:validate ${issue} — no validation on record names the tree it ran on, so none stands for the code on ${branch}`;

  const validated = /** @type {ValidationRun} */ (run);
  const tree = shortSha(validated.tree);
  const at = shortSha(validated.head);
  if (standing === 'moved') {
    return (
      `/pd:validate ${issue} — the validation ran on tree ${tree} at ${at}, ` +
      `and ${branch} stands on tree ${shortSha(validated.tipTree)} at ${shortSha(validated.tip)}: the code moved since`
    );
  }
  if (standing === 'failed') {
    return (
      `/pd:exec ${issue} — the validation of tree ${tree} at ${at} failed ${validated.failed.join(', ') || 'a step'}: ` +
      `a failure is a finding about the change, fixed there, then /pd:validate ${issue} again`
    );
  }

  const on = `/pd:audit ${issue} — the validation on record (${validated.outcome}) ran on tree ${tree}`;
  if (validated.tip === null) return `${on} at ${at}; where ${branch} stands now was not read here`;
  return validated.tip === validated.head ? `${on}, where ${branch} stands` : `${on}, and ${branch} stands on the same tree at ${shortSha(validated.tip)}`;
}

/**
 * The line for `quickfix` once a run of every preflight check is on record:
 * /pd:pr when it stands, naming the commit it ran on and no more than it
 * found — nothing that blocks failed, which says nothing of a skip — and
 * where the branch is now; otherwise /pd:preflight, with why the run on
 * record does not stand.
 *
 * @param {number} issue
 * @param {PreflightRun} run
 * @returns {string}
 */
function preflightStep(issue, run) {
  const on = shortSha(run.head);
  const branch = run.branch ?? 'its branch';
  if (preflightStands(run)) {
    const where =
      run.tip === null
        ? `; where ${branch} stands now was not read here`
        : run.tip === run.head
          ? `, where ${branch} stands`
          : `, and ${branch} stands on the same tree at ${shortSha(run.tip)}`;
    return `/pd:pr ${issue} — a full preflight run found nothing that blocks on ${on}${where}`;
  }
  if (run.moved) return `/pd:preflight ${issue} — ${branch} has moved to ${shortSha(run.tip)} since the full run on ${on}`;
  return `/pd:preflight ${issue} — the latest full run, on ${on}, failed ${run.failed.join(', ')}`;
}

/**
 * Whether a quickfix's latest full run of preflight is what /pd:pr goes on
 * from: nothing that blocks failed in it, and the branch is on the tree it
 * measured, or where the branch is was not read.
 *
 * @param {PreflightRun} run
 * @returns {boolean}
 */
const preflightStands = (run) => run.failed.length === 0 && !run.moved;

/**
 * A commit as the lines here name one, by its first eight characters; a run
 * whose commit did not resolve says so rather than printing nothing.
 *
 * @param {string|null} sha
 * @returns {string}
 */
const shortSha = (sha) => (sha ? sha.slice(0, 8) : 'an unrecorded commit');

/**
 * The first open pull request, in the order lib/next-context.js hands them
 * in — merge order — whose local branch no longer stands where it does.
 * Undefined when none has, and in any state but the two a published pull
 * request is in.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} context
 * @returns {PullRequestBranch|undefined}
 */
const movedBranch = (record, context) => (['pr-open', 'review-in-progress'].includes(record.state) ? context.branches?.find((entry) => entry.moved) : undefined);

/**
 * The line for a branch that no longer stands where its pull request does:
 * /pd:pr-sync on the first in merge order, both commits, where the pull
 * request's comes from and when, and the others that moved, which come after
 * it. No more than was measured: the two commits differ — a rebase, a branch
 * ahead of its pull request or behind it read the same.
 *
 * @param {PullRequestBranch[]} branches
 * @returns {string}
 */
function movedStep(branches) {
  const [first, ...rest] = branches.filter((entry) => entry.moved);
  const when = first.at ? ` ${first.at.slice(0, 16).replace('T', ' ')}` : '';
  const as = first.source === 'pushed' ? ` as pushed${when}` : first.source === 'read' ? ` as read from GitHub${when}` : '';
  const then =
    rest.length === 0 ? '' : `; then ${listed(rest.map((entry) => `#${entry.number}`))}, whose ${rest.length === 1 ? 'branch has' : 'branches have'} moved too`;
  return (
    `/pd:pr-sync ${first.number} — ${first.branch} no longer stands where #${first.number} does: ` +
    `${shortSha(first.tip)} here, ${shortSha(first.head)} on the pull request${as}${then}`
  );
}

/**
 * What the dashboard's line adds, and every line /pd:pr gets in STACK_STATES
 * — a publish under way, the series not read, the next slice, the state's own
 * — when a fact that could have named a step before it was not read, and
 * why, one phrase each. A pull request not compared with its branch: a
 * branch git did not answer for, run outside a checkout of the fork, or a
 * pull request with no head on record. And what the slices' part could not tell (StackUnknown).
 * Empty when everything was read: a skip is never a pass, and the bare line
 * would claim it was.
 *
 * @param {NextContext} context
 * @returns {string[]}
 */
function notKnown(context) {
  const branches = context.branches ?? [];
  const unread = branches.filter((entry) => entry.tip === null).map((entry) => entry.branch);
  const reasons = [
    ...(unread.length > 0 ? [`${listed(unread)} ${unread.length === 1 ? 'was' : 'were'} not read here`] : []),
    ...branches
      .filter((entry) => entry.tip !== null && entry.head === null)
      .map((entry) => `#${entry.number} has no head on record (pdkit pr refresh ${entry.number})`),
  ];
  return [
    ...(reasons.length > 0 ? [`whether a branch waits for /pd:pr-sync is not known: ${reasons.join('; ')}`] : []),
    ...(context.stack?.unknown ?? []).map(unknownPhrase),
  ];
}

/**
 * One thing the slices' part could not tell, as a phrase: no more than what
 * was not read, and why.
 *
 * @param {StackUnknown} unknown
 * @returns {string}
 */
function unknownPhrase(unknown) {
  if (unknown.kind === 'standing') return `slice #${unknown.index}: ${unknown.error}`;
  if (unknown.kind === 'fork') {
    return `whether slice #${unknown.index} opens now is not known: repo.fork is not set, so whether upstream has ${unknown.base} is not on record`;
  }
  const numbers = unknown.prs.map((number) => `#${number}`);
  return `which slice has no pull request yet is not known: ${listed(numbers)} ${numbers.length === 1 ? 'is' : 'are'} open on no slice of the graph`;
}

/**
 * The slice on the end of one whose pull request merged or closed that the
 * line names, from STACK_STATES alone: the first in merge order above a
 * merged slice, and otherwise the first above a closed one. /pd:resume
 * first: it moves the one, and stops on the other for the person, as
 * skills/resume/settled.md has it; and a new cut is read from branches that
 * stand on today's upstream.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} context
 * @returns {SettledEnd|undefined}
 */
function settledEnd(record, context) {
  if (!STACK_STATES.includes(record.state)) return undefined;
  const ends = context.stack?.ends ?? [];
  return ends.find((entry) => entry.below.state === 'merged') ?? ends[0];
}

/**
 * The next slice to open, from `pr-open` alone: /pd:pr runs from there for
 * it. In `slices-approved` and `preflight-green` /pd:pr is named already, and
 * a round under way, `review-in-progress`, comes first by its state.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} context
 * @returns {Opening|undefined}
 */
const nextOpening = (record, context) => (record.state === 'pr-open' ? (context.stack?.next ?? undefined) : undefined);

/**
 * The slice whose publish stopped after its push — or the one branch of an
 * issue with no graph — from STACK_STATES alone: /pd:pr finishes it from
 * each. `review-in-progress` reads none of the slices: the round under way
 * comes first by its state.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} context
 * @returns {Publishing|undefined}
 */
const publishing = (record, context) => (STACK_STATES.includes(record.state) ? (context.stack?.pushed ?? undefined) : undefined);

/**
 * The line for a publish that stopped after its push: whose — the slice, or
 * with no graph the issue's own — what the journal and the record show — the
 * gate let its branch's push through, and no pull request on record opens
 * from it — what its pull request opens against, as `pr create` would
 * answer, then what was not read. No wider: whether the push reached the
 * fork is not read.
 *
 * @param {number} issue
 * @param {Publishing} pushed
 * @param {string[]} untold  what could not be told (notKnown)
 * @returns {string}
 */
function pushedStep(issue, pushed, untold) {
  const whose = pushed.index === null ? 'its' : `slice #${pushed.index}'s`;
  return (
    `/pd:pr ${issue} — ${whose} publish is under way: the gate let a push of ${pushed.branch} through ${pushed.at.slice(0, 16).replace('T', ' ')}, ` +
    `and no pull request on record opens from it; it opens against ${pushed.base}${told(untold)}`
  );
}

/**
 * What could not be told, as each line /pd:pr gets in STACK_STATES ends on
 * it: a phrase each, after what the line names.
 *
 * @param {string[]} untold  notKnown's phrases
 * @returns {string}
 */
const told = (untold) => untold.map((phrase) => `; ${phrase}`).join('');

/**
 * The line for a slice on the end of one whose pull request merged or closed:
 * the step ABOVE_SETTLED names, with what was measured — the commit the
 * branch stands on, where the slice below ended, and that the base branch
 * does not have it — and what became of the slice below, as prs.json has it.
 * Above a closed one, where the branch stands: on that slice's end, on a
 * commit the base branch has, or nowhere here.
 *
 * @param {number} issue
 * @param {SettledEnd} end
 * @returns {string}
 */
function endStep(issue, end) {
  const { below } = end;
  if (below.state === 'merged') {
    return (
      `/pd:${ABOVE_SETTLED.merged} ${issue} — ${end.branch} stands on ${shortSha(end.base)}, where slice #${below.index} ended, and #${below.pr} merged: ` +
      `${end.baseBranch} does not have that commit, and the branch moves onto it past the merge`
    );
  }
  const stands =
    end.cut === false
      ? `slice #${end.index} is stacked on it, with no branch here`
      : end.onBase
        ? `slice #${end.index} is stacked on it, though ${end.branch} stands on a commit ${end.baseBranch} has, without that work`
        : `${end.branch} stands on it`;
  return (
    `/pd:${ABOVE_SETTLED.closed} ${issue} — slice #${below.index}'s pull request #${below.pr} closed without merging: its work will not land, ` +
    `and ${stands}: what slice #${end.index} carries is a new cut, approved again`
  );
}

/**
 * The line for the next slice to open: the slice, what its pull request opens
 * against as `pr create` would answer, and above a slice whose pull request
 * merged, where the branch stands, or a first cut is made — then what was not
 * read.
 *
 * @param {number} issue
 * @param {Opening} next
 * @param {string[]} untold  what could not be told (notKnown)
 * @returns {string}
 */
function openStep(issue, next, untold) {
  const where = next.below
    ? `: #${next.below.index} below it merged (#${next.below.pr}), and ` + (next.cut ? `${next.branch} stands on a commit ${next.on} has` : `it is cut on ${next.on}`)
    : '';
  return `/pd:pr ${issue} — slice #${next.index} has no pull request yet, and opens against ${next.base}${where}${told(untold)}`;
}

/**
 * Names in a sentence: `a`, `a and b`, `a, b and c`.
 *
 * @param {string[]} names
 * @returns {string}
 */
const listed = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * Whether, after the cut, no series of the codified e2e on record stands for
 * the files of the slice that ships the spec — as far as it was read: a
 * comparison git could not make sends nobody to a phase.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} context
 * @returns {boolean}
 */
const seriesDue = (record, context) => SERIES_STATES.includes(record.state) && context.e2e?.read === true && !context.e2e.standing;

/**
 * Whether the series was to be read after the cut and could not be compared
 * at all, which the line for /pd:pr says rather than claim it stands.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} context
 * @returns {boolean}
 */
const seriesUnread = (record, context) => SERIES_STATES.includes(record.state) && context.e2e?.read === false;

/**
 * What the slice's files were read from: its branch, or before it is cut the
 * commit the slices are cut from, which is what it will be cut with.
 *
 * @param {SeriesStanding} e2e
 * @returns {string}
 */
const seriesWhere = (e2e) => e2e.branch ?? `${shortSha(e2e.ref)}, the commit the slices are cut from,`;

/**
 * The line for a slice whose files no series of the codified e2e on record
 * ran on: /pd:validate, which runs the e2e and its series on the slice's
 * branch, with the slice, the spec, and why the series on record does not
 * stand — no more than was measured.
 *
 * @param {number} issue
 * @param {SeriesStanding} e2e
 * @returns {string}
 */
function seriesStep(issue, e2e) {
  return (
    `/pd:validate ${issue} — slice #${e2e.slice} ships ${e2e.spec}, and no series of ${e2e.wanted} green runs on record ran on its files ` +
    `as ${seriesWhere(e2e)} has them: ${seriesWhy(e2e)}`
  );
}

/**
 * Why the series on record does not stand: no run names a tree, or none ran;
 * a tree that holds the files, short of the runs wanted; or the files the
 * latest series' tree holds otherwise.
 *
 * @param {SeriesStanding} e2e
 * @returns {string}
 */
function seriesWhy(e2e) {
  if (e2e.trees.length === 0) return e2e.untreed > 0 ? `the ${e2e.untreed} run(s) on record name no tree` : 'none is on record';
  const holding = e2e.trees.find((entry) => entry.differs?.length === 0);
  if (holding) return `${holding.consecutive} of ${e2e.wanted} green in a row on tree ${shortSha(holding.tree)}, which holds them`;
  const [latest] = e2e.trees;
  const how = latest.differs === null ? 'could not be compared here' : `differs in ${fewOf(latest.differs)}`;
  return `the latest, ${latest.consecutive} green in a row on tree ${shortSha(latest.tree)}, ${how}`;
}

/**
 * Paths in a sentence, three at most and the count of the rest.
 *
 * @param {string[]} paths
 * @returns {string}
 */
const fewOf = (paths) => (paths.length > 3 ? `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more` : listed(paths));

/**
 * The line for `planned`: the point /pd:plan resumes at, or the approval.
 *
 * Every step of the plan's review runs in /pd:plan, and a session can end
 * between any two of them; the line says which comes next, so the session
 * after it starts there and not over.
 *
 * Ahead of all of them, on a plan whose record holds no R-ID: the approval
 * refuses the empty set, so a round of the critic or the approval line would
 * be a step toward a refusal. Neither move into `planned` takes a record
 * there with none, so this is an adopted plan, or one kept from before those
 * moves asked, and its R-IDs are the requirements the plan already lists,
 * allocated by the person.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} context
 * @returns {string}
 */
function plannedStep(record, context) {
  const issue = record.issue;
  if (unallocated(record)) {
    return (
      `pdkit ids requirement ${issue} — no requirement is allocated, and the approval refuses an empty set: ` +
      'once for each requirement the plan lists, in its order'
    );
  }
  if (context.revision) {
    return `/pd:plan ${issue} — applies the operator decisions of review round ${context.revision.round} from plan-review.md; nothing to paste after it`;
  }
  if (context.undecided) {
    return `/pd:plan ${issue} — the findings of review round ${context.undecided.round} wait for your decisions; the report is plan-review.md`;
  }
  if (context.revised) {
    // A revision that changed nothing execution reads goes to approval rather
    // than to another round. Still a person's: the line names the command,
    // and nothing here runs it.
    return afterRevision(context.revised).review
      ? `/pd:plan ${issue} — another round of the critic, over what the revision changed`
      : `pdkit ids freeze ${issue} && pdkit state ${issue} --to plan-approved — approval is yours; the revision changed ${changedText(context.revised)}`;
  }
  return `/pd:plan ${issue} — the plan is written, and the critic's round comes next`;
}

/**
 * Whether what follows a proposed amendment is its approval rather than a step
 * of its review: one that adds and replaces no task is not reviewed as a plan,
 * and one whose last revision sends it to no further round is done with it.
 * `pdkit amendment approve` asks the same, and refuses until it holds.
 *
 * @param {AmendmentReview} amendment
 * @returns {boolean}
 */
export const readyForApproval = (amendment) =>
  !amendment.tasks || (!amendment.revision && !amendment.undecided && Boolean(amendment.revised) && !afterRevision(/** @type {Revised} */ (amendment.revised)).review);

/**
 * The line for a proposed amendment: the step of its review in /pd:plan, or
 * its approval, which is the person's.
 *
 * @param {number} issue
 * @param {AmendmentReview} amendment
 * @returns {string}
 */
function amendmentStep(issue, amendment) {
  const { id } = amendment;
  const approve = `pdkit amendment approve ${id} --issue ${issue} --by <you> — approval is yours`;
  if (!amendment.tasks) return `${approve}; ${id} adds and replaces no task, so it is not reviewed as a plan`;
  if (readyForApproval(amendment)) return `${approve}; its review is applied`;
  if (amendment.revision) {
    return `/pd:plan ${issue} — applies the decisions of review round ${amendment.revision.round} to amendment ${id}; nothing to paste after it`;
  }
  if (amendment.undecided) return `/pd:plan ${issue} — the findings of review round ${amendment.undecided.round} on amendment ${id} wait for your decisions`;
  if (amendment.revised) return `/pd:plan ${issue} — another round of the critic over amendment ${id}`;
  return `/pd:plan ${issue} — amendment ${id} adds or replaces tasks: it is reviewed as a plan before you approve it`;
}

/**
 * Whether an open review of the whole branch sends the issue back to where
 * its code is written.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} context
 * @returns {boolean}
 */
const reviewOpen = (record, context) => ['validated', 'quickfix'].includes(record.state) && (context.wholeReview?.open ?? 0) > 0;

/**
 * The skill the next step runs, by name, or null where the next step is not one.
 *
 * `sliced` and `answered` are null although nextStep has a line for them: what
 * follows there is a human decision, not a phase, and a phase is what this
 * answer is used to prepare for. So is `planned` once a revision goes to
 * approval rather than to another round, and a proposed amendment whose
 * approval is next. So is a plan whose record holds no R-ID, whose next step
 * is allocating them, a command. A separate function rather than a second
 * shape of nextStep's return, because that line is read as a string by more
 * than one caller.
 *
 * @param {import('../state.js').Record_} record
 * @param {NextContext} [context]
 * @returns {string|null}
 */
export function nextSkill(record, context = {}) {
  if (context.amendment && EXEC_ELIGIBLE.includes(record.state)) return readyForApproval(context.amendment) ? null : 'plan';
  if (record.state === 'sliced' || record.state === 'answered') return null;
  if (record.state === 'planned' && unallocated(record)) return null;
  if (record.state === 'planned' && !context.revision && context.revised && !afterRevision(context.revised).review) return null;
  if (reviewOpen(record, context)) return record.state === 'quickfix' ? 'quickfix' : 'exec';
  if (record.state === 'quickfix' && context.preflight && preflightStands(context.preflight)) return 'pr';
  // After an open review, which goes to /pd:exec first: its fix moves the tree
  // again, and a validation run before it would be run twice.
  if (record.state === 'validated' && context.validation !== undefined) {
    const standing = validationStanding(context.validation);
    if (standing === 'failed') return 'exec';
    if (standing !== 'stands') return 'validate';
  }
  // A publish that stopped after its push, from STACK_STATES: before every
  // step below — only an amendment, which moves no branch, comes first. Its
  // branch is on the fork as pushed, and `publish` pushes without a lease, so
  // whatever moved the branch first would leave one no pdkit command pushes:
  // /pd:resume's rebase and a new cut move every slice's, from `pr-open` a
  // round's cascade restacks one stacked on the slice it fixes, and on an
  // issue with one branch the squash of /pd:pr's step 2, starting over, moves
  // that one. Opened, the slice takes those as any open slice does, through
  // /pd:pr-sync's leased push.
  if (publishing(record, context)) return 'pr';
  if (['pr-open', 'review-in-progress'].includes(record.state) && (context.agentReview || movedBranch(record, context))) return 'pr-sync';
  // A slice on the end of one whose pull request merged or closed, from
  // STACK_STATES: in `pr-open` after a round on an open pull request — a
  // maintainer's rejection, the round under way, a push waiting — whose push
  // carries the branch as it stands (skills/pr-sync/cascade.md); in
  // `slices-approved` and `preflight-green` no round is read, since
  // /pd:pr-sync runs from neither, and it comes first there. Before the
  // series: the move past a merge, and a new cut, change the files it is
  // held to. And before /pd:pr, which publish would refuse it for.
  const end = settledEnd(record, context);
  if (end) return ABOVE_SETTLED[end.below.state];
  // After a maintainer's rejection, the round under way — `review-in-progress`
  // is not among SERIES_STATES — and the push of a rebase: /pd:pr-sync runs
  // the codified e2e at its own preflight step, so a round is not handed to
  // /pd:validate and back. Before /pd:pr and the dashboard.
  if (seriesDue(record, context)) return 'validate';
  // The next slice to open, from `pr-open`, as `pr create` would open it:
  // after every step above, which is a round on a pull request already open
  // or what has to happen before this one opens; before the dashboard.
  if (nextOpening(record, context)) return 'pr';
  // Before the diagnosis: a bug is diagnosed on a route that plans, and the
  // route is the one triage chooses again. A move back's own line comes
  // before the R-IDs': it says what triage does after that move, the R-IDs
  // among it.
  if (retriageDue(record)) return 'triage';
  if (record.state === 'triaged' && unallocated(record)) return 'triage';
  if (record.state === 'triaged' && record.route !== 'quickfix' && diagnosing(context)) return 'diagnose';
  return (record.state === 'triaged' && record.route === 'quickfix' ? 'quickfix' : ADVANCES[record.state]) ?? null;
}

/**
 * Whether a triaged issue goes to /pd:diagnose: a bug due a diagnosis with
 * none on record, or one whose diagnosis found the cause outside this
 * repository, which ends in an answer the diagnosis goes on to rather than in
 * a plan. Any other outcome — reproduced, not reproduced, waived — is what
 * /pd:plan reads.
 *
 * Not once the answer was given. An issue back from `answered` is back for
 * the product work the answer implied, and the outcome that sent it to the
 * answer would send it there again.
 *
 * @param {NextContext} context
 * @returns {boolean}
 */
function diagnosing(context) {
  const found = context.diagnosis;
  if (!found) return false;
  return (found.due && found.outcome === null) || (found.outcome === 'out-of-repo' && !found.answered);
}

/**
 * Whether a transition is allowed, without performing it.
 *
 * @param {State} from
 * @param {State} to
 * @returns {boolean}
 */
export function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to);
}
