import type { ScreenPage, ScreensConfig } from '../../../environment/image/manifest-types';

function covers(path: string, file: string): boolean {
  const folder = path.replace(/\/+$/, '');
  return file === folder || file.startsWith(`${folder}/`);
}

/** The pages whose source paths contain any of the repository-relative files. None when the project names no screens. */
export function touchedPages(screens: ScreensConfig | undefined, files: string[]): ScreenPage[] {
  return (screens?.pages ?? []).filter((page) => page.paths.some((path) => files.some((file) => covers(path, file))));
}
