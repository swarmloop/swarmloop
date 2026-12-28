/** An accepted milestone of a backlog and the run keys of its tasks. */
export interface AcceptedMilestone {
  backlog: string;
  number: number;
  title: string;
  runKeys: string[];
}
