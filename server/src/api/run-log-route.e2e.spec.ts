import { writeFileSync } from 'fs';
import { logMessages } from '../contract/readable-log/readable-log';
import { runtimeFor } from '../integrations/agent-runtime/agent-runtime.registry';
import { runLogPath } from '../core/output/run-logs';
import { RunRepository } from '../history/runs/run.repository';
import { save } from '../testing/runs.spec-helpers';
import { createTestApp, type TestApp } from '../testing/test-app';

const reader = runtimeFor('claude').logEvent;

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

  it('answers the bytes asked for as a page with the file size, the first served offset and the messages', async () => {
    await save(app.app.get(RunRepository), 'proj-1', 'implement', 'waiting');
    writeFileSync(runLogPath(app.root, 'proj-1', 'setup-output'), 'one\ntwo\nthree\n');
    const read = async (query: string) => {
      const response = await fetch(`${app.url}/runs/proj-1/steps/setup/log?${query}`, { headers: app.auth });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');
      return response.json();
    };
    expect(await read('size=8')).toEqual({ text: 'three\n', length: 14, from: 8 });
    expect(await read('size=8&messages=1')).toEqual({
      text: 'three\n',
      length: 14,
      from: 8,
      messages: logMessages('three\n', reader),
    });
    expect(await read('before=8&size=4&messages=1')).toEqual({
      text: 'two\n',
      length: 14,
      from: 4,
      messages: logMessages('two\n', reader),
    });
  });
});
