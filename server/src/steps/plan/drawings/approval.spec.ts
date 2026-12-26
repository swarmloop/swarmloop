import type { PlanDrawing } from '../../../agent-result/definitions/plan/plan';
import type { RunEntity } from '../../../history/entities';
import { imagesDir } from '../../../history/files/run-paths';
import type { ChainAsked, ChainQuestion } from '../../shared/subtasks/subtask-ops';
import { drawPictures, type DrawnPicture } from './draw';
import { drawingRenderIn } from './drawings.spec-helpers';
import { approvalQuestion, askApproval } from './approval';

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

describe('asking for the OK of the drawn pictures', () => {
  const made = drawingRenderIn();
  afterAll(made.remove);
  const imagesRoot = imagesDir(made.config, 'PROJ-1');

  async function drawn(...drawings: PlanDrawing[]): Promise<DrawnPicture[]> {
    return (await drawPictures(made.render, drawings)).drawn;
  }

  it('asks one question for several pictures, naming each by page and state, with all their renders', async () => {
    const { asked, ops } = ways();
    const pictures = await drawn({ page: 'overview', html }, { page: 'settings', state: 'menu', html });
    const result = await askApproval({ run: RUN, approval: 'person', ops, imagesRoot }, pictures);
    expect(result).toEqual({ kind: 'waiting' });
    expect(asked).toHaveLength(1);
    const { question } = asked[0];
    expect(question.text).toBe(
      [
        'Do you approve these pictures?',
        '- overview',
        '- settings, menu',
        'Answer OK to approve them all, or name each picture to change and say what to change.',
      ].join('\n'),
    );
    expect(question.from).toBe('plan');
    expect(question.approval).toBe('person');
    expect(question.attachments).toEqual([
      expect.objectContaining({
        name: 'drawing-overview-20x10-light.png',
        path: '/files/PROJ-1/images/plan/7/drawing-overview-20x10-light.png',
      }),
      expect.objectContaining({ name: 'drawing-overview-20x10-dark.png' }),
      expect.objectContaining({ name: 'drawing-overview-390x844-light.png' }),
      expect.objectContaining({ name: 'drawing-overview-390x844-dark.png' }),
      expect.objectContaining({ name: 'drawing-settings--menu-20x10-light.png' }),
      expect.objectContaining({ name: 'drawing-settings--menu-20x10-dark.png' }),
    ]);
    expect(question.attachments?.every((file) => file.size > 0)).toBe(true);
  });

  it('keeps the text of one picture, a state included', () => {
    expect(approvalQuestion([{ page: 'overview', html }])).toBe(
      'Do you approve the picture of overview? Answer OK, or say what to change.',
    );
    expect(approvalQuestion([{ page: 'settings', state: 'menu', html }])).toBe(
      'Do you approve the picture of settings, menu? Answer OK, or say what to change.',
    );
  });

  it('asks nothing when nothing was drawn', async () => {
    const { asked, ops } = ways();
    expect(await askApproval({ run: RUN, approval: 'person', ops, imagesRoot }, [])).toEqual({ kind: 'none' });
    expect(asked).toEqual([]);
  });

  it('reports the planner answers when the planner answered at once', async () => {
    const { asked, ops } = ways(['OK']);
    const pictures = await drawn({ page: 'overview', html }, { page: 'settings', html });
    const result = await askApproval({ run: RUN, approval: 'planner', ops, imagesRoot }, pictures);
    expect(result).toEqual({ kind: 'answered' });
    expect(asked.map(({ question }) => question.approval)).toEqual(['planner']);
  });
});
