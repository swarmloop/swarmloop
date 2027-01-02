import { seedSession } from '../../testing/memory-agent-steps';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { AgentStepRepository } from '../../history/visits/agent-step.repository';
import 'reflect-metadata';
import { getRepositoryToken } from '@nestjs/typeorm';
import { mkdirSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Repository } from 'typeorm';
import { writeEnvOverrides } from '../../testing/env.spec-helpers';
import { DocumentEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import type { AgentRunInput } from '../../agent/run/runner';
import { PLAN_CHANGE, resultAnswer } from '../../testing/result-answer';
import { boot, improveSplit, result, seed, storedTasks } from './plan-improve.step.spec-helpers';
import { StepEventLog } from '../../history/documents/step-event.log';
import { PipelineService } from '../../pipeline/pipeline.service';
import type { StoredAgents } from '../../contract/api';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { git } from '../../testing/git-fixture';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';
import { AttachmentStore } from '../../history/files/attachment-store';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { ARTIFACTS } from '../contract/artifacts';
import { LIVE_MECHANISM, NEW_MECHANISM } from '../research/research.step.spec-helpers';

const improved = (items: string[], extra: Record<string, unknown> = {}): string =>
  resultAnswer('Done.', { summary: ['why'], plan: items, change: PLAN_CHANGE, ...extra });
const reply = improved(['add the field']);

describe('plan-improve step', () => {
  it('stores a second plan and waits before implementation when approved', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-'));
    await writeEnv(root);
    mkdirSync(join(root, 'worktrees', 'PROJ-50', 'billing-api'), { recursive: true });
    const agent = jest.fn().mockResolvedValue(result(reply));
    const app = await boot(root, agent);
    try {
      await seed(app, 'PROJ-50');
      const done = await app.get(PipelineService).step('plan-improve', 'PROJ-50');
      expect(done.exitCode).toBe(0);
      expect(done.message).toContain('plan-improve done');
      const input = agent.mock.calls[0]?.[0] as AgentRunInput;
      expect(input.mode).toBe('plan');
      expect(input.instructions).toContain('Do not copy these stage-local limits into the implementation checklist');
      expect(input.prompt).not.toContain('Tests run only in the GitLab or GitHub pipeline');
      expect(input.model).toBe('opus-5.5-extra-high');
      expect(input.timeLimitMs).toBe(20 * 60 * 1000);
      expect(input.mounts.map((mount) => mount.containerPath)).toEqual(['/work/billing-api']);
      expect(input.prompt).toContain('add the field');
      expect(input.instructions).toContain('logical gaps');
      const documents = app.get<Repository<DocumentEntity>>(getRepositoryToken(DocumentEntity));
      const stored = await documents.find({ where: { kind: 'requirements' }, order: { id: 'DESC' } });
      expect(JSON.parse(stored[0]?.body ?? '{}').plan.decision).toBe('approve');
      const run = await app.get(RunRepository).findRun('PROJ-50');
      expect(run?.currentStep).toBe('branch');
      expect(run?.status).toBe('waiting');
      await app.get(PipelineService).step('plan-improve', 'PROJ-50');
      expect(await documents.find({ where: { kind: 'requirements' } })).toHaveLength(stored.length);
      expect((await app.get(RunRepository).findRun('PROJ-50'))?.currentStep).toBe('branch');
    } finally {
      await app.close();
    }
  });

  it('asks a runtime without a plan tool for a plan section, and names no plan tool', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-'));
    await writeEnv(root, {
      AGENTS_PLAN: 'claude:opus-5.5-extra-high',
      AGENTS_IMPLEMENT: 'claude:grok-4.7',
      AGENTS_REVIEW: 'claude:opus-5.5-extra-high',
    });
    mkdirSync(join(root, 'worktrees', 'PROJ-58', 'billing-api'), { recursive: true });
    const agent = jest.fn().mockResolvedValue(result(reply));
    const app = await boot(root, agent);
    try {
      await seed(app, 'PROJ-58');
      await app.get(PipelineService).step('plan-improve', 'PROJ-58');
      const prompt = (agent.mock.calls[0]?.[0] as AgentRunInput).prompt;
      expect(prompt).toContain('End your final message with exactly one result block');
      expect(prompt).toContain('- plan (array of string, optional)');
      expect(prompt).not.toContain('plan tool');
    } finally {
      await app.close();
    }
  });

  it('puts the Impact section in the prompt and leaves it out without a list', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-impact-'));
    await writeEnv(root);
    mkdirSync(join(root, 'worktrees', 'PROJ-58', 'billing-api'), { recursive: true });
    mkdirSync(join(root, 'worktrees', 'PROJ-59', 'billing-api'), { recursive: true });
    const agent = jest.fn().mockResolvedValue(result(reply));
    const app = await boot(root, agent);
    try {
      await seed(app, 'PROJ-58');
      await seed(app, 'PROJ-59');
      const run = await app.get(RunRepository).findRun('PROJ-59');
      await app.get(DocumentRepository).putDocument(run!, 'impact', '- live agent log | step-documents.tsx | kept\n');
      await app.get(PipelineService).step('plan-improve', 'PROJ-58');
      await app.get(PipelineService).step('plan-improve', 'PROJ-59');
      const [plain, withList] = agent.mock.calls.map((call) => (call[0] as AgentRunInput).prompt);
      expect(plain).not.toContain('\nImpact:\n');
      expect(withList).toContain('\nImpact:\n- live agent log | step-documents.tsx | kept');
    } finally {
      await app.close();
    }
  });

  describe('the Mechanisms section and its check', () => {
    const live = 'add the field - files: step-documents.tsx - proof: plan-improve.step.spec.ts';
    const withArchitecture = 'add the field - files: ARCHITECTURE.md - proof: plan-improve.step.spec.ts';
    const ALSO_MECHANISM = { ...LIVE_MECHANISM, also: [{ file: 'live-log.ts', symbol: 'tail' }] };

    it('puts the Mechanisms section in the full and the resumed prompt, and leaves it out with no list', async () => {
      const named = improved(['add the field'], { mechanism: ['live agent log'] });
      const full = await improveSplit('PROJ-230', [named], {
        split: false,
        tasks: false,
        mechanisms: [LIVE_MECHANISM],
      });
      const resumed = await improveSplit('PROJ-231', [named], {
        split: false,
        tasks: false,
        mechanisms: [LIVE_MECHANISM],
        received: 'plan-result',
      });
      const plain = await improveSplit('PROJ-232', [reply], { split: false, tasks: false });
      expect(full.prompts[0]).toContain('\nMechanisms:\n- live agent log');
      expect(resumed.prompts[0]).toContain('\nMechanisms:\n- live agent log');
      expect(plain.prompts[0]).not.toContain('\nMechanisms:\n');
    });

    it('refuses a checklist item that names a mechanism the Mechanisms section does not list, and asks again', async () => {
      const out = await improveSplit(
        'PROJ-233',
        [improved([live], { mechanism: ['other path'] }), improved([live], { mechanism: ['live agent log'] })],
        { split: false, tasks: false, mechanisms: [LIVE_MECHANISM] },
      );
      expect(out.prompts).toHaveLength(2);
      expect(out.prompts[1]).toContain('names "other path", which the Mechanisms section does not list');
      expect(out.done.exitCode).toBe(0);
    });

    it('refuses a new mechanism that no checklist item lists an architecture file for, and asks again', async () => {
      const out = await improveSplit(
        'PROJ-234',
        [improved([live], { mechanism: ['run eta'] }), improved([withArchitecture], { mechanism: ['run eta'] })],
        { split: false, tasks: false, mechanisms: [NEW_MECHANISM] },
      );
      expect(out.prompts).toHaveLength(2);
      expect(out.prompts[1]).toContain('mechanism "run eta" is new');
      expect(out.done.exitCode).toBe(0);
    });

    it('refuses a split task that names a mechanism the Mechanisms section does not list, and asks again', async () => {
      const named = correctedTasks.map((task) => ({ ...task, mechanisms: ['live agent log'] }));
      const out = await improveSplit(
        'PROJ-236',
        [splitAnswer({}, [{ ...named[0], mechanisms: ['other path'] }, named[1]]), splitAnswer({}, named)],
        { mechanisms: [LIVE_MECHANISM] },
      );
      expect(out.prompts).toHaveLength(2);
      expect(out.prompts[1]).toContain('task column names "other path", which the Mechanisms section does not list');
      expect(out.done.exitCode).toBe(0);
    });

    it('keeps the stored plan and refuses nothing when the answer has no plan and no tasks', async () => {
      const out = await improveSplit('PROJ-235', [improved([])], {
        split: false,
        tasks: false,
        mechanisms: [NEW_MECHANISM],
      });
      expect(out.done.exitCode).toBe(0);
      expect(out.prompts).toHaveLength(1);
      expect(JSON.parse(out.requirements ?? '{}').plan.items).toEqual(['add the field']);
    });

    it('lists the second place in the Mechanisms section, refuses a plan that leaves it out, and goes on once the plan joins it', async () => {
      const joined = 'add the field - files: step-documents.tsx, live-log.ts - proof: plan-improve.step.spec.ts';
      const out = await improveSplit(
        'PROJ-237',
        [improved([live], { mechanism: ['live agent log'] }), improved([joined], { mechanism: ['live agent log'] })],
        { split: false, tasks: false, mechanisms: [ALSO_MECHANISM] },
      );
      expect(out.prompts[0]).toContain('also done in live-log.ts tail');
      expect(out.prompts).toHaveLength(2);
      expect(out.prompts[1]).toContain('live agent log has a second place, live-log.ts tail');
      expect(out.done.exitCode).toBe(0);
    });

    it('accepts an empty plan with a second place open, since it keeps the stored plan', async () => {
      const out = await improveSplit('PROJ-238', [improved([])], {
        split: false,
        tasks: false,
        mechanisms: [ALSO_MECHANISM],
      });
      expect(out.done.exitCode).toBe(0);
      expect(out.prompts).toHaveLength(1);
    });

    it('keeps the places the plan keeps apart out of the requirements record', async () => {
      const apart = [{ file: 'live-log.ts', why: 'it does another job' }];
      const out = await improveSplit('PROJ-239', [improved([live], { mechanism: ['live agent log'], apart })], {
        split: false,
        tasks: false,
        mechanisms: [ALSO_MECHANISM],
      });
      expect(out.done.exitCode).toBe(0);
      expect(Object.keys(JSON.parse(out.requirements ?? '{}').plan).sort()).toEqual([
        'decision',
        'items',
        'name',
        'overview',
      ]);
    });
  });

  it('stores a corrected checklist and advances to implementation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-fix-'));
    await writeEnv(root);
    mkdirSync(join(root, 'worktrees', 'PROJ-51', 'billing-api'), { recursive: true });
    const agent = jest.fn().mockResolvedValue(result(improved(['add the field', 'cover the empty case'])));
    const app = await boot(root, agent);
    try {
      await seed(app, 'PROJ-51');
      const done = await app.get(PipelineService).step('plan-improve', 'PROJ-51');
      expect(done.exitCode).toBe(0);
      expect(done.message).toContain('plan-improve done');
      const documents = app.get<Repository<DocumentEntity>>(getRepositoryToken(DocumentEntity));
      const stored = await documents.find({ where: { kind: 'requirements' }, order: { id: 'DESC' } });
      expect(JSON.parse(stored[0]?.body ?? '{}').plan).toEqual({
        name: '',
        overview: '',
        items: ['add the field', 'cover the empty case'],
        decision: 'approve',
      });
      const run = await app.get(RunRepository).findRun('PROJ-51');
      expect(run?.currentStep).toBe('branch');
      expect(run?.status).toBe('waiting');
    } finally {
      await app.close();
    }
  });

  it('keeps the given plan when the review returns no checklist', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-keep-'));
    await writeEnv(root);
    mkdirSync(join(root, 'worktrees', 'PROJ-52', 'billing-api'), { recursive: true });
    const agent = jest.fn().mockResolvedValue(result(improved([])));
    const app = await boot(root, agent);
    try {
      await seed(app, 'PROJ-52');
      const done = await app.get(PipelineService).step('plan-improve', 'PROJ-52');
      expect(done.exitCode).toBe(0);
      const documents = app.get<Repository<DocumentEntity>>(getRepositoryToken(DocumentEntity));
      const stored = await documents.find({ where: { kind: 'requirements' }, order: { id: 'DESC' } });
      expect(JSON.parse(stored[0]?.body ?? '{}').plan.items).toEqual(['add the field']);
      const run = await app.get(RunRepository).findRun('PROJ-52');
      expect(run?.currentStep).toBe('branch');
    } finally {
      await app.close();
    }
  });

  it('resumes the plan chat with the follow-up', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-resume-'));
    await writeEnv(root);
    mkdirSync(join(root, 'worktrees', 'PROJ-53', 'billing-api'), { recursive: true });
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(join(root, 'data', 'runs', 'PROJ-53', 'agent-state', 'plan'), { recursive: true });
    const agent = jest.fn().mockResolvedValue(result(reply));
    const app = await boot(root, agent);
    try {
      await seed(app, 'PROJ-53');
      await seedSession(app.get(AgentStepRepository), 'PROJ-53', 'plan', {
        runtime: 'cursor',
        chatId: 'chat-1',
      });
      const done = await app.get(PipelineService).step('plan-improve', 'PROJ-53');
      expect(done.exitCode).toBe(0);
      const input = agent.mock.calls[0]?.[0] as AgentRunInput;
      expect(input.resumeChatId).toBe('chat-1');
      expect(input.instructions).toContain('Do not copy these stage-local limits into the implementation checklist');
      expect(input.prompt).not.toContain('Tests run only in the GitLab or GitHub pipeline');
      expect(input.prompt).toContain('Check and correct the checklist in this message.');
      expect(input.prompt).not.toContain('# Plan improve');
      expect(input.prompt).not.toContain('ship the field');
      expect(input.prompt).not.toContain('add the field');
      expect(input.prompt).not.toContain('What previous steps did');
    } finally {
      await app.close();
    }
  });
});

