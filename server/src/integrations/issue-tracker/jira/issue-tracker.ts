import { basename } from 'path';
import type { StoredCredentials } from '../../stored-credentials';
import type { AppConfig } from '../../../config/env/env';
import type { Clock } from '../../../core/clock';
import { request } from '../../http';
import { haltSignal } from '../../../core/runtime/halt-scope';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { FetchFailed, isHostOutage, IssueNotFound, SwarmloopError } from '../../../core/errors/swarmloop-error';
import { atlassianSite } from '../../atlassian-site';
import type { LinkedPagesService } from '../../linked-pages/linked-pages';
import { encodedBody, headersFor } from '../../linked-pages/linked-pages';
import { AbstractIssueTracker } from '../abstract-issue-tracker';
import type { IssueBundle } from '../issue-bundle';
import { adfToMarkdown, collectUrls } from './adf';
import { jiraConnection } from './connection';
import type { JiraSite } from './ticket-keys';
import { jiraConfigured, JiraTicketKeys } from './ticket-keys';
import type { JiraComment, JiraIssue } from './links';
import { JiraLinks, textValue, toNote } from './links';
import { jiraRules } from './rules';

interface JiraField {
  id: string;
  name: string;
}

export class JiraIssueTracker extends AbstractIssueTracker {
  readonly label = jiraRules.label;
  readonly connection = jiraConnection;
  private readonly keys: JiraTicketKeys;
  private readonly linkFollower: JiraLinks;

  constructor(
    private readonly config: AppConfig,
    private readonly linkedPages: LinkedPagesService,
    private readonly clock: Clock,
    private readonly personal?: StoredCredentials,
  ) {
    super();
    this.keys = new JiraTicketKeys(config, clock, (login) => this.resolve(login));
    this.linkFollower = new JiraLinks(
      (base, headers, key) => this.issue(base, headers, key),
      (base, headers, key, urls) => this.comments(base, headers, key, urls),
      linkedPages,
      clock,
    );
  }

  ticketKeys(text: string, login?: string | null): Promise<string[]> {
    return this.keys.find(text, login);
  }

  protected async loadIssue(key: string, runDir: string, login?: string | null): Promise<IssueBundle> {
    const { base, headers } = await this.credentials(login);
    const fields = await this.fieldList(base, headers);
    const acceptanceId = fields.find((field) => /acceptance criteria/i.test(field.name))?.id ?? null;
    const issue = await this.issue(base, headers, key);
    const urls = new Set<string>();
    collectUrls(issue.fields.description, urls);
    const epic = await this.epic(base, headers, issue, urls);
    const comments = await this.comments(base, headers, key, urls);
    const attachments = await this.attachments(issue, headers, base);
    const acceptance = acceptanceId ? textValue(issue.fields[acceptanceId]) : '';
    const bundle: IssueBundle = {
      key: issue.key,
      summary: issue.fields.summary ?? '',
      descriptionMarkdown: adfToMarkdown(issue.fields.description),
      acceptanceCriteria: acceptance,
      epic,
      comments: comments.map(toNote),
      attachments,
      links: [],
      pages: [],
    };
    await this.linkFollower.links(bundle, urls, issue, base, headers, basename(runDir), acceptanceId, login);
    return bundle;
  }

  secrets(): string[] {
    return [this.config.env.JIRA_API_TOKEN].filter(Boolean);
  }

  /** The login's own Jira connection, else the server's env; null when neither exists. */
  private async resolve(login?: string | null): Promise<JiraSite | null> {
    const own = login ? await this.personal?.fields(jiraConnection.id, login) : null;
    if (own) {
      return { owner: login ?? 'env', ...atlassianSite(own) };
    }
    const env = this.config.env;
    return jiraConfigured(env) ? { owner: 'env', ...atlassianSite(env) } : null;
  }

  private async credentials(login?: string | null): Promise<JiraSite> {
    const found = await this.resolve(login);
    if (!found) {
      throw new SwarmloopError(
        'this run id is a Jira key, but JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN are not set. Connect Jira at /connections#jira',
        { code: ERROR_CODES.INPUT_MISSING, category: 'user' },
      );
    }
    return found;
  }

