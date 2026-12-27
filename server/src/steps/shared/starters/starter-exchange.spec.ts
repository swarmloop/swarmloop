import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import type { AnsweredQuestion } from '../questions/question-parts';
import type { ExchangeFacts } from './exchange-facts';
import type { RunEntity } from '../../../history/entities';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { ModelStepContext } from '../../model-step-context';
import { asksForStarter } from './starter-asks';
import { StarterExchange } from './starter-exchange';
import { runWaitNote, type Subtask } from '../../../contract/steps/subtask';

const CLOCK = { now: () => 0, iso: () => '2026-01-01T00:00:00.000Z' };

/** A subtask's step context with its documents and plan chat held in memory. */
function world(parentRunId: number | null = 4) {
  const run = { key: 'PROJ-1-t1', taskId: 't1', parentRunId } as RunEntity;
  const written: Record<string, string> = {};
  const entries: PlanChatEntry[] = [];
  const chat = {
    appendEntry: (_key: string, entry: PlanChatEntry) => {
      if (!entries.some((known) => known.key === entry.key)) entries.push(entry);
      return Promise.resolve();
    },
  } as unknown as PlanChatStore;
  const ctx = {
    opened: { run, startedAt: 'T0', attemptId: 'a1' },
    reread: (artifact: { kind: string }) => Promise.resolve(written[artifact.kind] ?? null),
    write: (artifact: { kind: string }, value: string) => {
      written[artifact.kind] = value;
      return Promise.resolve();
    },
  } as unknown as ModelStepContext;
  return { run, written, entries, ctx, exchange: new StarterExchange(chat, CLOCK) };
}

const visit = (over: Record<string, unknown> = {}) =>
  ({ step: 'research', route: 'document', mayAsk: true, outputs: [], ...over }) as never;

