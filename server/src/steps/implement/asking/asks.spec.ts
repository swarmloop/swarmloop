import type { RunEntity } from '../../../history/entities';
import type { ImplementationResult } from '../../../agent-result/definitions/implementation/implementation';
import type { StarterExchange } from '../../shared/starters/starter-exchange';
import { implementErrors } from './asks';

const exchange = { check: () => [] as string[] } as unknown as StarterExchange;
const needOnly: ImplementationResult = {
  implementation: [],
  summary: [],
  needs: [{ id: 'none', what: 'A test outside fails.' }],
};
const run = { key: 'PROJ-1', taskId: null, parentRunId: null } as unknown as RunEntity;
const subtask = { ...run, taskId: 'T-1', parentRunId: 7 } as unknown as RunEntity;
const facts = { contract: null, record: [], tasks: [], repos: [] };
const errors = (mayQuestion: boolean) => implementErrors(run, needOnly, mayQuestion, exchange, facts, false);
const NOTHING_CHANGED: ImplementationResult = {
  implementation: ['No file changed this pass: the remaining typecheck errors are in files owned by another task'],
  summary: [],
};
const UNCHANGED_REFUSAL =
  'implementation: the files are unchanged since the checks return; fix the failing check, or ask through `question` or `needs`';

describe('implementErrors', () => {
  it('lets a need-only answer of a run that is not a subtask through when it may ask', () => {
    expect(errors(true)).toEqual([]);
  });

  it('refuses it when there is no planner to ask', () => {
    expect(errors(false)).toEqual(['implementation: must list what you changed']);
  });

  it('refuses an answer to a checks return that says nothing changed, on an unchanged tree, with no question or needs', () => {
    expect(implementErrors(run, NOTHING_CHANGED, true, exchange, facts, true)).toEqual([UNCHANGED_REFUSAL]);
  });

  it('lets the same answer through when the tree changed', () => {
    expect(implementErrors(run, NOTHING_CHANGED, true, exchange, facts, false)).toEqual([]);
  });

  it('lets an unchanged tree through when the answer asks or a subtask waits for a sibling', () => {
    const asks = { ...NOTHING_CHANGED, question: 'Which route does the footer link to?' };
    expect(implementErrors(run, asks, true, exchange, facts, true)).toEqual([]);
    const waits = { ...NOTHING_CHANGED, needs: [{ id: 'T-2', what: 'The settings page.' }] };
    expect(implementErrors(subtask, waits, false, exchange, facts, true)).toEqual([]);
  });

  it('refuses a question when nobody can be asked, on an unchanged tree', () => {
    const asks = { ...NOTHING_CHANGED, question: 'Which route does the footer link to?' };
    expect(implementErrors(run, asks, false, exchange, facts, true)).toEqual([UNCHANGED_REFUSAL]);
  });
});
