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

    expect((await dependencies.linksOf(101)).dependsOn).toEqual([102, 103]);
    expect((await dependencies.linksOf(104)).dependsOn).toEqual([102]);
    expect((await dependencies.linksOf(105)).dependsOn).toEqual([]);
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

    expect((await dependencies.linksOf(201)).dependsOn).toEqual([203, 204]);
    expect((await dependencies.dependentsOf([202])).size).toBe(0);
  });

  it('removes the rows of a run in both directions', async () => {
    await dependencies.replace(301, [302]);
    await dependencies.replace(303, [301]);

    await dependencies.removeRun(301);

    expect((await dependencies.linksOf(301)).dependsOn).toEqual([]);
    expect((await dependencies.linksOf(303)).dependsOn).toEqual([]);
    expect((await dependencies.dependentsOf([302, 301])).size).toBe(0);
  });

  it('removeRuns drops the rows where each run waits and where others wait for it', async () => {
    await dependencies.replace(301, [302]);
    await dependencies.replace(303, [301]);
    await dependencies.replace(305, [306]);
    await dependencies.replace(307, [303]);

    await dependencies.removeRuns([301, 303]);

    expect((await dependencies.linksOf(301)).dependsOn).toEqual([]);
    expect((await dependencies.linksOf(303)).dependsOn).toEqual([]);
    expect((await dependencies.linksOf(307)).dependsOn).toEqual([]);
    expect((await dependencies.linksOf(305)).dependsOn).toEqual([306]);
  });

  it('reads nothing for no runs', async () => {
    expect((await dependencies.dependentsOf([])).size).toBe(0);
  });
});
