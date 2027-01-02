import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { GitAuthError, SwarmloopError } from '../../core/errors/swarmloop-error';
import { ConnectionEntity } from '../../history/accounts/connection-entities';
import { request } from '../../integrations/http';
import { HostAppsService } from '../oauth/host-apps.service';
import { codeHostAdapter, codeHostAdapters } from '../../integrations/code-host/adapters';
import { codeHostLabel } from '../../integrations/code-host/rules';
import type { Endpoints, Grant, ProviderName } from '../../integrations/code-host/login/provider';
import { SecretBox } from '../tokens/secret-box';
import { outsideHaltScope, untilScopeHalted } from '../../core/runtime/halt-scope';

/** A token is refreshed this long before it ends. */
const REFRESH_AHEAD_MS = 5 * 60 * 1000;

interface Installation {
  id: string;
  selection: string;
}

/** The health of one connection. It never holds a token. */
interface ConnectionHealth {
  login: string;
  status: 'ok' | 'broken';
  expiresAt: string | null;
  refreshedAt: string | null;
  installationId: string | null;
  selection: string | null;
}

const idOf = (host: string, login: string): string => `${host}:${login}`;

/** The tokens of each connected person, encrypted at rest and refreshed before they end. */
@Injectable()
export class ConnectionsService {
  private readonly refreshing = new Map<string, { from: string; token: Promise<string> }>();

  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly box: SecretBox,
    private readonly apps: HostAppsService,
    @InjectRepository(ConnectionEntity) private readonly rows: Repository<ConnectionEntity>,
  ) {}

  /** Keeps the grant of a person, and on a host with installations the installation of the app they can use. Marks the connection ok. */
  async connect(host: ProviderName, login: string, grant: Grant): Promise<void> {
    const found = this.endpoints(host).installs ? await this.installationOf(host, grant.accessToken) : null;
    await this.rows.save(this.row(host, login, grant, found));
  }

  async health(host: ProviderName, login: string): Promise<ConnectionHealth | null> {
    const row = await this.rows.findOneBy({ id: idOf(host, login) });
    return row && this.healthOf(row);
  }

  /** True when this person is connected on the host, or, on this machine only, nobody is yet: the first person to sign in with a new app owns it. */
  async ownsOrFirst(host: ProviderName, login: string, onThisMachine: boolean): Promise<boolean> {
    return (
      (await this.rows.countBy({ id: idOf(host, login) })) > 0 ||
      (onThisMachine && (await this.rows.countBy({ host })) === 0)
    );
  }

  /** True when nobody is connected on the host yet. */
  async noneOn(host: ProviderName): Promise<boolean> {
    return (await this.rows.countBy({ host })) === 0;
  }

  /** The logins connected on the host, sorted. */
  async loginsOn(host: ProviderName): Promise<string[]> {
    return (await this.rows.findBy({ host })).map((row) => row.login).sort();
  }

  /** The logins whose connection holds a refresh token, sorted: the connections an OAuth application issued. A token sign-in has none. */
  async grantLogins(host: ProviderName): Promise<string[]> {
    return (await this.rows.findBy({ host, refreshToken: Not('') })).map((row) => row.login).sort();
  }

  /** True when any person has a working connection. */
  async anyConnected(): Promise<boolean> {
    return (await this.rows.countBy({ status: 'ok' })) > 0;
  }

  /** The logins among these that are connected somewhere with none of their connections needing a reconnect, from one grouped count. */
  async healthyAmong(logins: readonly string[]): Promise<Set<string>> {
    if (logins.length === 0) {
      return new Set();
    }
    const counts = await this.rows
      .createQueryBuilder('connection')
      .select('connection.login', 'login')
      .addSelect('connection.status', 'status')
      .addSelect('COUNT(*)', 'total')
      .where('connection.login IN (:...logins)', { logins: [...logins] })
      .groupBy('connection.login')
      .addGroupBy('connection.status')
      .getRawMany<{ login: string; status: string; total: string }>();
    const ok = new Set(counts.filter((count) => count.status === 'ok').map((count) => count.login));
    const broken = new Set(counts.filter((count) => count.status === 'broken').map((count) => count.login));
    return new Set([...ok].filter((login) => !broken.has(login)));
  }

  async disconnect(host: ProviderName, login: string): Promise<void> {
    await this.rows.delete({ id: idOf(host, login) });
  }

  /** Drops every person's connection to a host, for tokens that belong to an app that was replaced. */
  async disconnectAll(host: ProviderName): Promise<void> {
    await this.rows.delete({ host });
  }

  /** Drops the connections an OAuth application issued (the rows with a refresh token); token sign-ins stay. */
  async disconnectGrants(host: ProviderName): Promise<void> {
    await this.rows.delete({ host, refreshToken: Not('') });
  }

  /** The access token of a person on a host, refreshed when it is about to end. Null when the person has no connection. Only the code-host layer reads it. */
  async tokenFor(host: ProviderName, login: string): Promise<string | null> {
    const row = await this.rows.findOneBy({ id: idOf(host, login) });
    return row ? this.tokenOf(row) : null;
  }

  private async tokenOf(row: ConnectionEntity): Promise<string> {
    if (row.status === 'broken') {
      throw this.authError(row.host);
    }
    if (row.expiresAt !== null && Date.parse(row.expiresAt) - this.clock.now() < REFRESH_AHEAD_MS) {
      return this.refresh(row);
    }
    return this.box.open(row.accessToken);
  }

  /** The numeric id and selection of the installation, for a repository added to a selected-repositories installation. */
  async installation(host: ProviderName, login: string): Promise<Installation | null> {
    const row = await this.rows.findOneBy({ id: idOf(host, login) });
    return row?.installationId ? { id: row.installationId, selection: row.selection ?? 'all' } : null;
  }

  /**
   * What the Connections page shows of a person's connection to a host: its health and, on a host with installations,
   * the `owner/name` of the repositories of the installation the person's token can see, from one read of the row.
   * A failing host leaves the repositories empty.
   */
  async shown(host: ProviderName, login: string): Promise<{ health: ConnectionHealth; repositories: string[] } | null> {
    const row = await this.rows.findOneBy({ id: idOf(host, login) });
    if (!row) {
      return null;
    }
    const repositories = this.endpoints(host).installs ? await this.repositoriesOf(host, row).catch(() => []) : [];
    return { health: this.healthOf(row), repositories };
  }

  private async repositoriesOf(host: ProviderName, row: ConnectionEntity): Promise<string[]> {
    const token = row.installationId ? await this.tokenOf(row) : null;
    if (!token) {
      return [];
    }
    const api = this.endpoints(host).api;
    const names: string[] = [];
    for (let page = 1; ; page++) {
      const body = await this.send(
        `${api}/user/installations/${row.installationId}/repositories?per_page=100&page=${page}`,
        host,
        token,
      );
      const listed = (body as { repositories?: { full_name?: string }[] }).repositories ?? [];
      names.push(...listed.flatMap((repository) => (repository.full_name ? [repository.full_name] : [])));
      if (listed.length < 100) {
        return names;
      }
    }
  }

  /** Adds a new repository (`owner/name`) to the person's installation when it covers selected repositories only. */
  async addRepository(login: string, fullName: string): Promise<void> {
    const host = this.installHost();
    const found = host ? await this.installation(host, login) : null;
    const token = host && found?.selection === 'selected' ? await this.tokenFor(host, login) : null;
    if (!host || !found || !token) {
      return;
    }
    const api = this.endpoints(host).api;
    const { id } = (await this.send(`${api}/repos/${fullName}`, host, token)) as { id?: number };
    const response = await request(
      this.clock,
      `${api}/user/installations/${found.id}/repositories/${id}`,
      this.headers(host, token),
      { method: 'PUT', body: '' },
    );
    if (!id || response.status >= 400) {
      throw new SwarmloopError(`${host} did not add ${fullName} to the installation: HTTP ${response.status}`);
    }
  }

  private refresh(row: ConnectionEntity): Promise<string> {
    // The token refresh is shared by every caller and ends for all of them, so a halt only ends the caller's wait.
    // A finished refresh stays with the saved grant it was made from: a caller whose read is older than its end
    // holds that same grant and gets the same outcome, instead of refreshing again with the used refresh token.
    const known = this.refreshing.get(row.id);
    if (known?.from === row.accessToken) {
      return untilScopeHalted(known.token);
    }
    const token = outsideHaltScope(() => this.refreshNow(row));
    const entry = { from: row.accessToken, token };
    this.refreshing.set(row.id, entry);
    // A failure that does not refuse the token is forgotten, so a later caller tries again.
    token.catch((error: unknown) => {
      if (!(error instanceof GitAuthError) && this.refreshing.get(row.id) === entry) {
        this.refreshing.delete(row.id);
      }
    });
    return untilScopeHalted(token);
  }

  private async refreshNow(row: ConnectionEntity): Promise<string> {
    const host = row.host;
    const app = this.apps.credentials(host);
    if (!app || !row.refreshToken) {
      return this.broken(row);
    }
    const endpoints = this.endpoints(host);
    const response = await request(this.clock, endpoints.token, JSON_HEADERS, {
      method: 'POST',
      body: JSON.stringify({
        client_id: app.clientId,
        client_secret: app.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: this.box.open(row.refreshToken),
      }),
    });
    const granted = parse(response.body) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (response.status >= 500 || response.status === 429) {
      throw new SwarmloopError(`${host} could not refresh the token: HTTP ${response.status}`);
    }
    if (response.status >= 400 || !granted.access_token) {
      return this.broken(row);
    }
    const next = this.row(
      host,
      row.login,
      { accessToken: granted.access_token, refreshToken: granted.refresh_token ?? '', expiresIn: granted.expires_in },
      row.installationId ? { id: row.installationId, selection: row.selection ?? 'all' } : null,
    );
    await this.rows.save(next);
    return granted.access_token;
  }

  private async broken(row: ConnectionEntity): Promise<never> {
    await this.rows.update({ id: row.id }, { status: 'broken' });
    throw this.authError(row.host);
  }

  private authError(host: string): GitAuthError {
    return new GitAuthError(`Reconnect ${codeHostLabel(host) ?? host}`);
  }

  private row(host: ProviderName, login: string, grant: Grant, installation: Installation | null): ConnectionEntity {
    const now = this.clock.now();
    return {
      id: idOf(host, login),
      host,
      login,
      accessToken: this.box.seal(grant.accessToken),
      refreshToken: grant.refreshToken ? this.box.seal(grant.refreshToken) : '',
      expiresAt: grant.expiresIn ? new Date(now + grant.expiresIn * 1000).toISOString() : null,
      refreshedAt: new Date(now).toISOString(),
      status: 'ok',
      installationId: installation?.id ?? null,
      selection: installation?.selection ?? null,
    };
  }

  private healthOf(row: ConnectionEntity): ConnectionHealth {
    return {
      login: row.login,
      status: row.status,
      expiresAt: row.expiresAt,
      refreshedAt: row.refreshedAt,
      installationId: row.installationId,
      selection: row.selection,
    };
  }

  endpoints(host: ProviderName): Endpoints {
    const adapter = codeHostAdapter(host);
    if (!adapter) {
      throw new SwarmloopError(`${host} is not a code host`);
    }
    return adapter.endpoints(this.config.env);
  }

  /** The host whose app is installed on the repositories a person chooses: the first one with installations. */
  private installHost(): ProviderName | null {
    return codeHostAdapters().find((adapter) => this.endpoints(adapter.name).installs)?.name ?? null;
  }

  /** The installation of this app among those the person's token can use. */
  private async installationOf(host: ProviderName, token: string): Promise<Installation | null> {
    const app = this.apps.find(host);
    const body = await this.send(`${this.endpoints(host).api}/user/installations?per_page=100`, host, token);
    const rows = (body as { installations?: { id?: number; app_id?: number; repository_selection?: string }[] })
      .installations;
    const mine = (rows ?? []).find((row) => !app || String(row.app_id) === app.appId);
    return mine?.id ? { id: String(mine.id), selection: mine.repository_selection ?? 'all' } : null;
  }

  private headers(host: ProviderName, token: string): Record<string, string> {
    return { ...this.endpoints(host).userHeaders(token), 'Content-Type': 'application/json' };
  }

  private async send(url: string, host: ProviderName, token: string): Promise<unknown> {
    const response = await request(this.clock, url, this.headers(host, token));
    if (response.status >= 400) {
      throw new SwarmloopError(`${host} answered ${response.status}`);
    }
    return parse(response.body);
  }
}

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

function parse(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    return {};
  }
}
