import type { RemoteRepository, RepositoryOwner } from '../../contract/api';

/** How a request may merge: its commits squashed into one, rebased onto the target, or joined by a merge commit. */
export type MergeMethod = 'squash' | 'rebase' | 'merge';

/** The method a merge uses and the title of the commit it makes, when the method makes one. */
export interface MergeHow {
  method: MergeMethod;
  title?: string;
}

export interface MergeRequestQuery {
  project: string;
  source: string;
}

export interface MergeRequestDraft extends MergeRequestQuery {
  target: string;
  title: string;
  summary: string;
  /** Open the request as a draft. A host that refuses drafts gets a normal request. */
  draft: boolean;
}

export interface MergeRequestRecord {
  project: string;
  iid: number;
  url: string;
  summary: string;
  draft: boolean;
}

/** A merge request as the host reports it now. `sha` is the merge or squash commit of a merged one. */
export interface MergeRequestView {
  state: 'open' | 'merged' | 'closed';
  sha: string | null;
  conflicts: boolean;
  draft: boolean;
}

/** What decides whether a merge request may merge now. `head` is the commit a guarded merge names; '' when the host gives none. */
export interface MergeGate {
  state: 'open' | 'merged' | 'closed';
  sha: string | null;
  draft: boolean;
  head: string;
  mergeability: 'clean' | 'unknown' | 'behind' | 'conflicting' | 'blocked';
  /** What blocks the merge, when `mergeability` is `blocked`. */
  blockedBy: string | null;
}

/** How a merge request stands now, with who ended it and when. `by` is null when the host does not say. */
export type MergeRequestState =
  | { state: 'open' }
  | { state: 'merged'; sha: string | null; by: string | null; at: string }
  | { state: 'closed'; by: string | null; at: string };

/** What a host says about its repositories: its urls and payloads, and who the token is in a Basic header. */
export interface RepositoryApi {
  /** The user name of the token in a Basic header, the same one `pushUrl` uses. */
  gitUser: string;
  /** The permission a token needs to list, create and clone, named in a refusal. */
  needs: string;
  listUrl(root: string, page: number, perPage: number): string;
  /** The repository of one row, or null when the token cannot push to it. */
  repositoryOf(row: unknown): RemoteRepository | null;
  readOwners(root: string, read: (url: string) => Promise<unknown>): Promise<RepositoryOwner[]>;
  createRequest(root: string, draft: CreateRepositoryDraft): { url: string; payload: string };
}

/** What a host says about the state of one request. */
export interface RequestStateApi {
  /** The state from the request's own payload; `now` stands in for a time the host leaves out. */
  stateOf(body: unknown, now: string): MergeRequestState;
  /** The page that names who closed a request, for a host whose request payload does not. */
  closerUrl?(requestUrl: string): string;
}

export interface PipelineRef {
  project: string;
  ref: string;
  sha?: string;
}

export interface PipelineJob {
  id: number;
  name: string;
  stage: string;
  status: string;
  allowFailure: boolean;
  /**
   * True when a failed job failed before any of the project's own steps ran, because the host or the network could not be reached;
   * false when it failed in a step of the project. Absent when the host does not say, which reads as a project failure.
   */
  failedBeforeSteps?: boolean;
}

export interface CheckAnnotation {
  path: string;
  line: number;
  level: string;
  title: string;
  message: string;
}

