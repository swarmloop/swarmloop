import type { PipelineRef } from '../../integrations/code-host/code-host';
import { FakeCi } from './fake-ci';
import type { Answer } from './fake-host-rules';

/** The CI and pipeline calls of a fake code host: what its scripted CI says, and what the server asked the host to do. */
export abstract class FakeCodeHostCi {
  readonly ci = new FakeCi();
  /** The pipelines the server asked the host to start, in order. */
  readonly nudged: PipelineRef[] = [];
  /** The runs the server asked the host to run its failed jobs of again, in order. */
  readonly reruns: { project: string; id: number }[] = [];
  /** The reason put on the request's timeline with each nudge. */
  readonly nudgeNotes: string[] = [];
  /** Every call that writes on the host, in order, with the request it names: a delete that writes nothing adds none. */
  readonly writes: string[] = [];

  /** Throws the outage of the host while one is switched on, as every call of the host does. */
  protected abstract guard(): void;

  readBranchPipeline(ref: { sha?: string; ref?: string }): Answer<'readBranchPipeline'> {
    this.guard();
    return Promise.resolve({ snapshot: this.ci.snapshot(ref.sha, ref.ref) });
  }

  ciEnabled(): Promise<boolean> {
    this.guard();
    return Promise.resolve(this.ci.isEnabled);
  }

  readBranchHasPipeline(ref: { ref?: string }): Answer<'readBranchHasPipeline'> {
    this.guard();
    return Promise.resolve({ found: this.ci.snapshot(undefined, ref.ref) !== null });
  }

  startPipeline(ref: PipelineRef, reason: string): Answer<'startPipeline'> {
    this.guard();
    this.writes.push('startPipeline');
    this.nudged.push(ref);
    this.nudgeNotes.push(reason);
    this.ci.nudge(ref.sha);
    return Promise.resolve();
  }

  readJobTrace(): Answer<'readJobTrace'> {
    this.guard();
    return Promise.resolve({ trace: this.ci.trace() });
  }

  rerunFailedJobs(project: string, id: number): Answer<'rerunFailedJobs'> {
    this.guard();
    this.writes.push('rerunFailedJobs');
    this.reruns.push({ project, id });
    return Promise.resolve({ attempt: this.ci.rerunRequested() });
  }

  cancelPipeline(): Answer<'cancelPipeline'> {
    this.guard();
    this.writes.push('cancelPipeline');
    return Promise.resolve();
  }

  readRunNotes(): Answer<'readRunNotes'> {
    this.guard();
    return Promise.resolve({ notes: this.ci.notes });
  }
}
