import type { DocumentRepository } from '../../history/documents/document.repository';
import { COMMAND_PASSES } from './check-passes';

/** The kind of a step's returned issues, as the step contract names the `issues` artifact. */
export const ISSUES_KIND = 'issues';

/** Whether a command of a repository still waits to pass: a failed pipeline named it and it has not passed since. */
export type WaitsFor = (repo: string, command: string) => boolean;

/** The part of a stored issue this file reads: the source that returned it and its body. */
interface StoredIssue {
  source?: string;
  body?: string;
}

/** The part of a stored pass document this file reads: each command's pass, by command text. */
interface StoredPasses {
  commands?: Record<string, { at?: string }>;
}

/** The command's text is in the trace: the match the failed commands of a pipeline use. */
export function traceNames(trace: string, command: string): boolean {
  return trace.includes(command);
}

/** A stored body parsed as JSON; a blank body is the empty value. */
function parseBody<T>(body: string, empty: T): T {
  return body.trim() ? (JSON.parse(body) as T) : empty;
}

/**
 * The matcher of the commands a failed pipeline named and that have not passed in the run since. One query reads every
 * version of the issues and of the pass documents of the run. A command waits when some version of the issues holds a
 * pipeline issue that names it and no pass of its repository is later than the newest of those versions. The pass is
 * read from every version, since a later failure drops the pass from the newest one.
 */
export async function pipelineNamed(
  documents: Pick<DocumentRepository, 'documentsOfKinds'>,
  runId: number,
): Promise<WaitsFor> {
  const prefix = `${COMMAND_PASSES}:`;
  const rows = await documents.documentsOfKinds(runId, [ISSUES_KIND], [prefix]);
  const traces: { trace: string; at: number }[] = [];
  const latestPass = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const at = Date.parse(row.createdAt);
    if (row.kind === ISSUES_KIND) {
      for (const issue of parseBody<StoredIssue[]>(row.body, [])) {
        if (issue.source === 'pipeline') {
          traces.push({ trace: issue.body ?? '', at });
        }
      }
      continue;
    }
    const passes = latestPass.get(row.kind.slice(prefix.length)) ?? new Map<string, number>();
    for (const [command, pass] of Object.entries(parseBody<StoredPasses>(row.body, {}).commands ?? {})) {
      passes.set(command, Math.max(passes.get(command) ?? -Infinity, Date.parse(pass.at ?? '')));
    }
    latestPass.set(row.kind.slice(prefix.length), passes);
  }
  return (repo, command) => {
    let named: number | undefined;
    for (const { trace, at } of traces) {
      if (traceNames(trace, command)) {
        named = Math.max(named ?? -Infinity, at);
      }
    }
    if (named === undefined) {
      return false;
    }
    return !((latestPass.get(repo)?.get(command) ?? -Infinity) > named);
  };
}
