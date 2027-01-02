import { storeRun } from '../../testing/store-run.spec-helpers';
import { HttpException } from '@nestjs/common';
import { DocumentRepository } from '../../history/documents/document.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { NEEDS_ANSWERS, REASON } from '../../contract/states/run-state';
import { askerOf } from '../../steps/shared/questions/question-parts';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { holdServices, seedBacklogTask } from '../../steps/shared/questions/question-holds.spec-helpers';
import { storedState } from '../../history/run-state';

const QUESTION = 'Which store?';

/** A backlog run waiting at research on one question, stored with its question. */
async function setup() {
  const db = await repositoryDatabase();
  const runs = db.app.get(RunRepository);
  const documents = db.app.get(DocumentRepository);
  const services = holdServices(db.app, db.clock);
  const run = await runs.openWaiting('going-1', '/target');
  run.currentStep = 'research';
  await storeRun(runs, run);
  await seedBacklogTask(db.app, 'going-1');
  await documents.putDocument(run, 'questions', `- ${QUESTION}\n`);
  const read = async () => {
    const row = await runs.findRun('going-1');
    return row && storedState(row);
  };
  return { db, documents, run, runs, read, ...services };
}

/** A run with no question, stored at its step with a reason: failed, or waiting on the code given. */
async function stopSetup(status: 'failed' | 'waiting', code: string) {
  const db = await repositoryDatabase();
  const runs = db.app.get(RunRepository);
  const documents = db.app.get(DocumentRepository);
  const services = holdServices(db.app, db.clock);
  const run = await runs.openWaiting('going-2', '/target');
  run.currentStep = 'implement';
  await storeRun(runs, run);
  await runs.release(run, { status, currentStep: 'implement', reason: { code, message: 'Stuck.' } });
  const read = async () => {
    const row = await runs.findRun('going-2');
    return row && storedState(row);
  };
  return { db, documents, run, runs, read, ...services };
}

describe('QuestionPassOn of a part', () => {
  it("passes nothing of a part's question, named or not, and refuses the command", async () => {
    const { db, run, documents, passOn, runs } = await setup();
    try {
      const part = await runs.openSubtask('going-1-a', run.id, 'a');
      await documents.putDocument(part, 'questions', '- Which queue?\n');
      expect(await passOn.pass('going-1-a', 'Which queue?', 'Yours.')).toEqual([]);
      expect(await passOn.pass('going-1-a', undefined, 'Yours.')).toEqual([]);
      await expect(passOn.passOrRefuse('going-1-a', 'Which queue?', 'Yours.')).rejects.toBeInstanceOf(HttpException);
      expect(await documents.latestBody('going-1-a', 'passed_on')).toBeNull();
    } finally {
      await db.close();
    }
  });
});

describe('QuestionPassOn records the pass on the parts', () => {
  it("marks the part's record of the passed copy as the person's and leaves an unlisted entry alone", async () => {
    const { db, run, documents, passOn, runs } = await setup();
    try {
      const part = await runs.openSubtask('going-1-a', run.id, 'a');
      const entry = (line: string) => ({ line, questions: ['Which queue?'], holder: 'backlog' });
      await documents.putDocument(part, 'question_record', JSON.stringify([entry(QUESTION), entry('Other copy')]));

      const asker = askerOf(part, part.currentStep);
      await documents.putDocument(
        run,
        'question_parts',
        ARTIFACTS.questionParts.format([
          { question: QUESTION, parts: { decide: QUESTION, sides: [], full: '', askedAt: 't', asker } },
        ]),
      );
      await runs.release(part, {
        status: 'waiting',
        reason: { code: REASON.asksPlanner, message: 'waiting for the backlog planner' },
      });

      expect(await passOn.pass('going-1', QUESTION, 'Yours.')).toEqual([QUESTION]);

      const wait = storedState((await runs.findRun('going-1-a'))!).reason;
      expect(wait?.code).toBe(NEEDS_ANSWERS);

      const record = JSON.parse((await documents.latestBody('going-1-a', 'question_record')) ?? '[]') as {
        line: string;
        holder: string;
      }[];
      expect(record.map((item) => [item.line, item.holder])).toEqual([
        [QUESTION, 'person'],
        ['Other copy', 'backlog'],
      ]);
    } finally {
      await db.close();
    }
  });
});

