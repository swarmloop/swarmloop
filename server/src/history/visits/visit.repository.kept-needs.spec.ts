import { DataSource } from 'typeorm';
import { measureStatements, reportOf } from '../../testing/query-count.spec-helpers';
import { judge } from '../database/query-budget';
import { repositoryDatabase, repositoryVisit } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import type { WorkKey } from '../stats/kept-needs';
import { KeptNeedsRepository } from '../stats/kept-needs.repository';
import { VisitRepository } from './visit.repository';
import type { VisitDraft } from './visit';

const VISIT_END = { kind: 'visit end', name: 'visit end' } as const;
const AGENT: WorkKey = { repository: 'web', kind: 'agent', name: 'implement' };
const SERVICE: WorkKey = { repository: 'web', kind: 'service', name: 'postgres' };

const workPeaks: VisitDraft['workPeaks'] = [
  { key: AGENT, memPeak: 2_000_000, cpuAvg: 150 },
  { key: SERVICE, memPeak: 600_000, cpuAvg: 20 },
];

/** Ends one visit of a new run, with or without the peaks of its work, in a database with `others` more kept rows. */
async function endVisit(withPeaks: boolean, others: number) {
  const db = await repositoryDatabase();
  try {
    const data = db.app.get(DataSource);
    if (others > 0) {
      await data.query(
        `INSERT INTO kept_needs (repository, kind, name, peaks, cpus, updated_at)
         SELECT 'other-' || n, 'agent', 'step-' || n, '[1,2,3]', '[10]', 'then' FROM generate_series(1, $1) AS n`,
        [others],
      );
    }
    const run = await db.app.get(RunRepository).begin(`run-${withPeaks}-${others}`, 'implement');
    const visit = { ...repositoryVisit(), step: 'implement', ...(withPeaks ? { workPeaks } : {}) };
    const { report } = await reportOf(VISIT_END, () => db.app.get(VisitRepository).finishVisit(run, visit));
    const needs = db.app.get(KeptNeedsRepository);
    const load = await measureStatements(data, () => needs.load([AGENT, SERVICE]));
    return {
      findings: judge(report),
      statements: report.statements.map(({ text }) => text),
      rows: report.statements.reduce((sum, { rows }) => sum + rows, 0),
      load: load.counted.map(({ text }) => text),
      agent: needs.need(AGENT, true),
      service: needs.need(SERVICE, false),
    };
  } finally {
    await db.close();
  }
}

describe('VisitRepository kept needs', () => {
  it('writes the kept rows of a visit end in two statements and reads them for the next start in one', async () => {
    const without = await endVisit(false, 0);
    const written = await endVisit(true, 0);

    const keptStatements = written.statements.filter((text) => text.includes('kept_needs'));
    expect(written.statements.length - without.statements.length).toBe(2);
    expect(keptStatements).toHaveLength(2);
    expect(written.statements.filter((text) => text.includes('resource_samples'))).toHaveLength(1);
    expect(without.statements.filter((text) => text.includes('kept_needs'))).toHaveLength(0);
    expect(written.findings).toEqual([]);
    expect(written.load).toHaveLength(1);
    expect(written.load[0]).toContain('kept_needs');
    expect(written.load[0]).not.toContain('resource_samples');
    expect(written.agent).toEqual({ memoryBytes: 2_000_000, cpus: 1.5 });
    expect(written.service).toEqual({ memoryBytes: 600_000, cpus: 0.2 });
  });

  it('sends the same statements and rows with 5,000 other kept rows as with none', async () => {
    const small = await endVisit(true, 0);
    const large = await endVisit(true, 5000);

    expect(large.statements).toHaveLength(small.statements.length);
    expect(large.rows).toBe(small.rows);
  });
});
