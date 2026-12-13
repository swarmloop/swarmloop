import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { RunRepository } from '../history/runs/run.repository';
import { save } from '../testing/runs.spec-helpers';
import { createTestApp, type TestApp } from '../testing/test-app';

describe('the run log route for a signed-in person', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  const status = async (path: string): Promise<number> => {
    const response = await fetch(`${app.url}${path}`, { headers: app.auth });
    return response.status;
  };

  it('answers 404 for a run and a step that do not exist', async () => {
    expect(await status('/runs/nope/steps/plan/log')).toBe(404);
  });

  it('answers 404 for keys and steps that climb out of the log folder', async () => {
    expect(await status('/runs/..%2F..%2Fetc/steps/plan/log')).toBe(404);
    expect(await status('/runs/nope/steps/..%2F..%2Fpasswd/log')).toBe(404);
    expect(await status('/runs/%2e%2e/steps/plan/log')).toBe(404);
  });

  it('answers the bytes asked for with the file size and the first served offset in headers', async () => {
    await save(app.app.get(RunRepository), 'proj-1', 'implement', 'waiting');
    mkdirSync(join(app.root, 'data'), { recursive: true });
    writeFileSync(join(app.root, 'data', 'proj-1-implement-att-1-output.txt'), 'one\ntwo\nthree\n');
    const read = async (query: string) => {
      const response = await fetch(`${app.url}/runs/proj-1/steps/implement/log?${query}`, { headers: app.auth });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/plain');
      return {
        text: await response.text(),
        length: response.headers.get('x-log-length'),
        from: response.headers.get('x-log-from'),
      };
    };
    expect(await read('size=8')).toEqual({ text: 'three\n', length: '14', from: '8' });
    expect(await read('before=8&size=4')).toEqual({ text: 'two\n', length: '14', from: '4' });
  });
});
