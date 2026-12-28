import type { CheckCommandView } from '../../../contract/api';
import type { LoopEventEntity } from '../../../history/entities';
import { rebaseWords, returnWords } from './return-words';

const loop = (reason: string, detail: object | null = null): LoopEventEntity =>
  ({ reason, detail: detail ? JSON.stringify(detail) : null }) as LoopEventEntity;
const row = (command: string, name: string | null): CheckCommandView => ({ command, name }) as CheckCommandView;

describe('returnWords', () => {
  it('names the reviewers of a review return without their ids', () => {
    expect(returnWords('review', loop('review_requirements,review_quality,review_regressions'), [])).toBe(
      'Code review sent it back: requirements, quality, regressions',
    );
  });

  it('names a failed check by the short name of its row, and `checks` when the row has none', () => {
    const detail = { commands: ['npm test --prefix dashboard', 'knip --all', 'unknown cmd'] };
    const rows = [row('npm test --prefix dashboard', 'dashboard tests'), row('knip --all', null)];
    const words = returnWords('checks', loop('required checks failed', detail), rows);
    expect(words).toBe('Checks sent it back: dashboard tests, checks');
    expect(words).not.toContain('npm');
  });

  it('says the services stopped a checks return that names no command, and names the command that failed on its own beside them', () => {
    expect(returnWords('checks', loop('required checks failed', { services: true }), [])).toBe(
      'Checks sent it back: the services did not build or start',
    );
    const detail = { commands: ['npm run lint'], services: true };
    expect(returnWords('checks', loop('required checks failed', detail), [row('npm run lint', 'lint')])).toBe(
      'Checks sent it back: the services did not build or start, lint',
    );
  });

  it('names the jobs of a CI return', () => {
    expect(returnWords('pipeline', loop('x', { jobs: ['test', 'lint'] }), [])).toBe('CI sent it back: test, lint');
  });

  it('says the first line of the reason when nothing names the cause', () => {
    expect(returnWords('pipeline', loop('merge conflict: automatic rebase\nmore'), [])).toBe(
      'CI sent it back: merge conflict: automatic rebase',
    );
  });

  it('says only who sent it back when nothing names the cause and the reason is empty', () => {
    expect(returnWords('pipeline', loop(''), [])).toBe('CI sent it back');
  });

  it('gives nothing for a counter that is no return', () => {
    expect(returnWords('stall', loop('x'), [])).toBeUndefined();
  });
});

describe('rebaseWords', () => {
  it('says the conflict went to implement', () => {
    expect(rebaseWords(loop('x', { from: 'checks', to: 'implement' }))).toBe(
      'The target branch moved and the run was rebased; the conflict went to implement',
    );
  });

  it('says the step the run went on to after a clean move', () => {
    expect(rebaseWords(loop('x', { from: 'pipeline', to: 'checks' }))).toBe(
      'The target branch moved and the run was rebased; it went on to checks',
    );
  });

  it('says only the rebase for a row with no detail, and for a move that stayed at its step', () => {
    const plain = 'The target branch moved and the run was rebased';
    expect(rebaseWords(loop('x'))).toBe(plain);
    expect(rebaseWords(loop('x', { from: 'checks', to: 'checks' }))).toBe(plain);
  });
});
