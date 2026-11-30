const RENDERER_WORDS = 'the renderer did not answer';

/** What a wait on the renderer says it waits for. */
export function rendererWords(detail: string): string {
  return `${RENDERER_WORDS}: ${detail}`;
}

/** Whether a stored wait is a wait on the renderer: it carries the words `rendererWords` wrote. */
export function isRendererWait(message: string): boolean {
  return message.startsWith(RENDERER_WORDS);
}
