/** The flow's steps of one run by state, the figures of its step bar. */
export interface StepProgress {
  done: number;
  running: number;
  waiting: number;
  blocked: number;
}
