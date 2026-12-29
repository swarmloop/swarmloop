import { KeyedQueue } from '../../../core/runtime/concurrency/keyed-queue';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { ARTIFACTS } from '../../contract/artifacts';

/** What one chat of a subtask was already told of its starter's state. */
export interface BriefingRecord {
  /** The decision lines sent. */
  decisions: string[];
  /** The merged dependencies sent. */
  merged: string[];
  /** The status of each sibling's contract item as it was sent, by item id. */
  items: Record<string, string>;
}

type Records = Record<string, BriefingRecord>;

/** The per-chat record in a run's `starter_briefing` document. Writes of one run go one after another. */
export class BriefingRecords {
  private readonly queue = new KeyedQueue({ owner: 'BriefingRecord' });

  constructor(private readonly documents: DocumentRepository) {}

  /** Waits for the writes in flight; a write after it is refused. */
  close(): Promise<void> {
    return this.queue.close();
  }

  /** The record of a chat, or null when none was kept: the chat was never told, or the document is unreadable. */
  async read(key: string, chatId: string): Promise<BriefingRecord | null> {
    return (await this.all(key))[chatId] ?? null;
  }

  /** Sets the record of one chat, replacing the one it had, and keeps the records of the other chats. */
  async write(run: RunEntity, chatId: string, record: BriefingRecord): Promise<void> {
    await this.queue.run(run.key, async () => {
      const records = await this.all(run.key);
      await this.documents.putDocument(
        run,
        ARTIFACTS.starterBriefing.kind,
        JSON.stringify({ ...records, [chatId]: record }),
      );
    });
  }

  private async all(key: string): Promise<Records> {
    const body = await this.documents.latestBody(key, ARTIFACTS.starterBriefing.kind);
    try {
      const parsed: unknown = body ? JSON.parse(body) : {};
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Records) : {};
    } catch {
      return {};
    }
  }
}
