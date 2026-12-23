import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { crc32, deflateSync } from 'zlib';
import type { AppConfig } from '../../config/env/env';
import { fileRoute, type ColorScheme, type RunImageView } from '../../contract/documents/run-files';
import { screenSchemes } from '../../environment/project/screens-schema';
import { imagesDir } from '../../history/files/run-paths';
import type { EnvironmentConfig } from '../../environment/image/manifest-types';
import type {
  CapturePagesInput,
  CaptureResult,
  RenderDrawingInput,
  RenderMockupInput,
  ScreenCapture,
} from '../../steps/shared/screens/screen-capture';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DEFAULT_SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

/** A grey PNG of the asked size: a valid file that compresses to a few hundred bytes. */
function pngOf(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let row = 0; row < height; row++) {
    rows[row * (width + 1)] = 0;
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Writes small PNGs where the real renderer would, and records the calls it got. */
export class FakeScreenCapture implements ScreenCapture {
  readonly pageCalls: CapturePagesInput[] = [];
  readonly mockupCalls: RenderMockupInput[] = [];
  readonly drawingCalls: RenderDrawingInput[] = [];
  /** A log that makes the next captures fail, or null. */
  failWith: string | null = null;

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

  renderMockup(input: RenderMockupInput): Promise<CaptureResult> {
    this.mockupCalls.push(input);
    const sizes = this.sizesOf(input.environment, input.screen, input.screen);
    return Promise.resolve(this.write(input, input.kind, `${input.kind}-`, sizes));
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