  private async fieldList(base: string, headers: Record<string, string>): Promise<JiraField[]> {
    const response = await request(this.clock, `${base}/rest/api/3/field`, headers);
    if (response.status < 200 || response.status >= 300) {
      return [];
    }
    return JSON.parse(response.body.toString('utf8')) as JiraField[];
  }

  private async issue(base: string, headers: Record<string, string>, key: string): Promise<JiraIssue> {
    const url = `${base}/rest/api/3/issue/${encodeURIComponent(key)}?fields=*all`;
    let response: Awaited<ReturnType<typeof request>>;
    try {
      response = await request(this.clock, url, headers);
    } catch (error) {
      // A halt is not a missing issue: it is thrown as it is, so the links that follow it are not skipped.
      haltSignal()?.throwIfAborted();
      throw isHostOutage(error) ? error : notFoundOr(key, null);
    }
    if (response.status < 200 || response.status >= 300) {
      throw notFoundOr(key, response.status);
    }
    return JSON.parse(response.body.toString('utf8')) as JiraIssue;
  }

  private async epic(
    base: string,
    headers: Record<string, string>,
    issue: JiraIssue,
    urls: Set<string>,
  ): Promise<IssueBundle['epic']> {
    let parentKey = issue.fields.parent?.key;
    const seen = new Set<string>([issue.key]);
    let epic: JiraIssue | null = null;
    while (parentKey && !seen.has(parentKey) && seen.size < 6) {
      seen.add(parentKey);
      const parent = await this.issue(base, headers, parentKey);
      if (parent.fields.issuetype?.name?.toLowerCase() === 'epic') {
        epic = parent;
        collectUrls(parent.fields.description, urls);
        break;
      }
      collectUrls(parent.fields.description, urls);
      parentKey = parent.fields.parent?.key;
      epic = parent;
    }
    if (!epic) {
      return null;
    }
    const epicComments = await this.comments(base, headers, epic.key, urls);
    return {
      key: epic.key,
      summary: epic.fields.summary ?? '',
      descriptionMarkdown: adfToMarkdown(epic.fields.description),
      comments: epicComments.map(toNote),
    };
  }

  private async comments(
    base: string,
    headers: Record<string, string>,
    key: string,
    urls: Set<string>,
  ): Promise<JiraComment[]> {
    const all: JiraComment[] = [];
    let startAt = 0;
    for (;;) {
      const url = `${base}/rest/api/3/issue/${encodeURIComponent(key)}/comment?startAt=${startAt}&maxResults=100`;
      const response = await request(this.clock, url, headers);
      if (response.status < 200 || response.status >= 300) {
        throw new FetchFailed(`issue fetch failed for ${key}: HTTP ${response.status}`, response.status);
      }
      const page = JSON.parse(response.body.toString('utf8')) as { comments?: JiraComment[]; total?: number };
      const batch = page.comments ?? [];
      for (const comment of batch) {
        collectUrls(comment.body, urls);
      }
      all.push(...batch);
      startAt += batch.length;
      if (batch.length === 0 || startAt >= (page.total ?? startAt)) {
        break;
      }
    }
    return all;
  }

  private async attachments(
    issue: JiraIssue,
    headers: Record<string, string>,
    base: string,
  ): Promise<IssueBundle['attachments']> {
    const saved: IssueBundle['attachments'] = [];
    for (const attachment of issue.fields.attachment ?? []) {
      if (!attachment.content || !attachment.filename) {
        continue;
      }
      const response = await request(this.clock, attachment.content, headersFor(attachment.content, base, headers));
      const encoded = encodedBody(response.contentType, response.body);
      saved.push({
        filename: attachment.filename,
        path: '',
        url: attachment.content,
        body: encoded.body,
        encoding: encoded.encoding,
      });
    }
    return saved;
  }
}

function notFoundOr(key: string, status: number | null): FetchFailed {
  const message = `issue fetch failed for ${key}: HTTP ${status ?? 'failed'}`;
  return status === 404 ? new IssueNotFound(message, status) : new FetchFailed(message, status);
}
