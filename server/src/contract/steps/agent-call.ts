/** One agent launch of a step as its view lists it: its first call's id, its model and its time. Its texts come from `AgentCallTextsView`, read when a person opens it. */
export interface AgentCallView {
  id: number;
  model: string;
  durationMs: number;
}

/** What one launch asked and what it answered: the first call's prompt and the last follow-up's answer. */
export interface AgentCallTextsView {
  request: string;
  response: string;
}
