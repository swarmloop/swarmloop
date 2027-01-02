import type { RunEntity } from '../../../history/entities';
import { renderQuestions } from '../../research/record';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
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

  describe('the answer entry of an escalation', () => {
    const escalations = ['escalate-1', 'escalate-2'].map((key, index): PlanChatEntry => ({
      key,
      role: 'planner',
      kind: 'escalation',
      from: 'implement',
      text: `Question ${index}?`,
      at: `2026-01-01T00:0${index}:00.000Z`,
      state: 'pending',
    }));
    const implementing = { ...run, currentStep: 'implement' };

    async function closing(between?: () => Promise<void>): Promise<PlanChatEntry[]> {
      const entries: PlanChatEntry[] = [];
      const tools = {
        documents: {
          latestBody: async () => null,
          putDocument: async () => undefined,
          appendLatest: async () => undefined,
          latestDocuments: async () => [],
        },
        chat: {
          appendEntry: async (_key: string, entry: PlanChatEntry) => void entries.push(entry),
          markTaken: async () => undefined,
        },
        clock: { iso: () => '2026-01-01T00:05:00.000Z' },
        stored: async () => [],
      } as unknown as AskTools;
      await closeAsks(tools, implementing, { entries: escalations }, { text: 'x', between });
      return entries;
    }

    it('lists every ask it closes, so each reads closed before it is marked taken', async () => {
      expect((await closing())[0].closes).toEqual(['escalate-1', 'escalate-2']);
    });

    it('lists none while a step that runs between must stand first, so each ask stays open until then', async () => {
      expect((await closing(async () => undefined))[0].closes).toEqual([]);
    });
  });
});
