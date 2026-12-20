import type { CodeHost, PipelineRef } from '../../../integrations/code-host/code-host';

/** Each ref with the commit its branch has on the host now, so the CI judged is the CI of the head and not of an older commit. */
export async function atBranchHeads(host: CodeHost, records: PipelineRef[]): Promise<PipelineRef[]> {
  const heads = await Promise.all(records.map((record) => host.readBranchHead(record)));
  return records.map((record, index) => ({ ...record, sha: heads[index].sha }));
}
