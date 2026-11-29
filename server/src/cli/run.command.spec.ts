import type { FlowRepository } from '../history/documents/flow.repository';
import type { CommandService } from '../pipeline/commands/command.service';
import type { PipelineService } from '../pipeline/pipeline.service';
import type { CliPersons } from './person';
import { RunCommand } from './run.command';

describe('RunCommand', () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  it("sends its Resume marked as a person's", async () => {
    const person = { login: 'ann', agents: null };
    const inProcess = jest.fn().mockResolvedValue({ exitCode: 0, message: 'ok' });
    const command = new RunCommand(
      {} as PipelineService,
      { inProcess } as unknown as CommandService,
      {} as FlowRepository,
      { resolve: async () => person } as unknown as CliPersons,
    );
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await command.run(['proj-1'], { prompt: 'go' });
    write.mockRestore();
    expect(inProcess).toHaveBeenCalledWith(
      'resume',
      'proj-1',
      { prompt: 'go', by: 'person' },
      expect.any(Function),
      person,
    );
  });
});
