import 'reflect-metadata';
import { mkdirSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AgentRunInput } from '../../agent/run/runner';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { PLAN_CHANGE, resultAnswer } from '../../testing/result-answer';
import { planChatFollowUp } from './plan.prompts';
import { readPlan, withPlan } from './record';
import { boot, planBlock, result, seed, writeChat, writeEnv } from './plan.step.spec-helpers';

const KEY = 'PROJ-60';
const OLD = ['add the field - files: a.ts - proof: a.spec.ts'];
const NEW = ['add the field and its index - files: a.ts - proof: a.spec.ts'];
const MECHANISM = { name: 'backlog', owner: ['server/src/a.ts'], rule: 'one path', reuse: [], new: false };

const reply = (value: Record<string, unknown>) => result(resultAnswer('Done.', value));
const message = (text: string, key = 'message-1', at = '2026-11-17T09:00:00.000Z') => ({
  key,
  role: 'person' as const,
  author: 'ana',
  text,
  at,
  state: 'pending' as const,
});

/** A run whose plan is stored and approved, with the plan chat the first visit left, and the agent's next answers. */
async function planned(
  answers: ReturnType<typeof result>[],
  options: { chat?: boolean; plan?: boolean; split?: boolean } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-chat-'));
  await writeEnv(root, undefined, options.split ? 'auto' : 'off');
  mkdirSync(join(root, 'worktrees', KEY, 'billing-api'), { recursive: true });
  const agent = jest.fn();
  for (const answer of answers) agent.mockResolvedValueOnce(answer);
  const app = await boot(root, agent);
  if (options.chat !== false) await writeChat(app, root, KEY);
  await seed(app, KEY, '');
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const run = (await runs.findRun(KEY))!;
  if (options.plan !== false) {
    await documents.putDocument(
      run,
      'requirements',
      withPlan('{"prompt":"ship the field"}\n', { name: '', overview: '', items: OLD, decision: 'approve' }),
    );
  }
  await documents.putDocument(run, 'requirement_list', '[{"id":"R1","text":"ship the field"}]\n');
  await documents.putDocument(
    run,
    'requirement_coverage',
    `${JSON.stringify([{ id: 'R1', text: 'ship the field', items: OLD }])}\n`,
  );
  const store = app.get(PlanChatStore);
  const planBody = async () => readPlan((await documents.latestBody(KEY, 'requirements')) ?? '');
  const launched = (index: number) => agent.mock.calls[index]?.[0] as AgentRunInput;
  return {
    app,
    agent,
    store,
    documents,
    runs,
    planBody,
    launched,
    step: () => app.get(PipelineService).step('plan', KEY),
  };
}

