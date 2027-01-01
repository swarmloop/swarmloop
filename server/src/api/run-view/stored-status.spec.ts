import type { DocumentEntity, StepStatEntity } from '../../history/entities';
import { storedReading } from './stored-status';

const RUN = { status: 'running', currentStep: 'implement' };

function visit(status: string, killReason: string | null): StepStatEntity {
  return { step: 'pipeline', status, killReason } as StepStatEntity;
}

function outcomeOf(
  stat: StepStatEntity,
  sentBack: (step: string) => string | undefined = () => undefined,
  step = 'pipeline',
): string | undefined {
  const latest = new Map([[step, { status: 'again', open: false }]]);
  return storedReading(latest, [{ ...stat, step }], [] as DocumentEntity[], RUN, sentBack).outcomes.get(step);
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
