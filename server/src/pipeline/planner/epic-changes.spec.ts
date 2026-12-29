import type { PlanReplyResult } from '../../agent-result/definitions/plan/reply';
import type { PlannerChange, StarterAnswerResult } from '../../agent-result/definitions/starter/answer';
import type { Subtask } from '../../contract/steps/subtask';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import type { RepositoryAccess } from '../../steps/shared/git-work/repository-access';
import type { RepositoryDocs } from '../../steps/shared/subtasks/repository-docs';
import type { RunRepository } from '../../history/runs/run.repository';
import type { StartGate } from '../commands/start-gate';
import { EpicChanges } from './epic-changes';

const AT = '2026-01-01T00:00:00.000Z';
const epic = { key: 'epic-1' } as unknown as RunEntity;

const task = (id: string, status: Subtask['status'], depends: string[] = []): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Does ${id}`,
  depends,
  files: [`${id}.ts`],
  proof: `${id}.spec.ts`,
  status,
});

const unlink = (id: string, key: string, source = 'A person asked'): PlannerChange => ({
  key,
  at: AT,
  source,
  answer: { decision: 'No link.', changeTask: [{ id, reason: 'Needless', depends: [] }] },
});

function setup(
  stored: {
    changes?: PlannerChange[];
    taken?: string[];
    parts?: { taskId: string; status: string }[];
    readOnly?: string[];
  } = {},
) {
  const bodies = new Map<string, string>([
    [ARTIFACTS.subtasks.kind, ARTIFACTS.subtasks.format([task('a', 'running'), task('b', 'waiting', ['a'])])],
    [ARTIFACTS.contract.kind, '- api (owner a): the api\n'],
    [ARTIFACTS.starterTaken.kind, JSON.stringify(stored.taken ?? [])],
  ]);
  if (stored.changes) bodies.set(ARTIFACTS.plannerChanges.kind, ARTIFACTS.plannerChanges.format(stored.changes));
  const documents = {
    latestBody: async (_key: string, kind: string) => bodies.get(kind) ?? null,
    putDocument: jest.fn(async (_run: RunEntity, kind: string, body: string) => {
      bodies.set(kind, body);
    }),
  };
  const resume = jest.fn(async (): Promise<'accepted' | 'replayed' | 'stopped'> => 'accepted');
  const changes = new EpicChanges(
    documents as unknown as DocumentRepository,
    { ofRun: async () => new Map() } as unknown as RepositoryDocs,
    { resume } as unknown as StartGate,
    { childLines: async () => stored.parts ?? [] } as unknown as RunRepository,
    { readOnlyAmong: async () => stored.readOnly ?? [] } as unknown as RepositoryAccess,
  );
  const storedChanges = () => ARTIFACTS.plannerChanges.parse(bodies.get(ARTIFACTS.plannerChanges.kind) ?? '[]');
  return { changes, documents, resume, storedChanges };
}

describe('EpicChanges', () => {
  it('reads the epic with the stored changes that no pass took applied', async () => {
    const { changes } = setup({ changes: [unlink('b', 'message-1')] });
    const read = await changes.stateOf(epic, AT);
    expect(read.state.tasks.find((item) => item.id === 'b')?.depends).toEqual([]);
    expect(read.pending.map((change) => change.key)).toEqual(['message-1']);
  });

  it('leaves out a change whose key a pass took', async () => {
    const { changes } = setup({ changes: [unlink('b', 'message-1')], taken: ['message-1'] });
    const read = await changes.stateOf(epic, AT);
    expect(read.state.tasks.find((item) => item.id === 'b')?.depends).toEqual(['a']);
  });

  it('stores a change after the untaken ones and drops the taken ones', async () => {
    const { changes, storedChanges } = setup({
      changes: [unlink('b', 'old'), unlink('b', 'message-1')],
      taken: ['old'],
    });
    await changes.store(epic, 'message-2', 'A person asked', unlink('b', 'x').answer, AT);
    expect(storedChanges().map((change) => change.key)).toEqual(['message-1', 'message-2']);
  });

  it('stores a change of one event once', async () => {
    const { changes, storedChanges } = setup();
    const answer: StarterAnswerResult = unlink('b', 'x').answer;
    await changes.store(epic, 'message-1', 'A person asked', answer, AT);
    await changes.store(epic, 'message-1', 'A person asked', answer, AT);
    expect(storedChanges()).toHaveLength(1);
  });

  it('wakes the epic with the machine resume of the event, and takes the refusal of a stopped epic as no error', async () => {
    const { changes, resume } = setup();
    resume.mockResolvedValue('stopped');
    await expect(changes.wake(epic, 'message-1')).resolves.toBeUndefined();
    expect(resume).toHaveBeenCalledWith(epic, { by: 'machine', event: 'planner-change-epic-1-message-1' });
  });

  it('refuses a change of a started part with the words of the one apply', async () => {
    const { changes } = setup();
    const read = await changes.stateOf(epic, AT);
    const reply = { reply: 'Done.', dropTask: [{ id: 'a', reason: 'Needless' }] } as PlanReplyResult;
    expect(changes.errorsOf(read, reply, AT, 'A person asked')[0]).toContain('a has started');
  });

  it('refuses an added task that names a file of a read-only repository, with the reason', async () => {
    const { changes } = setup({ readOnly: ['demo'] });
    const read = await changes.stateOf(epic, AT);
    const reply = {
      reply: 'Done.',
      decision: 'c joins the epic.',
      addTask: [
        {
          id: 'c',
          title: 'Task c',
          description: 'Do c.',
          depends: [],
          files: ['demo/c.ts'],
          proof: 'c.spec.ts',
          covers: [],
        },
      ],
    } as PlanReplyResult;
    expect(changes.errorsOf(read, reply, AT, 'A person asked')).toEqual([
      'demo/c.ts: the repository demo is read only and the file cannot be changed',
    ]);
  });

  it('refuses a change that adds a task under the id of a part that has ended, and stores nothing', async () => {
    const { changes } = setup({ parts: [{ taskId: 'z', status: 'done' }] });
    const read = await changes.stateOf(epic, AT);
    const reply = {
      reply: 'Done.',
      decision: 'z joins the epic.',
      addTask: [
        {
          id: 'z',
          title: 'Task z',
          description: 'Do z.',
          depends: [],
          files: ['z.ts'],
          proof: 'z.spec.ts',
          covers: [],
        },
      ],
    } as PlanReplyResult;
    expect(changes.errorsOf(read, reply, AT, 'A person asked')).toEqual([
      'z belongs to a part that has ended: give the new task another id',
    ]);
  });
});
