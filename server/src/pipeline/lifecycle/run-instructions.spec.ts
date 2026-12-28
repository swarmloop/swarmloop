import type { RunEntity } from '../../history/entities';
import { RunInstructions } from './run-instructions';

function setup(requirements: string | null) {
  const row = { key: 'run-1', prompt: 'build it' } as RunEntity;
  const written: { kind: string; body: string; by: string | undefined; file: string | undefined }[] = [];
  const runs = {
    change: async (_key: string, change: (row: RunEntity) => void) => {
      change(row);
      return row;
    },
  };
  const documents = {
    putDocument: async (_run: RunEntity, kind: string, body: string, by?: string, _within?: unknown, file?: string) => {
      written.push({ kind, body, by, file });
    },
    latestBody: async () => requirements,
  };
  const registry = { get: () => ({ capabilities: { prompt: false, revisesRequirements: false } }) };
  const instructions = new RunInstructions(runs as never, documents as never, registry as never);
  return { instructions, row, written };
}

describe('RunInstructions.storeInstructions', () => {
  it('stores the instructions document with its author and joins the text to the prompt', async () => {
    const { instructions, row, written } = setup(null);
    const prompt = await instructions.storeInstructions(row, 'plan', 'use tabs', 'planner');
    expect(prompt).toBe('build it\n\nuse tabs');
    expect(written).toEqual([{ kind: 'instructions:plan', body: 'use tabs', by: 'planner' }]);
  });

  it('writes the requirements revision without an author', async () => {
    const { instructions, row, written } = setup('{"prompt":"build it"}');
    await instructions.storeInstructions(row, 'plan', 'use tabs', 'person');
    expect(written.map((item) => [item.kind, item.by])).toEqual([
      ['instructions:plan', 'person'],
      ['requirements', undefined],
    ]);
  });

  it('keeps the command id on the instructions document, and not on the requirements revision', async () => {
    const { instructions, row, written } = setup('{"prompt":"build it"}');
    await instructions.storeInstructions(row, 'plan', 'use tabs', 'person', 'cmd-1');
    expect(written.map((item) => [item.kind, item.file])).toEqual([
      ['instructions:plan', 'cmd-1'],
      ['requirements', undefined],
    ]);
  });
});