const correctedTasks = [
  {
    id: 'column',
    title: 'Add the column',
    depends: [],
    files: ['a.ts'],
    proof: 'a.spec.ts',
    description: 'Adds it.',
    change: PLAN_CHANGE,
  },
  {
    id: 'api',
    title: 'Send it, and read it',
    depends: ['column'],
    files: ['b.ts'],
    proof: 'b.spec.ts',
    description: 'Sends it.',
    change: PLAN_CHANGE,
  },
];

const splitAnswer = (extra: Record<string, unknown> = {}, tasks = correctedTasks): string =>
  resultAnswer('Done.', {
    summary: ['fixed the contract'],
    contract: [{ id: 'item-1', text: 'the column is called `split_on`', owner: 'a' }],
    tasks,
    change: PLAN_CHANGE,
    ...extra,
  });

const correctedReply = splitAnswer();

describe('plan-improve step with split', () => {
  async function improveSplit(
    key: string,
    answer: string,
    options: { split?: boolean; tasks?: boolean; stored?: typeof storedTasks; keep?: string } = {},
  ) {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-split-'));
    await writeEnv(root, { EPIC_EFFORT: '', SPLIT: (options.split ?? true) ? 'auto' : 'off' });
    mkdirSync(join(root, 'worktrees', key, 'billing-api'), { recursive: true });
    const agent = jest.fn().mockResolvedValue(result(answer));
    const app = await boot(root, agent);
    try {
      await seed(app, key);
      const runs = app.get(RunRepository);
      const run = (await runs.findRun(key))!;
      if (options.tasks ?? true) {
        const documents = app.get(DocumentRepository);
        await documents.putDocument(run, 'subtasks', `${JSON.stringify(options.stored ?? storedTasks)}\n`);
        await documents.putDocument(run, 'contract', '- the column is called `split`\n');
        if (options.keep) await documents.putDocument(run, 'keep', options.keep);
      }
      const done = await app.get(PipelineService).step('plan-improve', key);
      const documents = app.get(DocumentRepository);
      const events = await app.get(StepEventLog).page(run.id, { step: 'plan-improve', limit: 500 });
      const finished = events.events.find((event) => event.kind === 'attempt.finished');
      return {
        done,
        facts: finished?.kind === 'attempt.finished' ? finished.facts : undefined,
        agent,
        run: await runs.findRun(key),
        subtasks: await documents.latestBody(key, 'subtasks'),
        contract: await documents.latestBody(key, 'contract'),
        keep: await documents.latestBody(key, 'keep'),
        requirements: await documents.latestBody(key, 'requirements'),
      };
    } finally {
      await app.close();
    }
  }

  it('writes corrected subtasks and contract', async () => {
    const out = await improveSplit('PROJ-90', correctedReply);
    expect(out.done.exitCode).toBe(0);
    const prompt = (out.agent.mock.calls[0]?.[0] as AgentRunInput).prompt;
    expect(prompt).toContain('Tasks:');
    expect(prompt).toContain('the column is called `split`');
    expect(out.run?.currentStep).toBe('branch');
    expect(out.contract).toContain('split_on');
    expect(JSON.parse(out.subtasks ?? '[]')[1].title).toBe('Send it, and read it');
    expect(JSON.parse(out.requirements ?? '{}').plan).toMatchObject({
      decision: 'approve',
      items: [
        'Add the column - files: a.ts - proof: a.spec.ts',
        'Send it, and read it - files: b.ts - proof: b.spec.ts',
      ],
    });
  });

  describe('with tasks that already started', () => {
    const started = storedTasks.map((task, index) => ({
      ...task,
      status: index === 0 ? 'running' : 'merged',
      ...(index === 1 ? { merged: { demo: 'abc123' } } : {}),
    }));
    const same = started.map(({ status: _status, merged: _merged, ...task }) => ({ ...task, change: PLAN_CHANGE }));
    const contract = [{ id: 'item-1', text: 'the column is called `split`', owner: 'a' }];

    it('refuses an answer that rewrites a started task and sends the reason back', async () => {
      const out = await improveSplit('PROJ-92', splitAnswer({ contract }), { stored: started });
      expect(out.done.exitCode).not.toBe(0);
      const prompts = out.agent.mock.calls.map((call) => (call[0] as AgentRunInput).prompt);
      expect(prompts.some((prompt) => prompt.includes('task api already started and cannot be changed (title)'))).toBe(
        true,
      );
      expect(JSON.parse(out.subtasks ?? '[]')[1].title).toBe('Send it');
    });

    it('keeps the status and merge commits of started tasks and adds a new task as pending', async () => {
      const docs = {
        id: 'docs',
        title: 'Docs',
        depends: ['api'],
        files: ['d.md'],
        proof: 'd.spec.ts',
        description: 'Docs.',
        change: PLAN_CHANGE,
      };
      const out = await improveSplit('PROJ-93', splitAnswer({ contract }, [...same, docs]), {
        stored: started,
      });
      expect(out.done.exitCode).toBe(0);
      expect(JSON.parse(out.subtasks ?? '[]')).toMatchObject([
        { id: 'column', status: 'running' },
        { id: 'api', status: 'merged', merged: { demo: 'abc123' } },
        { id: 'docs', status: 'pending' },
      ]);
    });
  });

  it('a corrected split shows how many tasks and how deep, and a plan shows none', async () => {
    const split = await improveSplit('PROJ-93', correctedReply);
    expect(split.facts?.details).toEqual(['2 tasks · depth 2']);
    const plan = await improveSplit('PROJ-94', improved(['add the field']));
    expect(plan.facts).toBeUndefined();
  });

  it('a split turned back into one plan writes an empty subtasks', async () => {
    const out = await improveSplit('PROJ-91', improved(['add the field']));
    expect(out.done.exitCode).toBe(0);
    expect(JSON.parse(out.subtasks ?? 'null')).toEqual([]);
    expect(JSON.parse(out.requirements ?? '{}').plan.items).toEqual(['add the field']);
  });

  it('an invalid graph is a plan error and never reaches implement', async () => {
    const out = await improveSplit(
      'PROJ-92',
      splitAnswer({}, [{ ...correctedTasks[0], depends: ['nope'] }, correctedTasks[1]]),
    );
    expect(out.done.exitCode).toBe(1);
    expect(out.done.message).toContain('task column depends on unknown task nope');
    expect(out.run?.currentStep).toBe('plan-improve');
    expect(JSON.parse(out.subtasks ?? '[]')).toEqual(storedTasks);
  });

  describe('the keep: section', () => {
    const keepLine = { capability: 'login works', proof: 'login.spec.ts', tasks: ['column'] };
    const withKeep = (line: typeof keepLine): string => splitAnswer({ keep: [line] });
    const prompts = (agent: jest.Mock) => agent.mock.calls.map((call) => (call[0] as AgentRunInput).prompt);

    it('stores a valid section as the keep document', async () => {
      const out = await improveSplit('PROJ-97', withKeep(keepLine));
      expect(out.done.exitCode).toBe(0);
      expect(JSON.parse(out.keep ?? '[]')).toEqual([
        { capability: 'login works', proof: 'login.spec.ts', tasks: ['column'] },
      ]);
    });

    it('shows the stored lines in the next prompt, and not when there are none', async () => {
      const stored = JSON.stringify([{ capability: 'login works', proof: 'login.spec.ts', tasks: ['column'] }]);
      const shown = await improveSplit('PROJ-98', correctedReply, { keep: stored });
      expect(prompts(shown.agent)[0]).toContain('- login works (proof: login.spec.ts)');
      const plain = await improveSplit('PROJ-99', correctedReply);
      expect(prompts(plain.agent)[0]).not.toContain('Keep:\n');
      expect(JSON.parse(plain.keep ?? 'null')).toEqual([]);
    });

    it('asks once in the same chat when a line names an unknown task', async () => {
      const out = await improveSplit('PROJ-100', withKeep({ ...keepLine, tasks: ['ghost'] }));
      expect(out.done.exitCode).toBe(1);
      expect(prompts(out.agent)).toHaveLength(3);
      expect(prompts(out.agent)[1]).toContain('unknown task ghost');
    });

    it('clears the lines when the split turns back into one plan', async () => {
      const stored = JSON.stringify([{ capability: 'login works', proof: 'login.spec.ts', tasks: ['column'] }]);
      const out = await improveSplit('PROJ-101', improved(['add the field']), {
        keep: stored,
      });
      expect(JSON.parse(out.keep ?? 'null')).toEqual([]);
    });
  });

  describe('at the default task limit', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => ({ ...storedTasks[0], id: `t${n}`, title: `Task ${n}` }));
    const answerOf = (count: number) =>
      resultAnswer('Done.', {
        summary: ['merged'],
        contract: [{ id: 'item-1', text: 'one field', owner: 'a' }],
        tasks: Array.from({ length: count }, (_, n) => ({
          id: `t${n}`,
          title: `Task ${n}`,
          depends: [],
          files: ['a.ts'],
          proof: 'a.spec.ts',
          description: 'Adds it.',
          change: PLAN_CHANGE,
        })),
        change: PLAN_CHANGE,
      });
    const prompts = (agent: jest.Mock) => agent.mock.calls.map((call) => (call[0] as AgentRunInput).prompt);

    it('does not ask for a merge when the plan is at the limit', async () => {
      const out = await improveSplit('PROJ-94', answerOf(48), { stored: many(48) });
      expect(out.done.exitCode).toBe(0);
      expect(prompts(out.agent)[0]).not.toContain('Merge');
      expect(JSON.parse(out.subtasks ?? '[]')).toHaveLength(48);
    });

    it('asks once to merge a plan over the limit and writes the merged plan', async () => {
      const out = await improveSplit('PROJ-95', answerOf(48), { stored: many(49) });
      expect(out.done.exitCode).toBe(0);
      expect(prompts(out.agent)).toHaveLength(1);
      expect(prompts(out.agent)[0]).toContain('The plan has 49 tasks and the limit is 48.');
      expect(JSON.parse(out.subtasks ?? '[]')).toHaveLength(48);
    });

    it('ends in a plan error when the merged plan is still over the limit', async () => {
      const out = await improveSplit('PROJ-96', answerOf(49), { stored: many(49) });
      expect(out.done.exitCode).toBe(1);
      expect(out.done.message).toContain('too many tasks: 49, the limit is 48');
      expect(prompts(out.agent)).toHaveLength(3);
      expect(prompts(out.agent)[1]).toContain('too many tasks: 49, the limit is 48');
      expect(out.run?.currentStep).toBe('plan-improve');
    });
  });

  it('a run that does not split is unchanged', async () => {
    const out = await improveSplit('PROJ-93', reply, { split: false, tasks: false });
    expect(out.done.exitCode).toBe(0);
    expect(out.subtasks).toBeFalsy();
    expect((out.agent.mock.calls[0]?.[0] as AgentRunInput).prompt).not.toContain('## Split');
  });
});

