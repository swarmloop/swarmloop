import 'reflect-metadata';
import { storeRun } from '../../../testing/store-run.spec-helpers';

import { mkdtemp } from 'fs/promises';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';

import type { AgentRunInput } from '../../../agent/run/runner';
import type { ReviewResult } from '../../../agent-result/definitions/review';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { latestStatuses } from '../../../history/step-status';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { AgentStepRepository } from '../../../history/visits/agent-step.repository';
import { sessionHome } from '../../../history/accounts/session-group';
import { RunRepository } from '../../../history/runs/run.repository';
import { PipelineService } from '../../../pipeline/pipeline.service';
import { agentStateDir } from '../../../sandbox/launch/launch';
import { gitWorktree } from '../../../testing/git-worktree.spec-helpers';
import { seedSession } from '../../../testing/memory-agent-steps';
import { boot, reply, reportReply, result, seed, writeEnv } from '../code-review.step.spec-helpers';

const AT = '2026-01-01T00:00:00.000Z';

describe('a code-review round settled by the answers of the planner', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof boot>>;
  let current: jest.Mock;
  let decisions: Record<string, 'ok' | 'return'>;
  let extra: Record<string, Partial<ReviewResult>>;
  let counter = 0;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-review-planner-answers-'));
    await writeEnv(root);
    app = await boot(
      root,
      jest.fn((...args: unknown[]) => current(...args)),
    );
  });

  afterAll(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const runs = () => app.get(RunRepository);
  const chat = () => app.get(PlanChatStore);

  /**
   * A run whose reviewers returned its tree once; the requirements reviewer returns it again after implement's pass
   * (and so asks the run's planner), while `decisions` says what the others decide. `later` sets fields of the second
   * round's replies by reviewer name: the requirements review is a new finding unless `later` says otherwise. A
   * reviewer asks its own question only when the run has a planner chat, which `later` with a question gets it.
   * It waits for the planner.
   */
  async function asked(
    others: Record<string, 'ok' | 'return'> = {},
    later: Record<string, Partial<ReviewResult>> = {},
  ) {
    counter += 1;
    const key = `ANS-${counter}`;
    const tree = join(root, 'worktrees', key, 'billing-api');
    gitWorktree(tree);
    if (Object.values(later).some((fields) => fields.question)) {
      mkdirSync(agentStateDir(root, key, sessionHome('plan')), { recursive: true });
      await seedSession(app.get(AgentStepRepository), key, 'plan', { runtime: 'cursor', chatId: 'chat-plan' });
    }
    decisions = { requirements: 'return' };
    extra = {};
    const launched: string[] = [];
    current = jest.fn(async (input: AgentRunInput) => {
      launched.push(input.step);
      const name = input.step.replace('code-review-', '');
      return result(
        input.step.endsWith('report')
          ? reportReply()
          : reply(
              input.step,
              decisions[name] ?? 'ok',
              input.prompt.includes('Give that one line in `reason`') ? 'It still holds.' : undefined,
              extra[name],
            ),
      );
    });
    await seed(app, key);
    const documents = app.get(DocumentRepository);
    const run = (await runs().findRun(key))!;
    await documents.putDocument(
      run,
      'requirements',
      `${JSON.stringify({ prompt: 'Ship the field\n', tickets: [], plan: { name: 'Drop', overview: '', items: ['Remove it'], decision: 'approve' } })}\n`,
    );
    await app.get(PipelineService).step('code-review', key);
    decisions = { requirements: 'return', ...others };
    extra = { ...later, requirements: { review: 'The new finding', ...later.requirements } };
    if (Object.keys(others).length > 0) {
      // A new head: the reviewers that passed the first one judge it again.
      writeFileSync(join(tree, 'fix.txt'), 'fixed\n');
    }
    await again(key);
    const question = (await chat().read(key)).entries.find(
      (entry) => entry.kind === 'question' && entry.from === 'code-review-requirements',
    );
    expect(question).toMatchObject({ about: 'finding', from: 'code-review-requirements', state: 'pending' });
    expect(question?.text).toContain('still returns: The new finding');
    expect(question?.text).not.toContain('still returns: code-review-requirements');
    launched.length = 0;
    return { key, question: question!, launched, documents };
  }

  async function again(key: string, status: 'waiting' | 'failed' = 'waiting') {
    const run = (await runs().findRun(key))!;
    run.currentStep = 'code-review';
    run.status = status;
    await storeRun(runs(), run);
    return app.get(PipelineService).step('code-review', key);
  }

  async function answer(key: string, question: { key: string }, fields: object) {
    await chat().appendEntry(key, {
      key: `answer-${question.key}`,
      role: 'planner',
      kind: 'answer',
      from: 'code-review-requirements',
      text: 'The planner decided.',
      at: AT,
      state: 'pending',
      ...fields,
    });
    await chat().markTaken(key, [question.key]);
  }

  it('sends a return that holds to implement with the finding and the answer, and starts no reviewer', async () => {
    const { key, question, launched, documents } = await asked();
    await answer(key, question, { finding: 'holds', text: 'Fix the parser first.' });

    const settled = await again(key);

    expect(settled.exitCode).toBe(0);
    expect(launched).toEqual([]);
    expect((await runs().findRun(key))?.currentStep).toBe('implement');
    const notes = await documents.latestBody(key, 'return');
    expect(notes).toContain('The new finding');
    expect(notes).toContain('The planner answered: Fix the parser first.');
    expect((await chat().read(key)).entries.find((entry) => entry.kind === 'answer')?.state).toBe('taken');
  });

  /** The newest status of one step of a run, as the step's row reads it. */
  async function statusOf(key: string, step: string): Promise<string | undefined> {
    const run = (await runs().findRun(key))!;
    return (await latestStatuses(app.get(DataSource).manager, [run.id])).get(run.id)?.get(step);
  }

  it('stores a ruled-out return as an ok review and goes on with the report only', async () => {
    const { key, question, launched, documents } = await asked();
    // A return that asked reads returned until the planner rules it out.
    expect(await statusOf(key, 'code-review-requirements')).toBe('returned');
    await answer(key, question, { finding: 'ruled-out', text: 'The brief removes it.' });

    await again(key);
    expect(await statusOf(key, 'code-review-requirements')).toBe('done');

    expect(launched).toEqual(['code-review-report']);
    expect((await runs().findRun(key))?.currentStep).toBe('commit');
    const review = await documents.latestBody(key, 'review_requirements');
    expect(review).toContain('decision: ok');
    expect(review).toContain('reason: The planner ruled the finding out: The brief removes it.');
  });

  it('sends an instruction of the planner to implement although the finding is ruled out', async () => {
    const { key, question, launched, documents } = await asked();
    await answer(key, question, { finding: 'ruled-out', instruction: 'Drop the catch-up too.' });

    await again(key);

    expect(launched).toEqual([]);
    expect((await runs().findRun(key))?.currentStep).toBe('implement');
    expect(await documents.latestBody(key, 'return')).toContain('Drop the catch-up too.');
  });

  it('sends the return of a reviewer that did not ask with the round', async () => {
    const { key, question, launched, documents } = await asked({ code: 'return' });
    await answer(key, question, { finding: 'ruled-out' });

    await again(key);

    expect(launched).toEqual([]);
    expect((await runs().findRun(key))?.currentStep).toBe('implement');
    const notes = await documents.latestBody(key, 'return');
    expect(notes).toContain('## code');
    expect(notes).not.toContain('## requirements');
  });

  it('keeps the round waiting while a question has no answer', async () => {
    const { key, launched } = await asked();

    const waiting = await again(key);

    expect(waiting.exitCode).toBe(0);
    expect(launched).toEqual([]);
    const run = await runs().findRun(key);
    expect(run?.currentStep).toBe('code-review');
    expect(run?.status).toBe('waiting');
    expect(run?.stateReason).toContain('ASKS_PLANNER');
  });

  it('keeps a question the planner escalated waiting for the person, not for the planner', async () => {
    const { key, question, launched } = await asked();
    await chat().appendEntry(key, {
      key: `escalate-${question.key}`,
      role: 'planner',
      kind: 'escalation',
      from: 'code-review-requirements',
      text: 'A product decision.',
      at: AT,
      state: 'pending',
    });
    await chat().markTaken(key, [question.key]);

    await again(key);

    expect(launched).toEqual([]);
    const run = await runs().findRun(key);
    expect(run?.status).toBe('waiting');
    expect(run?.stateReason ?? '').not.toContain('ASKS_PLANNER');
  });

  it('goes on as an ok round when a retried visit settles a ruled-out finding', async () => {
    const { key, question, launched, documents } = await asked();
    await answer(key, question, { finding: 'ruled-out', text: 'The brief removes it.' });

    await again(key, 'failed');

    expect(launched).toEqual(['code-review-report']);
    expect((await runs().findRun(key))?.currentStep).toBe('commit');
    expect(await documents.latestBody(key, 'review_requirements')).toContain('decision: ok');
  });

  it('reads the answers of the last round only: answers that were taken start the reviewers again', async () => {
    const { key, question, launched } = await asked();
    await answer(key, question, { finding: 'holds' });
    await again(key);
    expect((await runs().findRun(key))?.currentStep).toBe('implement');

    await again(key);

    expect(launched).toContain('code-review-requirements');
  });

  it('sends the finding of a reviewer that also asks its own question once, and of the other one with its question', async () => {
    const { key } = await asked(
      { code: 'return' },
      { requirements: { question: 'Which is meant?' }, code: { question: 'Why this way?' } },
    );

    const questions = (await chat().read(key)).entries.filter((entry) => entry.kind === 'question');
    const text = (from: string) => questions.find((entry) => entry.from === from)?.text ?? '';
    expect(text('code-review-requirements')).toContain('Which is meant?');
    expect(text('code-review-requirements').match(/The new finding/g)).toHaveLength(1);
    expect(text('code-review-requirements')).not.toContain('Its finding:');
    expect(text('code-review-code')).toContain('Why this way?');
    expect(text('code-review-code')).toContain('Its finding: code-review-code');
  });

  it('stores a ruled-out return as an ok review, stamped for the tree it judged, when another reviewer sends the run to implement', async () => {
    const { key, question, launched, documents } = await asked({ code: 'return' });
    await answer(key, question, { finding: 'ruled-out', text: 'The brief removes it.' });

    await again(key);

    expect(launched).toEqual([]);
    expect((await runs().findRun(key))?.currentStep).toBe('implement');
    expect(await documents.latestBody(key, 'review_requirements')).toContain(
      'reason: The planner ruled the finding out: The brief removes it.',
    );
    expect(await documents.latestBody(key, 'review_requirements')).toContain('decision: ok');
    expect(await documents.latestStamp(key, 'review_requirements')).not.toBeNull();
    expect(await documents.latestBody(key, 'return')).not.toContain('## requirements');
  });

  it('stores a ruled-out return as an ok review, stamped, when the planner also gives an instruction', async () => {
    const { key, question, documents } = await asked();
    await answer(key, question, {
      finding: 'ruled-out',
      text: 'The brief removes it.',
      instruction: 'Drop the catch-up too.',
    });

    await again(key);

    expect((await runs().findRun(key))?.currentStep).toBe('implement');
    expect(await documents.latestBody(key, 'return')).toContain('Drop the catch-up too.');
    expect(await documents.latestBody(key, 'review_requirements')).toContain('decision: ok');
    expect(await documents.latestStamp(key, 'review_requirements')).not.toBeNull();
  });

  /**
   * Rules the requirements finding out, sends the run to implement, then judges a changed tree: the prompt the
   * requirements reviewer gets next, which is the one that lists the decision.
   */
  async function nextPromptAfterRuledOut(others: Record<string, 'ok' | 'return'>, fields: object): Promise<string> {
    const { key, question } = await asked(others);
    await answer(key, question, { finding: 'ruled-out', text: 'The brief removes it.', ...fields });
    await again(key);
    decisions.requirements = 'ok';
    writeFileSync(join(root, 'worktrees', key, 'billing-api', 'changed.txt'), 'changed\n');
    current.mockClear();
    await again(key);
    const prompt = current.mock.calls
      .map((call) => call[0] as AgentRunInput)
      .find((input) => input.step === 'code-review-requirements');
    return prompt?.prompt ?? '';
  }

  const nextPromptCases: [string, Record<string, 'ok' | 'return'>, object][] = [
    ['another reviewer returns', { code: 'return' }, {}],
    ['the planner also gives an instruction', { code: 'return' }, { instruction: 'Drop the catch-up too.' }],
  ];
  it.each(nextPromptCases)(
    'lists the ruled-out finding in the next prompt of its reviewer, with no last finding, when %s',
    async (_, others, fields) => {
      const prompt = await nextPromptAfterRuledOut(others, fields);

      expect(prompt).toContain('Findings the planner ruled out');
      expect(prompt).toContain(`- requirements, ${AT}: The brief removes it.`);
      expect(prompt).not.toContain('Your last finding');
    },
  );
});
