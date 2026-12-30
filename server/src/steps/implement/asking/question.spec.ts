import { mkdir, mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { sessionSlot } from '../../../agent/run/session';
import { agentFor } from '../../../config/agents/agents';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { sessionHome } from '../../../history/accounts/session-group';
import type { AgentStepRepository } from '../../../history/visits/agent-step.repository';
import { memoryAgentSteps } from '../../../testing/memory-agent-steps';
import { agentStateDir } from '../../../sandbox/launch/launch';
import type { RunEntity } from '../../../history/entities';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import { PlanChatStore, type StepAnswer } from '../../../history/backlog/plan-chat.store';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { storedState } from '../../../history/run-state';
import { answerSection, assumedLine, mayAsk, readAnswers, takeAnswers, waitForPlanner, withAssumed } from './question';

const QUESTION = 'Keep the cursor or the page number?';

/** A database with one waiting run, for a step that asks the planner. */
async function asking() {
  const db = await repositoryDatabase();
  const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
  const chat = db.app.get(PlanChatStore);
  const ask = (attemptId: string) =>
    waitForPlanner(run, { chat, clock: db.clock, step: 'implement', attemptId, startedAt: 'T0', question: QUESTION });
  return { db, run, chat, ask };
}

/** Where a step looks for its planner chat. */
interface Place {
  root: string;
  env: ReturnType<typeof testEnv>;
  steps: AgentStepRepository;
}

describe('a step that asks the planner', () => {
  it('waits with the planner reason, commits nothing and records one question for the attempt', async () => {
    const { db, run, chat, ask } = await asking();
    try {
      const result = await ask('attempt-1');
      await ask('attempt-1');

      expect(result.route).toEqual({
        to: 'wait',
        code: 'ASKS_PLANNER',
        reason: 'implement is waiting for the planner',
      });
      expect(result.outputs).toEqual([]);
      const questions = await chat.pendingQuestions(run.key);
      expect(questions).toMatchObject([{ key: 'ask-implement-attempt-1', from: 'implement', text: QUESTION }]);
      expect(await chat.pending(run.key)).toEqual([]);
      const stateReason = JSON.stringify({ code: 'ASKS_PLANNER', message: 'implement is waiting for the planner' });
      expect(storedState({ ...run, status: 'waiting', state: 'waiting', stateReason })).toMatchObject({
        state: 'waiting',
        reason: { code: 'ASKS_PLANNER' },
      });
    } finally {
      await db.close();
    }
  });

  it('records what the question is about only when the step says so', async () => {
    const { db, run, chat, ask } = await asking();
    try {
      await ask('attempt-1');
      await waitForPlanner(run, {
        chat,
        clock: db.clock,
        step: 'code-review-quality',
        attemptId: 'attempt-1',
        startedAt: 'T0',
        question: QUESTION,
        about: 'finding',
      });

      const [own, about] = await chat.pendingQuestions(run.key);
      expect(own).not.toHaveProperty('about');
      expect(about).toMatchObject({ key: 'ask-code-review-quality-attempt-1', about: 'finding' });
    } finally {
      await db.close();
    }
  });

  it('reads the planner answers once, after the step took them', async () => {
    const { db, run, chat } = await asking();
    try {
      await chat.appendEntry(run.key, {
        key: 'answer-ask-implement-attempt-1',
        role: 'planner',
        kind: 'answer',
        from: 'implement',
        text: 'Cursor, as in the brief.',
        at: '2026-01-01T00:00:00.000Z',
        state: 'pending',
      });

      const answers = await readAnswers(chat, run.key, 'implement');
      expect(answers.map((answer) => answer.text)).toEqual(['Cursor, as in the brief.']);
      expect(await readAnswers(chat, run.key, 'implement')).toHaveLength(1);
      await takeAnswers(chat, run.key, answers);
      expect(await readAnswers(chat, run.key, 'implement')).toEqual([]);
      expect(await readAnswers(undefined, run.key, 'implement')).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('reads every waiting answer oldest first, and takes them together', async () => {
    const { db, run, chat } = await asking();
    try {
      const answer = (key: string, text: string, at: string): PlanChatEntry => ({
        key,
        role: 'planner',
        kind: 'answer',
        from: 'implement',
        text,
        at,
        state: 'pending',
      });
      await chat.appendEntry(
        run.key,
        answer('answer-ask-implement-attempt-2', 'The page number.', '2026-01-01T00:00:05.000Z'),
      );
      await chat.appendEntry(
        run.key,
        answer('answer-ask-implement-attempt-1', 'Cursor, as in the brief.', '2026-01-01T00:00:00.000Z'),
      );

      const answers = await readAnswers(chat, run.key, 'implement');
      expect(answers.map((item) => item.text)).toEqual(['Cursor, as in the brief.', 'The page number.']);
      await takeAnswers(chat, run.key, answers);
      expect(await readAnswers(chat, run.key, 'implement')).toEqual([]);
    } finally {
      await db.close();
    }
  });

  describe('mayAsk', () => {
    const chat = {} as PlanChatStore;
    const env = testEnv();
    const roots: string[] = [];
    const root = async (): Promise<string> => {
      const dir = await mkdtemp(join(tmpdir(), 'swarmloop-may-ask-'));
      roots.push(dir);
      return dir;
    };
    afterEach(async () => {
      await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });
    const run = (parentRunId: number | null, currentStep = 'implement') =>
      ({ key: 'PROJ-1', parentRunId, currentStep }) as RunEntity;

    /** The place where the plan step of PROJ-1 left its chat, as the planner does. */
    async function planned(): Promise<Place> {
      const dir = await root();
      await mkdir(agentStateDir(dir, 'PROJ-1', sessionHome('plan')), { recursive: true });
      const { runtime } = agentFor(env, run(null), 'plan');
      const steps = memoryAgentSteps();
      await sessionSlot(steps, { runKey: 'PROJ-1', chatKey: 'PROJ-1', home: sessionHome('plan'), runtime }).save({
        chatId: 'c1',
        resumed: true,
        completed: true,
        killReason: null,
      });
      return { root: dir, env, steps };
    }
    const unplanned = async (): Promise<Place> => ({ root: await root(), env, steps: memoryAgentSteps() });

    it('lets a run that has a planner chat ask', async () => {
      expect(await mayAsk(run(null), chat, await planned())).toBe(true);
    });

    it('does not let a run ask that never planned, such as a review of another branch', async () => {
      expect(await mayAsk(run(null, 'code-review'), chat, await unplanned())).toBe(false);
    });

    it('does not let a run ask without a chat store', async () => {
      expect(await mayAsk(run(null), undefined, await planned())).toBe(false);
    });

    it('lets a subtask ask its parent only at the steps that ask', async () => {
      // A subtask asks its own planner, like any run: it needs the plan chat its own plan step left.
      const place = await planned();
      expect(await mayAsk(run(4), chat, place)).toBe(true);
      expect(await mayAsk(run(4, 'implement-improve'), chat, place)).toBe(true);
      expect(await mayAsk(run(4, 'code-review'), chat, place)).toBe(false);
      expect(await mayAsk(run(4), chat, await unplanned())).toBe(false);
    });
  });
});

describe('the answer section of a prompt', () => {
  const answer = { text: ' Cursor, as in the brief. ' } as StepAnswer;

  it('names the planner answer and tells the step to decide any further choice itself', () => {
    const { heading, body } = answerSection([answer]);
    expect(heading).toBe('Answer from the planner');
    expect(body).toMatch(/^Cursor, as in the brief\./);
    expect(body).toContain('Decide any further open choice yourself');
  });

  it('lists several answers oldest first, and says the later one holds where two differ', () => {
    const later = { text: 'The page number.' } as StepAnswer;
    const { body } = answerSection([answer, later]);
    expect(
      body.startsWith(
        'Cursor, as in the brief.\n\nThe page number.\n\nWhere two of these answers differ, the later one holds.\n\n',
      ),
    ).toBe(true);
    expect(body).toContain('Decide any further open choice yourself');
  });

  it('adds the line that the plan holds only to an answer given before the plan was last revised', () => {
    const before = { text: 'Cursor, as in the brief.', beforeRevision: true } as StepAnswer;
    const after = { text: 'The page number.' } as StepAnswer;
    const { body } = answerSection([before, after]);
    expect(
      body.startsWith(
        'Cursor, as in the brief.\n\nThis answer was given before the plan was last revised. Where the two differ, the plan holds.\n\nThe page number.\n\nWhere two of these answers differ, the later one holds.\n\n',
      ),
    ).toBe(true);
    expect(answerSection([after]).body).not.toContain('the plan holds');
  });

  it('leaves the line out of a conflict prompt, which asks for markOlder false', () => {
    const before = { text: 'Cursor, as in the brief.', beforeRevision: true } as StepAnswer;
    expect(answerSection([before], false).body).not.toContain('the plan holds');
  });

  it('writes a further question as one assumed: line of the handoff, and nothing without one', () => {
    expect(assumedLine('Which\n  page size?')).toBe('assumed: Which page size?');
    expect(withAssumed('done\n', QUESTION)).toBe(`done\nassumed: ${QUESTION}`);
    expect(withAssumed('done\n', undefined)).toBe('done\n');
    expect(withAssumed('done\n', '  ')).toBe('done\n');
  });
});
