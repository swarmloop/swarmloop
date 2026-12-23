import type { IssueBundle, IssuePage } from '../../integrations/issue-tracker/issue-bundle';

/** A bundle stored before the Confluence pages moved into `pages` still lists them in `confluence`. */
type StoredBundle = IssueBundle & { confluence?: IssuePage[] };

/** The bundles a requirements run stored so far, by ticket key. An unreadable body is no progress. */
export function parseProgress(body: string | null): { issues: Record<string, IssueBundle> } {
  if (!body) {
    return { issues: {} };
  }
  try {
    const parsed = JSON.parse(body) as { issues?: Record<string, StoredBundle> };
    return {
      issues: Object.fromEntries(Object.entries(parsed.issues ?? {}).map(([key, bundle]) => [key, current(bundle)])),
    };
  } catch {
    return { issues: {} };
  }
}

/** The bundle with the stored Confluence pages ahead of its other pages, as the record has always listed them. */
function current({ confluence, ...bundle }: StoredBundle): IssueBundle {
  return confluence?.length ? { ...bundle, pages: [...confluence, ...bundle.pages] } : bundle;
}
