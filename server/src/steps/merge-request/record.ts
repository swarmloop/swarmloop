import { readBlocks, type MergeRequestLine } from '../../history/documents/merge-request-blocks';
export { remoteProject } from '../../integrations/code-host/remote-project';
export { parseMergeRequests, type MergeRequestLine } from '../../history/documents/merge-request-blocks';

/** The prose of each record, in record order, without the `flaky:` lines a pipeline pass appended. */
export function parseMergeRequestSummaries(body: string): string[] {
  return readBlocks(body).map((record) =>
    record.prose
      .filter((line) => !line.startsWith('flaky: '))
      .join('\n')
      .trim(),
  );
}

export function renderMergeRequest(records: (MergeRequestLine & { summary: string })[]): string {
  const blocks = records.map((record) => {
    const head = `project: ${record.project}\niid: ${record.iid}\nurl: ${record.url}\ndraft: ${record.draft}`;
    const prose = record.summary.trim();
    return prose ? `${head}\n\n${prose}` : head;
  });
  return `${blocks.join('\n\n')}\n`;
}

/** The link of each merge request with its state, as the step window shows it. */
export function mergeRequestDetails(records: { url: string; draft: boolean }[]): string[] {
  return records.map((record) => `${record.url} (${record.draft ? 'draft' : 'ready'})`);
}
