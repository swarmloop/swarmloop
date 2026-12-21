import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';

/** One error line per mechanism the part names that its epic does not list; none when the epic lists no mechanism. */
export function partMechanismErrors(epic: Mechanism[], part: Mechanism[]): string[] {
  if (epic.length === 0) return [];
  const names = epic.map((mechanism) => mechanism.name);
  return part
    .filter((mechanism) => !names.includes(mechanism.name))
    .map(
      (mechanism) =>
        `mechanisms: ${mechanism.name} is not a mechanism of the epic; a part never adds one, work in one of: ${names.join(', ')}`,
    );
}