describe('plan step with a person message', () => {
  it('continues its own chat with the message and the plan reply, and records the revision', async () => {
    const flow = await planned([reply({ reply: 'Added an index.', summary: ['index'], plan: NEW, covers: [['R1']] })]);
    try {
      await flow.store.appendEntry(KEY, message('Please add an index too'));
      await flow.step();
      const input = flow.launched(0);
      expect(input.mode).toBe('plan');
      expect(input.prompt).toContain('Please add an index too');
      expect(input.prompt).toContain("The person's words:");
      expect(input.prompt).toContain('- reply (string, required)');
      // The answer to a person is a launch like the plan visit's: the plan role's instructions come with it.
      expect(input.instructions).toContain('# Plan');
      const log = await flow.store.read(KEY);
      expect(log.entries.map((entry) => [entry.role, entry.state, entry.version])).toEqual([
        ['person', 'taken', undefined],
        ['planner', 'taken', 2],
      ]);
      expect(log.entries[1].text).toBe('Added an index.');
      expect(log.revisions).toMatchObject([{ version: 2, reason: 'Please add an index too', changed: NEW }]);
      expect((await flow.planBody())?.items).toEqual(NEW);
      expect((await flow.planBody())?.decision).toBeNull();
      expect((await flow.runs.findRun(KEY))?.currentStep).toBe('plan-improve');
    } finally {
      await flow.app.close();
    }
  });

  it('answers a message with a read-only repository of the backlog as a scratch copy', async () => {
    const flow = await planned([reply({ reply: 'Added an index.', summary: ['index'], plan: NEW, covers: [['R1']] })]);
    try {
      jest.spyOn(flow.app.get(BacklogRepository), 'readOnlyOfRun').mockResolvedValue(['billing-api']);
      await flow.store.appendEntry(KEY, message('Please add an index too'));
      await flow.step();
      const scratch = flow.launched(0).mounts.filter((mount) => mount.scratch);
      expect(scratch.map((mount) => mount.containerPath)).toEqual(['/work/billing-api']);
    } finally {
      await flow.app.close();
    }
  });

  it('sends a reply that names a file of a read-only repository back to the planner with the reason', async () => {
    const naming = ['add the field - files: billing-api/a.ts - proof: a.spec.ts'];
    const flow = await planned([
      reply({ reply: 'Added.', summary: ['s'], plan: naming, covers: [['R1']] }),
      reply({ reply: 'Added an index.', summary: ['index'], plan: NEW, covers: [['R1']] }),
    ]);
    try {
      jest.spyOn(flow.app.get(BacklogRepository), 'readOnlyOfRun').mockResolvedValue(['billing-api']);
      await flow.store.appendEntry(KEY, message('Please add an index too'));
      await flow.step();
      expect(flow.launched(1).prompt).toContain(
        'billing-api/a.ts: the repository billing-api is read only and the file cannot be changed',
      );
      expect((await flow.planBody())?.items).toEqual(NEW);
    } finally {
      await flow.app.close();
    }
  });

  it('keeps the plan for a reply with no plan, takes the message and goes on', async () => {
    const flow = await planned([reply({ reply: 'It already does that.' })]);
    try {
      await flow.store.appendEntry(KEY, message('Does it cover the empty case?'));
      await flow.step();
      expect((await flow.planBody())?.items).toEqual(OLD);
      expect((await flow.planBody())?.decision).toBe('approve');
      const log = await flow.store.read(KEY);
      expect(log.revisions).toEqual([]);
      expect(log.entries.map((entry) => [entry.role, entry.version])).toEqual([
        ['person', undefined],
        ['planner', undefined],
      ]);
      expect(await flow.store.pending(KEY)).toEqual([]);
      expect((await flow.runs.findRun(KEY))?.currentStep).toBe('branch');
    } finally {
      await flow.app.close();
    }
  });

  it('adds a new requirement under the next id, and asks once more for a plan that does not cover it', async () => {
    const flow = await planned([
      reply({ reply: 'Added.', requirements: ['keep the old rows'], summary: ['s'], plan: NEW, covers: [['R1']] }),
      reply({
        reply: 'Covered.',
        summary: ['s'],
        plan: [...NEW, 'keep rows - files: b.ts - proof: b.spec.ts'],
        covers: [['R1'], ['R2']],
      }),
    ]);
    try {
      await flow.store.appendEntry(KEY, message('Also keep the old rows'));
      await flow.step();
      expect(flow.agent).toHaveBeenCalledTimes(2);
      expect(flow.launched(1).prompt).toContain('R2 is not covered: keep the old rows');
      expect(JSON.parse((await flow.documents.latestBody(KEY, 'requirement_list')) ?? '[]')).toEqual([
        { id: 'R1', text: 'ship the field' },
        { id: 'R2', text: 'keep the old rows' },
      ]);
      expect((await flow.planBody())?.items).toHaveLength(2);
    } finally {
      await flow.app.close();
    }
  });

  it('sends the whole brief with the correction when the plan runtime changes while the reply is under way', async () => {
    const flow = await planned([]);
    try {
      const run = (await flow.runs.findRun(KEY))!;
      await storeRun(flow.runs, { ...run, startedBy: 'ann' });
      const settings = flow.app.get(UserSettingRepository);
      flow.agent.mockImplementationOnce(async () => {
        // The person changes the plan model to another runtime while the planner is answering.
        await settings.save('ann', { agents: { main: { plan: [{ runtime: 'codex', model: 'm-codex' }] } } });
        return reply({
          reply: 'Added.',
          requirements: ['keep the old rows'],
          summary: ['s'],
          plan: NEW,
          covers: [['R1']],
        });
      });
      flow.agent.mockResolvedValueOnce(
        reply({
          reply: 'Covered.',
          summary: ['s'],
          plan: [...NEW, 'keep rows - files: b.ts - proof: b.spec.ts'],
          covers: [['R1'], ['R2']],
        }),
      );
      await flow.store.appendEntry(KEY, message('Also keep the old rows'));
      await flow.step();
      expect(flow.launched(1).runtime).toBe('codex');
      const correction = flow.launched(1).prompt;
      expect(correction).toContain('ship the field');
      expect(correction).toContain('Also keep the old rows');
      expect(correction).toContain('R2 is not covered: keep the old rows');
    } finally {
      await flow.app.close();
    }
  });

  it('refuses a replaced plan whose item names no listed mechanism, and resumes the planner with the Mechanisms section', async () => {
    const flow = await planned([
      reply({ reply: 'Added an index.', summary: ['index'], plan: NEW, covers: [['R1']] }),
      reply({ reply: 'Added an index.', summary: ['index'], plan: NEW, covers: [['R1']], mechanism: ['backlog'] }),
    ]);
    try {
      const run = (await flow.runs.findRun(KEY))!;
      const research = { summary: ['why'], questions: [], impact: [], mechanisms: [MECHANISM] };
      await flow.documents.putDocument(run, 'research_result', `${JSON.stringify(research)}\n`);
      await flow.store.appendEntry(KEY, message('Please add an index too'));
      await flow.step();
      expect(flow.agent).toHaveBeenCalledTimes(2);
      expect(flow.launched(0).prompt).toContain('Mechanisms:');
      expect(flow.launched(1).prompt).toContain('plan item 1 names no mechanism');
      expect((await flow.planBody())?.items).toEqual(NEW);
    } finally {
      await flow.app.close();
    }
  });

  it('takes a message that came in while a visit ran with the next visit, in the same chat', async () => {
    const flow = await planned([]);
    try {
      await flow.store.appendEntry(KEY, message('alpha words', 'message-1', '2026-11-17T09:00:00.000Z'));
      flow.agent.mockImplementationOnce(async () => {
        await flow.store.appendEntry(KEY, message('beta words', 'message-2', '2026-11-17T09:00:05.000Z'));
        return reply({ reply: 'First.', summary: ['s'], plan: NEW, covers: [['R1']] });
      });
      await flow.step();
      expect((await flow.store.pending(KEY)).map((entry) => entry.key)).toEqual(['message-2']);
      flow.agent.mockResolvedValueOnce(reply({ reply: 'Second.' }));
      await flow.step();
      expect(flow.launched(1).prompt).toContain('beta words');
      expect(flow.launched(1).prompt).not.toContain('alpha words');
      expect(await flow.store.pending(KEY)).toEqual([]);
    } finally {
      await flow.app.close();
    }
  });

  it('leaves a message pending while the plan has no chat yet, and goes on with the stored plan', async () => {
    const flow = await planned([], { chat: false });
    try {
      await flow.store.appendEntry(KEY, message('hello'));
      await flow.step();
      expect(flow.agent).not.toHaveBeenCalled();
      expect((await flow.store.pending(KEY)).map((entry) => entry.key)).toEqual(['message-1']);
      expect((await flow.runs.findRun(KEY))?.currentStep).toBe('plan-improve');
    } finally {
      await flow.app.close();
    }
  });

  it('makes the first plan even when a message waits and the chat already exists', async () => {
    const flow = await planned([result(planBlock(NEW, { covers: [['R1']] }))], { plan: false });
    try {
      await flow.store.appendEntry(KEY, message('hello'));
      await flow.step();
      expect(flow.launched(0).prompt).not.toContain('- reply (string');
      expect((await flow.planBody())?.items).toEqual(NEW);
      expect((await flow.store.pending(KEY)).map((entry) => entry.key)).toEqual(['message-1']);
    } finally {
      await flow.app.close();
    }
  });

  it('gives a plan visit without a message the plan definition, as before', async () => {
    const flow = await planned([result(planBlock(NEW, { covers: [['R1']] }))]);
    try {
      const run = (await flow.runs.findRun(KEY))!;
      await flow.documents.putDocument(
        run,
        'requirements',
        withPlan('{"prompt":"ship the field"}\n', { name: '', overview: '', items: OLD, decision: 'revise' }),
      );
      await flow.step();
      expect(flow.launched(0).prompt).not.toContain('- reply (string');
      expect((await flow.planBody())?.items).toEqual(NEW);
    } finally {
      await flow.app.close();
    }
  });
});

