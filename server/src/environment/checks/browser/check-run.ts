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
import { checkServicesInput, selectedServices, serviceNames } from '../../services/check-input';
import { ServicesFailed } from '../../services/failed';
import type { ProjectServices, ServicesScope } from '../../services/with-services';
import type { CheckEntry } from '../../image/manifest-types';
import type { ShellInput } from '../../project/shell-launch';
import type { CheckedRepo, CheckOutcome, EnvironmentInput } from '../../project/types';
import { withBrowserEndpoint } from './cdp-endpoint';

export interface BrowserCheckDeps {
  root: string;
  clock: Clock;
  sandbox: Pick<SandboxService, 'spawn' | 'run' | 'kill' | 'remove' | 'assertReady' | 'stats'>;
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
  /** The check's entry in the manifest, which names the services it selects. */
  check: CheckEntry;
  /** The number of the check's place, which its app's build and serve containers run in. */
  place?: number;
  /** The cores of the check's place, which its services and its app run on. */
  cpuSlice?: CpuSlice | null;
  /** The start of the check's place in the room, which its services are counted under. */
  start?: string;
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
              start: entry.start,
              peaks: input.peaks,
              selected: selectedServices(repo.prepared, entry.check),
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
            ...(entry.place !== undefined
              ? { checkPlace: { place: entry.place, cpuSlice: entry.cpuSlice ?? null } }
              : {}),
            // Only a service that started can answer for `screens.url`: a name the selection left out has no container.
            services: scope
              ? serviceNames(repo.prepared).filter((name) => scope.launch.hosts.includes(name))
              : undefined,
          },
          (app) => inBrowser(deps, input, repo, screens, { app, hosts: lease.allowed, network, scope }, run),
        ),
      ),
    );
    return served.ok ? served.value : { exitCode: 1, tail: [...lease.refused, served.log].join('\n') };
  } catch (error) {
    if (error instanceof ServicesFailed) {
      return {
        exitCode: 1,
        tail: [...lease.refused, error.message].join('\n'),
        servicesFailed: error.service ?? repo.prepared.services?.config.compose,
      };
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
 * tree the visit captured (`prepared.head`), so the app, its pages and its hosts are one version with the image it runs
 * in; its command, setup, network and caches stay those of the run's base. The caller keeps its artifacts
 * folder in the run after every run, and gives checks on one artifacts folder their turns. A failed run while the
 * renderer is down is not a failure: it says so in `rendererDown`. A renderer that cannot be reached to start ends the
 * call with RendererUnavailable.
 */
export async function runBrowserCheck(
  deps: BrowserCheckDeps,
  input: EnvironmentInput,
  repo: CheckedRepo,
  entry: BrowserEntry,
  run: (launch: BrowserLaunch) => Promise<CheckOutcome>,
): Promise<CheckOutcome> {
  const screens = (await repositoryScreens(repo.mount.hostPath, repo.prepared.head?.tree))?.environment.screens;
  const outcome = screens
    ? await inContext(deps, input, repo, screens, entry, run)
    : { exitCode: 1, tail: 'a browser check needs `screens` in .swarmloop.json' };
  const down = outcome.exitCode === 0 ? null : await deps.renderer.stillDown();
  return down === null ? outcome : { ...outcome, rendererDown: down };
}
