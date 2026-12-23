import { codeHostAdapters } from './adapters';

const HOST_RULES = codeHostAdapters().map((adapter) => adapter.rules);

/** The earliest line that any host explains a refused push with. */
export function pushRejectionOfAnyHost(lines: string[]): string | undefined {
  const index = Math.min(
    ...HOST_RULES.map((rules) => {
      const line = rules.pushRejection(lines);
      return line === undefined ? Infinity : lines.indexOf(line);
    }),
  );
  return lines[index];
}

/** The first host's reading of a refused push line as a refusal of a commit's author address, with the address when the line names one. */
export function authorRefusalOfAnyHost(line: string): { address: string | null } | undefined {
  for (const rules of HOST_RULES) {
    const refusal = rules.authorRefusal(line);
    if (refusal) {
      return refusal;
    }
  }
  return undefined;
}

/** The display name of a host, or null for a name no host has. */
export function codeHostLabel(name: string): string | null {
  return HOST_RULES.find((rules) => rules.name === name)?.label ?? null;
}
