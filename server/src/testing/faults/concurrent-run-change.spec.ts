import { spawnSync } from 'child_process';
import { join } from 'path';
import { databaseEnvText } from '../migrated-database.spec-helpers';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';

const SERVER_FOLDER = join(__dirname, '..', '..', '..');

describe('two writers that change the same column of one run', () => {
  it('both apply, one after the other, and nothing is lost', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      let applied = 0;
      const append = (text: string) => async () => {
        await runs.change('run-1', (run) => {
          applied += 1;
          run.prompt = `${run.prompt ?? ''}${text}`;
        });
      };
      await Promise.all([append('a')(), append('b')()]);
      expect((await runs.findRun('run-1'))!.prompt).toBe('ab');
      expect(applied).toBe(2);
    } finally {
      await db.close();
    }
  });

  it('applies again on the row as it is now when the second writer is another process', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const script = `
        const { Client } = require('pg');
        const client = new Client({
          host: process.env.DATABASE_HOST,
          port: Number(process.env.DATABASE_PORT),
          user: process.env.DATABASE_USER,
          password: process.env.DATABASE_PASSWORD,
          database: process.env.DATABASE_NAME,
        });
        client
          .connect()
          .then(() => client.query("UPDATE runs SET prompt = 'other'"))
          .then(() => client.end());
      `;
      let applied = 0;
      await runs.change('run-1', (run) => {
        applied += 1;
        if (applied === 1) {
          const child = spawnSync(process.execPath, ['-e', script], {
            cwd: SERVER_FOLDER,
            env: { ...process.env, ...databaseEnvText(db.root) },
          });
          expect(child.status).toBe(0);
        }
        run.prompt = `${run.prompt ?? ''}+mine`;
      });
      expect(applied).toBe(2);
      expect((await runs.findRun('run-1'))!.prompt).toBe('other+mine');
    } finally {
      await db.close();
    }
  });
});
