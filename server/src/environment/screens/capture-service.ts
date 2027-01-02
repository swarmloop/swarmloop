import { RunSettings } from '../../history/accounts/run-settings';
import { Injectable } from '@nestjs/common';
import { mkdir, stat, writeFile } from 'fs/promises';
import { basename, dirname, join } from 'path';
import { AppConfig } from '../../config/env/env';
import { agentFor } from '../../config/agents/agents';
import { fileRoute, type ColorScheme, type RunImageView } from '../../contract/documents/run-files';
import { Clock } from '../../core/clock';
import { HaltedRuns } from '../../core/errors/halted-runs';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { mountsForStep } from '../../git/repo-names';
import { imagesDir, root } from '../../history/files/run-paths';
import { RunRepository } from '../../history/runs/run.repository';
import { CheckNetworks } from '../../sandbox/containers/check-network';
import { RendererClient } from '../../sandbox/render/renderer-client';
import { SandboxService } from '../../sandbox/sandbox.service';
import type { CapturePagesInput, CaptureResult, RenderDrawingInput, ScreenCapture } from './capture-types';
import { EnvironmentService } from '../environment.service';
import { checkBase } from '../checks/check-rows';
import { readEnvironmentConfig } from '../project/config';
import type { PreparedEnvironment } from '../project/types';
import { statedAnswers } from './stated-answers';
import { DEFAULT_SIZES, screenSchemes } from '../project/sections/screens-schema';
import type { ShellInput } from '../project/shell-launch';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { ScreenPage, ScreensConfig } from '../image/manifest-types';
import { fontFiles } from './font-files';
import { leaseHosts } from './lease-hosts';
import { serveOn, type Served } from './serve-container';
import { signInOf } from './sign-in';
import { checkServicesInput, serviceNames } from '../services/check-input';
import { ServicesFailed } from '../services/failed';
import { ProjectServices } from '../services/with-services';

interface RenderTarget {
  key: string;
  step: string;
  round: string;
  tree: string;
  screens: ScreensConfig;
  /** The hosts the pages may reach besides the app itself. */
  extra: string[];
  fonts: string[];
  /** The pages the base states, or none when the base states none. */
  basePages?: ScreenPage[];
}

/**
 * Renders the pages of a project through the one renderer, and the HTML drawings of its runs as pictures; the pages are
 * served from its check image on a network of their own.
 */
