import { readdir } from 'fs/promises';
import { join } from 'path';
import type { AppConfig } from '../../config/env/env';
import { fileRoute, type RunImageKind, type RunImageView } from '../../contract/documents/run-files';
import { imagesDir } from './run-paths';

const IMAGE_NAME = /^(?:(mockup|reference|drawing)-)?(.+)-(\d+)x(\d+)(?:-(light|dark))?\.png$/;

async function folders(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function pngs(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

/**
 * The pictures under a run's images folder, `<step>/<round>/<name>.png`, with the route of each. The name tells the
 * screen, its size, its colour scheme and its kind: `mockup-`, `reference-` and `drawing-` prefixes, else a screenshot. A name
 * without a scheme is a light picture of an older run. Other files are not pictures.
 */
export async function listRunImages(config: AppConfig, key: string): Promise<RunImageView[]> {
  const base = imagesDir(config, key);
  const images: RunImageView[] = [];
  for (const step of await folders(base)) {
    for (const round of await folders(join(base, step))) {
      for (const file of await pngs(join(base, step, round))) {
        const named = IMAGE_NAME.exec(file);
        if (!named) continue;
        images.push({
          step,
          round,
          kind: (named[1] as RunImageKind | undefined) ?? 'screenshot',
          screen: named[2],
          width: Number(named[3]),
          height: Number(named[4]),
          scheme: named[5] === 'dark' ? 'dark' : 'light',
          path: fileRoute(key, 'images', `${step}/${round}/${file}`),
        });
      }
    }
  }
  return images;
}
