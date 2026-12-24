import type { PipelineCheck, PipelineJob, PipelineSnapshot } from '../../integrations/code-host/code-host';

const URL = 'https://gitlab.example/group/demo/-/pipelines/9';

type Script =
  | { kind: 'pass' }
  | { kind: 'fail'; log: string }
  | { kind: 'silent'; startsOnNudge: boolean }
  | { kind: 'queued' }
  | { kind: 'timed-out' }
  | { kind: 'fail-until-rerun'; log: string };

/** The CI of a fake code host: what each commit's pipeline says, as a spec scripts it. The latest script for a sha wins. */
export class FakeCi {
  private readonly scripts = new Map<string, Script>();
  private readonly branchScripts = new Map<string, Script>();
  private readonly scriptedChecks = new Map<string, PipelineCheck[]>();
  private until: { log: string; present: (sha: string) => boolean } | undefined;
  private runs: ((sha: string) => boolean) | undefined;
  private read: string | undefined;
  private readBranch: string | undefined;
  private readCount = 0;
  private noted = '';
  private scripted = false;
  private attempt = 1;

  /** Whether the host reports CI for the project: true once the spec scripted any CI. */
  get isEnabled(): boolean {
    return this.scripted;
  }

  pass(sha: string): void {
    this.scripted = true;
    this.scripts.set(sha, { kind: 'pass' });
  }

  /** The `test` job of the commit fails with `jobLog` as its log. */
  fail(sha: string, jobLog: string): void {
    this.scripted = true;
    this.scripts.set(sha, { kind: 'fail', log: jobLog });
  }

  /** The `test` job of every commit of the branch fails with `jobLog` as its log, whatever the commit, until a sha is scripted. */
  failBranch(branch: string, jobLog: string): void {
    this.scripted = true;
    this.branchScripts.set(branch, { kind: 'fail', log: jobLog });
  }

  /** The `test` job of the commit fails with `jobLog` until the host is asked to run its failed jobs again, then passes. */
  failsUntilRerun(sha: string, jobLog: string): void {
    this.scripted = true;
    this.scripts.set(sha, { kind: 'fail-until-rerun', log: jobLog });
  }

  /** The checks the snapshot of the commit lists; a commit with none scripted lists none. */
  scriptChecks(sha: string, checks: PipelineCheck[]): void {
    this.scriptedChecks.set(sha, checks);
  }

  /** The host was asked to run the failed jobs of a run again: from now on a `failsUntilRerun` commit passes. Returns the attempt it started. */
  rerunRequested(): number {
    this.attempt += 1;
    return this.attempt;
  }

  /** A commit with no script of its own fails with `jobLog` until `present` says it has what the log asks for, and passes after. */
  failUntil(jobLog: string, present: (sha: string) => boolean): void {
    this.scripted = true;
    this.until = { log: jobLog, present };
  }

  /** A commit with no script of its own gets no run, and so no pipeline, unless `present` says it holds what a run needs; then it passes. */
  runsWhen(present: (sha: string) => boolean): void {
    this.scripted = true;
    this.runs = present;
  }

  /** No run starts for the commit, until the host is nudged when `startsOnNudge` is set; then the commit passes. */
  silent(sha: string, startsOnNudge = false): void {
    this.scripted = true;
    this.scripts.set(sha, { kind: 'silent', startsOnNudge });
  }

  /** The host was asked to start the pipeline of the commit. */
  nudge(sha: string | undefined): void {
    const script = sha ? this.scripts.get(sha) : undefined;
    if (sha && script?.kind === 'silent' && script.startsOnNudge) this.pass(sha);
  }

  /** The host accepted a run for the commit and never starts a job. */
  queued(sha: string): void {
    this.scripted = true;
    this.scripts.set(sha, { kind: 'queued' });
  }

  /** The run of the commit ends with its `test` job timed out, again after every rerun. */
  timedOut(sha: string): void {
    this.scripted = true;
    this.scripts.set(sha, { kind: 'timed-out' });
  }

  /** What the host says about the failed run, as its notes. */
  note(text: string): void {
    this.noted = text;
  }

  get notes(): string {
    return this.noted;
  }

  /** How many times a pipeline was read. */
  get reads(): number {
    return this.readCount;
  }

  /** True when the pipeline of the commit is scripted to pass. */
  passed(sha: string | undefined, branch?: string): boolean {
    return this.outcome(sha, branch)?.kind === 'pass';
  }

  /** What the commit's pipeline is scripted to do: its own script, else the script of its branch, else the `failUntil` rule, else the `runsWhen` rule. */
  private outcome(sha: string | undefined, branch?: string): Script | undefined {
    const scripted = (sha ? this.scripts.get(sha) : undefined) ?? (branch ? this.branchScripts.get(branch) : undefined);
    if (scripted?.kind === 'fail-until-rerun') {
      return this.attempt > 1 ? { kind: 'pass' } : { kind: 'fail', log: scripted.log };
    }
    if (scripted || !sha) {
      return scripted;
    }
    if (this.until) {
      return this.until.present(sha) ? { kind: 'pass' } : { kind: 'fail', log: this.until.log };
    }
    return this.runs?.(sha) ? { kind: 'pass' } : undefined;
  }

  snapshot(sha: string | undefined, branch?: string): PipelineSnapshot | null {
    this.read = sha;
    this.readBranch = branch;
    this.readCount += 1;
    const script = this.outcome(sha, branch);
    if (!script || script.kind === 'silent') {
      return null;
    }
    const checks = this.scriptedChecks.get(sha ?? '') ?? [];
    if (script.kind === 'queued') {
      const run = { id: 9, status: 'running', url: URL, jobs: [], total: 0, queued: true, attempt: this.attempt };
      return { id: 9, status: 'running', url: URL, jobs: [], runs: [run], checks };
    }
    const status = script.kind === 'pass' ? 'success' : script.kind === 'timed-out' ? 'timed_out' : 'failed';
    const jobs: PipelineJob[] = [{ id: 1, name: 'test', stage: 'test', status, allowFailure: false }];
    if (script.kind === 'timed-out') {
      const run = { id: 9, status: 'failed', url: URL, jobs, attempt: this.attempt };
      return { id: 9, status: 'failed', url: URL, jobs, runs: [run], checks };
    }
    return {
      id: 9,
      status,
      url: URL,
      jobs,
      runs: [{ id: 9, status, url: URL, jobs, attempt: this.attempt }],
      checks,
    };
  }

  /** The log of the failed job of the commit read last, or an empty text. */
  trace(): string {
    const script = this.outcome(this.read, this.readBranch);
    return script?.kind === 'fail' ? script.log : '';
  }
}
