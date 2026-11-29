import type { SwarmloopEnv } from '../config/env/env';
import type { PipelineResult, StepOptions } from '../core/errors/pipeline-result';
import { recordHandoff } from './shared/visits/handoff';
import { recordInputs } from './shared/visits/step-event-recording';
import type { Artifact } from './contract/artifact';
import { ARTIFACTS } from './contract/artifacts';
import { outputDrafts } from './contract/output-writer';
import { routeToEnd } from './contract/route';
import { assertRoute } from './contract/returns';
import type { InputSpec, StepDescriptor, StepInput, StepResult } from './contract/step-contract';
import type { StepSnapshot } from './step';
import { StepCore } from './step-core';
import type { StepContext } from './step-core';

/** A step on the declared contract: it states its inputs and outputs, and `work` turns the inputs into a result. */
export abstract class BaseStep<S extends InputSpec = InputSpec> extends StepCore {
  protected override readonly recordsEvents = true;
  abstract readonly inputs: S;
  abstract readonly outputs: Artifact<unknown>[];

  override describe(env: SwarmloopEnv): StepDescriptor {
    return {
      ...super.describe(env),
      inputs: Object.entries(this.inputs).map(([name, entry]) => ({
        name,
        kind: entry.artifact.kind,
        need: entry.need,
      })),
      outputs: this.outputs.map((output) => output.kind),
    };
  }

  missingInput(key: string, _options?: StepOptions): Promise<string | null> {
    return this.reader.missing(key, this.inputs, 'start');
  }

  execute(key: string, options: StepOptions = {}, snapshot?: StepSnapshot): Promise<PipelineResult> {
    return this.perform(
      key,
      async (ctx) => {
        await this.ready(ctx);
        const input = await this.reader.read(key, this.inputs);
        await recordInputs(
          this.documents,
          this.kernel.stepEvents,
          ctx.opened.run.id,
          this.name,
          this.inputs,
          input,
          () => ctx.reread(ARTIFACTS.issues),
        );
        return this.conclude(ctx, await this.work(input, ctx));
      },
      snapshot,
      options,
    );
  }

  /** Runs before the inputs are read. A step overrides it to check what it needs from the machine. */
  protected ready(_ctx: StepContext): Promise<void> {
    return Promise.resolve();
  }

  /** Ends the visit as the route of the result says: its outputs first, then the handoff. */
  protected async conclude(ctx: StepContext, result: StepResult): Promise<PipelineResult> {
    assertRoute(this.name, result.route);
    const documents = outputDrafts(this.name, this.outputs, result.outputs);
    if (result.handoff !== undefined) {
      documents.push(await recordHandoff(this.documents, ctx.opened.run.key, this.name, result.handoff));
    }
    const ended = await ctx.end({
      ...routeToEnd(result.route, result.exitCode),
      line: result.summary,
      code: result.route.to === 'wait' || result.route.to === 'fail' ? result.route.code : undefined,
      limit: result.route.to === 'wait' ? result.route.limit : undefined,
      retryAt: result.route.to === 'wait' ? result.route.retryAt : undefined,
      issues: result.route.to === 'return' ? result.route.issues : undefined,
      facts: result.facts,
      visit: { ...result.visit, ...(documents.length > 0 ? { documents } : {}) },
    });
    return result.afterClose ? result.afterClose(ended) : ended;
  }

  protected abstract work(input: StepInput<S>, ctx: StepContext): Promise<StepResult>;
}
