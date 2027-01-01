import type { LiveChange } from '../../../live/change';
import { CLAIM_PARTS, parentPartsOf, partsOf, touchesParent } from './change-parts';

const run = (...columns: string[]): LiveChange => ({ kind: 'run', key: 'run-1', columns });

describe('partsOf', () => {
  it('gives a run change its row and the parts its columns feed', () => {
    expect(partsOf(run('title'))).toEqual(['row', 'requirements']);
    expect(partsOf(run('stepStartedAt'))).toEqual(['row']);
    expect(partsOf(run('eta'))).toEqual(['row']);
    expect(partsOf(run('state', 'stateReason'))).toEqual(['row', 'state']);
    expect(partsOf(run('activeMs'))).toEqual(['row', 'duration']);
    expect(partsOf(run('doneAt'))).toEqual(['row', 'duration', 'figures']);
  });

  it('reads a plan only for a subtasks document and requirements only for a requirements document', () => {
    expect(partsOf({ kind: 'document', key: 'run-1', document: 'subtasks' })).toEqual(['plan']);
    expect(partsOf({ kind: 'document', key: 'run-1', document: 'requirements' })).toEqual(['requirements']);
    expect(partsOf({ kind: 'document', key: 'run-1', document: 'plan' })).toEqual([]);
  });

  it('redoes the durations and the steps for a visit, the label for a label and the row for a removal', () => {
    expect(partsOf({ kind: 'visit', key: 'run-1', step: 'implement' })).toEqual(['duration', 'steps']);
    expect(partsOf({ kind: 'label', key: 'run-1' })).toEqual(['label']);
    expect(partsOf({ kind: 'removed', key: 'run-1' })).toEqual(['row']);
  });

  it('redoes the steps for a status', () => {
    expect(partsOf({ kind: 'status', key: 'run-1', step: 'review' })).toEqual(['steps']);
  });

  it('redoes the figures for an agent and nothing for a loop or a check', () => {
    expect(partsOf({ kind: 'agent', key: 'run-1', step: 'implement' })).toEqual(['figures']);
    expect(partsOf({ kind: 'loop', key: 'run-1' })).toEqual([]);
    expect(partsOf({ kind: 'check', key: 'run-1', step: 'checks' })).toEqual([]);
  });
});

describe('touchesParent', () => {
  it('is true for the columns that feed counts, the look flag and the epic figures', () => {
    expect(touchesParent(run('state'))).toBe(true);
    expect(touchesParent(run('spentUsd'))).toBe(true);
    expect(touchesParent(run('eta'))).toBe(true);
    expect(touchesParent({ kind: 'removed', key: 'run-1' })).toBe(true);
    expect(touchesParent({ kind: 'agent', key: 'run-1', step: 'implement' })).toBe(true);
  });

  it('is false for the columns and changes that no parent row shows', () => {
    expect(touchesParent(run('title'))).toBe(false);
    expect(touchesParent({ kind: 'visit', key: 'run-1', step: 'implement' })).toBe(false);
    expect(touchesParent({ kind: 'document', key: 'run-1', document: 'subtasks' })).toBe(false);
  });
});

describe('CLAIM_PARTS', () => {
  it('feeds the state', () => {
    expect(CLAIM_PARTS).toEqual(['state']);
  });
});

describe('parentPartsOf', () => {
  it('feeds the plan of the parent for a run change that carries parentRunId, a creation included', () => {
    expect(parentPartsOf(run('parentRunId'))).toEqual(['plan']);
    expect(parentPartsOf(run('key', 'status', 'parentRunId'))).toEqual(['plan']);
  });

  it('feeds the figures of the parent for a spend of the run and for a call written for it', () => {
    expect(parentPartsOf(run('spentUsd'))).toEqual(['figures']);
    expect(parentPartsOf({ kind: 'agent', key: 'run-1', step: 'implement' })).toEqual(['figures']);
  });

  it('feeds nothing for a column change without it, and for any other change', () => {
    expect(parentPartsOf(run('status', 'state'))).toEqual([]);
    expect(parentPartsOf({ kind: 'visit', key: 'run-1', step: 'implement' })).toEqual([]);
    expect(parentPartsOf({ kind: 'document', key: 'run-1', document: 'subtasks' })).toEqual([]);
  });
});
