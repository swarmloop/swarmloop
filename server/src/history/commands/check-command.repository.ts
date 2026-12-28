import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { In, IsNull, Repository } from 'typeorm';
import { postgresText } from '../database/postgres-text';
import { rows } from '../database/raw-query';
import { CheckCommandEntity } from '../entities';

type CheckCommandDraft = Pick<CheckCommandEntity, 'runId' | 'attemptId' | 'repo' | 'command' | 'commandIndex'> &
  Partial<Pick<CheckCommandEntity, 'name' | 'status' | 'skipped' | 'startedAt' | 'endedAt' | 'exitCode'>>;

/** The md5 of a command's text as PostgreSQL holds it, which the index is built on. */
const hashOf = (command: string): string => createHash('md5').update(postgresText(command)).digest('hex');

/** The commands of the checks visits of a run, one row each. */
@Injectable()
export class CheckCommandRepository {
  constructor(@InjectRepository(CheckCommandEntity) private readonly rows: Repository<CheckCommandEntity>) {}

  add(draft: CheckCommandDraft): Promise<CheckCommandEntity> {
    return this.rows.save(
      this.rows.create({
        name: null,
        status: 'waiting',
        skipped: 0,
        startedAt: null,
        endedAt: null,
        exitCode: null,
        ...draft,
      }),
    );
  }

  save(row: CheckCommandEntity): Promise<CheckCommandEntity> {
    return this.rows.save(row);
  }

  /** Ends the rows of an attempt that never finished, as interrupted. A row that has an end is left as it is. */
  async closeOpen(attemptId: string, endedAt: string): Promise<void> {
    await this.rows.update(
      { attemptId, status: In(['waiting', 'running']), endedAt: IsNull() },
      { status: 'interrupted', exitCode: null, endedAt },
    );
  }

  /** The commands of one checks attempt of the run, oldest first. */
  listOfAttempt(runId: number, attemptId: string): Promise<CheckCommandEntity[]> {
    return this.rows.find({ where: { runId, attemptId }, order: { id: 'ASC' } });
  }

  list(runId: number): Promise<CheckCommandEntity[]> {
    return this.rows.find({ where: { runId }, order: { id: 'ASC' } });
  }

  /**
   * The newest name and repository each command has been stored with, by command text, in one statement. A command no
   * named row has is absent. Each requested command reads only its newest named row, found by `IDX_check_commands_command`
   * on its hash, so the rows read do not grow with the history of a command.
   */
  async namesOfCommands(commands: string[]): Promise<Map<string, { name: string; repo: string }>> {
    const names = new Map<string, { name: string; repo: string }>();
    if (commands.length === 0) return names;
    const found = await rows<{ command: string; name: string; repo: string }>(
      this.rows.manager,
      `SELECT asked.command, newest.name, newest.repo
       FROM unnest(ARRAY[:...hashes]::text[], ARRAY[:...commands]::text[]) AS asked(hash, command)
       CROSS JOIN LATERAL (
         SELECT named.name, named.repo FROM check_commands named
         WHERE md5(named.command) = asked.hash AND named.command = asked.command AND named.name IS NOT NULL
         ORDER BY named.id DESC LIMIT 1
       ) newest`,
      { hashes: commands.map(hashOf), commands },
    );
    for (const { command, name, repo } of found) names.set(command, { name, repo });
    return names;
  }
}
