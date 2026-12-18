import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { databasePassword } from './database-password';

describe('databasePassword', () => {
  const folders: string[] = [];
  const folder = () => folders[folders.push(mkdtempSync(join(tmpdir(), 'swarmloop-db-password-'))) - 1];
  afterAll(() => folders.forEach((path) => rmSync(path, { recursive: true, force: true })));

  function fileWith(content: string): string {
    const file = join(folder(), 'password');
    writeFileSync(file, content);
    return file;
  }

  it('uses DATABASE_PASSWORD when set, whatever the file holds', () => {
    expect(databasePassword('from-env', fileWith('from-file'))).toBe('from-env');
  });

  it('reads the file when DATABASE_PASSWORD is empty and trims its trailing newline', () => {
    expect(databasePassword('', fileWith('from-file\n'))).toBe('from-file');
    expect(databasePassword(undefined, fileWith('from-file'))).toBe('from-file');
  });

  it('is empty when neither is set', () => {
    expect(databasePassword('', '')).toBe('');
    expect(databasePassword(undefined, undefined)).toBe('');
  });

  it('names the missing file and what to do', () => {
    const file = join(folder(), 'missing');
    expect(() => databasePassword('', file)).toThrow(file);
    expect(() => databasePassword('', file)).toThrow(/docker compose up.*DATABASE_PASSWORD/);
  });
});
