import { seedSession } from '../../testing/memory-agent-steps';
import { AgentStepRepository } from '../../history/visits/agent-step.repository';
import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { AgentRunInput } from '../../agent/run/runner';
import { recordReturnTree } from '../../environment/checks/return-tree';
import { RunRepository } from '../../history/runs/run.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { DocumentRepository } from '../../history/documents/document.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { RESULT_AS_BEFORE } from '../../agent-result/result-prompt';
import { resultAnswer } from '../../testing/result-answer';
import { handoffText } from '../shared/visits/handoff';
import { bootOnce, implAnswer, result, seed } from './implement.step.spec-helpers';

const once = bootOnce();

const KINDS = ['implementation', 'implementation_result', 'implementation_improve_result', 'requirements', 'handoff'];

/** Runs the implement step of a run with an approved plan, one scripted answer per launch. */
async function implementWith(key: string, answers: string[], chat: boolean | 'legacy' | 'rebase_resolution' = false) {
  once.tree(key, 'billing-api');
  const root = once.root();
  if (chat) {
    mkdirSync(join(root, 'data', 'runs', key, 'agent-state', 'implement'), { recursive: true });
  }
  const agent = once.agent.mockReset();
  for (const answer of answers) agent.mockResolvedValueOnce(result(answer));
  const app = once.app();
  if (chat) {
    await seedSession(app.get(AgentStepRepository), key, 'implement', {
      runtime: 'cursor',
      chatId: 'implement-chat',
      ...(chat === 'legacy' ? {} : { resultName: chat === true ? 'implementation' : chat }),
    });
  }
  await seed(app, key, 'approve');
  const done = await app.get(PipelineService).step('implement', key);
  const documents = app.get(DocumentRepository);
  const stored: Record<string, string | null> = {};
  for (const kind of KINDS) stored[kind] = await documents.latestBody(key, kind);
  return {
    done,
    calls: (await app.get(RunRepository).findRun(key))?.agentCalls,
    prompts: agent.mock.calls.map((call) => (call[0] as AgentRunInput).prompt),
    body: (kind: string) => stored[kind] ?? null,
  };
}

describe('implement step result block', () => {
  it('stores the same implementation document the prose answer gave, and the object next to it', async () => {
    const out = await implementWith('PROJ-400', [
      implAnswer(['changed the field parser', 'ran unit tests'], ['changed the parser so empty fields stay']),
    ]);
    expect(out.done.exitCode).toBe(0);
    expect(out.body('implementation')).toBe('- changed the field parser\n- ran unit tests\n');
    expect(JSON.parse(out.body('implementation_result') ?? '{}')).toEqual({
      implementation: ['changed the field parser', 'ran unit tests'],
      summary: ['changed the parser so empty fields stay'],
      plan: ['add the field'],
    });
    expect(handoffText(out.body('handoff'))).toBe('## implement\n- changed the parser so empty fields stay\n');
  });

  it('stores an item with colons, nested lines, blank lines and code whole', async () => {
    const item = 'Changed it:\n- nested: yes\n  - deeper\n1. first\n\n```ts\nconst a = { b: 1 };\n```';
    const out = await implementWith('PROJ-401', [implAnswer([item], ['why'])]);
    expect(JSON.parse(out.body('implementation_result') ?? '{}').implementation).toEqual([item]);
    expect(out.body('implementation')).toContain('  const a = { b: 1 };');
  });

  it('asks again with every error and passes when the second answer is fixed', async () => {
    const out = await implementWith('PROJ-402', [
      resultAnswer('Done.', { implementation: 'one string' }),
      implAnswer(['fixed it'], ['why']),
    ]);
    expect(out.done.exitCode).toBe(0);
    expect(out.calls).toBe(2);
    expect(out.prompts[1]).toContain('implementation');
    expect(out.prompts[1]).toContain('summary');
    expect(out.prompts[1]).toContain('Answer with the result block only');
    expect(out.body('implementation')).toBe('- fixed it\n');
  });

  it('fails the step with the errors after a third invalid answer', async () => {
    const bad = implAnswer([], ['why']);
    const out = await implementWith('PROJ-403', [bad, bad, bad]);
    expect(out.done.exitCode).toBe(1);
    expect(out.done.message).toContain('implementation: must list what you changed');
    expect(out.calls).toBe(3);
    expect(out.body('implementation')).toBeNull();
  });

  it('sends the full result text in the first prompt of a chat and one line in the second', async () => {
    const first = await implementWith('PROJ-404', [implAnswer(['a'], ['why'])]);
    expect(first.prompts[0]).toContain('The object has these fields, and no others:');
    const second = await implementWith('PROJ-405', [implAnswer(['a'], ['why'])], true);
    expect(second.prompts[0]).toContain(RESULT_AS_BEFORE);
    expect(second.prompts[0]).not.toContain('The object has these fields, and no others:');
  });

  it('takes the corrected checklist and the cause from the object', async () => {
    const out = await implementWith('PROJ-406', [
      implAnswer(['fixed the test'], ['the log required it'], {
        plan: ['fix the failing test'],
        cause: ['the parser dropped the suffix'],
      }),
    ]);
    const record = JSON.parse(out.body('requirements') ?? '{}') as { plan: { items: string[] } };
    expect(record.plan.items).toEqual(['fix the failing test']);
    const handoff = handoffText(out.body('handoff')) ?? '';
    expect(handoff).toContain('cause:\n- the parser dropped the suffix');
    expect(handoff).toContain('dropped "add the field"');
    expect(JSON.parse(out.body('implementation_result') ?? '{}').plan).toEqual(['fix the failing test']);
  });

  it.each(['legacy', 'rebase_resolution'] as const)('teaches the implementation result to a %s chat', async (chat) => {
    const out = await implementWith(chat === 'legacy' ? 'PROJ-407' : 'PROJ-408', [implAnswer(['a'], ['why'])], chat);
    expect(out.done.exitCode).toBe(0);
    expect(out.prompts[0]).toContain('The object has these fields, and no others:');
    expect(out.prompts[0]).toContain('- implementation (array of string, required)');
    expect(out.prompts[0]).not.toContain(RESULT_AS_BEFORE);
  });
});