/** One check of a commit: a workflow job, a check run of an app, or a commit status. */
export interface PipelineCheck {
  id: number;
  name: string;
  app: string;
  status: 'success' | 'failed' | 'canceled' | 'running' | 'manual' | 'skipped';
  durationMs: number;
  url: string;
  summary: string;
  annotations: CheckAnnotation[];
  /** True for a job of a workflow run or pipeline. */
  workflow: boolean;
  /**
   * Whether the check makes the branch's state. A job of a counted run and an outside CI app's check of the branch do.
   * A check of a tag, a schedule, a dynamic event or code scanning does not: it is only shown.
   * Count a check on its own when `counts && !workflow`; list it as failing or pending when `counts`.
   */
  counts: boolean;
  /** The name the job has in the run's list of jobs, which a return and a flaky pass name it by. An adapter fills it when that differs from `name`. */
  jobName?: string;
  /** The id of the job that `readJobTrace` takes. An adapter fills it when the host gives it. */
  jobId?: number;
  /** The time the job waited for a runner. An adapter fills it when the host gives it. */
  queuedMs?: number;
  /** When the job started, as an ISO time. An adapter fills it when the host gives it. */
  startedAt?: string;
  /** When the job ended, as an ISO time. An adapter fills it when the host gives it. */
  endedAt?: string;
  /** The job's steps, where the host lists them. `setUp` marks a set-up step. An adapter fills it when the host gives it. */
  steps?: { name: string; ms: number; setUp: boolean; result: string }[];
}

/** One CI run of a host: a workflow run or a pipeline. */
export interface PipelineRun {
  id: number;
  status: string;
  url: string;
  jobs: PipelineJob[];
  /** How many jobs the host lists for the run, when it was read. */
  total?: number;
  /** The host has accepted the run but not started it. */
  queued?: boolean;
  /** The attempt of the run the host shows. A re-run of the same run shows a later one. Absent when the host does not say. */
  attempt?: number;
}

/** Every check on the head commit. `id`, `status`, `url` and `jobs` are the aggregate of `runs` and the app `checks`. */
export interface PipelineSnapshot {
  id: number;
  status: string;
  url: string;
  jobs: PipelineJob[];
  runs: PipelineRun[];
  checks: PipelineCheck[];
}

export interface PipelineDiagnosis {
  reason: string | null;
  code?: 'merge-conflict' | 'closed';
}

export interface CreateRepositoryDraft {
  owner: RepositoryOwner;
  name: string;
  isPublic: boolean;
}

export interface SelectedHost {
  name: string;
  baseUrl: string;
  token: string;
  baseKey: string;
  tokenKey: string;
}

