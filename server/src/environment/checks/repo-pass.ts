import { basename } from 'path';
import { git } from '../../git/git';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { CheckoutRepository } from '../../history/accounts/checkout.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { countsFor } from '../../history/visits/gate-stamp';
import type { LiveHub } from '../../live/live.hub';
import { readEnvironmentConfig } from '../project/config';
import type { EnvironmentInput, EnvironmentRecord, PreparedEnvironment } from '../project/types';

export const ENVIRONMENT = 'environment';
export const CHECKS_PASS = 'checks_pass';

interface RepoPassDeps {
  documents: Pick<DocumentRepository, 'latestBody' | 'putDocument'>;
  live?: Pick<LiveHub, 'log'>;
}

/** True when these checks already passed on the same files: it records the skip and runs nothing. */
export async function skipIfPassed(
  deps: RepoPassDeps,
  input: EnvironmentInput,
  prepared: PreparedEnvironment,
  fingerprint: string,
): Promise<boolean> {
  const repo = prepared.record.repo;
  const stored = await deps.documents.latestBody(input.key, `${CHECKS_PASS}:${repo}`);
  const pass = stored ? (JSON.parse(stored) as { generation?: number; fingerprint: string; step: string }) : null;
  if (!pass || !countsFor(input.run, pass, fingerprint)) {
    return false;
  }
  const tail = `skipped: these checks passed on the same files in ${pass.step}`;
  await deps.documents.putDocument(
    input.run,
    'checks',
    JSON.stringify({ repo, skipped: true, sameAs: pass.step, exitCode: 0, tail }),
  );
  deps.live?.log({ key: input.key, step: input.step, body: `${tail}\n` });
  return true;
}

/** The config is read once per run and kept, so a change the agent commits does not move the run to another image. */
export async function readRecord(
  deps: Pick<RepoPassDeps, 'documents'> & { checkouts: Pick<CheckoutRepository, 'originOf'> },
  input: { run: RunEntity; key: string; mounts: SandboxMount[] },
): Promise<EnvironmentRecord | null> {
  const legacy = await deps.documents.latestBody(input.key, ENVIRONMENT);
  for (const mount of input.mounts) {
    const repo = basename(mount.hostPath);
    const scoped = await deps.documents.latestBody(input.key, `${ENVIRONMENT}:${repo}`);
    if (scoped === 'null') continue;
    const record = JSON.parse(scoped ?? legacy ?? 'null') as EnvironmentRecord | null;
    if (record?.repo === repo) {
      if (!scoped) await deps.documents.putDocument(input.run, `${ENVIRONMENT}:${repo}`, JSON.stringify(record));
      return record;
    }
    const ref = await git(['-C', mount.hostPath, 'rev-parse', '--verify', 'HEAD^{commit}']);
    const config = await readEnvironmentConfig(mount.hostPath, ref, await deps.checkouts.originOf(repo));
    if (config) {
      const record: EnvironmentRecord = { repo: basename(mount.hostPath), ref, config };
      await deps.documents.putDocument(input.run, ENVIRONMENT, JSON.stringify(record));
      await deps.documents.putDocument(input.run, `${ENVIRONMENT}:${record.repo}`, JSON.stringify(record));
      return record;
    }
    await deps.documents.putDocument(input.run, `${ENVIRONMENT}:${repo}`, 'null');
  }
  return null;
}
