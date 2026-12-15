/**
 * What a step reads while its agent waits for a free place among the agent containers of the whole server.
 * The planner's starts take no place and never read it.
 */
export function agentPlaceText(busy: number, limit: number): string {
  return `Waiting for a free agent place (${busy} of ${limit} busy)`;
}
