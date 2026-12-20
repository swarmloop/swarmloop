import type { Clock } from '../../../core/clock';
import { FetchFailed, SwarmloopError } from '../../../core/errors/swarmloop-error';
import { gitlabRules } from './rules';
import { remoteProject } from '../remote-project';
import { gitlabAuthor } from './author';
import { gitlabRepositories } from './repositories';
import { GitlabCi } from './ci';
import type { GitlabMergeRequest } from './merge-request';
import type { CodeHostEnv } from '../abstract-code-host';
import type { PipelineRef, PipelineDiagnosis, SelectedHost } from '../code-host';

export class GitlabCodeHost extends GitlabCi {
  readonly name = gitlabRules.name;
  readonly label = gitlabRules.label;

  pushRejection(lines: string[]): string | undefined {
    return gitlabRules.pushRejection(lines);
  }

  /** `bearer` is true for the OAuth token of a connected person: GitLab takes it as a Bearer header, not as `PRIVATE-TOKEN`. */
  constructor(
    env: CodeHostEnv,
    clock: Clock,
    private readonly bearer = false,
  ) {
    super(env, clock, 'gitlab merge request failed', 'GITLAB_TOKEN was rejected');
  }

  matchesOrigin(origin: string): boolean {
    return this.remoteOnBase(origin, this.env.GITLAB_BASE_URL) !== null;
  }

  pushUrl(origin: string): string | null {
    const token = this.env.GITLAB_TOKEN;
    if (!token.trim()) {
      return null;
    }
    try {
      const host = new URL(this.env.GITLAB_BASE_URL).hostname.toLowerCase();
      const remote = remoteProject(origin);
      if (remote.host.toLowerCase() !== host) {
        return null;
      }
      return `https://oauth2:${token}@${host}/${remote.project}.git`;
    } catch {
      return null;
    }
  }

  cloneUrl(project: string): string {
    return `${this.env.GITLAB_BASE_URL.replace(/\/$/, '')}/${project}.git`;
  }

  selected(): SelectedHost {
    return {
      name: this.name,
      baseUrl: this.env.GITLAB_BASE_URL,
      token: this.env.GITLAB_TOKEN,
      baseKey: 'GITLAB_BASE_URL',
      tokenKey: 'GITLAB_TOKEN',
    };
  }

  async diagnoseMissingPipeline(ref: PipelineRef): Promise<PipelineDiagnosis> {
    try {
      const { root, headers } = this.credentials();
      const url = `${root}/api/v4/projects/${encodeURIComponent(ref.project)}/merge_requests`;
      const list = await this.readJson(
        `${url}?state=all&source_branch=${encodeURIComponent(ref.ref)}&with_merge_status_recheck=true&per_page=100`,
        headers,
      );
      if (!Array.isArray(list)) throw new SwarmloopError('gitlab pipeline diagnosis failed');
      const found = (list as GitlabMergeRequest[]).find(
        (mr) => mr.source_branch === ref.ref && (!ref.sha || mr.sha === ref.sha),
      );
      if (!found?.iid) return { reason: null };
      const mr = (await this.readJson(`${url}/${found.iid}`, headers)) as GitlabMergeRequest;
      if (mr.source_branch !== ref.ref || (ref.sha && mr.sha !== ref.sha)) return { reason: null };
      const link = mr.web_url ?? `MR !${found.iid}`;
      if (mr.state === 'closed' || mr.state === 'merged') return { reason: `${link} is ${mr.state}.`, code: 'closed' };
      if (ref.sha && mr.state === 'opened' && (mr.has_conflicts === true || mr.detailed_merge_status === 'conflict')) {
        return {
          reason: `${link} has merge conflicts with its target branch.`,
          code: 'merge-conflict',
        };
      }
      return { reason: null };
    } catch (error) {
      this.rethrow(error);
    }
  }

  async readJobTrace(project: string, jobId: number): Promise<{ trace: string }> {
    try {
      const { root: base, headers } = this.credentials();
      const url = `${base}/api/v4/projects/${encodeURIComponent(project)}/jobs/${jobId}/trace`;
      const trace = await this.readText(url, { ...headers, Accept: 'text/plain' }, 'gitlab pipeline failed');
      return { trace };
    } catch (error) {
      this.rethrow(error);
    }
  }

  async readAuthor(login: string): Promise<{ name: string | null; email: string | null }> {
    try {
      const { root, headers } = this.credentials();
      const host = new URL(root).hostname.toLowerCase();
      const read = (url: string): Promise<unknown> => this.readJson(url, headers);
      const own = (url: string): Promise<unknown> =>
        read(url).catch((error: unknown) => {
          if (error instanceof FetchFailed) return null;
          throw error;
        });
      const author = await gitlabAuthor(read, own, root, login, host);
      return author;
    } catch (error) {
      this.rethrow(error);
    }
  }

  protected credentialKeys(): readonly (keyof CodeHostEnv)[] {
    return ['GITLAB_BASE_URL', 'GITLAB_TOKEN'];
  }

  protected endpoint(env: CodeHostEnv): { root: string; headers: Record<string, string> } {
    return {
      root: env.GITLAB_BASE_URL.replace(/\/$/, ''),
      headers: {
        ...(this.bearer ? { Authorization: `Bearer ${env.GITLAB_TOKEN}` } : { 'PRIVATE-TOKEN': env.GITLAB_TOKEN }),
        Accept: 'application/json',
      },
    };
  }

  protected readonly repositories = gitlabRepositories;

  protected userUrl(root: string): string {
    return `${root}/api/v4/user`;
  }

  private async readText(url: string, headers: Record<string, string>, failure: string): Promise<string> {
    const response = await this.hostRequest(url, headers);
    this.assertStatus(response, failure);
    return response.body.toString('utf8');
  }
}
