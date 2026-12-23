import type { IssueBundle } from '../../integrations/issue-tracker/issue-bundle';
import { currentBundle, type StoredBundle } from '../../integrations/issue-tracker/stored-bundle';

/** The bundles a requirements run stored so far, by ticket key, each in its current shape. An unreadable body is no progress. */
export function parseProgress(body: string | null): { issues: Record<string, IssueBundle> } {
  if (!body) {
    return { issues: {} };
  }
  try {
    const parsed = JSON.parse(body) as { issues?: Record<string, StoredBundle> };
    return {
      issues: Object.fromEntries(
        Object.entries(parsed.issues ?? {}).map(([key, bundle]) => [key, currentBundle(bundle)]),
      ),
    };
  } catch {
    return { issues: {} };
  }
}
