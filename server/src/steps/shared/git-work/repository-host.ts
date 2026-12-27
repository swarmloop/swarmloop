import { Injectable, Logger } from '@nestjs/common';
import type { RepositoryMainView } from '../../../contract/views/repository-main';
import type { RunEntity } from '../../../history/runs/run.entity';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import type {
  CodeHost,
  MergeGate,
  MergeRequestRecord,
  PipelineSnapshot,
} from '../../../integrations/code-host/code-host';
import { CodeHostRegistry } from '../../../integrations/code-host/code-host.registry';
import { MainReruns, type OutageReading } from '../ci-outage/main-reruns';
import { ciCause } from '../ci-outage/outage-cause';
import { ciState, projectHasCi, readCi } from '../publishing/ci-reading';
import { mergeHow } from '../publishing/merge-method';
import { RepositoryOrigins } from './repository-origins';
import { RunNames } from '../reports/run-names';
import type { LearnedRules } from '../../../git/naming/learned-rules';

type MergeRequestRef = Pick<MergeRequestRecord, 'project' | 'iid'>;
type HostRun = { codeHost: string; startedBy: string | null };
type MergeRun = HostRun & Pick<RunEntity, 'id' | 'key' | 'parentRunId' | 'taskId' | 'title'>;

/** A failed job of a main: its name, its log and where the whole run is on the host. */
interface FailedJob {
  name: string;
  trace: string;
  url: string;
}

type GateReading = MergeGate & { failing: string[]; pending: string[] };

function namesOf(snapshot: PipelineSnapshot | null, statuses: string[]): string[] {
  return (snapshot?.checks ?? [])
    .filter((check) => check.counts && statuses.includes(check.status))
    .map((check) => check.name);
}

/** What the backlog layer reads from and does on a code host, by repository name or by merge request. */
@Injectable()
export class RepositoryHost {
  constructor(
    private readonly origins: RepositoryOrigins,
    private readonly hosts: CodeHostRegistry,
    private readonly names: RunNames,
    private readonly reruns: MainReruns,
  ) {}

  private readonly logger = new Logger(RepositoryHost.name);
  /** The state of each repository's main as last logged. */
  private readonly logged = new Map<string, string>();
  /** The last main reading of each repository, with its head. */
  private readonly kept = new Map<string, RepositoryMainView>();

  private async hostOf(repo: string, person: string | null) {
    const { origin, project } = await this.origins.of(repo);
    const scoped = await this.hosts.forRun(person);
    const name = scoped.forOrigin(origin);
    if (name === null) throw new SwarmloopError(`${repo} is not on a known code host`);
    return { host: scoped.byName(name), project };
  }

  private logState(repo: string, state: string): void {
    if (this.logged.get(repo) === state) return;
    this.logged.set(repo, state);
    this.logger.log(`main of ${repo} reads ${state}`);
  }

  /**
   * The state of a repository's default branch. The head is read every time. A reading is kept for a head
   * only when it is green or the repository has no CI; a pending or red main reads the CI again on every
   * call, so once per backlog pass, because a re-run on the same commit can change it.
   */
  async main(repo: string, person: string | null): Promise<RepositoryMainView> {
    const { host, project } = await this.hostOf(repo, person);
    const { branch, sha } = await host.readDefaultHead(project);
    const kept = this.kept.get(repo);
    if (kept && kept.head === sha && (kept.state === 'green' || kept.state === 'none')) {
      this.logState(repo, kept.state);
      return { ...kept, branch };
    }
    const read = await ciState(host, { project, ref: branch, sha });
    const { snapshot } = read;
    const outage = await this.outageOf(host, { repository: repo, project, head: sha }, read);
    const state = outage?.state ?? read.state;
    this.logState(repo, state);
    const durations = (snapshot?.checks ?? []).map((check) => check.durationMs);
    const view: RepositoryMainView = {
      repository: repo,
      branch,
      state,
      ...(outage ? { note: outage.note } : {}),
      head: sha,
      failingJobs: namesOf(snapshot, ['failed', 'canceled']),
      durationMs: durations.length > 0 ? Math.max(...durations) : null,
      url: snapshot?.url ?? null,
    };
    this.kept.set(repo, view);
    return view;
  }

  /** The wait or the red of a main whose CI failed only because it did not run the project's own steps; null for any other reading. */
  private async outageOf(
    host: CodeHost,
    main: { repository: string; project: string; head: string },
    read: { state: RepositoryMainView['state']; snapshot: PipelineSnapshot | null },
  ): Promise<OutageReading | null> {
    const { state, snapshot } = read;
    if (state !== 'red' || snapshot === null || ciCause(snapshot.runs, snapshot.checks) === 'failed') return null;
    return this.reruns.read(host, { ...main, snapshot });
  }

  /** The first failed job of a repository's default branch with its whole log, or null when no job of a workflow failed. */
  async failedMainJob(repo: string, person: string | null): Promise<FailedJob | null> {
    const { host, project } = await this.hostOf(repo, person);
    const { branch, sha } = await host.readDefaultHead(project);
    const { snapshot } = await host.readBranchPipeline({ project, ref: branch, sha });
    const failed = (snapshot?.checks ?? []).find(
      (check) => check.workflow && (check.status === 'failed' || check.status === 'canceled'),
    );
    if (!failed) return null;
    const { trace } = await host.readJobTrace(project, failed.id);
    return { name: failed.name, trace, url: failed.url || snapshot?.url || '' };
  }

  /** The whole log of one job of a repository's project, a green one included. */
  async readJobLog(repo: string, person: string | null, project: string, jobId: number): Promise<string> {
    const { host } = await this.hostOf(repo, person);
    return (await host.readJobTrace(project, jobId)).trace;
  }

  /** A merge request's gate, with the names of its failing and pending checks on the head. */
  async gate(run: HostRun, request: MergeRequestRef, branch: string): Promise<GateReading> {
    const host = await this.hosts.hostFor(run);
    const gate = await host.readMergeGate(request.project, request.iid);
    const { snapshot } = (await projectHasCi(host, request.project))
      ? await readCi(host, { project: request.project, ref: branch, sha: gate.head })
      : { snapshot: null };
    return {
      ...gate,
      failing: namesOf(snapshot, ['failed', 'canceled']),
      pending: namesOf(snapshot, ['running', 'manual']),
    };
  }

  /** The head of a request as the host reports it now, also for a merged one; '' when the host gives none. */
  async requestHead(run: HostRun, request: MergeRequestRef): Promise<string> {
    const host = await this.hosts.hostFor(run);
    return (await host.readMergeGate(request.project, request.iid)).head;
  }

  /** Merges a request of a task, guarded by its head commit, with the method the repository allows; the commit it made. */
  async merge(
    run: MergeRun,
    repo: string,
    taskTitle: string,
    request: MergeRequestRef,
    head: string,
    learned?: LearnedRules[],
  ): Promise<string> {
    const host = await this.hosts.hostFor(run);
    const how = await mergeHow(host, request.project, await this.names.taskTitle(run, repo, taskTitle, learned));
    return (await host.mergeMergeRequest(request.project, request.iid, head, how)).sha;
  }

  /** Deletes a branch of a project on the host a run talks to. */
  async deleteBranch(run: HostRun, project: string, branch: string): Promise<void> {
    await (await this.hosts.hostFor(run)).deleteBranch(project, branch);
  }
}
