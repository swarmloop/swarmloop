import { handoffText } from '../shared/visits/handoff';
import { mkdtemp } from 'fs/promises';
import { mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AgentRunInput } from '../../agent/run/runner';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { storeRun } from '../../testing/store-run.spec-helpers';
import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import type { ResearchResult } from '../../agent-result/definitions/plan/research';
import { ARTIFACTS } from '../contract/artifacts';
import { answer, boot, seed, writeEnv } from './research.step.spec-helpers';

it('tells a subtask the answer its epic gave to a question it asks again, and reads the parent contract', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-research-subtask-'));
  await writeEnv(root);
  mkdirSync(join(root, 'worktrees', 'PROJ-23-t1', 'billing-api'), { recursive: true });
  const agent = jest
    .fn()
    .mockResolvedValueOnce(answer({ questions: [], question: 'which field is optional?' }))
    .mockResolvedValueOnce(answer({ questions: [] }));
  const app = await boot(root, agent);
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const parent = await runs.openWaiting('PROJ-23', '/target');
  await documents.putDocument(parent, 'contract', '- decided: the field is a column\n');
  const child = await runs.begin('PROJ-23-t1', 'prepare');
  child.status = 'waiting';
  child.currentStep = 'research';
  child.parentRunId = parent.id;
  child.taskId = 't1';
  await storeRun(runs, child);
  await documents.putDocument(child, 'requirements', '{"prompt":"ship the field"}\n');
  // The epic's planner answered the question before.
  const record = [{ asker: 'subtask:t1', decide: 'which field is optional?', answer: 'none', at: 't' }];
  await documents.putDocument(parent, 'answered_questions', JSON.stringify(record));
  try {
    const done = await app.get(PipelineService).step('research', 'PROJ-23-t1');
    expect(done.exitCode).toBe(0);
    expect((agent.mock.calls[0]?.[0] as AgentRunInput).prompt).toContain('the field is a column');
    const run = await runs.findRun('PROJ-23-t1');
    expect(run?.currentStep).toBe('plan');
    expect(run?.status).toBe('waiting');
    expect((agent.mock.calls[1]?.[0] as AgentRunInput).prompt).toContain(
      'which field is optional? was answered: none; go on with it and leave it out',
    );
    expect(await documents.latestBody('PROJ-23-t1', 'questions')).toBe('');
    expect(handoffText(await documents.latestBody('PROJ-23-t1', 'handoff'))).not.toContain('- assumed:');
  } finally {
    await app.close();
  }
});

it('waits with the needs of a subtask whose answer ends with needs:, and ignores the section in any other run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-research-needs-'));
  await writeEnv(root);
  mkdirSync(join(root, 'worktrees', 'PROJ-24-t1', 'billing-api'), { recursive: true });
  mkdirSync(join(root, 'worktrees', 'PROJ-25', 'billing-api'), { recursive: true });
  const needs = [{ id: 't0', what: 'the retry policy' }];
  const agent = jest.fn().mockResolvedValueOnce(answer({ needs })).mockResolvedValueOnce(answer({ needs }));
  const app = await boot(root, agent);
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const parent = await runs.openWaiting('PROJ-24', '/target');
  const child = await runs.begin('PROJ-24-t1', 'prepare');
  child.status = 'waiting';
  child.currentStep = 'research';
  child.parentRunId = parent.id;
  child.taskId = 't1';
  await storeRun(runs, child);
  await documents.putDocument(child, 'requirements', '{"prompt":"ship the field"}\n');
  const plain = await runs.begin('PROJ-25', 'prepare');
  plain.status = 'waiting';
  plain.currentStep = 'research';
  await storeRun(runs, plain);
  await documents.putDocument(plain, 'requirements', '{"prompt":"ship the field"}\n');
  try {
    await app.get(PipelineService).step('research', 'PROJ-24-t1');
    const waiting = await runs.findRun('PROJ-24-t1');
    expect(waiting?.currentStep).toBe('research');
    expect(waiting?.status).toBe('waiting');
    expect(await documents.latestBody('PROJ-24-t1', 'needs')).toBe('needs:\n- t0: the retry policy\n');

    await app.get(PipelineService).step('research', 'PROJ-25');
    expect((await runs.findRun('PROJ-25'))?.currentStep).toBe('plan');
    expect(await documents.latestBody('PROJ-25', 'needs')).toBeNull();
  } finally {
    await app.close();
  }
});

it('clears a stale need of a subtask that finishes without needs:', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-research-stale-needs-'));
  await writeEnv(root);
  mkdirSync(join(root, 'worktrees', 'PROJ-26-t1', 'billing-api'), { recursive: true });
  const agent = jest.fn().mockResolvedValue(answer());
  const app = await boot(root, agent);
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const parent = await runs.openWaiting('PROJ-26', '/target');
  const child = await runs.begin('PROJ-26-t1', 'prepare');
  child.status = 'waiting';
  child.currentStep = 'research';
  child.parentRunId = parent.id;
  child.taskId = 't1';
  await storeRun(runs, child);
  await documents.putDocument(child, 'requirements', '{"prompt":"ship the field"}\n');
  await documents.putDocument(child, 'needs', 'needs:\n- t0: the retry policy\n');
  try {
    await app.get(PipelineService).step('research', 'PROJ-26-t1');
    expect(await documents.latestBody('PROJ-26-t1', 'needs')).toBe('');
  } finally {
    await app.close();
  }
});

