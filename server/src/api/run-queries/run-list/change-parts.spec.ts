import type { LiveChange } from '../../../live/change';
import { partsOf, touchesParent } from './change-parts';

const run = (...columns: string[]): LiveChange => ({ kind: 'run', key: 'run-1', columns });

describe('partsOf', () => {
  it('gives a run change its row and the parts its columns feed', () => {
    expect(partsOf(run('title'))).toEqual(['row', 'requirements']);
    expect(partsOf(run('stepStartedAt'))).toEqual(['row']);
    expect(partsOf(run('state', 'stateReason'))).toEqual(['row', 'state', 'waits']);
    expect(partsOf(run('activeMs'))).toEqual(['row', 'duration']);
    expect(partsOf(run('doneAt'))).toEqual(['row', 'duration', 'figures']);
  });

  it('reads a plan only for a subtasks document and requirements only for a requirements document', () => {
    expect(partsOf({ kind: 'document', key: 'run-1', document: 'subtasks' })).toEqual(['plan']);
    expect(partsOf({ kind: 'document', key: 'run-1', document: 'requirements' })).toEqual(['requirements']);
    expect(partsOf({ kind: 'document', key: 'run-1', document: 'plan' })).toEqual([]);
  });

  it('redoes the durations and the relaunch for a visit, the label for a label and the row for a removal', () => {
    expect(partsOf({ kind: 'visit', key: 'run-1', step: 'implement' })).toEqual(['duration', 'relaunch']);
    expect(partsOf({ kind: 'label', key: 'run-1' })).toEqual(['label']);
    expect(partsOf({ kind: 'removed', key: 'run-1' })).toEqual(['row']);
  });

  it('redoes the figures for an agent and nothing for a loop, a review round or a check', () => {
    expect(partsOf({ kind: 'agent', key: 'run-1', step: 'implement' })).toEqual(['figures']);
    expect(partsOf({ kind: 'loop', key: 'run-1' })).toEqual([]);
    expect(partsOf({ kind: 'review-round', key: 'run-1', step: 'review' })).toEqual([]);
    expect(partsOf({ kind: 'check', key: 'run-1', step: 'checks' })).toEqual([]);
  });
});

describe('touchesParent', () => {
  it('is true for the columns that feed counts, the look flag and the epic figures', () => {
    expect(touchesParent(run('state'))).toBe(true);
    expect(touchesParent(run('spentUsd'))).toBe(true);
    expect(touchesParent({ kind: 'removed', key: 'run-1' })).toBe(true);
    expect(touchesParent({ kind: 'agent', key: 'run-1', step: 'implement' })).toBe(true);
  });

  it('is false for the columns and changes that no parent row shows', () => {
    expect(touchesParent(run('title'))).toBe(false);
    expect(touchesParent({ kind: 'visit', key: 'run-1', step: 'implement' })).toBe(false);
    expect(touchesParent({ kind: 'document', key: 'run-1', document: 'subtasks' })).toBe(false);
  });
});
