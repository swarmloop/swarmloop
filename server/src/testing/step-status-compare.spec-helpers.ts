import { DataSource } from 'typeorm';
import type { FlowView, VisitView } from '../contract/api';
import type { RunsPage } from '../contract/views/run-list';
import { panelHeading, storedReading } from '../api/run-view/stored-status';
import { sentBackSentence } from '../api/run-view/flow/flow';
import { latestCommandViews } from '../api/run-view/visits/visit-parts';
import { CheckCommandRepository } from '../history/commands/check-command.repository';
import { EventRepository } from '../history/documents/event.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { latestRows } from '../history/step-status';
import { RunRepository } from '../history/runs/run.repository';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import type { createFlowHarness } from './flow-harness';

/** The input of a scripted agent call: the script name is its step. */
interface ScriptedCall {
  step: string;
}

/** One promise for each round of a reviewer: settled by the write it stands for. */
function roundsOf(map: Map<string, { promise: Promise<void>; settle: () => void }[]>, step: string) {
  const rounds = map.get(step) ?? [];
  map.set(step, rounds);
  return rounds;
}

function deferred(): { promise: Promise<void>; settle: () => void } {
  let settle!: () => void;
  const promise = new Promise<void>((resolve) => (settle = resolve));
  return { promise, settle };
}

/**
 * The real writes of a reviewer's end, seen through spies that call the original: its agent call's open and finish. Each
 * reviewer has one promise per round, so a comparison can wait on the write itself, with no list of names.
 */
class EndWrites {
  private readonly stepOf = new Map<number, { step: string; round: number }>();
  private readonly finished = new Map<string, { promise: Promise<void>; settle: () => void }[]>();
  private readonly stored = new Map<string, { promise: Promise<void>; settle: () => void }[]>();
  private readonly storedCount = new Map<string, number>();

  constructor(flow: Flow) {
    const calls = flow.app.app.get(AgentCallRepository);
    const open = calls.open.bind(calls);
    const finish = calls.finish.bind(calls);
    jest.spyOn(calls, 'open').mockImplementation(async (draft) => {
      const id = await open(draft);
      if (draft.step?.startsWith('code-review-')) {
        const rounds = roundsOf(this.finished, draft.step);
        this.stepOf.set(id, { step: draft.step, round: rounds.length });
        rounds.push(deferred());
      }
      return id;
    });
    const visits = flow.app.app.get(VisitRepository);
    const finishVisit = visits.finishVisit.bind(visits);
    jest.spyOn(visits, 'finishVisit').mockImplementation(async (run, visit) => {
      const stat = await finishVisit(run, visit);
      const round = this.storedCount.get(visit.step) ?? 0;
      this.storedCount.set(visit.step, round + 1);
      this.storedRound(visit.step, round).settle();
      return stat;
    });
    jest.spyOn(calls, 'finish').mockImplementation(async (id, end) => {
      await finish(id, end);
      const own = this.stepOf.get(id);
      if (own) roundsOf(this.finished, own.step)[own.round].settle();
    });
  }

  private storedRound(step: string, round: number) {
    const rounds = roundsOf(this.stored, step);
    while (rounds.length <= round) rounds.push(deferred());
    return rounds[round];
  }

  /** Resolves once the reviewer's visit of the round was stored, also when it was stored before the wait was asked. */
  visitStored(step: string, round: number): Promise<void> {
    return this.storedRound(step, round).promise;
  }

  callFinished(step: string, round: number): Promise<void> {
    return roundsOf(this.finished, step)[round].promise;
  }
}

/**
 * Holds the end of each listed reviewer after its agent call has answered: the call's writes happen, but the reviewer's
 * visit is not stored until the scenario releases it. A scenario compares only while every reviewer that could still write
 * is held, so the two reads of a comparison see one state.
 */