describe('QuestionPassOn', () => {
  it('passes the question to the person with the planner line, so the run waits for them', async () => {
    const { db, run, documents, passOn, read } = await setup();
    try {
      expect((await read())?.reason?.code).toBe(REASON.asksPlanner);
      expect(await passOn.pass('going-1', QUESTION, 'Only you can choose.')).toEqual([QUESTION]);
      expect((await read())?.reason?.code).toBe('NEEDS_ANSWERS');
      const stored = ARTIFACTS.passedOn.parse((await documents.latestBody(run.key, 'passed_on')) ?? '[]');
      expect(stored).toEqual([{ question: QUESTION, line: 'Only you can choose.', at: db.clock.iso() }]);
    } finally {
      await db.close();
    }
  });

  it('writes a question that is passed on twice once', async () => {
    const { db, run, documents, passOn } = await setup();
    try {
      await passOn.pass('going-1', QUESTION, 'First line.');
      expect(await passOn.pass('going-1', QUESTION, 'Second line.')).toEqual([]);
      const stored = ARTIFACTS.passedOn.parse((await documents.latestBody(run.key, 'passed_on')) ?? '[]');
      expect(stored.map((entry) => entry.line)).toEqual(['First line.']);
    } finally {
      await db.close();
    }
  });

  it('refuses, as a run command does, when the planner holds no such question', async () => {
    const { db, passOn } = await setup();
    try {
      await passOn.passOrRefuse('going-1', QUESTION, 'Yours.');
      await expect(passOn.passOrRefuse('going-1', QUESTION, 'Yours.')).rejects.toBeInstanceOf(HttpException);
      await expect(passOn.passOrRefuse('going-1', 'Another?', 'Yours.')).rejects.toBeInstanceOf(HttpException);
    } finally {
      await db.close();
    }
  });

  it.each([
    ['a failed run', 'failed', 'UNKNOWN_FAILURE'],
    ['a run waiting on a code its planner holds', 'waiting', REASON.stalled],
  ] as const)(
    'passes %s on with the planner line: the run waits on PASSED_ON with that line',
    async (_, status, code) => {
      const { db, run, documents, passOn, read } = await stopSetup(status, code);
      try {
        await passOn.passOrRefuse('going-2', undefined, 'Only you can spend.');
        expect(await read()).toMatchObject({
          state: 'waiting',
          reason: { code: REASON.passedOn, message: 'Only you can spend.' },
        });
        const stored = ARTIFACTS.passedOn.parse((await documents.latestBody(run.key, 'passed_on')) ?? '[]');
        expect(stored).toEqual([
          { question: 'stop:going-2:implement', line: 'Only you can spend.', at: db.clock.iso() },
        ]);
      } finally {
        await db.close();
      }
    },
  );

  it('leaves a held stop alone when its run moved on before the pass-on: nothing is recorded, and the act is refused', async () => {
    const { db, documents, run, runs, passOn, read } = await stopSetup('waiting', REASON.stalled);
    try {
      await runs.release(run, { status: 'waiting', reason: { code: REASON.queued, message: 'Queued again.' } });
      expect(await passOn.passStop('going-2', 'Too late.')).toBe(false);
      await expect(passOn.passOrRefuse('going-2', undefined, 'Too late.')).rejects.toBeInstanceOf(HttpException);
      expect((await read())?.reason?.code).toBe(REASON.queued);
      expect(await documents.latestBody(run.key, 'passed_on')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('refuses a stop of a run its planner does not hold, and a named question it does not hold', async () => {
    const { db, read, passOn } = await stopSetup('waiting', REASON.queued);
    try {
      await expect(passOn.passOrRefuse('going-2', undefined, 'Yours.')).rejects.toBeInstanceOf(HttpException);
      expect((await read())?.reason?.code).toBe(REASON.queued);
    } finally {
      await db.close();
    }
  });

  it('passes the question a run holds, and not the stop', async () => {
    const { db, documents, run, passOn, read } = await setup();
    try {
      await passOn.passOrRefuse('going-1', undefined, 'Only you can choose.');
      expect((await read())?.reason?.code).toBe('NEEDS_ANSWERS');
      const stored = ARTIFACTS.passedOn.parse((await documents.latestBody(run.key, 'passed_on')) ?? '[]');
      expect(stored.map((entry) => entry.question)).toEqual([QUESTION]);
    } finally {
      await db.close();
    }
  });
});
