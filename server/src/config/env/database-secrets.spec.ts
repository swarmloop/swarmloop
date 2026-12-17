import { redact } from './redact';
import { DatabaseSecrets } from './database-secrets';
import { AppConfig } from './env';
import { testEnv } from './env.spec-helpers';

describe('DatabaseSecrets', () => {
  it('masks the database password while the app runs and not after it closes', () => {
    const secrets = new DatabaseSecrets(new AppConfig(testEnv({ DATABASE_PASSWORD: 'pg-pass-77' })));
    secrets.onModuleInit();
    expect(redact('login with pg-pass-77')).toBe('login with ***');
    secrets.onModuleDestroy();
    expect(redact('login with pg-pass-77')).toBe('login with pg-pass-77');
  });
});
