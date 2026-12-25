import { join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { settledPage } from '@contract/settled/page';

/** One state of a page that a person approved a picture of, at a size and in a colour scheme. */
interface Look {
  page: string;
  state: string;
  width: number;
  height: number;
  scheme: 'light' | 'dark';
}

/**
 * Saves the screenshot of an approved state of a page where the project's browser check keeps it, as
 * `looks/<page>/<state>-<width>x<height>-<scheme>.png` in its artifacts folder, so the run can hold it against the approved picture.
 * The page shows the state when this is called.
 */
export async function saveLook(page: Page, testInfo: TestInfo, look: Look): Promise<void> {
  // A state is saved as a person sees it on arrival: from the top, where the header and the left panel stand.
  await page.evaluate(() => window.scrollTo(0, 0));
  await settledPage(page);
  const name = `${look.state}-${look.width}x${look.height}-${look.scheme}.png`;
  await page.screenshot({ path: join(testInfo.project.outputDir, 'looks', look.page, name), fullPage: true });
}
