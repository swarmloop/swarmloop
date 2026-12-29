import { api, runLogPage, type LogPaging } from '../api';
import type {
  AddProjectBody,
  CreateRepositoryBody,
  ConnectionsView,
  CreateRunBody,
  DocumentView,
  FlowView,
  LogPage,
  MeView,
  ProvidersView,
  ProjectsView,
  ProjectListView,
  RemoteListView,
  RemovedRunView,
  ReplayBody,
  SkipTaskBody,
  RunRef,
  SettingsBody,
  OverviewView,
  StepView,
  TicketKeysBody,
  TicketKeysView,
} from '@contract/api';
import type { ConversationView } from '@contract/backlog/plan-chat';
import type { RunBriefView } from '@contract/views/run-brief';
import type { CommandAccepted, CommandReceipt, CommandTaken, CommandView } from '@contract/commands/command';
import type { UploadView } from '@contract/documents/attachments';
import type { ConnectionCard, IntegrationCardsView, SignInView } from '@contract/people/connections';
import type { CreateTokenBody, CreatedTokenView, TokensView, UseTokenBody } from '@contract/people/people';
import type { ReadinessView } from '@contract/views/readiness';
import type { RunsPage, RunsQuery } from '@contract/views/run-list';
import type { SettingsView } from '@contract/views/settings';
import type { StatsRows, StatsRowsQuery } from '@contract/views/stats';
import type { AgentCallTextsView } from '@contract/steps/agent-call';
import type { RawLogPage } from '@contract/readable-log/raw-page';
import type { StepEventPage } from '@contract/steps/step-events';

/** What a run's command answers: its end with the run's receipt, or taken while it is still at work (its end comes live). */
type CommandAnswer<T> = (T & CommandReceipt) | CommandTaken;

