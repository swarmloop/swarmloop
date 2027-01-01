import type { FlowView, VisitView } from '../contract/api';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import type { createFlowHarness } from './flow-harness';
import { PLAN_CHANGE, type BlockAgentRunner, type ScriptedAnswer } from './result-answer';

export type Flow = Awaited<ReturnType<typeof createFlowHarness>>;

/** The input of a scripted agent call: the script name is its step. */
interface ScriptedCall {
  step: string;
}

/** The reviewers of a review round: the flow holds their ends, so each read of the page sees one state. */
export const ROUND_REVIEWERS = ['code-review-requirements', 'code-review-code', 'code-review-behavior'];

/** The fake clock moved before each step launch that is not a reviewer's, so every step start has its own instant. */
const STEP_MS = 60_000;
export function stepsHaveOwnInstants(flow: Flow, blocks: BlockAgentRunner): void {
  const run = blocks.run.bind(blocks);
  blocks.run = async (input) => {
    if (!input.step.startsWith('code-review-')) flow.app.clock.advance(STEP_MS);
    return run(input);
  };
}

/** Waits until each step has a finished visit stored: the state a reviewer's end leaves, not a time. */
export async function untilVisitsStored(flow: Flow, key: string, steps: readonly string[]): Promise<void> {
  const run = await flow.app.app.get(RunRepository).findRun(key);
  if (!run) throw new Error(`no run ${key}`);
  const visits = flow.app.app.get(VisitRepository);
  for (;;) {
    const stored = new Set((await visits.listStats(run.id)).map((stat) => stat.step));
    if (steps.every((step) => stored.has(step))) return;
  }
}

const block = (value: unknown): ScriptedAnswer => ({ block: value });
export const firstPlan = block({
  summary: ['planned'],
  change: PLAN_CHANGE,
  plan: ['add the field - files: a.ts - proof: a.spec.ts'],
  covers: [['R1']],
});
export const done = block({ implementation: ['changed the field'], summary: ['implemented the plan'] });
const missing = [{ id: 'R1', status: 'missing', note: 'not there' }];
export const asks = (review: string, question: string) =>
  block({ decision: 'return', review, summary: ['one finding'], question, requirements: missing });
/** The requirements reviewer's first decision: it passes, with no reason, which only a reviewer that decides again gives. */
export const met = block({
  decision: 'ok',
  review: 'The field is there.',
  summary: ['met'],
  requirements: [{ id: 'R1', status: 'met', note: 'in the diff' }],
});
/** A passing answer of the code and behavior reviewers: their schema has no requirements field. */
export const passes = block({
  decision: 'ok',
  review: 'The field is there.',
  summary: ['passes'],
});
export const answer = (finding: 'holds' | 'ruled-out', reply: string) => block({ reply, finding });

/**
 * Reads each scripted answer with the product's own reader, through the check the launcher hands the runner, and lists the
 * calls whose answer is refused.
 */
export function checkAnswers(runner: { run: (input: never) => Promise<unknown> }): string[] {
  const refused: string[] = [];
  const run = runner.run.bind(runner);
  runner.run = async (input: never) => {
    const result = (await run(input)) as { responseText?: string; outage?: unknown; limit?: unknown };
    const { step, answered } = input as { step: string; answered?: (text: string) => boolean };
    if (answered && !result.outage && !result.limit && result.responseText && !answered(result.responseText)) {
      refused.push(step);
    }
    return result;
  };
  return refused;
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
 * reviewer has one promise per round, so the flow can wait on the write itself, with no list of names.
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
 * visit is not stored until the flow releases it. The flow reads the page only while every reviewer that could still write
 * is held, so the reads of the board and of the steps see one state.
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
   * Runs one agent call. A listed reviewer's end waits until the flow releases it. A gate that was disarmed while the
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

export type Gate = ReturnType<typeof holdEnds>;

/** What the run page shows at one event: the board word of each step and the shown word of each of its visits. */
export interface Shown {
  status: string;
  currentStep: string;
  board: Record<string, string>;
  visits: Record<string, string[]>;
}

/** The shown status of a visit in the panel, as the dashboard restates it (features/run/status/step-view.ts shownStatus). */
function shownStatus(visit: VisitView, latest: boolean, runStatus: string | undefined, step: string): string {
  const { status, decision, killReason } = visit;
  if (killReason === 'process died') return 'interrupted';
  if (step.startsWith('code-review') && status !== 'running') {
    if (decision === 'decision: ok') return 'done';
    if (decision === 'decision: return') return 'returned';
  }
  if (step.startsWith('code-review-') && (status === 'waiting' || status === 'failed')) return status;
  const waited = status === 'waiting' && !(latest && runStatus === 'waiting');
  if (waited) return ['checks', 'code-review', 'pipeline'].includes(step) ? 'returned' : 'done';
  return status;
}

/** The run page as the dashboard reads it: the board from GET /runs/:key, each step's visits from GET /runs/:key/steps/:name. */
export async function readRun(flow: Flow, key: string): Promise<Shown> {
  const get = async <T>(path: string): Promise<T> =>
    (await fetch(`${flow.app.url}${path}`, { headers: flow.app.auth })).json() as Promise<T>;
  const view = await get<FlowView>(`/runs/${key}`);
  const board: Record<string, string> = {};
  for (const phase of view.phases) for (const step of phase.steps) board[step.name] = step.status;
  const visits: Record<string, string[]> = {};
  for (const name of Object.keys(board)) {
    const detail = await get<{ visits: VisitView[] }>(`/runs/${key}/steps/${name}`);
    const runStatus = name === view.currentStep ? view.status : undefined;
    visits[name] = detail.visits.map((visit, index) =>
      visit.status === 'running' ? 'live' : shownStatus(visit, index === detail.visits.length - 1, runStatus, name),
    );
  }
  return { status: view.status, currentStep: view.currentStep, board, visits };
}

/**
 * Where the board and the panel disagree: the panel's heading (the board word when it is idle or again, else the newest
 * visit's shown word) against the board word, and a live visit under a board word that is not running or waiting.
 */
export function disagreements(shown: Shown): string[] {
  const found: string[] = [];
  for (const [name, word] of Object.entries(shown.board)) {
    const list = shown.visits[name] ?? [];
    const newest = list[list.length - 1];
    if (newest === undefined) continue;
    const heading = word === 'idle' || word === 'again' ? word : newest === 'live' ? 'running' : newest;
    if (heading !== word) found.push(`${name}: board ${word}, panel ${heading}`);
    if (newest === 'live' && word !== 'running' && word !== 'waiting') found.push(`${name}: live visit under ${word}`);
  }
  return found;
}
