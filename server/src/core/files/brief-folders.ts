import { SAFE_KEY } from './run-folder';

/** The brief of a chat, mounted read only in the agent sandbox. */
export const BRIEF_MOUNT = '/work/brief';

/** The folders of a run's files that a launch may mount under the brief, read only. No other path under the brief is mounted. */
export const BRIEF_FOLDERS = ['attachments', 'images'] as const;

/** The file in a run's attachments that holds the whole log of main's failed job, for the run of a task that fixes main. */
export const MAIN_FAILED_JOB_FILE = 'main-failed-job.txt';

/** The file in a run's attachments that holds the whole log of the CI job that ends last, for the run of a task that tunes the checks. */
export const CI_LAST_JOB_FILE = 'ci-last-job.txt';

/** The file in a run's attachments that holds the whole output of the check that costs most, for the run of a task that tunes the checks. */
export const COSTLIEST_CHECK_FILE = 'costliest-check.txt';

/** The longest part of a test's name that its failed log's file name keeps. */
const FLAKY_SLUG_MAX = 60;

/**
 * The file in a run's attachments that holds the newest failed log of one flaky test, for the run of a task that tunes the
 * checks. The record's id keeps two tests whose names read alike apart.
 */
export function flakyLogFile(test: string, recordId: number): string {
  const slug = test
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, FLAKY_SLUG_MAX)
    .replace(/-+$/g, '');
  return `flaky-${recordId}-${slug || 'test'}.txt`;
}

/** Where the person's messages of a milestone are read in the sandbox. */
export function milestoneMessagesPath(number: number): string {
  return `${BRIEF_MOUNT}/milestone-${number}-messages.md`;
}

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
