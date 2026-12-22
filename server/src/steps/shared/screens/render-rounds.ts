/** The renders an agent may ask for in one visit; a request over it is refused in words. */
export const RENDER_REQUESTS_PER_VISIT = 3;

/** The text of the request after the last render of a visit: no more is made, and the agent sends its final result. */
export const NO_MORE_RENDERS = `No more renders are made in this visit: ${RENDER_REQUESTS_PER_VISIT} were made. Correct what you saw and send the final result without \`render\`.`;

/**
 * Runs the render rounds of a visit. While `wants` holds for the value, `again` launches the follow-up with the text
 * for the next request, up to RENDER_REQUESTS_PER_VISIT requests; the request after the last gets NO_MORE_RENDERS and
 * no message. Returns the value of the last follow-up.
 */
export async function renderRounds<V>(input: {
  value: V;
  wants: (value: V) => boolean;
  message: (value: V, request: number) => Promise<string> | string;
  again: (message: string) => Promise<V>;
}): Promise<V> {
  const { wants, message, again } = input;
  let { value } = input;
  for (let request = 1; wants(value) && request <= RENDER_REQUESTS_PER_VISIT + 1; request++) {
    const text = request > RENDER_REQUESTS_PER_VISIT ? NO_MORE_RENDERS : await message(value, request);
    value = await again(text);
  }
  return value;
}
