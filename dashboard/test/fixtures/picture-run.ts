import type { FlowView } from '@contract/api';
import type { ConversationView } from '@contract/backlog/plan-chat';
import type { AttachmentRef } from '@contract/documents/attachments';
import type { RunFilesView } from '@contract/documents/run-files';
import { pngOf } from '../../../server/src/testing/png';
import { runLog, waitingStep } from './run-steps';
import { stateRunFlow } from './run-fixtures';

/** The key of the run that waits for a person's OK of eight pictures at their real sizes. */
export const PICTURE_RUN_KEY = 'run-pictures';

const ASKED_AT = '2026-01-01T12:00:00.000Z';
const ENTRY_KEY = 'escalation-plan-1';
const SIZES = { computer: { width: 1425, height: 1658 }, phone: { width: 375, height: 2746 } } as const;
const DRAWINGS = (['light', 'dark'] as const).flatMap((scheme) =>
  (['computer', 'phone'] as const).map((size) => ({ scheme, size, ...SIZES[size] })),
);

interface Picture {
  ref: AttachmentRef;
  bytes: Buffer;
}

/** Each drawing as a `New look` followed by its `Now`, with the words and the pair the contract says. */
function pictures(): Picture[] {
  return DRAWINGS.flatMap(({ scheme, size, width, height }) =>
    (['New look', 'Now'] as const).map((which) => {
      const stem = `home-${width}x${height}-${scheme}`;
      const name = which === 'Now' ? `${stem}.png` : `drawing-${stem}.png`;
      const round = which === 'Now' ? 'baseline' : '1';
      const bytes = pngOf(width, height);
      const ref: AttachmentRef = {
        id: name,
        name,
        size: bytes.length,
        path: `/files/${PICTURE_RUN_KEY}/images/plan/${round}/${name}`,
        label: `${which}: Home, ${size}, ${scheme}`,
        pair: `home-${size}-${scheme}`,
      };
      return { ref, bytes };
    }),
  );
}

let built: Picture[] | undefined;

function shown(): Picture[] {
  built ??= pictures();
  return built;
}

const EXPLANATION =
  'I redrew the home page for the new look, in a computer size and a phone size, in the light and the dark scheme. ' +
  'Beside each new drawing is the page as it is now, in the same size and scheme, so you can compare them one by one. ' +
  'The header keeps its place, the cards move into one column on the phone, and the long list of runs now scrolls ' +
  'inside its own box instead of pushing the page down. The phone pictures are tall because they show the whole page ' +
  'to its end: scroll each one to read the lower part, where the run list and the footer are. Colours follow the ' +
  'theme in both schemes, and nothing here changes how the page behaves, only how it looks. If one of the drawings ' +
  'is wrong, say which and why, and I will draw only that one again.';

function attachments(): AttachmentRef[] {
  return shown().map((picture) => picture.ref);
}

const DECIDE = [
  'Do you approve these pictures?',
  ...DRAWINGS.map(({ scheme, size }) => `Home, ${size}, ${scheme}: the new look beside the page now`),
].join('\n');

/** The flow of the run: it waits at `plan` for the person, with one open question that shows the pictures. */
function pictureFlow(): FlowView {
  const flow = stateRunFlow(PICTURE_RUN_KEY, {
    title: 'Draw the home page for the new look',
    step: 'plan',
    code: 'NEEDS_ANSWERS',
    on: 'person',
    attempts: 1,
    message: 'Waiting for your answers',
    sentence: 'Answer the open questions before the run continues.',
  });
  return {
    ...flow,
    actions: [],
    files: emptyFiles(),
    items: [
      {
        kind: 'question',
        id: ENTRY_KEY,
        label: DECIDE,
        answer: '',
        parts: {
          decide: DECIDE,
          sides: [{ who: 'planner', text: EXPLANATION }],
          full: '',
          askedAt: ASKED_AT,
          asker: 'plan',
          entry: ENTRY_KEY,
          attachments: attachments(),
          approval: 'person',
        },
      },
    ],
  };
}

function emptyFiles(): RunFilesView {
  return { images: [], attachments: [], checkFiles: [], reports: [] };
}

/** The plan chat of the run: the ask as one escalation entry with the pictures, and the question it leaves open. */
function pictureConversation(): ConversationView {
  return {
    composer: 'plan',
    replying: false,
    entries: [
      {
        key: ENTRY_KEY,
        role: 'planner',
        from: 'plan',
        kind: 'escalation',
        text: `${DECIDE}\n${EXPLANATION}`,
        at: ASKED_AT,
        state: 'taken',
        attachments: attachments(),
      },
    ],
    revisions: [],
    questions: [
      {
        kind: 'question',
        id: ENTRY_KEY,
        text: DECIDE,
        answer: '',
        askedAt: ASKED_AT,
        attachments: attachments(),
        approval: 'person',
      },
    ],
  };
}

/** What the run's routes answer: its flow, conversation, files, plan step and pictures; undefined for any other route. */
export function pictureAnswer(pathname: string): { status: number; body: unknown } | undefined {
  const prefix = `/runs/${PICTURE_RUN_KEY}`;
  if (pathname === prefix) return { status: 200, body: pictureFlow() };
  if (pathname === `${prefix}/conversation`) return { status: 200, body: pictureConversation() };
  if (pathname === `${prefix}/files`) return { status: 200, body: emptyFiles() };
  if (pathname === `${prefix}/steps/plan`) return { status: 200, body: waitingStep('plan') };
  if (pathname === `${prefix}/steps/plan/log`) return { status: 200, body: runLog('plan') };
  if (pathname === `${prefix}/steps/plan/transcript`) return { status: 200, body: { events: [], before: null } };
  const picture = shown().find((one) => one.ref.path === pathname);
  return picture ? { status: 200, body: picture.bytes } : undefined;
}
