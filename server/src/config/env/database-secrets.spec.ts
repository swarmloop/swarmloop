import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { redact } from './redact';
import { databasePassword } from './database-password';
import { DatabaseSecrets } from './database-secrets';
import { AppConfig } from './env';
import { testEnv } from './env.spec-helpers';

/** Words the product writes in the texts it stores and shows: names of its own files, volumes and services. */
const PRODUCT_TEXT = 'swarmloop .swarmloop.json swarmloop-data swarmloop-postgres swarmloop-server postgres';

describe('DatabaseSecrets', () => {
  it('masks the database password while the app runs and not after it closes', () => {
    const secrets = new DatabaseSecrets(new AppConfig(testEnv({ DATABASE_PASSWORD: 'pg-pass-77' })));
    secrets.onModuleInit();
    expect(redact('login with pg-pass-77')).toBe('login with ***');
    secrets.onModuleDestroy();
    expect(redact('login with pg-pass-77')).toBe('login with pg-pass-77');
  });

  it("masks a password read from the password file and leaves the product's own words as they are", () => {
    const folder = mkdtempSync(join(tmpdir(), 'swarmloop-db-secrets-'));
    const password = '0123456789abcdef0123456789abcdef0123456789abcdef';
    const file = join(folder, 'password');
    writeFileSync(file, password);
    const secrets = new DatabaseSecrets(new AppConfig(testEnv({ DATABASE_PASSWORD: databasePassword('', file) })));
    secrets.onModuleInit();
    try {
      expect(redact(`login with ${password}`)).toBe('login with ***');
      expect(redact(PRODUCT_TEXT)).toBe(PRODUCT_TEXT);
    } finally {
      secrets.onModuleDestroy();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
