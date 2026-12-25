import 'reflect-metadata';
import { createTestApp } from '../../../testing/test-app';
import type { TestApp } from '../../../testing/test-app';
import { RunDependencyRepository } from './run-dependency.repository';

describe('RunDependencyRepository', () => {
  let app: TestApp;
  let dependencies: RunDependencyRepository;

  beforeAll(async () => {
    app = await createTestApp();
    dependencies = app.app.get(RunDependencyRepository);
  });

  afterAll(async () => {
    await app.close();
  });

  it('writes the dependencies of a run and reads them both ways', async () => {
    await dependencies.replace(101, [102, 103]);
    await dependencies.replace(104, [102]);

    expect(await dependencies.dependenciesOf([101, 104, 105])).toEqual(
      new Map([
        [101, [102, 103]],
        [104, [102]],
      ]),
    );
    expect(await dependencies.dependentsOf([102, 103, 101])).toEqual(
      new Map([
        [102, [101, 104]],
        [103, [101]],
      ]),
    );
  });

  it('reads both directions of a run in run id order', async () => {
    await dependencies.replace(501, [504, 503]);
    await dependencies.replace(502, [501]);
    await dependencies.replace(505, [501]);

    expect(await dependencies.linksOf(501)).toEqual({ dependsOn: [503, 504], neededBy: [502, 505] });
    expect(await dependencies.linksOf(599)).toEqual({ dependsOn: [], neededBy: [] });
  });

  it('replaces the rows a run had and keeps one row for an id named twice', async () => {
    await dependencies.replace(201, [202, 203]);
    await dependencies.replace(201, [203, 204, 204]);

    expect((await dependencies.dependenciesOf([201])).get(201)).toEqual([203, 204]);
    expect((await dependencies.dependentsOf([202])).size).toBe(0);
  });

  it('marks the chained edges of a run: chainedOf reads only those, dependenciesOf reads all', async () => {
    await dependencies.replace(401, [402, 403, 404], [403, 999]);

    expect((await dependencies.chainedOf([401, 402])).get(401)).toEqual([403]);
    expect((await dependencies.dependenciesOf([401])).get(401)).toEqual([402, 403, 404]);

    await dependencies.replace(401, [402, 403]);
    expect((await dependencies.chainedOf([401])).size).toBe(0);
    expect((await dependencies.chainedOf([])).size).toBe(0);
  });

  it('removes the rows of a run in both directions', async () => {
    await dependencies.replace(301, [302]);
    await dependencies.replace(303, [301]);

    await dependencies.removeRun(301);

    expect((await dependencies.dependenciesOf([301, 303])).size).toBe(0);
    expect((await dependencies.dependentsOf([302, 301])).size).toBe(0);
  });

  it('reads nothing for no runs', async () => {
    expect((await dependencies.dependenciesOf([])).size).toBe(0);
    expect((await dependencies.dependentsOf([])).size).toBe(0);
  });
});