describe('plan step with a person message on a split run', () => {
  const task = (id: string, status: string, depends: string[] = []) => ({
    id,
    title: `Task ${id}`,
    description: `Do ${id}.`,
    depends,
    files: [`${id}.ts`],
    proof: `${id}.spec.ts`,
    covers: ['R1'],
    status,
  });
  const added = {
    ...task('b', 'pending', ['a']),
    status: undefined,
    change: { type: 'feat', subject: 'Add the b task' },
  };

  async function splitRun(status: string, answer: Record<string, unknown>) {
    const flow = await planned([reply({ reply: 'Done.', ...answer })], { split: true });
    const run = (await flow.runs.findRun(KEY))!;
    await flow.documents.putDocument(run, 'subtasks', `${JSON.stringify([task('a', status)])}\n`);
    await flow.documents.putDocument(run, 'contract', '- store UTC\n');
    await flow.store.appendEntry(KEY, message('Also add b'));
    return flow;
  }

  it('asks for the part actions once a task started, and keeps the checked change for the pass that follows', async () => {
    const flow = await splitRun('running', { decision: 'b follows a', addTask: [added] });
    try {
      await flow.step();
      const prompt = flow.launched(0).prompt;
      expect(prompt).toContain('- addTask (array of object, optional)');
      expect(prompt).not.toContain('- plan (array of string');
      expect(await flow.store.pending(KEY)).toEqual([]);
      const tasks = JSON.parse((await flow.documents.latestBody(KEY, 'subtasks')) ?? '[]') as { id: string }[];
      expect(tasks.map((item) => item.id)).toEqual(['a']);
      const changes = JSON.parse((await flow.documents.latestBody(KEY, 'planner_changes')) ?? '[]');
      expect(changes).toMatchObject([
        { key: 'message-1', source: 'The planner answered ana', answer: { decision: 'b follows a' } },
      ]);
      expect((await flow.store.read(KEY)).entries.map((entry) => entry.role)).toEqual(['person', 'planner']);
    } finally {
      await flow.app.close();
    }
  });

  it('takes a checked page off beside its task changes: the shorter list and its revision', async () => {
    const flow = await splitRun('running', {
      decision: 'b follows a',
      addTask: [added],
      pageChanges: [{ page: 'about', action: 'remove', reason: 'the brief drops it' }],
    });
    try {
      await flow.documents.putDocument((await flow.runs.findRun(KEY))!, 'check_pages', '["home","about"]\n');
      await flow.step();
      expect(await flow.documents.latestBody(KEY, 'check_pages')).toBe('["home"]\n');
      expect((await flow.store.read(KEY)).revisions).toMatchObject([
        { pages: [{ page: 'about', action: 'remove', reason: 'the brief drops it' }] },
      ]);
    } finally {
      await flow.app.close();
    }
  });

  it('stores nothing for a reply without actions', async () => {
    const flow = await splitRun('running', {});
    try {
      await flow.step();
      expect(await flow.documents.latestBody(KEY, 'planner_changes')).toBeNull();
    } finally {
      await flow.app.close();
    }
  });

  it("keeps today's follow-up and definition while every task is only planned", async () => {
    const flow = await splitRun('pending', {
      summary: ['b'],
      tasks: [added],
      contract: [{ id: 'item-1', text: 'b uses a', owner: 'a' }],
      keep: [],
      covers: [['R1']],
    });
    try {
      await flow.step();
      const prompt = flow.launched(0).prompt;
      expect(prompt).not.toContain('- addTask (array of object, optional)');
      expect(prompt).toContain('- tasks (array of object, optional)');
    } finally {
      await flow.app.close();
    }
  });
});

