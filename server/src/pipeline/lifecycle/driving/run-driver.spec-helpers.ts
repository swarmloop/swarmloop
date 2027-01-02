import { DataSource } from 'typeorm';
import { StepKernel } from '../../../steps/step-kernel';
import { runSettingsOf } from '../../../testing/run-settings.spec-helpers';
import type { StepName } from '../../../contract/steps/steps';
import { STEPS } from '../../../contract/steps/steps';
import type { PipelineResult, StepOptions } from '../../../core/errors/pipeline-result';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../../history/agent-calls/agent-call.spec-helpers';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { StepEventLog } from '../../../history/documents/step-event.log';
import { FlowRepository } from '../../../history/documents/flow.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { AppConfig } from '../../../config/env/env';
import { Clock } from '../../../core/clock';
import { BaseStep } from '../../../steps/base-step';
import type { StepContext, StepEnd } from '../../../steps/step-core';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import type { InputSpec } from '../../../steps/contract/step-contract';
import { recordInputs } from '../../../steps/shared/visits/step-event-recording';
import { StepRegistry } from '../../../steps/step.registry';
import type { Step, StepSnapshot } from '../../../steps/step';
import { createTestApp, type TestApp } from '../../../testing/test-app';
import { countQueries } from '../../../testing/query-count.spec-helpers';
import { recordingDocuments, traceRun, type RecordingDocuments } from '../../../testing/step-trace.spec-helpers';
import { PipelineService } from '../../pipeline.service';
import { storedState } from '../../../history/run-state';
import { actionsFor } from '../../../contract/commands/run-actions';

export const KEY = 'PROJ-1';

export type Script = (visit: number, ctx: StepContext) => Omit<StepEnd, 'line'> | Promise<Omit<StepEnd, 'line'>>;

const INPUTS: InputSpec = { requirements: { artifact: ARTIFACTS.requirements, need: 'start' } };

/** A counted step's spec: five optional inputs, the shape that a read of one query for each input would show. */
const FIVE_INPUTS: InputSpec = {
  repos: { artifact: ARTIFACTS.repos, need: 'optional' },
  requirements: { artifact: ARTIFACTS.requirements, need: 'optional' },
  commit: { artifact: ARTIFACTS.commit, need: 'optional' },
  ciSkip: { artifact: ARTIFACTS.ciSkip, need: 'optional' },
  ciRerun: { artifact: ARTIFACTS.ciRerun, need: 'optional' },
};

/** Ends each visit as its script says, through the step context. */
class DriverStep extends BaseStep {
  readonly outputs = [];
  count = 0;

  constructor(
    readonly name: StepName,
    readonly recorder: RecordingDocuments,
    base: {
      runs: RunRepository;
      visits: VisitRepository;
      calls: AgentCallRepository;
      flows: FlowRepository;
      clock: Clock;
      config: AppConfig;
      stepEvents: StepEventLog;
    },
    private readonly script: Script,
    private readonly calls: AgentCallRepository = base.calls,
    readonly inputs: InputSpec = INPUTS,
  ) {
    super(
      new StepKernel(
        base.runs,
        recorder,
        base.visits,
        base.flows,
        base.clock,
        base.config,
        base.stepEvents,
        runSettingsOf(),
      ),
    );
  }

  override execute(key: string, options: StepOptions = {}, snapshot?: StepSnapshot): Promise<PipelineResult> {
    return this.perform(
      key,
      async (ctx) => {
        const input = await this.inputsOf(ctx);
        // A step with inputs of its own records them as every step does; the default one leaves the traces as they were.
        if (this.inputs !== INPUTS) {
          await recordInputs(
            this.documents,
            this.kernel.stepEvents,
            ctx.opened.run.id,
            this.name,
            this.inputs,
            input,
            () => ctx.reread(ARTIFACTS.issues),
          );
        }
        this.count += 1;
        const end = await this.script(this.count, ctx);
        // The launcher writes the cost of a visit's calls to the log; a scripted visit that costs something writes it here.
        if (end.visit?.usd) await seedCall(this.calls, { runKey: key, step: this.name, usd: end.visit.usd });
        return ctx.end({ ...end, line: `${ctx.opened.startedAt} ${this.name} ${end.outcome}` });
      },
      snapshot,
      options,
    );
  }

