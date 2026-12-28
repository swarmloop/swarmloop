import { plannedStatements } from '../../testing/query-count.spec-helpers';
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

  it('gives the newest name and repository of each command, skipping a newer row with no name', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-1', 'checks');
      const commands = db.app.get(CheckCommandRepository);
      const add = (command: string, name: string | null, repo: string) =>
        commands.add({ runId: run.id, attemptId: 'attempt-1', repo, command, commandIndex: 0, name });
      await add('npm test', 'unit', 'app');
      await add('npm test', 'tests', 'web');
      await add('npm test', null, 'web');
      await add('lint', 'lint', 'app');

      const names = await commands.namesOfCommands(['npm test', 'lint', 'never run']);
      expect(names).toEqual(
        new Map([
          ['npm test', { name: 'tests', repo: 'web' }],
          ['lint', { name: 'lint', repo: 'app' }],
        ]),
      );
      expect(await commands.namesOfCommands([])).toEqual(new Map());

      const { planned } = await plannedStatements(db.app, () => commands.namesOfCommands(['npm test', 'lint']));
      expect(planned).toHaveLength(1);
      expect(planned[0].sequentialScans).toEqual([]);
      expect(planned[0].indexes).toContain('IDX_check_commands_command');
    } finally {
      await db.close();
    }
  });

  it('reads the newest named row of each command, so the rows it visits do not grow with the history of the command', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-1', 'checks');
      const commands = db.app.get(CheckCommandRepository);
      const add = (command: string, name: string) =>
        commands.add({ runId: run.id, attemptId: 'attempt-1', repo: 'app', command, commandIndex: 0, name });
      await add('npm test', 'tests');
      await add('lint', 'lint');
      const before = await plannedStatements(db.app, () => commands.namesOfCommands(['npm test', 'lint']));
      for (let index = 0; index < 100; index++) await add('npm test', `tests-${index}`);
      const after = await plannedStatements(db.app, () => commands.namesOfCommands(['npm test', 'lint']));

      expect(after.result.get('npm test')).toEqual({ name: 'tests-99', repo: 'app' });
      expect(after.planned[0].visited).toBe(before.planned[0].visited);
    } finally {
      await db.close();
    }
  });
});
