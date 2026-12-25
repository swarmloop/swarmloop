import type { AppConfig } from '../../../config/env/env';
import type { Clock } from '../../../core/clock';
import type { CheckCommandEntity } from '../../../history/entities';
import type { CheckNetwork, CheckNetworks } from '../../../sandbox/containers/check-network';
import type { ProjectLaunch } from '../../../sandbox/launch/launch';
import type { CpuSlice } from '../../../sandbox/launch/types';
import type { RendererClient } from '../../../sandbox/render/renderer-client';
import type { SandboxService } from '../../../sandbox/sandbox.service';
import type { ScreensConfig } from '../../image/manifest-types';
import { fontFiles } from '../../screens/font-files';
import { leaseHosts } from '../../screens/lease-hosts';
import { repositoryScreens } from '../../screens/repository-screens';
import { serveOn, type Served } from '../../screens/serve-container';
import { signInOf } from '../../screens/sign-in';
import { checkServicesInput, serviceNames } from '../../services/check-input';
import { ServicesFailed } from '../../services/failed';
import type { ProjectServices, ServicesScope } from '../../services/with-services';
import type { ShellInput } from '../../project/shell-launch';
import type { CheckedRepo, CheckOutcome, EnvironmentInput } from '../../project/types';
import { withBrowserEndpoint } from './cdp-endpoint';
import { keepArtifacts } from './keep-artifacts';

export interface BrowserCheckDeps {
  config: AppConfig;
  root: string;
  clock: Clock;
  sandbox: Pick<SandboxService, 'spawn' | 'run' | 'kill' | 'assertReady' | 'stats'>;
  networks: Pick<CheckNetworks, 'withNetwork'>;
  renderer: Pick<RendererClient, 'openCheckBrowser' | 'stillDown'>;
  /** Starts the project's services on the check's network, before its app. Without it the app is served alone. */
  services?: Pick<ProjectServices, 'withServices'>;
  /** True for a run a person stopped. */
  halted: (key: string) => boolean;
}

/** A browser check of a repository: its row, and its entry of the manifest. */
export interface BrowserEntry {
  row: CheckCommandEntity;
  artifacts?: string;
  /** The cores of the check's place, which its services run on. */
  cpuSlice?: CpuSlice | null;
}

/** What a browser check's command is given: its check network, the two variables of its browser and app, and its services. */
export type BrowserLaunch = Required<Pick<ShellInput, 'network' | 'env'>> & {
  services?: NonNullable<ProjectLaunch['services']>;
};

/** Runs a browser check: `run` launches its command with the extra input the browser needs. */
export type BrowserRunner = (
  input: EnvironmentInput,
  repo: CheckedRepo,
  entry: BrowserEntry,
  run: (launch: BrowserLaunch) => Promise<CheckOutcome>,
) => Promise<CheckOutcome>;

/**
 * The check network, the services the project names and the app `screens` serves on it, the browser context of its own on the renderer reached through the
 * CDP door of that network, and the command. Each check has its own network, door and context, so checks do not meet.
 */
async function inContext(
  deps: BrowserCheckDeps,
  input: EnvironmentInput,
  repo: CheckedRepo,
  screens: ScreensConfig,
  entry: BrowserEntry,
  run: (launch: BrowserLaunch) => Promise<CheckOutcome>,
): Promise<CheckOutcome> {
  const { row } = entry;
  const lease = leaseHosts(screens.hosts, repo.prepared.origins ?? []);
  const beside = <T>(network: CheckNetwork, use: (scope: ServicesScope | undefined) => Promise<T>) =>
    deps.services
      ? deps.services.withServices(
          {
            ...checkServicesInput({
              key: input.key,
              step: input.step,
              attemptId: row.attemptId,
              prepared: repo.prepared,
              mount: repo.mount,
              cpuSlice: entry.cpuSlice ?? null,
            }),
            network,
          },
          use,
        )
      : use(undefined);
  try {
    const served = await deps.networks.withNetwork(input.key, input.runtime, (network) =>
      beside(network, (scope) =>
        serveOn(
          network,
          {
            root: deps.root,
            clock: deps.clock,
            sandbox: deps.sandbox,
            input: { ...input, step: `${input.step}-${row.commandIndex}` },
            launch: repo.prepared.launch,
            mount: repo.mount,
            screens,
            round: row.attemptId,
            index: row.commandIndex,
            halted: deps.halted,
            services: scope ? serviceNames(repo.prepared) : undefined,
          },
          (app) => inBrowser(deps, input, repo, screens, { app, hosts: lease.allowed, network, scope }, run),
        ),
      ),
    );
    return served.ok ? served.value : { exitCode: 1, tail: [...lease.refused, served.log].join('\n') };
  } catch (error) {
    if (error instanceof ServicesFailed) {
      return { exitCode: 1, tail: [...lease.refused, error.message].join('\n') };
    }
    throw error;
  }
}

