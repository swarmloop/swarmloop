import { SwarmloopError } from '../../core/errors/swarmloop-error';

export interface MergeRequestLine {
  project: string;
  iid: number;
  url: string;
  draft: boolean;
}

interface MergeRequestBlock extends MergeRequestLine {
  prose: string[];
}

/** A record without a `draft:` line is from before drafts and reads as ready. */
export function readBlocks(body: string): MergeRequestBlock[] {
  const records: MergeRequestBlock[] = [];
  let project = '';
  let iid = 0;
  let url = '';
  let draft = false;
  let prose: string[] = [];
  const flush = (): void => {
    if (project && iid > 0 && url) {
      records.push({ project, iid, url, draft, prose });
    }
    project = '';
    iid = 0;
    url = '';
    draft = false;
    prose = [];
  };
  for (const line of body.split('\n')) {
    if (line.startsWith('project: ')) {
      if (project) {
        flush();
      }
      project = line.slice('project: '.length).trim();
    } else if (line.startsWith('iid: ')) {
      iid = Number(line.slice('iid: '.length).trim());
    } else if (line.startsWith('url: ')) {
      url = line.slice('url: '.length).trim();
    } else if (line.startsWith('draft: ')) {
      draft = line.slice('draft: '.length).trim() === 'true';
    } else {
      prose.push(line);
    }
  }
  flush();
  if (records.length === 0) {
    throw new SwarmloopError('merge_request is missing');
  }
  return records;
}

export function parseMergeRequests(body: string): MergeRequestLine[] {
  return readBlocks(body).map(({ project, iid, url, draft }) => ({ project, iid, url, draft }));
}

/** The document kind that holds the merge request records of a run. */
export const MERGE_REQUEST = 'merge_request';

/** The URLs of the merge requests a stored record lists; a missing or unreadable record lists none. */
export function mergeRequestUrls(body: string | undefined): string[] {
  try {
    return body ? parseMergeRequests(body).map((request) => request.url) : [];
  } catch {
    return [];
  }
}
