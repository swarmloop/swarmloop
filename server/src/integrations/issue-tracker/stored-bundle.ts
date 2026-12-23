import type { IssueBundle, IssuePage } from './issue-bundle';

/** A bundle stored before the Confluence pages moved into `pages` still lists them in `confluence`. */
export type StoredBundle = IssueBundle & { confluence?: IssuePage[] };

/** The bundle with the stored Confluence pages ahead of its other pages, as the record has always listed them. */
export function currentBundle({ confluence, ...bundle }: StoredBundle): IssueBundle {
  return confluence?.length ? { ...bundle, pages: [...confluence, ...bundle.pages] } : bundle;
}
