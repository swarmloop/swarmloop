/** How long a run waits for a renderer that does not answer before a person is asked. */
export const RENDERER_WAIT_LIMIT_MS = 60 * 60_000;

/** The part of the renderer client that a waiting run asks: its words while it still does not answer, else null. */
export interface RendererProbe {
  stillDown(): Promise<string | null>;
}

const minutes = (ms: number): number => Math.round(ms / 60_000);

/** The words for a person when the wait ran out: what was tried, for how long and what the last answer was. */
export function rendererGaveUp(input: { waitedMs: number; everyMs: number; detail: string }): string {
  return [
    `The renderer did not answer for ${minutes(input.waitedMs)} minutes.`,
    `Tried: connecting to it again every ${minutes(input.everyMs)} minutes; the last answer was: ${input.detail}.`,
    'Start the renderer, then Resume tries the step again.',
  ].join(' ');
}