const run = (key: string): string => `/runs/${encodeURIComponent(key)}`;
const step = (key: string, name: string): string => `${run(key)}/steps/${encodeURIComponent(name)}`;
const post = (body?: unknown): RequestInit => ({
  method: 'POST',
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export const getProviders = (): Promise<ProvidersView> => api('/auth/providers');
/** Signs in with a personal access token made on the host. Answers where the browser goes next. */
export const signInWithToken = (provider: string, token: string, next: string | null): Promise<{ url: string }> =>
  api(`/auth/${provider}/token`, post({ token, next: next ?? undefined }));
/** The signed-in person, with the host and the avatar of the host account. */
export const getSession = (): Promise<MeView> => api<MeView>('/auth/me');
/** The manifest of the GitHub App and the GitHub page it is posted to, for the account or an organization. */
export const getManifest = (org: string): Promise<{ action: string; manifest: Record<string, unknown> }> =>
  api(`/auth/github/manifest${org ? `?org=${encodeURIComponent(org)}` : ''}`);
/** The owner of the repositories this server works on, and the other owners, for the first-run form. */
export const getOwner = (): Promise<{ owner: string; others: string[] }> => api('/auth/github/owner');
/** The page where the app is installed on the repositories; asking sets the state cookie of the login. */
export const getInstallUrl = (): Promise<{ url: string }> => api('/auth/github/install');
export const saveApplication = (host: string, clientId: string, clientSecret: string): Promise<{ ok: true }> =>
  api(`/auth/${host}/application`, post({ clientId, clientSecret }));
export const getConnections = (): Promise<ConnectionsView> => api<ConnectionsView>('/connections');
/** The page where the person adds repositories to the GitHub installation. */
export const installMore = (host: string): Promise<{ url: string }> => api(`/connections/${host}/install`, post());
export const reconnectUrl = (host: string): string => `/auth/${host}/login`;
export const disconnect = (host: string): Promise<{ ok: true }> => api(`/connections/${host}`, { method: 'DELETE' });
const integration = (id: string): string => `/connections/integrations/${encodeURIComponent(id)}`;
const signIn = (id: string, session?: string): string =>
  `${integration(id)}/sign-in${session === undefined ? '' : `/${encodeURIComponent(session)}`}`;
/** Every integration of the Connections page, as the person sees it. */
export const getIntegrationCards = (): Promise<IntegrationCardsView> =>
  api<IntegrationCardsView>('/connections/integrations');
/** Tests the fields, stores them when the provider accepts them, and returns the card. */
export const saveIntegration = (id: string, fields: Record<string, string>): Promise<ConnectionCard> =>
  api<ConnectionCard>(integration(id), { method: 'PUT', body: JSON.stringify({ fields }) });
export const testIntegration = (id: string): Promise<ConnectionCard> =>
  api<ConnectionCard>(`${integration(id)}/test`, post());
export const disconnectIntegration = (id: string): Promise<unknown> => api(integration(id), { method: 'DELETE' });
export const startSignIn = (id: string): Promise<SignInView> => api<SignInView>(signIn(id), post());
export const sendSignInCode = (id: string, session: string, code: string): Promise<SignInView> =>
  api<SignInView>(`${signIn(id, session)}/code`, post({ code }));
export const getSignIn = (id: string, session: string): Promise<SignInView> => api<SignInView>(signIn(id, session));
/** The manifest form for a new GitHub App. The old app and its connections stay until GitHub returns the new one. */
export const replaceApp = (): Promise<{ action: string; manifest: Record<string, unknown> }> =>
  api('/connections/github/app', post());
/** The person's own settings with the server defaults, the connected runtimes and the env-only settings. */
export const getSettings = (): Promise<SettingsView> => api<SettingsView>('/settings');
export const saveSettings = (body: SettingsBody): Promise<SettingsView> =>
  api<SettingsView>('/settings', { method: 'PUT', body: JSON.stringify(body) });
/** An admin sets the days a finished run keeps its files; null keeps them for ever. */
export const saveRetention = (days: SettingsView['retention']['days']): Promise<SettingsView> =>
  api<SettingsView>('/settings/retention', { method: 'PUT', body: JSON.stringify({ days }) });
export const logout = (): Promise<unknown> => api('/auth/logout', post());
export const getReadiness = (): Promise<ReadinessView> => api<ReadinessView>('/readiness');
/** The rows of All runs of the Stats page for a query: the sort and order, all rows or the first ten, and a picked day or hour. */
export const getStatsRows = (query: StatsRowsQuery): Promise<StatsRows> => {
  const params = new URLSearchParams({
    range: query.range,
    tz: String(query.tz),
    sort: query.sort,
    order: query.order,
    all: String(query.all),
  });
  if (query.bucket !== undefined) {
    params.set('bucket', query.bucket);
  }
  if (query.unit !== undefined) {
    params.set('unit', query.unit);
  }
  return api<StatsRows>(`/stats/runs?${params.toString()}`);
};
/** One page of the run list for a query; `cursor` asks for the page after (or before) the one that gave it. A filter is sent only when set; `parent` asks for the subtask rows of that epic. */
export const listRuns = (query: RunsQuery): Promise<RunsPage> => {
  const params = new URLSearchParams({ part: query.part });
  if (query.q !== '') {
    params.set('q', query.q);
  }
  if (query.cursor !== undefined) {
    params.set('cursor', query.cursor);
  }
  if (query.backlog !== undefined) {
    params.set('backlog', query.backlog);
  }
  if (query.parent !== undefined) {
    params.set('parent', query.parent);
  }
  if (query.outcome !== undefined) {
    params.set('outcome', query.outcome);
  }
  if (query.ended !== undefined) {
    params.set('ended', `${query.ended.from ?? ''}..${query.ended.to ?? ''}`);
  }
  return api<RunsPage>(`/runs?${params}`);
};
/** The Overview. `tz` is `getTimezoneOffset()`. */
export const getOverview = (tz: number): Promise<OverviewView> => api<OverviewView>(`/overview?tz=${tz}`);
export const getFlow = (key: string): Promise<FlowView> => api<FlowView>(run(key));
/** The conversation of a run: its plan chat with the questions and answers. */
export const getConversation = (key: string): Promise<ConversationView> =>
  api<ConversationView>(`${run(key)}/conversation`);
/** The brief of a run with its plan, the plan's latest revision and, for an epic, the contract's decisions. */
export const getBrief = (key: string): Promise<RunBriefView> => api<RunBriefView>(`${run(key)}/brief`);
/** The latest stored document of one kind of a run; the server answers 404 when there is none. */
export const getDocument = (key: string, kind: string): Promise<DocumentView> =>
  api<DocumentView>(`${run(key)}/documents/${encodeURIComponent(kind)}`);
export const getStep = (key: string, name: string): Promise<StepView> => api<StepView>(step(key, name));
/** The events asked for in one page: the server's MAX_LIMIT. */
const EVENT_PAGE = 500;
/** The events of one step, or of every step of the run when `name` is null. */
export const getStepEvents = (key: string, name: string | null, after: number): Promise<StepEventPage> =>
  api<StepEventPage>(
    `${run(key)}/events?${name === null ? '' : `step=${encodeURIComponent(name)}&`}after=${after}&limit=${EVENT_PAGE}`,
  );
/**
 * The raw log of an attempt of a step from its stored events: the newest page, the page before `before`, or the events
 * after `after`. Without an attempt the newest one is read.
 */
export const getRunTranscript = (
  key: string,
  name: string,
  paging: { attempt?: string; before?: number; after?: number; limit?: number } = {},
): Promise<RawLogPage> => {
  const query = Object.entries(paging)
    .filter(([, value]) => value !== undefined)
    .map(([field, value]) => `${field}=${encodeURIComponent(String(value))}`)
    .join('&');
  return api<RawLogPage>(`${step(key, name)}/transcript${query ? `?${query}` : ''}`);
};
/** Every picture and attachment of a run, each with the route that serves it. */
/** The prompt and answer of one launch of a run, read when a person opens it; `id` is the id its step view lists. */
export const getCallTexts = (key: string, id: number): Promise<AgentCallTextsView> =>
  api<AgentCallTextsView>(`${run(key)}/calls/${id}/texts`);
export const listProjects = (): Promise<ProjectListView> => api<ProjectListView>('/checkouts/projects');
/** The repositories of the connected code hosts that the server's tokens can push to. */
export const listRemote = (): Promise<RemoteListView> => api<RemoteListView>('/checkouts/remote');
/** Refreshes the list from the code host now, for a repository the stored list does not have yet; the person's Refresh. */
export const refreshRemote = (): Promise<RemoteListView> => api<RemoteListView>('/checkouts/remote/refresh', post());
/** One command of no run, as its actor reads it. */
export const getCommand = (id: string): Promise<CommandView> => api<CommandView>(`/commands/${encodeURIComponent(id)}`);
/** One part of a log with where it starts and where the whole log ends; null when the server has none. */
export const getRunLogPage = (
  key: string,
  name: string,
  attempt?: string,
  paging?: LogPaging,
): Promise<LogPage | null> => runLogPage(key, name, attempt, paging);

/** A taken create carries the run's key too, so the new run opens by it either way. */
export const createRun = (body: CreateRunBody): Promise<RunRef | CommandTaken> =>
  api<RunRef | CommandTaken>('/runs', post(body));
/** Stores the create as a command; `idempotencyKey` names the attempt, so a repeated send is the same command. */
export const createRepository = (body: CreateRepositoryBody, idempotencyKey: string): Promise<CommandAccepted> =>
  api<CommandAccepted>('/checkouts/repositories', {
    ...post(body),
    headers: { 'idempotency-key': idempotencyKey },
  });
export const ticketKeys = (body: TicketKeysBody): Promise<TicketKeysView> =>
  api<TicketKeysView>('/runs/ticket-keys', post(body));
export const setRunProjects = (key: string, name: string): Promise<CommandAnswer<ProjectsView>> =>
  api<CommandAnswer<ProjectsView>>(`${run(key)}/projects`, post({ name } satisfies AddProjectBody));
/** Sends a message to the planner of the run, with the ids of the uploaded files; returns the run as it is now. */
export const sendPlanChat = (
  key: string,
  message: string,
  attachments: string[] = [],
): Promise<CommandAnswer<FlowView>> =>
  api<CommandAnswer<FlowView>>(
    `${run(key)}/plan-chat`,
    post({ message, ...(attachments.length > 0 ? { attachments } : {}) }),
  );
export const resumeRun = (key: string): Promise<CommandAnswer<RunRef>> => api(`${run(key)}/resume`, post());
export const stopRun = (key: string): Promise<CommandAnswer<RunRef>> => api(`${run(key)}/stop`, post());
export const skipTask = (key: string, taskId: string): Promise<CommandAnswer<RunRef>> =>
  api(`${run(key)}/skip-task`, post({ taskId } satisfies SkipTaskBody));
export const rebaseRun = (key: string): Promise<CommandAnswer<RunRef>> => api(`${run(key)}/rebase`, post());
export const replayStep = (key: string, name: string, body: ReplayBody): Promise<CommandAnswer<RunRef>> =>
  api(`${step(key, name)}/replay`, post(body));
export const removeRun = (key: string): Promise<CommandAnswer<RemovedRunView>> => api(run(key), { method: 'DELETE' });

const token = (id: number): string => `/tokens/${id}`;
export const listTokens = (): Promise<TokensView> => api<TokensView>('/tokens');
/** Makes a token for the signed-in person; the value is in the answer once. */
export const createToken = (body: CreateTokenBody): Promise<CreatedTokenView> =>
  api<CreatedTokenView>('/tokens', post(body));
export const useExistingToken = (body: UseTokenBody): Promise<unknown> => api('/tokens/existing', post(body));
export const revokeToken = (id: number): Promise<unknown> => api(token(id), { method: 'DELETE' });
/** Keeps one file on the server for a message or a new run to take by its id; the body is the raw file. */
export const uploadFile = (file: Blob, name: string): Promise<UploadView> =>
  api<UploadView>(`/uploads?name=${encodeURIComponent(name)}`, {
    ...post(),
    body: file,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