@Injectable()
export class CaptureService implements ScreenCapture {
  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly sandbox: SandboxService,
    private readonly networks: CheckNetworks,
    private readonly renderer: RendererClient,
    private readonly environments: EnvironmentService,
    private readonly runs: RunRepository,
    private readonly haltedRuns: HaltedRuns,
    private readonly services: ProjectServices,
    private readonly runSettings: RunSettings,
  ) {}

  async capturePages(input: CapturePagesInput): Promise<CaptureResult> {
    return this.kept(input, 'pages', await this.pagesOf(input));
  }

  async renderDrawing(input: RenderDrawingInput): Promise<CaptureResult> {
    return this.kept(input, `drawing-${input.name}`, await this.drawingOf(input));
  }

  /**
   * Keeps the log of a call, with the requests the renderer made or was refused, beside the call's images in the run's
   * folder, so a render that went through is as readable afterwards as one that failed. A call that raised an outage has none.
   */
  private async kept(
    at: { key: string; step: string; round: string },
    name: string,
    result: CaptureResult,
  ): Promise<CaptureResult> {
    const file = join(imagesDir(this.config, at.key), at.step, at.round, `${name}.log`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${result.log}\n`);
    return result;
  }

  private async pagesOf(input: CapturePagesInput): Promise<CaptureResult> {
    const { key, environment } = input;
    const screens = environment.screens;
    const known = new Set((screens?.pages ?? []).map((page) => page.name));
    const pages = (screens?.pages ?? []).filter((page) => input.pages.includes(page.name));
    if (!screens || pages.length === 0) {
      return { ok: false, images: [], log: `the project names no screen page among: ${input.pages.join(', ')}` };
    }
    const unknown = input.pages.filter((name) => !known.has(name));
    const unknownLine = unknown.length === 0 ? [] : [`the project names no screen page: ${unknown.join(', ')}`];
    const { mounts, place, prepared, base } = await this.seatOf(input);
    const mount = mounts[0];
    if (!prepared || !mount) {
      return {
        ok: false,
        images: [],
        log: [...unknownLine, 'no repository of the run describes an image to serve the pages from'].join('\n'),
      };
    }
    const lease = leaseHosts(screens.hosts, prepared.origins ?? []);
    const basePages = pages.some((page) => (page.answers ?? []).length > 0)
      ? await this.basePagesOf(input.tree, base)
      : undefined;
    const target = { ...input, screens, extra: lease.allowed, fonts: screens.fonts ?? [], basePages };
    const signal = this.haltedRuns.signal(key);
    try {
      const served = await this.networks.withNetwork(
        key,
        place.runtime,
        (network) =>
          this.services.withServices(
            {
              ...checkServicesInput({
                key,
                step: place.step,
                attemptId: place.run?.activeAttempt ?? '',
                prepared,
                mount,
                cpuSlice: null,
              }),
              network,
            },
            (scope) =>
              serveOn(
                network,
                {
                  root: root(this.config),
                  clock: this.clock,
                  sandbox: this.sandbox,
                  input: place,
                  launch: prepared.launch,
                  mount,
                  screens,
                  round: input.round,
                  halted: (runKey) => this.haltedRuns.halted(runKey),
                  services: scope ? serviceNames(prepared) : undefined,
                  signal,
                },
                (app) =>
                  this.renderPages({ ...target, extra: [...(scope?.addresses ?? []), ...target.extra] }, pages, app),
              ),
          ),
        undefined,
        signal,
      );
      if (!served.ok) {
        return { ok: false, images: [], log: [...unknownLine, ...lease.refused, served.log].join('\n') };
      }
      return { ...served.value, log: [...unknownLine, ...lease.refused, served.value.log].join('\n') };
    } catch (error) {
      if (error instanceof ServicesFailed) {
        return {
          ok: false,
          images: [],
          log: [...unknownLine, ...lease.refused, error.message].join('\n'),
          servicesFailed: true,
        };
      }
      throw error;
    }
  }

  /**
   * The mounts, the launch place, the check image and the base commit of a capture: a run's own. The base is the one the
   * run's checks measure from, so the answers a base states are the ones the run's base states.
   */
  private async seatOf(input: CapturePagesInput): Promise<{
    mounts: SandboxMount[];
    place: ShellInput & { runtime: RuntimeName };
    prepared: PreparedEnvironment | null;
    base: string | undefined;
  }> {
    const { key, tree } = input;
    const run = await this.runs.findRun(key);
    if (!run) {
      throw new SwarmloopError(`${key} is not a run: no screens to capture`);
    }
    const mounts = mountsForStep(root(this.config), key, [basename(tree)], run.targetPath);
    const { run: current } = await this.runSettings.of(run);
    const place = {
      run,
      key,
      step: input.step,
      mounts,
      runtime: agentFor(this.config.env, current, 'implement').runtime,
    };
    const prepared = await this.environments.checkImage({ ...place, run });
    return { mounts, place, prepared, base: prepared ? checkBase({ run }, prepared.record) : undefined };
  }

  /**
   * The pages the base commit states, read once for a call. Without a base commit nothing is read, because the reader would
   * fall back to HEAD, which holds the run's own lines. A manifest that is missing or does not parse states nothing.
   */
  private async basePagesOf(tree: string, base: string | undefined): Promise<ScreenPage[] | undefined> {
    if (base === undefined) return undefined;
    try {
      return (await readEnvironmentConfig(tree, base))?.screens?.pages;
    } catch (error) {
      if (error instanceof SwarmloopError) return undefined;
      throw error;
    }
  }

  /**
   * Renders the HTML file of a drawing in the run's folder at the sizes of its page, or the default sizes, in each scheme
   * of the screens, with the fonts of the worktree. The file is checked first. Its PNGs are named
   * `drawing-<name>-<width>x<height>-<scheme>.png` and are the images of `name`.
   */
  private async drawingOf(input: RenderDrawingInput): Promise<CaptureResult> {
    const isFile = await stat(input.htmlFile).then(
      (info) => info.isFile(),
      () => false,
    );
    if (!isFile) {
      return { ok: false, images: [], log: `${input.htmlFile} is not a file` };
    }
    const { key, tree, environment } = input;
    const screens = environment.screens;
    const sizes = screens?.pages.find((page) => page.name === input.page)?.sizes ?? DEFAULT_SIZES;
    const lease = leaseHosts(screens?.hosts, []);
    const fonts = fontFiles(tree, screens?.fonts ?? []);
    if ('missing' in fonts) {
      return { ok: false, images: [], log: fonts.missing };
    }
    const images: RunImageView[] = [];
    const lines = [...lease.refused];
    const signal = this.haltedRuns.signal(key);
    let ok = true;
    for (const scheme of screenSchemes(screens)) {
      const outputs = this.outputs(input, `drawing-${input.name}`, sizes, scheme);
      const done = await this.renderer.render(
        {
          run: key,
          source: { htmlFile: input.htmlFile },
          sizes: outputs.map((item) => ({ ...item.size, output: item.output })),
          scheme,
          hosts: lease.allowed,
          fonts: fonts.files,
        },
        signal,
      );
      lines.push(done.log);
      ok &&= done.ok;
      if (done.ok) {
        images.push(...outputs.map((item) => this.view(input, 'drawing', input.name, item)));
      }
    }
    return { ok, images, log: lines.join('\n') };
  }

  private async renderPages(
    target: RenderTarget & CapturePagesInput,
    pages: ScreenPage[],
    app: Served,
  ): Promise<CaptureResult> {
    const signedIn = await signInOf(target.screens, { base: app.base, exec: app.exec, session: app.session });
    if (!signedIn.ok) {
      return { ok: false, images: [], log: [app.log(), signedIn.log].join('\n') };
    }
    const fonts = fontFiles(target.tree, target.fonts);
    if ('missing' in fonts) {
      return { ok: false, images: [], log: [app.log(), fonts.missing].join('\n') };
    }
    const images: RunImageView[] = [];
    const lines = [app.log(), signedIn.log];
    const signal = this.haltedRuns.signal(target.key);
    let ok = true;
    const from = target.version ? `, screens read from ${target.version}` : '';
    for (const page of pages) {
      const answers =
        (page.answers ?? []).length > 0 ? statedAnswers(page, target.basePages, target.named ?? []) : null;
      for (const scheme of screenSchemes(target.screens)) {
        const outputs = this.outputs(target, page.name, page.sizes, scheme);
        const done = await this.renderer.render(
          {
            run: target.key,
            source: { url: new URL(page.path, app.base).toString() },
            sizes: outputs.map((item) => ({ ...item.size, output: item.output })),
            scheme,
            hosts: [app.address, ...target.extra],
            fonts: fonts.files,
            ...(signedIn.form ? { signIn: signedIn.form } : {}),
            ...(signedIn.session ? { session: signedIn.session } : {}),
            ...(answers ? { answers } : {}),
          },
          signal,
        );
        lines.push(`${page.name}, ${scheme}${from}: ${done.log}`);
        ok &&= done.ok;
        if (done.ok) {
          images.push(...outputs.map((item) => this.view(target, 'screenshot', page.name, item)));
        }
      }
    }
    return { ok, images, log: lines.join('\n') };
  }

  /** The PNG each size is written to in a scheme: `<images>/<step>/<round>/<name>-<width>x<height>-<scheme>.png`. */
  private outputs(
    at: { key: string; step: string; round: string },
    name: string,
    sizes: { width: number; height: number }[],
    scheme: ColorScheme,
  ): { size: { width: number; height: number }; scheme: ColorScheme; file: string; output: string }[] {
    return sizes.map((size) => {
      const file = `${name}-${size.width}x${size.height}-${scheme}.png`;
      return { size, scheme, file, output: join(imagesDir(this.config, at.key), at.step, at.round, file) };
    });
  }

  private view(
    at: { key: string; step: string; round: string },
    kind: RunImageView['kind'],
    screen: string,
    item: { size: { width: number; height: number }; scheme: ColorScheme; file: string },
  ): RunImageView {
    return {
      step: at.step,
      round: at.round,
      kind,
      screen,
      width: item.size.width,
      height: item.size.height,
      scheme: item.scheme,
      path: fileRoute(at.key, 'images', `${at.step}/${at.round}/${item.file}`),
    };
  }
}
