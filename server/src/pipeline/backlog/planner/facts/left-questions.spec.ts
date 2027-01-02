import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { ConflictException } from '@nestjs/common';
import { AppConfig } from '../../../../config/env/env';
import { testEnv } from '../../../../config/env/env.spec-helpers';
import { backlogMessageKey } from '../../../../history/backlog/message-key';
import { attachmentsDir, imagesDir } from '../../../../history/files/run-paths';
import type { BacklogTurnAction } from '../../../../agent-result/definitions/backlog-turn';
import { DocumentRepository } from '../../../../history/documents/document.repository';
import { storedState } from '../../../../history/run-state';
import { ARTIFACTS } from '../../../../steps/contract/artifacts';
import { turnResult, withPlanner } from '../planner-scenarios.spec-helpers';

type Harness = Parameters<Parameters<typeof withPlanner>[0]>[0];

const QUESTION = 'Which store?';

const WORDS = { label: 'New look: home, computer, light', pair: 'home-1440x900-light' };
const SHOWN = { id: 'going-1-plan-1-m.png', name: 'going-1-plan-1-m.png', size: 4, ...WORDS };
const IMAGE = {
  id: 'drawing-home.png',
  name: 'drawing-home.png',
  size: 4,
  path: '/files/going-1/images/plan/1/m.png',
  ...WORDS,
};

/** A task whose run waits at research on a question the planner holds, and the turn that took that question's event. */
async function asking(h: Harness, approval?: 'person' | 'planner') {
  const { backlogId } = await h.seed();
  await h.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
  await h.run('going-1', { status: 'waiting', currentStep: 'research', facts: { asksPlanner: true } });
  const run = (await h.runs.findRun('going-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
  const documents = h.app.get(DocumentRepository);
  await documents.putDocument(run, 'questions', `- ${QUESTION}\n`);
  if (approval) {
    const picture = join(imagesDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: h.root })), 'going-1'), 'plan', '1');
    mkdirSync(picture, { recursive: true });
    writeFileSync(join(picture, 'm.png'), 'png');
    const parts = { decide: QUESTION, sides: [], full: '', askedAt: h.clock.iso(), approval, attachments: [IMAGE] };
    await documents.putDocument(run, 'question_parts', JSON.stringify([{ question: QUESTION, parts }]));
  }
  const facts = { slug: 'going', runKey: 'going-1', questionId: QUESTION, question: QUESTION };
  await h.addEvent(backlogId, 'asks-planner:going-1:1:abc', 'run-asks-planner', facts);
  await h.chat.takeInto(backlogId, 'turn-1');
  const passed = async () =>
    ARTIFACTS.passedOn.parse((await documents.latestBody('going-1', ARTIFACTS.passedOn.kind)) ?? '[]');
  const reason = async () => storedState((await h.runs.findRun('going-1')) as never).reason?.code;
  return { backlogId, run, documents, passed, reason };
}

