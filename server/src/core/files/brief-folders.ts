/** The brief of a chat, mounted read only in the agent sandbox. */
export const BRIEF_MOUNT = '/work/brief';

/** The folders of a run's files that a launch may mount under the brief, read only. No other path under the brief is mounted. */
export const BRIEF_FOLDERS = ['attachments', 'images'] as const;

export type BriefFolder = (typeof BRIEF_FOLDERS)[number];

export function briefFolderPath(folder: BriefFolder): string {
  return `${BRIEF_MOUNT}/${folder}`;
}
