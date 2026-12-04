import { mkdir, readFile, writeFile } from 'fs/promises';
import { basename, dirname } from 'path';
import { chromium } from 'playwright-core';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { RENDER_PROXY_URL, type Egress } from '../containers/egress';
import { loadingFailure, type BusyPage } from './busy-page';
import { CdpRelay } from './cdp-relay';
import { missingFonts, type FontFace } from './font-check';
import { watchLoadAnswers, type LoadPage } from './load-answers';
import { submitSignIn, type SignInForm, type SignInPage, type StorageState } from './sign-in-form';
import { RendererUnavailable } from './renderer-unavailable';
import { makeSteady, steadyContextOptions } from './steady-page';
import { checkTarget } from './target-check';

/** The part of a browser page the client uses. A fake of it stands in for Chromium in specs. */
interface RenderPage extends SignInPage, LoadPage, BusyPage {
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  goto(url: string, options: { waitUntil: 'load' | 'networkidle' }): Promise<unknown>;
  setContent(html: string, options: { waitUntil: 'load' }): Promise<void>;
  evaluate(script: () => Promise<FontFace[]>): Promise<FontFace[]>;
  screenshot(options: { fullPage: boolean; type: 'png' }): Promise<Buffer>;
  close(): Promise<void>;
}

/** A DevTools session of one page: enough to ask the browser for the page's target. */
interface RenderCdpSession {
  send(method: 'Target.getTargetInfo'): Promise<{ targetInfo: { browserContextId?: string } }>;
  detach(): Promise<void>;
}

interface RenderRoute {
  request(): { url(): string };
  fulfill(options: { path: string }): Promise<void>;
}

interface RenderContext {
  route(matcher: (url: URL) => boolean, handler: (route: RenderRoute) => Promise<void>): Promise<unknown>;
  newPage(): Promise<RenderPage>;
  clock: { install(options: { time: string }): Promise<unknown> };
  addInitScript(script: string): Promise<unknown>;
  newCDPSession(page: object): Promise<RenderCdpSession>;
  close(): Promise<void>;
}

export interface RenderBrowser {
  isConnected(): boolean;
  newContext(options: {
    proxy: { server: string; username: string; password: string };
    /** A browser session saved earlier: cookies and local storage. */
    storageState?: StorageState;
    reducedMotion: 'reduce';
    timezoneId: string;
  }): Promise<RenderContext>;
  close(): Promise<void>;
}

type ConnectBrowser = (cdpUrl: string) => Promise<RenderBrowser>;

export interface RenderRequest {
  /** The run the requests of this call are logged for. */
  run: string;
  /** A page to open, or an HTML file whose text is the page. */
  source: { url: string } | { htmlFile: string };
  /** One PNG per size, written at its output path. */
  sizes: { width: number; height: number; output: string }[];
  /** The hosts the page may reach: the lease. */
  hosts: string[];
  /** Font files of the repository, served for the requests that ask for a file of the same name. */
  fonts: string[];
  /** A form to fill and submit before the first size, so the pages are rendered signed in. */
  signIn?: SignInForm;
  /** A saved browser session the context starts with. */
  session?: StorageState;
}

/** What a check's browser context needs: the lease's hosts, the fonts and the sign-in. */
interface CheckBrowserRequest {
  run: string;
  hosts: string[];
  fonts: string[];
  signIn?: SignInForm;
  session?: StorageState;
}

interface RenderResult {
  /** False when the page rendered and failed; the log says why. */
  ok: boolean;
  log: string;
}

interface Lease {
  username: string;
  password: string;
}

const defaultConnect: ConnectBrowser = (cdpUrl) => chromium.connectOverCDP(cdpUrl);

/** Waits until the faces the page asked for settled, then reports each declared face's own status. */
async function declaredFaces(): Promise<FontFace[]> {
  await document.fonts.ready;
  const unquoted = (family: string): string => family.replace(/^["']|["']$/g, '');
  // A face whose source names no file (a `local()` fallback, as next/font declares) is not something the project ships.
  const local = new Set<string>();
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (rule instanceof CSSFontFaceRule && !rule.style.getPropertyValue('src').includes('url(')) {
          local.add(unquoted(rule.style.getPropertyValue('font-family')));
        }
      }
    } catch {
      // A sheet of another origin cannot be read; its faces are judged by their status alone.
    }
  }
  return [...document.fonts].map((face) => ({
    family: face.family,
    status: face.status,
    local: local.has(unquoted(face.family)),
  }));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The one way to get a picture: a long-lived Chromium reached over CDP, a new context per call whose only way out is
 * the egress proxy under a lease of its own. Only the screen capture calls it.
 */