describe('plan-improve with a person message', () => {
  const approved = async (pending: boolean) => {
    const flow = await planned([
      result(resultAnswer('Done.', { summary: ['checked'], plan: [], change: PLAN_CHANGE })),
    ]);
    if (pending) await flow.store.appendEntry(KEY, message('wait'));
    await flow.app.get(PipelineService).step('plan-improve', KEY);
    return flow;
  };

  it('goes back to plan when it ends ok with a message waiting', async () => {
    const flow = await approved(true);
    try {
      expect((await flow.runs.findRun(KEY))?.currentStep).toBe('plan');
    } finally {
      await flow.app.close();
    }
  });

  it('goes on to branch when no message waits', async () => {
    const flow = await approved(false);
    try {
      expect((await flow.runs.findRun(KEY))?.currentStep).toBe('branch');
    } finally {
      await flow.app.close();
    }
  });
});

describe('planChatFollowUp', () => {
  it('holds the messages as the person words and ends with the result prompt', () => {
    const text = planChatFollowUp([{ text: ' one ' }, { text: 'two' }], 'RESULT PROMPT');
    expect(text).toContain("The person's words:\none\n\ntwo");
    expect(text).toContain('Change the plan only when the message asks for a change');
    expect(text.trimEnd().endsWith('RESULT PROMPT')).toBe(true);
  });

  it("tells a subtask's planner to change only what its task owns, and no other planner", () => {
    const subtask = planChatFollowUp([{ text: 'one' }], 'RESULT PROMPT', true);
    expect(subtask).toContain('Change only what this task owns');
    expect(planChatFollowUp([{ text: 'one' }], 'RESULT PROMPT')).not.toContain('Change only what this task owns');
  });
});
