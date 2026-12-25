import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CredentialCooldownEntity } from './credential-cooldown.entity';

/** How long after the provider's reset a waiting run goes on: the window is surely open again. */
export const RESUME_AFTER_RESET_MS = 60_000;

/** A runtime with the credential that hit its limit: a login, or `env` for the server's own. */
export interface CooldownKey {
  runtime: string;
  credential: string;
}

/** The credentials of runtimes that a provider limit keeps out of use. One row per runtime and credential. */
@Injectable()
export class RuntimeCooldownRepository {
  constructor(
    @InjectRepository(CredentialCooldownEntity) private readonly rows: Repository<CredentialCooldownEntity>,
  ) {}

  /** The writes of `set` go one after another: two limits that land together read the same row, and both would insert it. */
  private writes: Promise<void> = Promise.resolve();

  /** The credential of the runtime is out of use until `until`. A later end already stored stays. */
  set(key: CooldownKey, until: number, resetKnown: boolean): Promise<void> {
    const write = this.writes.then(() => this.write(key, until, resetKnown));
    this.writes = write.catch(() => undefined);
    return write;
  }

  private async write(key: CooldownKey, until: number, resetKnown: boolean): Promise<void> {
    const stored = await this.rows.findOneBy(key);
    if (stored && Date.parse(stored.until) >= until) {
      return;
    }
    await this.rows.save({
      ...key,
      id: stored?.id,
      until: new Date(until).toISOString(),
      resetKnown: resetKnown ? 1 : 0,
    });
  }

  /** A person says the limit is over: the rows of `keys` go, and every run that waited on them may go on. */
  async release(keys: readonly CooldownKey[]): Promise<void> {
    for (const key of keys) {
      await this.rows.delete({ runtime: key.runtime, credential: key.credential });
    }
  }

  /** Every cooldown row, in one read, for a pass that looks at the cooldowns of many runs. */
  async list(): Promise<CredentialCooldownEntity[]> {
    return this.rows.find();
  }

  /** The runtimes among `keys` whose credential is still cooling down at `now`. Other credentials of a runtime do not count. */
  async cooling(now: number, keys: readonly CooldownKey[]): Promise<Set<string>> {
    const rows = await this.list();
    const cooling = keys.filter((key) => Date.parse(rowOf(rows, key)?.until ?? '') > now);
    return new Set(cooling.map((key) => key.runtime));
  }

  /** The earliest end among `keys`, see `earliestOf`, from the rows now stored. */
  async earliest(keys: readonly CooldownKey[]): Promise<{ until: number; resumeAt: number }> {
    return earliestOf(await this.list(), keys);
  }
}

/**
 * When a run that waits for any of `keys` may go on: the earliest of their ends in `rows`, a minute after a reset the
 * provider named. A key without a cooldown is free now, so `resumeAt` is 0.
 */
export function earliestOf(
  rows: readonly CredentialCooldownEntity[],
  keys: readonly CooldownKey[],
): { until: number; resumeAt: number } {
  const ends = keys.map((key) => {
    const row = rowOf(rows, key);
    const until = row ? Date.parse(row.until) : 0;
    return { until, resumeAt: row ? until + (row.resetKnown === 1 ? RESUME_AFTER_RESET_MS : 0) : 0 };
  });
  return ends.reduce((first, end) => (end.resumeAt < first.resumeAt ? end : first));
}

function rowOf(rows: readonly CredentialCooldownEntity[], key: CooldownKey): CredentialCooldownEntity | undefined {
  return rows.find((row) => row.runtime === key.runtime && row.credential === key.credential);
}
