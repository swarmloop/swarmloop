import type { ScreenPage, ScreensConfig } from '../../../environment/image/manifest-types';

/** The pages of the project's screens that a run checks, from the names its brief asked for: in config order, none without screens. */
export function checkedPages(screens: ScreensConfig | undefined, names: string[]): ScreenPage[] {
  return (screens?.pages ?? []).filter((page) => names.includes(page.name));
}