export interface CodeHost {
  readonly name: string;
  /** The display name of the host. */
  readonly label: string;
  /** The line of a git error that explains a refused push, when there is one. */
  pushRejection(lines: string[]): string | undefined;
  matchesOrigin(origin: string): boolean;
  pushUrl(origin: string): string | null;
  selected(): SelectedHost;
  /** The secrets this host holds: its token. */
  secrets(): string[];
  findMergeRequest(query: MergeRequestQuery): Promise<{ record: MergeRequestRecord | null }>;
  /**
   * `draftsUnavailable` is true when the host refused a draft and the request was opened as a normal one.
   * A refusal for a branch with no commit ahead of its target is a `NothingToMerge`; any other refusal is a
   * `FetchFailed` with the host's own message. A refusal of the title by a rule of the repository is a
   * `GitRuleRefused` with the host's message and the title.
   */
  openMergeRequest(draft: MergeRequestDraft): Promise<{ record: MergeRequestRecord; draftsUnavailable: boolean }>;
  /** Turns a request into a draft or marks it ready for review. A request already in that state stays as it is. */
  setDraft(project: string, iid: number, draft: boolean): Promise<void>;
  updateMergeRequest(project: string, iid: number, summary: string): Promise<void>;
  readMergeRequest(project: string, iid: number): Promise<MergeRequestView>;
  /** Whether the request is open, merged (by anyone, on the host or elsewhere) or closed without a merge. */
  mergeRequestState(project: string, iid: number): Promise<MergeRequestState>;
  /** The request's state, draft flag, head commit and mergeability, as the host reports them now. */
  readMergeGate(project: string, iid: number): Promise<MergeGate>;
  /** The default branch of a project and its tip commit. */
  readDefaultHead(project: string): Promise<{ branch: string; sha: string }>;
  /** The commit the branch `ref.ref` of `ref.project` has on the host now. */
  readBranchHead(ref: PipelineRef): Promise<{ sha: string }>;
  /** The merge methods the repository allows, in the order squash, rebase, merge. */
  readMergeMethods(project: string): Promise<{ methods: MergeMethod[] }>;
  /** The name and the no-reply address of an account. A value is null when the host gives none; an account's own or primary email is never an answer. */
  readAuthor(login: string): Promise<{ name: string | null; email: string | null }>;
  /**
   * Merges the request into the target branch it already has: by squash when `how` is absent, else by `how.method`
   * with `how.title` as the title of the commit made. `head` is the merge guard: the host refuses the
   * merge when the request's head is another commit. A refusal for a conflict is a `MergeConflict`; any other refusal is a `FetchFailed` with the host's message.
   */
  mergeMergeRequest(project: string, iid: number, head?: string, how?: MergeHow): Promise<{ sha: string }>;
  /** Closes an open request. One that is already merged or closed stays as it is. */
  closeMergeRequest(project: string, iid: number): Promise<void>;
  /** Deletes a branch on origin. A branch that is already gone is not an error. */
  deleteBranch(project: string, branch: string): Promise<void>;
  /**
   * Whether the project has CI, by its host's own API. A host that cannot answer (no access, an outage) rejects with its
   * outage wait that names the project and the access the token lacks, never a guess.
   */
  ciEnabled(project: string): Promise<boolean>;
  /**
   * The pipeline of a branch, or of one commit of it. A host that refuses to show the project's CI (HTTP 403 that no
   * rate limit gave, or 404) rejects with the CI-access wait.
   */
  readBranchPipeline(ref: PipelineRef, jobs?: boolean): Promise<{ snapshot: PipelineSnapshot | null }>;
  /**
   * Whether the branch has a pipeline, a check or a status on any of its commits. It answers for a branch whose tip has
   * none yet: it tells a branch whose CI has not started from one where CI never runs. A host that refuses to show the
   * project's CI rejects with the CI-access wait.
   */
  readBranchHasPipeline(ref: PipelineRef): Promise<{ found: boolean }>;
  diagnoseMissingPipeline(ref: PipelineRef): Promise<PipelineDiagnosis>;
  /**
   * Nudges the host to start the CI of a request's head that never started, and puts `reason` on the request's
   * timeline as a comment. Nothing is sent when the host has no open request for the ref.
   */
  startPipeline(ref: PipelineRef, reason: string): Promise<void>;
  /** One page of the repositories the token can push to. `more` is true when a next page may exist. */
  listRepositories(page: number): Promise<{ repositories: RemoteRepository[]; more: boolean }>;
  /** The accounts, organizations and groups the token may create a repository in. */
  listOwners(): Promise<{ owners: RepositoryOwner[] }>;
  /** Creates a repository with an initial commit, so it has a default branch. A refusal is a `FetchFailed` with the host's message and the permission needed. */
  createRepository(draft: CreateRepositoryDraft): Promise<{ repository: RemoteRepository }>;
  /** The HTTPS url to clone a project from. It holds no token. */
  cloneUrl(project: string): string;
  /** The env that lets one git command authenticate with the token, so the token stays out of argv and out of `.git/config`. */
  cloneEnv(): NodeJS.ProcessEnv;
  /** A read-only call that proves the token works. */
  readCurrentUser(): Promise<void>;
  readJobTrace(project: string, jobId: number): Promise<{ trace: string }>;
  cancelPipeline(project: string, id: number): Promise<void>;
  /** Re-runs the failed and never-started jobs of a run on the same commit. Returns the attempt the request started. */
  rerunFailedJobs(project: string, id: number): Promise<{ attempt: number }>;
  /** The text the host gives for a run that did not run: check annotations or the pipeline's failure reason. */
  readRunNotes(project: string, id: number): Promise<{ notes: string }>;
}
