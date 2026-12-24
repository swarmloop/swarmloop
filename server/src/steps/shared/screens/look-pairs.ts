import type { AppConfig } from '../../../config/env/env';
import type { LookPage } from './look-judgement';
import { pageScreenshotPath, stateScreenshotPath } from './look-screenshots';

/** A render of a look with the screenshot it is held against: an agent-side path, or null when the file is missing. */
type LookRender = LookPage['renders'][number] & { screenshot?: string | null };

/** A look whose renders carry the screenshot each is held against. */
export interface PairedLook extends Omit<LookPage, 'renders'> {
  renders: LookRender[];
}

/** What a look line says when its render has no screenshot in the latest checks round. */
export const NO_SCREENSHOT = 'no screenshot in the latest checks round';

/** The screenshot of a render: a state's from the check files, or else the page's from the newest checks round. */
async function screenshotOf(config: AppConfig, key: string, page: string, render: LookRender): Promise<string | null> {
  const size = { page, width: render.width, height: render.height, scheme: render.scheme };
  return render.state === undefined
    ? pageScreenshotPath(config, key, size)
    : stateScreenshotPath(config, key, { ...size, state: render.state });
}

/** Each look with the screenshot each of its renders is held against. */
export async function pairedLooks(config: AppConfig, key: string, looks: LookPage[]): Promise<PairedLook[]> {
  return Promise.all(
    looks.map(async (look) => ({
      ...look,
      renders: await Promise.all(
        look.renders.map(async (render) => ({
          ...render,
          screenshot: await screenshotOf(config, key, look.page, render),
        })),
      ),
    })),
  );
}

/** The name of a render in a look line: its page, its state when it has one, its size and its scheme. */
export function lookLabel(page: string, render: LookPage['renders'][number]): string {
  const state = render.state === undefined ? [] : [render.state];
  return [page, ...state, `${render.width}x${render.height}`, render.scheme].join(', ');
}
