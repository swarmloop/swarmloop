import { FakeBacklogHost } from './fake-backlog-host';

describe('FakeBacklogHost', () => {
  it('counts the re-runs of a run per project', async () => {
    const host = new FakeBacklogHost();
    await expect(host.rerunFailedJobs('a', 9)).resolves.toEqual({ attempt: 2 });
    await expect(host.rerunFailedJobs('b', 9)).resolves.toEqual({ attempt: 2 });
    await expect(host.rerunFailedJobs('a', 9)).resolves.toEqual({ attempt: 3 });
  });
});