export class RendererClient {
  /** Why the last attempt to reach the renderer failed; null while the last one went through. */
  private failure: string | null = null;

  constructor(
    private readonly deps: {
      cdpUrl: string;
      /** The egress proxy, or null when SANDBOX_EGRESS=open. */
      egress: () => Egress | null;
      connect?: ConnectBrowser;
      /** Opens the relay of a check's context; CdpRelay.open unless a spec stands in. */
      openRelay?: typeof CdpRelay.open;
    },
  ) {}

  /**
   * Whether the renderer, once it did not answer, still does not: its words, or null when it answers or never failed.
   * A run that waits on the outage tries the renderer here, so it starts nothing while the renderer is down.
   */
  async stillDown(): Promise<string | null> {
    if (this.failure === null) {
      return null;
    }
    try {
      const browser = await this.connect();
      await browser.close().catch(() => undefined);
    } catch (error) {
      return error instanceof RendererUnavailable ? error.detail : messageOf(error);
    }
    return null;
  }

  async render(request: RenderRequest): Promise<RenderResult> {
    const egress = this.deps.egress();
    if (!egress) {
      throw new SwarmloopError('the renderer needs the egress proxy: set SANDBOX_EGRESS to proxy');
    }
    const urls = [
      ...('url' in request.source ? [request.source.url] : []),
      ...(request.signIn ? [request.signIn.url] : []),
    ];
    for (const url of urls) {
      const target = checkTarget(url, request.hosts);
      if (!target.ok) {
        return { ok: false, log: `refused before rendering: ${target.reason}` };
      }
    }
    const lease = await egress.leaseByCredentials({ hosts: request.hosts, run: request.run });
    let outcome: RenderResult;
    let requests = '';
    try {
      outcome = await this.capture(lease, request);
    } finally {
      requests = lease.release();
    }
    return {
      ok: outcome.ok,
      log: requests === '' ? outcome.log : `${outcome.log}\nrequests of the render:\n${requests}`,
    };
  }

  /**
   * Gives `use` the address of a browser context of its own on the renderer, signed in and steady, under a lease of its
   * own. The relay, the context, the browser handle and the lease end before the call returns.
   */
  async openCheckBrowser<T>(
    request: CheckBrowserRequest,
    use: (browser: { target: string }) => Promise<T>,
  ): Promise<T> {
    const egress = this.deps.egress();
    if (!egress) {
      throw new SwarmloopError('the renderer needs the egress proxy: set SANDBOX_EGRESS to proxy');
    }
    const lease = await egress.leaseByCredentials({ hosts: request.hosts, run: request.run });
    try {
      const browser = await this.connect();
      try {
        const { context, contextId } = await this.prepareCheckContext(browser, lease, request);
        try {
          const relay = await (this.deps.openRelay ?? CdpRelay.open)({
            browserUrl: this.deps.cdpUrl,
            contextId,
            allowFrom: new URL(RENDER_PROXY_URL).hostname,
          });
          try {
            return await use({ target: relay.target });
          } finally {
            await relay.close().catch(() => undefined);
          }
        } finally {
          await context.close().catch(() => undefined);
        }
      } finally {
        await browser.close().catch(() => undefined);
      }
    } finally {
      lease.release();
    }
  }

  /**
   * A signed-in steady context and its id. A browser that went away on the way is an outage, as in a capture; the
   * context is closed when it cannot be made ready.
   */
  private async prepareCheckContext(
    browser: RenderBrowser,
    lease: Lease,
    request: CheckBrowserRequest,
  ): Promise<{ context: RenderContext; contextId: string }> {
    let context: RenderContext | undefined;
    try {
      context = await newSteadyContext(browser, lease, request);
      if (request.signIn) {
        const page = await context.newPage();
        await submitSignIn(page, request.signIn);
        await page.close();
      }
      return { context, contextId: await contextIdOf(context) };
    } catch (error) {
      await context?.close().catch(() => undefined);
      throw browser.isConnected() ? error : this.down(`the browser went away: ${messageOf(error)}`);
    }
  }

