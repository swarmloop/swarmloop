import { Injectable, Logger } from '@nestjs/common';
import { readFile } from 'fs/promises';
import { sessionHome } from '../accounts/session-group';
import { AgentStepRepository, type StoredSession } from '../visits/agent-step.repository';
import type { LegacyFile } from './legacy-files';

/** What a session file holds, as the runner once wrote it. Null when the file is not a session. */
function sessionOf(text: string): StoredSession | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const file = value as Record<string, unknown>;
  const chatId = file.chatId ?? '';
  if (typeof chatId !== 'string') {
    return null;
  }
  const str = (field: unknown): string => (typeof field === 'string' ? field : '');
  return {
    chatId,
    runtime: str(file.runtime),
    model: str(file.model),
    resumed: file.resumed === true,
    completed: file.completed === true,
    killReason: typeof file.killReason === 'string' ? file.killReason : null,
    usd: typeof file.usd === 'number' ? file.usd : null,
    resultName: typeof file.resultName === 'string' ? file.resultName : null,
  };
}

/** The launches a file counted: one line for each. */
function launchesOf(text: string): number {
  return text.split('\n').filter((line) => line.trim() !== '').length;
}

/** Reads the session and launch files of the runs and planner chats into the rows of their steps. */
@Injectable()
export class StateImport {
  private readonly logger = new Logger(StateImport.name);

  constructor(private readonly steps: AgentStepRepository) {}

  /**
   * Stores the session or launch count each of these files holds, for every run with a row (past retention too) and
   * every planner chat. A session already stored stays; a launch count never goes down. A file that is not a session
   * stays where it is and is logged. Gives the files whose content is now in the database.
   */
  async run(files: readonly LegacyFile[]): Promise<LegacyFile[]> {
    const stored: LegacyFile[] = [];
    for (const file of files) {
      if ((file.kind === 'session' || file.kind === 'launches') && !file.orphan && (await this.store(file))) {
        stored.push(file);
      }
    }
    return stored;
  }

  private async store(file: LegacyFile): Promise<boolean> {
    const text = await readFile(file.path, 'utf8').catch(() => null);
    if (text === null) {
      return false;
    }
    if (file.kind === 'launches') {
      const count = launchesOf(text);
      if (count > 0) {
        await this.steps.setLaunches(file.key, file.step, count);
      }
      return true;
    }
    const session = sessionOf(text);
    if (!session) {
      this.logger.warn(`${file.path} is not a session; it stays where it is`);
      return false;
    }
    const home = sessionHome(file.step);
    if ((await this.steps.session(file.key, home)) === null) {
      await this.steps.saveSession(file.key, home, session);
    }
    return true;
  }
}
