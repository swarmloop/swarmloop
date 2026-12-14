import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type { INestApplicationContext } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { BacklogRepository } from '../backlog/backlog.repository';
import { RunEntity } from '../entities';
import { writeRunState } from '../run-state';
import { RunRepository } from '../runs/run.repository';
import type { LegacyFile } from './legacy-files';

/** What a spec boots: the app (a testing module or a running application), its root and its clock. */
interface Database {
  app: Pick<INestApplicationContext, 'get'>;
  root: string;
  clock: { now(): number };
}

/** Writes a file of `data/` of an installation from before the run folders; folders on the way are made. */
export function legacyFile(db: Database, name: string, body = 'x\n'): string {
  const path = join(db.root, 'data', name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  return path;
}

/** A run with a row that is done and was last changed `days` days ago. */
export async function seedFinishedRun(db: Database, key: string, days: number): Promise<void> {
  const runs = db.app.get(RunRepository);
  const run = await runs.begin(key, 'implement');
  writeRunState(run, { status: 'done', ownerPid: null, activeAttempt: null });
  await storeRun(runs, run);
  const at = new Date(db.clock.now() - days * 86_400_000).toISOString();
  await db.app.get<Repository<RunEntity>>(getRepositoryToken(RunEntity)).update({ key }, { updatedAt: at, doneAt: at });
}

/** A backlog; its planner chat has the key `backlog-<id>-planner`. Gives that key. */
export async function seedPlannerKey(db: Database): Promise<string> {
  const saved = await db.app.get(BacklogRepository).saveBacklog({
    name: 'swarmloop',
    owner: 'ada',
    repositories: ['web'],
    mergeMode: 'ok',
    paused: true,
    createdAt: '2026-11-12T10:00:00Z',
  });
  return `backlog-${saved.id}-planner`;
}

/** The listing entry of a file, as `LegacyFiles` gives it for a run with a row (or without one when `run` is null). */
export function listedFile(path: string, fields: Pick<LegacyFile, 'kind' | 'key'> & Partial<LegacyFile>): LegacyFile {
  return { step: '', attemptId: null, run: null, orphan: false, ...fields, path };
}
