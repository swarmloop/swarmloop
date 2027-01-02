import type { AttachmentRef } from '../documents/attachments';
import { askedPictures, type PlanChatEntry, type PlanChatLog } from './plan-chat';

function file(id: string): AttachmentRef {
  return { id, name: `${id}.png`, size: 1 };
}

function entry(key: string, over: Partial<PlanChatEntry>): PlanChatEntry {
  return { key, role: 'planner', text: key, at: '2027-01-01T00:00:00Z', state: 'taken', ...over };
}

describe('askedPictures', () => {
  it('returns one list for each question or escalation of plan with files, in log order', () => {
    const log: PlanChatLog = {
      entries: [
        entry('q1', { from: 'plan', kind: 'question', attachments: [file('a'), file('b')] }),
        entry('e1', { from: 'plan', kind: 'escalation', attachments: [file('c')] }),
        entry('m1', { role: 'person', attachments: [file('d')] }),
        entry('a1', { from: 'plan', kind: 'answer', attachments: [file('e')] }),
        entry('q2', { from: 'implement', kind: 'question', attachments: [file('f')] }),
        entry('q3', { from: 'plan', kind: 'question' }),
        entry('q4', { from: 'plan', kind: 'question', attachments: [] }),
      ],
      revisions: [],
    };

    expect(askedPictures(log)).toEqual([[file('a'), file('b')], [file('c')]]);
  });
});
