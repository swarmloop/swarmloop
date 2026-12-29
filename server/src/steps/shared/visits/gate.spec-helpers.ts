import type { Type } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppConfig } from '../../../config/env/env';
import { worktreePath } from '../../../git/repo-names';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { RunEntity } from '../../../history/entities';
import { root } from '../../../history/files/run-paths';
import { stampGate, worktreesFingerprint } from './gate';

/** Puts the run of `key` in a backlog that marks `names` read only: its backlog is set once the run is seeded. */
export async function markReadOnly(app: { get<T>(token: Type<T>): T }, key: string, names: string[]): Promise<void> {
  const backlog = await app.get(BacklogRepository).saveBacklog({
    name: `backlog-${key}`,
    owner: 'ada',
    repositories: names,
    mergeMode: 'ok',
    paused: true,
    createdAt: '2026-11-12T10:00:00Z',
    readOnly: names,
  });
  await app.get(DataSource).getRepository(RunEntity).update({ key }, { backlogId: backlog.id });
}

/** Stamps the stored document `kind` for the current generation and the worktrees of `repos`, as a step that wrote it does. */
export async function stampStored(
  app: { get<T>(token: Type<T>): T },
  run: RunEntity,
  kind: string,
  repos: string[],
): Promise<void> {
  const paths = repos.map((name) => worktreePath(root(app.get(AppConfig)), run.key, name));
  await stampGate(app.get(DocumentRepository), run, kind, await worktreesFingerprint(paths));
}

/** Stores a document the way a step that passed on the worktrees of `repos` does: with its stamp. */
export async function putStamped(
  app: { get<T>(token: Type<T>): T },
  run: RunEntity,
  kind: string,
  body: string,
  repos: string[],
): Promise<void> {
  await app.get(DocumentRepository).putDocument(run, kind, body);
  await stampStored(app, run, kind, repos);
}