describe('LeftQuestions', () => {
  it('passes on a question its turn neither answered nor passed on, with the line and a chat line, once', () =>
    withPlanner(async (h) => {
      const { backlogId, passed, reason } = await asking(h);
      expect(await reason()).toBe('ASKS_PLANNER');

      await h.turns.apply('alpha', 'turn-1', turnResult('Looked at it.'));
      await h.turns.apply('alpha', 'turn-1', turnResult('Looked at it.'));

      expect(await reason()).toBe('NEEDS_ANSWERS');
      expect(await passed()).toEqual([
        {
          question: QUESTION,
          line: "The planner's turn ended without answering this question, so it goes to you.",
          at: h.clock.iso(),
        },
      ]);
      expect(await h.lines(backlogId)).toEqual([
        'Looked at it.',
        'My turn ended without answering the question of going-1, so it now goes to you.',
      ]);
    }));

  const handled: [string, BacklogTurnAction][] = [
    ['an answer', { action: 'answerRun', run: 'going-1', answers: [{ body: 'in memory' }], source: 'planner' }],
    ['a pass-on of its own', { action: 'passQuestion', run: 'going-1', reason: 'Yours.' }],
  ];

  it.each(handled)('passes nothing on for a question its turn handled with %s', (_name, action) =>
    withPlanner(async (h) => {
      const { backlogId, passed } = await asking(h);

      await h.turns.apply('alpha', 'turn-1', turnResult('', action));

      expect(await passed()).toEqual([]);
      expect((await h.lines(backlogId)).join('\n')).not.toContain('ended without answering');
    }),
  );

  it('passes on a question whose only command in the turn is a message to its run', () =>
    withPlanner(async (h) => {
      const { backlogId, passed } = await asking(h);

      await h.turns.apply(
        'alpha',
        'turn-1',
        turnResult('Wrote to it.', { action: 'planChat', run: 'going-1', message: 'use memory' }),
      );

      expect((await passed()).map((entry) => entry.line)).toEqual([
        "The planner's turn ended without answering this question, so it goes to you.",
      ]);
      expect(await h.lines(backlogId)).toContain(
        'My turn ended without answering the question of going-1, so it now goes to you.',
      );
    }));

  it('passes on the question beside the one its turn answered or passed on by id', () =>
    withPlanner(async (h) => {
      const { backlogId, run, documents, passed } = await asking(h);
      await documents.putDocument(run, 'questions', `- ${QUESTION}\n- Which queue?\n`);
      await h.addEvent(backlogId, 'asks-planner:going-1:1:def', 'run-asks-planner', {
        slug: 'going',
        runKey: 'going-1',
        questionId: 'Which queue?',
        question: 'Which queue?',
      });
      await h.chat.takeInto(backlogId, 'turn-1');

      await h.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', { action: 'passQuestion', run: 'going-1', question: QUESTION, reason: 'Yours.' }),
      );

      expect((await passed()).map((entry) => entry.question)).toEqual(['Which queue?']);
    }));

  it('skips a question the person answered meanwhile, with no refusal', () =>
    withPlanner(async (h) => {
      const { backlogId, run, documents, passed } = await asking(h);
      await documents.putDocument(run, 'answers', `question: ${QUESTION}\nanswer: in memory\n`);

      await h.turns.apply('alpha', 'turn-1', turnResult(''));

      expect(await passed()).toEqual([]);
      expect(await h.lines(backlogId)).toEqual([]);
      expect((await h.backlogs.events(backlogId, 100)).map((event) => event.kind)).not.toContain('command-refused');
    }));
  const answer = turnResult('', {
    action: 'answerRun',
    run: 'going-1',
    answers: [{ body: 'in memory' }],
    source: 'planner',
  });
  const LEFT_CHAT = 'My turn ended without answering the question of going-1, so it now goes to you.';

  it('carries a question whose answer the run refused to the next turn, which passes it on as it ends', () =>
    withPlanner(async (h) => {
      const { backlogId, passed, reason } = await asking(h);
      h.failNext(new ConflictException('going-1 is not running'));
      await h.turns.apply('alpha', 'turn-1', answer);

      expect(await reason()).toBe('ASKS_PLANNER');
      expect(await passed()).toEqual([]);
      const refused = (await h.backlogs.events(backlogId, 100)).filter((event) => event.kind === 'command-refused');
      expect(refused.map((event) => event.facts)).toMatchObject([
        { run: 'going-1', reason: 'going-1 is not running', questions: QUESTION },
      ]);

      const taken = await h.chat.takeInto(backlogId, 'turn-2');
      expect(taken.events.map((event) => event.kind)).toEqual(['command-refused']);
      await h.turns.apply('alpha', 'turn-2', turnResult(''));

      expect(await reason()).toBe('NEEDS_ANSWERS');
      expect((await passed()).map((entry) => entry.question)).toEqual([QUESTION]);
      expect((await h.lines(backlogId)).filter((line) => line === LEFT_CHAT)).toHaveLength(1);
    }));

  it('passes the question on at once when the next answer is refused for the same reason', () =>
    withPlanner(async (h) => {
      const { backlogId, passed, reason } = await asking(h);
      h.failNext(new ConflictException('going-1 is not running'));
      await h.turns.apply('alpha', 'turn-1', answer);
      await h.chat.takeInto(backlogId, 'turn-2');
      h.failNext(new ConflictException('going-1 is not running'));
      await h.turns.apply('alpha', 'turn-2', answer);

      expect(await reason()).toBe('NEEDS_ANSWERS');
      expect((await passed()).map((entry) => entry.question)).toEqual([QUESTION]);
      expect((await h.lines(backlogId)).filter((line) => line === LEFT_CHAT)).toHaveLength(1);
      const refused = (await h.backlogs.events(backlogId, 100)).filter((event) => event.kind === 'command-refused');
      expect(refused).toHaveLength(1);
    }));
});

