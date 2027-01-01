import type { DocumentEntity, StepStatEntity } from '../../history/entities';
import { storedReading, visitLive } from './stored-status';

function visit(status: string, killReason: string | null): StepStatEntity {
  return { step: 'pipeline', status, killReason } as StepStatEntity;
}

function outcomeOf(
  stat: StepStatEntity,
  sentBack: (step: string) => string | undefined = () => undefined,
  step = 'pipeline',
): string | undefined {
  const latest = new Map([[step, { status: 'again', open: false }]]);
  return storedReading(latest, [{ ...stat, step }], [] as DocumentEntity[], sentBack).outcomes.get(step);
}

describe('storedReading last outcome', () => {
  it('reads a waited visit as waited, never as not started', () => {
    expect(outcomeOf(visit('waiting', null))).toBe('waited');
  });

  it('reads a visit a process died on as waited too', () => {
    expect(outcomeOf(visit('interrupted', 'process died'))).toBe('waited');
  });

  it('keeps the word of a done visit', () => {
    expect(outcomeOf(visit('done', null))).toBe('done');
  });

  it('says the recorded send-back sentence for a waited loop step, and waited where there is none', () => {
    const said = (step: string) => `CI sent it back: job test failed → ${step}`;
    expect(outcomeOf(visit('waiting', null), said)).toBe('CI sent it back: job test failed → pipeline');
    expect(outcomeOf(visit('interrupted', 'process died'), said)).toBe('CI sent it back: job test failed → pipeline');
    expect(outcomeOf(visit('waiting', null))).toBe('waited');
  });

  it('says waited for a waited step that is no loop step, whatever sentence it has', () => {
    expect(outcomeOf(visit('waiting', null), () => '2 notes → implement', 'plan')).toBe('waited');
  });

  it('says the recorded sentence for a returned visit', () => {
    expect(outcomeOf(visit('returned', null), () => 'sent back by CI → implement')).toBe('sent back by CI → implement');
  });
});

describe('storedReading report card', () => {
  const reportWord = (word: string | null): string | undefined => {
    const latest = new Map(word === null ? [] : [['code-review', { status: word, open: false }]]);
    return storedReading(latest, [], []).board.get('code-review');
  };

  it('reads the stored word of the code-review step, whatever the run did before any verdict', () => {
    expect(reportWord('failed')).toBe('failed');
    expect(reportWord('waiting')).toBe('waiting');
    expect(reportWord('interrupted')).toBe('interrupted');
  });

  it('reads skipped for a review the run passed without, and idle before the run reached it', () => {
    expect(reportWord('skipped')).toBe('skipped');
    expect(reportWord(null)).toBe('idle');
  });
});

describe('visitLive', () => {
  const running = { status: 'running', currentStep: 'code-review' };
  const at = (status: string, open = true) => ({ status, open });

  it('keeps the code-review step live while its report prepares, as while it runs or waits', () => {
    for (const word of ['preparing', 'running', 'waiting']) {
      expect(visitLive('code-review', at(word), running)).toBe(true);
    }
    expect(visitLive('code-review', at('done', false), running)).toBe(false);
  });

  it('gives a reviewer a live visit only while it runs', () => {
    expect(visitLive('code-review-code', at('preparing'), running)).toBe(false);
    expect(visitLive('code-review-code', at('waiting'), running)).toBe(false);
    expect(visitLive('code-review-code', at('running'), running)).toBe(true);
  });

  it('gives no live visit to a run that is not running or is at another step', () => {
    expect(visitLive('code-review', at('running'), { status: 'waiting', currentStep: 'code-review' })).toBe(false);
    expect(visitLive('code-review', at('running'), { status: 'running', currentStep: 'checks' })).toBe(false);
  });
});