class EndGate {
  private readonly parked = new Map<string, () => void>();
  private readonly released = new Map<string, number>();
  private readonly waiters: { ready: () => boolean; resolve: () => void }[] = [];
  private held: readonly string[];

  constructor(
    steps: readonly string[],
    private readonly writes: EndWrites | null,
  ) {
    this.held = steps;
  }

  /**
   * Runs one agent call. A listed reviewer's end waits until the scenario releases it. A gate that was disarmed while the
   * call ran parks nothing.
   */
  async hold<T>(step: string, call: () => Promise<T>): Promise<T> {
    if (!this.held.includes(step)) return call();
    try {
      return await call();
    } finally {
      if (this.held.includes(step)) {
        await new Promise<void>((release) => {
          this.parked.set(step, release);
          this.notify();
        });
      }
    }
  }

  /** Lets one held reviewer end and waits for its agent call's finish, whichever reviewers are still held. */
  async end(step: string): Promise<void> {
    this.release(step);
    await this.writes?.callFinished(step, this.rounds(step) - 1);
  }

  /** Resolves once the visits of the listed reviewers are stored for their last released round, in the order given. */
  async untilVisitsStoredInOrder(steps: readonly string[]): Promise<void> {
    for (const step of steps) await this.writes?.visitStored(step, this.rounds(step) - 1);
  }

  /** Lets every parked reviewer end and waits for the finish of each call: no reviewer is held behind another. */
  async endAll(): Promise<void> {
    const steps = [...this.parked.keys()];
    for (const step of steps) this.release(step);
    const writes = this.writes;
    if (writes) await Promise.all(steps.map((step) => writes.callFinished(step, this.rounds(step) - 1)));
  }

  /** Stops holding: every parked end is released and later calls pass straight through. */
  disarm(): void {
    this.held = [];
    for (const step of [...this.parked.keys()]) this.release(step);
  }

  /** Resolves once every listed reviewer has answered and holds its end. */
  untilParked(steps: readonly string[]): Promise<void> {
    return this.until(() => this.allParked(steps));
  }

  private until(ready: () => boolean): Promise<void> {
    if (ready()) return Promise.resolve();
    return new Promise<void>((resolve) => this.waiters.push({ ready, resolve }));
  }

  private rounds(step: string): number {
    return this.released.get(step) ?? 0;
  }

  /** Lets one held reviewer end; its visit is stored after this. */
  release(step: string): void {
    const release = this.parked.get(step);
    if (!release) throw new Error(`${step} is not held`);
    this.parked.delete(step);
    this.released.set(step, this.rounds(step) + 1);
    release();
  }

  private allParked(steps: readonly string[]): boolean {
    return steps.every((step) => this.parked.has(step));
  }

