import { imagesDir } from '../../../history/files/run-paths';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { RunEntity } from '../../../history/entities';
import type { ChainAsked, ChainQuestion } from '../../shared/subtasks/subtask-ops';
import { approvalQuestion, askApproval } from './approval';
import { drawMockups } from './draw';
import { mockupRenderIn } from './mockups.spec-helpers';

const RUN = { key: 'PROJ-1' } as RunEntity;
const html = '<html></html>';

/** What the one question path is asked, and what it answers: the next of `answers`, or no answer yet. */
function ways(answers: (string | null)[] = []) {
  const asked: { question: ChainQuestion; level: number }[] = [];
  const ops = {
    askUp: (_run: RunEntity, question: ChainQuestion, level: number): Promise<ChainAsked> => {
      asked.push({ question, level });
      return Promise.resolve({ asked: 'starter', level: 1, answer: answers.shift() ?? null });
    },
  };
  return { asked, ops };
}

describe('asking for the OK of the drawn mockups', () => {
  const made = mockupRenderIn();
  afterAll(made.remove);
  const imagesRoot = imagesDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: made.root })), 'PROJ-1');

  async function drawn(...changes: ('new' | 'redesign' | 'small')[]) {
    const mockups = changes.map((change, index) => ({ screen: `screen-${index}`, change, html }));
    return (await drawMockups(made.render, mockups)).drawn;
  }

  it('asks one question per new or redesigned screen, with its pictures and who approves it', async () => {
    const { asked, ops } = ways();
    const result = await askApproval({ run: RUN, approval: 'person', ops, imagesRoot }, await drawn('new', 'redesign'));
    expect(result).toEqual({ kind: 'waiting' });
    expect(asked.map(({ question }) => question.text)).toEqual([
      'Do you approve the mockup of screen-0? Answer OK, or say what to change.',
      'Do you approve the mockup of screen-1? Answer OK, or say what to change.',
    ]);
    expect(asked[0].question).toEqual({
      from: 'plan',
      text: approvalQuestion('screen-0'),
      approval: 'person',
      attachments: [
        expect.objectContaining({
          name: 'mockup-screen-0-1440x900-light.png',
          path: '/files/PROJ-1/images/plan/7/mockup-screen-0-1440x900-light.png',
        }),
        expect.objectContaining({
          name: 'mockup-screen-0-390x844-light.png',
          path: '/files/PROJ-1/images/plan/7/mockup-screen-0-390x844-light.png',
        }),
      ],
    });
    expect(asked[0].question.attachments?.every((file) => file.size > 0)).toBe(true);
  });

  it('asks nothing for a small change', async () => {
    const { asked, ops } = ways();
    expect(await askApproval({ run: RUN, approval: 'person', ops, imagesRoot }, await drawn('small'))).toEqual({
      kind: 'none',
    });
    expect(asked).toEqual([]);
  });

  it('reports the planner answers when the planner answered at once', async () => {
    const { asked, ops } = ways(['OK', 'make it wider']);
    const result = await askApproval({ run: RUN, approval: 'planner', ops, imagesRoot }, await drawn('new', 'new'));
    expect(result).toEqual({ kind: 'answered' });
    expect(asked.every(({ question }) => question.approval === 'planner')).toBe(true);
  });
});
