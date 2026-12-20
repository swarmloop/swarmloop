import type { StepEvent } from '../contract/steps/step-events';

/** How long a run's window stays open, from its first event. */
const WINDOW_MS = 500;

/** Collects the events appended to each run and hands them over together when the run's 500 ms window ends. */
export class EventWindow {
  private readonly open = new Map<string, { timer: ReturnType<typeof setTimeout>; events: StepEvent[] }>();

  constructor(private readonly flush: (key: string, events: StepEvent[]) => void) {}

  add(key: string, events: StepEvent[]): void {
    const window = this.open.get(key);
    if (window) {
      window.events.push(...events);
      return;
    }
    const opened = {
      events: [...events],
      timer: setTimeout(() => {
        this.open.delete(key);
        this.flush(key, opened.events);
      }, WINDOW_MS),
    };
    this.open.set(key, opened);
  }

  /** Ends every open window without sending what it holds. */
  close(): void {
    for (const { timer } of this.open.values()) {
      clearTimeout(timer);
    }
    this.open.clear();
  }
}