  private notify(): void {
    for (const waiter of this.waiters.filter((item) => item.ready())) {
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  }
}

/** Wraps the scripted runner's call so that each listed reviewer's end is held by the gate. */
export function holdEnds<R extends { run: (input: ScriptedCall) => Promise<unknown> }>(
  runner: R,
  steps: readonly string[],
  flow?: Flow,
): EndGate {
  const gate = new EndGate(steps, flow ? new EndWrites(flow) : null);
  const run = runner.run.bind(runner);
  runner.run = (input: ScriptedCall) => gate.hold(input.step, () => run(input));
  return gate;
}

export type Flow = Awaited<ReturnType<typeof createFlowHarness>>;

/** The reviewers of a review round: every scenario holds their ends, so each comparison sees one state. */
export const ROUND_REVIEWERS = ['code-review-requirements', 'code-review-code', 'code-review-behavior'];

/** One word that differs between the two readings of the same run at one event. */
interface Difference {
  where: string;
  old: string;
  new: string;
  /** For a visit line, the place of the visit in its step's list. */
  index?: number;
}

/** What the run page shows today, or what the stored rows say, at one event. */
interface Reading {
  status: string;
  currentStep: string;
  board: Map<string, string>;
  visits: Map<string, string[]>;
  /** The last finished visit's word of each step that reads again: the card's last outcome. */
  outcomes: Map<string, string>;
  /** The stored status of each finished row of a step, oldest first: only the stored reading has it. */
  finished?: Map<string, string[]>;
  bar: { done: number; running: number; waiting: number; blocked: number } | null;
}

/**
 * The allowed differences: one key per Behavior change sentence of the brief, and the kept return of an open retried
 * round. A difference that none of them names is UNEXPLAINED, and the scenario fails on it.
 *  - ruledOutReadsDone: "A reviewer whose finding the planner ruled out reads as done, its visit too."
 *  - waitedReadsWaited: "A visit that waited reads \"Waited\" at every step, no longer returned or done."
 *  - sentBackReadsReturned: "A visit that sent work back is stored and reads as returned at every step."
 *  - loopWaitNotReturned: "A loop step that only waited no longer reads returned."
 *  - reportReturnOnlySentBack: "The report marks a return only where work was sent back."
 *  - codeReviewOnlySentBack: "Code review reads returned only where it sent work back; on a review-only task the code review
 *    visit and the report card read done, while each reviewer that said return still reads returned."
 *  - barFromStatuses: "The bar of the runs list counts from the steps statuses, so it agrees with the board."
 *  - keptReturnOpenRound: "While a retried round is open, a kept return is stored as returned (the kept-return decision)."
 *  - preparingUntilLaunched: "A reviewer reads preparing until it launches, also while another reviewer of its round already runs."
 *    Only a scenario names it, for the moment it holds a reviewer's start: the reading has no rule for it.
 *  - heldRunKeepsStored: "While the server holds a run that is stored as waiting, its current step keeps its stored word instead of reading running."
 *    A Start or a Resume holds the run before the workspace checks, any wait for a base move and any planner turn, all ahead
 *    of the first running write, and the automatic rebase keeps it stored waiting through its whole git work. These holds can
 *    last longer than a moment; the task held-step-status writes the row of the current step when the server takes the run.
 *  - plannerTurnKeepsStored: "While the planner answers a review question, the reviewers keep their stored words instead of reading preparing."
 */
type Allowed =
  | 'ruledOutReadsDone'
  | 'waitedReadsWaited'
  | 'sentBackReadsReturned'
  | 'loopWaitNotReturned'
  | 'reportReturnOnlySentBack'
  | 'codeReviewOnlySentBack'
  | 'barFromStatuses'
  | 'keptReturnOpenRound'
  | 'plannerTurnKeepsStored'
  | 'heldRunKeepsStored'
  | 'preparingUntilLaunched';

/** The shown status of a visit in the panel, as the dashboard restates it (features/run/status/step-view.ts shownStatus). */
function shownStatus(
  status: string,
  latest: boolean,
  runStatus: string | undefined,
  step: string,
  decision: string | null | undefined,
  killReason: string | null | undefined,
): string {
  if (killReason === 'process died') return 'interrupted';
  if (step.startsWith('code-review') && status !== 'running') {
    if (decision === 'decision: ok') return 'done';
    if (decision === 'decision: return') return 'returned';
  }
  if (step.startsWith('code-review-') && (status === 'waiting' || status === 'failed')) return status;
  const sendsWorkBack = ['checks', 'code-review', 'pipeline'].includes(step);
  if (status === 'waiting' && sendsWorkBack && !(latest && runStatus === 'waiting')) return 'returned';
  if (status === 'waiting' && !(latest && runStatus === 'waiting')) return 'done';
  return status;
}

/**
 * Compares a round while every reviewer is held: the drive runs until all reviewers have answered and hold their ends,
 * the event is compared, then the gate stops holding and the drive finishes. With `secondRound`, the held reviewers end once
 * and the whole round runs again: every reviewer is held again and compared before the gate stops holding. A drive that
 * ends first has no held round.
 */
export async function compareHeldRound(
  flow: Flow,
  key: string,
  gate: ReturnType<typeof holdEnds>,
  drive: Promise<unknown>,
  events: Event[],
  at: string,
  secondRound = false,
): Promise<void> {
  for (let round = 0; round <= (secondRound ? 1 : 0); round += 1) {
    const parked = gate.untilParked(ROUND_REVIEWERS).then(() => true);
    if (!(await Promise.race([parked, drive.then(() => false)]))) break;
    events.push(await compareAt(flow, key, round === 0 ? at : `${at} again`));
    if (secondRound && round === 0) await gate.endAll();
  }
  gate.disarm();
  await drive;
}

/** The run page today, read over the routes the dashboard reads: the board, each step's visit words, and the runs bar. */
export async function readToday(flow: Flow, key: string): Promise<Reading> {
  const get = async <T>(path: string): Promise<T> =>
    (await fetch(`${flow.app.url}${path}`, { headers: flow.app.auth })).json() as Promise<T>;
  const view = await get<FlowView>(`/runs/${key}`);
  const board = new Map<string, string>();
  const outcomes = new Map<string, string>();
  for (const phase of view.phases) {
    for (const step of phase.steps) {
      board.set(step.name, step.status);
      // The card's last outcome: the word of the earlier status, or a sentence ending in "→ implement" when it was sent back.
      if (step.lastOutcome !== undefined) outcomes.set(step.name, step.lastOutcome);
    }
  }
  const visits = new Map<string, string[]>();
  for (const name of board.keys()) {
    const detail = await get<{ visits: VisitView[] }>(`/runs/${key}/steps/${name}`);
    const runStatus = name === view.currentStep ? view.status : undefined;
    const shown = detail.visits.map((visit, index) =>
      shownStatus(visit.status, index === detail.visits.length - 1, runStatus, name, visit.decision, visit.killReason),
    );
    visits.set(name, shown);
  }
  const page = await get<RunsPage>('/runs?part=all');
  const row = page.runs.find((run) => run.key === key);
  return { status: view.status, currentStep: view.currentStep, board, visits, outcomes, bar: row?.steps ?? null };
}

/** The same run read from the stored rows, through the stored reading only. */
async function readStored(flow: Flow, key: string): Promise<Reading> {
  const { app } = flow.app;
  const run = await app.get(RunRepository).findRun(key);
  if (!run) throw new Error(`no run ${key}`);
  const latest = (await latestRows(app.get(DataSource).manager, [run.id])).get(run.id) ?? new Map();
  const documents = await app.get(DocumentRepository).listDocuments(run.id);
  const stats = await app.get(VisitRepository).listStats(run.id);
  const loops = await app.get(EventRepository).listLoops(run.id);
  const rows = latestCommandViews(await app.get(CheckCommandRepository).list(run.id));
  const sentBack = sentBackSentence(run, stats, documents, loops, rows);
  const reading = storedReading(latest, stats, documents, run, sentBack);
  const outcomes = reading.outcomes;
  const finished = new Map<string, string[]>();
  for (const stat of stats) finished.set(stat.step, [...(finished.get(stat.step) ?? []), stat.status]);
  return { status: run.status, currentStep: run.currentStep, ...reading, outcomes, finished, bar: reading.bar };
}

/** The differences between the run page today and the stored reading: board, panel heading, visit words and bar. */
function differences(today: Reading, stored: Reading): Difference[] {
  const found: Difference[] = [];
  for (const step of new Set([...today.board.keys(), ...stored.board.keys()])) {
    const word = today.board.get(step) ?? '-';
    const now = stored.board.get(step) ?? '-';
    if (now !== word) found.push({ where: `board ${step}`, old: word, new: now });
  }
  const heading = today.board.get(today.currentStep) ?? '-';
  const headingNow = panelHeading(stored.board, today.currentStep);
  if (heading !== headingNow) found.push({ where: 'panel heading', old: heading, new: headingNow });
  for (const step of new Set([...today.visits.keys(), ...stored.visits.keys()])) {
    const words = today.visits.get(step) ?? [];
    const now = stored.visits.get(step) ?? [];
    for (let index = 0; index < Math.max(words.length, now.length); index += 1) {
      const old = words[index] ?? '-';
      const next = now[index] ?? '-';
      if (old !== next) found.push({ where: `visit ${step}`, old, new: next, index });
    }
  }
  for (const step of new Set([...today.outcomes.keys(), ...stored.outcomes.keys()])) {
    const word = today.outcomes.get(step) ?? '-';
    const now = stored.outcomes.get(step) ?? '-';
    if (now !== word) found.push({ where: `outcome ${step}`, old: word, new: now });
  }
  const barToday = JSON.stringify(today.bar);
  const barNow = JSON.stringify(stored.bar);
  if (barToday !== barNow) found.push({ where: 'bar', old: barToday, new: barNow });
  return found;
}

/** A finished row that waited: the stored status of a visit that waited or was interrupted. */
function waitedRow(status: string | undefined): boolean {
  return status === 'waiting' || status === 'interrupted';
}

/** The Behavior change sentence that names a difference, or null when none does. */
function namedBy(found: Difference, today: Reading, stored: Reading): Allowed | null {
  const { where, old, new: now } = found;
  const visitOf = where.startsWith('visit ') ? where.slice('visit '.length) : null;
  const boardOf = where.startsWith('board ') ? where.slice('board '.length) : null;
  if (boardOf?.startsWith('code-review-') && old === 'done' && now === 'returned') {
    return stored.status === 'running' && stored.currentStep === 'code-review' ? 'keptReturnOpenRound' : null;
  }
  // A visit that waited: stored as waiting, where the old reading showed a return or a done.
  if (visitOf !== null && now === 'waiting' && ['returned', 'done'].includes(old)) {
    return waitedRow(stored.finished?.get(visitOf)?.[found.index ?? -1]) ? 'waitedReadsWaited' : null;
  }
  // A visit that sent work back: stored as returned, where the old reading showed done or waiting.
  if (visitOf !== null && now === 'returned' && ['done', 'waiting'].includes(old)) return 'sentBackReadsReturned';
  // A reviewer whose visit sent work back reads returned on the board, where the old reading showed it still running.
  if (boardOf?.startsWith('code-review-') && now === 'returned' && old === 'running') return 'sentBackReadsReturned';
  // A reviewer's finding the planner ruled out: its visit reads done, where the old reading showed a return.
  if (visitOf?.startsWith('code-review-') && old === 'returned' && now === 'done') return 'ruledOutReadsDone';
  // The report: a return shows only where work was sent back, so it stops reading returned when it only waits or is done.
  // The panel of the report shows the report's board word, so its heading reads the same change.
  const reportHeading = where === 'panel heading' && today.currentStep === 'code-review';
  if ((boardOf === 'code-review' || reportHeading) && old === 'returned' && ['waiting', 'done'].includes(now)) {
    return 'reportReturnOnlySentBack';
  }
  // The code review visit of a review-only task: it sent no work back, so it reads done where the old reading showed a return.
  if (visitOf === 'code-review' && old === 'returned' && now === 'done') return 'codeReviewOnlySentBack';
  // A loop step that only waited: the old reading showed a return, the stored row reads waiting.
  // A loop step that only waited and was passed reads done.
  if (
    boardOf !== null &&
    ['checks', 'pipeline'].includes(boardOf) &&
    old === 'returned' &&
    ['waiting', 'done'].includes(now)
  ) {
    return 'loopWaitNotReturned';
  }
  // A step or reviewer whose newest visit only waited reads waiting on the board, where the old reading showed done or returned.
  if (boardOf !== null && boardOf !== 'code-review' && now === 'waiting' && ['done', 'returned'].includes(old)) {
    return waitedRow(stored.finished?.get(boardOf)?.at(-1)) ? 'waitedReadsWaited' : null;
  }
  // A run the server holds and the run row stores as waiting: its current step and the panel heading keep the stored word.
  const heldWaiting = today.status === 'running' && stored.status === 'waiting';
  if (heldWaiting && old === 'running' && now === 'waiting') {
    if (where === 'panel heading' || boardOf === stored.currentStep) return 'heldRunKeepsStored';
  }
  // While the planner answers a review question, the reviewers keep their stored words instead of reading preparing. The
  // fact outside the word: the run is held running at code-review, and the code-review row waits for the answer.
  const plannerTurn = today.status === 'running' && stored.status === 'waiting' && stored.currentStep === 'code-review';
  if ((boardOf?.startsWith('code-review') || where === 'panel heading') && old === 'preparing' && plannerTurn) {
    return 'plannerTurnKeepsStored';
  }
  // The bar counts from the stored statuses. No predicate: each bar line is listed exactly by the scenario that shows it.
  if (where === 'bar') return 'barFromStatuses';
  return null;
}

/** One event of a run: its differences, each with the sentence that names it or UNEXPLAINED, and the stored reading. */
export interface Event {
  at: string;
  found: { difference: Difference; named: Allowed | 'UNEXPLAINED' }[];
  shown: Reading;
}

/**
 * The board word of a reviewer whose own visit reads returned today and done stored in the same event: the visit's data
 * says the planner ruled its finding out, so its board word reads done as its visit does.
 */
function ruledOutBoard(found: Difference, all: Difference[]): Allowed | null {
  const reviewer = found.where.startsWith('board code-review-') ? found.where.slice('board '.length) : null;
  if (reviewer === null || found.old !== 'returned' || found.new !== 'done') return null;
  const visit = all.find(
    (other) => other.where === `visit ${reviewer}` && other.old === 'returned' && other.new === 'done',
  );
  return visit ? 'ruledOutReadsDone' : null;
}

/**
 * The card's last outcome of a step whose visit waited: the visit reads waiting, so the outcome word follows it, where the
 * old reading showed the return or the done.
 */
function waitedOutcome(found: Difference, all: Difference[], stored: Reading): Allowed | null {
  const step = found.where.startsWith('outcome ') ? found.where.slice('outcome '.length) : null;
  if (step === null) return null;
  if (found.new !== 'waited' || !waitedRow(stored.finished?.get(step)?.at(-1))) return null;
  const visit = all.find(
    (other) => other.where === `visit ${step}` && ['returned', 'done'].includes(other.old) && other.new === 'waiting',
  );
  return visit ? 'waitedReadsWaited' : null;
}

/** Compares the run at one event, through the routes and the stored rows. */
export async function compareAt(flow: Flow, key: string, at: string): Promise<Event> {
  const today = await readToday(flow, key);
  const stored = await readStored(flow, key);
  const all = differences(today, stored);
  const found = all.map((difference) => ({
    difference,
    named:
      namedBy(difference, today, stored) ??
      ruledOutBoard(difference, all) ??
      waitedOutcome(difference, all, stored) ??
      ('UNEXPLAINED' as const),
  }));
  return { at, found, shown: stored };
}

/**
 * The distinct differences of all events, sorted: `event | named by | where old -> new`. A reviewer may launch more than
 * once in a round, and parallel reviewers launch in either order, so each distinct line is listed once.
 */
export function classified(events: Event[], named: Partial<Record<string, Allowed>> = {}): string[] {
  const lines = events.flatMap((event) =>
    event.found.map(({ difference, named: by }) => {
      const line = `${event.at} | ${difference.where} ${difference.old} -> ${difference.new}`;
      return line.replace(' | ', ` | ${by === 'UNEXPLAINED' ? (named[line] ?? by) : by} | `);
    }),
  );
  return [...new Set(lines)].sort();
}
