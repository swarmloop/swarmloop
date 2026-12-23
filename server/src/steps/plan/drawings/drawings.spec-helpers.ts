import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { attachmentsDir } from '../../../history/files/run-paths';
import { FakeScreenCapture } from '../../../testing/fakes/fake-screen-capture';
import { ARTIFACTS } from '../../contract/artifacts';
import type { DrawingRender } from './draw';

export const DRAWINGS_ENVIRONMENT: EnvironmentConfig = {
  source: '.swarmloop.json',
  cache: [],
  checks: [],
  screens: {
    serve: 'npm start',
    url: 'http://localhost:3000',
    schemes: ['light', 'dark'],
    pages: [
      {
        name: 'overview',
        path: '/',
        sizes: [
          { width: 20, height: 10 },
          { width: 390, height: 844 },
        ],
      },
      { name: 'settings', path: '/settings', sizes: [{ width: 20, height: 10 }] },
    ],
  },
  design: { rules: 'DESIGN.md', approval: 'person', mockups: 'design/mockups/' },
};

/** A render of one round against a temporary run root and the fake renderer; `remove` deletes the folder. */
export function drawingRenderIn(): {
  render: DrawingRender;
  capture: FakeScreenCapture;
  config: AppConfig;
  root: string;
  remove: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-drawings-'));
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
  const capture = new FakeScreenCapture(config);
  const render = {
    capture,
    config,
    key: 'PROJ-1',
    round: '7',
    environment: DRAWINGS_ENVIRONMENT,
    tree: join(root, 'worktree'),
  };
  return { render, capture, config, root, remove: () => rmSync(root, { recursive: true, force: true }) };
}

/** An epic and its part, as the approved looks of a run see them. */
export const EPIC_RUN = { id: 1, key: 'EPIC-1', parentRunId: null } as RunEntity;
export const PART_RUN = { id: 2, key: 'EPIC-1-a', parentRunId: 1 } as RunEntity;

/**
 * The config, runs and documents that `picturedPages` reads: the pictures each run holds in its attachments (`held`),
 * and the approved looks each run's stored plan names (`plans`), for the epic and its part above.
 */
export function looksDepsIn(
  held: Record<string, string[]>,
  plans: Record<string, NonNullable<PlanResult['approvedLooks']>>,
) {
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'swarmloop-drawings-looks-')) }));
  for (const [owner, names] of Object.entries(held)) {
    mkdirSync(attachmentsDir(config, owner), { recursive: true });
    for (const name of names) writeFileSync(join(attachmentsDir(config, owner), name), 'png');
  }
  const documents = {
    latestBody: async (key: string, kind: string) =>
      kind === ARTIFACTS.planResult.kind && plans[key]
        ? ARTIFACTS.planResult.format({
            summary: [],
            plan: ['Do it'],
            questions: [],
            contract: [],
            tasks: [],
            keep: [],
            approvedLooks: plans[key],
          })
        : null,
  } as unknown as DocumentRepository;
  const runs = { findById: async (id: number) => [EPIC_RUN, PART_RUN].find((run) => run.id === id) ?? null };
  return { config, runs, documents };
}