async function inBrowser(
  deps: BrowserCheckDeps,
  input: EnvironmentInput,
  repo: CheckedRepo,
  screens: ScreensConfig,
  at: { app: Served; hosts: string[]; network: CheckNetwork; scope?: ServicesScope },
  run: (launch: BrowserLaunch) => Promise<CheckOutcome>,
): Promise<CheckOutcome> {
  const { app, network, scope } = at;
  const signedIn = await signInOf(screens, { base: app.base, exec: app.exec, session: app.session });
  if (!signedIn.ok) {
    return { exitCode: 1, tail: [app.log(), signedIn.log].join('\n') };
  }
  const fonts = fontFiles(repo.mount.hostPath, screens.fonts ?? []);
  if ('missing' in fonts) {
    return { exitCode: 1, tail: [app.log(), fonts.missing].join('\n') };
  }
  const outcome = await deps.renderer.openCheckBrowser(
    {
      run: input.key,
      hosts: [app.address, ...(scope?.addresses ?? []), ...at.hosts],
      fonts: fonts.files,
      ...(signedIn.form ? { signIn: signedIn.form } : {}),
      ...(signedIn.session ? { session: signedIn.session } : {}),
    },
    ({ target }) =>
      withBrowserEndpoint(network, target, (cdpUrl) =>
        run({
          network: network.name,
          env: [
            { name: 'SWARMLOOP_CDP_URL', value: cdpUrl },
            { name: 'SWARMLOOP_APP_URL', value: app.base },
          ],
          ...(scope ? { services: scope.launch } : {}),
        }),
      ),
  );
  return outcome;
}

/**
 * Runs a browser check: the app served on a check network of its own, a browser context of its own on the renderer, and
 * the command with SWARMLOOP_CDP_URL and SWARMLOOP_APP_URL. The `screens` it serves with come from the run's own
 * committed .swarmloop.json, as for every step, never from the base's stored record. Its artifacts folder is moved into
 * the run after every run, and a failure names those files. The caller gives checks on one artifacts folder their
 * turns. A failed run while the renderer is down is not a failure: it says so in `rendererDown`. A renderer that cannot
 * be reached to start ends the call with RendererUnavailable.
 */
export async function runBrowserCheck(
  deps: BrowserCheckDeps,
  input: EnvironmentInput,
  repo: CheckedRepo,
  entry: BrowserEntry,
  run: (launch: BrowserLaunch) => Promise<CheckOutcome>,
): Promise<CheckOutcome> {
  const { row } = entry;
  const keep = () =>
    keepArtifacts(deps.config, input.key, repo.mount, entry.artifacts, {
      attempt: input.attempt ?? 1,
      repo: repo.prepared.record.repo,
      index: row.commandIndex,
      command: row.command,
    });
  let outcome: CheckOutcome;
  let block: string;
  try {
    const screens = (await repositoryScreens(repo.mount.hostPath))?.environment.screens;
    outcome = screens
      ? await inContext(deps, input, repo, screens, entry, run)
      : { exitCode: 1, tail: 'a browser check needs `screens` in .swarmloop.json' };
    block = (await keep()).block;
  } catch (error) {
    await keep().catch(() => undefined);
    throw error;
  }
  const down = outcome.exitCode === 0 ? null : await deps.renderer.stillDown();
  return {
    ...outcome,
    ...(block ? { files: block } : {}),
    ...(down === null ? {} : { rendererDown: down }),
  };
}
