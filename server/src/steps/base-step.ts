import type { SwarmloopEnv } from '../config/env/env';
import type { PipelineResult, StepOptions } from '../core/errors/pipeline-result';
import { recordHandoff } from './shared/visits/handoff';
import { recordInputs } from './shared/visits/step-event-recording';
import type { Artifact } from './contract/artifact';
import { ARTIFACTS } from './contract/artifacts';
import { outputDrafts } from './contract/output-writer';
import { routeToEnd } from './contract/route';
import { assertRoute } from './contract/returns';
import { declaredKinds, type HeldInputs } from './contract/input-reader';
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

  /** The kind a start lacks, answered from one read of the run and the documents the check looks at. */
  async missingInput(key: string, options: StepOptions = {}): Promise<string | null> {
    return this.missingIn(await this.reader.hold(this.runs, key, this.checkedKinds()), options);
  }

  /** The kinds the start check reads: by default the inputs a start needs, late or not. */
  protected checkedKinds(): string[] {
    return declaredKinds(this.inputs, (entry) => entry.need === 'start');
  }

  /** The kind a start lacks, from what was read for it. A step with another start check overrides it with `checkedKinds`. */
  protected missingIn(held: HeldInputs, _options: StepOptions): string | null | Promise<string | null> {
    return held.missing(this.inputs, 'start');
  }

  execute(key: string, options: StepOptions = {}, snapshot?: StepSnapshot): Promise<PipelineResult> {
    return this.perform(
      key,
      async (ctx) => {
        await this.ready(ctx);
        const input = await this.inputsOf(ctx);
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

  /** The inputs of the visit: every declared input that is not late, read in one query for the run the step holds. */
  protected async inputsOf(ctx: StepContext): Promise<StepInput<S>> {
    const held = await this.reader.holdOf(
      ctx.opened.run,
      declaredKinds(this.inputs, (entry) => !entry.late),
    );
    return held.inputs(this.inputs);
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
      noMergeRequest: result.noMergeRequest,
      facts: result.facts,
      visit: { ...result.visit, ...(documents.length > 0 ? { documents } : {}) },
    });
    return result.afterClose ? result.afterClose(ended) : ended;
  }

  protected abstract work(input: StepInput<S>, ctx: StepContext): Promise<StepResult>;
}