describe('a subtask whose parent is split', () => {
  async function splitSubtask(answers?: string) {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-research-split-'));
    await writeEnv(root);
    mkdirSync(join(root, 'worktrees', 'PROJ-25-t1', 'billing-api'), { recursive: true });
    const agent = jest.fn().mockResolvedValue(answer({ questions: [], question: 'which field is optional?' }));
    const app = await boot(root, agent);
    const runs = app.get(RunRepository);
    const documents = app.get(DocumentRepository);
    const parent = await runs.openWaiting('PROJ-25', '/target');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    await storeRun(runs, parent);
    const child = await runs.begin('PROJ-25-t1', 'prepare');
    child.status = 'waiting';
    child.currentStep = 'research';
    child.parentRunId = parent.id;
    child.taskId = 't1';
    await storeRun(runs, child);
    await documents.putDocument(child, 'requirements', '{"prompt":"ship the field"}\n');
    if (answers) await documents.putDocument(child, 'answers', answers);
    // The parent decides after the subtask was created, and before its research runs.
    await documents.putDocument(parent, 'contract', '- the field is a column\n\ndecisions:\n- subtask t0: use utf8\n');
    return { app, agent, runs, documents };
  }

  it('waits for its questions, and reads a decision the parent took after it was created', async () => {
    const { app, agent, runs, documents } = await splitSubtask();
    try {
      const done = await app.get(PipelineService).step('research', 'PROJ-25-t1');
      expect(done.message).toContain('which field is optional?');
      expect((agent.mock.calls[0]?.[0] as AgentRunInput).prompt).toContain('subtask t0: use utf8');
      expect((await runs.findRun('PROJ-25-t1'))?.currentStep).toBe('research');
      expect(await documents.latestBody('PROJ-25-t1', 'questions')).toContain('which field is optional?');
    } finally {
      await app.close();
    }
  });

  it('waits for a question it asks after an answer, as no flag turns it into an assumption', async () => {
    const { app, runs, documents } = await splitSubtask('question: which field is optional?\nanswer: none\n');
    try {
      await app.get(PipelineService).step('research', 'PROJ-25-t1');
      expect((await runs.findRun('PROJ-25-t1'))?.currentStep).toBe('research');
      expect(await documents.latestBody('PROJ-25-t1', 'questions')).toContain('which field is optional?');
      expect(handoffText(await documents.latestBody('PROJ-25-t1', 'handoff'))).not.toContain('- assumed:');
    } finally {
      await app.close();
    }
  });
});

describe('a subtask whose epic lists mechanisms', () => {
  const EPIC = { name: 'run-state', owner: ['server/src/history/run-state.ts'], rule: 'one writer' };
  const PART = { name: 'pipeline', owner: ['server/src/pipeline/run.ts'], rule: 'orchestrates' };

  /** A subtask whose parent stored a research result that lists the given mechanisms. */
  async function subtaskOfEpic(key: string, epicMechanisms: Mechanism[], agent: jest.Mock) {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-research-epic-'));
    await writeEnv(root);
    mkdirSync(join(root, 'worktrees', `${key}-t1`, 'billing-api'), { recursive: true });
    const app = await boot(root, agent);
    const runs = app.get(RunRepository);
    const documents = app.get(DocumentRepository);
    const parent = await runs.openWaiting(key, '/target');
    const epicResult: ResearchResult = { summary: ['looking'], questions: [], impact: [], mechanisms: epicMechanisms };
    await documents.putDocument(parent, ARTIFACTS.researchResult.kind, ARTIFACTS.researchResult.format(epicResult));
    const child = await runs.begin(`${key}-t1`, 'prepare');
    child.status = 'waiting';
    child.currentStep = 'research';
    child.parentRunId = parent.id;
    child.taskId = 't1';
    await storeRun(runs, child);
    await documents.putDocument(child, 'requirements', '{"prompt":"ship the field"}\n');
    return { app, runs };
  }

  it('sends back a subtask that names a mechanism the epic does not list, with the epic list', async () => {
    const agent = jest
      .fn()
      .mockResolvedValueOnce(answer({ mechanisms: [PART] }))
      .mockResolvedValueOnce(answer({ mechanisms: [EPIC] }));
    const { app, runs } = await subtaskOfEpic('PROJ-40', [EPIC], agent);
    try {
      const done = await app.get(PipelineService).step('research', 'PROJ-40-t1');
      expect(done.exitCode).toBe(0);
      expect(agent).toHaveBeenCalledTimes(2);
      expect(String((agent.mock.calls[1]?.[0] as AgentRunInput).prompt)).toContain(
        'mechanisms: pipeline is not a mechanism of the epic; a part never adds one, work in one of: run-state',
      );
      expect((await runs.findRun('PROJ-40-t1'))?.currentStep).toBe('plan');
    } finally {
      await app.close();
    }
  });

  it('advances a subtask that names only mechanisms the epic lists', async () => {
    const agent = jest.fn().mockResolvedValue(answer({ mechanisms: [EPIC] }));
    const { app, runs } = await subtaskOfEpic('PROJ-41', [EPIC], agent);
    try {
      expect((await app.get(PipelineService).step('research', 'PROJ-41-t1')).exitCode).toBe(0);
      expect(agent).toHaveBeenCalledTimes(1);
      expect((await runs.findRun('PROJ-41-t1'))?.currentStep).toBe('plan');
    } finally {
      await app.close();
    }
  });

  it('does not check a run that is not a subtask against an epic list', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-research-plain-mechanisms-'));
    await writeEnv(root);
    const agent = jest.fn().mockResolvedValue(answer({ mechanisms: [PART] }));
    const app = await boot(root, agent);
    try {
      await seed(app, root, 'PROJ-42');
      expect((await app.get(PipelineService).step('research', 'PROJ-42')).exitCode).toBe(0);
      expect(agent).toHaveBeenCalledTimes(1);
      expect((await app.get(RunRepository).findRun('PROJ-42'))?.currentStep).toBe('plan');
    } finally {
      await app.close();
    }
  });
});
