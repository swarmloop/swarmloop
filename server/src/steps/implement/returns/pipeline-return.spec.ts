import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { StepEventLog } from '../../../history/documents/step-event.log';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { copyMainWithOrigin, git } from '../../../testing/git-fixture';
import { storedOrigin } from '../../../testing/stored-origins.spec-helpers';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ModelStepContext } from '../../agent-step';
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

  function inputFor(pipelineSha: string) {
    const launch = jest.fn().mockRejectedValue(new Error('no agent turn expected'));
    const refBody = `project: group/billing-api\nref: feature/x\nsha: ${pipelineSha}\n`;
    const ctx = {
      opened: { startedAt: '10:00', run: { id: 1, generation: 2 } },
      reread: async (artifact: unknown) => (artifact === ARTIFACTS.pipelineRef ? refBody : null),
      launch,
    } as unknown as ModelStepContext;
    return {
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
});
