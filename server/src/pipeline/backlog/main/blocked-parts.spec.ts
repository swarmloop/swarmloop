import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { NEEDS_ANSWERS } from '../../../contract/reasons/reason-words';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { backlogHarness } from './backlog.spec-helpers';

type Harness = Awaited<ReturnType<typeof backlogHarness>>;

async function withHarness(body: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await backlogHarness(3);
  try {
    await body(harness);
  } finally {
    await harness.scheduler().onModuleDestroy();
    await harness.db.close();
  }
}

const RECORD = 'epic_held_parts';
const BLOCKED = {
  status: 'waiting',
  currentStep: 'implement',
  reason: { code: 'GIT_RULES', message: 'rules' },
} as const;
const FAILED = { status: 'failed', currentStep: 'checks', reason: { code: 'CHECK_FAILED', message: 'red' } } as const;

/** An epic with parts in the states a spec names. Returns the epic and its parts. */
async function epicWith(h: Harness, parts: Record<string, Parameters<Harness['seedPart']>[2]>) {
  const epic = h.runs.newWaitingRun('epic', null, 'ada');
  await storeRun(h.runs, epic);
  const made = [];
  for (const [key, change] of Object.entries(parts)) made.push(await h.seedPart('epic', key, change));
  return { epic: (await h.runs.findRun('epic'))!, parts: made };
}

const resumes = (h: Harness) => h.accepts.filter((sent) => sent.type === 'resume');

describe('BlockedParts', () => {
  it('records a failed part and a part blocked on a person, and leaves out a limit, a question and a running part', () =>
    withHarness(async (h) => {
      const { epic, parts } = await epicWith(h, {
        failed: FAILED,
        blocked: BLOCKED,
        spend: { status: 'waiting', reason: { code: ERROR_CODES.SPEND_LIMIT, message: 'limit' } },
        asking: { status: 'waiting', reason: { code: NEEDS_ANSWERS, message: 'questions' } },
        going: { status: 'running', currentStep: 'implement' },
      });
      await h.blockedParts.record(epic, 'since-1', parts);
      expect(await h.documents.latestBody('epic', RECORD)).toBe('since-1\nfailed\nblocked');
    }));

  it('resumes each recorded part that is still blocked as a person does, once, and empties the record', () =>
    withHarness(async (h) => {
      const { epic, parts } = await epicWith(h, { failed: FAILED, blocked: BLOCKED, resumed: BLOCKED });
      await h.blockedParts.record(epic, 'since-1', parts);
      await h.moveRun('resumed', { status: 'running', currentStep: 'implement' });

      expect(await h.blockedParts.resume(epic, 'since-1')).toBe(true);
      expect(resumes(h)).toEqual([
        { type: 'resume', key: 'failed', idempotencyKey: 'epic-held-epic-since-1-failed' },
        { type: 'resume', key: 'blocked', idempotencyKey: 'epic-held-epic-since-1-blocked' },
      ]);
      expect(h.payloads.get('epic-held-epic-since-1-failed')).toEqual({ by: 'person', level: null });
      expect(await h.documents.latestBody('epic', RECORD)).toBe('');
      expect(await h.blockedParts.resume(epic, 'since-1')).toBe(false);
      expect(resumes(h)).toHaveLength(2);
    }));

  it('says false with no record, and empties a record of another wait without a resume', () =>
    withHarness(async (h) => {
      const { epic, parts } = await epicWith(h, { failed: FAILED });
      expect(await h.blockedParts.resume(epic, 'since-1')).toBe(false);
      await h.blockedParts.record(epic, 'since-1', parts);
      expect(await h.blockedParts.resume(epic, 'since-2')).toBe(false);
      expect(await h.documents.latestBody('epic', RECORD)).toBe('');
      expect(resumes(h)).toEqual([]);
    }));

  it('drops a part whose Resume is refused, so the epic is not held back and the next pass has nothing to send', () =>
    withHarness(async (h) => {
      const { epic, parts } = await epicWith(h, {
        conflict: { status: 'waiting', reason: { code: ERROR_CODES.REBASE_CONFLICT, message: 'conflict' } },
      });
      await h.blockedParts.record(epic, 'since-1', parts);
      h.refuseRebase('run is blocked');
      expect(await h.blockedParts.resume(epic, 'since-1')).toBe(true);
      expect(resumes(h)).toEqual([]);
      expect(await h.documents.latestBody('epic', RECORD)).toBe('');

      h.refuseRebase(null);
      expect(await h.blockedParts.resume(epic, 'since-1')).toBe(false);
      expect(resumes(h)).toEqual([]);
    }));
});
