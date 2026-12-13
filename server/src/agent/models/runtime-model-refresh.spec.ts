import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { FakeCliSandbox } from '../../testing/fakes/fake-cli';
import { RuntimeModelRefresh } from './runtime-model-refresh';

const PAGE = `
| Model | Provider | Input | Cache write | Cache read | Output |
| --- | --- | --- | --- | --- | --- |
| Grok 4.7 | Cursor | $2 | - | $0.5 | $6 |
`;
const LIST = 'grok-4.7 - Grok 4.7\ngrok-4.7-high - Grok 4.7 High\n';
const DAY_MS = 86_400_000;

async function setup() {
  const db = await repositoryDatabase();
  const sandbox = new FakeCliSandbox();
  sandbox.script = (child) => {
    child.say(LIST);
    child.exit(0);
  };
  const config = new AppConfig(
    testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'model-refresh-')), CURSOR_API_KEY: 'key' }),
  );
  const refresh = new RuntimeModelRefresh(
    config,
    db.clock,
    sandbox as unknown as SandboxService,
    db.app.get(RuntimeModelsRepository),
  );
  return { db, refresh, sandbox, rows: db.app.get(RuntimeModelsRepository) };
}

describe('RuntimeModelRefresh', () => {
  let fetches: string[];
  let page: () => Promise<Response>;

  beforeEach(() => {
    fetches = [];
    page = () => Promise.resolve(new Response(PAGE, { status: 200 }));
    jest.spyOn(global, 'fetch').mockImplementation((url: unknown) => {
      fetches.push(String(url));
      return page();
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    runtimeFor('cursor').useModelList('');
  });

  it('fetches and stores the prices and the list of a due runtime, and gives the list to the runtime', async () => {
    const { db, refresh, rows } = await setup();
    try {
      await refresh.refreshDue();
      const row = await rows.find('cursor');
      expect(Object.keys(JSON.parse(row?.prices ?? '{}') as object)).toEqual(['grok-4.7']);
      expect(row).toMatchObject({
        modelList: LIST,
        failure: null,
        refreshedAt: db.clock.iso(),
        triedAt: db.clock.iso(),
      });
      expect(runtimeFor('cursor').efforts('grok-4.7')).toEqual(['high']);
      expect(fetches).toContain(runtimeFor('cursor').priceSource);
    } finally {
      await db.close();
    }
  });

  it('stores a failed try with its failure, keeps the old prices and does not try again within a day', async () => {
    const { db, refresh, rows } = await setup();
    try {
      await refresh.refreshDue();
      const old = (await rows.find('cursor'))?.prices;
      db.clock.advance(DAY_MS);
      page = () => Promise.resolve(new Response('down', { status: 503 }));
      const before = fetches.length;
      await refresh.refreshDue();
      const failed = await rows.find('cursor');
      expect(failed?.prices).toBe(old);
      expect(failed?.failure).toContain('503');
      expect(failed?.triedAt).toBe(db.clock.iso());
      const afterFailure = fetches.length;
      expect(afterFailure).toBeGreaterThan(before);
      db.clock.advance(DAY_MS - 1);
      await refresh.refreshDue();
      expect(fetches).toHaveLength(afterFailure);
    } finally {
      await db.close();
    }
  });

  it('stores the prices it read when the model list fails', async () => {
    const { db, refresh, sandbox, rows } = await setup();
    try {
      sandbox.script = (child) => child.exit(1);
      await refresh.refreshDue();
      const row = await rows.find('cursor');
      expect(Object.keys(JSON.parse(row?.prices ?? '{}') as object)).toEqual(['grok-4.7']);
      expect(row?.modelList).toBe('');
      expect(row?.failure).toContain('exited with 1');
    } finally {
      await db.close();
    }
  });

  it('stores the list it read when the price page fails', async () => {
    const { db, refresh, rows } = await setup();
    try {
      page = () => Promise.reject(new Error('network down'));
      await refresh.refreshDue();
      const row = await rows.find('cursor');
      expect(row).toMatchObject({ prices: '{}', modelList: LIST, failure: 'network down' });
    } finally {
      await db.close();
    }
  });

  it('reads a list again at the next start when the first read failed, so the start is not refused for a day', async () => {
    const { db, refresh, sandbox, rows } = await setup();
    try {
      sandbox.script = (child) => child.exit(1);
      await refresh.refreshDue();
      expect((await rows.find('cursor'))?.modelList).toBe('');
      sandbox.script = (child) => {
        child.say(LIST);
        child.exit(0);
      };
      await refresh.refreshDue();
      expect(await rows.find('cursor')).toMatchObject({ modelList: LIST, failure: null });
      expect(runtimeFor('cursor').efforts('grok-4.7')).toEqual(['high']);
    } finally {
      await db.close();
    }
  });
});
