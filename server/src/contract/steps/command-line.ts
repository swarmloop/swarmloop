import type { StepEvent } from './step-events';

/** A command as a person reads it: `-C <path>` shows the repo name. The event keeps the full args. */
export function commandLine(event: Extract<StepEvent, { kind: 'command.started' }>): string {
  const args =
    event.args[0] === '-C' && event.args.length > 1 ? ['-C', event.repo, ...event.args.slice(2)] : event.args;
  return [event.executable, ...args].join(' ');
}
