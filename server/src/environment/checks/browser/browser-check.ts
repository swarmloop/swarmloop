import type { AppConfig } from '../../../config/env/env';
import type { Clock } from '../../../core/clock';
import type { CheckCommandEntity } from '../../../history/entities';
import type { CheckNetwork, CheckNetworks } from '../../../sandbox/containers/check-network';
import type { Egress } from '../../../sandbox/containers/egress';
import type { RendererClient } from '../../../sandbox/render/renderer-client';
import type { SandboxService } from '../../../sandbox/sandbox.service';
import type { ScreensConfig } from '../../image/manifest-types';
import { fontFiles } from '../../screens/font-files';
import { leaseHosts } from '../../screens/lease-hosts';
import { serveOn, type Served } from '../../screens/serve-container';
import { signInOf } from '../../screens/sign-in';
import type { ShellInput } from '../../project/shell-launch';
import type { CheckedRepo, CheckOutcome, EnvironmentInput } from '../../project/types';
import { withBrowserEndpoint } from './browser-endpoint';
import type { ArtifactTurns } from './artifact-turns';
import { artifactsPath, keepArtifacts } from './check-artifacts';

export interface BrowserCheckDeps {
  config: AppConfig;
  /** Shared by every browser check of the server: checks on one artifacts folder take turns. */
  turns: ArtifactTurns;
  root: string;
  clock: Clock;
  sandbox: Pick<SandboxService, 'spawn' | 'run' | 'kill' | 'assertReady'>;
  networks: Pick<CheckNetworks, 'withNetwork'>;
  renderer: Pick<RendererClient, 'openCheckBrowser' | 'stillDown'>;
  /** The egress proxy, or null when SANDBOX_EGRESS=open. */
  egress: () => Egress | null;
}

/** A browser check of a repository: its row, and its entry of the manifest. */
export interface BrowserEntry {
  row: CheckCommandEntity;
  artifacts?: string;
}

/** What a browser check's command is given: its check network and the two variables of its browser and app. */
export type BrowserLaunch = Required<Pick<ShellInput, 'network' | 'env'>>;

/** Runs a browser check: `run` launches its command with the extra input the browser needs. */
export type BrowserRunner = (
  input: EnvironmentInput,
  repo: CheckedRepo,
  entry: BrowserEntry,
  run: (launch: BrowserLaunch) => Promise<CheckOutcome>,
) => Promise<CheckOutcome>;

/**
 * The check network, the app `screens` serves on it, the browser context of its own on the renderer reached through the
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
  const served = await deps.networks.withNetwork(input.key, input.runtime, (network) =>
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
      },
      (app) => inBrowser(deps, input, repo, screens, { app, hosts: lease.allowed, network }, run),
    ),
  );
  return served.ok ? served.value : { exitCode: 1, tail: [...lease.refused, served.log].join('\n') };
}

async function inBrowser(
  deps: BrowserCheckDeps,
  input: EnvironmentInput,
  repo: CheckedRepo,
  screens: ScreensConfig,
  at: { app: Served; hosts: string[]; network: CheckNetwork },
  run: (launch: BrowserLaunch) => Promise<CheckOutcome>,
): Promise<CheckOutcome> {
  const { app, network } = at;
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
      hosts: [app.address, ...at.hosts],
      fonts: fonts.files,
      ...(signedIn.form ? { signIn: signedIn.form } : {}),
      ...(signedIn.session ? { session: signedIn.session } : {}),
    },
    ({ target }) =>
      withBrowserEndpoint(deps.egress(), network, target, (cdpUrl) =>
        run({
          network: network.name,
          env: [
            { name: 'SWARMLOOP_CDP_URL', value: cdpUrl },
            { name: 'SWARMLOOP_APP_URL', value: app.base },
          ],
        }),
      ),
  );
  return outcome.ok ? outcome.value : { exitCode: 1, tail: outcome.log };
}

/**
 * Runs a browser check: the app served on a check network of its own, a browser context of its own on the renderer, and
 * the command with SWARMLOOP_CDP_URL and SWARMLOOP_APP_URL. Its artifacts folder is moved into the run after every
 * run, and a failure names those files. A failed run while the renderer is down is not a failure: it says so in
 * `rendererDown`. A renderer that cannot be reached to start ends the call with RendererUnavailable.
 */
export async function runBrowserCheck(
  deps: BrowserCheckDeps,
  input: EnvironmentInput,
  repo: CheckedRepo,
  entry: BrowserEntry,
  run: (launch: BrowserLaunch) => Promise<CheckOutcome>,
): Promise<CheckOutcome> {
  const { row } = entry;
  const screens = repo.prepared.record.config.screens;
  const keep = () =>
    keepArtifacts(deps.config, input.key, repo.mount, entry.artifacts, {
      attempt: input.attempt ?? 1,
      repo: repo.prepared.record.repo,
      index: row.commandIndex,
      command: row.command,
    });
  // Checks that write to one folder take turns, so one never keeps or removes the files of another.
  const { outcome, block } = await deps.turns.inTurn(artifactsPath(repo.mount, entry.artifacts), async () => {
    try {
      const done = screens
        ? await inContext(deps, input, repo, screens, entry, run)
        : { exitCode: 1, tail: 'a browser check needs `screens` in .swarmloop.json' };
      return { outcome: done, block: (await keep()).block };
    } catch (error) {
      await keep().catch(() => undefined);
      throw error;
    }
  });
  const down = outcome.exitCode === 0 ? null : await deps.renderer.stillDown();
  return {
    ...outcome,
    ...(block ? { files: block } : {}),
    ...(down === null ? {} : { rendererDown: down }),
  };
}
