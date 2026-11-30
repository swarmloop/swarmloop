import { Inject, Injectable } from '@nestjs/common';
import { SCREEN_CAPTURE, type CaptureResult, type ScreenCapture } from '../steps/shared/screens/screen-capture';
import { repositoryScreens } from '../steps/shared/screens/repository-screens';

/** The key under which a capture of a checkout with no run keeps its images. */
const CAPTURE_KEY = 'capture-cli';

/** Captures the screen pages a repository names, with no run: the same ScreenCapture every step calls. */
@Injectable()
export class RepositoryCapture {
  constructor(@Inject(SCREEN_CAPTURE) private readonly capture: ScreenCapture) {}

  /** `names` picks pages; with none, every page of the repository. */
  async capturePages(path: string, names: string[] = []): Promise<CaptureResult> {
    const found = await repositoryScreens(path);
    if (!found) {
      return { ok: false, images: [], log: `the repository names no screens: ${path}` };
    }
    return this.capture.capturePages({
      key: CAPTURE_KEY,
      step: 'checks',
      round: '1',
      environment: found.environment,
      tree: path,
      pages: names.length > 0 ? names : found.pages,
      detached: true,
    });
  }
}