  /** A connection to the renderer's browser, or the outage that says why there is none. */
  private async connect(): Promise<RenderBrowser> {
    try {
      const browser = await (this.deps.connect ?? defaultConnect)(this.deps.cdpUrl);
      this.failure = null;
      return browser;
    } catch (error) {
      throw this.down(`${this.deps.cdpUrl}: ${messageOf(error)}`);
    }
  }

  private down(detail: string): RendererUnavailable {
    this.failure = detail;
    return new RendererUnavailable(detail);
  }

  private async capture(lease: Lease, request: RenderRequest): Promise<RenderResult> {
    const browser = await this.connect();
    try {
      return await this.inContext(browser, lease, request);
    } catch (error) {
      if (!browser.isConnected()) {
        throw this.down(`the browser went away: ${messageOf(error)}`);
      }
      return { ok: false, log: `the page failed: ${messageOf(error)}` };
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  private async inContext(browser: RenderBrowser, lease: Lease, request: RenderRequest): Promise<RenderResult> {
    const context = await newSteadyContext(browser, lease, request);
    try {
      const page = await context.newPage();
      const lines: string[] = [];
      if (request.signIn) {
        await submitSignIn(page, request.signIn);
      }
      for (const size of request.sizes) {
        await page.setViewportSize({ width: size.width, height: size.height });
        const watch = 'url' in request.source ? watchLoadAnswers(page, new URL(request.source.url).origin) : null;
        await open(page, request.source);
        const unanswered = (await watch?.failures()) ?? [];
        if (unanswered.length > 0) {
          return { ok: false, log: unanswered.join('\n') };
        }
        const loading = 'url' in request.source ? await loadingFailure(page, size) : null;
        if (loading) {
          return { ok: false, log: loading };
        }
        const missing = missingFonts(await page.evaluate(declaredFaces));
        if (missing.length > 0) {
          return { ok: false, log: `font did not load: ${missing.join(', ')} (at ${size.width}x${size.height})` };
        }
        await mkdir(dirname(size.output), { recursive: true });
        await writeFile(size.output, await page.screenshot({ fullPage: true, type: 'png' }));
        lines.push(`${size.width}x${size.height} written to ${size.output}`);
      }
      return { ok: true, log: lines.join('\n') };
    } finally {
      await context.close().catch(() => undefined);
    }
  }
}

/** A context behind the lease's proxy with the steady settings and the repository's fonts. */
async function newSteadyContext(
  browser: RenderBrowser,
  lease: Lease,
  request: { fonts: string[]; session?: StorageState },
): Promise<RenderContext> {
  const context = await browser.newContext({
    proxy: { server: RENDER_PROXY_URL, username: lease.username, password: lease.password },
    ...(request.session ? { storageState: request.session } : {}),
    ...steadyContextOptions,
  });
  try {
    await makeSteady(context);
    await serveFonts(context, request.fonts);
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
  return context;
}

/** The id the browser gives the context, read from the target of a page of it. */
async function contextIdOf(context: RenderContext): Promise<string> {
  const page = await context.newPage();
  try {
    const session = await context.newCDPSession(page);
    const { targetInfo } = await session.send('Target.getTargetInfo');
    await session.detach().catch(() => undefined);
    if (!targetInfo.browserContextId) {
      throw new SwarmloopError('the renderer gave no browser context id for the check');
    }
    return targetInfo.browserContextId;
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function open(page: RenderPage, source: RenderRequest['source']): Promise<void> {
  if ('url' in source) {
    await page.goto(source.url, { waitUntil: 'networkidle' });
    return;
  }
  await page.setContent(await readFile(source.htmlFile, 'utf8'), { waitUntil: 'load' });
}

/** A request for a file named like one of the repository's font files is answered from that file. */
async function serveFonts(context: RenderContext, fonts: string[]): Promise<void> {
  if (fonts.length === 0) {
    return;
  }
  const byName = new Map(fonts.map((file) => [basename(file), file]));
  const nameOf = (url: URL): string => basename(decodeURIComponent(url.pathname));
  await context.route(
    (url) => byName.has(nameOf(url)),
    (route) => route.fulfill({ path: byName.get(nameOf(new URL(route.request().url()))) ?? '' }),
  );
}
