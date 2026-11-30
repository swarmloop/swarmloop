import { Injectable } from '@nestjs/common';
import { realpathSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { basename, dirname, join, sep } from 'path';
import { AppConfig } from '../../config/env/env';
import { agentFor } from '../../config/agents/agents';
import { fileRoute, type RunImageView } from '../../contract/documents/run-files';
import { Clock } from '../../core/clock';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { mountsForStep } from '../../git/repo-names';
import { imagesDir, root } from '../../history/files/run-paths';
import { RunRepository } from '../../history/runs/run.repository';
import { CheckNetworks } from '../../sandbox/containers/check-network';
import { hostRefusal } from '../../sandbox/launch/hosts';
import { RendererClient } from '../../sandbox/render/renderer-client';
import { SandboxService } from '../../sandbox/sandbox.service';
import type { CapturePagesInput, CaptureResult, RenderMockupInput, ScreenCapture } from './capture-types';
import { EnvironmentService } from '../environment.service';
import type { PreparedEnvironment } from '../project/types';
import type { ShellInput } from '../project/shell-launch';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { ScreenPage, ScreensConfig } from '../image/manifest-types';
import { serveOn, type Served } from './serve-container';
import { signInOf } from './sign-in';

/** The sizes of a mockup of a screen that has no page yet. */
const DEFAULT_SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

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

/** A file of the worktree by its repository path: null when it is missing or leads out of the worktree. */
function inside(tree: string, file: string): string | null {
  try {
    const base = realpathSync(tree);
    const real = realpathSync(join(tree, file));
    return real.startsWith(`${base}${sep}`) ? real : null;
  } catch {
    return null;
  }
}

/** The hosts of `screens.hosts` that PROJECT_HOSTS_ALLOW and the host rules let a page reach, and the log of the rest. */
function leaseHosts(hosts: string[] | undefined, origins: readonly string[]): { allowed: string[]; refused: string[] } {
  const allowed: string[] = [];
  const refused: string[] = [];
  for (const host of hosts ?? []) {
    const reason = hostRefusal(host, 'agent', origins);
    if (reason === null) {
      allowed.push(host);
    } else {
      refused.push(`refused host ${host}: it ${reason}`);
    }
  }
  return { allowed, refused };
}

/** Renders the pages and mockups of a project through the one renderer; the pages are served from its check image on a network of their own. */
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
  ) {}

  async capturePages(input: CapturePagesInput): Promise<CaptureResult> {
    return this.kept(input, 'pages', await this.pagesOf(input));
  }

  async renderMockup(input: RenderMockupInput): Promise<CaptureResult> {
    return this.kept(input, `${input.kind}-${input.screen}`, await this.mockupOf(input));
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
        },
        (app) => this.renderPages(target, pages, app),
      ),
    );
    if (!served.ok) {
      return { ok: false, images: [], log: [...unknownLine, ...lease.refused, served.log].join('\n') };
    }
    return { ...served.value, log: [...unknownLine, ...lease.refused, served.value.log].join('\n') };
  }

  /** The mounts, the launch place and the check image of a capture: a run's own, or a checkout's with no run. */
  private async seatOf(input: CapturePagesInput): Promise<{
    mounts: SandboxMount[];
    place: ShellInput & { runtime: RuntimeName };
    prepared: PreparedEnvironment | null;
  }> {
    const { key, tree } = input;
    if (input.detached) {
      const mounts = [{ hostPath: tree, containerPath: '/work' }];
      const place = { key, step: input.step, mounts, runtime: agentFor(this.config.env, null, 'implement').runtime };
      return { mounts, place, prepared: await this.environments.detachedImage(place) };
    }
    const run = await this.runs.findRun(key);
    if (!run) {
      throw new SwarmloopError(`${key} is not a run: no screens to capture`);
    }
    const mounts = mountsForStep(root(this.config), key, [basename(tree)], run.targetPath);
    const place = { run, key, step: input.step, mounts, runtime: agentFor(this.config.env, run, 'implement').runtime };
    return { mounts, place, prepared: await this.environments.checkImage({ ...place, run }) };
  }

  private async mockupOf(input: RenderMockupInput): Promise<CaptureResult> {
    const { key, tree, screen } = input;
    const screens = input.environment.screens;
    const html = inside(tree, input.html);
    if (!html) {
      return { ok: false, images: [], log: `${input.html} is not a file of the worktree` };
    }
    const sizes = screens?.pages.find((page) => page.name === screen)?.sizes ?? DEFAULT_SIZES;
    const lease = leaseHosts(screens?.hosts, []);
    const fonts = this.fontFiles(tree, screens?.fonts ?? []);
    if ('missing' in fonts) {
      return { ok: false, images: [], log: fonts.missing };
    }
    const outputs = this.outputs(input, `${input.kind}-${screen}`, sizes);
    const done = await this.renderer.render({
      run: key,
      source: { htmlFile: html },
      sizes: outputs.map((item) => ({ ...item.size, output: item.output })),
      hosts: lease.allowed,
      fonts: fonts.files,
    });
    const images = done.ok ? outputs.map((item) => this.view(input, input.kind, screen, item)) : [];
    return { ok: done.ok, images, log: [...lease.refused, done.log].join('\n') };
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
    const fonts = this.fontFiles(target.tree, target.fonts);
    if ('missing' in fonts) {
      return { ok: false, images: [], log: [app.log(), fonts.missing].join('\n') };
    }
    const images: RunImageView[] = [];
    const lines = [app.log(), signedIn.log];
    let ok = true;
    for (const page of pages) {
      const outputs = this.outputs(target, page.name, page.sizes);
      const done = await this.renderer.render({
        run: target.key,
        source: { url: new URL(page.path, app.base).toString() },
        sizes: outputs.map((item) => ({ ...item.size, output: item.output })),
        hosts: [app.address, ...target.extra],
        fonts: fonts.files,
        ...(signedIn.form ? { signIn: signedIn.form } : {}),
        ...(signedIn.session ? { session: signedIn.session } : {}),
      });
      lines.push(`${page.name}: ${done.log}`);
      ok &&= done.ok;
      if (done.ok) {
        images.push(...outputs.map((item) => this.view(target, 'screenshot', page.name, item)));
      }
    }
    return { ok, images, log: lines.join('\n') };
  }

  private fontFiles(tree: string, fonts: string[]): { files: string[] } | { missing: string } {
    const files: string[] = [];
    for (const font of fonts) {
      const found = inside(tree, font);
      if (!found) {
        return { missing: `font file ${font} is not a file of the worktree` };
      }
      files.push(found);
    }
    return { files };
  }

  /** The PNG each size is written to: `<images>/<step>/<round>/<name>-<width>x<height>.png`. */
  private outputs(
    at: { key: string; step: string; round: string },
    name: string,
    sizes: { width: number; height: number }[],
  ): { size: { width: number; height: number }; file: string; output: string }[] {
    return sizes.map((size) => {
      const file = `${name}-${size.width}x${size.height}.png`;
      return { size, file, output: join(imagesDir(this.config, at.key), at.step, at.round, file) };
    });
  }

  private view(
    at: { key: string; step: string; round: string },
    kind: RunImageView['kind'],
    screen: string,
    item: { size: { width: number; height: number }; file: string },
  ): RunImageView {
    return {
      step: at.step,
      round: at.round,
      kind,
      screen,
      width: item.size.width,
      height: item.size.height,
      path: fileRoute(at.key, 'images', `${at.step}/${at.round}/${item.file}`),
    };
  }
}
