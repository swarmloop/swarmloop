import type { RunEntity } from '../../../history/entities';
import { renderQuestions } from '../../research/record';
import { closeAsks, type AskTools } from './part-asks';

describe('closeAsks', () => {
  const run = { key: 'part', id: 3, status: 'waiting', currentStep: 'research' } as RunEntity;
  const question = 'Which one?\nOr the other?';

  it('removes a multi-line question whole from the part questions, and keeps the others', async () => {
    const written: Record<string, string> = { questions: renderQuestions([question, 'Other?']) };
    const tools = {
      documents: {
        latestBody: async (_key: string, kind: string) => written[kind] ?? null,
        putDocument: async (_run: RunEntity, kind: string, body: string) => void (written[kind] = body),
        appendLatest: async () => undefined,
      },
      chat: { appendEntry: async () => undefined, markTaken: async () => undefined },
      clock: { iso: () => '2026-01-01T00:00:00.000Z' },
      stored: async () => [{ questions: [question, 'Other?'] }],
    } as unknown as AskTools;

    await closeAsks(tools, run, { entries: [] }, { text: 'x', ids: [question] });

    expect(written.questions).toBe(renderQuestions(['Other?']));
  });
});
