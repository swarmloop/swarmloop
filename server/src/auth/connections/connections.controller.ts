import {
  BadRequestException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { input } from '../../core/input/pipe';
import { nameParam, orgQuery } from '../route-inputs';
import type { ConnectionView, ConnectionsView } from '../../contract/api';
import { personLabel } from '../../contract/people/people';
import { Actor } from '../guard/actor.decorator';
import { CheckoutRepos } from './checkout-repos';
import { ConnectionsService } from './connections.service';
import { startState, type CookieResponse } from '../sessions/cookies';
import { AuthService } from '../sessions/auth.service';
import { FIRST_RUN_MAKER } from '../people/first-run-maker';
import { AppReplacePolicy } from '../oauth/app-replace-policy';
import { appFlowApps, appFlowRoutes, routeHost } from '../oauth/host-routes';
import { HostAppsService } from '../oauth/host-apps.service';
import { LoginStates } from '../sessions/login-states';
import { codeHostAdapter, codeHostAdapters, codeHostBaseUrl } from '../../integrations/code-host/adapters';
import type { AppFlow, LoginProvider, ManifestForm, ProviderName } from '../../integrations/code-host/login/provider';

const HOSTS: readonly ProviderName[] = codeHostAdapters().map((adapter) => adapter.name);

function selectionOf(health: { selection: string | null } | null): 'selected' | 'all' | null {
  return health?.selection === 'selected' || health?.selection === 'all' ? health.selection : null;
}

/** The Connections page: what each host is set up with, and the signed-in person's own connection to it. */
@Controller('connections')
export class ConnectionsController {
  constructor(
    private readonly config: AppConfig,
    private readonly apps: HostAppsService,
    private readonly connections: ConnectionsService,
    private readonly auth: AuthService,
    private readonly states: LoginStates,
    private readonly repos: CheckoutRepos,
    private readonly policy: AppReplacePolicy,
  ) {}

  @Get()
  async list(@Actor() actor: string | null): Promise<ConnectionsView> {
    return { connections: await Promise.all(HOSTS.map((host) => this.view(host, actor))) };
  }

  /** Reconnecting is signing in again: the login of the host also keeps the tokens. */
  @Post(':host/reconnect')
  reconnect(@Param('host', input(nameParam)) host: string): { url: string } {
    return { url: `/auth/${this.host(host)}/login` };
  }

  /** The host page where the person adds repositories to the installation. */
  @Post(':host/install')
  install(
    @Param('host', input(nameParam)) host: string,
    @Res({ passthrough: true }) response: CookieResponse,
  ): { url: string } {
    const provider = this.auth.all().find((candidate) => candidate.name === this.host(host));
    const flow = provider?.appFlow;
    const app = provider && flow ? this.apps.find(provider.name) : null;
    if (!provider || !flow || !app) {
      throw new BadRequestException(`there is no ${appFlowApps()} to install`);
    }
    return {
      url: flow.installUrl(app.slug, startState(this.states, this.config, provider.name, response, false).state),
    };
  }

  /** Starts the manifest flow for a new app of the host. The old app and its connections stay until the host returns the new one. Only its maker, or an admin. */
  @Post(appFlowRoutes('app'))
  async replaceApp(
    @Query(input(orgQuery)) { org }: { org?: string },
    @Actor() actor: string | null,
    @Req() request: { route?: { path?: string } },
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<ManifestForm> {
    const provider = this.flowProvider(routeHost(request));
    const app = this.apps.find(provider.name);
    if (!app) {
      throw new BadRequestException(`there is no ${provider.label} ${provider.appLabel} to replace`);
    }
    // An app nobody has signed in through yet has no maker to name.
    const maker = app.madeBy === FIRST_RUN_MAKER ? null : app.madeBy;
    if (!actor || !(await this.policy.mayReplace(actor, maker))) {
      throw new ForbiddenException(
        maker ? `Only ${personLabel(maker)} or an admin can replace this app` : 'Only an admin can replace this app',
      );
    }
    const { state } = startState(this.states, this.config, provider.name, response, true, actor);
    return provider.appFlow.manifest(org?.trim() || (await this.repos.owners(provider.name).catch(() => []))[0], state);
  }

  @Delete(':host')
  async disconnect(
    @Param('host', input(nameParam)) host: string,
    @Actor() actor: string | null,
  ): Promise<{ ok: true }> {
    if (actor) {
      await this.connections.disconnect(this.host(host), actor);
    }
    return { ok: true };
  }

  private host(name: string): ProviderName {
    const host = HOSTS.find((candidate) => candidate === name);
    if (!host) {
      throw new BadRequestException(`${name} is not a code host`);
    }
    return host;
  }

  private flowProvider(host: string): LoginProvider & { appFlow: AppFlow } {
    const provider = this.auth.all().find((candidate) => candidate.name === host);
    if (!provider?.appFlow) {
      throw new BadRequestException(`${host} is not a code host`);
    }
    return provider as LoginProvider & { appFlow: AppFlow };
  }

  private settingsUrl(host: ProviderName, slug: string | undefined): string | null {
    const adapter = codeHostAdapter(host);
    return adapter && this.connections.endpoints(host).installs && slug
      ? `${codeHostBaseUrl(adapter, this.config.env).origin}/settings/apps/${encodeURIComponent(slug)}`
      : null;
  }

  /** `owner/name` of the checkouts that neither the installation nor the server token of the host reaches. */
  private async unreachable(host: ProviderName, installed: string[]): Promise<string[]> {
    const have = new Set(installed.map((name) => name.toLowerCase()));
    const missing = (await this.repos.list().catch(() => [])).filter(
      (repo) => repo.host === host && !have.has(`${repo.owner}/${repo.name}`.toLowerCase()),
    );
    const provider = this.auth.all().find((candidate) => candidate.name === host);
    if (!provider || missing.length === 0) {
      return [];
    }
    const misses = await provider.serverTokenMisses(missing).catch(() => []);
    return misses.map((repo) => `${repo.owner}/${repo.name}`);
  }

  /** The stored app of the host as the dashboard shows it, or null when none is set up. */
  private appView(host: ProviderName, appLabel: string): ConnectionView['app'] {
    const stored = this.apps.find(host);
    const credentials = this.apps.credentials(host);
    if (!credentials) {
      return null;
    }
    return {
      name: stored?.slug || `OAuth ${appLabel.toLowerCase()}`,
      clientId: credentials.clientId,
      madeBy: stored?.madeBy === FIRST_RUN_MAKER ? null : (stored?.madeBy ?? null),
      settingsUrl: this.settingsUrl(host, stored?.slug),
    };
  }

  private async view(host: ProviderName, actor: string | null): Promise<ConnectionView> {
    const health = actor ? await this.connections.health(host, actor) : null;
    const { appLabel, installs } = this.connections.endpoints(host);
    const repositories = installs && health ? await this.connections.repositories(actor as string).catch(() => []) : [];
    return {
      host,
      appLabel,
      installs,
      app: this.appView(host, appLabel),
      account: health?.login ?? null,
      repositories,
      unreachable: installs && health ? await this.unreachable(host, repositories) : [],
      selection: selectionOf(health),
      health: health && { status: health.status, expiresAt: health.expiresAt, refreshedAt: health.refreshedAt },
      ...(await this.replaceView(host, actor, installs)),
    };
  }

  /** Whether the viewer may replace the host's stored app, and the people a replace disconnects. */
  private async replaceView(
    host: ProviderName,
    actor: string | null,
    installs: boolean,
  ): Promise<Pick<ConnectionView, 'mayReplace' | 'connected'>> {
    const stored = this.apps.find(host);
    const hasApp = installs || codeHostAdapter(host)?.storesApplication;
    if (!hasApp || !stored || !actor || !(await this.policy.mayReplace(actor, stored.madeBy))) {
      return { mayReplace: false, connected: [] };
    }
    return {
      mayReplace: true,
      connected: await (installs ? this.connections.loginsOn(host) : this.connections.grantLogins(host)),
    };
  }
}