  protected work(): never {
    throw new Error('DriverStep ends its visits in execute');
  }
}

export const ok: Script = () => ({ outcome: 'ok', exitCode: 0 });

/** The steps in `names` end their visits as their scripts say; every other step is the one the app has. */
export function installScripts(
  app: TestApp,
  scripts: Partial<Record<StepName, Script>>,
  names: readonly StepName[],
  specs: Partial<Record<StepName, InputSpec>> = {},
) {
  const base = {
    runs: app.app.get(RunRepository),
    visits: app.app.get(VisitRepository),
    calls: app.app.get(AgentCallRepository),
    flows: app.app.get(FlowRepository),
    clock: app.app.get(Clock),
    config: app.app.get(AppConfig),
    stepEvents: app.app.get(StepEventLog),
  };
  const documents = app.app.get(DocumentRepository);
  const steps = new Map<StepName, DriverStep>();
  for (const name of names) {
    steps.set(
      name,
      new DriverStep(name, recordingDocuments(documents), base, scripts[name] ?? ok, base.calls, specs[name]),
    );
  }
  const registry = app.app.get<{ get(name: StepName): Step | null }>(StepRegistry);
  const original = registry.get.bind(registry);
  registry.get = (name) => steps.get(name) ?? original(name);
  return steps;
}

/**
 * Drives a run whose first step declares five inputs and ends waiting, so exactly one step runs, and counts every query
 * of the drive. Its findings name the operation each query was judged in, as 'step requirements' for the step itself.
 */
export async function countOneStep(options: StepOptions = { auto: true }) {
  const app = await createTestApp();
  try {
    installScripts(
      app,
      { requirements: () => ({ outcome: 'waiting', exitCode: 0 }) },
      STEPS.filter((name) => name !== 'done'),
      { requirements: FIVE_INPUTS },
    );
    const counted = await countQueries(app.app, () => app.app.get(PipelineService).runThrough(KEY, options));
    // The SQL of the run-wide stats read, recorded from the repository itself: the run id is a bound parameter.
    const stats = await countQueries(app.app, () => app.app.get(VisitRepository).listStats(1));
    const events = await app.app.get(DataSource).query('SELECT seq, kind FROM step_events ORDER BY seq');
    return { ...counted, statsRead: stats.sources[0], events: events as { seq: number; kind: string }[] };
  } finally {
    await app.close();
  }
}

export async function drive(
  scripts: Partial<Record<StepName, Script>>,
  options: StepOptions,
  key = KEY,
  env: Record<string, string> = {},
) {
  const app = await createTestApp({ env });
  try {
    const steps = installScripts(
      app,
      scripts,
      STEPS.filter((name) => name !== 'done'),
    );
    const result = await app.app.get(PipelineService).runThrough(key, options);
    const reads = Object.fromEntries([...steps].map(([name, step]) => [name, step.recorder.kinds]));
    const stored = await app.app.get(RunRepository).findRun(key);
    const { state, reason } = stored ? storedState(stored) : { state: null, reason: null };
    const actions = state ? actionsFor(state, reason?.code ?? null) : [];
    const trace = { result, ...(await traceRun(app.app.get(DataSource), key, reads)) };
    return { result, trace, state, reason, actions };
  } finally {
    await app.close();
  }
}

/** Drives a run through each of `starts` in turn on one app, as separate starts of a person or a machine are. */
export async function driveStarts(
  scripts: Partial<Record<StepName, Script>>,
  starts: StepOptions[],
  env: Record<string, string> = {},
) {
  const app = await createTestApp({ env });
  try {
    const steps = installScripts(
      app,
      scripts,
      STEPS.filter((name) => name !== 'done'),
    );
    const results: PipelineResult[] = [];
    for (const options of starts) results.push(await app.app.get(PipelineService).runThrough(KEY, options));
    const stored = await app.app.get(RunRepository).findRun(KEY);
    const { state, reason } = stored ? storedState(stored) : { state: null, reason: null };
    return { results, state, reason, launches: (name: StepName) => steps.get(name)?.count ?? 0 };
  } finally {
    await app.close();
  }
}
