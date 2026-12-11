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

  it('answers the text asked for with the length of the whole log in a header', async () => {
    await save(app.app.get(RunRepository), 'proj-1', 'implement', 'waiting');
    mkdirSync(join(app.root, 'data'), { recursive: true });
    writeFileSync(join(app.root, 'data', 'proj-1-implement-att-1-output.txt'), 'one\ntwo\nthree\n');
    const response = await fetch(`${app.url}/runs/proj-1/steps/implement/log?tail=1`, { headers: app.auth });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('three\n');
    expect(response.headers.get('x-log-length')).toBe(String('one\ntwo\nthree\n'.length));
    expect(response.headers.get('content-type')).toContain('text/plain');
  });
});
