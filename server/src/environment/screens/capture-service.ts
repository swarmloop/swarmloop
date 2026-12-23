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
import type {
  CaptureInput,
  CapturePagesInput,
  CaptureResult,
  RenderDrawingInput,
  RenderMockupInput,
  ScreenCapture,
} from './capture-types';
import { EnvironmentService } from '../environment.service';
import type { PreparedEnvironment } from '../project/types';
import { screenSchemes } from '../project/screens-schema';
import type { ShellInput } from '../project/shell-launch';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { ScreenPage, ScreensConfig } from '../image/manifest-types';
import { fontFiles } from './font-files';
import { inside } from './worktree-path';
import { leaseHosts } from './lease-hosts';
import { serveOn, type Served } from './serve-container';
import { signInOf } from './sign-in';

/** The sizes of a mockup or a drawing of a screen that has no page yet. */
const DEFAULT_SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

/** The HTML file one render draws, the page whose sizes it takes and the name of its images. */
interface HtmlSource {
  htmlFile: string;
  page: string;
  kind: 'mockup' | 'reference' | 'drawing';
  name: string;
}

interface RenderTarget {
  key: string;
  step: string;
  round: string;
  tree: string;
  screens: ScreensConfig;
  /** The hosts the pages may reach besides the app itself. */
  extra: string[];
  fonts: string[];
}

/**
 * Renders the pages of a project through the one renderer, and the HTML files of its worktree and of its run's folder
 * as pictures; the pages are served from its check image on a network of their own.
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
  ) {}

  async capturePages(input: CapturePagesInput): Promise<CaptureResult> {
    return this.kept(input, 'pages', await this.pagesOf(input));
  }

  async renderMockup(input: RenderMockupInput): Promise<CaptureResult> {
    return this.kept(input, `${input.kind}-${input.screen}`, await this.mockupOf(input));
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
    const { mounts, place, prepared } = await this.seatOf(input);
    const mount = mounts[0];
    if (!prepared || !mount) {
      return {
        ok: false,
        images: [],
        log: [...unknownLine, 'no repository of the run describes an image to serve the pages from'].join('\n'),
      };
    }
    const lease = leaseHosts(screens.hosts, prepared.origins ?? []);
    const target = { ...input, screens, extra: lease.allowed, fonts: screens.fonts ?? [] };
    const served = await this.networks.withNetwork(key, place.runtime, (network) =>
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
        },
        (app) => this.renderPages(target, pages, app),
      ),
    );
    if (!served.ok) {
      return { ok: false, images: [], log: [...unknownLine, ...lease.refused, served.log].join('\n') };
    }
    return { ...served.value, log: [...unknownLine, ...lease.refused, served.value.log].join('\n') };
  }

  /** The mounts, the launch place and the check image of a capture: a run's own. */
  private async seatOf(input: CapturePagesInput): Promise<{
    mounts: SandboxMount[];
    place: ShellInput & { runtime: RuntimeName };
    prepared: PreparedEnvironment | null;
  }> {
    const { key, tree } = input;
    const run = await this.runs.findRun(key);
    if (!run) {
      throw new SwarmloopError(`${key} is not a run: no screens to capture`);
    }
    const mounts = mountsForStep(root(this.config), key, [basename(tree)], run.targetPath);
    const place = { run, key, step: input.step, mounts, runtime: agentFor(this.config.env, run, 'implement').runtime };
    return { mounts, place, prepared: await this.environments.checkImage({ ...place, run }) };
  }

  private async mockupOf(input: RenderMockupInput): Promise<CaptureResult> {
    const html = inside(input.tree, input.html);
    if (!html) {
      return { ok: false, images: [], log: `${input.html} is not a file of the worktree` };
    }
    return this.htmlOf(input, { htmlFile: html, page: input.screen, kind: input.kind, name: input.screen });
  }

  /** Renders the HTML file of a drawing in the run's folder, as its page is drawn; the file is checked first. */
  private async drawingOf(input: RenderDrawingInput): Promise<CaptureResult> {
    const isFile = await stat(input.htmlFile).then(
      (info) => info.isFile(),
      () => false,
    );
    if (!isFile) {
      return { ok: false, images: [], log: `${input.htmlFile} is not a file` };
    }
    return this.htmlOf(input, { htmlFile: input.htmlFile, page: input.page, kind: 'drawing', name: input.name });
  }

  /**
   * Renders one HTML file at the sizes of its page, or the default sizes, in each scheme of the screens, with the fonts
   * of the worktree. Its PNGs are named `<kind>-<name>-<width>x<height>-<scheme>.png` and are the images of `name`.
   */
  private async htmlOf(input: CaptureInput, source: HtmlSource): Promise<CaptureResult> {
    const { key, tree, environment } = input;
    const screens = environment.screens;
    const sizes = screens?.pages.find((page) => page.name === source.page)?.sizes ?? DEFAULT_SIZES;
    const lease = leaseHosts(screens?.hosts, []);
    const fonts = fontFiles(tree, screens?.fonts ?? []);
    if ('missing' in fonts) {
      return { ok: false, images: [], log: fonts.missing };
    }
    const images: RunImageView[] = [];
    const lines = [...lease.refused];
    let ok = true;
    for (const scheme of screenSchemes(screens)) {
      const outputs = this.outputs(input, `${source.kind}-${source.name}`, sizes, scheme);
      const done = await this.renderer.render({
        run: key,
        source: { htmlFile: source.htmlFile },
        sizes: outputs.map((item) => ({ ...item.size, output: item.output })),
        scheme,
        hosts: lease.allowed,
        fonts: fonts.files,
      });
      lines.push(done.log);
      ok &&= done.ok;
      if (done.ok) {
        images.push(...outputs.map((item) => this.view(input, source.kind, source.name, item)));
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
    let ok = true;
    for (const page of pages) {
      for (const scheme of screenSchemes(target.screens)) {
        const outputs = this.outputs(target, page.name, page.sizes, scheme);
        const done = await this.renderer.render({
          run: target.key,
          source: { url: new URL(page.path, app.base).toString() },
          sizes: outputs.map((item) => ({ ...item.size, output: item.output })),
          scheme,
          hosts: [app.address, ...target.extra],
          fonts: fonts.files,
          ...(signedIn.form ? { signIn: signedIn.form } : {}),
          ...(signedIn.session ? { session: signedIn.session } : {}),
        });
        lines.push(`${page.name}, ${scheme}: ${done.log}`);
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
