import { briefFolderPath, epicFolderPath } from '../../../core/files/brief-folders';
import { withOutsideReads } from '../requirement-reads/outside-reads';
import type { OutsideRead } from '../requirement-reads/outside-reads';

/** Where an agent finds the files of its run. */
const ATTACHMENTS_PATH = briefFolderPath('attachments');

const ATTACHMENTS_READ: OutsideRead = { path: `${ATTACHMENTS_PATH}/`, what: 'the files attached to the task' };

/** Where the run's checks keep their screenshots, videos and traces: inside the run's images folder. */
const CHECK_FILES_PATH = `${briefFolderPath('images')}/check-files`;

const CHECK_FILES_READ: OutsideRead = { path: `${CHECK_FILES_PATH}/`, what: "the files the run's checks kept" };

/** What an epic above the run holds that its launch mounts: the names of its attachments, and whether it has pictures. */
export interface EpicFiles {
  key: string;
  names: readonly string[];
  images: boolean;
}

function runLines(names: readonly string[]): string[] {
  if (names.length === 0) {
    return [];
  }
  return ['Files sent with this run. They are read only.', ...names.map((name) => `- ${ATTACHMENTS_PATH}/${name}`)];
}

function checkFileLines(): string[] {
  return [
    "Files the run's checks kept, read only:",
    `- ${CHECK_FILES_PATH}/ (screenshots, videos and traces of the run's checks, by check attempt, repository and check number)`,
  ];
}

function epicLines(epic: EpicFiles): string[] {
  const attachments = epicFolderPath(epic.key, 'attachments');
  const files = epic.names.length > 0 ? [`Files of the epic ${epic.key}, read only:`] : [];
  const pictures = epic.images
    ? [`- ${epicFolderPath(epic.key, 'images')}/ (the epic's pictures: its approved pictures and screenshots)`]
    : [];
  return [...files, ...epic.names.map((name) => `- ${attachments}/${name}`), ...pictures];
}

function epicReads(epic: EpicFiles): OutsideRead[] {
  return [
    ...(epic.names.length > 0
      ? [{ path: `${epicFolderPath(epic.key, 'attachments')}/`, what: `the files attached to the epic ${epic.key}` }]
      : []),
    ...(epic.images
      ? [{ path: `${epicFolderPath(epic.key, 'images')}/`, what: `the pictures of the epic ${epic.key}` }]
      : []),
  ];
}

/**
 * The prompt with an `Attachments` section that lists each file of the run and each file and picture folder of the
 * epics above it, and the folder of the files its checks kept when it has any. A run with none of them gets its prompt as it is.
 */
export function withAttachments(
  prompt: string,
  names: readonly string[],
  epics: readonly EpicFiles[] = [],
  checkFiles = false,
): string {
  const lines = [...runLines(names), ...epics.flatMap(epicLines), ...(checkFiles ? checkFileLines() : [])];
  if (lines.length === 0) {
    return prompt;
  }
  const section = [prompt.trimEnd(), '', 'Attachments:', ...lines, ''];
  const reads = [
    ...(names.length > 0 ? [ATTACHMENTS_READ] : []),
    ...epics.flatMap(epicReads),
    ...(checkFiles ? [CHECK_FILES_READ] : []),
  ];
  return withOutsideReads(section.join('\n'), reads);
}
