import { SAFE_KEY } from './run-folder';

/** The brief of a chat, mounted read only in the agent sandbox. */
export const BRIEF_MOUNT = '/work/brief';

/** The folders of a run's files that a launch may mount under the brief, read only. No other path under the brief is mounted. */
export const BRIEF_FOLDERS = ['attachments', 'images'] as const;

type BriefFolder = (typeof BRIEF_FOLDERS)[number];

export function briefFolderPath(folder: BriefFolder): string {
  return `${BRIEF_MOUNT}/${folder}`;
}

/** The folder under the brief that holds the files of the epics above a run. */
const EPICS_FOLDER = 'epics';

/** The read-only folders of an epic above the run, beside the run's own. */
export function epicFolderPath(key: string, folder: BriefFolder): string {
  return `${BRIEF_MOUNT}/${EPICS_FOLDER}/${key}/${folder}`;
}

/** Whether the path is a folder of the run's own files or of one epic above it: no other path under the brief is one. */
export function isBriefFolderPath(path: string): boolean {
  const key = path.split('/')[4] ?? '';
  return BRIEF_FOLDERS.some(
    (folder) => path === briefFolderPath(folder) || (SAFE_KEY.test(key) && path === epicFolderPath(key, folder)),
  );
}
