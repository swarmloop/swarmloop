import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { ChecksStep1795000000000, renamedPhases } from './1795000000000-checks-step';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

const STORED = [
  '["requirements","brainstorm","implementation","code-review","ci"]',
  '["requirements","code-review"]',
  '["requirements","brainstorm"]',
  '["requirements","implementation"]',
  '["planning","implementation","checks","ci"]',
  '{',
];

describe('ChecksStep migration', () => {
  it('turns stored requirements and brainstorm phases into planning and adds checks where implementation was', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-checks-migration-'));
    const old = new DataSource({
      ...oldDatabaseOptions(root),
      migrations: migrations.slice(0, migrations.indexOf(ChecksStep1795000000000)),
    });
    await old.initialize();
    try {
      await insert(old, 'runs', { id: 1, key: 'proj-1', status: 'waiting', current_step: 'implement' });
      for (const phases of STORED) {
        await insert(old, 'flows', { run_id: 1, phases, created_at: '2026-01-01T00:00:00.000Z' });
      }
      const runner = old.createQueryRunner();
      try {
        await new ChecksStep1795000000000().up(runner);
        await new ChecksStep1795000000000().up(runner);
      } finally {
        await runner.release();
      }
      const rows = await old.query<{ phases: string }[]>('SELECT phases FROM flows ORDER BY id');
      expect(rows.map((row) => row.phases)).toEqual([
        '["planning","implementation","checks","code-review","ci"]',
        '["planning","code-review"]',
        '["planning"]',
        '["planning","implementation","checks"]',
        '["planning","implementation","checks","ci"]',
        '{',
      ]);
    } finally {
      await old.destroy();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps one planning and one checks however many old names a list has', () => {
    expect(renamedPhases(['requirements', 'brainstorm', 'planning', 'implementation', 'checks'])).toEqual([
      'planning',
      'implementation',
      'checks',
    ]);
  });
});
