import { commandLine } from '../../contract/steps/command-line';
import type { StepEvent } from '../../contract/steps/step-events';

type Started = Extract<StepEvent, { kind: 'command.started' }>;

/** A stored `command.started` row as the command it runs and when it started. */
export function openCommand(row: { payload: string; occurredAt: string }): { command: string; since: string } {
  const started = JSON.parse(row.payload) as Started;
  return { command: commandLine(started), since: row.occurredAt };
}

/** The command that started in `[from, to]` and took longest, by the duration its own end recorded. */
export function slowestCommand(events: StepEvent[], from: number, to: number): { command: string; ms: number } | null {
  const durations = new Map<string, number>();
  for (const event of events) {
    if (event.kind === 'command.finished') {
      durations.set(event.spanId, event.durationMs);
    }
  }
  let slowest: { command: string; ms: number } | null = null;
  for (const event of events) {
    const at = Date.parse(event.occurredAt);
    const ms = event.kind === 'command.started' ? durations.get(event.spanId) : undefined;
    if (
      event.kind === 'command.started' &&
      ms !== undefined &&
      at >= from &&
      at <= to &&
      (!slowest || ms > slowest.ms)
    ) {
      slowest = { command: commandLine(event), ms };
    }
  }
  return slowest;
}