describe('implement step answer to a checks return', () => {
  /** Answers a stored checks return, with the tree it judged, by one scripted agent that writes a file on the calls marked true. */
  async function answerChecksReturn(key: string, writes: boolean[]) {
    const tree = once.tree(key, 'billing-api');
    let call = 0;
    once.use(async () => {
      if (writes[call++]) writeFileSync(join(tree, 'fixed.ts'), 'export const fixed = true;\n');
      return result(implAnswer(['fixed the lint'], ['the check passes now']));
    });
    const app = once.app();
    await seed(app, key, 'approve');
    const run = (await app.get(RunRepository).findRun(key))!;
    const documents = app.get(DocumentRepository);
    await documents.putDocument(run, 'return', '## checks\nFAIL npm run lint\n');
    await recordReturnTree(documents, run, [{ hostPath: tree, containerPath: '/work/billing-api' }]);
    const done = await app.get(PipelineService).step('implement', key);
    return { done, prompts: once.agent.mock.calls.map((call) => (call[0] as AgentRunInput).prompt) };
  }

  it('sends back an answer that claims a fix and left the files as the return found them, and takes the one after a file was written', async () => {
    const out = await answerChecksReturn('PROJ-470', [false, true]);
    expect(out.done.exitCode).toBe(0);
    expect(out.prompts).toHaveLength(2);
    expect(out.prompts[1]).toContain('the files are unchanged since the checks return');
  });

  it('fails the step with the reason when the files never change', async () => {
    const out = await answerChecksReturn('PROJ-471', [false, false, false]);
    expect(out.done.exitCode).toBe(1);
    expect(out.done.message).toContain('the files are unchanged since the checks return');
  });

  it('lets the visit that carries the planner answer to its question end without a file change, and offers it no question', async () => {
    const key = 'PROJ-472';
    const tree = once.tree(key, 'billing-api');
    once.use(async () =>
      result(
        implAnswer(['left the files as they are'], ['the planner said to run the check again'], {
          question: 'Which check?',
        }),
      ),
    );
    mkdirSync(join(once.root(), 'data', 'runs', key, 'agent-state', 'plan'), { recursive: true });
    const app = once.app();
    await seedSession(app.get(AgentStepRepository), key, 'plan', { runtime: 'cursor', chatId: 'plan-chat' });
    await seed(app, key, 'approve');
    const run = (await app.get(RunRepository).findRun(key))!;
    const documents = app.get(DocumentRepository);
    await documents.putDocument(run, 'return', '## checks\nFAIL npm run lint\n');
    await recordReturnTree(documents, run, [{ hostPath: tree, containerPath: '/work/billing-api' }]);
    await app.get(PlanChatStore).appendEntry(key, {
      key: 'answer-ask-implement-attempt-1',
      role: 'planner',
      kind: 'answer',
      from: 'implement',
      text: 'The check is flaky: run it again.',
      at: '2026-01-01T00:00:00.000Z',
      state: 'pending',
    });

    const done = await app.get(PipelineService).step('implement', key);

    expect(done.exitCode).toBe(0);
    expect(once.agent.mock.calls).toHaveLength(1);
    expect((once.agent.mock.calls[0][0] as AgentRunInput).prompt).toContain('The check is flaky: run it again.');
    expect(await app.get(PlanChatStore).pendingQuestions(key)).toEqual([]);
  });

  it('lets a visit with no answer ask its planner through `question`', async () => {
    const key = 'PROJ-473';
    const root = once.root();
    once.tree(key, 'billing-api');
    once.use(async () =>
      result(implAnswer(['left the files as they are'], ['asked the planner'], { question: 'Which check?' })),
    );
    mkdirSync(join(root, 'data', 'runs', key, 'agent-state', 'plan'), { recursive: true });
    const app = once.app();
    await seedSession(app.get(AgentStepRepository), key, 'plan', { runtime: 'cursor', chatId: 'plan-chat' });
    await seed(app, key, 'approve');

    await app.get(PipelineService).step('implement', key);

    expect(await app.get(PlanChatStore).pendingQuestions(key)).toMatchObject([
      { from: 'implement', text: 'Which check?' },
    ]);
  });
});
