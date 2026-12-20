import type { CodeHost, PipelineRef } from '../../../integrations/code-host/code-host';
import { readCi } from '../../shared/publishing/ci-reading';
import type { Seen } from '../report/report';

/** Reads the CI of every ref from the host. */
export async function loadSeen(records: PipelineRef[], host: CodeHost, jobs = true): Promise<Seen[]> {
  return Promise.all(
    records.map(async (record) => {
      const result = await readCi(host, record, jobs);
      return {
        project: record.project,
        id: result.snapshot?.id ?? null,
        sha: record.sha ?? '',
        url: result.snapshot?.url ?? '',
        status: result.snapshot?.status ?? 'none',
        jobs: result.snapshot?.jobs ?? [],
        runs: result.snapshot?.runs ?? [],
        checks: result.snapshot?.checks ?? [],
      };
    }),
  );
}
