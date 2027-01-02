import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import type { StepName } from '../../contract/steps/steps';
import { CommandRepository } from '../../history/commands/command.repository';
import { StepStatEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import { REASON } from '../../contract/states/run-state';
import { VisitRepository } from '../../history/visits/visit.repository';
import { VisitStartRepository } from '../../history/visits/visit-start.repository';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { renderQuestions } from '../../steps/research/record';
import { renderAnswers } from '../../steps/shared/questions/answers';
import { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import { save } from '../../testing/runs.spec-helpers';
import { createTestApp } from '../../testing/test-app';
import { installScripts } from '../lifecycle/driving/run-driver.spec-helpers';
import { AgentDoor } from '../../steps/shared/agent-start/agent-door';
import { PlannerTurns } from '../planner/turns';
import { StartGate } from '../commands/start-gate';
import { Reconciler } from './reconciler';

const KEY = 'PROJ-82';
const ESCALATION: PlanChatEntry = {
  key: 'escalate-ask-1',
  role: 'planner',
  kind: 'escalation',
  from: 'implement',
  text: 'Which pagination do you want?',
  at: '2026-01-01T00:01:00.000Z',
  state: 'pending',
};
const OTHER: PlanChatEntry = {
  key: 'escalate-ask-2',
  role: 'planner',
  kind: 'escalation',
  from: 'implement',
  text: 'Which cache do you want?',
  at: '2026-01-01T00:02:00.000Z',
  state: 'pending',
};
/** The line the person answers for an escalation: the same words the questions document holds. */
const line = (entry: PlanChatEntry) => `implement asks: ${entry.text} (asked ${entry.at})`;
const answer = (entry: PlanChatEntry, text: string) => `question: ${line(entry)}\nanswer: ${text}\n`;

type App = Awaited<ReturnType<typeof createTestApp>>;

/**
 * A run that waits for the person's answers to its questions, as a restart leaves it. Its visit of `step` was made on
 * the input before the answers, and `answers` is the answers document the person gave. The questions are escalated
 * as the planner does it, or, with `questions`, written as the `questions` document of a step that asked them itself.
 */
interface WaitingOptions {
  step?: StepName;
  questions?: string | null;
  /** The `review_questions` document a code review asked the person with, when it asked no chat question. */
  reviewQuestions?: string | null;
  /** When the visit of the step was started: after the answers, the step has read them. */
  startedAt?: string;
}

async function waitingRun(
  escalations: PlanChatEntry[],
  answers: string | null,
  {
    step = 'implement',
    questions = null,
    reviewQuestions = null,
    startedAt = new Date(Date.now() - 60_000).toISOString(),
  }: WaitingOptions = {},
) {
  const app = await createTestApp();
  installScripts(app, {}, [step]);
  const runs = app.app.get(RunRepository);
  const documents = app.app.get(DocumentRepository);
  const run = await save(runs, KEY, step, 'waiting');
  run.targetPath = mkdtempSync(join(tmpdir(), 'swarmloop-answered-'));
  await storeRun(runs, run);
  await documents.putDocument(run, 'requirements', `${JSON.stringify({ prompt: 'p', tickets: [] })}\n`);

  // The start the drive would make on this input, with its digest: the visit that the same-input check compares with.
  const seen = await app.app.get(AgentDoor).admitStep(KEY, step, {}, true);
  if (seen.kind !== 'admitted') throw new Error('the first start was refused');
  const now = new Date().toISOString();
  await app.app.get(VisitStartRepository).note({
    runId: run.id,
    step,
    attemptId: 'attempt-1',
    startedBy: 'person',
    level: null,
    inputDigest: seen.start.digest,
    startReason: null,
    rerunUnfinished: false,
    createdAt: startedAt,
  });
  await app.app.get(VisitRepository).saveStat(
    Object.assign(new StepStatEntity(), {
      runId: run.id,
      step,
      attempt: 1,
      attemptId: 'attempt-1',
      startedAt: now,
      finishedAt: now,
      durationMs: 0,
      status: 'waiting',
    }),
  );

  // The questions are escalated as the planner does it: the run waits for the person, then the answers come.
  for (const entry of escalations) {
    await app.app.get(PlanChatStore).appendEntry(KEY, entry);
    await app.app.get(PlannerTurns).escalate((await runs.findRun(KEY))!, entry);
  }
  // Each document is written against the run as the one before left it: a write can change the run's state.
  if (questions !== null) await documents.putDocument((await runs.findRun(KEY))!, ARTIFACTS.questions.kind, questions);
  if (reviewQuestions !== null) {
    await documents.putDocument((await runs.findRun(KEY))!, ARTIFACTS.reviewQuestions.kind, reviewQuestions);
  }
  const waiting = (await runs.findRun(KEY))!;
  if (answers !== null) await documents.putDocument(waiting, ARTIFACTS.answers.kind, answers);
  return { app, run: (await runs.findRun(KEY))! };
}

async function resumesOf(app: App, runId: number) {
  return (await app.app.get(CommandRepository).listForRun(runId)).filter((command) => command.type === 'resume');
}

async function resumeKeys(app: App, runId: number): Promise<(string | null)[]> {
  return (await resumesOf(app, runId)).map((command) => command.idempotencyKey);
}

describe('a run that waits for the answers to its questions, after a restart', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is resumed once with the key of its answered questions, and its planner takes the answer', async () => {
    const { app, run } = await waitingRun([ESCALATION], answer(ESCALATION, 'Cursor'));
    try {
      jest.spyOn(app.app.get(PlanConversation), 'visit').mockResolvedValue({ value: { reply: 'Use the cursor.' } });

      await app.app.get(Reconciler).resumeWaits();
      await app.app.get(Reconciler).resumeWaits();
      await app.settled();

      expect(await resumeKeys(app, run.id)).toEqual([expect.stringMatching(/^answer-[0-9a-f]{64}$/)]);
      const { entries } = await app.app.get(PlanChatStore).read(KEY);
      expect(entries.find((entry) => entry.key === ESCALATION.key)?.state).toBe('taken');
      expect(entries.some((entry) => entry.text === 'Use the cursor.')).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('is resumed once at code-review, and its planner takes the answer', async () => {
    const { app, run } = await waitingRun([ESCALATION], answer(ESCALATION, 'Cursor'), { step: 'code-review' });
    try {
      jest.spyOn(app.app.get(PlanConversation), 'visit').mockResolvedValue({ value: { reply: 'Use the cursor.' } });

      await app.app.get(Reconciler).resumeWaits();
      await app.app.get(Reconciler).resumeWaits();
      await app.settled();

      expect(await resumeKeys(app, run.id)).toEqual([expect.stringMatching(/^answer-[0-9a-f]{64}$/)]);
      const { entries } = await app.app.get(PlanChatStore).read(KEY);
      expect(entries.find((entry) => entry.key === ESCALATION.key)?.state).toBe('taken');
    } finally {
      await app.close();
    }
  });

  it('is resumed once at code-review on a question the review asked with no chat entry', async () => {
    const { app, run } = await waitingRun([], renderAnswers([['Which cache do you want?', 'Redis']]), {
      step: 'code-review',
      reviewQuestions: renderQuestions(['Which cache do you want?']),
    });
    try {
      await app.app.get(Reconciler).resumeWaits();
      await app.app.get(Reconciler).resumeWaits();
      await app.settled();

      expect(await resumeKeys(app, run.id)).toEqual([expect.stringMatching(/^answer-[0-9a-f]{64}$/)]);
    } finally {
      await app.close();
    }
  });

  it('is resumed once at research on a question no planner escalated, and the step goes on from the answer', async () => {
    const { app, run } = await waitingRun([], renderAnswers([['Which database?', 'Postgres']]), {
      step: 'research',
      questions: renderQuestions(['Which database?']),
    });
    try {
      await app.app.get(Reconciler).resumeWaits();
      await app.app.get(Reconciler).resumeWaits();
      await app.settled();

      expect(await resumeKeys(app, run.id)).toEqual([expect.stringMatching(/^answer-[0-9a-f]{64}$/)]);
      // The drive went on past the research wait: it started the next step as the machine, not the same-input wait.
      const starts = await app.app.get(VisitStartRepository).forRun(run.id);
      expect(starts.some((start) => start.step === 'plan' && start.startedBy === 'machine')).toBe(true);
      const after = (await app.app.get(RunRepository).findRun(KEY))!;
      expect(storedState(after).reason?.code).not.toBe(REASON.sameInput);
    } finally {
      await app.close();
    }
  });

  it('is not resumed while no question it escalated is answered', async () => {
    const { app, run } = await waitingRun([ESCALATION], null);
    try {
      await app.app.get(Reconciler).resumeWaits();
      expect(await resumesOf(app, run.id)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('is not resumed while one of its questions is still open', async () => {
    const { app, run } = await waitingRun([ESCALATION, OTHER], answer(ESCALATION, 'Cursor'));
    try {
      await app.app.get(Reconciler).resumeWaits();
      expect(await resumesOf(app, run.id)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('is not resumed once a person stopped it', async () => {
    const { app, run } = await waitingRun([ESCALATION], answer(ESCALATION, 'Cursor'));
    try {
      writeRunState(run, { status: 'stopped', currentStep: 'implement' });
      await storeRun(app.app.get(RunRepository), run);

      await app.app.get(Reconciler).resumeWaits();
      expect(await resumesOf(app, run.id)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('is not resumed while a step of this process holds it', async () => {
    const { app, run } = await waitingRun([ESCALATION], answer(ESCALATION, 'Cursor'));
    try {
      await app.app.get(Reconciler).start(() => true);
      await app.app.get(Reconciler).resumeWaits();
      expect(await resumesOf(app, run.id)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('is not resumed while a planner turn of the run runs', async () => {
    const { app, run } = await waitingRun([ESCALATION], answer(ESCALATION, 'Cursor'));
    try {
      let finish!: () => void;
      const turn = app.app
        .get(PlannerTurns)
        .exclusive(
          KEY,
          { id: 'held', at: '2026-01-01T00:00:00.000Z', text: '' },
          () => new Promise<void>((resolve) => (finish = resolve)),
        );

      await app.app.get(Reconciler).resumeWaits();
      expect(await resumesOf(app, run.id)).toEqual([]);

      finish();
      await turn;
    } finally {
      await app.close();
    }
  });
});

/** A part of an epic, parked as a restart leaves it: its wait `code`, its chat `entries` and its `documents`. */
async function parkedPart(options: {
  step: StepName;
  code: string;
  entries?: PlanChatEntry[];
  documents?: Record<string, string>;
  status?: 'waiting' | 'stopped';
}) {
  const app = await createTestApp();
  installScripts(app, {}, [options.step]);
  const runs = app.app.get(RunRepository);
  const epic = await save(runs, 'PROJ-EPIC', 'implement', 'waiting');
  const part = await runs.openSubtask('PROJ-EPIC-a', epic.id, 'a');
  const status = options.status ?? 'waiting';
  writeRunState(part, {
    status,
    currentStep: options.step,
    ownerPid: null,
    ...(status === 'waiting' ? { reason: { code: options.code, message: 'waits' } } : {}),
    at: new Date().toISOString(),
  });
  await storeRun(runs, part);
  for (const entry of options.entries ?? []) await app.app.get(PlanChatStore).appendEntry(part.key, entry);
  for (const [kind, body] of Object.entries(options.documents ?? {})) {
    await app.app.get(DocumentRepository).putDocument((await runs.findRun(part.key))!, kind, body);
  }
  return { app, part: (await runs.findRun(part.key))! };
}

const CHAT_ANSWER: PlanChatEntry = {
  key: 'answer-1',
  role: 'planner',
  kind: 'answer',
  from: 'implement',
  text: 'Use the cursor.',
  at: '2026-01-01T00:03:00.000Z',
  state: 'pending',
};

/** The answer entry `closeAsks` writes for ESCALATION: keyed by it, and listing it, before the ask is marked taken. */
const CLOSING_ANSWER: PlanChatEntry = {
  ...CHAT_ANSWER,
  key: `answer-${ESCALATION.key}`,
  closes: [ESCALATION.key],
};

describe('a part that holds a stored answer it has not read', () => {
  const twice = async (app: App): Promise<void> => {
    await app.app.get(Reconciler).resumeWaits();
    await app.app.get(Reconciler).resumeWaits();
    await app.settled();
  };

  it.each([
    ['a planner wait', 'ASKS_PLANNER'],
    ['a person wait', 'NEEDS_ANSWERS'],
    ['a same-input wait', 'SAME_INPUT'],
  ])('at implement with its answer in its chat, %s, is started once under the answer key', async (_name, code) => {
    const { app, part } = await parkedPart({ step: 'implement', code, entries: [CHAT_ANSWER] });
    try {
      await twice(app);
      expect(await resumeKeys(app, part.id)).toEqual(['subtask-answer-1']);
    } finally {
      await app.close();
    }
  });

  it('at implement is started once when the server stopped inside the close, the ask still pending', async () => {
    const { app, part } = await parkedPart({
      step: 'implement',
      code: 'ASKS_PLANNER',
      entries: [ESCALATION, CLOSING_ANSWER],
    });
    try {
      await twice(app);
      expect(await resumeKeys(app, part.id)).toEqual([`subtask-${CLOSING_ANSWER.key}`]);
    } finally {
      await app.close();
    }
  });

  it('at research with its answer in its answers document, a planner wait, is started once', async () => {
    const { app, part } = await parkedPart({
      step: 'research',
      code: 'ASKS_PLANNER',
      documents: {
        [ARTIFACTS.questions.kind]: renderQuestions(['Which database?']),
        [ARTIFACTS.answers.kind]: renderAnswers([['Which database?', 'Postgres']]),
      },
    });
    try {
      await twice(app);
      expect(await resumeKeys(app, part.id)).toEqual([expect.stringMatching(/^answer-[0-9a-f]{64}$/)]);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['is stopped', { status: 'stopped' as const, code: 'ASKS_PLANNER', entries: [CHAT_ANSWER] }],
    ['waits for its parts', { code: 'SUBTASK_WAITING', entries: [CHAT_ANSWER] }],
    ['was returned', { code: 'returned', entries: [CHAT_ANSWER] }],
    [
      'has a newer pending question',
      {
        code: 'NEEDS_ANSWERS',
        entries: [CHAT_ANSWER, { ...OTHER, kind: 'question' as const, at: '2026-01-01T00:09:00.000Z' }],
      },
    ],
    [
      'has a newer escalation nobody answered',
      { code: 'NEEDS_ANSWERS', entries: [CHAT_ANSWER, { ...OTHER, at: '2026-01-01T00:09:00.000Z' }] },
    ],
  ])('is not started when it %s', async (_name, options) => {
    const { app, part } = await parkedPart({ step: 'implement', ...options });
    try {
      await app.app.get(Reconciler).resumeWaits();
      const keys = await resumeKeys(app, part.id);
      expect(keys.filter((key) => key?.startsWith('subtask-'))).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('at code-review is not started by a handed-up implement answer', async () => {
    const { app, part } = await parkedPart({ step: 'code-review', code: 'ASKS_PLANNER', entries: [CHAT_ANSWER] });
    try {
      await app.app.get(Reconciler).resumeWaits();
      expect(await resumeKeys(app, part.id)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('is not started while a step of this process holds it', async () => {
    const { app, part } = await parkedPart({ step: 'implement', code: 'ASKS_PLANNER', entries: [CHAT_ANSWER] });
    try {
      await app.app.get(Reconciler).start(() => true);
      await app.app.get(Reconciler).resumeWaits();
      expect(await resumeKeys(app, part.id)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('is started once when the planner delivers the same answer after the wake', async () => {
    const { app, part } = await parkedPart({ step: 'implement', code: 'ASKS_PLANNER', entries: [CHAT_ANSWER] });
    try {
      await app.app.get(Reconciler).resumeWaits();
      const delivery = await app.app
        .get(StartGate)
        .resume(part, { by: 'planner', level: 0, event: 'subtask-answer-1', wait: true });
      await app.settled();
      expect(delivery).toBe('replayed');
      expect(await resumeKeys(app, part.id)).toEqual(['subtask-answer-1']);
    } finally {
      await app.close();
    }
  });
});
