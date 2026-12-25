import { Injectable, Logger } from '@nestjs/common';
import { blockedOnPerson, waitsOnLimit } from '../../../contract/states/waits';
import type { RunEntity } from '../../../history/entities';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { storedState, type StoredRow } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import { StartGate } from '../../commands/start-gate';

/** The document of an epic: the since of its wait on main, then the parts that were blocked when it went on that wait, one key a line. Empty once used. */
const EPIC_HELD_PARTS = 'epic_held_parts';

/** Whether a part waits for a person to clear a block: it failed, or it is blocked on a person and not on a limit. */
function partBlocked(run: StoredRow): boolean {
  const { state, reason } = storedState(run);
  return state === 'failed' || (blockedOnPerson(state, reason) && !waitsOnLimit(state, reason));
}

/**
 * The parts of an epic that were blocked when the epic went on the main wait for a task it depends on. Once the
 * wait ends, `resume` sends each of them still blocked the Resume a person sends, so the epic goes on with no person.
 */
@Injectable()
export class BlockedParts {
  private readonly logger = new Logger(BlockedParts.name);

  constructor(
    private readonly documents: DocumentRepository,
    private readonly runs: RunRepository,
    private readonly gate: StartGate,
  ) {}

  /** Records the blocked parts among `parts` for the epic's wait that began at `since`. */
  async record(epic: RunEntity, since: string, parts: (StoredRow & Pick<RunEntity, 'key'>)[]): Promise<void> {
    const keys = parts.filter(partBlocked).map((part) => part.key);
    await this.documents.putDocument(epic, EPIC_HELD_PARTS, keys.length === 0 ? '' : [since, ...keys].join('\n'));
  }

  /**
   * Resumes the recorded parts that are still blocked, as a person's Resume of each does, once per wait and part.
   * False when no record of this wait exists (a record of another wait is emptied); true when one did, so the caller
   * lets the parts go on before the epic is moved. A part whose Resume is refused (its block is one a Resume cannot
   * clear) is logged and left as it is: the epic is moved on the next pass and, if the part still blocks, waits on the person.
   */
  async resume(epic: RunEntity, since: string): Promise<boolean> {
    const [recorded, ...lines] = ((await this.documents.latestBody(epic.key, EPIC_HELD_PARTS)) ?? '').split('\n');
    const keys = new Set(lines.map((line) => line.trim()).filter(Boolean));
    if (keys.size === 0) return false;
    if (recorded.trim() !== since) {
      await this.documents.putDocument(epic, EPIC_HELD_PARTS, '');
      return false;
    }
    const rows = new Map((await this.runs.listByKeys([...keys])).map((row) => [row.key, row]));
    const blocked = [...keys]
      .flatMap((key) => rows.get(key) ?? [])
      .filter((child) => child.parentRunId === epic.id && partBlocked(child));
    for (const part of blocked) {
      try {
        await this.gate.resume(part, { by: 'person', event: `epic-held-${epic.key}-${since}-${part.key}` });
      } catch (error) {
        this.logger.warn(`${part.key} was not resumed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await this.documents.putDocument(epic, EPIC_HELD_PARTS, '');
    return true;
  }
}
