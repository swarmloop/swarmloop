import { stat } from 'fs/promises';
import { basename, join } from 'path';
import type { PlanDrawing } from '../../../agent-result/definitions/plan/plan';
import type { AttachmentRef } from '../../../contract/documents/attachments';
import type { RunImageView } from '../../../contract/documents/run-files';
import type { RunEntity } from '../../../history/entities';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { DrawnPicture } from './draw';

/** What the plan step asks of a drawn picture: the question to put, one way for every approver. */
export function approvalQuestion(drawings: PlanDrawing[]): string {
  const labels = drawings.map((drawing) => (drawing.state ? `${drawing.page}, ${drawing.state}` : drawing.page));
  if (labels.length === 1) return `Do you approve the picture of ${labels[0]}? Answer OK, or say what to change.`;
  return [
    'Do you approve these pictures?',
    ...labels.map((label) => `- ${label}`),
    'Answer OK to approve them all, or name each picture to change and say what to change.',
  ].join('\n');
}

/** What asking for the OK of the drawn pictures left: nothing to ask, a question that waits, or the planner's answers, which the chain recorded. */
type Approval = { kind: 'none' } | { kind: 'waiting' } | { kind: 'answered' };

/** What the step lends the ask: the run, who approves, the way up and the folder of the run's images on disk. */
interface ApprovalAsk {
  run: RunEntity;
  approval: 'person' | 'planner';
  ops: Pick<SubtaskOps, 'askUp'>;
  imagesRoot: string;
}

/** The renders of a picture as the files of a question: each name with its route and size. */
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
 * Puts one question for all the drawn pictures through the one question path, with their renders and who approves it.
 * A question the person has to answer leaves the run waiting on it as any question does; when the planner answers at
 * once, the chain recorded its answer as the person's would be.
 */
export async function askApproval(ask: ApprovalAsk, drawn: DrawnPicture[]): Promise<Approval> {
  if (drawn.length === 0) return { kind: 'none' };
  const attachments = (await Promise.all(drawn.map(({ images }) => attachmentsOf(ask.imagesRoot, images)))).flat();
  const asked = await ask.ops.askUp(
    ask.run,
    {
      from: 'plan',
      text: approvalQuestion(drawn.map(({ drawing }) => drawing)),
      attachments,
      approval: ask.approval,
    },
    0,
  );
  return { kind: asked.answer === null ? 'waiting' : 'answered' };
}
