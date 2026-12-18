import { readFileSync } from 'fs';
import { join } from 'path';
import { redact } from './redact';
import { DatabaseSecrets } from './database-secrets';
import { AppConfig } from './env';
import { testEnv } from './env.spec-helpers';
import { resolveRepoRoot } from './repo-root';

/** Words the product writes in the texts it stores and shows: names of its own files, volumes and services. */
const PRODUCT_TEXT = 'swarmloop .swarmloop.json swarmloop-data swarmloop-postgres swarmloop-server postgres';

/** The password compose gives the database when none is set, in each place compose names it. */
function composeDefaultPasswords(): string[] {
  const compose = readFileSync(join(resolveRepoRoot(undefined, __dirname), 'compose.yml'), 'utf8');
  return [...compose.matchAll(/\$\{DATABASE_PASSWORD:-([^}]+)\}/g)].map((match) => match[1]);
}

describe('DatabaseSecrets', () => {
  it('masks the database password while the app runs and not after it closes', () => {
    const secrets = new DatabaseSecrets(new AppConfig(testEnv({ DATABASE_PASSWORD: 'pg-pass-77' })));
    secrets.onModuleInit();
    expect(redact('login with pg-pass-77')).toBe('login with ***');
    secrets.onModuleDestroy();
    expect(redact('login with pg-pass-77')).toBe('login with pg-pass-77');
  });

  it("masks compose's default password and leaves the product's own words as they are", () => {
    const defaults = composeDefaultPasswords();
    expect(defaults.length).toBeGreaterThan(0);
    for (const password of new Set(defaults)) {
      const secrets = new DatabaseSecrets(new AppConfig(testEnv({ DATABASE_PASSWORD: password })));
      secrets.onModuleInit();
      try {
        expect(redact(`login with ${password}`)).toBe('login with ***');
        expect(redact(PRODUCT_TEXT)).toBe(PRODUCT_TEXT);
      } finally {
        secrets.onModuleDestroy();
      }
    }
  });
});
