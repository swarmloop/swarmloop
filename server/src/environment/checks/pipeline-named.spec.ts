import type { DocumentEntity } from '../../history/entities';
import { COMMAND_PASSES } from './check-passes';
import { ISSUES_KIND, pipelineNamed } from './pipeline-named';

const COMMAND = 'npm test';
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';
const T2 = '2026-01-01T00:00:02.000Z';
const T3 = '2026-01-01T00:00:03.000Z';

type Row = { kind: string; body: string; createdAt: string };

/** The run's documents, as the one query of the matcher reads them: the kinds and prefixes asked for, oldest first. */
function documentsOf(rows: Row[]) {
  return {
    documentsOfKinds: jest.fn(
      async (_runId: number, kinds: string[], prefixes: string[] = []) =>
        rows.filter(
          (row) => kinds.includes(row.kind) || prefixes.some((prefix) => row.kind.startsWith(prefix)),
        ) as DocumentEntity[],
    ),
  };
}

const issuesAt = (at: string, ...issues: { source: string; body?: string }[]): Row => ({
  kind: ISSUES_KIND,
  body: JSON.stringify(issues),
  createdAt: at,
});

const pipelineAt = (at: string, body: string): Row => issuesAt(at, { source: 'pipeline', body });

const passesAt = (at: string, repo: string, commands: Record<string, string>): Row => ({
  kind: `${COMMAND_PASSES}:${repo}`,
  body: JSON.stringify({
    commands: Object.fromEntries(Object.entries(commands).map(([command, passed]) => [command, { at: passed }])),
  }),
  createdAt: at,
});

/** Whether `command` of `repo` waits, given the run's documents. */
async function waits(rows: Row[], repo = 'web', command = COMMAND): Promise<boolean> {
  return (await pipelineNamed(documentsOf(rows), 1))(repo, command);
}

const NAMED = `$ ${COMMAND}\nFAIL`;

describe('pipelineNamed', () => {
  it('makes a pipeline-named command wait', async () => {
    expect(await waits([pipelineAt(T1, NAMED)])).toBe(true);
  });

  it('does not make a command wait that the pipeline trace does not name', async () => {
    expect(await waits([pipelineAt(T1, '$ npm run lint\nFAIL')])).toBe(false);
  });

  it('stops waiting after a later pass of that repository', async () => {
    expect(await waits([pipelineAt(T1, NAMED), passesAt(T2, 'web', { [COMMAND]: T2 })])).toBe(false);
  });

  it('keeps waiting when the pass is not later than the pipeline failure', async () => {
    expect(await waits([pipelineAt(T1, NAMED), passesAt(T1, 'web', { [COMMAND]: T1 })])).toBe(true);
  });

  it('does not count an older pass, passed before the pipeline failure', async () => {
    expect(await waits([passesAt(T0, 'web', { [COMMAND]: T0 }), pipelineAt(T1, NAMED)])).toBe(true);
  });

  it('keeps waiting after a checks issues version follows', async () => {
    const checks = issuesAt(T2, { source: 'checks', body: 'red' });
    expect(await waits([pipelineAt(T1, NAMED), checks])).toBe(true);
  });

  it('waits again when a newer pipeline version names it after a pass', async () => {
    expect(await waits([pipelineAt(T1, NAMED), passesAt(T2, 'web', { [COMMAND]: T2 }), pipelineAt(T3, NAMED)])).toBe(
      true,
    );
  });

  it('reads the pass of every version, since a later version may have dropped it', async () => {
    const dropped = passesAt(T3, 'web', {});
    expect(await waits([pipelineAt(T1, NAMED), passesAt(T2, 'web', { [COMMAND]: T2 }), dropped])).toBe(false);
  });

  it('does not count a pass of another repository', async () => {
    expect(await waits([pipelineAt(T1, NAMED), passesAt(T2, 'api', { [COMMAND]: T2 })])).toBe(true);
  });

  it('makes nothing wait when only a checks issue names the command', async () => {
    expect(await waits([issuesAt(T1, { source: 'checks', body: `${COMMAND} failed` })])).toBe(false);
  });

  it('treats a blank body as empty', async () => {
    const blank: Row = { kind: ISSUES_KIND, body: '  ', createdAt: T1 };
    expect(await waits([blank, { ...passesAt(T2, 'web', {}), body: '' }])).toBe(false);
  });

  it('reads the issues and the passes of the run in one query', async () => {
    const documents = documentsOf([pipelineAt(T1, NAMED)]);
    await pipelineNamed(documents, 7);
    expect(documents.documentsOfKinds).toHaveBeenCalledWith(7, [ISSUES_KIND], [`${COMMAND_PASSES}:`]);
  });
});
