import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { withWorktree } from '../git/worktree-lock';
import { RunRepository } from '../history/runs/run.repository';
import { createTestApp, type TestApp } from './test-app';

describe('closing one app', () => {
  it('ends its queued writes, refuses its later ones, and leaves another app and the process queues running', async () => {
    const closedApp: TestApp = await createTestApp();
    const otherApp: TestApp = await createTestApp();
    try {
      const closedRuns = closedApp.app.get(RunRepository);
      const otherRuns = otherApp.app.get(RunRepository);
      await closedRuns.openWaiting('CLOSE-1', '');
      await otherRuns.openWaiting('CLOSE-2', '');

      const started = closedRuns.change('CLOSE-1', (run) => void (run.currentStep = 'research'));
      await closedApp.close();

      await expect(started).resolves.toMatchObject({ currentStep: 'research' });
      await expect(closedRuns.change('CLOSE-1', () => undefined)).rejects.toThrow('RunRepository.changes is closed');

      const changed = await otherRuns.change('CLOSE-2', (run) => void (run.currentStep = 'plan'));
      expect(changed.currentStep).toBe('plan');

      const folder = await mkdtemp(join(tmpdir(), 'swarmloop-app-close-'));
      await expect(withWorktree(folder, async () => 'ran')).resolves.toBe('ran');
    } finally {
      await otherApp.close();
    }
  });
});
