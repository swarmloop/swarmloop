import type { PlanDrawing } from '../../../agent-result/definitions/plan/plan';
import type { RunEntity } from '../../../history/entities';
import { imagesDir } from '../../../history/files/run-paths';
import type { ChainAsked, ChainQuestion } from '../../shared/subtasks/subtask-ops';
import { drawPictures, type DrawnPicture } from './draw';
import { DRAWINGS_ENVIRONMENT, drawingRenderIn } from './drawings.spec-helpers';
import { listRunImages } from '../../../history/files/run-image-list';
import { approvalQuestion, askApproval } from './approval';
import { captureBaseline } from './baseline';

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

  /** The ask's lending: the run, the approver, the way up and the pictures on disk, the page as it is now among them. */
  async function lending(ops: ReturnType<typeof ways>['ops'], approval: 'person' | 'planner' = 'person') {
    await captureBaseline(made.render, ['overview']);
    return { run: RUN, approval, ops, imagesRoot, images: await listRunImages(made.config, 'PROJ-1') };
  }

  it('asks one question for several pictures, naming each by page and state, with all their renders', async () => {
    const { asked, ops } = ways();
    const pictures = await drawn({ page: 'overview', html }, { page: 'settings', state: 'menu', html });
    const result = await askApproval(await lending(ops), pictures);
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
    expect(question.attachments?.map((file) => file.name)).toEqual([
      'drawing-overview-20x10-light.png',
      'overview-20x10-light.png',
      'drawing-overview-20x10-dark.png',
      'overview-20x10-dark.png',
      'drawing-overview-390x844-light.png',
      'overview-390x844-light.png',
      'drawing-overview-390x844-dark.png',
      'overview-390x844-dark.png',
      'drawing-settings--menu-20x10-light.png',
      'drawing-settings--menu-20x10-dark.png',
    ]);
    expect(question.attachments?.[0]).toMatchObject({
      path: '/files/PROJ-1/images/plan/7/drawing-overview-20x10-light.png',
    });
    expect(question.attachments?.every((file) => file.size > 0)).toBe(true);
  });

  it('asks again with the explanation under the question, the same approver and the event the ask is for', async () => {
    const { asked, ops } = ways();
    const pictures = await drawn({ page: 'overview', html });
    const again = { explanation: ' Here is the look again. ', ask: '2026-01-01T00:00:00.000Z' };
    await askApproval({ ...(await lending(ops, 'planner')), again }, pictures);
    await askApproval(await lending(ops, 'planner'), pictures);
    expect(asked[0].question).toMatchObject({
      text: `${approvalQuestion([pictures[0].drawing])}\n\nHere is the look again.`,
      approval: 'planner',
      ask: again.ask,
    });
    expect(asked[1].question).not.toHaveProperty('ask');
    expect(asked[1].question.text).toBe(approvalQuestion([pictures[0].drawing]));
  });

  it('follows each new picture of a whole page with the page as it is now, in the same size and scheme', async () => {
    const { asked, ops } = ways();
    const screens = DRAWINGS_ENVIRONMENT.screens!;
    const render = {
      ...made.render,
      environment: {
        ...DRAWINGS_ENVIRONMENT,
        screens: {
          ...screens,
          schemes: ['light' as const],
          pages: [
            {
              name: 'home',
              path: '/',
              sizes: [
                { width: 1440, height: 900 },
                { width: 390, height: 844 },
              ],
            },
          ],
        },
      },
    };
    await captureBaseline(render, ['home']);
    const pictures = (
      await drawPictures(render, [
        { page: 'home', html },
        { page: 'home', state: 'menu', html },
      ])
    ).drawn;
    await askApproval({ ...(await lending(ops)), images: await listRunImages(made.config, 'PROJ-1') }, pictures);
    const files = asked[0].question.attachments ?? [];
    expect(files.map((file) => file.label)).toEqual([
      'New look: home, computer, light',
      'Now: home, computer, light',
      'New look: home, phone, light',
      'Now: home, phone, light',
      'New look: home, menu, computer, light',
      'New look: home, menu, phone, light',
    ]);
    expect(files[0].pair).toBe(files[1].pair);
    expect(files[2].pair).toBe(files[3].pair);
    expect(new Set(files.map((file) => file.pair)).size).toBe(4);
  });

  it('gives a page with no page as it is now the new look alone', async () => {
    const { asked, ops } = ways();
    const pictures = await drawn({ page: 'settings', html });
    await askApproval(await lending(ops), pictures);
    expect(asked[0].question.attachments?.map((file) => file.label)).toEqual([
      'New look: settings, phone, light',
      'New look: settings, phone, dark',
    ]);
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
    expect(await askApproval(await lending(ops), [])).toEqual({ kind: 'none' });
    expect(asked).toEqual([]);
  });

  it('reports the planner answers when the planner answered at once', async () => {
    const { asked, ops } = ways(['OK']);
    const pictures = await drawn({ page: 'overview', html }, { page: 'settings', html });
    const result = await askApproval(await lending(ops, 'planner'), pictures);
    expect(result).toEqual({ kind: 'answered' });
    expect(asked.map(({ question }) => question.approval)).toEqual(['planner']);
  });
});
