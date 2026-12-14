import type { Browser, BrowserContext } from '@playwright/test';

/**
 * The owner of the browser contexts one worker opens. A worker closes no context while its tests run and closes every
 * context it opened once, at its end: outside a swarmloop check a connection's default context holds the other workers'
 * pages, and Playwright starts trace recording on every context of a worker at the start of each test, so a context
 * that one worker closes while another worker starts a test fails that start.
 */
export class WorkerTargets {
  private readonly opened: BrowserContext[] = [];

  constructor(private readonly browser: Pick<Browser, 'newContext'>) {}

  async newContext(options: Parameters<Browser['newContext']>[0]): Promise<BrowserContext> {
    const context = await this.browser.newContext(options);
    this.opened.push(context);
    return context;
  }

  /**
   * Closes every context it opened, one after another in the order they were opened, then forgets them. A context whose
   * browser is no longer connected is gone already (the worker's connection is closed first when its start ran out of
   * time), so a close that fails there is not an error.
   */
  async closeAll(): Promise<void> {
    for (const context of this.opened.splice(0)) {
      try {
        await context.close();
      } catch (error) {
        if (context.browser()?.isConnected() !== false) throw error;
      }
    }
  }
}
