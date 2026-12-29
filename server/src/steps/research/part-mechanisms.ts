import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';

/** A part sends no `also`: the places it may judge are its own files, which it works in. */
function alsoLines(part: Mechanism[]): string[] {
  return part
    .filter((mechanism) => (mechanism.also ?? []).length > 0)
    .map(
      (mechanism) =>
        `mechanisms: ${mechanism.name} lists an also place, which a part does not send: join a second place inside your own files, leave one outside them, and send up what your result needs there`,
    );
}

/** The error lines of a part's mechanisms: no `also`, and no mechanism its epic does not list (none to check when the epic lists none). */
export function partMechanismErrors(epic: Mechanism[], part: Mechanism[]): string[] {
  const also = alsoLines(part);
  if (epic.length === 0) return also;
  const names = epic.map((mechanism) => mechanism.name);
  return [
    ...also,
    ...part
      .filter((mechanism) => !names.includes(mechanism.name))
      .map(
        (mechanism) =>
          `mechanisms: ${mechanism.name} is not a mechanism of the epic; a part never adds one, work in one of: ${names.join(', ')}`,
      ),
  ];
}
