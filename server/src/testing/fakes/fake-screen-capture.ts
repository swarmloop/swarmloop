import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { AppConfig } from '../../config/env/env';
import { fileRoute, type ColorScheme, type RunImageView } from '../../contract/documents/run-files';
import { DEFAULT_SIZES, screenSchemes } from '../../environment/project/sections/screens-schema';
import { imagesDir } from '../../history/files/run-paths';
import { pngOf } from '../png';
import type { EnvironmentConfig } from '../../environment/image/manifest-types';
import type {
  CapturePagesInput,
  CaptureResult,
  RenderDrawingInput,
  ScreenCapture,
} from '../../steps/shared/screens/screen-capture';

/** Writes small PNGs where the real renderer would, and records the calls it got. */
export class FakeScreenCapture implements ScreenCapture {
  readonly pageCalls: CapturePagesInput[] = [];
  readonly drawingCalls: RenderDrawingInput[] = [];
  /** A log that makes the next captures fail, or null. */
  failWith: string | null = null;
  /** A log that makes the next captures fail because their services did not build or start, or null. */
  failWithServices: string | null = null;

  constructor(private readonly config: AppConfig) {}

  capturePages(input: CapturePagesInput): Promise<CaptureResult> {
    this.pageCalls.push(input);
    const pages = (input.environment.screens?.pages ?? []).filter((page) => input.pages.includes(page.name));
    const schemes = screenSchemes(input.environment.screens);
    const wanted = pages.flatMap((page) =>
      page.sizes.flatMap((size) => schemes.map((scheme) => ({ screen: page.name, ...size, scheme }))),
    );
    return Promise.resolve(this.write(input, 'screenshot', '', wanted));
  }

  renderDrawing(input: RenderDrawingInput): Promise<CaptureResult> {
    this.drawingCalls.push(input);
    const sizes = this.sizesOf(input.environment, input.page, input.name);
    return Promise.resolve(this.write(input, 'drawing', 'drawing-', sizes));
  }

  /** Each size of the page, or the default sizes, in each scheme of the screens, for an image named `screen`. */
  private sizesOf(
    environment: EnvironmentConfig,
    page: string,
    screen: string,
  ): { screen: string; width: number; height: number; scheme: ColorScheme }[] {
    const sizes = environment.screens?.pages.find((candidate) => candidate.name === page)?.sizes ?? DEFAULT_SIZES;
    const schemes = screenSchemes(environment.screens);
    return sizes.flatMap((size) => schemes.map((scheme) => ({ screen, ...size, scheme })));
  }

  private write(
    input: { key: string; step: string; round: string },
    kind: RunImageView['kind'],
    prefix: string,
    wanted: { screen: string; width: number; height: number; scheme: ColorScheme }[],
  ): CaptureResult {
    if (this.failWithServices !== null) {
      return { ok: false, images: [], log: this.failWithServices, servicesFailed: true };
    }
    if (this.failWith !== null) {
      return { ok: false, images: [], log: this.failWith };
    }
    const folder = join(imagesDir(this.config, input.key), input.step, input.round);
    mkdirSync(folder, { recursive: true });
    const images = wanted.map(({ screen, width, height, scheme }) => {
      const name = `${prefix}${screen}-${width}x${height}-${scheme}.png`;
      writeFileSync(join(folder, name), pngOf(width, height));
      return {
        step: input.step,
        round: input.round,
        kind,
        screen,
        width,
        height,
        scheme,
        path: fileRoute(input.key, 'images', `${input.step}/${input.round}/${name}`),
      };
    });
    return { ok: true, images, log: `rendered ${images.length} image(s)` };
  }
}
