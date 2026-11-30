import { stat } from 'fs/promises';
import { basename, join } from 'path';
import type { AttachmentRef } from '../../../contract/documents/attachments';
import type { RunImageView } from '../../../contract/documents/run-files';
import type { RunEntity } from '../../../history/entities';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { DrawnMockup } from '../visit-state';

/** What the plan step asks of a drawn mockup: the question to put, per screen, one way for every approver. */
export function approvalQuestion(screen: string): string {
  return `Do you approve the mockup of ${screen}? Answer OK, or say what to change.`;
}

/** What asking for the OK of the drawn mockups left: nothing to ask, a question that waits, or the planner's answers, which the chain recorded. */
type Approval = { kind: 'none' } | { kind: 'waiting' } | { kind: 'answered' };

/** What the step lends the ask: the run, who approves, the way up and the folder of the run's images on disk. */
interface ApprovalAsk {
  run: RunEntity;
  approval: 'person' | 'planner';
  ops: Pick<SubtaskOps, 'askUp'>;
  imagesRoot: string;
}

/** The mockup pictures as the files of a question: each name with its route and size. */
async function attachmentsOf(imagesRoot: string, images: RunImageView[]): Promise<AttachmentRef[]> {
  return Promise.all(
    images.map(async (image) => {
      const name = basename(image.path);
      const size = (await stat(join(imagesRoot, image.step, image.round, decodeURIComponent(name)))).size;
      return { id: decodeURIComponent(name), name: decodeURIComponent(name), size, path: image.path };
    }),
  );
}

/**
 * Puts one question per drawn screen that is new or redesigned through the one question path, with the mockup pictures
 * and who approves it. A small change asks nothing. A question the person has to answer leaves the run waiting on it as
 * any question does; when the planner answers at once, the chain recorded its answers as the person's would be.
 */
export async function askApproval(ask: ApprovalAsk, drawn: DrawnMockup[]): Promise<Approval> {
  const screens = drawn.filter(({ mockup }) => mockup.change !== 'small');
  let waiting = false;
  let answered = false;
  for (const { mockup, images } of screens) {
    const question = approvalQuestion(mockup.screen);
    const asked = await ask.ops.askUp(
      ask.run,
      {
        from: 'plan',
        text: question,
        attachments: await attachmentsOf(ask.imagesRoot, images),
        approval: ask.approval,
      },
      0,
    );
    if (asked.answer === null) waiting = true;
    else answered = true;
  }
  if (waiting) return { kind: 'waiting' };
  return answered ? { kind: 'answered' } : { kind: 'none' };
}
