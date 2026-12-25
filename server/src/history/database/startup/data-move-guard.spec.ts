import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { assertDataMoved } from './data-move-guard';

describe('assertDataMoved', () => {
  let root: string;
  const withDatabase = (folder: string): void => {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, 'swarmloop.sqlite'), '');
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'swarmloop-guard-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('refuses an empty data folder while the old folder holds the database, and names the move', () => {
    mkdirSync(join(root, 'data'));
    withDatabase('host-data');
    expect(() => assertDataMoved(root)).toThrow(SwarmloopError);
    expect(() => assertDataMoved(root)).toThrow(/scripts\/move-to-volumes\.sh/);
    expect(() => assertDataMoved(root)).toThrow(/Update section of docs\/getting-started\.md/);
  });

  it('passes when the data folder has a database, whatever the old folder holds', () => {
    withDatabase('data');
    withDatabase('host-data');
    expect(() => assertDataMoved(root)).not.toThrow();
  });

  it('passes when neither folder holds a database', () => {
    expect(() => assertDataMoved(root)).not.toThrow();
  });
});
