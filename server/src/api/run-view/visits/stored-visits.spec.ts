import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { ReviewResult } from '../../../agent-result/definitions/review';
import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import { ARTIFACTS, reviewResultOf } from '../../../steps/contract/artifacts';
import { storedVisits } from './stored-visits';

const CODEX_LOG = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'All done' } });
const ASSISTANT = [{ type: 'assistant', text: 'All done', code: null }];

/** The stored visit of `implement` in a run on `runRuntime`, whose visit ran on `visitRuntime` and kept only an old log document. */
async function logMessagesOf(runRuntime: string, visitRuntime: string | null) {
  const stats = [{ id: 7, step: 'implement', attempt: 1, status: 'done', runtime: visitRuntime }] as StepStatEntity[];
  const documents = [{ stepStatId: 7, kind: 'log', body: CODEX_LOG, attempt: 1, createdAt: '2026-01-01' }];
  const visits = await storedVisits({
    run: { id: 1, key: 'K-1', runtime: runRuntime } as RunEntity,
    name: 'implement',
    stats,
    documents: documents as DocumentEntity[],
    exchanges: { rows: [], withText: new Set() },
    samples: [],
    config: new AppConfig(testEnv()),
    kinds: ['log'],
  });
  return visits[0]?.logMessages;
}

describe('the log messages of a stored visit', () => {
  it("reads an old log with the reader of the runtime the visit ran on, not the run's", async () => {
    expect(await logMessagesOf('claude', 'codex')).toEqual(ASSISTANT);
  });

  it("reads an old log with every runtime's reader when the visit stored no runtime, whatever the run's runtime is now", async () => {
    expect(await logMessagesOf('codex', null)).toEqual(ASSISTANT);
    expect(await logMessagesOf('claude', null)).toEqual(ASSISTANT);
  });
});

const PASSED: ReviewResult = {
  decision: 'ok',
  review: 'Fine.',
  summary: ['ok'],
  reason: 'The planner ruled the finding out.',
};

/** A code-review visit whose requirements reviewer stored ok, and which also stored the return notes of a return when `returned`. */
async function reviewVisit(returned: boolean) {
  const stored = reviewResultOf('requirements');
  const stats = [{ id: 7, step: 'code-review', attempt: 1, status: 'waiting' }] as StepStatEntity[];
  const documents = [
    { id: 1, stepStatId: 7, kind: stored.kind, body: stored.format(PASSED) },
    ...(returned
      ? [{ id: 2, stepStatId: 7, kind: ARTIFACTS.return.kind, body: '## requirements\nThe finding holds.\n' }]
      : []),
  ];
  const [visit] = await storedVisits({
    run: { id: 1, key: 'K-1', runtime: 'claude' } as RunEntity,
    name: 'code-review',
    stats,
    documents: documents as DocumentEntity[],
    exchanges: { rows: [], withText: new Set() },
    samples: [],
    config: new AppConfig(testEnv()),
    kinds: [],
  });
  return visit;
}

describe('the verdict of a stored code-review visit', () => {
  it('shows a visit that returned the run as returned, though its only stored review is ok for a ruled-out finding', async () => {
    expect(await reviewVisit(true)).toMatchObject({ status: 'returned', decision: 'decision: return' });
  });

  it('shows a visit that returned nothing as done with its ok decision', async () => {
    expect(await reviewVisit(false)).toMatchObject({ status: 'done', decision: 'decision: ok' });
  });
});
