import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { ServerSettingRepository } from './server-setting.repository';

const KEY = 'retentionDays';
/** Never is stored as 0, because the repository answers null for a key with no row. */
const NEVER = 0;
const DEFAULT_DAYS = 7;

/** The days a finished run keeps its files; null keeps them for ever. */
type RetentionDays = 3 | 7 | 30 | null;

export function isRetentionDays(value: unknown): value is RetentionDays {
  return value === null || value === 3 || value === 7 || value === 30;
}

/** How long finished runs keep their files: the server setting an admin changes. */
@Injectable()
export class RetentionSetting {
  constructor(
    private readonly settings: ServerSettingRepository,
    private readonly config: AppConfig,
  ) {}

  /** The stored days. With no row yet, the old environment value (3, 7, 30 or 0 for never) or 7 is stored once and answers. */
  async days(): Promise<RetentionDays> {
    const stored = await this.settings.get(KEY);
    if (stored === NEVER) {
      return null;
    }
    if (isRetentionDays(stored) && stored !== null) {
      return stored;
    }
    const days = this.imported();
    await this.set(days);
    return days;
  }

  async set(days: RetentionDays): Promise<void> {
    await this.settings.set(KEY, days ?? NEVER);
  }

  private imported(): RetentionDays {
    const legacy = this.config.env.LEGACY_RETAIN_DONE_DAYS;
    if (legacy === 0) {
      return null;
    }
    return isRetentionDays(legacy) && legacy !== null ? legacy : DEFAULT_DAYS;
  }
}
