import type { RunSummary } from '../../../contract/api';

/** A working top-level run of a backlog's task; `extra` changes any field. */
export function runRow(key: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    key,
    name: key,
    title: `Title ${key}`,
    status: 'working',
    currentStep: 'implement',
    createdAt: '2026-11-30T08:00:00.000Z',
    updatedAt: '2026-11-30T08:00:00.000Z',
    stepStartedAt: null,
    durationMs: 0,
    usd: 1,
    state: 'working',
    stateReason: null,
    outcome: null,
    ...extra,
  };
}

/** The state of a run that waits for a person. */
export const WAITS_FOR_YOU: Pick<RunSummary, 'state' | 'stateReason'> = {
  state: 'waiting',
  stateReason: { code: 'QUESTION', message: 'Asks', on: 'person' },
};
