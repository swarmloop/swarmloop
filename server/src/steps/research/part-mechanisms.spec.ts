import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import { partMechanismErrors } from './part-mechanisms';

function mechanism(name: string): Mechanism {
  return { name, owner: ['server/src/a.ts'], rule: 'one path' };
}

describe('partMechanismErrors', () => {
  it('refuses a part mechanism the epic does not list, and names the epic list', () => {
    const epic = [mechanism('run-state'), mechanism('pipeline')];
    expect(partMechanismErrors(epic, [mechanism('billing')])).toEqual([
      'mechanisms: billing is not a mechanism of the epic; a part never adds one, work in one of: run-state, pipeline',
    ]);
  });

  it('passes a part mechanism the epic lists', () => {
    expect(partMechanismErrors([mechanism('run-state')], [mechanism('run-state')])).toEqual([]);
  });

  it('refuses nothing when the epic lists no mechanism', () => {
    expect(partMechanismErrors([], [mechanism('billing')])).toEqual([]);
  });
});