describe('LeftQuestions of a part', () => {
  /** A part of the task's run that waits on a question, and the turn that took an event for it. */
  async function partAsking(h: Harness) {
    const { backlogId, run, passed } = await asking(h);
    const part = await h.runs.openSubtask('going-1-a', run.id, 'a');
    await h.run('going-1-a', { status: 'waiting', currentStep: 'research', facts: { asksPlanner: true } });
    await h.app.get(DocumentRepository).putDocument(part, 'questions', '- Which queue?\n');
    const facts = { slug: 'going', runKey: 'going-1-a', questionId: 'Which queue?', question: 'Which queue?' };
    await h.addEvent(backlogId, 'asks-planner:going-1-a:1:abc', 'run-asks-planner', facts);
    await h.chat.takeInto(backlogId, 'turn-1');
    const partPassed = async () =>
      ARTIFACTS.passedOn.parse(
        (await h.app.get(DocumentRepository).latestBody('going-1-a', ARTIFACTS.passedOn.kind)) ?? '[]',
      );
    const reason = async () => storedState((await h.runs.findRun('going-1-a')) as never).reason?.code;
    return { backlogId, passed, partPassed, reason };
  }

  it("copies no image of a part's picture question and passes nothing when its turn passes it on", () =>
    withPlanner(async (h) => {
      const { backlogId, partPassed } = await partAsking(h);
      const picture = join(imagesDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: h.root })), 'going-1'), 'plan', '1');
      mkdirSync(picture, { recursive: true });
      writeFileSync(join(picture, 'm.png'), 'png');
      const part = (await h.runs.findRun('going-1-a')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
      const parts = {
        decide: 'Which queue?',
        sides: [],
        full: '',
        askedAt: h.clock.iso(),
        approval: 'person',
        attachments: [IMAGE],
      };
      await h.app
        .get(DocumentRepository)
        .putDocument(part, 'question_parts', JSON.stringify([{ question: 'Which queue?', parts }]));

      await h.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', { action: 'passQuestion', run: 'going-1-a', question: 'Which queue?', reason: 'Please look.' }),
      );

      expect(await partPassed()).toEqual([]);
      const messages = (await h.chat.lastMessages(backlogId, 10)).messages;
      expect(messages.flatMap((message) => message.attachments)).toEqual([]);
    }));

  it("passes nothing of a part's question to the person when its turn ends", () =>
    withPlanner(async (h) => {
      const { backlogId, partPassed, reason } = await partAsking(h);
      const before = await reason();

      await h.turns.apply('alpha', 'turn-1', turnResult('Looked at it.'));

      expect(await partPassed()).toEqual([]);
      expect(await reason()).toBe(before);
      expect((await h.lines(backlogId)).join('\n')).not.toContain('going-1-a');
    }));
});

describe('LeftQuestions with the approval of a picture', () => {
  it('passes a question the person approves on with its images in the chat line', () =>
    withPlanner(async (h) => {
      const { backlogId, passed } = await asking(h, 'person');

      await h.turns.apply('alpha', 'turn-1', turnResult(''));

      expect((await passed()).map((entry) => entry.question)).toEqual([QUESTION]);
      const messages = (await h.chat.lastMessages(backlogId, 10)).messages;
      expect(messages.map((message) => message.attachments)).toEqual([[SHOWN]]);
      expect(
        existsSync(
          join(
            attachmentsDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: h.root })), backlogMessageKey(backlogId)),
            SHOWN.name,
          ),
        ),
      ).toBe(true);
    }));

  it('never passes a question the planner approves on as the turn ends', () =>
    withPlanner(async (h) => {
      const { backlogId, passed, reason } = await asking(h, 'planner');

      await h.turns.apply('alpha', 'turn-1', turnResult(''));

      expect(await passed()).toEqual([]);
      expect(await reason()).toBe('ASKS_PLANNER');
      expect(await h.lines(backlogId)).toEqual([]);
    }));

  it('asks the next turn again about a question the planner approves and left unanswered', () =>
    withPlanner(async (h) => {
      const { backlogId } = await asking(h, 'planner');

      await h.turns.apply('alpha', 'turn-1', turnResult(''));

      const asked = (await h.backlogs.events(backlogId, 100)).filter((event) => event.kind === 'run-asks-planner');
      // The event that gave the turn the question, and the one that gives it to the next turn.
      expect(asked.map((event) => event.facts.questionId)).toEqual([QUESTION, QUESTION]);
    }));

  it('puts the images of a question the planner passes on in the chat line that says so', () =>
    withPlanner(async (h) => {
      const { backlogId } = await asking(h, 'person');

      await h.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', { action: 'passQuestion', run: 'going-1', question: QUESTION, reason: 'Please look.' }),
      );

      const messages = (await h.chat.lastMessages(backlogId, 10)).messages;
      expect(messages.map((message) => [message.text, message.attachments])).toEqual([['Please look.', [SHOWN]]]);
    }));
});
