import { settled, type SubtaskStatus } from '../../contract/steps/subtask';

/**
 * The slug of the first task a task depends on that is known and not merged or skipped yet; null when it waits for
 * none. A slug whose task is not known is not waited for.
 */
export function waitsForOf(
  depends: readonly string[],
  statusOf: (slug: string) => SubtaskStatus | undefined,
): string | null {
  return (
    depends.find((slug) => {
      const status = statusOf(slug);
      return status !== undefined && !settled({ status });
    }) ?? null
  );
}
