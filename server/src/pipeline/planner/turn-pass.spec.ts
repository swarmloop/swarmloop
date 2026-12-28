import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/states/run-state';
import { HostUnavailable } from '../../core/errors/swarmloop-error';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import type { AgentDoor } from '../../steps/shared/agent-start/agent-door';
import type { HopGate } from '../lifecycle/driving/hop-gate';
import { HopRun } from '../lifecycle/driving/hop-run';
import { PlannerTurnPass } from './turn-pass';
import { PlannerTurns } from './turns';
import type { HeldTurn } from './stops/held-turn';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';

const KEY = 'PROJ-1';

describe('PlannerTurnPass', () => {
  it('a question turn whose model host did not answer leaves the run waiting with HOST_UNAVAILABLE and its retryAt, and ends the drive', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting(KEY, '/target');
      const down = new HostUnavailable('api.anthropic.com', 'API Error: 502', '2026-01-01T00:05:00.000Z');
      const turns = {
        next: async () => 'question',
        raise: async () => false,
        answer: () => Promise.reject(down),
      } as unknown as PlannerTurns;
      const door = { takeRefusal: () => null } as unknown as AgentDoor;
      const asked: string[] = [];
      const hop = {
        askChain: async (key: string) => {
          asked.push(key);
          return { message: 'asked' };
        },
      } as unknown as HopGate;
      const pass = new PlannerTurnPass(runs, turns, door, hop, () => Promise.reject(new Error('no plan step')));

      await expect(pass.run(KEY, new Set(), new HopRun(runs, KEY))).resolves.toEqual({ message: down.message });

      const run = (await runs.findRun(KEY))!;
      expect(run.status).toBe('waiting');
      expect(storedState(run).reason).toEqual({
        code: ERROR_CODES.HOST_UNAVAILABLE,
        since: expect.any(String),
        on: 'outside',
        message: down.message,
        retryAt: down.retryAt,
      });
      expect(asked).toEqual([]);
    } finally {
      await db.close();
    }
  });

  describe('an escalation a step wrote', () => {
    const passOf = async (turns: Partial<Record<keyof PlannerTurns, unknown>>) => {
      const db = await repositoryDatabase();
      const runs = db.app.get(RunRepository);
      await runs.openWaiting(KEY, '/target');
      const door = { takeRefusal: () => null } as unknown as AgentDoor;
      const pass = new PlannerTurnPass(runs, turns as unknown as PlannerTurns, door, {} as HopGate, async () => ({
        exitCode: 0,
        message: 'ok',
      }));
      return { db, runs, pass };
    };

    it('ends the pass before any message is taken when the run raised one', async () => {
      const taken: string[] = [];
      const { db, runs, pass } = await passOf({
        raise: async () => true,
        next: async () => 'message',
        take: async () => {
          taken.push('take');
          return 'kept';
        },
      });
      try {
        await expect(pass.run(KEY, new Set(), new HopRun(runs, KEY))).resolves.toBeNull();
        expect(taken).toEqual([]);
      } finally {
        await db.close();
      }
    });

    it('leaves the run waiting at its step when a changing reply escalated, and goes to plan-improve otherwise', async () => {
      for (const raised of [true, false]) {
        let first = true;
        const { db, runs, pass } = await passOf({
          raise: async () => (first ? ((first = false), false) : raised),
          next: async () => 'message',
          take: async () => 'changed',
        });
        try {
          const result = await pass.run(KEY, new Set(), new HopRun(runs, KEY));
          expect(result).toEqual(raised ? null : { step: 'plan-improve' });
          expect((await runs.findRun(KEY))!.status).toBe('waiting');
        } finally {
          await db.close();
        }
      }
    });
  });

  describe('a turn the door refuses for the same input', () => {
    const refusal = {
      message: 'Not started again: same input as visit 1; asked the planner of this run',
      startLevel: 1,
      question: { from: 'plan', text: 'refused' },
    } as NonNullable<ReturnType<AgentDoor['takeRefusal']>>;

    /** A pass whose one turn of `kind` the door refuses: the refusal is kept after the turn, as the door keeps it. */
    async function refusedTurn(kind: 'question' | 'answer' | 'stop') {
      const db = await repositoryDatabase();
      const runs = db.app.get(RunRepository);
      await runs.openWaiting(KEY, '/target');
      let calls = 0;
      const door = { takeRefusal: () => (++calls === 2 ? refusal : null) } as unknown as AgentDoor;
      let taken = false;
      const turns = {
        raise: async () => false,
        next: async () => {
          if (taken) return null;
          taken = true;
          return kind;
        },
        answer: async () => false,
        settle: async () => false,
        hold: async () => false,
      } as unknown as PlannerTurns;
      const chainAsked: string[] = [];
      const hop = {
        askChain: async (key: string) => {
          chainAsked.push(key);
          return { message: 'asked up' };
        },
      } as unknown as HopGate;
      const pass = new PlannerTurnPass(runs, turns, door, hop, () => Promise.reject(new Error('no plan step')));
      return { db, runs, pass, chainAsked };
    }

    it('takes a refused question turn as its own escalation: the chain is not asked and the run waits', async () => {
      const { db, runs, pass, chainAsked } = await refusedTurn('question');
      try {
        await expect(pass.run(KEY, new Set(), new HopRun(runs, KEY))).resolves.toBeNull();
        expect(chainAsked).toEqual([]);
        expect(storedState((await runs.findRun(KEY))!).reason?.code).not.toBe(REASON.sameInput);
      } finally {
        await db.close();
      }
    });

    it('asks the chain at the refusal level for a refused answer turn and for a refused stop turn', async () => {
      for (const kind of ['answer', 'stop'] as const) {
        const { db, runs, pass, chainAsked } = await refusedTurn(kind);
        try {
          await expect(pass.run(KEY, new Set(), new HopRun(runs, KEY))).resolves.toEqual({ message: 'asked up' });
          expect(chainAsked).toEqual([KEY]);
          expect(storedState((await runs.findRun(KEY))!).reason?.code).toBe(REASON.sameInput);
        } finally {
          await db.close();
        }
      }
    });
  });

  describe('a stop the planner holds', () => {
    it('runs the held turn for a pending stop, and takes no question or message for it', async () => {
      const db = await repositoryDatabase();
      try {
        const runs = db.app.get(RunRepository);
        await runs.openWaiting(KEY, '/target');
        const hold = jest.fn(async () => true);
        const turns = {
          next: jest.fn().mockResolvedValueOnce('stop').mockResolvedValueOnce(null),
          raise: async () => false,
          hold,
        } as unknown as PlannerTurns;
        const door = { takeRefusal: () => null } as unknown as AgentDoor;
        const pass = new PlannerTurnPass(runs, turns, door, {} as HopGate, () =>
          Promise.reject(new Error('no plan step')),
        );
        const declined = new Set<string>();

        await expect(pass.run(KEY, declined, new HopRun(runs, KEY))).resolves.toBeNull();
        expect(hold).toHaveBeenCalledWith(KEY, declined, expect.any(Function));
      } finally {
        await db.close();
      }
    });

    it('does not wait for a held send the drive detaches: the pass returns while it is pending, and the module waits for it on close', async () => {
      const db = await repositoryDatabase();
      try {
        const runs = db.app.get(RunRepository);
        await runs.openWaiting(KEY, '/target');
        const stopEntry: PlanChatEntry = {
          key: `stop:${KEY}:2026-01-01`,
          role: 'planner',
          kind: 'stop',
          link: KEY,
          text: 'Run cannot go on.',
          at: '2026-01-01T00:00:00.000Z',
          state: 'pending',
        };
        const chat = {
          read: async () => ({ entries: [stopEntry], revisions: [] }),
          pending: async () => [],
          pendingQuestions: async () => [],
          pendingEscalations: async () => [],
        };
        let release: () => void = () => undefined;
        const send = new Promise<void>((resolve) => {
          release = resolve;
        });
        const held = {
          ask: async (_key: string, entry: PlanChatEntry) => {
            entry.state = 'taken';
            return { reply: 'On it.', resume: true };
          },
          act: async (
            _key: string,
            _entry: PlanChatEntry,
            _reply: unknown,
            detach: (work: () => Promise<void>) => void,
          ) => {
            detach(() => send);
          },
        };
        const turns = new PlannerTurns(
          chat as unknown as PlanChatStore,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          held as unknown as HeldTurn,
        );
        const door = { takeRefusal: () => null } as unknown as AgentDoor;
        const pass = new PlannerTurnPass(runs, turns, door, {} as HopGate, () =>
          Promise.reject(new Error('no plan step')),
        );

        await expect(pass.run(KEY, new Set(), new HopRun(runs, KEY))).resolves.toBeNull();
        let closed = false;
        const closing = turns.onModuleDestroy().then(() => {
          closed = true;
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(closed).toBe(false);
        release();
        await closing;
        expect(closed).toBe(true);
      } finally {
        await db.close();
      }
    });

    it('leaves the run waiting for the next try of the host when the held turn finds the host down', async () => {
      const db = await repositoryDatabase();
      try {
        const runs = db.app.get(RunRepository);
        await runs.openWaiting(KEY, '/target');
        const down = new HostUnavailable('api.anthropic.com', 'API Error: 502', '2026-01-01T00:05:00.000Z');
        const turns = {
          next: async () => 'stop',
          raise: async () => false,
          hold: () => Promise.reject(down),
        } as unknown as PlannerTurns;
        const door = { takeRefusal: () => null } as unknown as AgentDoor;
        const pass = new PlannerTurnPass(runs, turns, door, {} as HopGate, () =>
          Promise.reject(new Error('no plan step')),
        );

        await expect(pass.run(KEY, new Set(), new HopRun(runs, KEY))).resolves.toEqual({ message: down.message });
        expect(storedState((await runs.findRun(KEY))!).reason).toMatchObject({
          code: ERROR_CODES.HOST_UNAVAILABLE,
          retryAt: down.retryAt,
        });
      } finally {
        await db.close();
      }
    });
  });
});
