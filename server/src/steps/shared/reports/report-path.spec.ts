import type { StepStatEntity } from '../../../history/stats/step-stat.entity';
import { SERVICES_STOPPED_WORDS } from '../../../contract/reasons/services-stopped';
import { ARTIFACTS } from '../../contract/artifacts';
import { reportPath } from './report-path';

function visit(id: number, step: string, status: string): StepStatEntity {
  return { id, step, status } as StepStatEntity;
}

describe('report path', () => {
  it('lists implement once, each return, the last review and CI', () => {
    const stats = [
      visit(1, 'implement', 'done'),
      visit(2, 'checks', 'returned'),
      visit(3, 'implement', 'done'),
      visit(4, 'checks', 'done'),
      visit(5, 'code-review', 'returned'),
      visit(6, 'implement', 'done'),
      visit(7, 'checks', 'done'),
      visit(8, 'code-review', 'done'),
      visit(9, 'commit', 'done'),
      visit(10, 'pipeline', 'waiting'),
      visit(11, 'pipeline', 'done'),
    ];
    const path = reportPath(stats, []).map((item) => `${item.step} ${item.mark}`.trim());
    expect(path).toEqual(['implement', 'checks ❌', 'review ↩', 'review ✅', 'CI 🟢']);
  });

  it('marks a visit stored as returned as a return, and a waiting one as not', () => {
    const sent = (status: string) =>
      reportPath([visit(1, 'implement', 'done'), visit(2, 'checks', status), visit(3, 'implement', 'done')], []);
    expect(sent('returned')[1]?.returned).toBe(true);
    expect(sent('waiting').some((item) => item.returned)).toBe(false);
  });

  it('counts no return for a returned visit that no implement visit follows', () => {
    const path = reportPath([visit(1, 'implement', 'done'), visit(2, 'checks', 'returned')], []);
    expect(path.some((item) => item.returned)).toBe(false);
  });

  describe('the reason of a checks return', () => {
    const failure = (command: string, services?: boolean) => ({
      repo: 'web',
      command,
      tail: '',
      ...(services ? { services } : {}),
    });
    const reasonOf = (failed: ReturnType<typeof failure>[]) => {
      const issue = { id: 'checks-1', source: 'checks', title: 'required checks failed', body: '', failed };
      const documents = [{ stepStatId: 2, kind: ARTIFACTS.issues.kind, body: JSON.stringify([issue]) }];
      const stats = [visit(1, 'implement', 'done'), visit(2, 'checks', 'returned'), visit(3, 'implement', 'done')];
      return reportPath(stats, documents)[1]?.reason;
    };

    it('says the services stopped it when every command was stopped by them, and names no command', () => {
      expect(reasonOf([failure('npm test', true), failure('npm run lint', true)])).toBe(SERVICES_STOPPED_WORDS);
    });

    it('names the command that failed on its own, even when the services stopped others', () => {
      expect(reasonOf([failure('npm test', true), failure('npm run lint')])).toBe('`npm run lint`');
    });
  });
});
