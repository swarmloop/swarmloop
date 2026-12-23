import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { CheckCommandRepository } from './check-command.repository';

describe('CheckCommandRepository', () => {
  it('lists the commands of one attempt of a run, oldest first, and none of another attempt or run', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const run = await runs.begin('run-1', 'checks');
      const other = await runs.begin('run-2', 'checks');
      const commands = db.app.get(CheckCommandRepository);
      const draft = (runId: number, attemptId: string, commandIndex: number) => ({
        runId,
        attemptId,
        repo: 'app',
        command: `step ${commandIndex}`,
        commandIndex,
      });
      const first = await commands.add(draft(run.id, 'attempt-1', 0));
      await commands.add(draft(run.id, 'attempt-2', 0));
      const second = await commands.add(draft(run.id, 'attempt-1', 1));
      await commands.add(draft(other.id, 'attempt-1', 0));
      expect(await commands.listOfAttempt(run.id, 'attempt-1')).toEqual([first, second]);
      expect(await commands.listOfAttempt(run.id, 'missing')).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
