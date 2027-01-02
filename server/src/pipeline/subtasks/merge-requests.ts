import { repoNames } from '../../git/repo-names';
import { parseMergeRequests } from '../../steps/merge-request/record';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { SubtaskMergeRequest } from '../../steps/shared/subtasks/subtask-ops';
import type { SubtaskWorktrees } from './worktrees';

/** The merge requests a subtask run opened, each with the repository it is in, read from the stored records. */
export async function mergeRequestsOf(
  documents: DocumentRepository,
  worktrees: SubtaskWorktrees,
  run: RunEntity,
): Promise<SubtaskMergeRequest[]> {
  const body = await documents.latestBody(run.key, ARTIFACTS.mergeRequest.kind);
  if (!body?.trim()) return [];
  const names = repoNames((await documents.latestBody(run.key, ARTIFACTS.repos.kind)) ?? '');
  const records = parseMergeRequests(body);
  const positional = records.length === names.length;
  const projects = positional ? [] : await Promise.all(names.map((name) => worktrees.projectOf(run, name)));
  return records.map((record, index) => ({
    repo: (positional ? names[index] : names[projects.indexOf(record.project)]) ?? record.project,
    project: record.project,
    iid: record.iid,
    url: record.url,
  }));
}
