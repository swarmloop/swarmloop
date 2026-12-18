import { readFile } from 'fs/promises';
import { join } from 'path';
import type { PlanMockup } from '../../../agent-result/definitions/plan/plan';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import { designFiles } from '../screens/design-files';

/**
 * The run's own writes before its branch exists: each drawn mockup of its stored plan, by the path the plan wrote it
 * to and with the HTML it stored, the removal of a mockup the plan names as removed and, for a page with an approved
 * picture (its mockup is the picture), the removal of its committed HTML, each as no content (`null`). Read from the stored plan, never from a name pattern. A project without
 * screens draws nothing, so it has none.
 */
export function ownWrites(
  environment: EnvironmentConfig | undefined,
  mockups: PlanMockup[],
  pictured: readonly string[] = [],
): ReadonlyMap<string, string | null> {
  const writes = new Map<string, string | null>();
  if (environment) {
    const files = designFiles(environment);
    for (const page of pictured) {
      writes.set(files.mockupPath(page), null);
    }
    for (const mockup of mockups) {
      writes.set(files.mockupPath(mockup.screen), mockup.change === 'removed' ? null : mockup.html);
    }
  }
  return writes;
}

/** What a run's plan wrote before its branch exists: its drawn mockups, and the pages with an approved picture. */
export interface PlanWrites {
  mockups: PlanMockup[];
  pictured: readonly string[];
}

/**
 * The mockup paths of the pages with an approved picture that a plan visit drew: the picture is now the page's mockup,
 * so what an earlier visit wrote there is no longer the plan's own write. Empty without screens.
 */
export function picturedDrawings(environment: EnvironmentConfig | undefined, writes: PlanWrites): string[] {
  if (!environment) {
    return [];
  }
  const drawn = new Set(writes.mockups.map((mockup) => mockup.screen));
  const files = designFiles(environment);
  return [...new Set(writes.pictured.filter((page) => drawn.has(page)))].map((page) => files.mockupPath(page));
}

/** The changed paths that are not the run's own writes: not planned, or planned and holding other content (a removal is content `null`). */
export async function foreignPaths(
  tree: string,
  paths: string[],
  own: ReadonlyMap<string, string | null>,
): Promise<string[]> {
  const foreign: string[] = [];
  for (const path of paths) {
    const html = own.get(path);
    if (html === undefined || (await readText(join(tree, path))) !== html) {
      foreign.push(path);
    }
  }
  return foreign;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}
