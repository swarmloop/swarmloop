import { stat } from 'fs/promises';
import { basename, join } from 'path';
import type { PlanDrawing } from '../../../agent-result/definitions/plan/plan';
import type { AttachmentRef } from '../../../contract/documents/attachments';
import { PHONE_BELOW_PX, type RunImageView } from '../../../contract/documents/run-files';
import type { RunEntity } from '../../../history/entities';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import { drawingName } from '../../shared/screens/look-files';
import { BASELINE_ROUND } from './baseline';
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
  /** The run's pictures as listed on disk, which hold the page as it is now. */
  images: RunImageView[];
  /** What the agent says to the person when it asks again, and the event that ask is for: set together. */
  again?: { explanation: string; ask: string };
}

/** What a picture is called to a person: `New look` or `Now`, its page and state, the size kind and the scheme. */
function labelOf(prefix: 'New look' | 'Now', drawing: PlanDrawing, image: RunImageView): string {
  const where = drawing.state ? `${drawing.page}, ${drawing.state}` : drawing.page;
  const size = image.width < PHONE_BELOW_PX ? 'phone' : 'computer';
  return `${prefix}: ${where}, ${size}, ${image.scheme}`;
}

/** A picture as a file of a question: its name with its route, size and words. `pair` is equal for a new look and the page as it is now. */
async function refOf(imagesRoot: string, image: RunImageView, label: string, pair: string): Promise<AttachmentRef> {
  const name = decodeURIComponent(basename(image.path));
  const size = (await stat(join(imagesRoot, image.step, image.round, name))).size;
  return { id: name, name, size, path: image.path, label, pair };
}

/** The page as it is now, in the size and scheme of a render of a whole page, when the run kept it. */
function nowOf(images: RunImageView[], drawing: PlanDrawing, render: RunImageView): RunImageView | undefined {
  if (drawing.state !== undefined) return undefined;
  return images.find(
    (image) =>
      image.kind === 'screenshot' &&
      image.step === 'plan' &&
      image.round === BASELINE_ROUND &&
      image.screen === drawing.page &&
      image.width === render.width &&
      image.height === render.height &&
      image.scheme === render.scheme,
  );
}

/** The renders of a picture as the files of a question; after each render of a whole page comes the page as it is now. */
async function attachmentsOf(ask: ApprovalAsk, { drawing, images }: DrawnPicture): Promise<AttachmentRef[]> {
  const refs: AttachmentRef[] = [];
  for (const render of images) {
    const pair = `${drawingName(drawing.page, drawing.state)}-${render.width}x${render.height}-${render.scheme}`;
    refs.push(await refOf(ask.imagesRoot, render, labelOf('New look', drawing, render), pair));
    const now = nowOf(ask.images, drawing, render);
    if (now) refs.push(await refOf(ask.imagesRoot, now, labelOf('Now', drawing, now), pair));
  }
  return refs;
}

/**
 * Puts one question for all the drawn pictures through the one question path, with their renders and who approves it.
 * A question the person has to answer leaves the run waiting on it as any question does; when the planner answers at
 * once, the chain recorded its answer as the person's would be.
 */
export async function askApproval(ask: ApprovalAsk, drawn: DrawnPicture[]): Promise<Approval> {
  if (drawn.length === 0) return { kind: 'none' };
  const attachments = (await Promise.all(drawn.map((picture) => attachmentsOf(ask, picture)))).flat();
  const asked = await ask.ops.askUp(
    ask.run,
    {
      from: 'plan',
      text: [
        approvalQuestion(drawn.map(({ drawing }) => drawing)),
        ...(ask.again ? [ask.again.explanation.trim()] : []),
      ].join('\n\n'),
      attachments,
      approval: ask.approval,
      ...(ask.again ? { ask: ask.again.ask } : {}),
    },
    0,
  );
  return { kind: asked.answer === null ? 'waiting' : 'answered' };
}
