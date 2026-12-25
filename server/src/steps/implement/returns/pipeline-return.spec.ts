import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { REASON } from '../../../contract/states/run-state';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { StepEventLog } from '../../../history/documents/step-event.log';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { copyMainWithOrigin, git } from '../../../testing/git-fixture';
import { storedOrigin } from '../../../testing/stored-origins.spec-helpers';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ModelStepContext } from '../../agent-step';
import { StarterExchange } from '../../shared/starters/starter-exchange';
import { retryUnchangedPipeline } from './pipeline-return';

describe('retryUnchangedPipeline', () => {
  let root: string;
  let clone: string;
  let older: string;
  let head: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pipeline-return-'));
    clone = copyMainWithOrigin(root, 'billing-api').clone;
    git(clone, ['remote', 'set-url', 'origin', 'https://gitlab.example/group/billing-api.git']);
    older = git(clone, ['rev-parse', 'HEAD']).trim();
    git(clone, ['commit', '--allow-empty', '-m', 'second']);
    head = git(clone, ['rev-parse', 'HEAD']).trim();
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const CLOCK = { now: () => 0, iso: () => '2026-01-01T00:00:00.000Z' };

  function inputFor(pipelineSha: string, run: Record<string, unknown> = {}) {
    const entries: PlanChatEntry[] = [];
    const chat = {
      appendEntry: (_key: string, entry: PlanChatEntry) => {
        entries.push(entry);
        return Promise.resolve();
      },
    } as unknown as PlanChatStore;
    const launch = jest.fn().mockRejectedValue(new Error('no agent turn expected'));
    const refBody = `project: group/billing-api\nref: feature/x\nsha: ${pipelineSha}\n`;
    const ctx = {
      opened: { startedAt: '10:00', run: { id: 1, generation: 2, key: 'PROJ-1-t1', ...run }, attemptId: 'a1' },
      reread: async (artifact: unknown) => (artifact === ARTIFACTS.pipelineRef ? refBody : null),
      launch,
    } as unknown as ModelStepContext;
    return {
      entries,
      launch,
      exchange: new StarterExchange(chat, CLOCK),
      ctx,
      documents: {} as DocumentRepository,
      events: { page: async () => ({ events: [], next: null }) } as unknown as StepEventLog,
      step: 'implement' as const,
      requirements: '',
      items: [],
      plan: undefined,
      notes: null,
      issues: [{ id: 'job', source: 'pipeline', title: 'test', body: 'Assertion failed\n' }],
      unfixed: new Set(['job']),
      mounts: [{ hostPath: clone, containerPath: '/work' }],
      origins: { originOf: storedOrigin(clone) },
      workplace: {} as never,
      executionRules: '',
      unchanged: async () => true,
      assertUncommitted: async () => undefined,
    };
  }

  it('goes on to commit for a marked failure the pipeline judged on an older commit', async () => {
    const outcome = await retryUnchangedPipeline(inputFor(older), {} as never);
    if (!('stop' in outcome)) throw new Error('the step did not stop');
    expect(outcome.stop.route).toEqual({ to: 'jump', step: 'commit' });
    expect(outcome.stop.summary).toContain('no change needed: the failed pipeline ran on an older commit');
    expect(outcome.stop.visit?.documents).toEqual([
      { kind: ARTIFACTS.ciRerun.kind, fileName: '', body: `billing-api ${older} -> ${head}\n` },
    ]);
  });

  it("hands a part's failure that repeats on the same commit to its planner and never stops in PIPELINE_UNFIXED", async () => {
    const input = inputFor(head, { parentRunId: 4, taskId: 't1' });
    const outcome = await retryUnchangedPipeline(input, {} as never);
    if (!('stop' in outcome)) throw new Error('the step did not stop');

    expect(outcome.stop.route).toMatchObject({ to: 'wait', code: REASON.asksPlanner });
    expect(input.entries).toHaveLength(1);
    expect(input.entries[0]).toMatchObject({ kind: 'question', from: 'implement', state: 'pending' });
    expect(input.entries[0].text).toContain('test failed twice on the same commit');
    expect(input.entries[0].text).toContain('the agent gave no explanation');
    expect(input.entries[0].text).toContain(
      'A failed job in a file that no task of the epic lists is given to this task',
    );
    expect(input.launch).not.toHaveBeenCalled();
  });

  it("waits for a person in PIPELINE_UNFIXED when a top run's failure repeats on the same commit", async () => {
    const input = inputFor(head);
    const outcome = await retryUnchangedPipeline(input, {} as never);
    if (!('stop' in outcome)) throw new Error('the step did not stop');

    expect(outcome.stop.route).toMatchObject({ to: 'wait', code: ERROR_CODES.PIPELINE_UNFIXED });
    const reason = outcome.stop.route.to === 'wait' ? outcome.stop.route.reason : '';
    expect(reason).toMatch(/A person fixes it and presses Resume, or gives instructions and presses Replay\.$/);
    expect(input.entries).toEqual([]);
  });
});
