import type { DocumentRepository } from '../../../history/documents/document.repository';
import { parsePaths } from '../../../git/commit-paths';
import { ARTIFACTS } from '../../contract/artifacts';
import { currentPlan } from '../planning/current-plan';
import { itemFiles } from '../planning/answer-checks/item-files';
import { handoffText } from '../visits/handoff';
import { fileReadings } from '../subtasks/file-overlap';
import { mergedFilesOf } from './merged-files';

/**
 * The files outside the planned ones. A planned entry names a file or a folder, read as the run's files are named
 * (see `fileReadings`).
 */
function outsidePlan(planned: string[], merged: string[], repos: string[]): string[] {
  const paths = planned.flatMap((entry) => fileReadings(entry, repos));
  const inside = (file: string) =>
    paths.some((path) => file === path || file.startsWith(`${path.replace(/\/$/, '')}/`));
  return merged.filter((file) => !inside(file));
}

const outsideMark = (outside: string[]) =>
  outside.length > 0 ? [`its merge request changed files outside its plan: ${outside.join(', ')}`] : [];

/** What differs from its plan in a merged task, from what the server already has of its run. One reading for every kind of merged task. */
export class MergeMarks {
  constructor(private readonly documents: DocumentRepository) {}

  /**
   * The marks of a merged subtask: the unmet items it covers, its not built lines, its report, and the files outside its
   * plan. `repos` are the repository names of the subtask's run.
   */
  async subtaskMarks(runKey: string, task: { covers?: string[]; files: string[] }, repos: string[]): Promise<string[]> {
    const covers = task.covers ?? [];
    const unmet = (await this.unmetItems(runKey)).filter((mark) => covers.includes(mark.id));
    const reports = JSON.parse((await this.latest(runKey, ARTIFACTS.starterReport)) || '[]') as {
      decisions: unknown[];
      outOfScope: unknown[];
    }[];
    const merged = await mergedFilesOf(this.documents, runKey);
    const outside = task.files.length > 0 ? outsidePlan(task.files, merged, repos) : [];
    return [
      ...this.unmetMarks(unmet),
      ...(await this.notBuilt(runKey)),
      ...(reports.some((report) => report.decisions.length > 0) ? ['it reported decisions for other tasks'] : []),
      ...(reports.some((report) => report.outOfScope.length > 0) ? ['it left parts out of its scope'] : []),
      ...outsideMark(outside),
    ];
  }

  /** The marks of a merged backlog task: every unmet item of its run, its not built lines, and the files outside its files or its run's plan. */
  async taskMarks(runKey: string, task: { files: string[] }, repos: string[]): Promise<string[]> {
    const outside = await this.outsideOwn(runKey, task, await this.changedFiles(runKey, repos), repos);
    return [
      ...this.unmetMarks(await this.unmetItems(runKey)),
      ...(await this.notBuilt(runKey)),
      ...outsideMark(outside),
    ];
  }

  /**
   * The changed files outside the task's listed files, else outside the files its run's plan names; none when nothing is
   * planned. `repos` are the repository names of the run.
   */
  async outsideOwn(runKey: string, task: { files: string[] }, changed: string[], repos: string[]): Promise<string[]> {
    const planned = task.files.length > 0 ? task.files : await this.plannedFiles(runKey);
    return planned.length > 0 ? outsidePlan(planned, changed, repos) : [];
  }

  private async latest<T>(runKey: string, artifact: { kind: string; parse(body: string): T }): Promise<T | null> {
    const body = await this.documents.latestBody(runKey, artifact.kind);
    return body === null ? null : artifact.parse(body);
  }

  private async unmetItems(runKey: string) {
    const review = await this.latest(runKey, ARTIFACTS.reviewRequirementsResult);
    return (review?.requirements ?? []).filter((mark) => mark.status !== 'met');
  }

  private unmetMarks(unmet: { id: string; status: string; note: string }[]): string[] {
    return unmet.map((mark) => `requirement ${mark.id} is ${mark.status}: ${mark.note}`);
  }

  private async notBuilt(runKey: string): Promise<string[]> {
    return handoffText(await this.latest(runKey, ARTIFACTS.handoff))
      .split('\n')
      .map((line) => line.replace(/^[-*\s]+/, '').trim())
      .filter((line) => line.startsWith('not built:') && line !== 'not built: nothing');
  }

  private async plannedFiles(runKey: string): Promise<string[]> {
    return ((await currentPlan(this.documents, runKey))?.items ?? []).flatMap(itemFiles);
  }

  /**
   * The files the merge request changed: the stored merged files, else the paths of the commit. A path is prefixed with its
   * repository when the run has several (`repos`), as the stored merged files are.
   */
  private async changedFiles(runKey: string, repos: string[]): Promise<string[]> {
    const stored = await mergedFilesOf(this.documents, runKey);
    if (stored.length > 0) return stored;
    const paths = parsePaths((await this.documents.latestBody(runKey, ARTIFACTS.commit.kind)) ?? '');
    return paths.map((item) => (repos.length > 1 ? `${item.repo}/${item.path}` : item.path));
  }
}
