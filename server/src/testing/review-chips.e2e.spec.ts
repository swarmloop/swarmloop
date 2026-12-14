import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type { AgentRunInput } from '../agent/run/runner';
import type { FlowView } from '../contract/api';
import { REVIEW_STEPS } from '../contract/steps/steps';
import { RunRepository } from '../history/runs/run.repository';
import { createFlowHarness } from './flow-harness';
import { BlockAgentRunner, checkedSections, reviewLog } from './result-answer';
import { expectGolden } from './step-trace.spec-helpers';
import { storeRun } from './store-run.spec-helpers';
import type { FakeAgentRunner } from './test-app';

const RECORDED = join(__dirname, 'recorded');
const KEY = 'PROJ-471';
/** The reviewer that ends while the others still run. */
const FIRST = 'code-review-requirements';

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * The agent processes of a review round. Each reviewer writes a line of its work to its log, as an agent does. The first
 * reviewer then ends with its decision; the others stay open until `release`.
 */
class ReviewRound implements FakeAgentRunner {
  readonly steps: string[] = [];

  /** `returning` is the reviewer whose decision is return. */
  constructor(private readonly returning?: string) {}

  private open = 0;
  private readonly ends: (() => void)[] = [];

  /** The reviewers that hold their launch open. */
  get held(): number {
    return this.open;
  }

  async run(step: string, input: AgentRunInput): Promise<undefined> {
    this.steps.push(step);
    if (!REVIEW_STEPS.includes(step)) return undefined;
    mkdirSync(dirname(input.outputFile), { recursive: true });
    writeFileSync(
      input.outputFile,
      `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Reading the change.' }] } })}\n`,
    );
    if (step !== FIRST) {
      this.open += 1;
      await new Promise<void>((end) => this.ends.push(end));
    }
    writeFileSync(input.outputFile, reviewLog(step === this.returning ? 'return' : 'ok', 'notes', step));
    return undefined;
  }

  release(): void {
    this.ends.splice(0).forEach((end) => end());
  }
}

type Chips = { name: string; status: string; current: boolean; attempts: number }[];

/** One review round on a run at code-review: the chips while `FIRST` is done and the others run, and after the round. */
async function playRound(round: ReviewRound, blocks?: BlockAgentRunner): Promise<{ during: Chips; after: Chips }> {
  const flow = await createFlowHarness(KEY, { realHost: true, realReview: true, runner: round, blocks });
  flow.fastWaits();
  try {
    const runs = flow.app.app.get(RunRepository);
    const run = await flow.begin('merge-request');
    run.currentStep = 'code-review';
    await storeRun(runs, run);
    const chips = async (): Promise<Chips> => {
      const view = (await (await fetch(`${flow.app.url}/runs/${KEY}`, { headers: flow.app.auth })).json()) as FlowView;
      return view.phases
        .flatMap((phase) => phase.steps)
        .filter((chip) => chip.name.startsWith('code-review'))
        .map(({ name, status, current, attempts }) => ({ name, status, current, attempts }));
    };
    const statusOf = async (name: string): Promise<string | undefined> =>
      (await chips()).find((chip) => chip.name === name)?.status;

    const finished = flow.app.pipeline.step('code-review', KEY);
    while (round.held < REVIEW_STEPS.length - 1 || (await statusOf(FIRST)) === 'running') await flush();
    const during = await chips();

    round.release();
    await finished;
    await flow.app.pipeline.whenIdle(KEY);
    return { during, after: await chips() };
  } finally {
    await flow.close();
  }
}

/** The reviewer `code-review-code` finds a broken behavior; the others pass. */
const RETURNING = 'code-review-code';
const RETURN = { decision: 'return', review: 'the field is not set', summary: ['the field is not set'] };

describe('the reviewer chips of a code-review round', () => {
  it('shows one reviewer done while the others run, and every reviewer once the round ends, as recorded', async () => {
    const passed = await playRound(new ReviewRound());
    expect(passed.during.find((chip) => chip.name === FIRST)?.status).toBe('done');
    expect(passed.during.filter((chip) => chip.status === 'running')).toHaveLength(REVIEW_STEPS.length - 1);

    const returned = await playRound(
      new ReviewRound(RETURNING),
      new BlockAgentRunner({ [RETURNING]: [{ block: { ...RETURN, ...checkedSections(RETURNING) } }] }),
    );
    expect(returned.after.find((chip) => chip.name === RETURNING)?.status).toBe('returned');

    expectGolden('review-chips', { ...passed, returned }, RECORDED);
  });
});