const AGENTS: StoredAgents = {
  main: {
    plan: [{ runtime: 'cursor', model: 'main-plan' }],
    implement: [{ runtime: 'cursor', model: 'main-build' }],
    review: [{ runtime: 'cursor', model: 'main-review' }],
  },
  subtask: {
    plan: [{ runtime: 'cursor', model: 'part-plan' }],
    implement: [{ runtime: 'cursor', model: 'part-build' }],
    review: [{ runtime: 'cursor', model: 'part-review' }],
  },
};
const MAIN_LINE =
  'The agents that plan, build and review this work: plan cursor main-plan, implement cursor main-build, review cursor main-review.';
const PART_LINE =
  'If the work splits, the agents that plan, build and review each part: plan cursor part-plan, implement cursor part-build, review cursor part-review.';
const PART_OWN_LINE =
  'The agents that plan, build and review this work: plan cursor part-plan, implement cursor part-build, review cursor part-review.';

describe('plan-improve step with the checked pages', () => {
  const TWO_PAGES = JSON.stringify({
    version: 1,
    image: 'node:22',
    screens: {
      serve: 'npm start',
      url: 'http://localhost:3000',
      pages: [
        { name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] },
        { name: 'settings', path: '/settings', sizes: [{ width: 20, height: 10 }] },
      ],
    },
    design: { approval: 'agent' },
  });
  const takeOffSettings = [{ page: 'settings', action: 'remove', reason: 'the brief no longer checks it' }];

  /** Runs plan-improve in a repository whose manifest is committed, with the pages research checked and the look of the plan, if any. */
  async function improveWith(
    answers: string[],
    options: { manifest?: string; checked?: string[]; approved?: boolean },
  ) {
    const { manifest = TWO_PAGES, checked, approved } = options;
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-pages-'));
    await writeEnv(root);
    const tree = join(root, 'worktrees', 'PROJ-50', 'billing-api');
    mkdirSync(tree, { recursive: true });
    gitWorktree(tree);
    writeFileSync(join(tree, '.swarmloop.json'), manifest);
    git(tree, ['add', '.swarmloop.json']);
    git(tree, ['-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-q', '-m', 'manifest']);
    const agent = jest.fn();
    for (const answer of answers) agent.mockResolvedValueOnce(result(answer));
    const app = await boot(root, agent);
    try {
      await seed(app, 'PROJ-50');
      const run = (await app.get(RunRepository).findRun('PROJ-50'))!;
      const documents = app.get(DocumentRepository);
      if (checked) await documents.putDocument(run, 'check_pages', JSON.stringify(checked));
      if (approved) {
        const look = { page: 'overview', picture: '/work/brief/attachments/look.png', scheme: 'light' as const };
        const plan = { summary: [], plan: ['add the field'], questions: [], approvedLooks: [look] };
        await documents.putDocument(run, ARTIFACTS.planResult.kind, ARTIFACTS.planResult.format(plan as never));
        const file = await app.get(AttachmentStore).stage('look.png', Buffer.from('png'));
        await app.get(AttachmentStore).claim('PROJ-50', [file.id]);
      }
      const done = await app.get(PipelineService).step('plan-improve', 'PROJ-50');
      const stored = await documents.latestBody('PROJ-50', 'check_pages');
      return {
        done,
        prompts: agent.mock.calls.map((call) => (call[0] as AgentRunInput).prompt),
        pages: stored === null ? null : (JSON.parse(stored) as string[]),
        revisions: (await app.get(PlanChatStore).read('PROJ-50')).revisions,
      };
    } finally {
      await app.close();
    }
  }

  it('stores the shorter checked list and one revision with the page and its reason', async () => {
    const answer = improved(['add the field'], { pageChanges: takeOffSettings });
    const run = await improveWith([answer], { checked: ['overview', 'settings'] });
    expect(run.done.exitCode).toBe(0);
    expect(run.pages).toEqual(['overview']);
    expect(run.revisions).toEqual([
      expect.objectContaining({
        reason: 'Checked pages: took off settings',
        summary: 'Took off 1 page',
        pages: takeOffSettings,
      }),
    ]);
  });

  it('takes a page off when the manifest has no screens block', async () => {
    const manifest = JSON.stringify({ version: 1, image: 'node:22' });
    const answer = improved(['add the field'], { pageChanges: takeOffSettings });
    const run = await improveWith([answer], { manifest, checked: ['settings'] });
    expect(run.pages).toEqual([]);
    expect(run.revisions).toEqual([expect.objectContaining({ reason: 'Checked pages: took off settings' })]);
  });

  it('sends an added page the screens do not name back to the agent, and stores nothing', async () => {
    const ghost = [{ page: 'ghost', action: 'add', reason: 'the brief asks for it' }];
    const run = await improveWith([improved(['add the field'], { pageChanges: ghost }), reply], {
      checked: ['overview'],
    });
    expect(run.prompts[1]).toContain('cannot add ghost: the screens do not name a page of that name');
    expect(run.pages).toEqual(['overview']);
    expect(run.revisions).toEqual([]);
  });

  it('sends a take-off of a page with an approved look back to the agent, and keeps the page', async () => {
    const dropOverview = [{ page: 'overview', action: 'remove', reason: 'nobody checks it' }];
    const answer = improved(['add the field'], { pageChanges: dropOverview });
    const run = await improveWith([answer, reply], { checked: ['overview'], approved: true });
    expect(run.prompts[1]).toContain(
      'cannot take off overview: it has an approved look, and approved looks are always checked',
    );
    expect(run.pages).toEqual(['overview']);
    expect(run.revisions).toEqual([]);
  });
});

