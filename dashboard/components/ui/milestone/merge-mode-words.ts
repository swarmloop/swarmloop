import type { BacklogView } from '@contract/backlog/backlog';

export const MERGE_MODE_WORDS: Record<BacklogView['mergeMode'], string> = {
  green: 'Merges on green',
  ok: 'Waits for your OK',
};