describe('StarterExchange', () => {
  it('waits for the siblings a subtask needs, as needsWait does', async () => {
    const { ctx, exchange } = world();
    const { wait } = await exchange.act(ctx, { needs: [{ id: 't0', what: 'the policy' }] }, visit());
    expect(wait?.route).toMatchObject({ to: 'wait', reason: 'waiting for t0 (the policy)' });
  });

  it('writes a question of research or plan as the step questions and waits', async () => {
    const { ctx, exchange } = world();
    const { wait } = await exchange.act(ctx, { question: 'Which column?' }, visit());
    expect(wait?.route).toEqual({ to: 'wait', reason: 'questions are open' });
    expect(wait?.outputs).toMatchObject([{ value: '- Which column?\n' }]);
  });

  it('sends a question of implement to the own planner and waits holding no container', async () => {
    const { ctx, exchange, entries } = world();
    const { wait } = await exchange.act(
      ctx,
      { question: 'Which column?' },
      visit({ step: 'implement', route: 'chat' }),
    );
    expect(wait?.route).toMatchObject({ to: 'wait', code: 'ASKS_PLANNER' });
    if (wait?.route.to !== 'wait') throw new Error('Expected a planner wait');
    expect(
      runWaitNote(
        { id: 't1' },
        { state: 'waiting', stateReason: { code: 'ASKS_PLANNER', message: wait.route.reason } },
      ),
    ).toBe('t1 asks its own planner: Which column?');
    expect(entries).toMatchObject([{ kind: 'question', from: 'implement', text: 'Which column?', state: 'pending' }]);
    expect(wait?.outputs).toEqual([]);
  });

  it('sends a need of a run that is not a subtask to its planner as a question and commits nothing', async () => {
    const { ctx, exchange, entries } = world(null);
    const { wait } = await exchange.act(
      ctx,
      { needs: [{ id: 'none', what: ' A test outside the task fails. ' }] },
      visit({ step: 'implement', route: 'chat' }),
    );
    expect(wait?.route).toMatchObject({ to: 'wait', code: 'ASKS_PLANNER' });
    expect(wait?.outputs).toEqual([]);
    expect(entries).toMatchObject([{ kind: 'question', text: 'A test outside the task fails.', state: 'pending' }]);
  });

  it('turns the need of a run that is not a subtask into an assumption when there is no one to ask', async () => {
    const { ctx, entries } = world(null);
    const outcome = await new StarterExchange(undefined, CLOCK).act(
      ctx,
      { needs: [{ id: 'none', what: 'A test outside the task fails.' }] },
      visit({ step: 'implement', route: 'chat' }),
    );
    expect(outcome).toEqual({ wait: null, assumed: ['A test outside the task fails.'] });
    expect(entries).toEqual([]);
  });

  it('turns a question of the visit into an assumption when the step may not ask', async () => {
    const { ctx, exchange, entries } = world();
    const outcome = await exchange.act(
      ctx,
      { question: 'Which column?' },
      visit({ step: 'implement', route: 'chat', mayAsk: false }),
    );
    expect(outcome).toEqual({ wait: null, assumed: ['Which column?'] });
    expect(entries).toEqual([]);
  });

  it('writes decisions and parts left out to the report, once for an attempt', async () => {
    const { ctx, exchange, written } = world();
    const fields = {
      decisions: [{ item: 'own', text: 'three tries' }],
      outOfScope: [{ what: 'the cache', needed: false, files: ['server/cache.ts'] }],
    };
    await exchange.act(ctx, fields, visit());
    await exchange.act(ctx, fields, visit());
    expect(JSON.parse(written.starter_report)).toEqual([{ key: 'research-a1', step: 'research', ...fields }]);
  });

  it('asks a hand-back like a question: in the questions at research, as a pending entry at implement', async () => {
    const research = world();
    const fields = { outOfScope: [{ what: 'the cache', needed: true, files: [] }] };
    const asked = await research.exchange.act(research.ctx, fields, visit());
    expect(asked.wait?.outputs).toMatchObject([
      { value: '- hands back (the task cannot go on without it): the cache\n' },
    ]);

    const implement = world();
    const wait = (await implement.exchange.act(implement.ctx, fields, visit({ step: 'implement', route: 'chat' })))
      .wait;
    expect(wait?.route).toMatchObject({
      to: 'wait',
      reason: 'implement asks the planner of the parent: hands back (the task cannot go on without it): the cache',
    });
    if (wait?.route.to !== 'wait') throw new Error('Expected a planner wait');
    expect(
      runWaitNote(
        { id: 't1' },
        { state: 'waiting', stateReason: { code: 'ASKS_PLANNER', message: wait.route.reason } },
      ),
    ).toBe('t1 asks the planner of the parent: hands back (the task cannot go on without it): the cache');
    expect(asksForStarter({ entries: implement.entries }).map((entry) => entry.text)).toEqual([
      'hands back (the task cannot go on without it): the cache',
    ]);
  });

  it('hands up decisions and texts without a wait, once for an attempt', async () => {
    const { ctx, exchange, written, entries } = world();
    const fields = {
      decisions: [{ item: 'own', text: 'three tries' }],
      question: 'Which column?',
      outOfScope: [{ what: 'the cache', needed: false, files: [] }],
    };
    await exchange.handUp(ctx, fields, 'implement', ['Who owns the log?']);
    await exchange.handUp(ctx, fields, 'implement', ['Who owns the log?']);
    const { question: _question, ...reported } = fields;
    expect(JSON.parse(written.starter_report)).toEqual([{ key: 'implement-a1', step: 'implement', ...reported }]);
    expect(asksForStarter({ entries }).map((entry) => entry.text)).toEqual([
      'Which column?',
      'Who owns the log?',
      'hands back: the cache',
    ]);
  });

  describe('check', () => {
    const contract = '- retry (owner t0): three tries\n- own (owner t1): ours\n';
    const facts = (over: Partial<ExchangeFacts> = {}): ExchangeFacts => ({
      contract: null,
      record: [],
      tasks: [],
      repos: [],
      ...over,
    });
    const answer = (asker: string, decide: string, reply: string): AnsweredQuestion => ({
      asker,
      decide,
      answer: reply,
      at: '2026-12-24T10:00:00.000Z',
    });
    const task = (id: string, files: string[]): Subtask => ({
      id,
      title: id,
      description: '',
      depends: [],
      files,
      proof: '',
      status: 'running',
    });

    it('refuses a decision about an item another task owns, and tells to send it as question', () => {
      const { run, exchange } = world();
      const decisions = [{ item: 'retry', text: 'five' }];
      expect(exchange.check(run, { decisions }, facts({ contract }), 'plan')).toEqual([
        'decisions: retry is owned by t0; send it as question',
      ]);
      expect(exchange.check(run, { decisions: [{ item: 'own', text: 'x' }] }, facts({ contract }), 'plan')).toEqual([]);
    });

    it('checks no decision of a run that is not a subtask', () => {
      const { run, exchange } = world(null);
      const decisions = [{ item: 'retry', text: 'five' }];
      expect(exchange.check(run, { decisions }, facts({ contract }), 'plan')).toEqual([]);
    });

    it("gives back a part's question and hand-back that its own record or its epic's answered", () => {
      const { run, exchange } = world();
      const fields = { question: 'Which column?', outOfScope: [{ what: 'the cache', needed: false, files: [] }] };
      const record = [
        answer('subtask:t1', 'Which column?', 'The id.'),
        answer('subtask:t1', 'hands back: the cache', 'Leave it.'),
      ];
      expect(exchange.check(run, fields, facts({ record }), 'plan')).toEqual([
        'Which column? was answered: The id.; go on with it and leave it out',
        'hands back: the cache was answered: Leave it.; go on with it and leave it out',
      ]);
    });

    it('gives back the need of a run that is not a subtask that its step was answered', () => {
      const { run, exchange } = world(null);
      const fields = { needs: [{ id: 'none', what: ' A test outside the task fails. ' }] };
      const record = [answer('implement', 'A test outside the task fails.', 'Fix it.')];
      expect(exchange.check(run, fields, facts({ record }), 'implement')).toEqual([
        'A test outside the task fails. was answered: Fix it.; go on with it and leave it out',
      ]);
      expect(exchange.check(run, fields, facts({ record }), 'research')).toEqual([]);
    });

    it("gives back the need of a part that its epic's planner answered", () => {
      const { run, exchange } = world();
      const record = [answer('subtask:t1', 'the policy', 'Use the default.')];
      expect(exchange.check(run, { needs: [{ id: 't0', what: 'the policy' }] }, facts({ record }), 'plan')).toEqual([
        'the policy was answered: Use the default.; go on with it and leave it out',
      ]);
    });

    it('refuses an outOfScope file that a sibling lists, and names the sibling', () => {
      const { run, exchange } = world();
      const tasks = [task('t1', ['server/a.ts']), task('t2', ['server/wiring.ts']), task('t3', ['server/wiring.ts'])];
      const outOfScope = [{ what: 'the wiring', needed: false, files: [' server/wiring.ts ', 'server/a.ts'] }];
      expect(exchange.check(run, { outOfScope }, facts({ tasks }), 'plan')).toEqual([
        "outOfScope: server/wiring.ts is t2's; that work is t2's, leave it out",
      ]);
    });

    it('refuses an outOfScope file that a sibling lists with the one repository of the epic in front', () => {
      const { run, exchange } = world();
      const tasks = [task('t1', ['web/server/a.ts']), task('t2', ['web/server/wiring.ts'])];
      const outOfScope = [{ what: 'the wiring', needed: false, files: ['server/wiring.ts'] }];
      expect(exchange.check(run, { outOfScope }, facts({ tasks, repos: ['web'] }), 'plan')).toEqual([
        "outOfScope: server/wiring.ts is t2's; that work is t2's, leave it out",
      ]);
    });

    it('lets an entry whose files no other task lists through, and act still hands it back', async () => {
      const { run, exchange, ctx } = world();
      const tasks = [task('t1', ['server/a.ts']), task('t2', ['server/b.ts'])];
      const outOfScope = [{ what: 'the docs', needed: false, files: ['server/a.ts', 'docs/new.md'] }];
      expect(exchange.check(run, { outOfScope }, facts({ tasks }), 'plan')).toEqual([]);
      const { wait } = await exchange.act(ctx, { outOfScope }, visit());
      expect(wait?.outputs).toMatchObject([{ value: '- hands back: the docs\n' }]);
    });

    it('refuses no outOfScope file of a run that is not a subtask', () => {
      const { run, exchange } = world(null);
      const tasks = [task('t2', ['server/wiring.ts'])];
      const outOfScope = [{ what: 'the wiring', needed: false, files: ['server/wiring.ts'] }];
      expect(exchange.check(run, { outOfScope }, facts({ tasks }), 'plan')).toEqual([]);
    });
  });

  it('hands each text up as a pending escalation of the step, named by the event', async () => {
    const { run, exchange, entries } = world();
    await exchange.escalateFor(run, 'implement', 'message-1', ['First?', 'Second?']);
    expect(entries).toMatchObject([
      { key: 'handback-implement-message-1-0', from: 'implement', text: 'First?', state: 'pending' },
      { key: 'handback-implement-message-1-1', from: 'implement', text: 'Second?', state: 'pending' },
    ]);
  });
});