describe('plan-improve step agents', () => {
  /** Runs the step once on a run whose starter saved the agents and returns the launch it made. */
  async function launched(key: string, options: { split: boolean; subtask?: boolean; chat?: boolean }) {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-agents-'));
    await writeEnv(root, { SPLIT: options.split ? 'auto' : 'off' });
    mkdirSync(join(root, 'worktrees', key, 'billing-api'), { recursive: true });
    if (options.chat) {
      mkdirSync(join(root, 'data', 'runs', key, 'agent-state', 'plan'), { recursive: true });
    }
    const agent = jest.fn().mockResolvedValue(result(reply));
    const app = await boot(root, agent);
    try {
      await seed(app, key);
      if (options.chat) {
        await seedSession(app.get(AgentStepRepository), key, 'plan', { runtime: 'cursor', chatId: 'chat-1' });
      }
      const runs = app.get(RunRepository);
      const run = (await runs.findRun(key))!;
      const parent = options.subtask ? await runs.openWaiting(`${key}-parent`, '/target') : null;
      // The starter's saved lists are what the launch uses; the run keeps an older copy, which it ignores.
      await app.get(UserSettingRepository).save('ann', { agents: AGENTS });
      if (parent) await storeRun(runs, { ...parent, startedBy: 'ann' });
      await storeRun(runs, {
        ...run,
        startedBy: 'ann',
        agents: { main: { plan: [{ runtime: 'cursor', model: 'old-plan' }] } },
        ...(parent ? { parentRunId: parent.id, taskId: 't1' } : {}),
      });
      await app.get(PipelineService).step('plan-improve', key);
      return agent.mock.calls[0]?.[0] as AgentRunInput;
    } finally {
      await app.close();
    }
  }

  it('names only its own tier for a run that does not split, and runs on the first stored plan agent', async () => {
    const input = await launched('PROJ-140', { split: false });
    expect(input.prompt).toContain(`\nAgents:\n${MAIN_LINE}\n`);
    expect(input.prompt).not.toContain('part-plan');
    expect(input.model).toBe('main-plan');
  });

  it('names its own tier and the subtask tier for a run that may split', async () => {
    const input = await launched('PROJ-141', { split: true });
    expect(input.prompt).toContain(`\nAgents:\n${MAIN_LINE}\n${PART_LINE}`);
    expect(input.model).toBe('main-plan');
  });

  it('names the subtask-tier agents for a subtask', async () => {
    const input = await launched('PROJ-142-t1', { split: true, subtask: true });
    expect(input.prompt).toContain(`\nAgents:\n${PART_OWN_LINE}`);
    expect(input.prompt).not.toContain('main-plan');
    expect(input.model).toBe('part-plan');
  });

  it('names its own tier in the follow-up of a continued chat', async () => {
    const input = await launched('PROJ-143', { split: false, chat: true });
    expect(input.resumeChatId).toBe('chat-1');
    expect(input.prompt).not.toContain('# Plan improve');
    expect(input.prompt).toContain(`\nAgents:\n${MAIN_LINE}`);
    expect(input.prompt).not.toContain('part-plan');
  });
});

async function writeEnv(root: string, overrides: Record<string, string> = {}): Promise<void> {
  await writeEnvOverrides(root, {
    REQUIREMENTS_VIA: 'direct',
    GITLAB_BASE_URL: '',
    GITHUB_BASE_URL: '',
    MAX_RETURNS: '3',
    MAX_RUN_USD: '25',
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SPLIT: 'off',
    SWARMLOOP_ROOT: root,
    ...overrides,
  });
}
